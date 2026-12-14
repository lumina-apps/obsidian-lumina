import { TFile } from 'obsidian';
import { createProvider } from '../../../core/llm-providers';
import { isSensitiveConfigPath } from '../../../shared/utils/exclusions';
import { sanitizeFilePath } from '../../../shared/utils/fileUtils';
import { t } from '../../../shared/locales/helpers';
import type {
	CaptureSourceItem,
	CaptureTemplateId,
	ExtractedSourcePayload,
} from '../../../shared/types/capture.types';
import { resolveCaptureLlmProviderAndModel, resolveSourceCapturePreferences } from '../capturePreferences';
import {
	ALL_CAPTURE_DOCUMENT_EXTENSIONS,
	extractDocumentSource,
	extractPdfSourceWithMeta,
} from '../extractors/documentExtractor';
import {
	detectUrlSourceType,
	validateExternalUrl,
} from '../extractors/sourceDetector';
import { fetchAndExtractWebPage } from '../extractors/webExtractor';
import {
	extractYouTubeTranscript,
	fetchYouTubePlaylistVideos,
} from '../extractors/youtubeExtractor';
import {
	applyDeterministicWikiLinks,
	selectPromptVaultNoteTitles,
	suggestSemanticRelatedNotesPro,
	syncRelatedNotesSection,
} from '../linking/captureLinkSuggester';
import {
	buildCaptureMessages,
	buildClippingMarkdownBody,
	cleanCaptureLlmOutput,
} from '../synthesis/capturePromptBuilder';
import {
	runMapReduceSynthesis,
	shouldUseMapReduce,
} from '../synthesis/mapReduceSummarizer';
import { getCaptureTemplateDefinition } from '../templates/captureTemplates';
import {
	buildTemplateVarsFromPayloads,
	extractCustomTemplateFrontmatter,
	loadVaultTemplateContent,
	mergeCaptureFrontmatter,
	renderCustomTemplateVariables,
} from '../templates/customTemplateResolver';
import {
	assembleCaptureMarkdown,
	buildCaptureFrontmatter,
	saveCaptureNote,
} from '../writer/captureNoteWriter';
import { blockIfPathNotAllowed, getNumberArg, getStringOptArg } from '../../../core/mcp/server/handlerHelpers';
import type { PathGuard } from '../../../core/mcp/server/pathGuard';
import { assertProToolAccess } from '../../../core/mcp/server/proToolGuard';
import type { ToolArguments, ToolHandlerContext, ToolResult } from '../../../core/mcp/server/toolTypes';
import { isProtectedWritePath } from '../../../core/mcp/server/handlers/utils/writeHandlerUtils';

const MAX_EXTRACT_CHARS = 80000;
const MIN_EXTRACT_CHARS = 100;
const MAX_CAPTURE_SOURCES = 10;
const MAX_INSTRUCTION_CHARS = 2000;

const VALID_CAPTURE_TEMPLATES: ReadonlySet<CaptureTemplateId> = new Set([
	'clipping',
	'summary',
	'lecture',
	'paper',
	'comparison',
	'action-items',
	'atomic',
	'custom',
]);

function truncateContent(
	rawText: string,
	maxChars: number,
): { content: string; truncated: boolean; originalLength: number } {
	const originalLength = rawText.length;
	if (originalLength <= maxChars) {
		return { content: rawText, truncated: false, originalLength };
	}
	return {
		content: rawText.slice(0, maxChars),
		truncated: true,
		originalLength,
	};
}

/**
 * LLM 호출 없이 YouTube URL, YouTube 재생목록, 웹 페이지 또는 볼트 내 문서(PDF/DOCX/EPUB/PPTX)에서
 * 본문 텍스트/마크다운과 메타데이터를 추출합니다. (captureStore UI 상태에 영향 없음)
 */
export const extractSourceContentHandler = async (
	args: ToolArguments,
	ctx: ToolHandlerContext,
	pathGuard: PathGuard,
): Promise<ToolResult> => {
	const blocked = assertProToolAccess('source-capture', 'extract_source_content');
	if (blocked) return blocked;

	const source = (getStringOptArg(args, 'source') ?? '').trim();
	if (!source) {
		return {
			isError: true,
			content: [{ type: 'text', text: '"source" parameter is required.' }],
		};
	}

	const rawMaxChars = getNumberArg(args, 'maxChars');
	const defaultMaxChars = Math.max(MIN_EXTRACT_CHARS, Math.min(ctx.limitRead || 20000, MAX_EXTRACT_CHARS));
	const maxChars =
		rawMaxChars !== undefined
			? Math.max(MIN_EXTRACT_CHARS, Math.min(MAX_EXTRACT_CHARS, Math.floor(rawMaxChars)))
			: defaultMaxChars;

	const rawStartPage = getNumberArg(args, 'startPage');
	const rawEndPage = getNumberArg(args, 'endPage');
	const startPage = rawStartPage !== undefined ? Math.max(1, Math.floor(rawStartPage)) : undefined;
	const endPage = rawEndPage !== undefined ? Math.max(1, Math.floor(rawEndPage)) : undefined;
	if (startPage !== undefined && endPage !== undefined && startPage > endPage) {
		return {
			isError: true,
			content: [{ type: 'text', text: '"startPage" cannot be greater than "endPage".' }],
		};
	}

	const includeTimestamps = args.includeTimestamps !== false;

	// 1. 외부 HTTP(S) URL 분기
	if (/^https?:\/\//i.test(source)) {
		const urlValidation = validateExternalUrl(source);
		if (!urlValidation.valid) {
			return {
				isError: true,
				content: [{ type: 'text', text: urlValidation.reason }],
			};
		}

		const detected = detectUrlSourceType(source);
		if (detected.kind === 'invalid') {
			return {
				isError: true,
				content: [{ type: 'text', text: detected.errorReason || 'Invalid URL source.' }],
			};
		}

		if (detected.kind === 'youtube' && detected.videoId) {
			const res = await extractYouTubeTranscript(detected.videoId, {
				signal: ctx.signal,
			});
			const rawText = includeTimestamps
				? res.formattedText
				: res.segments.map((s) => s.text).join('\n');
			const sliced = truncateContent(rawText, maxChars);

			return {
				content: [
					{
						type: 'text',
						text: JSON.stringify(
							{
								sourceType: 'youtube',
								url: detected.normalizedUrl,
								videoId: detected.videoId,
								metadata: {
									title: res.meta.title,
									author: res.meta.author,
									durationSec: res.effectiveDurationSec ?? res.meta.durationSec,
									hasCaptions: res.segments.length > 0,
									captionTrackCount: res.meta.tracks.length,
								},
								truncated: sliced.truncated,
								originalLength: sliced.originalLength,
								content: sliced.content,
							},
							null,
							2,
						),
					},
				],
			};
		}

		if (detected.kind === 'youtube-playlist' && detected.playlistId) {
			const videos = await fetchYouTubePlaylistVideos(detected.playlistId, {
				maxItems: 50,
				signal: ctx.signal,
			});
			return {
				content: [
					{
						type: 'text',
						text: JSON.stringify(
							{
								sourceType: 'youtube-playlist',
								url: detected.normalizedUrl,
								playlistId: detected.playlistId,
								videoCount: videos.length,
								videos,
							},
							null,
							2,
						),
					},
				],
			};
		}

		const webRes = await fetchAndExtractWebPage(detected.normalizedUrl, ctx.signal);
		if (!webRes.ok) {
			return {
				isError: true,
				content: [
					{
						type: 'text',
						text: JSON.stringify(
							{
								error: webRes.message || 'Failed to extract web page content.',
								needsManualInput: webRes.needsManualInput,
								fallbackReason: webRes.metadata.fallbackReason,
							},
							null,
							2,
						),
					},
				],
			};
		}

		const sliced = truncateContent(webRes.markdownText, maxChars);
		return {
			content: [
				{
					type: 'text',
					text: JSON.stringify(
						{
							sourceType: 'web',
							url: detected.normalizedUrl,
							metadata: webRes.metadata,
							truncated: sliced.truncated,
							originalLength: sliced.originalLength,
							content: sliced.content,
						},
						null,
						2,
					),
				},
			],
		};
	}

	// http/https 외 스킴(file://, ftp://, javascript: 등) 차단
	if (/^[a-z][a-z0-9+.-]*:/i.test(source)) {
		return {
			isError: true,
			content: [{ type: 'text', text: `Unsupported URL protocol in source: ${source}` }],
		};
	}

	// 2. 볼트 내부 바이너리 문서(PDF/DOCX/EPUB/PPTX) 분기
	const path = sanitizeFilePath(source, false, ctx.plugin.app);
	if (!path) {
		return {
			isError: true,
			content: [{ type: 'text', text: 'Invalid vault file path.' }],
		};
	}
	if (isSensitiveConfigPath(path, ctx.plugin.app?.vault?.configDir)) {
		return {
			isError: true,
			content: [{ type: 'text', text: `Access to hidden or configuration paths is not allowed: ${path}` }],
		};
	}
	const excluded = blockIfPathNotAllowed(path, ctx, pathGuard);
	if (excluded) return excluded;

	const abstractFile = ctx.plugin.app.vault.getAbstractFileByPath(path);
	if (!(abstractFile instanceof TFile)) {
		return {
			isError: true,
			content: [{ type: 'text', text: `File not found in vault: ${path}` }],
		};
	}

	const ext = abstractFile.extension.toLowerCase();
	if (!ALL_CAPTURE_DOCUMENT_EXTENSIONS.has(ext)) {
		return {
			isError: true,
			content: [
				{
					type: 'text',
					text: `Unsupported document extension ".${ext}". Supported extensions: pdf, docx, epub, pptx (use read_note for markdown/text notes).`,
				},
			],
		};
	}

	const transientItem: CaptureSourceItem = {
		id: `mcp-extract-${Date.now()}`,
		type: ext === 'pdf' ? 'pdf' : 'document',
		input: path,
		label: abstractFile.name,
		vaultPath: path,
		status: 'ready',
		metadata: {},
		startPage,
		endPage,
	};

	const extractedText =
		(await extractDocumentSource(ctx.plugin.app, transientItem, {
			startPage,
			endPage,
			signal: ctx.signal,
		})) ?? '';
	const sliced = truncateContent(extractedText, maxChars);

	return {
		content: [
			{
				type: 'text',
				text: JSON.stringify(
					{
						sourceType: ext,
						path,
						...(startPage !== undefined ? { startPage } : {}),
						...(endPage !== undefined ? { endPage } : {}),
						truncated: sliced.truncated,
						originalLength: sliced.originalLength,
						content: sliced.content,
					},
					null,
					2,
				),
			},
		],
	};
};

async function extractPayloadForCapture(
	rawSource: string,
	idx: number,
	ctx: ToolHandlerContext,
	pathGuard: PathGuard,
): Promise<{ payload?: ExtractedSourcePayload; errorResult?: ToolResult }> {
	const source = rawSource.trim();
	const sourceId = `mcp-capture-${idx + 1}`;

	if (/^https?:\/\//i.test(source)) {
		const urlValidation = validateExternalUrl(source);
		if (!urlValidation.valid) {
			return {
				errorResult: {
					isError: true,
					content: [{ type: 'text', text: urlValidation.reason }],
				},
			};
		}

		const detected = detectUrlSourceType(source);
		if (detected.kind === 'invalid') {
			return {
				errorResult: {
					isError: true,
					content: [{ type: 'text', text: detected.errorReason || `Invalid URL source: ${source}` }],
				},
			};
		}
		if (detected.kind === 'youtube-playlist') {
			return {
				errorResult: {
					isError: true,
					content: [
						{
							type: 'text',
							text: `YouTube playlists cannot be synthesized directly ("${source}"). Call extract_source_content on the playlist first and pass individual video URLs.`,
						},
					],
				},
			};
		}

		if (detected.kind === 'youtube' && detected.videoId) {
			const res = await extractYouTubeTranscript(detected.videoId, {
				preferredLangs: [ctx.plugin.settings?.connections?.language || 'en', 'en'],
				signal: ctx.signal,
			});
			if (!res.formattedText.trim()) {
				return {
					errorResult: {
						isError: true,
						content: [{ type: 'text', text: `No captions available for YouTube video: ${source}` }],
					},
				};
			}
			return {
				payload: {
					sourceId,
					type: 'youtube',
					title: res.meta.title || source,
					sourceRef: detected.normalizedUrl,
					author: res.meta.author,
					durationSec: res.effectiveDurationSec ?? res.meta.durationSec,
					text: res.formattedText,
					segments: res.segments,
				},
			};
		}

		const webRes = await fetchAndExtractWebPage(detected.normalizedUrl, ctx.signal);
		if (!webRes.ok || !webRes.markdownText.trim()) {
			return {
				errorResult: {
					isError: true,
					content: [
						{
							type: 'text',
							text: webRes.message || `Failed to extract web content from: ${source}`,
						},
					],
				},
			};
		}
		return {
			payload: {
				sourceId,
				type: 'web',
				title: webRes.metadata.title || source,
				sourceRef: detected.normalizedUrl,
				author: webRes.metadata.author,
				publishedAt: webRes.metadata.publishedAt,
				text: webRes.markdownText,
				truncated: webRes.truncated,
			},
		};
	}

	if (/^[a-z][a-z0-9+.-]*:/i.test(source)) {
		return {
			errorResult: {
				isError: true,
				content: [{ type: 'text', text: `Unsupported URL protocol in source: ${source}` }],
			},
		};
	}

	const path = sanitizeFilePath(source, false, ctx.plugin.app);
	if (!path) {
		return {
			errorResult: {
				isError: true,
				content: [{ type: 'text', text: `Invalid vault file path: ${source}` }],
			},
		};
	}
	if (isSensitiveConfigPath(path, ctx.plugin.app?.vault?.configDir)) {
		return {
			errorResult: {
				isError: true,
				content: [{ type: 'text', text: `Access to hidden or configuration paths is not allowed: ${path}` }],
			},
		};
	}
	const excluded = blockIfPathNotAllowed(path, ctx, pathGuard);
	if (excluded) return { errorResult: excluded };

	const abstractFile = ctx.plugin.app.vault.getAbstractFileByPath(path);
	if (!(abstractFile instanceof TFile)) {
		return {
			errorResult: {
				isError: true,
				content: [{ type: 'text', text: `File not found in vault: ${path}` }],
			},
		};
	}

	const ext = abstractFile.extension.toLowerCase();
	if (!ALL_CAPTURE_DOCUMENT_EXTENSIONS.has(ext)) {
		return {
			errorResult: {
				isError: true,
				content: [
					{
						type: 'text',
						text: `Unsupported document extension ".${ext}" (${path}). Supported: pdf, docx, epub, pptx.`,
					},
				],
			},
		};
	}

	const item: CaptureSourceItem = {
		id: sourceId,
		type: ext === 'pdf' ? 'pdf' : 'document',
		input: path,
		label: abstractFile.name,
		vaultPath: path,
		status: 'ready',
		metadata: {},
	};

	if (ext === 'pdf') {
		const { text, numPages } = await extractPdfSourceWithMeta(ctx.plugin.app, item, {
			signal: ctx.signal,
		});
		if (!text.trim()) {
			return {
				errorResult: {
					isError: true,
					content: [{ type: 'text', text: `Extracted PDF text is empty: ${path}` }],
				},
			};
		}
		return {
			payload: {
				sourceId,
				type: 'pdf',
				title: abstractFile.basename || abstractFile.name,
				sourceRef: path,
				numPages,
				text,
			},
		};
	}

	const docText = (await extractDocumentSource(ctx.plugin.app, item, { signal: ctx.signal })) ?? '';
	if (!docText.trim()) {
		return {
			errorResult: {
				isError: true,
				content: [{ type: 'text', text: `Extracted document text is empty: ${path}` }],
			},
		};
	}
	return {
		payload: {
			sourceId,
			type: 'document',
			title: abstractFile.basename || abstractFile.name,
			sourceRef: path,
			text: docText,
		},
	};
}

/**
 * YouTube/웹/볼트 문서 소스를 헤드리스로 추출·합성·자동 위키링크 후 볼트 노트로 저장합니다.
 * (`captureStore` UI 상태를 변경하지 않음)
 */
export const captureSourcesToNoteHandler = async (
	args: ToolArguments,
	ctx: ToolHandlerContext,
	pathGuard: PathGuard,
): Promise<ToolResult> => {
	const blocked = assertProToolAccess('source-capture', 'capture_sources_to_note');
	if (blocked) return blocked;

	const rawSources = args.sources;
	if (!Array.isArray(rawSources)) {
		return {
			isError: true,
			content: [{ type: 'text', text: '"sources" must be a non-empty array of URLs or vault document paths.' }],
		};
	}

	const sources = Array.from(
		new Set(
			rawSources
				.filter((s): s is string => typeof s === 'string')
				.map((s) => s.trim())
				.filter((s) => s.length > 0),
		),
	);
	if (sources.length === 0) {
		return {
			isError: true,
			content: [{ type: 'text', text: '"sources" must contain at least one non-empty source.' }],
		};
	}
	if (sources.length > MAX_CAPTURE_SOURCES) {
		return {
			isError: true,
			content: [{ type: 'text', text: `At most ${MAX_CAPTURE_SOURCES} sources can be captured per call.` }],
		};
	}

	const prefs = resolveSourceCapturePreferences(ctx.plugin.settings);
	const rawTemplateId = (getStringOptArg(args, 'templateId') ?? prefs.defaultTemplate ?? 'summary').trim();
	if (!VALID_CAPTURE_TEMPLATES.has(rawTemplateId as CaptureTemplateId)) {
		return {
			isError: true,
			content: [
				{
					type: 'text',
					text: 'Invalid "templateId". Expected one of: clipping, summary, lecture, paper, comparison, action-items, atomic, custom.',
				},
			],
		};
	}
	const templateId = rawTemplateId as CaptureTemplateId;
	const templateDef = getCaptureTemplateDefinition(templateId);

	const rawCustomTplPath = getStringOptArg(args, 'customTemplatePath')?.trim() || prefs.customTemplatePath;
	let preloadedCustomTemplate: string | undefined;
	if (templateId === 'custom') {
		if (!rawCustomTplPath) {
			return {
				isError: true,
				content: [{ type: 'text', text: '"customTemplatePath" is required when templateId is "custom".' }],
			};
		}
		const validatedCustomTemplatePath = sanitizeFilePath(rawCustomTplPath, true, ctx.plugin.app);
		if (
			!validatedCustomTemplatePath ||
			isSensitiveConfigPath(validatedCustomTemplatePath, ctx.plugin.app?.vault?.configDir) ||
			!pathGuard.isAgentPathAllowed(validatedCustomTemplatePath, ctx.plugin)
		) {
			return {
				isError: true,
				content: [{ type: 'text', text: `Access to custom template path is not allowed: ${rawCustomTplPath}` }],
			};
		}
		const loaded = await loadVaultTemplateContent(ctx.plugin.app, validatedCustomTemplatePath);
		if (!loaded) {
			return {
				isError: true,
				content: [{ type: 'text', text: `Custom template file not found: ${validatedCustomTemplatePath}` }],
			};
		}
		preloadedCustomTemplate = loaded;
	}

	const rawTargetFolder = getStringOptArg(args, 'targetFolder') ?? prefs.defaultFolder ?? '';
	const targetFolder = rawTargetFolder.trim()
		? sanitizeFilePath(rawTargetFolder, false, ctx.plugin.app)
		: '';
	const dryRun = args.dryRun === true;
	const probePath = targetFolder ? `${targetFolder}/capture-probe.md` : 'capture-probe.md';
	if (
		isProtectedWritePath(probePath, ctx.plugin.app) ||
		(!dryRun && !pathGuard.isAgentPathAllowed(probePath, ctx.plugin))
	) {
		return {
			isError: true,
			content: [{ type: 'text', text: `Target folder is protected or excluded by path settings: ${targetFolder || '(root)'}` }],
		};
	}

	const instruction = getStringOptArg(args, 'instruction')?.trim();
	if (instruction && instruction.length > MAX_INSTRUCTION_CHARS) {
		return {
			isError: true,
			content: [{ type: 'text', text: `"instruction" exceeds maximum length (${MAX_INSTRUCTION_CHARS} characters).` }],
		};
	}

	const titleOverride = getStringOptArg(args, 'title')?.trim();
	const autoWikiLink = typeof args.autoWikiLink === 'boolean' ? args.autoWikiLink : prefs.autoWikiLink;

	// 1. 소스 순차 추출
	const payloads: ExtractedSourcePayload[] = [];
	for (let i = 0; i < sources.length; i++) {
		if (ctx.signal?.aborted) {
			return {
				isError: true,
				content: [{ type: 'text', text: 'Source capture aborted.' }],
			};
		}
		const { payload, errorResult } = await extractPayloadForCapture(sources[i], i, ctx, pathGuard);
		if (errorResult || !payload) {
			return errorResult ?? { isError: true, content: [{ type: 'text', text: `Failed to extract: ${sources[i]}` }] };
		}
		payloads.push(payload);
	}

	const primaryTitle = titleOverride || payloads[0]?.title || 'Captured Note';

	// 2. 커스텀 템플릿 해석 (필요 시)
	let customTemplateContent: string | undefined;
	let customTemplateFrontmatter: Record<string, unknown> | null = null;
	if (templateId === 'custom' && preloadedCustomTemplate) {
		const preVars = buildTemplateVarsFromPayloads(primaryTitle, payloads);
		customTemplateFrontmatter = extractCustomTemplateFrontmatter(preloadedCustomTemplate, {
			...preVars,
			tags: 'source-capture',
		});
		customTemplateContent = renderCustomTemplateVariables(preloadedCustomTemplate, {
			title: preVars.title,
			source: preVars.source,
			author: preVars.author,
			date: preVars.date,
			timeline: preVars.timeline || '{{timeline}}',
			summary: '{{summary}}',
			quotes: '{{quotes}}',
			tags: '{{tags}}',
			links: '{{links}}',
		});
	}

	// 3. 본문 생성 (clipping 또는 LLM / Map-Reduce)
	let bodyMarkdown: string;
	let usedLlm = false;
	let usedMapReduce = false;
	let mapReduceChunks = 0;

	if (!templateDef.usesLlm) {
		bodyMarkdown = buildClippingMarkdownBody(payloads);
	} else {
		const resolved = resolveCaptureLlmProviderAndModel(ctx.plugin, prefs);
		if (!resolved) {
			return {
				isError: true,
				content: [{ type: 'text', text: 'No LLM provider/model configured for Source-to-Note synthesis.' }],
			};
		}
		const vaultTitles = selectPromptVaultNoteTitles(ctx.plugin.app, ctx.plugin, payloads, 40);
		const provider = createProvider(resolved.providerConfig);
		const responseLanguage = ctx.plugin.settings?.chat?.responseLanguage ?? 'auto';
		const maxOutputTokens = Math.max(2500, ctx.plugin.settings?.chat?.maxOutputTokens || 4000);
		const ttftTimeoutMs = ctx.plugin.settings?.chat?.ttftTimeoutMs;
		const interTokenTimeoutMs = ctx.plugin.settings?.chat?.interTokenTimeoutMs;

		if (shouldUseMapReduce(payloads, true)) {
			const mrResult = await runMapReduceSynthesis({
				provider,
				modelId: resolved.modelId,
				payloads,
				templateId,
				customTemplateContent,
				vaultNoteTitles: vaultTitles,
				responseLanguage,
				refinementInstruction: instruction,
				maxOutputTokens,
				ttftTimeoutMs,
				interTokenTimeoutMs,
				signal: ctx.signal,
			});
			bodyMarkdown = mrResult.bodyMarkdown;
			usedLlm = true;
			usedMapReduce = true;
			mapReduceChunks = mrResult.totalChunks;
		} else {
			const { messages } = buildCaptureMessages({
				templateId,
				sources: payloads,
				vaultNoteTitles: vaultTitles,
				responseLanguage,
				refinementInstruction: instruction,
				customTemplateContent,
			});
			let accumulated = '';
			await provider.stream(
				messages,
				{
					model: resolved.modelId,
					temperature: 0.3,
					maxOutputTokens,
					signal: ctx.signal,
					ttftTimeoutMs,
					interTokenTimeoutMs,
				},
				(chunk) => {
					if (!ctx.signal?.aborted) {
						accumulated += chunk;
					}
				},
			);
			bodyMarkdown = cleanCaptureLlmOutput(accumulated);
			usedLlm = true;
		}
	}

	// 4. 결정론적 위키링크 및 시맨틱 연관 노트 연결 (pathGuard 필터 적용)
	let autoLinkedCount = 0;
	let relatedLinksCount = 0;
	if (autoWikiLink && bodyMarkdown) {
		const linked = applyDeterministicWikiLinks(ctx.plugin.app, ctx.plugin, bodyMarkdown, primaryTitle);
		bodyMarkdown = linked.newContent;
		autoLinkedCount = linked.linksAdded;

		const rawSuggestions = await suggestSemanticRelatedNotesPro(
			ctx.plugin.app,
			ctx.plugin,
			primaryTitle,
			bodyMarkdown,
			{ topK: 6, signal: ctx.signal },
		);
		const preselected = rawSuggestions
			.filter((item) => item.selected && pathGuard.isAgentPathAllowed(item.path, ctx.plugin))
			.map((item) => item.basename);
		relatedLinksCount = preselected.length;
		if (preselected.length > 0) {
			bodyMarkdown = syncRelatedNotesSection(
				bodyMarkdown,
				preselected,
				t('sourceCapture.review.relatedNotesHeading'),
			);
		}
	}

	// 5. 프론트매터 결합 및 저장 또는 미리보기 반환
	const baseFrontmatter = buildCaptureFrontmatter(primaryTitle, payloads);
	const frontmatter = mergeCaptureFrontmatter(baseFrontmatter, customTemplateFrontmatter);
	const noteTitle =
		titleOverride ||
		(typeof frontmatter.title === 'string' && frontmatter.title.trim() ? frontmatter.title.trim() : primaryTitle);
	const fullMarkdown = assembleCaptureMarkdown(frontmatter, bodyMarkdown);

	if (dryRun) {
		return {
			content: [
				{
					type: 'text',
					text: JSON.stringify(
						{
							dryRun: true,
							title: noteTitle,
							targetFolder,
							templateId,
							sourceCount: payloads.length,
							usedLlm,
							usedMapReduce,
							mapReduceChunks,
							autoLinkedCount,
							relatedLinksCount,
							frontmatter,
							content: fullMarkdown,
						},
						null,
						2,
					),
				},
			],
		};
	}

	const saved = await saveCaptureNote({
		app: ctx.plugin.app,
		title: noteTitle,
		bodyMarkdown,
		fullMarkdown,
		targetFolder,
		outputMode: 'save-only',
		filenamePattern: prefs.filenamePattern,
		sourceType: payloads.length > 1 ? 'multi-source' : payloads[0].type,
	});

	return {
		content: [
			{
				type: 'text',
				text: JSON.stringify(
					{
						dryRun: false,
						createdPath: saved.filePath,
						title: noteTitle,
						templateId,
						sourceCount: payloads.length,
						usedLlm,
						usedMapReduce,
						mapReduceChunks,
						autoLinkedCount,
						relatedLinksCount,
					},
					null,
					2,
				),
			},
		],
	};
};

/**
 * captureToNoteHandler.ts
 *
 * MCP `capture_sources_to_note` Pro 도구 핸들러.
 * 권한·경로·민감경로 보안 가드를 검증한 뒤 헤드리스 공용 파이프라인을 통해
 * 소스 추출·본문 생성·위키링크 보강·볼트 노트 저장(또는 dryRun 미리보기)을 수행합니다.
 */

import { getStringOptArg } from '../../../core/mcp/server/handlerHelpers';
import { isProtectedWritePath } from '../../../core/mcp/server/handlers/utils/writeHandlerUtils';
import type { PathGuard } from '../../../core/mcp/server/pathGuard';
import { assertProToolAccess } from '../../../core/mcp/server/proToolGuard';
import type { ToolArguments, ToolHandlerContext, ToolResult } from '../../../core/mcp/server/toolTypes';
import type { CaptureTemplateId, ExtractedSourcePayload } from '../../../shared/types/capture.types';
import { isSensitiveConfigPath } from '../../../shared/utils/exclusions';
import { sanitizeFilePath } from '../../../shared/utils/fileUtils';
import { resolveSourceCapturePreferences } from '../capturePreferences';
import { CaptureAbortError } from '../extractors/sourceDetector';
import {
	CaptureNoLlmProviderError,
	generateCaptureBodyMarkdown,
} from '../services/captureBodyGenerator';
import {
	createEmptyCustomTemplateContext,
	enrichAndAssembleCaptureDraft,
	resolveLoadedCustomTemplate,
} from '../services/captureDraftAssembler';
import { getCaptureTemplateDefinition } from '../templates/captureTemplates';
import { loadVaultTemplateContent } from '../templates/customTemplateResolver';
import { saveCaptureNote } from '../writer/captureNoteWriter';
import { extractPayloadForCapture } from './mcpSourceResolver';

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

	const explicitTargetFolder = getStringOptArg(args, 'targetFolder');
	const rawTargetFolder = explicitTargetFolder ?? prefs.defaultFolder ?? '';
	let targetFolder = rawTargetFolder.trim()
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
	const customCtx =
		templateId === 'custom' && preloadedCustomTemplate
			? resolveLoadedCustomTemplate(ctx.plugin.app, preloadedCustomTemplate, primaryTitle, payloads)
			: createEmptyCustomTemplateContext();

	if (!explicitTargetFolder && customCtx.templateFolderOverride) {
		const overrideProbePath = `${customCtx.templateFolderOverride}/capture-probe.md`;
		if (
			isProtectedWritePath(overrideProbePath, ctx.plugin.app) ||
			(!dryRun && !pathGuard.isAgentPathAllowed(overrideProbePath, ctx.plugin))
		) {
			return {
				isError: true,
				content: [
					{
						type: 'text',
						text: `Template folder override is protected or excluded by path settings: ${customCtx.templateFolderOverride}`,
					},
				],
			};
		}
		targetFolder = customCtx.templateFolderOverride;
	}

	// 3. 본문 생성 (clipping 또는 LLM / Map-Reduce)
	let generated;
	try {
		generated = await generateCaptureBodyMarkdown({
			app: ctx.plugin.app,
			plugin: ctx.plugin,
			templateId,
			templateDef,
			isPro: true,
			payloads,
			customTemplateContent: customCtx.customTemplateContent,
			refinementInstruction: instruction,
			signal: ctx.signal,
			enforceMinMapReduceTokens: true,
			noLlmProviderErrorMessage: 'No LLM provider/model configured for Source-to-Note synthesis.',
		});
	} catch (err) {
		if (err instanceof CaptureNoLlmProviderError) {
			return {
				isError: true,
				content: [{ type: 'text', text: err.message }],
			};
		}
		if (err instanceof CaptureAbortError || ctx.signal?.aborted) {
			return {
				isError: true,
				content: [{ type: 'text', text: 'Source capture aborted.' }],
			};
		}
		throw err;
	}

	// 4. 위키링크·시맨틱 연관 노트 연결(pathGuard 필터 적용) 및 프론트매터·마크다운 조립
	let assembled;
	try {
		assembled = await enrichAndAssembleCaptureDraft({
			app: ctx.plugin.app,
			plugin: ctx.plugin,
			isPro: true,
			templateId,
			autoWikiLink,
			primaryTitle,
			titleOverride,
			payloads,
			bodyMarkdown: generated.bodyMarkdown,
			customTemplateFrontmatter: customCtx.customTemplateFrontmatter,
			hasContentSlot: customCtx.hasContentSlot,
			hasLinksSlot: customCtx.hasLinksSlot,
			rawContent: customCtx.rawContent,
			signal: ctx.signal,
			suggestSemanticWhenAutoWikiLinkDisabled: false,
			filterSuggestionPath: (path) => pathGuard.isAgentPathAllowed(path, ctx.plugin),
		});
	} catch (err) {
		if (err instanceof CaptureAbortError || ctx.signal?.aborted) {
			return {
				isError: true,
				content: [{ type: 'text', text: 'Source capture aborted.' }],
			};
		}
		throw err;
	}

	// 5. 미리보기 반환 또는 저장
	if (dryRun) {
		return {
			content: [
				{
					type: 'text',
					text: JSON.stringify(
						{
							dryRun: true,
							title: assembled.title,
							targetFolder,
							templateId,
							sourceCount: payloads.length,
							usedLlm: generated.usedLlm,
							usedMapReduce: generated.usedMapReduce,
							mapReduceChunks: generated.mapReduceChunks,
							autoLinkedCount: assembled.autoLinkedCount,
							relatedLinksCount: assembled.relatedLinksCount,
							frontmatter: assembled.frontmatter,
							content: assembled.fullMarkdown,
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
		title: assembled.title,
		bodyMarkdown: assembled.bodyMarkdown,
		fullMarkdown: assembled.fullMarkdown,
		targetFolder,
		outputMode: 'save-only',
		filenamePattern: customCtx.templateFilenamePatternOverride || prefs.filenamePattern,
		sourceType: payloads.length > 1 ? 'multi-source' : payloads[0].type,
		author: payloads.length === 1 ? payloads[0]?.author : undefined,
		templateId,
	});

	return {
		content: [
			{
				type: 'text',
				text: JSON.stringify(
					{
						dryRun: false,
						createdPath: saved.filePath,
						title: assembled.title,
						templateId,
						sourceCount: payloads.length,
						usedLlm: generated.usedLlm,
						usedMapReduce: generated.usedMapReduce,
						mapReduceChunks: generated.mapReduceChunks,
						autoLinkedCount: assembled.autoLinkedCount,
						relatedLinksCount: assembled.relatedLinksCount,
					},
					null,
					2,
				),
			},
		],
	};
};

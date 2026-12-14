/**
 * extractSourceHandler.ts
 *
 * MCP `extract_source_content` Pro 도구 핸들러.
 * LLM 호출 없이 외부 URL(YouTube·재생목록·웹 페이지) 또는 볼트 문서를 추출합니다.
 */

import { getNumberArg, getStringOptArg } from '../../../core/mcp/server/handlerHelpers';
import type { PathGuard } from '../../../core/mcp/server/pathGuard';
import { assertProToolAccess } from '../../../core/mcp/server/proToolGuard';
import type { ToolArguments, ToolHandlerContext, ToolResult } from '../../../core/mcp/server/toolTypes';
import type { CaptureSourceItem } from '../../../shared/types/capture.types';
import { extractDocumentSource } from '../extractors/documentExtractor';
import { detectUrlSourceType, validateExternalUrl } from '../extractors/sourceDetector';
import { fetchAndExtractWebPage } from '../extractors/webExtractor';
import { extractYouTubeTranscript, fetchYouTubePlaylistVideos } from '../extractors/youtubeExtractor';
import { truncateExtractedContent, validateAndResolveVaultDocument } from './mcpSourceResolver';

const MAX_EXTRACT_CHARS = 80000;
const MIN_EXTRACT_CHARS = 100;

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
			const sliced = truncateExtractedContent(rawText, maxChars);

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

		const sliced = truncateExtractedContent(webRes.markdownText, maxChars);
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
	const resolvedDoc = validateAndResolveVaultDocument(source, ctx, pathGuard, {
		includeSourceInErrors: false,
	});
	if ('errorResult' in resolvedDoc) {
		return resolvedDoc.errorResult;
	}

	const { file: abstractFile, path, ext } = resolvedDoc;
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
	const sliced = truncateExtractedContent(extractedText, maxChars);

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

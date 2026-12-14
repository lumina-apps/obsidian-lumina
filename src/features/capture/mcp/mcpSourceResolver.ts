/**
 * mcpSourceResolver.ts
 *
 * Pro MCP Source-to-Note 핸들러 전용 URL/볼트 문서 보안 검증 및 소스 추출 헬퍼.
 * (`captureStore` 상태를 변경하지 않는 헤드리스 전용 유틸리티)
 */

import { TFile } from 'obsidian';
import { blockIfPathNotAllowed } from '../../../core/mcp/server/handlerHelpers';
import type { PathGuard } from '../../../core/mcp/server/pathGuard';
import type { ToolHandlerContext, ToolResult } from '../../../core/mcp/server/toolTypes';
import type { CaptureSourceItem, ExtractedSourcePayload } from '../../../shared/types/capture.types';
import { isSensitiveConfigPath } from '../../../shared/utils/exclusions';
import { sanitizeFilePath } from '../../../shared/utils/fileUtils';
import {
	ALL_CAPTURE_DOCUMENT_EXTENSIONS,
	extractDocumentSource,
	extractPdfSourceWithMeta,
} from '../extractors/documentExtractor';
import { detectUrlSourceType, validateExternalUrl } from '../extractors/sourceDetector';
import { fetchAndExtractWebPage } from '../extractors/webExtractor';
import { extractYouTubeTranscript } from '../extractors/youtubeExtractor';

/**
 * 추출된 본문 텍스트를 `maxChars` 상한으로 자르고 잘림 여부를 반환합니다.
 */
export function truncateExtractedContent(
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
 * 볼트 내부 문서 경로의 보안(민감 경로·제외 경로)·존재 여부·지원 확장자를 검증하고 `TFile`을 해석합니다.
 */
export function validateAndResolveVaultDocument(
	source: string,
	ctx: ToolHandlerContext,
	pathGuard: PathGuard,
	options?: { includeSourceInErrors?: boolean },
): { file: TFile; path: string; ext: string } | { errorResult: ToolResult } {
	const includeSource = options?.includeSourceInErrors ?? false;
	const path = sanitizeFilePath(source, false, ctx.plugin.app);
	if (!path) {
		return {
			errorResult: {
				isError: true,
				content: [
					{
						type: 'text',
						text: includeSource ? `Invalid vault file path: ${source}` : 'Invalid vault file path.',
					},
				],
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
	if (excluded) {
		return { errorResult: excluded };
	}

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
						text: includeSource
							? `Unsupported document extension ".${ext}" (${path}). Supported: pdf, docx, epub, pptx.`
							: `Unsupported document extension ".${ext}". Supported extensions: pdf, docx, epub, pptx (use read_note for markdown/text notes).`,
					},
				],
			},
		};
	}

	return { file: abstractFile, path, ext };
}

/**
 * `capture_sources_to_note`용 단일 소스 입력(URL 또는 볼트 문서 경로)을 검증하고 페이로드를 추출합니다.
 */
export async function extractPayloadForCapture(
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
					thumbnailUrl: res.meta.thumbnailUrl,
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
				thumbnailUrl: webRes.metadata.thumbnailUrl,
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

	const resolvedDoc = validateAndResolveVaultDocument(source, ctx, pathGuard, {
		includeSourceInErrors: true,
	});
	if ('errorResult' in resolvedDoc) {
		return { errorResult: resolvedDoc.errorResult };
	}

	const { file: abstractFile, path, ext } = resolvedDoc;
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

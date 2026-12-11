/**
 * webExtractor.ts
 *
 * 웹페이지 HTML을 가져와 본문 영역만 정제한 뒤 Obsidian 내장 `htmlToMarkdown`으로 변환합니다.
 * 로그인 벽/403/429/빈 SPA 페이지에서는 우회하지 않고 수동 붙여넣기 폴백 상태를 반환합니다.
 */

import { htmlToMarkdown } from 'obsidian';
import { t } from '../../../shared/locales/helpers';
import type { CaptureSourceMetadata } from '../../../shared/types/capture.types';
import { CaptureAbortError, requestUrlWithAbort, validateExternalUrl } from './sourceDetector';

const MAX_RAW_HTML_CHARS = 2 * 1024 * 1024;
const MAX_EXTRACTED_TEXT_CHARS = 80_000;
const MIN_MEANINGFUL_TEXT_CHARS = 80;

const ALLOWED_WEB_TEXT_MIME_TYPES = new Set([
	'text/html',
	'application/xhtml+xml',
	'text/plain',
	'text/markdown',
	'application/xml',
	'text/xml',
]);

/** 웹 추출 결과 */
export interface WebExtractResult {
	/** 추출 성공 여부 */
	ok: boolean;
	/** 추출된 메타데이터 */
	metadata: CaptureSourceMetadata;
	/** 마크다운 변환 본문 */
	markdownText: string;
	/** 차단/SPA 등으로 수동 붙여넣기가 필요한지 여부 */
	needsManualInput: boolean;
	/** 길이 상한으로 본문 일부가 생략되었는지 여부 */
	truncated?: boolean;
	/** 사용자 안내 메시지 */
	message?: string;
}

const NOISE_SELECTORS =
	'script, style, nav, footer, aside, noscript, iframe, svg, form, [role="navigation"], [role="banner"], [role="complementary"], [aria-hidden="true"]';

/**
 * HTML 문서에서 Readability 스타일 휴리스틱으로 핵심 본문 요소를 선택합니다.
 */
function selectMainContentElement(doc: Document): HTMLElement | null {
	const directCandidate = doc.querySelector('article, main, [role="main"]');
	if (directCandidate && directCandidate.instanceOf(HTMLElement) && (directCandidate.textContent?.trim().length ?? 0) >= 120) {
		return directCandidate;
	}

	let bestEl: HTMLElement | null = doc.body;
	let bestScore = 0;
	const candidates = doc.body?.querySelectorAll('section, div, article, main') ?? [];
	for (const node of Array.from(candidates)) {
		if (!node.instanceOf(HTMLElement)) continue;
		const textLen = node.textContent?.trim().length ?? 0;
		if (textLen < 120) continue;
		const paragraphCount = node.querySelectorAll('p, li, pre, h1, h2, h3').length;
		const linkTextLen = Array.from(node.querySelectorAll('a'))
			.reduce((sum, a) => sum + (a.textContent?.length ?? 0), 0);
		const linkDensity = textLen > 0 ? linkTextLen / textLen : 1;
		const score = textLen * (1 - Math.min(0.85, linkDensity)) + paragraphCount * 40;
		if (score > bestScore) {
			bestScore = score;
			bestEl = node;
		}
	}

	return bestEl ?? doc.body ?? null;
}

/**
 * 정제된 본문 내 상대 경로 링크/이미지를 절대 URL로 보정합니다.
 */
function resolveRelativeUrls(root: HTMLElement, baseUrl: string): void {
	root.querySelectorAll('a[href]').forEach((anchor) => {
		const href = anchor.getAttribute('href');
		if (!href || href.startsWith('#') || href.startsWith('javascript:')) return;
		try {
			anchor.setAttribute('href', new URL(href, baseUrl).toString());
		} catch {
			// 잘못된 href는 원본 유지
		}
	});

	root.querySelectorAll('img[src]').forEach((img) => {
		const src = img.getAttribute('src');
		if (!src || src.startsWith('data:')) return;
		try {
			img.setAttribute('src', new URL(src, baseUrl).toString());
		} catch {
			// 잘못된 src는 원본 유지
		}
	});
}

function getHeaderValue(headers: Record<string, string> | undefined, targetName: string): string {
	if (!headers) return '';
	const targetLower = targetName.toLowerCase();
	for (const [key, val] of Object.entries(headers)) {
		if (key.toLowerCase() === targetLower) {
			return val;
		}
	}
	return '';
}

function extractMetaTag(doc: Document, selectors: string[]): string | undefined {
	for (const sel of selectors) {
		const content = doc.querySelector(sel)?.getAttribute('content')?.trim();
		if (content) return content;
	}
	return undefined;
}

/**
 * HTML 문자열을 정제해 메타데이터와 마크다운 본문으로 변환합니다.
 */
export function extractMarkdownFromHtml(html: string, sourceUrl: string): WebExtractResult {
	const clippedHtml = html.length > MAX_RAW_HTML_CHARS ? html.slice(0, MAX_RAW_HTML_CHARS) : html;
	const doc = new DOMParser().parseFromString(clippedHtml, 'text/html');

	const title =
		extractMetaTag(doc, ['meta[property="og:title"]', 'meta[name="twitter:title"]']) ||
		doc.title?.trim() ||
		sourceUrl;
	const author = extractMetaTag(doc, [
		'meta[name="author"]',
		'meta[property="article:author"]',
	]);
	const publishedAt = extractMetaTag(doc, [
		'meta[property="article:published_time"]',
		'meta[name="date"]',
	]);

	doc.querySelectorAll(NOISE_SELECTORS).forEach((el) => el.remove());

	// 사이트 최상위·레이아웃 헤더는 제거하되, 기사·본문 내부의 제목·부제용 <header>는 보존
	doc.querySelectorAll('header').forEach((el) => {
		if (!el.closest('article, main, [role="main"]')) {
			el.remove();
		}
	});

	const mainEl = selectMainContentElement(doc);
	if (!mainEl) {
		return {
			ok: false,
			needsManualInput: true,
			markdownText: '',
			metadata: {
				title,
				author,
				publishedAt,
				fallbackReason: 'empty-spa',
			},
			message: t('sourceCapture.errors.webEmptyBody'),
		};
	}

	resolveRelativeUrls(mainEl, sourceUrl);
	let markdown = htmlToMarkdown(mainEl).trim();
	if (!markdown) {
		markdown = (mainEl.textContent ?? '').replace(/\s+/g, ' ').trim();
	}

	if (markdown.length < MIN_MEANINGFUL_TEXT_CHARS) {
		return {
			ok: false,
			needsManualInput: true,
			markdownText: '',
			metadata: {
				title,
				author,
				publishedAt,
				fallbackReason: 'empty-spa',
			},
			message: t('sourceCapture.errors.webSpaOrLogin'),
		};
	}

	let truncated = false;
	if (markdown.length > MAX_EXTRACTED_TEXT_CHARS) {
		truncated = true;
		markdown =
			markdown.slice(0, MAX_EXTRACTED_TEXT_CHARS) +
			`\n\n${t('sourceCapture.errors.webTruncatedSuffix')}`;
	}

	const wordCount = markdown.split(/\s+/).filter(Boolean).length;
	const readingTimeMin = Math.max(1, Math.ceil(wordCount / 220));

	return {
		ok: true,
		needsManualInput: false,
		truncated,
		markdownText: markdown,
		metadata: {
			title,
			author,
			publishedAt,
			readingTimeMin,
			truncated,
		},
	};
}

/**
 * 외부 웹 URL을 가져와 본문 마크다운 및 메타데이터를 추출합니다.
 */
export async function fetchAndExtractWebPage(
	rawUrl: string,
	signal?: AbortSignal,
): Promise<WebExtractResult> {
	const validation = validateExternalUrl(rawUrl);
	if (!validation.valid) {
		return {
			ok: false,
			needsManualInput: false,
			markdownText: '',
			metadata: { title: rawUrl, fallbackReason: 'fetch-error' },
			message: validation.reason,
		};
	}

	const targetUrl = validation.url.toString();

	try {
		const res = await requestUrlWithAbort(
			{
				url: targetUrl,
				method: 'GET',
				throw: false,
			},
			signal,
			15000,
		);

		const contentType = getHeaderValue(res.headers, 'content-type').toLowerCase();
		if (contentType.includes('application/pdf')) {
			return {
				ok: false,
				needsManualInput: true,
				markdownText: '',
				metadata: { title: targetUrl, fallbackReason: 'pdf-url' },
				message: t('sourceCapture.errors.webPdfUrl'),
			};
		}

		if (res.status === 401 || res.status === 403 || res.status === 429) {
			return {
				ok: false,
				needsManualInput: true,
				markdownText: '',
				metadata: { title: targetUrl, fallbackReason: 'blocked-or-paywall' },
				message: t('sourceCapture.errors.webAccessDenied', { status: res.status }),
			};
		}

		if (res.status < 200 || res.status >= 300 || !res.text) {
			return {
				ok: false,
				needsManualInput: true,
				markdownText: '',
				metadata: { title: targetUrl, fallbackReason: 'fetch-error' },
				message: t('sourceCapture.errors.webHttpFailed', { status: res.status }),
			};
		}

		// content-type이 명시된 경우 HTML/텍스트 계열이 아닌 바이너리(이미지·아카이브 등) 파싱 차단
		const mimeType = contentType.split(';')[0]?.trim() ?? '';
		if (mimeType && !ALLOWED_WEB_TEXT_MIME_TYPES.has(mimeType)) {
			return {
				ok: false,
				needsManualInput: true,
				markdownText: '',
				metadata: { title: targetUrl, fallbackReason: 'fetch-error' },
				message: t('sourceCapture.errors.webUnsupportedContentType', {
					contentType: mimeType,
				}),
			};
		}

		return extractMarkdownFromHtml(res.text, targetUrl);
	} catch (err) {
		if (err instanceof CaptureAbortError) {
			throw err;
		}
		return {
			ok: false,
			needsManualInput: true,
			markdownText: '',
			metadata: { title: targetUrl, fallbackReason: 'fetch-error' },
			message: err instanceof Error ? err.message : String(err),
		};
	}
}

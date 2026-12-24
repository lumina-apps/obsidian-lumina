/**
 * webPageExtractor.ts
 *
 * 범용 외부 URL SSRF 검증, AbortSignal/타임아웃 지원 `requestUrl` 래퍼,
 * 그리고 HTML 본문 정제 및 Obsidian 내장 `htmlToMarkdown` 변환 유틸리티입니다.
 * `features/capture`와 `features/research`가 공용으로 사용합니다.
 */

import { htmlToMarkdown, requestUrl, type RequestUrlParam, type RequestUrlResponse } from 'obsidian';
import { t } from '../../shared/locales/helpers';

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

const NOISE_SELECTORS =
	'script, style, nav, footer, aside, noscript, iframe, svg, form, [role="navigation"], [role="banner"], [role="complementary"], [aria-hidden="true"]';

/** 중단(Abort)으로 인한 웹 요청 취소 오류 클래스 */
export class WebFetchAbortError extends Error {
	constructor(message?: string) {
		super(message ?? t('sourceCapture.errors.aborted'));
		this.name = 'CaptureAbortError';
	}
}

/** 추출 실패 폴백 사유 */
export type WebExtractFallbackReason =
	| 'no-captions'
	| 'blocked-or-paywall'
	| 'empty-spa'
	| 'pdf-url'
	| 'fetch-error';

/** 범용 웹페이지 메타데이터 */
export interface WebPageMetadata {
	/** 제목 */
	title?: string;
	/** 작성자 */
	author?: string;
	/** 발행일 */
	publishedAt?: string;
	/** 예상 읽기 시간 (분) */
	readingTimeMin?: number;
	/** 길이 상한 절단 여부 */
	truncated?: boolean;
	/** 실패·폴백 사유 */
	fallbackReason?: WebExtractFallbackReason;
	/** 실패 시 HTTP 상태 코드 */
	fallbackHttpStatus?: number;
}

/** 웹 본문 추출 결과 */
export interface WebPageExtractResult {
	/** 추출 성공 여부 */
	ok: boolean;
	/** 추출된 메타데이터 */
	metadata: WebPageMetadata;
	/** 마크다운 변환 본문 */
	markdownText: string;
	/** 차단/SPA 등으로 수동 입력이 필요한지 여부 */
	needsManualInput: boolean;
	/** 길이 상한으로 본문 일부가 생략되었는지 여부 */
	truncated?: boolean;
	/** 사용자 안내 메시지 */
	message?: string;
}

/**
 * IPv4/IPv6 루프백·사설망·링크로컬 호스트 여부를 검사합니다.
 */
function isPrivateOrLoopbackHost(hostname: string): boolean {
	const host = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
	if (!host) return true;

	if (
		host === 'localhost' ||
		host.endsWith('.localhost') ||
		host.endsWith('.local') ||
		host === '0.0.0.0' ||
		host === '::1' ||
		host === '::' ||
		host.startsWith('::ffff:') ||
		(host.includes(':') && (host.startsWith('fe80:') || host.startsWith('fc') || host.startsWith('fd')))
	) {
		return true;
	}

	const ipv4Match = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
	if (ipv4Match) {
		const octets = [
			Number(ipv4Match[1]),
			Number(ipv4Match[2]),
			Number(ipv4Match[3]),
			Number(ipv4Match[4]),
		];
		if (octets.some((o) => !Number.isFinite(o) || o < 0 || o > 255)) {
			return true;
		}
		const [a, b] = octets;
		if (a === 0 || a === 10 || a === 127) return true;
		if (a === 169 && b === 254) return true;
		if (a === 172 && b >= 16 && b <= 31) return true;
		if (a === 192 && b === 168) return true;
	}

	return false;
}

/**
 * 외부 URL의 스킴(`http`/`https`) 및 SSRF 위험 호스트를 검증합니다.
 */
export function validateExternalUrl(rawUrl: string): { valid: true; url: URL } | { valid: false; reason: string } {
	const trimmed = rawUrl.trim();
	if (!trimmed) {
		return { valid: false, reason: t('sourceCapture.errors.urlEmpty') };
	}

	let parsed: URL;
	try {
		parsed = new URL(trimmed);
	} catch {
		return { valid: false, reason: t('sourceCapture.errors.urlInvalidFormat') };
	}

	if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
		return {
			valid: false,
			reason: t('sourceCapture.errors.urlUnsupportedProtocol', { protocol: parsed.protocol }),
		};
	}

	if (isPrivateOrLoopbackHost(parsed.hostname)) {
		return { valid: false, reason: t('sourceCapture.errors.urlPrivateHostBlocked') };
	}

	return { valid: true, url: parsed };
}

/**
 * Obsidian `requestUrl`을 AbortSignal과 타임아웃으로 안전하게 감싸 즉시 중단 가능하도록 실행합니다.
 * 취소 이후 백그라운드 요청의 지연 거부(Unhandled Rejection)를 방지합니다.
 */
export async function requestUrlWithAbort(
	param: RequestUrlParam,
	signal?: AbortSignal,
	timeoutMs: number = 15000,
): Promise<RequestUrlResponse> {
	if (signal?.aborted) {
		throw new WebFetchAbortError();
	}

	const reqPromise = requestUrl(param);
	// 취소 후 뒤늦게 발생하는 reject가 전역 UnhandledRejection으로 번지지 않도록 흡수
	reqPromise.catch(() => {});

	return await new Promise<RequestUrlResponse>((resolve, reject) => {
		let settled = false;
		let timer: number | null = null;

		const cleanup = () => {
			if (timer !== null && typeof window !== 'undefined') {
				window.clearTimeout(timer);
				timer = null;
			}
			if (signal) {
				signal.removeEventListener('abort', onAbort);
			}
		};

		const onAbort = () => {
			if (settled) return;
			settled = true;
			cleanup();
			reject(new WebFetchAbortError());
		};

		if (signal) {
			signal.addEventListener('abort', onAbort, { once: true });
		}

		if (timeoutMs > 0 && typeof window !== 'undefined') {
			timer = window.setTimeout(() => {
				if (settled) return;
				settled = true;
				cleanup();
				reject(
					new Error(
						t('sourceCapture.errors.requestTimeout', {
							seconds: Math.round(timeoutMs / 1000),
						}),
					),
				);
			}, timeoutMs);
		}

		reqPromise.then(
			(res) => {
				if (settled) return;
				settled = true;
				cleanup();
				if (signal?.aborted) {
					reject(new WebFetchAbortError());
					return;
				}
				resolve(res);
			},
			(err: unknown) => {
				if (settled) return;
				settled = true;
				cleanup();
				reject(err instanceof Error ? err : new Error(String(err)));
			},
		);
	});
}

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
export function extractMarkdownFromHtml(html: string, sourceUrl: string): WebPageExtractResult {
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
): Promise<WebPageExtractResult> {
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
				metadata: { title: targetUrl, fallbackReason: 'blocked-or-paywall', fallbackHttpStatus: res.status },
				message: t('sourceCapture.errors.webAccessDenied', { status: res.status }),
			};
		}

		if (res.status < 200 || res.status >= 300 || !res.text) {
			return {
				ok: false,
				needsManualInput: true,
				markdownText: '',
				metadata: { title: targetUrl, fallbackReason: 'fetch-error', fallbackHttpStatus: res.status },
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
		if (err instanceof WebFetchAbortError) {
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

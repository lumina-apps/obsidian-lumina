/**
 * sourceDetector.ts
 *
 * URL 유형 판별(YouTube / YouTube Playlist / 일반 웹), SSRF 기초 방어,
 * 그리고 AbortSignal을 지원하지 않는 Obsidian `requestUrl`을 안전하게 취소·타임아웃 래핑합니다.
 */

import { requestUrl, type RequestUrlParam, type RequestUrlResponse } from 'obsidian';
import { t } from '../../../shared/locales/helpers';

/** URL 감지 결과 유형 */
export type DetectedUrlKind = 'youtube' | 'youtube-playlist' | 'web' | 'invalid';

/** URL 감지 상세 결과 */
export interface DetectedUrlResult {
	/** 판별된 URL 유형 */
	kind: DetectedUrlKind;
	/** 정규화된 URL */
	normalizedUrl: string;
	/** YouTube 동영상 ID (youtube인 경우) */
	videoId?: string;
	/** YouTube 재생목록 ID (playlist 파라미터가 있는 경우) */
	playlistId?: string;
	/** 무효 또는 차단된 URL 사유 */
	errorReason?: string;
}

/** 중단(Abort)으로 인한 요청 취소 오류 클래스 */
export class CaptureAbortError extends Error {
	constructor(message?: string) {
		super(message ?? t('sourceCapture.errors.aborted'));
		this.name = 'CaptureAbortError';
	}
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
 * 다양한 형태의 YouTube URL에서 11자리 동영상 ID를 추출합니다.
 */
export function extractYouTubeVideoId(url: URL): string | null {
	const host = url.hostname.toLowerCase().replace(/^www\./, '').replace(/^m\./, '');
	if (host === 'youtu.be') {
		const id = url.pathname.split('/').filter(Boolean)[0] ?? '';
		return /^[a-zA-Z0-9_-]{11}$/.test(id) ? id : null;
	}

	if (host === 'youtube.com' || host === 'youtube-nocookie.com' || host === 'music.youtube.com') {
		const vParam = url.searchParams.get('v');
		if (vParam && /^[a-zA-Z0-9_-]{11}$/.test(vParam)) {
			return vParam;
		}

		const parts = url.pathname.split('/').filter(Boolean);
		if (parts.length >= 2 && (parts[0] === 'shorts' || parts[0] === 'embed' || parts[0] === 'live' || parts[0] === 'v')) {
			const candidate = parts[1];
			return /^[a-zA-Z0-9_-]{11}$/.test(candidate) ? candidate : null;
		}
	}

	return null;
}

/**
 * 입력된 URL 문자열을 검증하고 YouTube / 재생목록 / 일반 웹 유형으로 분류합니다.
 */
export function detectUrlSourceType(rawUrl: string): DetectedUrlResult {
	const validation = validateExternalUrl(rawUrl);
	if (!validation.valid) {
		return {
			kind: 'invalid',
			normalizedUrl: rawUrl.trim(),
			errorReason: validation.reason,
		};
	}

	const { url } = validation;
	const host = url.hostname.toLowerCase().replace(/^www\./, '').replace(/^m\./, '');
	const isYoutubeHost =
		host === 'youtu.be' ||
		host === 'youtube.com' ||
		host === 'youtube-nocookie.com' ||
		host === 'music.youtube.com';

	if (isYoutubeHost) {
		const videoId = extractYouTubeVideoId(url);
		const playlistId = url.searchParams.get('list')?.trim() || undefined;
		if (!videoId && playlistId && url.pathname.startsWith('/playlist')) {
			return {
				kind: 'youtube-playlist',
				normalizedUrl: url.toString(),
				playlistId,
			};
		}
		if (videoId) {
			return {
				kind: 'youtube',
				normalizedUrl: url.toString(),
				videoId,
				playlistId,
			};
		}
	}

	return {
		kind: 'web',
		normalizedUrl: url.toString(),
	};
}

/**
 * 여러 줄로 입력된 URL 목록에서 빈 줄을 제거해 추출합니다.
 */
export function parseUrlLines(rawInput: string): string[] {
	return rawInput
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter((line) => line.length > 0);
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
		throw new CaptureAbortError();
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
			reject(new CaptureAbortError());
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
					reject(new CaptureAbortError());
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

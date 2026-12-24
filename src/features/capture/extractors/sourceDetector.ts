/**
 * sourceDetector.ts
 *
 * URL 유형 판별(YouTube / YouTube Playlist / 일반 웹) 유틸리티.
 * SSRF 기초 방어와 AbortSignal/타임아웃 지원 `requestUrlWithAbort`는
 * 공용 모듈 `src/core/web/webPageExtractor.ts`에서 재내보내기합니다.
 */

import {
	WebFetchAbortError,
	requestUrlWithAbort,
	validateExternalUrl,
} from '../../../core/web/webPageExtractor';

export { WebFetchAbortError as CaptureAbortError, requestUrlWithAbort, validateExternalUrl };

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

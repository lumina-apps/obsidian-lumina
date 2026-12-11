/**
 * youtubePlaylistExtractor.ts
 *
 * YouTube 재생목록 HTML 파싱 및 개별 영상 목록 조회를 담당합니다 (Pro 전용).
 */

import { requestUrlWithAbort } from './sourceDetector';
import { findBalancedJsonEnd } from './youtubeCaptionParser';
import { resolveYouTubeLocale } from './youtubeLocale';

/** YouTube 재생목록에서 추출한 개별 영상 항목 */
export interface PlaylistVideoEntry {
	/** 11자리 영상 ID */
	videoId: string;
	/** 영상 제목 */
	title: string;
	/** 정규화된 시청 URL */
	url: string;
}

/**
 * YouTube 재생목록 HTML에서 `playlistVideoRenderer` JSON 블록을 균형 괄호 스캐너로 안전하게 추출합니다.
 */
export function extractPlaylistVideosFromHtml(
	html: string,
	maxItems: number = 10,
): PlaylistVideoEntry[] {
	if (!html || maxItems <= 0) return [];
	const entries: PlaylistVideoEntry[] = [];
	const seenIds = new Set<string>();
	const marker = '"playlistVideoRenderer":';
	let searchIdx = 0;

	while (entries.length < maxItems) {
		const idx = html.indexOf(marker, searchIdx);
		if (idx === -1) break;
		const start = html.indexOf('{', idx + marker.length);
		if (start === -1) break;

		const end = findBalancedJsonEnd(html, start);
		if (end === -1) break;
		searchIdx = end + 1;

		try {
			const obj = JSON.parse(html.slice(start, end + 1)) as {
				videoId?: string;
				title?: {
					simpleText?: string;
					runs?: Array<{ text?: string }>;
				};
			};
			const videoId = obj.videoId?.trim();
			if (!videoId || !/^[a-zA-Z0-9_-]{11}$/.test(videoId) || seenIds.has(videoId)) {
				continue;
			}
			seenIds.add(videoId);
			const title =
				obj.title?.simpleText?.trim() ||
				obj.title?.runs?.map((r) => r.text ?? '').join('').trim() ||
				`YouTube (${videoId})`;
			entries.push({
				videoId,
				title,
				url: `https://www.youtube.com/watch?v=${videoId}`,
			});
		} catch {
			// 손상된 단일 블록은 건너뛰고 다음 항목 탐색
		}
	}

	return entries;
}

/**
 * YouTube 재생목록 URL 페이지를 조회해 개별 영상 URL 목록을 반환합니다 (Pro 전용).
 */
export async function fetchYouTubePlaylistVideos(
	playlistId: string,
	options?: { maxItems?: number; preferredLangs?: readonly string[]; signal?: AbortSignal },
): Promise<PlaylistVideoEntry[]> {
	const maxItems = options?.maxItems ?? 10;
	const ytLocale = resolveYouTubeLocale(options?.preferredLangs);
	const res = await requestUrlWithAbort(
		{
			url: `https://www.youtube.com/playlist?list=${encodeURIComponent(playlistId)}&hl=${encodeURIComponent(ytLocale.hl)}`,
			method: 'GET',
			headers: {
				'Accept-Language': ytLocale.acceptLanguage,
			},
			throw: false,
		},
		options?.signal,
		12000,
	);
	if (res.status < 200 || res.status >= 300 || !res.text) {
		return [];
	}
	return extractPlaylistVideosFromHtml(res.text, maxItems);
}

/**
 * youtubeExtractor.ts
 *
 * Obsidian `requestUrl`만을 사용해 YouTube 메타데이터와 자막 트랙을 추출합니다.
 * - Watch HTML `ytInitialPlayerResponse` → InnerTube(ANDROID / WEB_EMBEDDED_PLAYER) → oEmbed 메타 폴백
 * - 세션 캐시로 프리페치 결과를 생성 단계에서 그대로 재사용해 429 중복 요청을 방지합니다.
 */

import type {
	CaptureSourceMetadata,
	TranscriptSegment,
} from '../../../shared/types/capture.types';
import { debugLogger } from '../../../shared/debugLogger';
import { t } from '../../../shared/locales/helpers';
import { CaptureAbortError, requestUrlWithAbort } from './sourceDetector';
import {
	type CachedCaptionTrack,
	type CachedYouTubeMeta,
	type PlayerResponseShape,
	extractPlayerResponseFromHtml,
	formatCaptionTrackKey,
	formatTimestampSec,
	parsePlayerMeta,
	parseYouTubeCaptionPayload,
	selectBestCaptionTrack,
} from './youtubeCaptionParser';
import { resolveYouTubeLocale } from './youtubeLocale';
import {
	type PlaylistVideoEntry,
	extractPlaylistVideosFromHtml,
	fetchYouTubePlaylistVideos as fetchYouTubePlaylistVideosImpl,
} from './youtubePlaylistExtractor';

export type { CachedCaptionTrack, CachedYouTubeMeta, PlaylistVideoEntry };
export {
	extractPlayerResponseFromHtml,
	extractPlaylistVideosFromHtml,
	formatCaptionTrackKey,
	formatTimestampSec,
	parseYouTubeCaptionPayload,
	selectBestCaptionTrack,
};

/**
 * YouTube 재생목록 URL 페이지를 조회해 개별 영상 URL 목록을 반환합니다 (Pro 전용).
 */
export async function fetchYouTubePlaylistVideos(
	playlistId: string,
	options?: { maxItems?: number; preferredLangs?: readonly string[]; signal?: AbortSignal },
): Promise<PlaylistVideoEntry[]> {
	return fetchYouTubePlaylistVideosImpl(playlistId, options);
}

interface MetaCacheEntry {
	meta: CachedYouTubeMeta;
	cachedAt: number;
}

const MAX_SESSION_CACHE_ENTRIES = 30;
const META_CACHE_TTL_MS = 60 * 60 * 1000;
const metaCache = new Map<string, MetaCacheEntry>();
const transcriptCache = new Map<string, TranscriptSegment[]>();

function getFreshCachedMeta(videoId: string): CachedYouTubeMeta | null {
	const entry = metaCache.get(videoId);
	if (!entry) return null;
	if (Date.now() - entry.cachedAt >= META_CACHE_TTL_MS) {
		metaCache.delete(videoId);
		return null;
	}
	return entry.meta;
}

function touchLruEntry<K, V>(map: Map<K, V>, key: K, value: V): void {
	if (map.has(key)) {
		map.delete(key);
	}
	map.set(key, value);
	while (map.size > MAX_SESSION_CACHE_ENTRIES) {
		const oldest = map.keys().next().value;
		if (oldest === undefined) break;
		map.delete(oldest);
	}
}

/**
 * 플러그인 언로드 또는 테스트 격리를 위해 YouTube 세션 캐시를 비웁니다.
 */
export function clearYouTubeExtractorCache(): void {
	metaCache.clear();
	transcriptCache.clear();
}

async function fetchInnerTubePlayer(
	videoId: string,
	clientName: 'ANDROID' | 'WEB_EMBEDDED_PLAYER',
	hl: string,
	signal?: AbortSignal,
): Promise<CachedYouTubeMeta | null> {
	const clientContext =
		clientName === 'ANDROID'
			? { clientName: 'ANDROID', clientVersion: '19.44.38', androidSdkVersion: 34, hl }
			: { clientName: 'WEB_EMBEDDED_PLAYER', clientVersion: '1.20241101.01.00', hl };

	try {
		const res = await requestUrlWithAbort(
			{
				url: 'https://www.youtube.com/youtubei/v1/player?prettyPrint=false',
				method: 'POST',
				contentType: 'application/json',
				body: JSON.stringify({
					videoId,
					context: { client: clientContext },
				}),
				throw: false,
			},
			signal,
			12000,
		);
		if (res.status < 200 || res.status >= 300 || !res.text) {
			return null;
		}
		const parsed = JSON.parse(res.text) as PlayerResponseShape;
		return parsePlayerMeta(videoId, parsed);
	} catch (err) {
		if (err instanceof CaptureAbortError) throw err;
		return null;
	}
}

async function fetchOembedMeta(videoId: string, signal?: AbortSignal): Promise<CachedYouTubeMeta | null> {
	try {
		const target = encodeURIComponent(`https://www.youtube.com/watch?v=${videoId}`);
		const res = await requestUrlWithAbort(
			{
				url: `https://www.youtube.com/oembed?url=${target}&format=json`,
				method: 'GET',
				throw: false,
			},
			signal,
			10000,
		);
		if (res.status < 200 || res.status >= 300 || !res.text) {
			return null;
		}
		const data = JSON.parse(res.text) as {
			title?: string;
			author_name?: string;
			thumbnail_url?: string;
		};
		return {
			videoId,
			title: data.title?.trim() || `YouTube (${videoId})`,
			author: data.author_name?.trim() || undefined,
			thumbnailUrl: data.thumbnail_url?.trim() || undefined,
			tracks: [],
		};
	} catch (err) {
		if (err instanceof CaptureAbortError) throw err;
		return null;
	}
}

/**
 * YouTube 영상 메타데이터와 자막 트랙 목록을 조회합니다(세션 캐시 우선).
 */
export async function prefetchYouTubeMeta(
	videoId: string,
	options?: { preferredLangs?: readonly string[]; signal?: AbortSignal; forceRefresh?: boolean },
): Promise<{ cached: CachedYouTubeMeta; metadata: CaptureSourceMetadata; hasCaptions: boolean }> {
	const preferred = options?.preferredLangs ?? ['ko', 'en'];
	const cachedExisting = options?.forceRefresh ? null : getFreshCachedMeta(videoId);
	if (cachedExisting) {
		const best = selectBestCaptionTrack(cachedExisting.tracks, preferred);
		return {
			cached: cachedExisting,
			hasCaptions: cachedExisting.tracks.length > 0,
			metadata: {
				title: cachedExisting.title,
				author: cachedExisting.author,
				durationSec: cachedExisting.durationSec,
				thumbnailUrl: cachedExisting.thumbnailUrl,
				captionLanguages: cachedExisting.tracks.map(({ code, name, isAuto }) => ({ code, name, isAuto })),
				selectedCaptionLang: best ? formatCaptionTrackKey(best.code, best.isAuto) : undefined,
				fallbackReason: cachedExisting.tracks.length === 0 ? 'no-captions' : undefined,
			},
		};
	}

	let resolved: CachedYouTubeMeta | null = null;
	const ytLocale = resolveYouTubeLocale(options?.preferredLangs);

	// 1. Watch HTML 파싱 시도
	try {
		const watchRes = await requestUrlWithAbort(
			{
				url: `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}&hl=${encodeURIComponent(ytLocale.hl)}`,
				method: 'GET',
				headers: {
					'Accept-Language': ytLocale.acceptLanguage,
				},
				throw: false,
			},
			options?.signal,
			12000,
		);
		if (watchRes.status >= 200 && watchRes.status < 300 && watchRes.text) {
			const player = extractPlayerResponseFromHtml(watchRes.text);
			if (player) {
				resolved = parsePlayerMeta(videoId, player);
			}
		}
	} catch (err) {
		if (err instanceof CaptureAbortError) throw err;
		debugLogger.logWarn('capture', `YouTube Watch HTML 조회 실패 (${videoId}): ${err}`);
	}

	// 2. 트랙이 비었거나 실패 시 InnerTube 폴백 (ANDROID -> WEB_EMBEDDED_PLAYER)
	if (!resolved || resolved.tracks.length === 0) {
		const androidMeta = await fetchInnerTubePlayer(videoId, 'ANDROID', ytLocale.hl, options?.signal);
		if (androidMeta && androidMeta.tracks.length > 0) {
			resolved = {
				...androidMeta,
				durationSec: androidMeta.durationSec ?? resolved?.durationSec,
				title: androidMeta.title || resolved?.title || `YouTube (${videoId})`,
			};
		} else {
			const embedMeta = await fetchInnerTubePlayer(
				videoId,
				'WEB_EMBEDDED_PLAYER',
				ytLocale.hl,
				options?.signal,
			);
			if (embedMeta && (embedMeta.tracks.length > 0 || !resolved)) {
				resolved = {
					...embedMeta,
					durationSec: embedMeta.durationSec ?? resolved?.durationSec,
					title: embedMeta.title || resolved?.title || `YouTube (${videoId})`,
				};
			}
		}
	}

	// 3. 최후 폴백: oEmbed로 제목/채널명만 확보 후 수동 입력 유도
	if (!resolved) {
		resolved = (await fetchOembedMeta(videoId, options?.signal)) ?? {
			videoId,
			title: `YouTube (${videoId})`,
			tracks: [],
		};
	}

	// 자막 트랙이 확보된 경우에만 세션 캐시에 저장해 일시적 429/네트워크 오류의 영구 캐싱 방지
	if (resolved.tracks.length > 0) {
		touchLruEntry(metaCache, videoId, { meta: resolved, cachedAt: Date.now() });
	} else {
		metaCache.delete(videoId);
	}
	const best = selectBestCaptionTrack(resolved.tracks, preferred);
	const hasCaptions = resolved.tracks.length > 0;

	return {
		cached: resolved,
		hasCaptions,
		metadata: {
			title: resolved.title,
			author: resolved.author,
			durationSec: resolved.durationSec,
			thumbnailUrl: resolved.thumbnailUrl,
			captionLanguages: resolved.tracks.map(({ code, name, isAuto }) => ({ code, name, isAuto })),
			selectedCaptionLang: best ? formatCaptionTrackKey(best.code, best.isAuto) : undefined,
			fallbackReason: hasCaptions ? undefined : 'no-captions',
		},
	};
}

/**
 * YouTube 자막 텍스트를 추출합니다(세션 캐시 재사용).
 */
export async function extractYouTubeTranscript(
	videoId: string,
	options?: { langCode?: string; preferredLangs?: readonly string[]; signal?: AbortSignal },
): Promise<{
	meta: CachedYouTubeMeta;
	segments: TranscriptSegment[];
	formattedText: string;
	effectiveDurationSec?: number;
}> {
	const preferredLangs = options?.preferredLangs ?? ['ko', 'en'];
	const usedCachedMeta = getFreshCachedMeta(videoId) !== null;
	let { cached } = await prefetchYouTubeMeta(videoId, {
		preferredLangs: options?.preferredLangs,
		signal: options?.signal,
	});

	if (cached.tracks.length === 0) {
		return {
			meta: cached,
			segments: [],
			formattedText: '',
			effectiveDurationSec: cached.durationSec,
		};
	}

	let track = selectBestCaptionTrack(cached.tracks, preferredLangs, options?.langCode);
	if (!track) {
		return {
			meta: cached,
			segments: [],
			formattedText: '',
			effectiveDurationSec: cached.durationSec,
		};
	}

	let cacheKey = `${videoId}:${track.code}:${track.isAuto ? 'asr' : 'manual'}`;
	let segments = transcriptCache.get(cacheKey);

	if (!segments) {
		let res = await requestUrlWithAbort(
			{
				url: track.baseUrl,
				method: 'GET',
				throw: false,
			},
			options?.signal,
			12000,
		);

		// 캐시된 timedtext URL 서명이 만료된 경우 메타 캐시를 무효화하고 1회 재조회 후 재시도
		if ((res.status < 200 || res.status >= 300 || !res.text) && usedCachedMeta) {
			metaCache.delete(videoId);
			const refreshed = await prefetchYouTubeMeta(videoId, {
				preferredLangs: options?.preferredLangs,
				signal: options?.signal,
				forceRefresh: true,
			});
			cached = refreshed.cached;
			const refreshedTrack = selectBestCaptionTrack(
				cached.tracks,
				preferredLangs,
				options?.langCode,
			);
			if (refreshedTrack) {
				track = refreshedTrack;
				cacheKey = `${videoId}:${track.code}:${track.isAuto ? 'asr' : 'manual'}`;
				res = await requestUrlWithAbort(
					{
						url: track.baseUrl,
						method: 'GET',
						throw: false,
					},
					options?.signal,
					12000,
				);
			}
		}

		if (res.status < 200 || res.status >= 300 || !res.text) {
			throw new Error(t('sourceCapture.errors.youtubeCaptionFailed', { status: res.status }));
		}
		segments = parseYouTubeCaptionPayload(res.text);
		if (segments.length > 0) {
			touchLruEntry(transcriptCache, cacheKey, segments);
		}
	}

	const lastSegmentEnd = segments.length > 0 ? Math.ceil(segments[segments.length - 1].endSec) : undefined;
	const effectiveDurationSec =
		cached.durationSec && cached.durationSec > 0 ? cached.durationSec : lastSegmentEnd;

	const formattedText = segments
		.map((seg) => `[${formatTimestampSec(seg.startSec)}] ${seg.text}`)
		.join('\n');

	return {
		meta: cached,
		segments,
		formattedText,
		effectiveDurationSec,
	};
}

/**
 * youtubeExtractor.ts
 *
 * Obsidian `requestUrl`만을 사용해 YouTube 메타데이터와 자막 트랙을 추출합니다.
 * - Watch HTML `ytInitialPlayerResponse` → InnerTube(ANDROID / WEB_EMBEDDED_PLAYER) → oEmbed 메타 폴백
 * - 세션 캐시로 프리페치 결과를 생성 단계에서 그대로 재사용해 429 중복 요청을 방지합니다.
 */

import { get } from 'svelte/store';
import type {
	CaptureCaptionLanguage,
	CaptureSourceMetadata,
	TranscriptSegment,
} from '../../../shared/types/capture.types';
import { debugLogger } from '../../../shared/debugLogger';
import { currentLanguageStore, t } from '../../../shared/locales/helpers';
import { CaptureAbortError, requestUrlWithAbort } from './sourceDetector';

/**
 * 선호 언어 또는 현재 UI 언어로부터 YouTube 요청에 사용할 `hl` 및 `Accept-Language` 헤더를 결정합니다.
 */
function resolveYouTubeLocale(preferredLangs?: readonly string[]): {
	hl: string;
	acceptLanguage: string;
} {
	const uiLang = get(currentLanguageStore);
	const fallbackUi = uiLang && uiLang !== 'system' ? uiLang : 'en';
	const candidates = [...(preferredLangs ?? []), fallbackUi, 'en'];
	const firstValid =
		candidates
			.map((l) => l?.trim())
			.find((l): l is string => Boolean(l && l !== 'auto' && l !== 'system')) ?? 'en';
	const normalized = firstValid.toLowerCase();
	if (normalized.startsWith('en')) {
		return { hl: 'en', acceptLanguage: 'en-US,en;q=0.9' };
	}
	const region = normalized === 'ko' ? 'ko-KR' : normalized === 'ja' ? 'ja-JP' : firstValid;
	return {
		hl: firstValid,
		acceptLanguage: `${region},${firstValid};q=0.9,en-US;q=0.8,en;q=0.7`,
	};
}

interface CaptionTrackRaw {
	baseUrl?: string;
	languageCode?: string;
	kind?: string;
	name?: {
		simpleText?: string;
		runs?: Array<{ text?: string }>;
	};
}

interface PlayerResponseShape {
	videoDetails?: {
		videoId?: string;
		title?: string;
		author?: string;
		lengthSeconds?: string;
		thumbnail?: {
			thumbnails?: Array<{ url?: string }>;
		};
	};
	captions?: {
		playerCaptionsTracklistRenderer?: {
			captionTracks?: CaptionTrackRaw[];
		};
	};
}

/** 세션 캐시에 보관되는 내부 자막 트랙 정보 */
export interface CachedCaptionTrack extends CaptureCaptionLanguage {
	baseUrl: string;
}

/** 세션 캐시에 보관되는 YouTube 메타데이터 */
export interface CachedYouTubeMeta {
	videoId: string;
	title: string;
	author?: string;
	durationSec?: number;
	thumbnailUrl?: string;
	tracks: CachedCaptionTrack[];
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

/**
 * 초 단위 길이를 `MM:SS` 또는 `H:MM:SS` 문자열로 포맷합니다.
 */
export function formatTimestampSec(totalSec: number): string {
	const clamped = Math.max(0, Math.floor(totalSec));
	const hours = Math.floor(clamped / 3600);
	const mins = Math.floor((clamped % 3600) / 60);
	const secs = clamped % 60;
	if (hours > 0) {
		return `${hours}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
	}
	return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

/**
 * Watch HTML에서 `ytInitialPlayerResponse` JSON 객체를 균형 괄호 스캐너로 안전하게 추출합니다.
 */
export function extractPlayerResponseFromHtml(html: string): PlayerResponseShape | null {
	const markers = [
		'var ytInitialPlayerResponse = ',
		'window["ytInitialPlayerResponse"] = ',
		'ytInitialPlayerResponse = ',
	];

	for (const marker of markers) {
		const idx = html.indexOf(marker);
		if (idx === -1) continue;
		const start = html.indexOf('{', idx + marker.length);
		if (start === -1) continue;

		let depth = 0;
		let inString = false;
		let escaped = false;

		for (let i = start; i < html.length; i++) {
			const ch = html[i];
			if (inString) {
				if (escaped) {
					escaped = false;
				} else if (ch === '\\') {
					escaped = true;
				} else if (ch === '"') {
					inString = false;
				}
				continue;
			}

			if (ch === '"') {
				inString = true;
			} else if (ch === '{') {
				depth++;
			} else if (ch === '}') {
				depth--;
				if (depth === 0) {
					const jsonStr = html.slice(start, i + 1);
					try {
						return JSON.parse(jsonStr) as PlayerResponseShape;
					} catch {
						break;
					}
				}
			}
		}
	}

	return null;
}

function normalizeTrackList(rawTracks?: CaptionTrackRaw[]): CachedCaptionTrack[] {
	if (!Array.isArray(rawTracks)) return [];
	const out: CachedCaptionTrack[] = [];
	const seen = new Set<string>();

	for (const track of rawTracks) {
		const code = track.languageCode?.trim();
		const baseUrl = track.baseUrl?.trim();
		if (!code || !baseUrl) continue;
		// 동일 언어일 때 수동 자막을 자동 생성 자막보다 우선 유지
		const isAuto = track.kind === 'asr';
		const key = `${code}:${isAuto ? 'asr' : 'manual'}`;
		if (seen.has(key)) continue;
		seen.add(key);

		const nameFromRuns = track.name?.runs?.map((r) => r.text ?? '').join('').trim();
		const displayName = track.name?.simpleText?.trim() || nameFromRuns || code;
		out.push({
			code,
			name: displayName,
			isAuto,
			baseUrl,
		});
	}

	return out;
}

function parsePlayerMeta(videoId: string, data: PlayerResponseShape): CachedYouTubeMeta | null {
	const details = data.videoDetails;
	const tracks = normalizeTrackList(data.captions?.playerCaptionsTracklistRenderer?.captionTracks);
	const title = details?.title?.trim() ?? '';
	if (!title && tracks.length === 0) {
		return null;
	}

	const rawLen = details?.lengthSeconds ? Number(details.lengthSeconds) : 0;
	const durationSec = Number.isFinite(rawLen) && rawLen > 0 ? Math.floor(rawLen) : undefined;
	const thumbnails = details?.thumbnail?.thumbnails ?? [];
	const thumbnailUrl = thumbnails.length > 0 ? thumbnails[thumbnails.length - 1]?.url : undefined;

	return {
		videoId,
		title: title || `YouTube (${videoId})`,
		author: details?.author?.trim() || undefined,
		durationSec,
		thumbnailUrl,
		tracks,
	};
}

/**
 * 자막 언어 코드와 자동 생성 여부를 결합한 고유 트랙 키를 생성합니다.
 */
export function formatCaptionTrackKey(code: string, isAuto: boolean): string {
	return `${code}:${isAuto ? 'auto' : 'manual'}`;
}

/**
 * 최적 자막 트랙을 선택합니다 (명시적 선택 언어/구분 키 → 선호 언어 수동 → 아무 수동 → 선호 언어 자동 순).
 */
export function selectBestCaptionTrack(
	tracks: readonly CachedCaptionTrack[],
	preferredLangs: readonly string[] = ['ko', 'en'],
	explicitLangCode?: string,
): CachedCaptionTrack | null {
	if (tracks.length === 0) return null;

	const findMatch = (lang: string, manualOnly: boolean) => {
		const norm = lang.toLowerCase();
		return tracks.find(
			(t) =>
				(!manualOnly || !t.isAuto) &&
				(t.code.toLowerCase() === norm || t.code.toLowerCase().startsWith(`${norm}-`)),
		);
	};

	const explicit = explicitLangCode?.trim();
	if (explicit) {
		if (explicit.endsWith(':auto')) {
			const code = explicit.slice(0, -':auto'.length).toLowerCase();
			const exactAuto = tracks.find(
				(t) => t.isAuto && (t.code.toLowerCase() === code || t.code.toLowerCase().startsWith(`${code}-`)),
			);
			if (exactAuto) return exactAuto;
			const fallbackAny = findMatch(code, false);
			if (fallbackAny) return fallbackAny;
		} else if (explicit.endsWith(':manual')) {
			const code = explicit.slice(0, -':manual'.length);
			const exactManual = findMatch(code, true);
			if (exactManual) return exactManual;
			const fallbackAny = findMatch(code, false);
			if (fallbackAny) return fallbackAny;
		} else {
			const explicitManual = findMatch(explicit, true);
			if (explicitManual) return explicitManual;
			const explicitAuto = findMatch(explicit, false);
			if (explicitAuto) return explicitAuto;
		}
	}

	for (const lang of preferredLangs) {
		const manual = findMatch(lang, true);
		if (manual) return manual;
	}

	const anyManual = tracks.find((t) => !t.isAuto);
	if (anyManual) return anyManual;

	for (const lang of preferredLangs) {
		const auto = findMatch(lang, false);
		if (auto) return auto;
	}

	return tracks[0];
}

function decodeCodePoint(codePoint: number, fallback: string): string {
	if (!Number.isInteger(codePoint) || codePoint < 0 || codePoint > 0x10ffff) {
		return fallback;
	}
	return String.fromCodePoint(codePoint);
}

function decodeXmlEntities(str: string): string {
	return str
		.replace(/&lt;/g, '<')
		.replace(/&gt;/g, '>')
		.replace(/&quot;/g, '"')
		.replace(/&#39;|&apos;/g, "'")
		.replace(/&#(\d+);/g, (full, dec: string) => decodeCodePoint(Number(dec), full))
		.replace(/&#x([0-9a-fA-F]+);/g, (full, hex: string) =>
			decodeCodePoint(parseInt(hex, 16), full),
		)
		.replace(/&amp;/g, '&')
		.replace(/\s+/g, ' ')
		.trim();
}

/**
 * YouTube TimedText XML 또는 JSON3 응답을 세그먼트 배열로 파싱합니다.
 */
export function parseYouTubeCaptionPayload(rawBody: string): TranscriptSegment[] {
	const trimmed = rawBody.trim();
	if (!trimmed) return [];

	// 1. JSON3 포맷 시도
	if (trimmed.startsWith('{')) {
		try {
			const json = JSON.parse(trimmed) as {
				events?: Array<{
					tStartMs?: number;
					dDurationMs?: number;
					segs?: Array<{ utf8?: string }>;
				}>;
			};
			if (Array.isArray(json.events)) {
				const segments: TranscriptSegment[] = [];
				for (const ev of json.events) {
					if (!Array.isArray(ev.segs)) continue;
					const text = ev.segs.map((s) => s.utf8 ?? '').join('').replace(/\s+/g, ' ').trim();
					if (!text || text === '\n') continue;
					const startSec = typeof ev.tStartMs === 'number' ? ev.tStartMs / 1000 : 0;
					const durSec = typeof ev.dDurationMs === 'number' ? ev.dDurationMs / 1000 : 0;
					segments.push({
						startSec,
						endSec: startSec + Math.max(0, durSec),
						text,
					});
				}
				return segments;
			}
		} catch {
			// XML 파싱으로 폴백
		}
	}

	// 2. XML(<text> 또는 <p t="..." d="...">) 파싱
	const segments: TranscriptSegment[] = [];
	const textRegex = /<text\s+[^>]*start="([^"]+)"(?:\s+dur="([^"]+)")?[^>]*>([\s\S]*?)<\/text>/gi;
	let match: RegExpExecArray | null;
	while ((match = textRegex.exec(trimmed)) !== null) {
		const startSec = Number(match[1]);
		const durSec = match[2] ? Number(match[2]) : 0;
		const text = decodeXmlEntities(match[3].replace(/<[^>]+>/g, ' '));
		if (!text) continue;
		const safeStart = Number.isFinite(startSec) ? startSec : 0;
		const safeDur = Number.isFinite(durSec) ? Math.max(0, durSec) : 0;
		segments.push({
			startSec: safeStart,
			endSec: safeStart + safeDur,
			text,
		});
	}

	if (segments.length > 0) {
		return segments;
	}

	// srv3 <p t="ms" d="ms"> 포맷 보조 파싱
	const pRegex = /<p\s+[^>]*t="(\d+)"(?:\s+d="(\d+)")?[^>]*>([\s\S]*?)<\/p>/gi;
	while ((match = pRegex.exec(trimmed)) !== null) {
		const startSec = Number(match[1]) / 1000;
		const durSec = match[2] ? Number(match[2]) / 1000 : 0;
		const text = decodeXmlEntities(match[3].replace(/<[^>]+>/g, ' '));
		if (!text) continue;
		segments.push({
			startSec,
			endSec: startSec + Math.max(0, durSec),
			text,
		});
	}

	return segments;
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

		let depth = 0;
		let inString = false;
		let escaped = false;
		let end = -1;

		for (let i = start; i < html.length; i++) {
			const ch = html[i];
			if (inString) {
				if (escaped) {
					escaped = false;
				} else if (ch === '\\') {
					escaped = true;
				} else if (ch === '"') {
					inString = false;
				}
				continue;
			}
			if (ch === '"') {
				inString = true;
			} else if (ch === '{') {
				depth++;
			} else if (ch === '}') {
				depth--;
				if (depth === 0) {
					end = i;
					break;
				}
			}
		}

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

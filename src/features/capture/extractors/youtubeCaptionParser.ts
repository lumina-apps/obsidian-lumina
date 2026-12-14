/**
 * youtubeCaptionParser.ts
 *
 * YouTube Player 응답·자막 트랙 선택·TimedText XML/JSON3 파싱을 담당하는 순수 모듈.
 */

import type {
	CaptureCaptionLanguage,
	TranscriptSegment,
} from '../../../shared/types/capture.types';

/** YouTube Player 응답 내 원시 자막 트랙 구조 */
export interface CaptionTrackRaw {
	baseUrl?: string;
	languageCode?: string;
	kind?: string;
	name?: {
		simpleText?: string;
		runs?: Array<{ text?: string }>;
	};
}

/** YouTube `ytInitialPlayerResponse` 및 InnerTube Player 응답 형태 */
export interface PlayerResponseShape {
	playabilityStatus?: {
		status?: string;
		reason?: string;
	};
	videoDetails?: {
		videoId?: string;
		title?: string;
		author?: string;
		lengthSeconds?: string;
		shortDescription?: string;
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
	description?: string;
	playabilityStatus?: string;
	tracks: CachedCaptionTrack[];
}

const MAX_VIDEO_DESCRIPTION_CHARS = 15_000;
const MIN_USABLE_DESCRIPTION_CHARS = 150;

/**
 * YouTube `shortDescription` 원문의 공백·개행을 정리하고 최대 길이를 제한합니다.
 */
export function normalizeVideoDescription(raw?: string): string | undefined {
	if (!raw) return undefined;
	const normalized = raw
		.replace(/\r\n/g, '\n')
		.replace(/\n{3,}/g, '\n\n')
		.trim();
	if (!normalized) return undefined;
	if (normalized.length > MAX_VIDEO_DESCRIPTION_CHARS) {
		return normalized.slice(0, MAX_VIDEO_DESCRIPTION_CHARS).trim();
	}
	return normalized;
}

/**
 * URL·해시태그를 제외한 실질 설명 텍스트가 요약 대안으로 쓸 만큼 충분한지 판별합니다.
 */
export function hasUsableVideoDescription(description?: string): boolean {
	if (!description) return false;
	const meaningful = description
		.replace(/https?:\/\/\S+/gi, ' ')
		.replace(/#[^\s#]+/g, ' ')
		.replace(/\s+/g, ' ')
		.trim();
	return meaningful.length >= MIN_USABLE_DESCRIPTION_CHARS;
}

/**
 * HTML/텍스트 내 `startIndex` 위치의 여는 중괄호(`{`)에 대응하는 닫는 중괄호(`}`) 인덱스를 찾습니다.
 * 문자열 리터럴과 이스케이프 문자를 건너뛰며, 찾지 못하면 `-1`을 반환합니다.
 */
export function findBalancedJsonEnd(text: string, startIndex: number): number {
	if (startIndex < 0 || startIndex >= text.length || text[startIndex] !== '{') {
		return -1;
	}

	let depth = 0;
	let inString = false;
	let escaped = false;

	for (let i = startIndex; i < text.length; i++) {
		const ch = text[i];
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
				return i;
			}
		}
	}

	return -1;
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

		const end = findBalancedJsonEnd(html, start);
		if (end === -1) continue;

		const jsonStr = html.slice(start, end + 1);
		try {
			return JSON.parse(jsonStr) as PlayerResponseShape;
		} catch {
			// 다음 마커 후보로 폴백
		}
	}

	return null;
}

/**
 * 원시 자막 트랙 목록을 정규화하고 언어/수동 여부 기준 중복을 제거합니다.
 */
export function normalizeTrackList(rawTracks?: CaptionTrackRaw[]): CachedCaptionTrack[] {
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

/**
 * PlayerResponse 객체로부터 세션 캐시용 메타데이터를 추출합니다.
 */
export function parsePlayerMeta(
	videoId: string,
	data: PlayerResponseShape,
): CachedYouTubeMeta | null {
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
	const description = normalizeVideoDescription(details?.shortDescription);
	const playabilityStatus = data.playabilityStatus?.status?.trim() || undefined;

	return {
		videoId,
		title: title || `YouTube (${videoId})`,
		author: details?.author?.trim() || undefined,
		durationSec,
		thumbnailUrl,
		description,
		playabilityStatus,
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

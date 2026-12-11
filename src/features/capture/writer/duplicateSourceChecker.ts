/**
 * duplicateSourceChecker.ts
 *
 * 볼트 내 마크다운 노트의 프론트매터 `source` 메타데이터를 스캔하여
 * 이미 캡처된 YouTube / 웹 URL / 볼트 문서가 있는지 감지합니다.
 */

import { TFile, normalizePath, type App } from 'obsidian';
import { detectUrlSourceType } from '../extractors/sourceDetector';

const TRACKING_QUERY_PARAMS = new Set([
	'utm_source',
	'utm_medium',
	'utm_campaign',
	'utm_term',
	'utm_content',
	'fbclid',
	'gclid',
	'si',
]);

/**
 * URL 또는 볼트 경로를 중복 비교용 정규화 키로 변환합니다.
 * - YouTube URL: `yt:<videoId>`
 * - 일반 웹 URL: 트래킹 파라미터·해시·끝 슬래시 제거 후 소문자 호스트
 * - 볼트 경로: `normalizePath(...).toLowerCase()`
 */
export function normalizeSourceKey(rawRef: string): string {
	const trimmed = rawRef.trim();
	if (!trimmed) return '';

	if (/^https?:\/\//i.test(trimmed)) {
		const detected = detectUrlSourceType(trimmed);
		if (detected.kind === 'youtube' && detected.videoId) {
			return `yt:${detected.videoId}`;
		}
		try {
			const parsed = new URL(trimmed);
			const nextParams = new URLSearchParams();
			const sortedEntries = Array.from(parsed.searchParams.entries())
				.filter(([k]) => !TRACKING_QUERY_PARAMS.has(k.toLowerCase()))
				.sort((a, b) => a[0].localeCompare(b[0]) || a[1].localeCompare(b[1]));
			for (const [k, v] of sortedEntries) {
				nextParams.append(k, v);
			}
			const query = nextParams.toString();
			const cleanPath = parsed.pathname.replace(/\/+$/, '') || '';
			return `${parsed.protocol.toLowerCase()}//${parsed.hostname.toLowerCase()}${cleanPath}${query ? `?${query}` : ''}`;
		} catch {
			return trimmed.toLowerCase();
		}
	}

	return normalizePath(trimmed).toLowerCase();
}

/**
 * 프론트매터 `source` 값(배열 또는 쉼표 구분 문자열)에서 비교 대상 출처 문자열 목록을 추출합니다.
 */
function expandSourceCandidates(rawSource: unknown): string[] {
	if (Array.isArray(rawSource)) {
		return rawSource.filter((item): item is string => typeof item === 'string');
	}
	if (typeof rawSource !== 'string') {
		return [];
	}
	const candidates = [rawSource];
	if (rawSource.includes(', ')) {
		for (const part of rawSource.split(/,\s+/)) {
			const trimmed = part.trim();
			if (trimmed) {
				candidates.push(trimmed);
			}
		}
	}
	return candidates;
}

/**
 * 볼트 내 마크다운 파일 중 동일한 `source` 프론트매터를 가진 기존 노트를 찾습니다.
 */
export function findExistingCapturedNote(app: App, sourceRef: string): TFile | null {
	const targetKey = normalizeSourceKey(sourceRef);
	if (!targetKey) return null;

	const files = app.vault?.getMarkdownFiles?.() ?? [];
	for (const file of files) {
		const cache = app.metadataCache?.getFileCache?.(file);
		const rawSource: unknown = cache?.frontmatter?.source;
		if (!rawSource) continue;

		const candidates = expandSourceCandidates(rawSource);
		for (const candidate of candidates) {
			if (normalizeSourceKey(candidate) === targetKey) {
				return file;
			}
		}
	}

	return null;
}

import { getAllTags, type App } from 'obsidian';
import type { ParentChunk } from '../../../shared/types/rag.types';
import {
	computeCentroidEmbedding,
	getDuplicateThreshold,
	getAdaptiveMinSimilarity,
} from '../../../shared/utils/vectorUtils';

export { computeCentroidEmbedding, getDuplicateThreshold, getAdaptiveMinSimilarity };

const FOLDER_TOKEN_REGEX = /folder:"((?:\\.|[^"\\])*)"/gi;

/** 폴더 경로 비교용 정규화 (슬래시 통일, 앞뒤 슬래시 제거, 소문자) */
function normalizeFolderPath(raw: string): string {
	return raw.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '').toLowerCase();
}

/**
 * 선택된 폴더·태그 칩과 자유 입력 텍스트를 `filterParentChunks`용 단일 필터 문자열로 직렬화합니다.
 */
export function buildDiscoveryFilterQuery(
	folders: readonly string[],
	tags: readonly string[],
	freeText = '',
): string {
	const tokens: string[] = [];
	const seenFolders = new Set<string>();
	for (const rawFolder of folders) {
		const cleaned = rawFolder.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
		if (!cleaned) continue;
		const key = cleaned.toLowerCase();
		if (seenFolders.has(key)) continue;
		seenFolders.add(key);
		const escaped = cleaned.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
		tokens.push(`folder:"${escaped}"`);
	}

	const seenTags = new Set<string>();
	for (const rawTag of tags) {
		const cleaned = rawTag.trim().replace(/^#+/, '').trim();
		if (!cleaned) continue;
		const key = cleaned.toLowerCase();
		if (seenTags.has(key)) continue;
		seenTags.add(key);
		tokens.push(`#${cleaned}`);
	}

	const trimmedFree = freeText.trim();
	if (trimmedFree) {
		tokens.push(trimmedFree);
	}

	return tokens.join(' ');
}

/**
 * 쿼리(구조화 폴더 토큰 `folder:"..."`, 해시태그, 또는 텍스트/경로)를 기반으로 ParentChunk 배열을 필터링합니다.
 */
export function filterParentChunks(
	app: App,
	chunks: ParentChunk[],
	filterQuery: string,
): ParentChunk[] {
	const q = filterQuery.trim();
	if (!q) return chunks;

	// 1. 구조화 폴더 토큰(folder:"...") 먼저 추출 (공백 포함 폴더명 지원, 다중 폴더 OR)
	const folderPrefixes: string[] = [];
	const remainder = q.replace(FOLDER_TOKEN_REGEX, (_match, captured: string) => {
		const unescaped = captured.replace(/\\(["\\])/g, '$1');
		const norm = normalizeFolderPath(unescaped);
		if (norm) {
			folderPrefixes.push(norm);
		}
		return ' ';
	}).trim();

	const tags: string[] = [];
	let pathQuery = '';

	if (remainder) {
		const parts = remainder.split(/\s+/);
		for (const p of parts) {
			if (p.startsWith('#') && p.length > 1) {
				tags.push(p.toLowerCase());
			} else if (!p.startsWith('#')) {
				pathQuery += (pathQuery ? ' ' : '') + p.toLowerCase();
			}
		}
	}

	if (folderPrefixes.length === 0 && !pathQuery && tags.length === 0) {
		return chunks;
	}

	const pathTagMatchCache = new Map<string, boolean>();

	return chunks.filter((c) => {
		if (!c.path) return false;
		const normPath = c.path.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();

		// 1. 구조화 폴더 프리픽스 매칭 (다중 선택 시 합집합 OR)
		if (folderPrefixes.length > 0) {
			const matchedFolder = folderPrefixes.some(
				(prefix) => normPath === prefix || normPath.startsWith(`${prefix}/`),
			);
			if (!matchedFolder) return false;
		}

		// 2. 자유 경로 텍스트 부분 일치
		if (pathQuery && !normPath.includes(pathQuery)) {
			return false;
		}

		// 3. 태그 매칭 (다중 선택 시 교집합 AND, 중첩 태그 포함)
		if (tags.length > 0) {
			const cachedMatch = pathTagMatchCache.get(c.path);
			if (cachedMatch !== undefined) {
				return cachedMatch;
			}

			const cache = app.metadataCache?.getCache?.(c.path);
			const fileTags = cache ? (getAllTags(cache) ?? []) : [];
			const tagLowers = fileTags.map(t => t.toLowerCase());

			const matchedTags = tags.every((targetTag) => {
				const targetPrefix = targetTag + '/';
				return tagLowers.some(lower => lower === targetTag || lower.startsWith(targetPrefix));
			});

			pathTagMatchCache.set(c.path, matchedTags);
			if (!matchedTags) return false;
		}

		return true;
	});
}

import { getAllTags, type App } from 'obsidian';
import type { ParentChunk } from '../../../shared/types/rag.types';
import { computeCentroidEmbedding, getDuplicateThreshold } from '../../../shared/utils/vectorUtils';

export { computeCentroidEmbedding, getDuplicateThreshold };

/**
 * 쿼리(해시태그 또는 텍스트/경로)를 기반으로 ParentChunk 배열을 필터링합니다.
 */
export function filterParentChunks(
	app: App,
	chunks: ParentChunk[],
	filterQuery: string,
): ParentChunk[] {
	const q = filterQuery.trim();
	if (!q) return chunks;

	const tags: string[] = [];
	let pathQuery = '';

	const parts = q.split(/\s+/);
	for (const p of parts) {
		if (p.startsWith('#')) {
			tags.push(p.toLowerCase());
		} else {
			pathQuery += (pathQuery ? ' ' : '') + p.toLowerCase();
		}
	}

	const pathTagMatchCache = new Map<string, boolean>();

	return chunks.filter((c) => {
		if (!c.path) return false;

		// 1. Path Match
		if (pathQuery && !c.path.toLowerCase().includes(pathQuery)) {
			return false;
		}

		// 2. Tag Match
		if (tags.length > 0) {
			if (pathTagMatchCache.has(c.path)) {
				return pathTagMatchCache.get(c.path)!;
			}

			const cache = app.metadataCache.getCache(c.path);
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

/**
 * 임베딩 모델 특성과 사용자 설정을 반영하여 적응형 최소 코사인 유사도 임계값을 반환합니다.
 * 내장 Granite 모델은 기본 코사인 유사도 분포가 높은 편(0.55~0.85)이나,
 * OpenAI(text-embedding-3-*), Gemini, Nomic, BGE 등 외부 모델은 연관 문서도 0.30~0.55 구간에 분포합니다.
 */
export function getAdaptiveMinSimilarity(
	baseThreshold: number,
	modelName?: string,
	userMinSimilarity?: number,
): number {
	if (typeof userMinSimilarity === 'number' && userMinSimilarity > 0) {
		return userMinSimilarity;
	}
	if (!modelName) return baseThreshold;

	const lower = modelName.toLowerCase();
	const isDefaultGranite = lower.includes('granite-embedding');
	if (isDefaultGranite) {
		return baseThreshold;
	}

	// 커스텀/클라우드 임베딩 모델은 코사인 분포 스케일에 맞춰 임계값 보정
	return Math.max(0.25, Number((baseThreshold * 0.55).toFixed(2)));
}

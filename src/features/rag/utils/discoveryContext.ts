import { normalizePath, type TFile } from 'obsidian';
import type LuminaPlugin from '../../../main';
import type { SearchResult } from '../../../shared/types/rag.types';
import { updateDiscoveryState } from '../../../core/store/discoveryStore';
import { searchVault } from '../search';
import { collectRecommendedTags } from '../tagExtractor';
import { preprocessMarkdown } from '../../../shared/utils/markdownPreprocessor';
import { rerankChunks } from '../reranker';
import { filterParentChunks, getAdaptiveMinSimilarity, getDuplicateThreshold, computeCentroidEmbedding } from './searchUtils';
import { debugLogger } from '../../../shared/debugLogger';
import { normalizeError } from '../../../shared/utils/errorUtils';
import { findSupportedProvider, resolveActiveEmbeddingModelName } from '../../../shared/utils/modelUtils';

export interface ContextUpdateResult {
	similarNotes: SearchResult[];
	duplicateNote: SearchResult | null;
	recommendedTags: { tag: string; score: number }[];
}

const MAX_CONTEXT_CACHE_SIZE = 30;
const contextResultCache = new Map<string, ContextUpdateResult>();

/** 모듈 수준의 컨텍스트 결과 캐시를 초기화합니다 (RAG 종료/리셋 시 사용). */
export function clearContextResultCache(): void {
	contextResultCache.clear();
}

/**
 * 활성 파일 기준으로 RAG 컨텍스트(유사 노트, 중복, 추천 태그)를 계산합니다.
 * UI 로직과 분리된 순수 검색/태그 추출 함수입니다.
 */
export async function buildContextFromActiveFile(
	plugin: LuminaPlugin,
	file: TFile,
	filterQuery: string,
	signal?: AbortSignal,
): Promise<ContextUpdateResult> {
	const emptyResult: ContextUpdateResult = {
		similarNotes: [],
		duplicateNote: null,
		recommendedTags: [],
	};

	if (!plugin.indexer || signal?.aborted) return emptyResult;

	const activeModelName = resolveActiveEmbeddingModelName(plugin.settings.connections?.embedding);

	const cacheKey = `${plugin.indexer.projectId}|${file.path}|${file.stat?.mtime ?? 0}|${filterQuery.trim()}|${plugin.indexer.indexedFileCount}|${activeModelName}|${plugin.settings.connections?.rerankerModelId ?? ''}|${plugin.settings.rag?.minSimilarity ?? 0}|${plugin.settings.rag?.relatedNotesMinSimilarity ?? 0}|${plugin.settings.rag?.duplicateThreshold ?? 0}`;
	const cached = contextResultCache.get(cacheKey);
	if (cached) {
		// LRU 갱신
		contextResultCache.delete(cacheKey);
		contextResultCache.set(cacheKey, cached);
		return cached;
	}

	const allParentChunks = plugin.indexer.indexedParentChunks;
	const myParentChunks = allParentChunks.filter(c => c.path === file.path);
	const otherParentChunks = filterParentChunks(plugin.app, allParentChunks.filter(c => c.path !== file.path), filterQuery);

	let results: SearchResult[] = [];
	let queryText = '';

	// 연관 노트 전용 임계값(> 0)이 있으면 우선, 없으면 기존처럼 minSimilarity → 모델 적응형 순으로 결정
	const adaptiveMinSim = getAdaptiveMinSimilarity(
		0.55,
		activeModelName,
		plugin.settings.rag?.relatedNotesMinSimilarity || plugin.settings.rag?.minSimilarity,
	);

	if (otherParentChunks.length > 0) {
		const allowedPaths = Array.from(new Set(otherParentChunks.map(c => c.path)));
		// 중간 filter 배열 할당 없이 단일 순회로 활성 파일의 인라인 임베딩 및 폴백 텍스트 수집
		const myChildChunksWithEmbedding: typeof plugin.indexer.indexedChildChunks = [];
		let firstMyChildText = '';
		for (const c of plugin.indexer.indexedChildChunks) {
			if (c.path !== file.path) continue;
			if (!firstMyChildText && c.text) {
				firstMyChildText = c.text;
			}
			if (c.embedding && c.embedding.length > 0) {
				myChildChunksWithEmbedding.push(c);
			}
		}
		const inlineCentroid = myChildChunksWithEmbedding.length > 0
			? computeCentroidEmbedding(myChildChunksWithEmbedding)
			: null;
		const cachedCentroid = !inlineCentroid
			? plugin.indexer.documentCentroids?.get(normalizePath(file.path))
			: undefined;
		const centroidEmbedding = inlineCentroid ?? (cachedCentroid ? Array.from(cachedCentroid) : null);

		if (centroidEmbedding) {
			queryText = myParentChunks.length > 0
				? myParentChunks.map(p => p.text).join('\n\n').slice(0, 1500)
				: firstMyChildText;
			results = await searchVault(
				'',
				otherParentChunks,
				plugin.indexer.oramaDb,
				async () => [centroidEmbedding],
				40,
				adaptiveMinSim,
				0.5,
				allowedPaths,
			);
		} else {
			const content = await plugin.app.vault.read(file);
			if (signal?.aborted) return emptyResult;
			const cleanContent = preprocessMarkdown(content, plugin.settings.rag);
			const queryContext = cleanContent.substring(0, plugin.settings.rag.parentChunkSize || 2000);

			if (queryContext.trim()) {
				results = await searchVault(
					queryContext,
					otherParentChunks,
					plugin.indexer.oramaDb,
					texts => plugin.indexer!.embed(texts),
					40,
					adaptiveMinSim,
					0.5,
					allowedPaths,
				);
				queryText = queryContext;
			}
		}

		if (signal?.aborted) return emptyResult;

		results = deduplicateByPath(results);

		const rerankerProviderId = plugin.settings.connections.rerankerProviderId;
		const rerankerModelId = plugin.settings.connections.rerankerModelId;

		if (rerankerProviderId && rerankerModelId && results.length > 1 && queryText) {
			const providerConfig = findSupportedProvider(plugin.settings.connections.providers, rerankerProviderId);
			if (providerConfig) {
				try {
					results = await rerankChunks(
						`Find documents highly relevant to the main content of the following document:\n\n${queryText.slice(0, 500)}`,
						results.slice(0, 20),
						providerConfig,
						rerankerModelId,
						8,
						signal,
					);
				} catch (e) {
					if (e instanceof Error && e.name === 'AbortError') {
						return emptyResult;
					}
					debugLogger.logError('rag', normalizeError(e, `Related notes reranking failed: ${e}`));
					results = results.slice(0, 8);
				}
			} else {
				results = results.slice(0, 8);
			}
		} else {
			results = results.slice(0, 8);
		}
	}

	if (signal?.aborted) return emptyResult;

	const isSubstantialNote = queryText.trim().length >= 80;
	const duplicateThreshold = getDuplicateThreshold(activeModelName, plugin.settings.rag?.duplicateThreshold);
	const duplicate = isSubstantialNote
		? (results.find(r => (r.rawVectorScore ?? r.vectorScore ?? r.score) >= duplicateThreshold && r.chunk.text.trim().length >= 80) ?? null)
		: null;

	const recommendedTags = collectRecommendedTags({
		results,
		metadataCache: plugin.app.metadataCache,
		activeFilePath: file.path,
	});

	const finalResult: ContextUpdateResult = { similarNotes: results, duplicateNote: duplicate, recommendedTags };
	if (contextResultCache.size >= MAX_CONTEXT_CACHE_SIZE) {
		const oldestKey = contextResultCache.keys().next().value;
		if (oldestKey !== undefined) {
			contextResultCache.delete(oldestKey);
		}
	}
	contextResultCache.set(cacheKey, finalResult);

	return finalResult;
}

/**
 * discoveryStore에 컨텍스트 검색 결과를 기록합니다.
 */
export function applyContextResult(result: ContextUpdateResult, filePath: string): void {
	updateDiscoveryState({
		similarNotes: result.similarNotes,
		duplicateNote: result.duplicateNote,
		recommendedTags: result.recommendedTags,
		lastSearchedFilePath: filePath,
		isSearching: false,
	});
}

// ── 내부 유틸 ──

function deduplicateByPath(results: SearchResult[]): SearchResult[] {
	const seenPaths = new Set<string>();
	const unique: SearchResult[] = [];
	for (const r of results) {
		if (!seenPaths.has(r.chunk.path)) {
			seenPaths.add(r.chunk.path);
			unique.push(r);
		}
	}
	return unique;
}
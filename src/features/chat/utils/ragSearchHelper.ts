/**
 * RAG 벡터 검색 헬퍼. 검색 여부 결정, 쿼리 최적화, 링크 확장, 경량 CRAG 폴백 및 리랭킹을 담당한다.
 */

import { normalizePath, type App } from 'obsidian';
import { searchVault, formatRagContext, type WeightedSearchQuery } from '../../rag/search';
import { setMessageSources, setMessageRagStep } from '../../../core/store/chatStore';
import { debugLogger } from '../../../shared/debugLogger';
import type { ChatRagSource, RagPipelineStep } from '../../../shared/types/chat.types';
import type { RagChunkMeta } from '../../../shared/types/debug.types';
import type { SearchResult } from '../../../shared/types/rag.types';
import type { RagSettings, ConnectionsSettings } from '../../../core/settings/settings.types';
import { rerankChunks } from '../../rag/reranker';
import {
	optimizeSearchQueries,
	generateCragFallbackPlan,
	type ConversationTurnForQuery,
} from '../../rag/queryOptimizer';
import { findSupportedProvider, resolveActiveEmbeddingModelName } from '../../../shared/utils/modelUtils';
import { getAdaptiveMinSimilarity } from '../../rag/utils/searchUtils';
import { getVaultBasePath } from '../../../shared/utils/fileUtils';

/** RAG 검색 수행 여부 결정 */
export function resolveRagSearchFlag(opts: {
	ragEnabled: boolean;
	useRagContext?: boolean;
}): boolean {
	const { ragEnabled, useRagContext } = opts;
	if (!ragEnabled) return false;
	if (useRagContext === false) return false;
	if (useRagContext === true) return true;
	return ragEnabled;
}

export interface PerformRagSearchParams {
	userText: string;
	rag: RagSettings;
	connections: ConnectionsSettings;
	existingContext: string | undefined;
	assistantId?: string;
	indexer: import('../../rag/indexer').VaultIndexer;
	/** Obsidian App 인스턴스 (위키링크 1-hop 확장에 사용) */
	app?: App;
	/** 최근 대화 이력 (쿼리 재작성 시 지시어 해소에 사용) */
	recentHistory?: ConversationTurnForQuery[];
	filterPaths?: string[];
	excludePaths?: string[];
	signal?: AbortSignal;
	/** RAG 단계 변경 커스텀 콜백 (미전달 시 chatStore 직접 업데이트) */
	onStepChange?: (step: RagPipelineStep) => void;
	/** RAG 출처 발견 커스텀 콜백 (미전달 시 chatStore 직접 업데이트) */
	onSourcesFound?: (sources: ChatRagSource[]) => void;
}

export interface RagSearchResult {
	ragContext: string | undefined;
	ragChunksForLog: RagChunkMeta[] | undefined;
}

/** 저신뢰 검색 결과 판정 (임베딩 모델별 적응형 임계값 + 대용량 볼트 BM25 스케일 반영) */
function isLowConfidenceResults(results: readonly SearchResult[], adaptiveThreshold: number): boolean {
	if (results.length === 0) return true;
	const top = results[0];
	const rawVec = top.rawVectorScore ?? 0;
	const bm25 = top.bm25Score ?? 0;
	return rawVec < adaptiveThreshold && bm25 < 4.5;
}

/** 1차 결과와 CRAG 재검색 결과를 청크 ID 기준으로 비파괴 병합합니다. */
function mergeSearchResults(
	primary: readonly SearchResult[],
	fallback: readonly SearchResult[],
	limit: number,
): SearchResult[] {
	const merged = new Map<string, SearchResult>();
	for (const r of primary) {
		merged.set(r.chunk.id, r);
	}
	for (const r of fallback) {
		if (!merged.has(r.chunk.id)) {
			// 폴백 결과는 기존 1차 결과보다 우선순위를 낮춰 비파괴 병합
			merged.set(r.chunk.id, { ...r, score: r.score * 0.7 });
		}
	}
	return Array.from(merged.values())
		.sort((a, b) => b.score - a.score)
		.slice(0, limit);
}

/** 필터 비교용 경로 정규화 (Windows 구분자 통일 및 앞/뒤 슬래시 제거) */
function normalizeFilterPath(rawPath: string): string {
	return normalizePath(rawPath).replace(/^\/+|\/+$/g, '');
}

/** 경로가 filterSet의 파일 경로와 정확히 일치하거나 상위 폴더 경로에 포함되는지 O(depth)로 판별합니다. */
function matchesFilterPathSet(path: string, filterSet: ReadonlySet<string>): boolean {
	const normalized = normalizeFilterPath(path);
	if (!normalized) return false;
	if (filterSet.has(normalized)) return true;
	let slashIdx = normalized.indexOf('/');
	while (slashIdx !== -1) {
		if (filterSet.has(normalized.slice(0, slashIdx))) return true;
		slashIdx = normalized.indexOf('/', slashIdx + 1);
	}
	return false;
}

/**
 * RAG 벡터 검색을 수행하고 결과를 ragContext에 병합한다.
 * 검색 결과가 있으면 assistantId 메시지에 RAG 소스도 설정한다.
 */
export async function performRagSearch(params: PerformRagSearchParams): Promise<RagSearchResult> {
	const {
		userText,
		rag,
		connections,
		existingContext,
		assistantId,
		indexer,
		app,
		recentHistory,
		filterPaths,
		excludePaths,
		signal,
		onStepChange,
		onSourcesFound,
	} = params;

	const emitStep = (step: RagPipelineStep): void => {
		if (onStepChange) {
			onStepChange(step);
		} else if (assistantId) {
			setMessageRagStep(assistantId, step);
		}
	};

	const emitSources = (sources: ChatRagSource[]): void => {
		if (onSourcesFound) {
			onSourcesFound(sources);
		} else if (assistantId) {
			setMessageSources(assistantId, sources);
		}
	};

	try {
		let parentChunks = indexer.indexedParentChunks;
		let allowedPaths: string[] | undefined = undefined;

		if (filterPaths && filterPaths.length > 0) {
			const filterPathSet = new Set(filterPaths.map(normalizeFilterPath).filter(Boolean));
			if (filterPathSet.size > 0) {
				parentChunks = parentChunks.filter((c) => matchesFilterPathSet(c.path, filterPathSet));
				allowedPaths = Array.from(new Set(parentChunks.map((c) => c.path)));
			}
		}

		let normalizedExcludedRawPaths: string[] | undefined = undefined;
		if (excludePaths && excludePaths.length > 0) {
			const excludeSet = new Set(excludePaths.map(normalizeFilterPath).filter(Boolean));
			if (excludeSet.size > 0) {
				const matchedRawPaths = new Set<string>(excludeSet);
				for (const c of parentChunks) {
					if (excludeSet.has(normalizeFilterPath(c.path))) {
						matchedRawPaths.add(c.path);
					}
				}
				normalizedExcludedRawPaths = Array.from(matchedRawPaths);
				parentChunks = parentChunks.filter(c => !excludeSet.has(normalizeFilterPath(c.path)));
				if (allowedPaths) {
					allowedPaths = allowedPaths.filter(p => !excludeSet.has(normalizeFilterPath(p)));
				}
			}
		}

		const ragStart = Date.now();
		const taskProviderConfig = (connections.taskProviderId && connections.taskModelId)
			? findSupportedProvider(connections.providers, connections.taskProviderId)
			: undefined;
		const vaultCwd = app ? getVaultBasePath(app) : undefined;
		const activeModelName = resolveActiveEmbeddingModelName(connections.embedding);
		const cragThreshold = getAdaptiveMinSimilarity(0.55, activeModelName, rag.minSimilarity);

		// [0] Query Rewriting / Multi-Query (Opt-in + 태스크 모델 가드레일)
		let extraQueries: WeightedSearchQuery[] = [];
		let optimizationStatus = 'disabled';
		let optimizationReason: string | undefined;
		if (rag.enableQueryOptimization && taskProviderConfig && userText.trim().length > 0) {
			emitStep('rewriting');
			const opt = await optimizeSearchQueries({
				userText,
				recentHistory,
				providerConfig: taskProviderConfig,
				modelId: connections.taskModelId,
				signal,
				cwd: vaultCwd,
			});
			extraQueries = opt.extraQueries;
			optimizationStatus = opt.status;
			optimizationReason = opt.reason;
		}

		// [1] Searching (Hybrid + Multi-Query RRF + Obsidian Link 1-hop)
		emitStep('searching');

		const rerankerProviderConfig = (connections.rerankerProviderId && connections.rerankerModelId)
			? findSupportedProvider(connections.providers, connections.rerankerProviderId)
			: undefined;
		const useReranker = Boolean(rerankerProviderConfig);

		// 리랭커 사용 시에는 K * 2 개 추출
		const initialTopK = useReranker ? rag.topK * 2 : rag.topK;
		const hybridAlpha = typeof rag.hybridAlpha === 'number' ? rag.hybridAlpha : 0.5;
		const enableLinkExpansion = rag.enableLinkExpansion !== false;

		const oramaExcludedPaths =
			!allowedPaths && normalizedExcludedRawPaths && normalizedExcludedRawPaths.length > 0
				? normalizedExcludedRawPaths
				: undefined;
		const corpusDf = indexer.getCorpusTokenDf?.();

		let results = await searchVault(
			userText,
			parentChunks,
			indexer.oramaDb,
			(texts: string[]) => indexer.embed(texts),
			initialTopK,
			rag.minSimilarity,
			hybridAlpha,
			allowedPaths,
			{
				app,
				enableLinkExpansion,
				extraQueries,
				...(oramaExcludedPaths ? { excludedPaths: oramaExcludedPaths } : {}),
				...(corpusDf ? { corpusDf } : {}),
				...(useReranker ? { maxChunksPerPath: 3 } : {}),
			},
		);

		// [1.5] 경량 CRAG 1회 폴백 (결과 없음 또는 저신뢰 시 넓은 키워드 + 선택적 vectorOnly HyDE 재검색)
		let cragTriggered = false;
		let cragHydeUsed = false;
		if (
			rag.enableCragFallback &&
			taskProviderConfig &&
			userText.trim().length > 0 &&
			isLowConfidenceResults(results, cragThreshold)
		) {
			const cragPlan = await generateCragFallbackPlan({
				userText,
				providerConfig: taskProviderConfig,
				modelId: connections.taskModelId,
				signal,
				cwd: vaultCwd,
			});
			if (cragPlan) {
				const cragMinSimilarity = rag.minSimilarity > 0 ? Math.max(0.12, rag.minSimilarity * 0.7) : 0.0;
				if (cragPlan.broadQuery) {
					const cragExtraQueries: WeightedSearchQuery[] | undefined =
						cragPlan.hydeDocument && hybridAlpha > 0
							? [{ query: cragPlan.hydeDocument, weight: 0.5, vectorOnly: true }]
							: undefined;
					if (cragExtraQueries) {
						cragHydeUsed = true;
					}
					cragTriggered = true;
					const fallbackResults = await searchVault(
						cragPlan.broadQuery,
						parentChunks,
						indexer.oramaDb,
						(texts: string[]) => indexer.embed(texts),
						initialTopK,
						cragMinSimilarity,
						hybridAlpha,
						allowedPaths,
						{
							app,
							enableLinkExpansion,
							...(cragExtraQueries ? { extraQueries: cragExtraQueries } : {}),
							...(oramaExcludedPaths ? { excludedPaths: oramaExcludedPaths } : {}),
							...(corpusDf ? { corpusDf } : {}),
							...(useReranker ? { maxChunksPerPath: 3 } : {}),
						},
					);
					results = mergeSearchResults(results, fallbackResults, initialTopK);
				} else if (cragPlan.hydeDocument && hybridAlpha > 0) {
					// broadQuery 파싱 없이 유효한 HyDE만 반환된 경우 벡터 전용 폴백 수행
					cragTriggered = true;
					cragHydeUsed = true;
					const fallbackResults = await searchVault(
						cragPlan.hydeDocument,
						parentChunks,
						indexer.oramaDb,
						(texts: string[]) => indexer.embed(texts),
						initialTopK,
						cragMinSimilarity,
						1.0,
						allowedPaths,
						{
							app,
							enableLinkExpansion,
							...(oramaExcludedPaths ? { excludedPaths: oramaExcludedPaths } : {}),
							...(corpusDf ? { corpusDf } : {}),
							...(useReranker ? { maxChunksPerPath: 3 } : {}),
						},
					);
					results = mergeSearchResults(results, fallbackResults, initialTopK);
				}
			}
		}

		debugLogger.logSystem('rag', `parentChunks: ${parentChunks.length}, Initial Results: ${results.length}`, {
			optimizationStatus,
			...(optimizationReason ? { optimizationReason } : {}),
			extraQueryCount: extraQueries.length,
			cragTriggered,
			cragHydeUsed,
			linkExpandedCount: results.filter(r => r.expandedViaLink).length,
		});

		if (results.length === 0) {
			emitStep(null);
			return { ragContext: existingContext, ragChunksForLog: undefined };
		}

		// [2] Reranking
		if (rerankerProviderConfig) {
			emitStep('reranking');
			results = await rerankChunks(
				userText,
				results,
				rerankerProviderConfig,
				connections.rerankerModelId,
				rag.topK,
				signal,
				{ minNativeScore: 0.15 },
			);
		}

		// [3] Generating (End of Pipeline)
		emitStep('generating');

		const ragText = formatRagContext(results);
		const ragContext = existingContext
			? `${existingContext}\n\n---\n\n${ragText}`
			: ragText;

		const ragChunksForLog: RagChunkMeta[] = results.map((r) => {
			let bestText = r.bestChildText;
			if (!bestText) {
				const fullText = r.chunk?.text || '';
				const lowerText = fullText.toLowerCase();
				const queryTerms = userText.toLowerCase().split(/\s+/).filter(t => t.length > 0);
				let bestIndex = 0;
				for (const term of queryTerms) {
					const idx = lowerText.indexOf(term);
					if (idx !== -1) {
						bestIndex = Math.max(0, idx - 50);
						break;
					}
				}
				bestText = fullText.slice(bestIndex, bestIndex + 1000);
			}

			return {
				filePath: r.chunk?.path ?? '',
				score: r.score ?? 0,
				preview: bestText.slice(0, 200),
				fullContent: bestText,
			};
		});

		debugLogger.logRagSearch({
			query: userText,
			topK: rag.topK,
			chunks: ragChunksForLog,
			durationMs: Date.now() - ragStart,
		});

		const uniqueSourcesMap = new Map<string, string>();
		for (const chunk of ragChunksForLog) {
			if (chunk.filePath && !uniqueSourcesMap.has(chunk.filePath)) {
				// 가장 점수가 높은 (순서상 앞선) 청크의 원문 텍스트를 저장
				uniqueSourcesMap.set(chunk.filePath, chunk.fullContent);
			}
		}

		if (uniqueSourcesMap.size > 0) {
			const sourcesToSet = Array.from(uniqueSourcesMap.entries()).map(([p, text]) => ({
				filePath: p,
				chunkText: text
			}));
			emitSources(sourcesToSet);
		}

		return { ragContext, ragChunksForLog };
	} catch (err) {
		if (err instanceof Error && err.name === 'AbortError') {
			emitStep(null);
			throw err;
		}
		emitStep(null);
		debugLogger.logError('rag', err instanceof Error ? err : new Error(`RAG 검색 실패: ${err}`));
		return { ragContext: existingContext, ragChunksForLog: undefined };
	}
}
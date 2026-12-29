/**
 * researchCollector.ts
 *
 * 하위 질문 목록을 받아 볼트 RAG 검색과 웹 검색·3단 전문 추출을 병렬(동시성 제한) 수행합니다.
 * - 웹 전문 추출 우선순위(Pro): 프로바이더 `rawContent` → `core/web/webPageExtractor` → 스니펫 폴백
 * - 매 요청 경계에서 AbortSignal 및 `shouldStop()`을 확인해 수집된 자료만으로 즉시 합성 전환 가능
 */

import { TFile, normalizePath, type App } from 'obsidian';
import { isLocalProvider } from '../../../core/llm-providers';
import { WebFetchAbortError, fetchAndExtractWebPage } from '../../../core/web/webPageExtractor';
import { debugLogger } from '../../../shared/debugLogger';
import { t } from '../../../shared/locales/helpers';
import type { SearchResult } from '../../../shared/types/rag.types';
import type {
	ResearchScope,
	ResearchSubQuestion,
} from '../../../shared/types/research.types';
import type { LLMProviderConfig } from '../../../shared/types/settings.types';
import type { WebSearchSettings } from '../../../core/settings/settings.types';
import { normalizeError } from '../../../shared/utils/errorUtils';
import { isWebSearchProviderConfigured } from '../../../shared/utils/webSearchConfig';
import type { VaultIndexer } from '../../rag/indexer';
import { rerankChunks } from '../../rag/reranker';
import { searchVault } from '../../rag/search';
import { createWebSearchProvider, type IWebSearchProvider } from '../../web-search/webSearchService';
import { EvidenceStore, normalizeResearchUrl } from './evidenceStore';

/** 딥리서치 볼트 검색 리랭커 설정 */
export interface ResearchRerankerConfig {
	providerConfig: LLMProviderConfig;
	modelId: string;
}

/** 리랭킹 함수 시그니처 (테스트 주입 및 레이어 경계 공유용) */
export type ResearchRerankFn = typeof rerankChunks;

type VaultRerankMode = 'none' | 'native' | 'prompt';

/**
 * 리랭킹 모드에 맞춰 UI 표시용 점수와 교체 비교용 점수를 분리 계산합니다.
 * - native: 리랭커가 덮어쓴 0~1 점수를 그대로 사용
 * - prompt: 순위 신호와 원본 신호(BM25 단독 매칭 보정 포함)를 가중 결합해 Listwise 순위 유실 방지
 * - none: 기존 표시 점수(rawVectorScore ?? score)를 유지하되 BM25 단독 매칭은 정규화 점수 사용
 */
function resolveVaultScores(
	result: SearchResult,
	rankIndex: number,
	totalCount: number,
	rerankMode: VaultRerankMode,
): { score: number; evictionScore: number } {
	if (rerankMode === 'native') {
		return { score: result.score, evictionScore: result.score };
	}

	const displayScore = result.rawVectorScore ?? result.score;
	const rawVectorScore = result.rawVectorScore;
	const bm25Score = result.bm25Score;
	const hasRawVector = typeof rawVectorScore === 'number';
	const hasPositiveBm25 = typeof bm25Score === 'number' && bm25Score > 0;
	const baseSignal = typeof rawVectorScore === 'number'
		? Math.min(1, Math.max(0, rawVectorScore))
		: typeof bm25Score === 'number' && bm25Score > 0
			? bm25Score / (bm25Score + 3)
			: result.score;

	if (rerankMode === 'prompt') {
		const rankSignal = 0.85 - (rankIndex / Math.max(totalCount, 1)) * 0.45;
		const evictionScore = hasRawVector || hasPositiveBm25
			? 0.65 * rankSignal + 0.35 * baseSignal
			: rankSignal;
		return { score: displayScore, evictionScore };
	}

	return { score: displayScore, evictionScore: baseSignal };
}

const VAULT_CONCURRENCY = 4;
const WEB_SEARCH_CONCURRENCY = 2;
const WEB_EXTRACT_CONCURRENCY = 2;
const MIN_RAW_CONTENT_CHARS = 200;

/** 동시성 상한을 두고 비동기 작업 목록을 실행합니다. */
async function runWithConcurrency<T>(
	items: readonly T[],
	limit: number,
	worker: (item: T) => Promise<void>,
	shouldStop?: () => boolean,
): Promise<void> {
	let idx = 0;
	const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
		while (idx < items.length) {
			if (shouldStop?.()) return;
			const current = items[idx++];
			await worker(current);
		}
	});
	await Promise.all(runners);
}

/** 폴더 필터 경로에 해당하는 볼트 파일 경로 목록을 반환합니다. */
export function resolveAllowedPathsForFolder(app: App, folderPath: string): string[] {
	const cleaned = normalizePath(folderPath.trim()).replace(/^\/+|\/+$/g, '');
	if (!cleaned || cleaned === '.') return [];
	const prefix = `${cleaned}/`;
	const allFiles = app.vault.getFiles?.() ?? [];
	const matched: string[] = [];
	for (const file of allFiles) {
		if (file.path === cleaned || file.path.startsWith(prefix)) {
			matched.push(file.path);
		}
	}
	return matched;
}

/** 수집기 입력 파라미터 */
export interface CollectEvidenceParams {
	app: App;
	indexer: VaultIndexer | null;
	webSearchSettings?: WebSearchSettings;
	scope: ResearchScope;
	questions: readonly ResearchSubQuestion[];
	evidenceStore: EvidenceStore;
	maxVaultSources: number;
	maxWebSources: number;
	enableWebFullExtract: boolean;
	allowedPaths?: string[] | null;
	/** 볼트 검색 결과를 근거로 적재하기 전 경로 허용 여부를 확인하는 선택 필터 */
	filterVaultPath?: (path: string) => boolean;
	minSimilarity?: number;
	hybridAlpha?: number;
	signal?: AbortSignal;
	shouldStop?: () => boolean;
	onProgress?: (message: string) => void;
	onEvidenceUpdated?: (evidence: ReturnType<EvidenceStore['toArray']>) => void;
	/** 선택적 볼트 검색 리랭커 설정 (미지정 시 리랭킹 미수행) */
	reranker?: ResearchRerankerConfig;
	/** 테스트 주입용 리랭킹 함수 */
	rerankFn?: ResearchRerankFn;
	/** 테스트 주입용 웹 프로바이더 팩토리 */
	webProviderFactory?: typeof createWebSearchProvider;
}

/** 수집 결과 메타 */
export interface CollectEvidenceResult {
	vaultAdded: number;
	webAdded: number;
	webSkippedReason?: string;
	/** 웹 프로바이더 생성 또는 검색 호출에서 발생한 첫 번째 오류 메시지 */
	webError?: string;
	stoppedEarly: boolean;
}

/**
 * 하위 질문 목록에 대해 볼트 및 웹 근거를 수집해 `evidenceStore`에 적재합니다.
 */
export async function collectEvidenceForQuestions(
	params: CollectEvidenceParams,
): Promise<CollectEvidenceResult> {
	const activeQuestions = params.questions.filter((q) => q.enabled);
	if (activeQuestions.length === 0) {
		return { vaultAdded: 0, webAdded: 0, stoppedEarly: false };
	}

	const shouldStop = () => Boolean(params.signal?.aborted || params.shouldStop?.());
	const beforeVault = params.evidenceStore.getCountByType('vault');
	const beforeVaultIds = new Set(
		params.evidenceStore.toArray()
			.filter((item) => item.sourceType === 'vault')
			.map((item) => item.id),
	);
	const beforeWeb = params.evidenceStore.getCountByType('web');
	let webSkippedReason: string | undefined;
	let webError: string | undefined;

	const vaultTask = async (): Promise<void> => {
		if (params.scope === 'web') return;
		const { indexer } = params;
		if (!indexer || !indexer.oramaDb || indexer.indexedParentChunks.length === 0) {
			params.onProgress?.(t('deepResearch.progressMsg.vaultIndexEmpty'));
			return;
		}
		const effectiveVaultBudget = beforeVault > 0
			? Math.max(4, params.maxVaultSources - beforeVault)
			: params.maxVaultSources;
		const perQuestionTopK = Math.max(
			4,
			Math.min(12, Math.ceil(effectiveVaultBudget / activeQuestions.length) + 2),
		);
		const useReranker = Boolean(params.reranker);
		const initialTopK = useReranker ? Math.min(20, perQuestionTopK * 2) : perQuestionTopK;
		const maxChunksPerPath = useReranker ? 3 : 2;
		const vaultConcurrency = params.reranker
			? (isLocalProvider(params.reranker.providerConfig.type, params.reranker.providerConfig.baseUrl) ? 1 : 2)
			: VAULT_CONCURRENCY;
		const corpusDf = indexer.getCorpusTokenDf?.();

		await runWithConcurrency(
			activeQuestions,
			vaultConcurrency,
			async (q) => {
				if (shouldStop()) return;
				const query = q.vaultQuery || q.question;
				params.onProgress?.(t('deepResearch.progressMsg.searchingVault', { query }));
				try {
					const results = await searchVault(
						query,
						indexer.indexedParentChunks,
						indexer.oramaDb,
						(texts: string[]) => indexer.embed(texts),
						initialTopK,
						params.minSimilarity ?? 0.0,
						params.hybridAlpha ?? 0.5,
						params.allowedPaths ?? undefined,
						{
							app: params.app,
							enableLinkExpansion: true,
							maxChunksPerPath,
							...(corpusDf ? { corpusDf } : {}),
						},
					);
					if (shouldStop()) return;

					// 비허용 노트가 리랭커 API로 전송되거나 근거에 적재되지 않도록 선필터링
					const filterVaultPath = params.filterVaultPath;
					const allowedResults = filterVaultPath
						? results.filter((r) => filterVaultPath(r.chunk.path))
						: results;
					if (allowedResults.length === 0) return;

					let finalResults = allowedResults;
					let rerankMode: VaultRerankMode = 'none';
					if (params.reranker && allowedResults.length > 1) {
						const beforeScoreByChunkRef = new WeakMap<SearchResult['chunk'], number>();
						const beforeScoreById = new Map<string, number>();
						for (const item of allowedResults) {
							beforeScoreByChunkRef.set(item.chunk, item.score);
							if (item.chunk.id) {
								beforeScoreById.set(item.chunk.id, item.score);
							}
						}
						params.onProgress?.(t('deepResearch.progressMsg.rerankingVault', { query }));
						const rerank = params.rerankFn ?? rerankChunks;
						finalResults = await rerank(
							query,
							allowedResults,
							params.reranker.providerConfig,
							params.reranker.modelId,
							perQuestionTopK,
							params.signal,
							{ minNativeScore: 0.15 },
						);
						if (shouldStop()) return;

						// 네이티브 리랭커는 score를 덮어쓰므로 스냅샷과 비교해 점수 스케일을 구분
						const nativeUpdated = finalResults.some((r) => {
							const beforeScore = beforeScoreByChunkRef.get(r.chunk)
								?? (r.chunk.id ? beforeScoreById.get(r.chunk.id) : undefined);
							return beforeScore !== undefined && r.score !== beforeScore;
						});
						rerankMode = nativeUpdated ? 'native' : 'prompt';
					}

					for (let idx = 0; idx < finalResults.length; idx++) {
						if (shouldStop()) return;
						const r = finalResults[idx];
						if (filterVaultPath && !filterVaultPath(r.chunk.path)) continue;
						const { score, evictionScore } = resolveVaultScores(r, idx, finalResults.length, rerankMode);
						const abstractFile = params.app.vault.getAbstractFileByPath(r.chunk.path);
						const mtime = abstractFile instanceof TFile ? abstractFile.stat?.mtime : undefined;
						const basename = abstractFile instanceof TFile
							? abstractFile.basename
							: r.chunk.path.split('/').pop()?.replace(/\.md$/i, '') ?? r.chunk.path;
						params.evidenceStore.addVaultEvidence(
							{
								title: basename,
								path: r.chunk.path,
								content: r.chunk.text || r.bestChildText || '',
								score,
								evictionScore,
								mtime,
								subQuestionId: q.id,
							},
							params.maxVaultSources,
							{ allowScoreEviction: true },
						);
					}
					params.onEvidenceUpdated?.(params.evidenceStore.toArray());
				} catch (err) {
					if (shouldStop() || (err instanceof Error && err.name === 'AbortError')) return;
					debugLogger.logWarn('research', `Vault search failed for "${q.vaultQuery}": ${normalizeError(err).message}`);
				}
			},
			shouldStop,
		);
	};

	const webTask = async (): Promise<void> => {
		if (params.scope === 'vault') return;
		const ws = params.webSearchSettings;
		const activeConfig = ws?.enabled
			? ws.providers.find((p) => p.type === ws.activeProviderId)
			: undefined;
		if (!ws?.enabled || !activeConfig || !isWebSearchProviderConfigured(activeConfig)) {
			webSkippedReason = 'web-not-configured';
			params.onProgress?.(t('deepResearch.progressMsg.webNotConfigured'));
			return;
		}

		let provider: IWebSearchProvider;
		try {
			const factory = params.webProviderFactory ?? createWebSearchProvider;
			provider = factory(activeConfig);
		} catch (err) {
			webSkippedReason = 'web-provider-error';
			const errMsg = normalizeError(err).message;
			webError = webError ?? errMsg;
			debugLogger.logWarn('research', `Failed to create web search provider: ${errMsg}`);
			return;
		}

		const effectiveWebBudget = beforeWeb > 0
			? Math.max(2, params.maxWebSources - beforeWeb)
			: params.maxWebSources;
		const perQuestionWebK = Math.max(
			2,
			Math.min(6, Math.ceil(effectiveWebBudget / activeQuestions.length) + 1),
		);
		const pendingExtracts: Array<{ title: string; url: string; snippet: string; subQuestionId: string }> = [];

		await runWithConcurrency(
			activeQuestions,
			WEB_SEARCH_CONCURRENCY,
			async (q) => {
				if (shouldStop()) return;
				params.onProgress?.(t('deepResearch.progressMsg.searchingWeb', { query: q.webQuery || q.question }));
				try {
					const results = await provider.search(q.webQuery || q.question, perQuestionWebK, {
						includeRawContent: params.enableWebFullExtract,
						signal: params.signal,
					});
					for (const r of results) {
						if (shouldStop()) return;
						if (!r.url) continue;
						const rawContent = typeof r.rawContent === 'string' ? r.rawContent.trim() : '';
						if (params.enableWebFullExtract && rawContent.length >= MIN_RAW_CONTENT_CHARS) {
							params.evidenceStore.addWebEvidence(
								{
									title: r.title,
									url: r.url,
									content: rawContent,
									snippet: r.content,
									extractStatus: 'full',
									subQuestionId: q.id,
								},
								params.maxWebSources,
							);
						} else if (params.enableWebFullExtract) {
							// 스니펫을 먼저 확보해 두고, 직후 2차 직접 추출에서 성공하면 'full'로 승격
							const added = params.evidenceStore.addWebEvidence(
								{
									title: r.title,
									url: r.url,
									content: r.content,
									snippet: r.content,
									extractStatus: 'snippet',
									subQuestionId: q.id,
								},
								params.maxWebSources,
							);
							if (added && added.extractStatus !== 'full') {
								pendingExtracts.push({
									title: r.title,
									url: r.url,
									snippet: r.content,
									subQuestionId: q.id,
								});
							}
						} else {
							params.evidenceStore.addWebEvidence(
								{
									title: r.title,
									url: r.url,
									content: r.content,
									snippet: r.content,
									extractStatus: 'snippet',
									subQuestionId: q.id,
								},
								params.maxWebSources,
							);
						}
					}
					params.onEvidenceUpdated?.(params.evidenceStore.toArray());
				} catch (err) {
					if (shouldStop()) return;
					const errMsg = normalizeError(err).message;
					webError = webError ?? errMsg;
					debugLogger.logWarn('research', `Web search failed for "${q.webQuery}": ${errMsg}`);
				}
			},
			shouldStop,
		);

		// Pro 2단 폴백: 프로바이더 전문이 없는 URL만 직접 HTTP 추출 시도
		if (params.enableWebFullExtract && pendingExtracts.length > 0 && !shouldStop()) {
			const seenUrls = new Set<string>();
			const uniqueTargets = pendingExtracts.filter((item) => {
				const normUrl = normalizeResearchUrl(item.url);
				if (!normUrl || seenUrls.has(normUrl)) return false;
				seenUrls.add(normUrl);
				return true;
			});

			await runWithConcurrency(
				uniqueTargets,
				WEB_EXTRACT_CONCURRENCY,
				async (target) => {
					if (shouldStop()) return;
					params.onProgress?.(t('deepResearch.progressMsg.extractingPage', { target: target.title || target.url }));
					try {
						const extracted = await fetchAndExtractWebPage(target.url, params.signal);
						if (extracted.ok && extracted.markdownText.trim().length >= MIN_RAW_CONTENT_CHARS) {
							params.evidenceStore.addWebEvidence(
								{
									title: extracted.metadata.title || target.title,
									url: target.url,
									content: extracted.markdownText,
									snippet: target.snippet,
									extractStatus: 'full',
									subQuestionId: target.subQuestionId,
								},
								params.maxWebSources,
							);
						} else {
							if (extracted.metadata.fallbackReason === 'blocked-or-paywall') {
								params.evidenceStore.markWebExtractStatus(target.url, 'blocked-fallback');
							}
						}
						params.onEvidenceUpdated?.(params.evidenceStore.toArray());
					} catch (err) {
						if (err instanceof WebFetchAbortError || shouldStop()) return;
						debugLogger.logWarn('research', `Web extract failed for ${target.url}: ${normalizeError(err).message}`);
					}
				},
				shouldStop,
			);
		}
	};

	await Promise.all([vaultTask(), webTask()]);

	const vaultAdded = params.evidenceStore.toArray()
		.filter((item) => item.sourceType === 'vault' && !beforeVaultIds.has(item.id))
		.length;

	return {
		vaultAdded,
		webAdded: params.evidenceStore.getCountByType('web') - beforeWeb,
		webSkippedReason,
		...(webError ? { webError } : {}),
		stoppedEarly: shouldStop(),
	};
}

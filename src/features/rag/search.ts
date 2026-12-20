/**
 * 임베딩 벡터 기반 코사인 유사도 검색 + BM25 하이브리드 + Multi-Query RRF + 1-Hop 위키링크 확장.
 */

import { type App, normalizePath } from 'obsidian';
import type { SearchResult, ParentChunk, ChildChunk } from '../../shared/types/rag.types';
import { calculateBM25 } from './bm25';
import { tokenizeCjkBigram } from './utils/tokenizer';
import { t } from '../../shared/locales/helpers';
import type { OramaStore } from './oramaStore';
import { getOneHopLinkedNeighbors } from './linkGraph';
import { debugLogger } from '../../shared/debugLogger';

export interface WeightedSearchQuery {
	query: string;
	weight: number;
}

export interface SearchVaultOptions {
	/** 위키링크 1-hop 확장을 위한 Obsidian App 인스턴스 */
	app?: App;
	/** 위키링크 1-hop 확장 활성화 여부 (기본: false) */
	enableLinkExpansion?: boolean;
	/** Multi-Query RRF 병합용 추가 쿼리 목록 */
	extraQueries?: WeightedSearchQuery[];
	/** allowedPaths 없이 특정 경로만 제외할 때 Orama `nin` 필터로 전달할 경로 목록 */
	excludedPaths?: string[];
	/** 전체 코퍼스 기준 토큰별 문서 빈도 맵 (BM25 IDF 스케일 왜곡 방지용) */
	corpusDf?: ReadonlyMap<string, number>;
	/** 1차 검색 시 동일 문서당 최대 허용 청크 수 (2-pass 폴백으로 topK 손실 방지) */
	maxChunksPerPath?: number;
}

interface SingleQueryCandidate {
	parentId: string;
	rrfScore: number;
	vectorScore: number;
	rawVectorScore?: number;
	bm25Score: number;
	bestChildText?: string;
}

const RRF_K = 60;
const SMALL_CORPUS_EXACT_DF_LIMIT = 500;
const OVERLAP_SEARCH_MAX_CHARS = 400;
const OVERLAP_MIN_MATCH_CHARS = 15;

/**
 * 소규모 코퍼스(<= 500)에서 corpusDf가 미제공된 경우 쿼리 토큰에 대한 정확한 문서 빈도(DF)를 계산합니다.
 */
function computeQueryCorpusDf(
	queryText: string,
	parentChunks: readonly ParentChunk[],
): ReadonlyMap<string, number> {
	const queryTokens = tokenizeCjkBigram(queryText, { deduplicate: true });
	const queryTokenSet = new Set(queryTokens);
	const dfMap = new Map<string, number>();
	if (queryTokenSet.size === 0) return dfMap;

	for (const chunk of parentChunks) {
		const searchableText = chunk.contextPrefix
			? `${chunk.contextPrefix} ${chunk.text}`
			: chunk.text;
		const uniqueTokens = tokenizeCjkBigram(searchableText, { deduplicate: true });
		for (const token of uniqueTokens) {
			if (queryTokenSet.has(token)) {
				dfMap.set(token, (dfMap.get(token) ?? 0) + 1);
			}
		}
	}
	return dfMap;
}

/**
 * 단일 문서가 topK를 독점하지 않도록 1차 패스에서 경로당 maxPerPath개까지 선택하고,
 * 부족한 슬롯은 2차 패스에서 점수순으로 보충합니다.
 */
function selectDiverseTopK(
	sorted: readonly SearchResult[],
	topK: number,
	maxPerPath: number,
): SearchResult[] {
	if (topK <= 0 || sorted.length === 0) return [];
	if (maxPerPath <= 0 || maxPerPath >= topK) {
		return sorted.slice(0, topK);
	}

	const picked: SearchResult[] = [];
	const deferred: SearchResult[] = [];
	const pathCounts = new Map<string, number>();

	for (const item of sorted) {
		if (picked.length >= topK) break;
		const normPath = normalizePath(item.chunk.path);
		const count = pathCounts.get(normPath) ?? 0;
		if (count < maxPerPath) {
			picked.push(item);
			pathCounts.set(normPath, count + 1);
		} else {
			deferred.push(item);
		}
	}

	if (picked.length < topK) {
		for (const item of deferred) {
			if (picked.length >= topK) break;
			picked.push(item);
		}
	}

	return picked;
}

/** 두 인접 청크 문자열 사이의 중복(overlap) 꼬리/머리 구간을 제거하고 병합합니다. */
function mergeTextWithOverlap(prevText: string, nextText: string): string {
	const maxLen = Math.min(prevText.length, nextText.length, OVERLAP_SEARCH_MAX_CHARS);
	for (let len = maxLen; len >= OVERLAP_MIN_MATCH_CHARS; len--) {
		if (prevText.endsWith(nextText.slice(0, len))) {
			return prevText + nextText.slice(len);
		}
	}
	return `${prevText}\n\n${nextText}`;
}

/** 동일 노트의 연속된 chunkIndex 청크들을 병합해 overlap 중복을 제거합니다. */
function mergeAdjacentChunks(results: readonly SearchResult[]): SearchResult[] {
	if (results.length <= 1) return [...results];

	const indicesByPath = new Map<string, number[]>();
	for (let i = 0; i < results.length; i++) {
		const np = normalizePath(results[i].chunk.path);
		const list = indicesByPath.get(np);
		if (list) {
			list.push(i);
		} else {
			indicesByPath.set(np, [i]);
		}
	}

	const consumed = new Set<number>();
	const mergedByAnchor = new Map<number, SearchResult>();

	for (const indices of indicesByPath.values()) {
		if (indices.length <= 1) continue;
		// chunkIndex 오름차순으로 정렬해 연속 구간을 하나의 그룹으로 병합
		const sortedByChunk = [...indices].sort(
			(a, b) => results[a].chunk.chunkIndex - results[b].chunk.chunkIndex,
		);

		let run: number[] = [sortedByChunk[0]];
		const flushRun = () => {
			if (run.length <= 1) return;
			// 원래 검색 순위가 가장 앞선 청크의 위치에 병합 결과를 배치
			const anchorIdx = Math.min(...run);
			let combinedText = results[run[0]].chunk.text;
			for (let k = 1; k < run.length; k++) {
				combinedText = mergeTextWithOverlap(combinedText, results[run[k]].chunk.text);
			}
			const anchor = results[anchorIdx];
			mergedByAnchor.set(anchorIdx, {
				...anchor,
				chunk: {
					...anchor.chunk,
					text: combinedText,
				},
			});
			for (const idx of run) {
				if (idx !== anchorIdx) consumed.add(idx);
			}
		};

		for (let i = 1; i < sortedByChunk.length; i++) {
			const prevIdx = sortedByChunk[i - 1];
			const currIdx = sortedByChunk[i];
			if (results[currIdx].chunk.chunkIndex === results[prevIdx].chunk.chunkIndex + 1) {
				run.push(currIdx);
			} else {
				flushRun();
				run = [currIdx];
			}
		}
		flushRun();
	}

	const out: SearchResult[] = [];
	for (let i = 0; i < results.length; i++) {
		if (consumed.has(i)) continue;
		out.push(mergedByAnchor.get(i) ?? results[i]);
	}
	return out;
}

/**
 * 단일 쿼리에 대해 이미 확보된 임베딩 벡터와 텍스트를 기반으로
 * Orama 벡터 검색 + BM25 점수 + RRF 순위 점수를 계산합니다.
 */
async function evaluateSingleQuery(
	queryText: string,
	queryEmbedding: number[],
	parentChunks: ParentChunk[],
	parentMap: Map<string, ParentChunk>,
	oramaDb: OramaStore,
	topK: number,
	alpha: number,
	allowedPaths?: string | string[] | null,
	vectorLimitOverride?: number,
	excludedPaths?: string[],
	corpusDf?: ReadonlyMap<string, number>,
): Promise<{
	candidates: Map<string, SingleQueryCandidate>;
	maxBm25Score: number;
}> {
	const limit = vectorLimitOverride ?? Math.max(50, topK * 8);
	const hasExclusions = Boolean(excludedPaths && excludedPaths.length > 0);
	const hits = hasExclusions
		? await oramaDb.search(queryEmbedding, limit, allowedPaths, excludedPaths)
		: await oramaDb.search(queryEmbedding, limit, allowedPaths);
	debugLogger.logDebug('rag', `Orama hits: ${hits.length}`);

	// 하위 청크 결과를 상위 청크 기준으로 그룹화
	const parentVectorScores = new Map<
		string,
		{ maxScore: number; sumScore: number; count: number; bestChildText?: string }
	>();

	for (const hit of hits) {
		const child = hit.activeDocument as unknown as ChildChunk;
		if (!child || !child.parentId) continue;

		const parentId = child.parentId;
		const score = hit.score;

		const existing = parentVectorScores.get(parentId);
		if (!existing) {
			parentVectorScores.set(parentId, {
				maxScore: score,
				sumScore: score,
				count: 1,
				bestChildText: child.text,
			});
		} else {
			if (score > existing.maxScore) {
				existing.maxScore = score;
				existing.bestChildText = child.text;
			}
			existing.sumScore += score;
			existing.count += 1;
		}
	}

	// 상위 청크 대상 BM25 점수 계산 (키워드 매칭 최적화)
	const bm25Candidates: ParentChunk[] = [];
	if (queryText.trim().length > 0) {
		const fulltextLimit = Math.max(50, topK * 5);
		const fulltextHits = hasExclusions
			? await oramaDb.searchFulltext(queryText, fulltextLimit, allowedPaths, excludedPaths)
			: await oramaDb.searchFulltext(queryText, fulltextLimit, allowedPaths);

		const candidateParentIds = new Set<string>();
		for (const hit of fulltextHits) {
			if (hit.parentId) candidateParentIds.add(hit.parentId);
		}
		for (const pid of parentVectorScores.keys()) {
			candidateParentIds.add(pid);
		}

		for (const pid of candidateParentIds) {
			const p = parentMap.get(pid);
			if (p) bm25Candidates.push(p);
		}
	}

	// 전체 코퍼스 DF가 있으면 정확한 IDF를 쓰고, 소규모 코퍼스는 쿼리 토큰 기준으로 즉시 산출,
	// 대규모 코퍼스에서 DF가 없으면 후보군 크기 기준 N을 사용해 IDF 부풀림을 방지
	const effectiveCorpusDf =
		corpusDf ??
		(bm25Candidates.length > 0 && parentChunks.length <= SMALL_CORPUS_EXACT_DF_LIMIT
			? computeQueryCorpusDf(queryText, parentChunks)
			: undefined);
	const effectiveN = effectiveCorpusDf ? parentChunks.length : bm25Candidates.length;
	const bm25Results = calculateBM25(
		queryText,
		bm25Candidates,
		1.2,
		0.75,
		effectiveN,
		effectiveCorpusDf,
	);
	const bm25ScoreMap = new Map<string, number>();
	let maxBm25Score = 0.0001;
	for (let i = 0; i < bm25Candidates.length; i++) {
		const score = bm25Results[i].score;
		bm25ScoreMap.set(bm25Candidates[i].id, score);
		if (score > maxBm25Score) {
			maxBm25Score = score;
		}
	}

	const rawEntries: Array<{
		parentId: string;
		vectorScore: number;
		rawVectorScore?: number;
		bm25Score: number;
		bestChildText?: string;
	}> = [];

	for (const [parentId, stats] of parentVectorScores.entries()) {
		if (!parentMap.has(parentId)) continue;
		const vectorScore = stats.maxScore + (stats.count - 1) * 0.05;
		const bm25Score = bm25ScoreMap.get(parentId) ?? 0;
		rawEntries.push({
			parentId,
			vectorScore,
			rawVectorScore: stats.maxScore,
			bm25Score,
			bestChildText: stats.bestChildText,
		});
		bm25ScoreMap.delete(parentId);
	}

	for (const [parentId, bm25Score] of bm25ScoreMap.entries()) {
		if (bm25Score > 0 && parentMap.has(parentId)) {
			rawEntries.push({
				parentId,
				vectorScore: 0,
				bm25Score,
			});
		}
	}

	const sortedByVector = [...rawEntries].sort((a, b) => b.vectorScore - a.vectorScore);
	const sortedByBm25 = [...rawEntries].sort((a, b) => b.bm25Score - a.bm25Score);

	const vectorRankMap = new Map<string, number>();
	sortedByVector.forEach((r, i) => vectorRankMap.set(r.parentId, i + 1));

	const bm25RankMap = new Map<string, number>();
	sortedByBm25.forEach((r, i) => bm25RankMap.set(r.parentId, i + 1));

	const candidates = new Map<string, SingleQueryCandidate>();
	for (const entry of rawEntries) {
		const vRank = vectorRankMap.get(entry.parentId)!;
		const bRank = bm25RankMap.get(entry.parentId)!;
		const vScore = entry.vectorScore > 0 ? 1 / (RRF_K + vRank) : 0;
		const bScore = entry.bm25Score > 0 ? 1 / (RRF_K + bRank) : 0;
		const rrfScore = alpha * vScore + (1 - alpha) * bScore;

		candidates.set(entry.parentId, {
			parentId: entry.parentId,
			rrfScore,
			vectorScore: entry.vectorScore,
			rawVectorScore: entry.rawVectorScore,
			bm25Score: entry.bm25Score,
			bestChildText: entry.bestChildText,
		});
	}

	return { candidates, maxBm25Score };
}

/** 1차 검색 결과가 minSimilarity 또는 유의미한 BM25 임계치를 통과하는지 판별합니다. */
function passesPrimaryFilter(
	r: SearchResult,
	minSimilarity: number,
	globalMaxBm25: number,
): boolean {
	const hasSufficientVector =
		r.rawVectorScore !== undefined
			? r.rawVectorScore >= minSimilarity
			: r.vectorScore !== undefined && r.vectorScore >= minSimilarity && r.vectorScore > 0;
	if (hasSufficientVector) return true;
	if (minSimilarity <= 0) {
		return (r.bm25Score ?? 0) > 0;
	}
	return r.rawVectorScore === undefined && (r.bm25Score ?? 0) >= Math.max(1.5, globalMaxBm25 * 0.5);
}

// ─── Search ───────────────────────────────────────────────────────────────────

/**
 * 쿼리 텍스트에 대한 벡터 + BM25 하이브리드 검색.
 * 선택적으로 Multi-Query RRF 융합 및 Obsidian 위키링크 1-hop 확장을 수행합니다.
 */
export async function searchVault(
	query: string,
	parentChunks: ParentChunk[],
	oramaDb: OramaStore | null,
	embedFn: (texts: string[]) => Promise<number[][]>,
	topK: number,
	minSimilarity = 0.0,
	alpha = 0.5,
	allowedPaths?: string | string[] | null,
	options?: SearchVaultOptions,
): Promise<SearchResult[]> {
	if (!oramaDb) return [];
	if (parentChunks.length === 0) return [];
	if (Array.isArray(allowedPaths) && allowedPaths.length === 0) return [];

	const parentMap = new Map<string, ParentChunk>();
	for (const p of parentChunks) {
		parentMap.set(p.id, p);
	}

	const hasNonEmptyQuery = query.trim().length > 0;
	const validExtras = hasNonEmptyQuery
		? (options?.extraQueries ?? [])
				.filter(eq => eq.query.trim().length > 0 && eq.weight > 0)
				.slice(0, 2)
		: [];

	// 1. 원본 쿼리 + 추가 쿼리를 배치 1회로 임베딩
	const textsToEmbed = [query, ...validExtras.map(eq => eq.query)];
	const embeddings = await embedFn(textsToEmbed);
	const primaryEmbedding = embeddings?.[0];
	if (!primaryEmbedding || primaryEmbedding.length === 0) return [];

	// 2. 원본 쿼리 1차 평가 (항상 가중치 1.0 기준으로 유지)
	const primaryEval = await evaluateSingleQuery(
		query,
		primaryEmbedding,
		parentChunks,
		parentMap,
		oramaDb,
		topK,
		alpha,
		allowedPaths,
		undefined,
		options?.excludedPaths,
		options?.corpusDf,
	);

	const mergedMap = new Map<string, SearchResult>();
	for (const [parentId, cand] of primaryEval.candidates.entries()) {
		const chunk = parentMap.get(parentId);
		if (!chunk) continue;
		mergedMap.set(parentId, {
			chunk,
			score: cand.rrfScore,
			vectorScore: cand.vectorScore,
			rawVectorScore: cand.rawVectorScore,
			bm25Score: cand.bm25Score,
			bestChildText: cand.bestChildText,
		});
	}

	let globalMaxBm25 = primaryEval.maxBm25Score;

	// 3. Multi-Query 가중 RRF 병합 (원본 결과를 밀어내지 않는 Additive 융합)
	for (let i = 0; i < validExtras.length; i++) {
		const extraEmb = embeddings[i + 1];
		if (!extraEmb || extraEmb.length === 0) continue;

		const extraQuery = validExtras[i];
		const extraEval = await evaluateSingleQuery(
			extraQuery.query,
			extraEmb,
			parentChunks,
			parentMap,
			oramaDb,
			topK,
			alpha,
			allowedPaths,
			Math.max(30, topK * 4),
			options?.excludedPaths,
			options?.corpusDf,
		);
		if (extraEval.maxBm25Score > globalMaxBm25) {
			globalMaxBm25 = extraEval.maxBm25Score;
		}

		for (const [parentId, cand] of extraEval.candidates.entries()) {
			const chunk = parentMap.get(parentId);
			if (!chunk) continue;
			const weightedScore = cand.rrfScore * extraQuery.weight;
			const existing = mergedMap.get(parentId);
			if (existing) {
				existing.score += weightedScore;
				if ((existing.bm25Score ?? 0) < cand.bm25Score) {
					existing.bm25Score = cand.bm25Score;
				}
				// 원본 쿼리의 순수 BM25 매칭(rawVectorScore === undefined)에 추가 쿼리의 저유사도 벡터가 덮어써져 탈락하는 것을 방지
				const isPureBm25Primary = existing.rawVectorScore === undefined && (existing.bm25Score ?? 0) > 0;
				const canAdoptVectorScore =
					cand.rawVectorScore !== undefined &&
					(!isPureBm25Primary || cand.rawVectorScore >= minSimilarity);
				if (canAdoptVectorScore && (existing.rawVectorScore ?? 0) < (cand.rawVectorScore ?? 0)) {
					existing.rawVectorScore = cand.rawVectorScore;
				}
				if (!existing.bestChildText && cand.bestChildText) {
					existing.bestChildText = cand.bestChildText;
				}
			} else {
				mergedMap.set(parentId, {
					chunk,
					score: weightedScore,
					vectorScore: cand.vectorScore,
					rawVectorScore: cand.rawVectorScore,
					bm25Score: cand.bm25Score,
					bestChildText: cand.bestChildText,
				});
			}
		}
	}

	// 4. Obsidian 위키링크 1-Hop 그래프 확장 (추가 임베딩 비용 0)
	if (options?.enableLinkExpansion && options?.app && hasNonEmptyQuery && mergedMap.size > 0) {
		const rankedBeforeLink = Array.from(mergedMap.values()).sort((a, b) => b.score - a.score);
		const qualifiedSeeds = minSimilarity > 0
			? rankedBeforeLink.filter(r => passesPrimaryFilter(r, minSimilarity, globalMaxBm25))
			: rankedBeforeLink;
		const seedPaths: string[] = [];
		const seenSeedPaths = new Set<string>();
		for (const r of qualifiedSeeds) {
			const np = normalizePath(r.chunk.path);
			if (!seenSeedPaths.has(np)) {
				seenSeedPaths.add(np);
				seedPaths.push(r.chunk.path);
				if (seedPaths.length >= 3) break;
			}
		}

		// 이미 최종 topK 안에 들어갈 상위 결과 경로와 제외 경로를 링크 확장 대상에서 제외
		const topKPathSet = new Set(
			rankedBeforeLink.slice(0, topK).map(r => normalizePath(r.chunk.path)),
		);
		if (options?.excludedPaths) {
			for (const ep of options.excludedPaths) {
				topKPathSet.add(normalizePath(ep));
			}
		}

		const allowedPathSet =
			typeof allowedPaths === 'string'
				? new Set([normalizePath(allowedPaths)])
				: Array.isArray(allowedPaths)
					? new Set(allowedPaths.map(p => normalizePath(p)))
					: null;

		const neighbors = seedPaths.length > 0
			? getOneHopLinkedNeighbors(options.app, seedPaths, {
				maxNeighborsPerSeed: 4,
				maxTotalNeighbors: 10,
				allowedPathSet,
				excludePathSet: topKPathSet,
			})
			: [];

		if (neighbors.length > 0) {
			const neighborByPath = new Map(neighbors.map(n => [normalizePath(n.path), n]));
			const existingPathsInMerged = new Set(
				rankedBeforeLink.map(r => normalizePath(r.chunk.path)),
			);

			// 1차 검색 topK 경계 점수를 기준으로 링크 보너스 스케일 산정 (1위 Seed는 넘지 않도록 최종 반영 시에만 상한 적용)
			const top1Score = rankedBeforeLink[0]?.score ?? 1 / (RRF_K + 1);
			const topKBoundaryScore =
				rankedBeforeLink[Math.min(topK - 1, rankedBeforeLink.length - 1)]?.score ??
				1 / (RRF_K + Math.max(1, topK));
			const minLinkScore = minSimilarity > 0 ? Math.max(0.12, minSimilarity * 0.7) : 0.12;
			const maxLinkPromotions = Math.min(2, Math.max(1, Math.floor(topK / 2)));
			const significantBm25Threshold = minSimilarity > 0 ? Math.max(1.5, globalMaxBm25 * 0.5) : 0;

			// 경로당 최고 점수 ParentChunk 1개만 후보로 선정해 단일 연결 노트가 topK를 도배하지 않도록 제한
			interface LinkPromotionCandidate {
				parentId: string;
				path: string;
				/** 조기 클램핑 없이 경로 내 최고 청크 및 전체 이웃 순위 비교에 사용하는 원시 승격 점수 */
				rankScore: number;
				/** 최종 SearchResult에 기록할 상한(top1Score * 0.98) 적용 점수 */
				score: number;
				rawScore: number;
				bestChildText?: string;
				linkedFrom: string;
				isExistingEntry: boolean;
				existingEntry?: SearchResult;
			}
			const bestCandidateByPath = new Map<string, LinkPromotionCandidate>();

			// (A) 이미 mergedMap에는 있으나 topK 밖으로 밀려 있던 1-hop 이웃 청크 수집 (경로당 최고 1개)
			for (const entry of mergedMap.values()) {
				const np = normalizePath(entry.chunk.path);
				const neighborMeta = neighborByPath.get(np);
				if (!neighborMeta) continue;
				const baseSim = entry.rawVectorScore ?? entry.vectorScore ?? 0;
				const hasSignificantBm25 = (entry.bm25Score ?? 0) > significantBm25Threshold && (entry.bm25Score ?? 0) > 0;
				if (baseSim < minLinkScore && !hasSignificantBm25) continue;

				const rawRankScore =
					Math.max(entry.score, topKBoundaryScore) +
					(1 / (RRF_K + 1)) * 0.35 * neighborMeta.weight +
					baseSim * 0.002;
				const boostedScore = Math.min(top1Score * 0.98, rawRankScore);
				const prev = bestCandidateByPath.get(np);
				if (!prev || rawRankScore > prev.rankScore) {
					bestCandidateByPath.set(np, {
						parentId: entry.chunk.id,
						path: np,
						rankScore: rawRankScore,
						score: boostedScore,
						rawScore: baseSim,
						bestChildText: entry.bestChildText,
						linkedFrom: neighborMeta.linkedFrom,
						isExistingEntry: true,
						existingEntry: entry,
					});
				}
			}

			// (B) mergedMap에 아예 없었던 1-hop 이웃 경로만 Orama에서 원본 queryEmbedding으로 추가 조회
			const unretrievedNeighborPaths = neighbors
				.filter(n => !existingPathsInMerged.has(normalizePath(n.path)))
				.map(n => n.path);

			if (unretrievedNeighborPaths.length > 0) {
				const linkLimit = Math.max(15, unretrievedNeighborPaths.length * 2);
				const linkHits = await oramaDb.search(primaryEmbedding, linkLimit, unretrievedNeighborPaths);

				const linkBestByParent = new Map<
					string,
					{ maxScore: number; bestChildText?: string; path: string }
				>();
				for (const hit of linkHits) {
					const child = hit.activeDocument as unknown as ChildChunk;
					if (!child || !child.parentId || !child.path) continue;
					const prev = linkBestByParent.get(child.parentId);
					if (!prev || hit.score > prev.maxScore) {
						linkBestByParent.set(child.parentId, {
							maxScore: hit.score,
							bestChildText: child.text,
							path: child.path,
						});
					}
				}

				for (const [parentId, info] of linkBestByParent.entries()) {
					if (mergedMap.has(parentId)) continue;
					if (info.maxScore < minLinkScore) continue;
					const parentChunk = parentMap.get(parentId);
					if (!parentChunk) continue;
					const np = normalizePath(info.path);
					const neighborMeta = neighborByPath.get(np);
					if (!neighborMeta) continue;

					const rawRankScore =
						topKBoundaryScore +
						(1 / (RRF_K + 1)) * 0.35 * neighborMeta.weight +
						info.maxScore * 0.002;
					const linkScore = Math.min(top1Score * 0.98, rawRankScore);
					const prev = bestCandidateByPath.get(np);
					if (!prev || rawRankScore > prev.rankScore) {
						bestCandidateByPath.set(np, {
							parentId,
							path: np,
							rankScore: rawRankScore,
							score: linkScore,
							rawScore: info.maxScore,
							bestChildText: info.bestChildText,
							linkedFrom: neighborMeta.linkedFrom,
							isExistingEntry: false,
						});
					}
				}
			}

			// 조기 클램핑 전 원시 승격 점수로 내림차순 정렬 후 상위 maxLinkPromotions 개만 승격
			const promotedCandidates = Array.from(bestCandidateByPath.values())
				.sort((a, b) => b.rankScore - a.rankScore)
				.slice(0, maxLinkPromotions);

			for (const cand of promotedCandidates) {
				if (cand.isExistingEntry && cand.existingEntry) {
					cand.existingEntry.score = cand.score;
					cand.existingEntry.expandedViaLink = true;
					cand.existingEntry.linkedFromPath = cand.linkedFrom;
				} else {
					const parentChunk = parentMap.get(cand.parentId);
					if (!parentChunk) continue;
					mergedMap.set(cand.parentId, {
						chunk: parentChunk,
						score: cand.score,
						vectorScore: cand.rawScore,
						rawVectorScore: cand.rawScore,
						bm25Score: 0,
						bestChildText: cand.bestChildText,
						expandedViaLink: true,
						linkedFromPath: cand.linkedFrom,
					});
				}
			}
		}
	}

	const hybridResults = Array.from(mergedMap.values());

	// 벡터 점수(순수 코사인 유사도) ≥ 임계값 또는 유의미한 BM25 점수인 결과만 필터링 후 정렬 및 다양성 선택
	const sortedResults = hybridResults
		.filter((r) => r.expandedViaLink || passesPrimaryFilter(r, minSimilarity, globalMaxBm25))
		.sort((a, b) => b.score - a.score);

	const isSingleDocScope =
		typeof allowedPaths === 'string' ||
		(Array.isArray(allowedPaths) && allowedPaths.length <= 1);
	const defaultMaxPerPath = isSingleDocScope ? topK : 2;
	const maxPerPath = options?.maxChunksPerPath ?? defaultMaxPerPath;
	const finalResults = selectDiverseTopK(sortedResults, topK, maxPerPath);

	debugLogger.logDebug('rag', `hybridResults before filter: ${hybridResults.length}, after filter: ${finalResults.length}`);
	return finalResults;
}

// ─── Formatting ───────────────────────────────────────────────────────────────

export interface FormatRagContextOptions {
	/** 컨텍스트 문자열의 최대 문자 수 (지정 시 청크 경계 단위로 절단) */
	maxChars?: number;
	/** 동일 노트의 연속 청크를 병합해 overlap 중복을 제거할지 여부 (기본: true) */
	mergeAdjacent?: boolean;
}

/** SearchResult 배열을 LLM RAG 컨텍스트 문자열로 변환합니다. */
export function formatRagContext(
	results: SearchResult[],
	options?: FormatRagContextOptions,
): string {
	if (results.length === 0) return '';

	const prepared = options?.mergeAdjacent === false ? results : mergeAdjacentChunks(results);
	const formattedEntries = prepared.map((r, i) => {
		const headingSuffix =
			r.chunk.headingPath && r.chunk.headingPath.length > 0
				? ` > ${r.chunk.headingPath.join(' > ')}`
				: '';
		return `[${i + 1}] (${t('uiMessages.searchSource')}: ${r.chunk.path}${headingSuffix})\n${r.chunk.text}`;
	});

	const maxChars = options?.maxChars;
	if (typeof maxChars !== 'number' || maxChars <= 0) {
		return formattedEntries.join('\n\n---\n\n');
	}

	const separator = '\n\n---\n\n';
	const kept: string[] = [];
	let currentLen = 0;

	for (const entry of formattedEntries) {
		const addedLen = kept.length === 0 ? entry.length : separator.length + entry.length;
		if (currentLen + addedLen > maxChars) {
			if (kept.length === 0) {
				kept.push(entry.slice(0, maxChars));
			}
			kept.push('... (Context truncated due to length limits)');
			break;
		}
		kept.push(entry);
		currentLen += addedLen;
	}

	return kept.join(separator);
}

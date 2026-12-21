/**
 * Obsidian 위키링크 1-Hop 그래프 확장 승격 로직.
 * 추가 임베딩 비용 없이 상위 Seed 노트와 직접 연결된 이웃 청크를 검색 후보에 승격합니다.
 */

import { type App, normalizePath } from 'obsidian';
import type { SearchResult, ParentChunk, ChildChunk } from '../../shared/types/rag.types';
import type { OramaStore } from './oramaStore';
import { getOneHopLinkedNeighbors } from './linkGraph';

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

export interface OneHopLinkExpansionParams {
	app: App;
	mergedMap: Map<string, SearchResult>;
	parentMap: ReadonlyMap<string, ParentChunk>;
	oramaDb: OramaStore;
	primaryEmbedding: number[];
	topK: number;
	minSimilarity: number;
	globalMaxBm25: number;
	rrfK: number;
	allowedPaths?: string | string[] | null;
	excludedPaths?: string[];
	passesPrimaryFilter: (r: SearchResult, minSimilarity: number, globalMaxBm25: number) => boolean;
}

/**
 * 경로별 최고 점수 승격 후보 맵을 갱신합니다 (기존 항목과 Orama 추가 조회 항목 공통).
 */
function upsertPromotionCandidate(
	bestCandidateByPath: Map<string, LinkPromotionCandidate>,
	params: {
		parentId: string;
		path: string;
		baseScore: number;
		neighborWeight: number;
		rawScore: number;
		top1Score: number;
		rrfK: number;
		bestChildText?: string;
		linkedFrom: string;
		isExistingEntry: boolean;
		existingEntry?: SearchResult;
	},
): void {
	const rawRankScore =
		params.baseScore +
		(1 / (params.rrfK + 1)) * 0.35 * params.neighborWeight +
		params.rawScore * 0.002;
	const score = Math.min(params.top1Score * 0.98, rawRankScore);
	const prev = bestCandidateByPath.get(params.path);
	if (!prev || rawRankScore > prev.rankScore) {
		bestCandidateByPath.set(params.path, {
			parentId: params.parentId,
			path: params.path,
			rankScore: rawRankScore,
			score,
			rawScore: params.rawScore,
			bestChildText: params.bestChildText,
			linkedFrom: params.linkedFrom,
			isExistingEntry: params.isExistingEntry,
			existingEntry: params.existingEntry,
		});
	}
}

/**
 * 1차 하이브리드 검색 결과의 상위 Seed 노트를 기준으로 1-hop 이웃 청크를 `mergedMap`에 승격·병합합니다.
 */
export async function applyOneHopLinkExpansion(params: OneHopLinkExpansionParams): Promise<void> {
	const {
		app,
		mergedMap,
		parentMap,
		oramaDb,
		primaryEmbedding,
		topK,
		minSimilarity,
		globalMaxBm25,
		rrfK,
		allowedPaths,
		excludedPaths,
		passesPrimaryFilter,
	} = params;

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
	if (excludedPaths) {
		for (const ep of excludedPaths) {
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
		? getOneHopLinkedNeighbors(app, seedPaths, {
			maxNeighborsPerSeed: 4,
			maxTotalNeighbors: 10,
			allowedPathSet,
			excludePathSet: topKPathSet,
		})
		: [];

	if (neighbors.length === 0) return;

	const neighborByPath = new Map(neighbors.map(n => [normalizePath(n.path), n]));
	const existingPathsInMerged = new Set(
		rankedBeforeLink.map(r => normalizePath(r.chunk.path)),
	);

	// 1차 검색 topK 경계 점수를 기준으로 링크 보너스 스케일 산정 (1위 Seed는 넘지 않도록 최종 반영 시에만 상한 적용)
	const top1Score = rankedBeforeLink[0]?.score ?? 1 / (rrfK + 1);
	const topKBoundaryScore =
		rankedBeforeLink[Math.min(topK - 1, rankedBeforeLink.length - 1)]?.score ??
		1 / (rrfK + Math.max(1, topK));
	const minLinkScore = minSimilarity > 0 ? Math.max(0.12, minSimilarity * 0.7) : 0.12;
	const maxLinkPromotions = Math.min(2, Math.max(1, Math.floor(topK / 2)));
	const significantBm25Threshold = minSimilarity > 0 ? Math.max(1.5, globalMaxBm25 * 0.5) : 0;

	// 경로당 최고 점수 ParentChunk 1개만 후보로 선정해 단일 연결 노트가 topK를 도배하지 않도록 제한
	const bestCandidateByPath = new Map<string, LinkPromotionCandidate>();

	// (A) 이미 mergedMap에는 있으나 topK 밖으로 밀려 있던 1-hop 이웃 청크 수집 (경로당 최고 1개)
	for (const entry of mergedMap.values()) {
		const np = normalizePath(entry.chunk.path);
		const neighborMeta = neighborByPath.get(np);
		if (!neighborMeta) continue;
		const baseSim = entry.rawVectorScore ?? entry.vectorScore ?? 0;
		const hasSignificantBm25 = (entry.bm25Score ?? 0) > significantBm25Threshold && (entry.bm25Score ?? 0) > 0;
		if (baseSim < minLinkScore && !hasSignificantBm25) continue;

		upsertPromotionCandidate(bestCandidateByPath, {
			parentId: entry.chunk.id,
			path: np,
			baseScore: Math.max(entry.score, topKBoundaryScore),
			neighborWeight: neighborMeta.weight,
			rawScore: baseSim,
			top1Score,
			rrfK,
			bestChildText: entry.bestChildText,
			linkedFrom: neighborMeta.linkedFrom,
			isExistingEntry: true,
			existingEntry: entry,
		});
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

			upsertPromotionCandidate(bestCandidateByPath, {
				parentId,
				path: np,
				baseScore: topKBoundaryScore,
				neighborWeight: neighborMeta.weight,
				rawScore: info.maxScore,
				top1Score,
				rrfK,
				bestChildText: info.bestChildText,
				linkedFrom: neighborMeta.linkedFrom,
				isExistingEntry: false,
			});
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

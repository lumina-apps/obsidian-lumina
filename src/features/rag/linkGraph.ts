/**
 * Obsidian 위키링크(정방향 링크 + 백링크) 기반 1-Hop 및 경량 PPR(다중 홉) 이웃 탐색 유틸리티.
 * 별도 LLM 호출 없이 metadataCache.resolvedLinks만을 사용해 멀티홉 문맥 후보를 추출합니다.
 */

import { type App, normalizePath } from 'obsidian';

export interface LinkedNeighbor {
	/** 이웃 노트 경로 */
	path: string;
	/** 연결 출발지(Seed 또는 최다 기여 브릿지) 노트 경로 */
	linkedFrom: string;
	/** 연결 강도 가중치 (양방향 보너스 및 허브 노드 감쇠 반영, 0~1.2) */
	weight: number;
	/** Seed 기준 최단 홉 거리 (1-hop: 1, 2-hop: 2 등) */
	hopDistance?: number;
}

export interface LinkExpansionOptions {
	/** Seed 노트당 최대 탐색 이웃 수 (기본: 5) */
	maxNeighborsPerSeed?: number;
	/** 전체 반환 이웃 최대 수 (기본: 12) */
	maxTotalNeighbors?: number;
	/** 허용 경로 집합 (필터링 적용 시 사용) */
	allowedPathSet?: ReadonlySet<string> | null;
	/** 제외 경로 집합 (이미 결과에 포함된 경로 등) */
	excludePathSet?: ReadonlySet<string>;
}

export interface PprLinkExpansionOptions extends LinkExpansionOptions {
	/** Seed 기준 최대 탐색 홉 수 (기본: 2) */
	maxHops?: number;
	/** Lazy PPR Power Iteration 반복 횟수 (기본: 3) */
	iterations?: number;
	/** 감쇠 계수 / 랜덤 워크 지속 확률 (기본: 0.85) */
	damping?: number;
	/** 이분 그래프 짝/홀수 홉 진동을 완화하는 자기 유지 확률 (기본: 0.2) */
	stayProb?: number;
	/** 대형 볼트 보호용 로컬 서브그래프 최대 노드 수 (기본: 500) */
	maxSubgraphNodes?: number;
	/** 대형 허브 노드 확장 시 우선 탐색할 최대 이웃 수 (기본: 40) */
	maxExpandPerNode?: number;
	/** 반환 대상 최소 정규화 가중치 (기본: 0.02) */
	minWeight?: number;
}

interface AdjacencyMaps {
	outlinksMap: Map<string, Set<string>>;
	inlinksMap: Map<string, Set<string>>;
}

/**
 * metadataCache.resolvedLinks를 정규화된 정방향/역방향 인접 맵으로 변환합니다.
 */
function buildAdjacencyMaps(
	resolvedLinks: Record<string, Record<string, number>>,
): AdjacencyMaps {
	const outlinksMap = new Map<string, Set<string>>();
	const inlinksMap = new Map<string, Set<string>>();

	for (const [srcRaw, targets] of Object.entries(resolvedLinks)) {
		if (!targets || typeof targets !== 'object') continue;
		const src = normalizePath(srcRaw);

		for (const [tgtRaw, count] of Object.entries(targets)) {
			if (typeof count !== 'number' || count <= 0) continue;
			const tgt = normalizePath(tgtRaw);
			if (src === tgt) continue;

			let outs = outlinksMap.get(src);
			if (!outs) {
				outs = new Set<string>();
				outlinksMap.set(src, outs);
			}
			outs.add(tgt);

			let ins = inlinksMap.get(tgt);
			if (!ins) {
				ins = new Set<string>();
				inlinksMap.set(tgt, ins);
			}
			ins.add(src);
		}
	}

	return { outlinksMap, inlinksMap };
}

/**
 * 노드의 양방향 중복을 제거한 고유 무방향 이웃 목록을 반환합니다.
 */
function getUniqueNeighbors(node: string, adjacency: AdjacencyMaps): string[] {
	const set = new Set<string>();
	const outs = adjacency.outlinksMap.get(node);
	if (outs) {
		for (const tgt of outs) set.add(tgt);
	}
	const ins = adjacency.inlinksMap.get(node);
	if (ins) {
		for (const src of ins) set.add(src);
	}
	return Array.from(set);
}

/**
 * Seed 노트 집합과 직접 연결된(1-hop outlink + backlink) 이웃 노트 목록을 반환합니다.
 * 허브 노트(MOC 등 과도한 연결 수)의 노이즈를 줄이기 위해 degree 기반 감쇠를 적용합니다.
 */
export function getOneHopLinkedNeighbors(
	app: App | undefined,
	seedPaths: readonly string[],
	options?: LinkExpansionOptions,
): LinkedNeighbor[] {
	const resolvedLinks = app?.metadataCache?.resolvedLinks;
	if (!resolvedLinks || typeof resolvedLinks !== 'object' || seedPaths.length === 0) {
		return [];
	}

	const maxNeighborsPerSeed = options?.maxNeighborsPerSeed ?? 5;
	const maxTotalNeighbors = options?.maxTotalNeighbors ?? 12;
	const allowedPathSet = options?.allowedPathSet ?? null;
	const excludePathSet = options?.excludePathSet;

	const normalizedSeeds = Array.from(new Set(seedPaths.map(p => normalizePath(p))));
	const seedSet = new Set(normalizedSeeds);
	const adjacency = buildAdjacencyMaps(resolvedLinks);
	const { outlinksMap, inlinksMap } = adjacency;

	const bestByNeighbor = new Map<string, LinkedNeighbor>();

	for (const seed of normalizedSeeds) {
		const outs = outlinksMap.get(seed) ?? new Set<string>();
		const ins = inlinksMap.get(seed) ?? new Set<string>();

		const candidateSet = new Set<string>([...outs, ...ins]);
		const seedCandidates: LinkedNeighbor[] = [];

		for (const neighbor of candidateSet) {
			if (seedSet.has(neighbor)) continue;
			if (excludePathSet?.has(neighbor)) continue;
			if (allowedPathSet && !allowedPathSet.has(neighbor)) continue;

			const isBidirectional = outs.has(neighbor) && ins.has(neighbor);
			const baseWeight = isBidirectional ? 1.2 : 1.0;
			// 양방향 링크가 차수를 중복 증가시키지 않도록 고유 이웃 수 기준으로 감쇠 계산
			const uniqueNeighbors = getUniqueNeighbors(neighbor, adjacency);
			const degree = Math.max(1, uniqueNeighbors.length);
			// 차수가 높은 허브 노트에 의한 노이즈 확산 완화
			const decayedWeight = baseWeight / Math.sqrt(degree);

			seedCandidates.push({
				path: neighbor,
				linkedFrom: seed,
				weight: Number(decayedWeight.toFixed(4)),
			});
		}

		seedCandidates.sort((a, b) => b.weight - a.weight || a.path.localeCompare(b.path));
		for (const item of seedCandidates.slice(0, maxNeighborsPerSeed)) {
			const existing = bestByNeighbor.get(item.path);
			if (!existing || item.weight > existing.weight) {
				bestByNeighbor.set(item.path, item);
			}
		}
	}

	return Array.from(bestByNeighbor.values())
		.sort((a, b) => b.weight - a.weight || a.path.localeCompare(b.path))
		.slice(0, maxTotalNeighbors);
}

/**
 * Seed 노트 기준 제한된 로컬 서브그래프에서 Lazy Personalized PageRank(다중 홉)를 수행해
 * 직접 연결 노트 및 여러 경로가 수렴하는 다리(Bridge) 노트 후보를 반환합니다.
 */
export function getPprLinkedNeighbors(
	app: App | undefined,
	seedPaths: readonly string[],
	options?: PprLinkExpansionOptions,
): LinkedNeighbor[] {
	const resolvedLinks = app?.metadataCache?.resolvedLinks;
	if (!resolvedLinks || typeof resolvedLinks !== 'object' || seedPaths.length === 0) {
		return [];
	}

	const maxTotalNeighbors = options?.maxTotalNeighbors ?? 12;
	const allowedPathSet = options?.allowedPathSet ?? null;
	const excludePathSet = options?.excludePathSet;
	const maxHops = Math.max(1, options?.maxHops ?? 2);
	const iterations = Math.max(1, options?.iterations ?? 3);
	const damping = Math.min(0.99, Math.max(0.01, options?.damping ?? 0.85));
	const stayProb = Math.min(0.9, Math.max(0, options?.stayProb ?? 0.2));
	const maxSubgraphNodes = Math.max(1, options?.maxSubgraphNodes ?? 500);
	const maxExpandPerNode = Math.max(1, options?.maxExpandPerNode ?? 40);
	const minWeight = options?.minWeight ?? 0.02;

	const normalizedSeeds = Array.from(new Set(seedPaths.map(p => normalizePath(p))));
	const seedSet = new Set(normalizedSeeds);
	const adjacency = buildAdjacencyMaps(resolvedLinks);
	const { outlinksMap, inlinksMap } = adjacency;

	const degreeCache = new Map<string, number>();
	const getDegree = (node: string): number => {
		const cached = degreeCache.get(node);
		if (cached !== undefined) return cached;
		const deg = getUniqueNeighbors(node, adjacency).length;
		degreeCache.set(node, deg);
		return deg;
	};

	// 1. 대형 볼트 보호용 제한된 로컬 서브그래프 BFS 확장
	const hopByNode = new Map<string, number>();
	const subgraphNodes = new Set<string>();
	let frontier: string[] = [];

	for (const seed of normalizedSeeds) {
		hopByNode.set(seed, 0);
		subgraphNodes.add(seed);
		frontier.push(seed);
	}

	for (let hop = 0; hop < maxHops && frontier.length > 0; hop++) {
		const nextFrontier: string[] = [];
		for (const u of frontier) {
			if (subgraphNodes.size >= maxSubgraphNodes) break;
			const outs = outlinksMap.get(u);
			const ins = inlinksMap.get(u);
			let neighbors = getUniqueNeighbors(u, adjacency);

			// 거대 허브/MOC 노드는 양방향 및 저차수 이웃을 우선 선택해 확장 폭 제한
			if (neighbors.length > maxExpandPerNode) {
				neighbors.sort((a, b) => {
					const aBi = (outs?.has(a) && ins?.has(a)) ? 1 : 0;
					const bBi = (outs?.has(b) && ins?.has(b)) ? 1 : 0;
					if (aBi !== bBi) return bBi - aBi;
					const degDiff = getDegree(a) - getDegree(b);
					if (degDiff !== 0) return degDiff;
					return a.localeCompare(b);
				});
				neighbors = neighbors.slice(0, maxExpandPerNode);
			}

			for (const v of neighbors) {
				if (!hopByNode.has(v)) {
					if (subgraphNodes.size >= maxSubgraphNodes) break;
					hopByNode.set(v, hop + 1);
					subgraphNodes.add(v);
					nextFrontier.push(v);
				}
			}
		}
		frontier = nextFrontier;
	}

	// 2. 서브그래프 내부 전이 확률 사전 계산 (양방향 1.2, 단방향 1.0)
	const transitions = new Map<string, Array<{ target: string; prob: number }>>();
	for (const u of subgraphNodes) {
		const outs = outlinksMap.get(u);
		const ins = inlinksMap.get(u);
		const neighbors = getUniqueNeighbors(u, adjacency);
		const weightedEdges: Array<{ target: string; weight: number }> = [];
		let totalW = 0;

		for (const v of neighbors) {
			if (!subgraphNodes.has(v)) continue;
			const isBidirectional = Boolean(outs?.has(v) && ins?.has(v));
			const w = isBidirectional ? 1.2 : 1.0;
			weightedEdges.push({ target: v, weight: w });
			totalW += w;
		}

		if (totalW > 0) {
			transitions.set(
				u,
				weightedEdges.map(e => ({ target: e.target, prob: e.weight / totalW })),
			);
		}
	}

	// 3. Lazy Personalized PageRank Power Iteration
	const teleportProb = 1 / normalizedSeeds.length;
	const scores = new Map<string, number>();
	for (const node of subgraphNodes) {
		scores.set(node, seedSet.has(node) ? teleportProb : 0);
	}

	const bestSeedParent = new Map<string, { parent: string; mass: number }>();
	const bestAnyParent = new Map<string, { parent: string; mass: number }>();

	for (let iter = 0; iter < iterations; iter++) {
		const nextScores = new Map<string, number>();
		for (const node of subgraphNodes) {
			const s = seedSet.has(node) ? teleportProb : 0;
			const cur = scores.get(node) ?? 0;
			nextScores.set(node, (1 - damping) * s + damping * stayProb * cur);
		}

		const moveFactor = damping * (1 - stayProb);
		for (const [u, edges] of transitions.entries()) {
			const cur = scores.get(u) ?? 0;
			if (cur <= 0) continue;
			const uIsSeed = seedSet.has(u);
			const uHop = hopByNode.get(u) ?? maxHops;

			for (const edge of edges) {
				const transfer = cur * edge.prob;
				const prev = nextScores.get(edge.target) ?? 0;
				nextScores.set(edge.target, prev + moveFactor * transfer);

				// 1-hop 이웃은 최다 기여 Seed를, 2+-hop 이웃은 최다 기여 브릿지 노드를 출처로 기록
				if (uIsSeed) {
					const prevSeed = bestSeedParent.get(edge.target);
					if (!prevSeed || transfer > prevSeed.mass) {
						bestSeedParent.set(edge.target, { parent: u, mass: transfer });
					}
				}
				const prevAny = bestAnyParent.get(edge.target);
				if (
					!prevAny ||
					transfer > prevAny.mass ||
					(transfer === prevAny.mass && uHop < (hopByNode.get(prevAny.parent) ?? maxHops))
				) {
					bestAnyParent.set(edge.target, { parent: u, mass: transfer });
				}
			}
		}

		for (const [node, val] of nextScores.entries()) {
			scores.set(node, val);
		}
	}

	// 4. 필터링, 전체 그래프 고유 차수 기반 허브 감쇠 및 고정 스케일 정규화
	const results: LinkedNeighbor[] = [];
	const fallbackSeed = normalizedSeeds[0];

	for (const node of subgraphNodes) {
		if (seedSet.has(node)) continue;
		if (excludePathSet?.has(node)) continue;
		if (allowedPathSet && !allowedPathSet.has(node)) continue;

		const pprScore = scores.get(node) ?? 0;
		if (pprScore <= 0) continue;

		const degree = Math.max(1, getDegree(node));
		const decayed = pprScore / Math.sqrt(degree);
		const scaledWeight = Math.min(1.2, Number((decayed * normalizedSeeds.length * 1.8).toFixed(4)));
		if (scaledWeight < minWeight) continue;

		const hopDistance = hopByNode.get(node) ?? maxHops;
		const linkedFrom =
			hopDistance === 1
				? (bestSeedParent.get(node)?.parent ?? fallbackSeed)
				: (bestAnyParent.get(node)?.parent ?? fallbackSeed);

		results.push({
			path: node,
			linkedFrom,
			weight: scaledWeight,
			hopDistance,
		});
	}

	return results
		.sort((a, b) =>
			b.weight - a.weight ||
			(a.hopDistance ?? maxHops) - (b.hopDistance ?? maxHops) ||
			a.path.localeCompare(b.path),
		)
		.slice(0, maxTotalNeighbors);
}

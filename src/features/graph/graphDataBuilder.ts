import { normalizePath } from 'obsidian';
import type { ChildChunk, ParentChunk } from '../../shared/types/rag.types';
import { updateGraphState } from './graphStore';
import { t } from '../../shared/locales/helpers';
import { debugLogger } from '../../shared/debugLogger';
import { normalizeError } from '../../shared/utils/errorUtils';

import type { GraphNode, GraphEdge, GraphData, GraphEdgeKind } from '../../shared/types/graph.types';
export type { GraphNode, GraphEdge, GraphData, GraphEdgeKind };

/** 무방향 엣지 정규화 페어 키를 생성합니다. */
export function makeGraphPairKey(pathA: string, pathB: string): string {
	const a = normalizePath(pathA);
	const b = normalizePath(pathB);
	return a < b ? `${a}|${b}` : `${b}|${a}`;
}

export interface WikilinkOverlayOptions {
	/** 오버레이 분류(실선/점선) 적용 여부 (기본: true) */
	showOverlay?: boolean;
	/** 시맨틱 유사도가 낮아도 표시 노드 간 존재하는 순수 위키링크 엣지를 함께 표시할지 여부 (기본: false) */
	includePureWikilinks?: boolean;
	/** 방금 연결해 metadataCache 갱신 전이라도 즉시 실선으로 반영할 페어 키 집합 */
	extraLinkedPairs?: ReadonlySet<string>;
}

/**
 * Web Worker 엣지 캐시를 수정하지 않고 후처리로 위키링크 실선/점선 오버레이를 합성합니다.
 * force-graph의 in-place 객체 변형이 원본 캐시를 오염시키지 않도록 항상 새 노드/엣지 배열을 반환합니다.
 */
export function applyWikilinkOverlay(
	graphData: GraphData,
	resolvedLinks: Record<string, Record<string, number>> | undefined,
	options?: WikilinkOverlayOptions,
): GraphData {
	const showOverlay = options?.showOverlay ?? true;
	const includePureWikilinks = options?.includePureWikilinks ?? false;

	const clonedNodes: GraphNode[] = graphData.nodes.map((n) => ({ ...n }));
	if (!showOverlay) {
		const clonedLinks: GraphEdge[] = graphData.links.map((e) => ({
			source: e.source,
			target: e.target,
			weight: e.weight,
		}));
		return { nodes: clonedNodes, links: clonedLinks };
	}

	const normToOriginalId = new Map<string, string>();
	for (const node of clonedNodes) {
		normToOriginalId.set(normalizePath(node.id), node.id);
	}

	const wikilinkPairs = new Set<string>();
	if (resolvedLinks && typeof resolvedLinks === 'object') {
		for (const [srcRaw, targets] of Object.entries(resolvedLinks)) {
			if (!targets || typeof targets !== 'object') continue;
			const srcNorm = normalizePath(srcRaw);
			if (!normToOriginalId.has(srcNorm)) continue;

			for (const [tgtRaw, count] of Object.entries(targets)) {
				if (typeof count !== 'number' || count <= 0) continue;
				const tgtNorm = normalizePath(tgtRaw);
				if (srcNorm === tgtNorm || !normToOriginalId.has(tgtNorm)) continue;
				wikilinkPairs.add(srcNorm < tgtNorm ? `${srcNorm}|${tgtNorm}` : `${tgtNorm}|${srcNorm}`);
			}
		}
	}

	if (options?.extraLinkedPairs) {
		for (const key of options.extraLinkedPairs) {
			wikilinkPairs.add(key);
		}
	}

	const semanticPairs = new Set<string>();
	const nextLinks: GraphEdge[] = graphData.links.map((e) => {
		const key = makeGraphPairKey(e.source, e.target);
		semanticPairs.add(key);
		const kind: GraphEdgeKind = wikilinkPairs.has(key) ? 'both' : 'semantic';
		return {
			source: e.source,
			target: e.target,
			weight: e.weight,
			kind,
		};
	});

	if (includePureWikilinks) {
		for (const key of wikilinkPairs) {
			if (semanticPairs.has(key)) continue;
			const sepIdx = key.indexOf('|');
			if (sepIdx <= 0) continue;
			const srcNorm = key.slice(0, sepIdx);
			const tgtNorm = key.slice(sepIdx + 1);
			const srcId = normToOriginalId.get(srcNorm);
			const tgtId = normToOriginalId.get(tgtNorm);
			if (!srcId || !tgtId) continue;
			nextLinks.push({
				source: srcId,
				target: tgtId,
				weight: 0.45,
				kind: 'wikilink',
			});
		}
	}

	// 순수 위키링크 추가 시에도 노드 차수가 정확히 표시되도록 재집계
	const degreeMap = new Map<string, number>();
	for (const e of nextLinks) {
		degreeMap.set(e.source, (degreeMap.get(e.source) ?? 0) + 1);
		degreeMap.set(e.target, (degreeMap.get(e.target) ?? 0) + 1);
	}
	for (const node of clonedNodes) {
		node.degree = degreeMap.get(node.id) ?? 0;
	}

	return { nodes: clonedNodes, links: nextLinks };
}

let edgeCache: GraphEdge[] | null = null;
let edgeCacheBaseMinSimilarity = 1;
let lastCacheKey = '';

let localEdgeCache: {
	cacheKey: string;
	focusPath: string;
	localDepth: number;
	baseMinSimilarity: number;
	edges: GraphEdge[];
} | null = null;

/** 워커 사전 계산 시 사용하는 기본 최소 유사도 하한 */
const GRAPH_WORKER_DEFAULT_BASE_MIN_SIMILARITY = 0.2;

/** 대규모 볼트에서 LSH 근사 탐색으로 전환하는 문서 수 임계값 */
const GLOBAL_LSH_NODE_THRESHOLD = 1200;

/**
 * Invalidates the cached pairwise similarity edges.
 * Call this when indexer state resets or changes.
 */
export function invalidateEdgeCache(): void {
	edgeCache = null;
	edgeCacheBaseMinSimilarity = 1;
	lastCacheKey = '';
	localEdgeCache = null;
}

/** 32비트 FNV-1a 해시에 문자열을 누적합니다. */
function hashStringFnv(hash: number, str: string): number {
	let h = hash >>> 0;
	for (let i = 0; i < str.length; i++) {
		h ^= str.charCodeAt(i);
		h = Math.imul(h, 0x01000193) >>> 0;
	}
	return h;
}

/** 32비트 FNV-1a 해시에 정수 값을 누적합니다. */
function hashNumberFnv(hash: number, num: number): number {
	let h = hash >>> 0;
	h ^= num & 0xff;
	h = Math.imul(h, 0x01000193) >>> 0;
	h ^= (num >>> 8) & 0xff;
	h = Math.imul(h, 0x01000193) >>> 0;
	h ^= (num >>> 16) & 0xff;
	h = Math.imul(h, 0x01000193) >>> 0;
	h ^= (num >>> 24) & 0xff;
	h = Math.imul(h, 0x01000193) >>> 0;
	return h;
}

/** 청크 ID·경로·임베딩 샘플을 모두 반영해 중간 노드 변경도 감지하는 캐시 키를 생성합니다. */
function computeGraphCacheKey(
	parentChunks: ParentChunk[],
	childChunks: ChildChunk[],
	documentCentroids?: ReadonlyMap<string, Float32Array>,
): string {
	const pLen = parentChunks.length;
	const cLen = childChunks.length;
	if (pLen === 0 || cLen === 0) return '';

	let h1 = 0x811c9dc5;
	let h2 = 0x9e3779b9;

	h1 = hashNumberFnv(h1, pLen);
	h2 = hashNumberFnv(h2, cLen);

	for (let i = 0; i < pLen; i++) {
		const p = parentChunks[i];
		h1 = hashStringFnv(h1, p.id);
		h1 = hashStringFnv(h1, p.path);
		h2 = hashStringFnv(h2, p.path);
		h2 = hashNumberFnv(h2, p.chunkIndex);
	}

	let hasInlineChunkEmbeddings = false;
	for (let i = 0; i < cLen; i++) {
		const c = childChunks[i];
		h1 = hashStringFnv(h1, c.id);
		h1 = hashStringFnv(h1, c.path);
		h2 = hashStringFnv(h2, c.id);
		const emb = c.embedding;
		if (emb && emb.length > 0) {
			hasInlineChunkEmbeddings = true;
			const eLen = emb.length;
			h1 = hashNumberFnv(h1, eLen);
			h2 = hashNumberFnv(h2, Math.round(emb[0] * 1_000_000));
			h2 = hashNumberFnv(h2, Math.round(emb[eLen >> 1] * 1_000_000));
			h2 = hashNumberFnv(h2, Math.round(emb[eLen - 1] * 1_000_000));
		}
	}

	const useCentroids = Boolean(!hasInlineChunkEmbeddings && documentCentroids && documentCentroids.size > 0);
	if (useCentroids && documentCentroids) {
		for (const [docPath, vec] of documentCentroids.entries()) {
			if (!vec || vec.length === 0) continue;
			const eLen = vec.length;
			h1 = hashStringFnv(h1, docPath);
			h1 = hashNumberFnv(h1, eLen);
			h2 = hashNumberFnv(h2, Math.round(vec[0] * 1_000_000));
			h2 = hashNumberFnv(h2, Math.round(vec[eLen >> 1] * 1_000_000));
			h2 = hashNumberFnv(h2, Math.round(vec[eLen - 1] * 1_000_000));
		}
	}

	return `${pLen}:${cLen}:${h1.toString(36)}:${h2.toString(36)}`;
}

const workerCode = `
self.onmessage = function(e) {
	var data = e.data;
	var flatEmbeddings = data.flatEmbeddings;
	var paths = data.paths;
	var dim = data.dim;
	var minSimilarity = data.minSimilarity;
	var mode = data.mode || 'global';
	var focusPath = data.focusPath || null;
	var localDepth = typeof data.localDepth === 'number' ? data.localDepth : 2;
	var lshThreshold = typeof data.lshThreshold === 'number' ? data.lshThreshold : ${GLOBAL_LSH_NODE_THRESHOLD};
	var n = paths.length;
	var maxK = 20;

	if (n === 0 || dim <= 0) {
		self.postMessage({ edges: [] });
		return;
	}

	var topNeighbors = new Array(n);
	for (var i = 0; i < n; i++) topNeighbors[i] = [];

	function insertTopK(list, neighborIndex, weight) {
		if (list.length < maxK || weight > list[list.length - 1].weight) {
			var idx = 0;
			while (idx < list.length && list[idx].weight >= weight) {
				if (list[idx].index === neighborIndex) return;
				idx++;
			}
			for (var dup = idx; dup < list.length; dup++) {
				if (list[dup].index === neighborIndex) return;
			}
			list.splice(idx, 0, { index: neighborIndex, weight: weight });
			if (list.length > maxK) list.pop();
		}
	}

	function dot(i, j) {
		var offA = i * dim;
		var offB = j * dim;
		var sum = 0;
		for (var k = 0; k < dim; k++) {
			sum += flatEmbeddings[offA + k] * flatEmbeddings[offB + k];
		}
		return sum;
	}

	if (mode === 'local' && focusPath) {
		var startIdx = -1;
		for (var s = 0; s < n; s++) {
			if (paths[s] === focusPath) {
				startIdx = s;
				break;
			}
		}
		if (startIdx === -1 || localDepth <= 0) {
			self.postMessage({ edges: [] });
			return;
		}

		var visited = new Set();
		var expanded = new Set();
		visited.add(startIdx);
		var frontier = [startIdx];
		var localEdges = [];
		var addedPair = new Set();

		for (var hop = 0; hop < localDepth && frontier.length > 0; hop++) {
			var nextFrontier = [];
			for (var f = 0; f < frontier.length; f++) {
				var u = frontier[f];
				if (expanded.has(u)) continue;
				expanded.add(u);

				for (var v = 0; v < n; v++) {
					if (v === u) continue;
					var w = dot(u, v);
					if (w >= minSimilarity) {
						insertTopK(topNeighbors[u], v, w);
					}
				}

				var neighbors = topNeighbors[u];
				for (var ni = 0; ni < neighbors.length; ni++) {
					var nb = neighbors[ni];
					var a = u < nb.index ? u : nb.index;
					var b = u < nb.index ? nb.index : u;
					var pairKey = a + ':' + b;
					if (!addedPair.has(pairKey)) {
						addedPair.add(pairKey);
						localEdges.push({
							source: paths[a],
							target: paths[b],
							weight: nb.weight
						});
					}
					if (!visited.has(nb.index)) {
						visited.add(nb.index);
						nextFrontier.push(nb.index);
					}
				}
			}
			frontier = nextFrontier;
		}

		self.postMessage({ edges: localEdges });
		return;
	}

	if (n <= lshThreshold) {
		for (var i = 0; i < n; i++) {
			for (var j = i + 1; j < n; j++) {
				var weight = dot(i, j);
				if (weight >= minSimilarity) {
					insertTopK(topNeighbors[i], j, weight);
					insertTopK(topNeighbors[j], i, weight);
				}
			}
		}
	} else {
		// 대규모 볼트용 다중 테이블 Random Hyperplane LSH + 1-bit 멀티프로브 후보군 축소
		var numTables = 12;
		var bitsPerTable = 10;
		var numBuckets = 1 << bitsPerTable;
		var maxCandidatesPerNode = 256;

		var seed = 0x12345678;
		function nextRand() {
			seed ^= seed << 13;
			seed ^= seed >>> 17;
			seed ^= seed << 5;
			return ((seed >>> 0) / 4294967296) * 2 - 1;
		}

		var hyperplanes = new Float32Array(numTables * bitsPerTable * dim);
		for (var pIdx = 0; pIdx < hyperplanes.length; pIdx++) {
			// 삼각 분포 합으로 가우시안 근사
			hyperplanes[pIdx] = nextRand() + nextRand() + nextRand();
		}

		var signatures = new Int32Array(numTables * n);
		var buckets = new Array(numTables);
		for (var t = 0; t < numTables; t++) {
			buckets[t] = new Array(numBuckets);
		}

		for (var i = 0; i < n; i++) {
			var embOff = i * dim;
			for (var t = 0; t < numTables; t++) {
				var sig = 0;
				var tablePlaneBase = t * bitsPerTable * dim;
				for (var b = 0; b < bitsPerTable; b++) {
					var planeOff = tablePlaneBase + b * dim;
					var proj = 0;
					for (var k = 0; k < dim; k++) {
						proj += flatEmbeddings[embOff + k] * hyperplanes[planeOff + k];
					}
					if (proj >= 0) {
						sig |= (1 << b);
					}
				}
				signatures[t * n + i] = sig;
				var bucket = buckets[t][sig];
				if (!bucket) {
					buckets[t][sig] = [i];
				} else {
					bucket.push(i);
				}
			}
		}

		var seenEpoch = new Int32Array(n);
		for (var i = 0; i < n; i++) {
			var epoch = i + 1;
			seenEpoch[i] = epoch;
			var candCount = 0;

			// 1단계: 정확 버킷 매치 스캔
			for (var t = 0; t < numTables && candCount < maxCandidatesPerNode; t++) {
				var sig = signatures[t * n + i];
				var bucket = buckets[t][sig];
				if (!bucket) continue;
				for (var bi = 0; bi < bucket.length; bi++) {
					var j = bucket[bi];
					if (seenEpoch[j] === epoch) continue;
					seenEpoch[j] = epoch;
					candCount++;
					var w = dot(i, j);
					if (w >= minSimilarity) {
						insertTopK(topNeighbors[i], j, w);
						insertTopK(topNeighbors[j], i, w);
					}
					if (candCount >= maxCandidatesPerNode) break;
				}
			}

			// 2단계: 후보군이 적으면 1-bit 플립 멀티프로브 보강
			if (candCount < 96) {
				for (var t = 0; t < numTables && candCount < maxCandidatesPerNode; t++) {
					var baseSig = signatures[t * n + i];
					for (var b = 0; b < bitsPerTable && candCount < maxCandidatesPerNode; b++) {
						var probeSig = baseSig ^ (1 << b);
						var pBucket = buckets[t][probeSig];
						if (!pBucket) continue;
						for (var bi = 0; bi < pBucket.length; bi++) {
							var pj = pBucket[bi];
							if (seenEpoch[pj] === epoch) continue;
							seenEpoch[pj] = epoch;
							candCount++;
							var pw = dot(i, pj);
							if (pw >= minSimilarity) {
								insertTopK(topNeighbors[i], pj, pw);
								insertTopK(topNeighbors[pj], i, pw);
							}
							if (candCount >= maxCandidatesPerNode) break;
						}
					}
				}
			}
		}
	}

	var edges = [];
	var emitted = new Set();
	for (var i = 0; i < n; i++) {
		var list = topNeighbors[i];
		for (var ni = 0; ni < list.length; ni++) {
			var nb = list[ni];
			var a = i < nb.index ? i : nb.index;
			var b = i < nb.index ? nb.index : i;
			var key = a + ':' + b;
			if (!emitted.has(key)) {
				emitted.add(key);
				edges.push({
					source: paths[a],
					target: paths[b],
					weight: nb.weight
				});
			}
		}
	}
	self.postMessage({ edges: edges });
};
`;

export function getTopLevelFolder(path: string): string {
	const normalized = path.replace(/\\/g, '/');
	const parts = normalized.split('/');
	if (parts.length <= 1) return '/'; // root
	return parts[0];
}

export function extractBasename(path: string): string {
	const parts = path.split(/[/\\]/);
	return parts[parts.length - 1].replace(/\.md$/i, '');
}

/**
 * Parses vault data into a graph structure. Uses a Web Worker for heavy similarity calculations.
 */
export async function buildGraphData(
	parentChunks: ParentChunk[],
	childChunks: ChildChunk[],
	minSimilarity: number = 0.5,
	maxK: number = 5,
	mode: 'local' | 'global' = 'global',
	focusPath: string | null = null,
	localDepth: number = 2,
	signal?: AbortSignal,
	documentCentroids?: ReadonlyMap<string, Float32Array>,
): Promise<GraphData> {
	const requestedMinSim = Math.max(0, Math.min(1, minSimilarity));
	const workerBaseMinSim = Math.min(GRAPH_WORKER_DEFAULT_BASE_MIN_SIMILARITY, requestedMinSim);
	const cacheKey = computeGraphCacheKey(parentChunks, childChunks, documentCentroids);
	const isGlobalCacheHit = Boolean(
		cacheKey &&
		cacheKey === lastCacheKey &&
		edgeCache !== null &&
		edgeCacheBaseMinSimilarity <= requestedMinSim,
	);
	const isLocalMode = mode === 'local' && Boolean(focusPath);
	const isLocalCacheHit = Boolean(
		isLocalMode &&
		!isGlobalCacheHit &&
		cacheKey &&
		localEdgeCache &&
		localEdgeCache.cacheKey === cacheKey &&
		localEdgeCache.focusPath === focusPath &&
		localEdgeCache.localDepth >= localDepth &&
		localEdgeCache.baseMinSimilarity <= requestedMinSim,
	);
	const isCacheHit = isGlobalCacheHit || isLocalCacheHit;

	let activeEdges: GraphEdge[] = [];

	if (isGlobalCacheHit && edgeCache) {
		activeEdges = edgeCache;
	} else if (isLocalCacheHit && localEdgeCache) {
		activeEdges = localEdgeCache.edges;
	} else {
		updateGraphState({ isCalculating: true, errorMessage: null });
		debugLogger.logSystem('graph', `buildGraphData: cache miss (chunks=${childChunks.length}, mode=${mode}). Recalculating edges in worker...`);

		try {
			if (isLocalMode && focusPath) {
				const calculatedLocal = await calculateEdgesInWorker(
					childChunks,
					workerBaseMinSim,
					signal,
					{ mode: 'local', focusPath, localDepth },
					documentCentroids,
				);
				localEdgeCache = {
					cacheKey,
					focusPath,
					localDepth,
					baseMinSimilarity: workerBaseMinSim,
					edges: calculatedLocal,
				};
				activeEdges = calculatedLocal;
			} else {
				edgeCache = await calculateEdgesInWorker(
					childChunks,
					workerBaseMinSim,
					signal,
					{ mode: 'global' },
					documentCentroids,
				);
				edgeCacheBaseMinSimilarity = workerBaseMinSim;
				lastCacheKey = cacheKey;
				activeEdges = edgeCache;
			}
		} catch (e) {
			if (signal?.aborted || (e instanceof DOMException && e.name === 'AbortError')) {
				throw e;
			}
			debugLogger.logError('graph', normalizeError(e, `워커 엣지 계산 실패: ${e}`));
			updateGraphState({ isCalculating: false, errorMessage: t('graph.calcError') });
			return { nodes: [], links: [] };
		}
	}

	updateGraphState({ isCalculating: false });

	if (signal?.aborted) {
		throw new DOMException('Aborted', 'AbortError');
	}

	// 1. Filter edges by similarity
	const filteredEdges = activeEdges.filter(e => e.weight >= minSimilarity);

	// 2. Filter edges by maxK (keep top K edges per node)
	const edgeMap = new Map<string, GraphEdge[]>();
	for (const e of filteredEdges) {
		if (!edgeMap.has(e.source)) edgeMap.set(e.source, []);
		if (!edgeMap.has(e.target)) edgeMap.set(e.target, []);
		edgeMap.get(e.source)!.push(e);
		edgeMap.get(e.target)!.push(e);
	}

	const finalEdges: GraphEdge[] = [];
	const addedEdges = new Set<string>();

	for (const edges of edgeMap.values()) {
		// Sort by weight desc, keep top maxK
		edges.sort((a, b) => b.weight - a.weight);
		const topK = edges.slice(0, maxK);
		for (const e of topK) {
			const id = e.source < e.target ? `${e.source}|${e.target}` : `${e.target}|${e.source}`;
			if (!addedEdges.has(id)) {
				addedEdges.add(id);
				finalEdges.push(e);
			}
		}
	}

	// 3. Local mode filtering (BFS from focusPath)
	let validNodePaths = new Set<string>(parentChunks.map(p => p.path));

	if (mode === 'local' && focusPath) {
		validNodePaths = getLocalSubgraphNodes(focusPath, finalEdges, localDepth);
	}

	// 4. Build node objects
	const nodes: GraphNode[] = [];
	const degreeMap = new Map<string, number>();
	for (const e of finalEdges) {
		if (validNodePaths.has(e.source) && validNodePaths.has(e.target)) {
			degreeMap.set(e.source, (degreeMap.get(e.source) || 0) + 1);
			degreeMap.set(e.target, (degreeMap.get(e.target) || 0) + 1);
		}
	}

	const existingPaths = new Set<string>();
	for (const p of parentChunks) {
		if (validNodePaths.has(p.path) && !existingPaths.has(p.path)) {
			existingPaths.add(p.path);
			nodes.push({
				id: p.path,
				name: extractBasename(p.path),
				group: getTopLevelFolder(p.path),
				degree: degreeMap.get(p.path) || 0
			});
		}
	}

	// 5. Final edges filtered by valid nodes (in case of local mode)
	const actualLinks = finalEdges.filter(e => validNodePaths.has(e.source) && validNodePaths.has(e.target));

	debugLogger.logSystem(
		'graph',
		`buildGraphData completed (nodes=${nodes.length}, links=${actualLinks.length}, cacheHit=${isCacheHit}, mode=${mode}, minSim=${minSimilarity})`,
	);

	return { nodes, links: actualLinks };
}

/** 임베딩 벡터를 L2 정규화한 Float32Array로 변환합니다. */
function normalizeToFloat32(vec: number[] | Float32Array): Float32Array {
	const dim = vec.length;
	const out = new Float32Array(dim);
	let normSq = 0;
	for (let k = 0; k < dim; k++) {
		const v = vec[k];
		out[k] = v;
		normSq += v * v;
	}
	if (normSq > 0 && Math.abs(normSq - 1) > 1e-4) {
		const invNorm = 1 / Math.sqrt(normSq);
		for (let k = 0; k < dim; k++) {
			out[k] *= invNorm;
		}
	}
	return out;
}

function calculateEdgesInWorker(
	childChunks: ChildChunk[],
	baseMinSimilarity: number,
	signal?: AbortSignal,
	workerMode?: { mode: 'local'; focusPath: string; localDepth: number } | { mode: 'global' },
	documentCentroids?: ReadonlyMap<string, Float32Array>,
): Promise<GraphEdge[]> {
	return new Promise((resolve, reject) => {
		if (signal?.aborted) {
			reject(new DOMException('Aborted', 'AbortError'));
			return;
		}

		const docEmbeddings: Array<{ path: string; embedding: Float32Array }> = [];
		let targetDim = 0;
		const hasInlineChunkEmbeddings = childChunks.some((c) => c.embedding && c.embedding.length > 0);

		if (!hasInlineChunkEmbeddings && documentCentroids && documentCentroids.size > 0) {
			// 전달된 childChunks에 존재하는 허용 경로 집합으로 Centroid를 필터링 (Canvas pathGuard 호환)
			const allowedPaths = new Set<string>();
			for (const c of childChunks) {
				allowedPaths.add(normalizePath(c.path));
			}
			for (const filePath of allowedPaths) {
				const centroid = documentCentroids.get(filePath);
				if (!centroid || centroid.length === 0) continue;
				if (targetDim === 0) targetDim = centroid.length;
				if (centroid.length === targetDim) {
					docEmbeddings.push({ path: filePath, embedding: centroid });
				}
			}
		} else {
			// 파일별 모든 하위 청크 임베딩을 평균(Mean Pooling) 후 L2 정규화하여 문서 전체 주제를 반영
			const fileEmbeddingsMap = new Map<string, Array<number[] | Float32Array>>();
			for (const c of childChunks) {
				if (!c.embedding || c.embedding.length === 0) continue;
				let list = fileEmbeddingsMap.get(c.path);
				if (!list) {
					list = [];
					fileEmbeddingsMap.set(c.path, list);
				}
				list.push(c.embedding);
			}

			for (const [filePath, embeddings] of fileEmbeddingsMap.entries()) {
				if (embeddings.length === 1) {
					const single = normalizeToFloat32(embeddings[0]);
					if (targetDim === 0) targetDim = single.length;
					if (single.length === targetDim) {
						docEmbeddings.push({ path: filePath, embedding: single });
					}
					continue;
				}
				const dim = embeddings[0].length;
				const mean = new Float32Array(dim);
				let validCount = 0;
				for (const emb of embeddings) {
					if (emb.length !== dim) continue;
					for (let k = 0; k < dim; k++) {
						mean[k] += emb[k];
					}
					validCount++;
				}
				if (validCount === 0) continue;
				let normSq = 0;
				for (let k = 0; k < dim; k++) {
					mean[k] /= validCount;
					normSq += mean[k] * mean[k];
				}
				const norm = Math.sqrt(normSq);
				if (norm > 0) {
					const invNorm = 1 / norm;
					for (let k = 0; k < dim; k++) {
						mean[k] *= invNorm;
					}
				}
				if (targetDim === 0) targetDim = dim;
				if (dim === targetDim) {
					docEmbeddings.push({ path: filePath, embedding: mean });
				}
			}
		}

		if (docEmbeddings.length === 0 || targetDim === 0) {
			debugLogger.logSystem('graph', 'calculateEdgesInWorker: no chunks with embeddings, skipping worker.');
			resolve([]);
			return;
		}

		const n = docEmbeddings.length;
		const paths = new Array<string>(n);
		const flatEmbeddings = new Float32Array(n * targetDim);
		for (let i = 0; i < n; i++) {
			paths[i] = docEmbeddings[i].path;
			flatEmbeddings.set(docEmbeddings[i].embedding, i * targetDim);
		}

		const blob = new Blob([workerCode], { type: 'application/javascript' });
		const url = URL.createObjectURL(blob);
		const worker = new Worker(url);

		let timeoutId: number | null = null;
		let cleanedUp = false;

		const cleanup = () => {
			if (cleanedUp) return;
			cleanedUp = true;
			if (timeoutId !== null) window.clearTimeout(timeoutId);
			if (signal) signal.removeEventListener('abort', onAbort);
			URL.revokeObjectURL(url);
			worker.terminate();
		};

		const onAbort = () => {
			cleanup();
			reject(new DOMException('Aborted', 'AbortError'));
		};

		if (signal) {
			signal.addEventListener('abort', onAbort);
		}

		// 30초 안전 타임아웃
		timeoutId = window.setTimeout(() => {
			cleanup();
			reject(new Error('Worker calculation timed out (30s limit)'));
		}, 30000);

		worker.onmessage = (e: MessageEvent) => {
			cleanup();
			const data = e.data as { edges: GraphEdge[] };
			resolve(data.edges);
		};

		worker.onerror = (err: ErrorEvent) => {
			cleanup();
			reject(new Error(err.message || 'Worker calculation failed'));
		};

		worker.postMessage(
			{
				flatEmbeddings,
				paths,
				dim: targetDim,
				minSimilarity: baseMinSimilarity,
				mode: workerMode?.mode ?? 'global',
				focusPath: workerMode?.mode === 'local' ? workerMode.focusPath : null,
				localDepth: workerMode?.mode === 'local' ? workerMode.localDepth : 2,
			},
			[flatEmbeddings.buffer],
		);
	});
}

export function getLocalSubgraphNodes(startPath: string, edges: GraphEdge[], depth: number): Set<string> {
	const graph = new Map<string, string[]>();
	for (const e of edges) {
		if (!graph.has(e.source)) graph.set(e.source, []);
		if (!graph.has(e.target)) graph.set(e.target, []);
		graph.get(e.source)!.push(e.target);
		graph.get(e.target)!.push(e.source);
	}

	const visited = new Set<string>();
	let queue: string[] = [startPath];
	visited.add(startPath);

	if (depth <= 0) {
		return visited;
	}

	let currentDepth = 0;
	while (queue.length > 0 && currentDepth < depth) {
		const nextQueue: string[] = [];
		for (const node of queue) {
			const neighbors = graph.get(node) || [];
			for (const n of neighbors) {
				if (!visited.has(n)) {
					visited.add(n);
					nextQueue.push(n);
				}
			}
		}
		queue = nextQueue;
		currentDepth++;
	}

	return visited;
}

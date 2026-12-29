/**
 * duplicateDetector.ts
 *
 * RAG 인덱서에 이미 저장된 청크 임베딩 벡터를 재활용해 의미 기반 중복 노트 쌍을 탐지합니다.
 * - 추가 임베딩 API / LLM 호출 0회 (100% 로컬 벡터 연산)
 * - 비동기 청크 루프(`setTimeout(0)` yield) + `AbortSignal` 지원으로 UI 프리징 방지
 * - 대용량 볼트 보호: 최근 수정 노트 최대 2,500개 상한 및 파일당 상위 3쌍 제한
 */

import { App, TFile, normalizePath } from 'obsidian';
import type LuminaPlugin from '../../../main';
import type { DuplicateNotePair } from '../../../shared/types/health.types';
import type { ChildChunk } from '../../../shared/types/rag.types';
import { isExcluded } from '../../../shared/utils/exclusions';
import {
	hasAnyIgnoredTag,
	matchesAnyFolderPrefix,
} from '../../../shared/utils/orphanUtils';
import { resolveActiveEmbeddingModelName } from '../../../shared/utils/modelUtils';
import {
	computeCentroidEmbedding,
	getDuplicateThreshold,
	isFiniteVector,
} from '../../../shared/utils/vectorUtils';

/** 대용량 볼트 O(N^2) 스캔 부하 방지용 최대 비교 문서 수 */
const MAX_DUPLICATE_SCAN_DOCS = 2500;
/** 중복 후보로 인정할 최소 파일 크기 (bytes) — 빈/템플릿 초단문 오탐 방지 */
const MIN_DUPLICATE_FILE_BYTES = 80;
/** 파일당 유지할 최대 중복 후보 수 */
const MAX_MATCHES_PER_FILE = 3;
/** 최종 반환할 최대 중복 쌍 개수 */
const MAX_TOTAL_PAIRS = 100;
/** 이벤트 루프 양보 주기 (외부 루프 문서 수 단위) */
const YIELD_CHUNK_SIZE = 40;

export interface DuplicateScanOptions {
	excludedPaths?: readonly string[];
	ignoredPaths?: readonly string[];
	ignoredFolders?: readonly string[];
	ignoredTags?: readonly string[];
	thresholdOverride?: number;
	signal?: AbortSignal;
	onProgress?: (percent: number) => void;
}

export interface DuplicateScanResult {
	ragAvailable: boolean;
	pairs: DuplicateNotePair[];
	/** 상위 상한(`MAX_TOTAL_PAIRS`) 절단 전 실제 탐지된 전체 고유 중복 쌍 수 */
	totalPairs: number;
}

interface DocVectorEntry {
	path: string;
	basename: string;
	size: number;
	mtime: number;
	vector: Float32Array;
}

/** 활성 임베딩 모델명을 설정에서 해석합니다. */
function resolveActiveEmbeddingModel(plugin: LuminaPlugin): string {
	return resolveActiveEmbeddingModelName(plugin.settings?.connections?.embedding);
}

/** 다음 매크로태스크로 양보해 메인 스레드 UI 응답성을 유지합니다. */
function yieldToEventLoop(): Promise<void> {
	return new Promise((resolve) => {
		window.setTimeout(resolve, 0);
	});
}

/**
 * 두 L2 정규화 Float32Array 벡터 간 코사인 유사도(내적)를 계산합니다.
 */
function cosineDot(a: Float32Array, b: Float32Array): number {
	const len = Math.min(a.length, b.length);
	let sum = 0;
	for (let i = 0; i < len; i++) {
		sum += a[i] * b[i];
	}
	return sum;
}

/**
 * 이미 인덱싱된 벡터(`documentCentroids` 우선, 폴백으로 `indexedChildChunks`)를 바탕으로
 * 의미 기반 중복 의심 노트 쌍을 탐지합니다.
 */
export async function detectDuplicateNotes(
	app: App,
	plugin: LuminaPlugin,
	opts: DuplicateScanOptions = {},
): Promise<DuplicateScanResult> {
	const centroids = plugin.indexer?.documentCentroids;
	const childChunks: readonly ChildChunk[] = plugin.indexer?.indexedChildChunks ?? [];
	const hasInlineChunkEmbeddings = childChunks.some((c) => c.embedding && c.embedding.length > 0);
	const useCentroids = Boolean(!hasInlineChunkEmbeddings && centroids && centroids.size > 0);
	const hasAnyEmbeddings = useCentroids || hasInlineChunkEmbeddings;
	if (!hasAnyEmbeddings) {
		return { ragAvailable: false, pairs: [], totalPairs: 0 };
	}

	const excludedPaths = opts.excludedPaths ? [...opts.excludedPaths] : [];
	const ignoredSet = new Set((opts.ignoredPaths ?? []).map((p) => normalizePath(p)));
	const ignoredFolders = opts.ignoredFolders ?? [];
	const ignoredTags = opts.ignoredTags ?? [];

	const markdownFiles = app.vault?.getMarkdownFiles?.() ?? [];
	const fileMap = new Map<string, TFile>();
	for (const file of markdownFiles) {
		const normPath = normalizePath(file.path);
		if ((file.stat?.size ?? 0) < MIN_DUPLICATE_FILE_BYTES) continue;
		if (isExcluded(normPath, excludedPaths)) continue;
		if (ignoredSet.has(normPath)) continue;
		if (matchesAnyFolderPrefix(normPath, ignoredFolders)) continue;
		if (hasAnyIgnoredTag(app, file, ignoredTags)) continue;
		fileMap.set(normPath, file);
	}

	const docEntries: DocVectorEntry[] = [];
	if (useCentroids && centroids) {
		for (const [rawPath, centroid] of centroids.entries()) {
			if (!isFiniteVector(centroid)) continue;
			const normPath = normalizePath(rawPath);
			const file = fileMap.get(normPath);
			if (!file) continue;
			docEntries.push({
				path: normPath,
				basename: file.basename,
				size: file.stat?.size ?? 0,
				mtime: file.stat?.mtime ?? 0,
				vector: centroid,
			});
		}
	} else {
		// 파일별 임베딩 청크 그룹화 (documentCentroids 미보유 목/레거시 경로 폴백)
		const chunksByPath = new Map<string, Array<{ embedding?: number[] | Float32Array }>>();
		for (const chunk of childChunks) {
			if (!isFiniteVector(chunk.embedding)) continue;
			const normPath = normalizePath(chunk.path);
			if (!fileMap.has(normPath)) continue;
			let list = chunksByPath.get(normPath);
			if (!list) {
				list = [];
				chunksByPath.set(normPath, list);
			}
			list.push(chunk);
		}

		for (const [normPath, chunks] of chunksByPath.entries()) {
			const file = fileMap.get(normPath);
			if (!file) continue;
			const centroid = computeCentroidEmbedding(chunks);
			if (!centroid || !isFiniteVector(centroid)) continue;
			docEntries.push({
				path: normPath,
				basename: file.basename,
				size: file.stat?.size ?? 0,
				mtime: file.stat?.mtime ?? 0,
				vector: new Float32Array(centroid),
			});
		}
	}

	if (docEntries.length < 2) {
		return { ragAvailable: true, pairs: [], totalPairs: 0 };
	}

	// 대용량 볼트에서는 최근 수정된 노트 중심으로 상한 적용
	if (docEntries.length > MAX_DUPLICATE_SCAN_DOCS) {
		docEntries.sort((a, b) => b.mtime - a.mtime);
		docEntries.length = MAX_DUPLICATE_SCAN_DOCS;
	}
	docEntries.sort((a, b) => a.path.localeCompare(b.path));

	const modelName = resolveActiveEmbeddingModel(plugin);
	const threshold = getDuplicateThreshold(
		modelName,
		opts.thresholdOverride ?? plugin.settings?.rag?.duplicateThreshold,
	);

	// 파일별 상위 K개 후보만 유지해 노이즈 및 메모리 증가 방지
	const topByDoc = new Map<string, DuplicateNotePair[]>();
	const pushCandidate = (ownerPath: string, pair: DuplicateNotePair) => {
		let arr = topByDoc.get(ownerPath);
		if (!arr) {
			arr = [pair];
			topByDoc.set(ownerPath, arr);
			return;
		}
		arr.push(pair);
		arr.sort((a, b) => b.similarity - a.similarity);
		if (arr.length > MAX_MATCHES_PER_FILE) {
			arr.length = MAX_MATCHES_PER_FILE;
		}
	};

	const n = docEntries.length;
	for (let i = 0; i < n; i++) {
		if (opts.signal?.aborted) {
			break;
		}

		const docA = docEntries[i];
		for (let j = i + 1; j < n; j++) {
			const docB = docEntries[j];
			if (docA.vector.length !== docB.vector.length) continue;

			const sim = cosineDot(docA.vector, docB.vector);
			if (!Number.isFinite(sim) || sim < threshold) continue;

			const clampedSim = Math.min(1, Math.max(0, sim));
			const pair: DuplicateNotePair = {
				id: `${docA.path}::${docB.path}`,
				pathA: docA.path,
				pathB: docB.path,
				basenameA: docA.basename,
				basenameB: docB.basename,
				similarity: clampedSim,
				sizeA: docA.size,
				sizeB: docB.size,
				mtimeA: docA.mtime,
				mtimeB: docB.mtime,
			};
			pushCandidate(docA.path, pair);
			pushCandidate(docB.path, pair);
		}

		if ((i + 1) % YIELD_CHUNK_SIZE === 0) {
			opts.onProgress?.(Math.round(((i + 1) / n) * 100));
			await yieldToEventLoop();
		}
	}

	const uniquePairs = new Map<string, DuplicateNotePair>();
	for (const list of topByDoc.values()) {
		for (const pair of list) {
			if (!uniquePairs.has(pair.id)) {
				uniquePairs.set(pair.id, pair);
			}
		}
	}

	const sortedPairs = Array.from(uniquePairs.values())
		.sort((a, b) => b.similarity - a.similarity || a.id.localeCompare(b.id))
		.slice(0, MAX_TOTAL_PAIRS);

	opts.onProgress?.(100);
	return { ragAvailable: true, pairs: sortedPairs, totalPairs: uniquePairs.size };
}

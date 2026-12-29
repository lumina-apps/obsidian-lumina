import { normalizePath } from 'obsidian';
import type { ParentChunk, ChildChunk } from '../../../shared/types/rag.types';
import { isFiniteVector } from '../../../shared/utils/vectorUtils';
import type { LoadResult } from '../indexPersistence';
import { tokenizeCjkBigram } from './tokenizer';

/** 일부 테스트 환경의 단순 obsidian 모킹에서도 안전하게 동작하는 경로 정규화 헬퍼입니다. */
export function safeNormalizePath(path: string | undefined): string {
	if (!path) return '';
	return typeof normalizePath === 'function'
		? normalizePath(path)
		: path.replace(/\\/g, '/').replace(/\/+/g, '/').replace(/^\/+|\/+$/g, '');
}

/** 벡터 배열 목록을 Mean Pooling 후 L2 정규화된 Float32Array Centroid로 변환합니다. */
function computeNormalizedCentroid(
	embeddings: ReadonlyArray<number[] | Float32Array>,
): Float32Array | null {
	if (embeddings.length === 0) return null;

	// 첫 번째 유한 벡터로 차원을 결정해 NaN/Infinity 청크가 정상 청크까지 오염시키지 않도록 방지
	let dim = 0;
	for (const emb of embeddings) {
		if (isFiniteVector(emb)) {
			dim = emb.length;
			break;
		}
	}
	if (dim === 0) return null;

	const mean = new Float32Array(dim);
	let validCount = 0;
	for (const emb of embeddings) {
		if (emb.length !== dim || !isFiniteVector(emb)) continue;
		for (let i = 0; i < dim; i++) {
			mean[i] += emb[i];
		}
		validCount++;
	}
	if (validCount === 0) return null;

	let normSq = 0;
	for (let i = 0; i < dim; i++) {
		mean[i] /= validCount;
		normSq += mean[i] * mean[i];
	}
	const norm = Math.sqrt(normSq);
	if (!Number.isFinite(norm)) return null;
	if (norm > 0) {
		const invNorm = 1 / norm;
		if (!Number.isFinite(invNorm)) return null;
		for (let i = 0; i < dim; i++) {
			mean[i] *= invNorm;
		}
	}
	return isFiniteVector(mean) ? mean : null;
}

export class IndexState {
	public parentChunks: ParentChunk[] = [];
	public childChunks: ChildChunk[] = [];
	public indexedPaths: Set<string> = new Set();
	public fileMtimes: Record<string, number> = {};
	public fileHashes: Record<string, number> = {};
	/** 문서 경로별 L2 정규화 Mean-Pooled Centroid 벡터 (Orama와 중복되는 청크 벡터 메모리 해제용) */
	public documentCentroids: Map<string, Float32Array> = new Map();
	/** 현재 인덱스의 임베딩 벡터 차원 */
	public embeddingDimension: number | null = null;
	/** BM25 IDF 정확도 보정을 위한 전체 코퍼스 토큰별 문서 빈도 캐시 */
	private corpusTokenDf: Map<string, number> | null = null;
	private corpusDfDirty = true;

	public clear(): void {
		this.parentChunks.length = 0;
		this.childChunks.length = 0;
		this.indexedPaths.clear();
		this.fileMtimes = {};
		this.fileHashes = {};
		this.documentCentroids.clear();
		this.embeddingDimension = null;
		this.corpusTokenDf = null;
		this.corpusDfDirty = true;
	}

	public loadFrom(loadResult: LoadResult): void {
		this.parentChunks.length = 0;
		this.parentChunks.push(...loadResult.chunks);
		
		this.childChunks.length = 0;
		this.childChunks.push(...loadResult.childChunks);
		
		this.indexedPaths = loadResult.indexedPaths;
		this.fileMtimes = loadResult.fileMtimes;
		this.fileHashes = loadResult.fileHashes;
		this.documentCentroids.clear();
		this.embeddingDimension = null;
		this.corpusDfDirty = true;
	}

	public getRemovedChildChunks(paths: Set<string>): ChildChunk[] {
		return this.childChunks.filter(c => paths.has(c.path));
	}

	public removePaths(paths: Set<string>): void {
		for (let i = this.parentChunks.length - 1; i >= 0; i--) {
			if (paths.has(this.parentChunks[i].path)) {
				this.parentChunks.splice(i, 1);
			}
		}
		
		for (let i = this.childChunks.length - 1; i >= 0; i--) {
			if (paths.has(this.childChunks[i].path)) {
				this.childChunks.splice(i, 1);
			}
		}
		
		paths.forEach(p => {
			this.indexedPaths.delete(p);
			this.documentCentroids.delete(safeNormalizePath(p));
			delete this.fileMtimes[p];
			delete this.fileHashes[p];
		});
		this.corpusDfDirty = true;
	}

	/** 단일 문서의 하위 청크 임베딩으로부터 Centroid 캐시를 갱신합니다. */
	public updateDocumentCentroid(path: string, chunks: ReadonlyArray<ChildChunk>): void {
		const normPath = safeNormalizePath(path);
		const embeddings: Array<number[] | Float32Array> = [];
		for (const c of chunks) {
			if (c.embedding && c.embedding.length > 0) {
				embeddings.push(c.embedding);
			}
		}
		const centroid = computeNormalizedCentroid(embeddings);
		if (centroid) {
			if (this.embeddingDimension === null) {
				this.embeddingDimension = centroid.length;
			}
			this.documentCentroids.set(normPath, centroid);
		} else {
			this.documentCentroids.delete(normPath);
		}
	}

	/**
	 * Orama 및 IndexedDB 적재가 끝난 뒤 문서별 Centroid만 남기고
	 * childChunks 내부의 Float32Array 임베딩 참조를 해제해 메모리 이중 점유를 제거합니다.
	 */
	public rebuildCentroidsAndReleaseEmbeddings(): void {
		const grouped = new Map<string, Array<number[] | Float32Array>>();
		for (const c of this.childChunks) {
			if (!c.embedding || c.embedding.length === 0) continue;
			if (this.embeddingDimension === null) {
				this.embeddingDimension = c.embedding.length;
			}
			const normPath = safeNormalizePath(c.path);
			if (!normPath) {
				c.embedding = undefined;
				continue;
			}
			let list = grouped.get(normPath);
			if (!list) {
				list = [];
				grouped.set(normPath, list);
			}
			list.push(c.embedding);
			c.embedding = undefined;
		}
		this.documentCentroids.clear();
		for (const [normPath, embeddings] of grouped.entries()) {
			const centroid = computeNormalizedCentroid(embeddings);
			if (centroid) {
				this.documentCentroids.set(normPath, centroid);
			}
		}
	}

	/** 인덱싱 완료·변경 후 코퍼스 DF 캐시를 무효화합니다. */
	public markCorpusDfDirty(): void {
		this.corpusDfDirty = true;
	}

	/** 전체 ParentChunk 기준 토큰별 문서 빈도(DF) 맵을 지연 생성해 반환합니다. */
	public getCorpusTokenDf(): ReadonlyMap<string, number> {
		if (!this.corpusTokenDf || this.corpusDfDirty) {
			const dfMap = new Map<string, number>();
			for (const chunk of this.parentChunks) {
				const searchableText = chunk.contextPrefix
					? `${chunk.contextPrefix} ${chunk.text}`
					: chunk.text;
				const uniqueTokens = tokenizeCjkBigram(searchableText, { deduplicate: true });
				for (const token of uniqueTokens) {
					dfMap.set(token, (dfMap.get(token) ?? 0) + 1);
				}
			}
			this.corpusTokenDf = dfMap;
			this.corpusDfDirty = false;
		}
		return this.corpusTokenDf;
	}

	/** 임베딩 벡터가 누락된 청크를 보유한 파일 경로 집합을 반환합니다 (자가 복구용). */
	public getPathsWithMissingEmbeddings(): Set<string> {
		const missingPaths = new Set<string>();
		const pathsWithValidChild = new Set<string>();

		for (const c of this.childChunks) {
			if (!c.embedding || c.embedding.length === 0) {
				missingPaths.add(c.path);
			} else {
				pathsWithValidChild.add(c.path);
			}
		}

		for (const p of this.parentChunks) {
			if (p.text && p.text.trim().length > 0 && !pathsWithValidChild.has(p.path)) {
				missingPaths.add(p.path);
			}
		}

		return missingPaths;
	}

	/** 지정된 경로들의 mtime/hash/indexedPaths 기록을 무효화하여 다음 증분 업데이트에서 재임베딩되도록 합니다. */
	public invalidatePathsForReembed(paths: Iterable<string>): void {
		for (const p of paths) {
			this.indexedPaths.delete(p);
			delete this.fileMtimes[p];
			delete this.fileHashes[p];
		}
	}

	public get indexedFileCount(): number {
		return Object.keys(this.fileMtimes).length;
	}
}

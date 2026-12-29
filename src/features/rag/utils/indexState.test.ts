import { describe, it, expect } from 'vitest';
import { IndexState, safeNormalizePath } from './indexState';
import type { ChildChunk, ParentChunk } from '../../../shared/types/rag.types';

function makeParent(id: string, path: string, text: string, contextPrefix?: string): ParentChunk {
	return { id, path, text, chunkIndex: 0, contextPrefix };
}

function makeChild(
	id: string,
	parentId: string,
	path: string,
	embedding?: number[] | Float32Array,
): ChildChunk {
	return { id, parentId, path, text: id, chunkIndex: 0, embedding };
}

describe('safeNormalizePath', () => {
	it('빈 문자열 또는 undefined는 빈 문자열을 반환한다', () => {
		expect(safeNormalizePath(undefined)).toBe('');
		expect(safeNormalizePath('')).toBe('');
	});

	it('역슬래시와 중복 슬래시를 정규화한다', () => {
		expect(safeNormalizePath('folder\\sub//note.md')).toBe('folder/sub/note.md');
	});
});

describe('IndexState', () => {
	describe('updateDocumentCentroid', () => {
		it('다중 청크 벡터의 평균을 L2 정규화하여 저장하고 embeddingDimension을 설정한다', () => {
			const state = new IndexState();
			state.updateDocumentCentroid('Notes/a.md', [
				makeChild('c1', 'p1', 'Notes/a.md', [3, 0]),
				makeChild('c2', 'p1', 'Notes/a.md', [0, 4]),
			]);

			const centroid = state.documentCentroids.get('Notes/a.md');
			expect(centroid).toBeInstanceOf(Float32Array);
			expect(state.embeddingDimension).toBe(2);
			// 평균 [1.5, 2]의 크기 2.5로 정규화 → [0.6, 0.8]
			expect(centroid?.[0]).toBeCloseTo(0.6, 5);
			expect(centroid?.[1]).toBeCloseTo(0.8, 5);
		});

		it('차원 불일치 벡터는 무시하고 유효한 첫 벡터 차원 기준으로 계산한다', () => {
			const state = new IndexState();
			state.updateDocumentCentroid('Notes/mismatch.md', [
				makeChild('c1', 'p1', 'Notes/mismatch.md', [1, 0]),
				makeChild('c2', 'p1', 'Notes/mismatch.md', [0, 1, 0]), // 차원 불일치
				makeChild('c3', 'p1', 'Notes/mismatch.md', [0, 1]),
			]);

			const centroid = state.documentCentroids.get('Notes/mismatch.md');
			expect(centroid?.length).toBe(2);
			expect(centroid?.[0]).toBeCloseTo(Math.SQRT1_2, 5);
			expect(centroid?.[1]).toBeCloseTo(Math.SQRT1_2, 5);
		});

		it('영벡터 입력 시 NaN 없이 [0, 0] Float32Array를 저장한다', () => {
			const state = new IndexState();
			state.updateDocumentCentroid('Notes/zero.md', [
				makeChild('c1', 'p1', 'Notes/zero.md', [0, 0]),
			]);

			const centroid = state.documentCentroids.get('Notes/zero.md');
			expect(centroid).toBeInstanceOf(Float32Array);
			expect(Array.from(centroid ?? [])).toEqual([0, 0]);
			expect(Number.isNaN(centroid?.[0] ?? 0)).toBe(false);
		});

		it('빈 배열이나 임베딩이 없는 청크를 전달하면 기존 centroid 항목을 삭제한다', () => {
			const state = new IndexState();
			state.updateDocumentCentroid('Notes/a.md', [
				makeChild('c1', 'p1', 'Notes/a.md', [1, 0]),
			]);
			expect(state.documentCentroids.has('Notes/a.md')).toBe(true);

			state.updateDocumentCentroid('Notes/a.md', []);
			expect(state.documentCentroids.has('Notes/a.md')).toBe(false);

			state.updateDocumentCentroid('Notes/a.md', [
				makeChild('c1', 'p1', 'Notes/a.md', [1, 0]),
			]);
			state.updateDocumentCentroid('Notes/a.md', [
				makeChild('c1', 'p1', 'Notes/a.md', undefined),
			]);
			expect(state.documentCentroids.has('Notes/a.md')).toBe(false);
		});

		it('NaN 또는 Infinity가 포함된 청크 벡터는 무시하고 유한 청크만으로 centroid를 계산한다', () => {
			const state = new IndexState();
			state.updateDocumentCentroid('Notes/mixed.md', [
				makeChild('c1', 'p1', 'Notes/mixed.md', [Number.NaN, 0]),
				makeChild('c2', 'p1', 'Notes/mixed.md', [Number.POSITIVE_INFINITY, 1]),
				makeChild('c3', 'p1', 'Notes/mixed.md', [3, 4]),
			]);

			const centroid = state.documentCentroids.get('Notes/mixed.md');
			expect(centroid).toBeInstanceOf(Float32Array);
			expect(centroid?.[0]).toBeCloseTo(0.6, 5);
			expect(centroid?.[1]).toBeCloseTo(0.8, 5);

			// 모든 청크가 비유한 벡터면 centroid를 저장하지 않고 기존 항목도 제거
			state.updateDocumentCentroid('Notes/mixed.md', [
				makeChild('c4', 'p1', 'Notes/mixed.md', [Number.NaN, Number.NaN]),
			]);
			expect(state.documentCentroids.has('Notes/mixed.md')).toBe(false);
		});
	});

	describe('rebuildCentroidsAndReleaseEmbeddings', () => {
		it('파일별 정규화 centroid를 생성하고 childChunks의 임베딩 참조를 해제한다', () => {
			const state = new IndexState();
			state.childChunks.push(
				makeChild('c1', 'p1', 'Notes/a.md', [1, 0]),
				makeChild('c2', 'p1', 'Notes/a.md', [0, 1]),
				makeChild('c3', 'p2', 'Notes/b.md', [0, 5]),
				makeChild('c4', 'p3', '', [1, 1]), // 빈 경로: centroid 미등록, embedding은 해제
			);

			state.rebuildCentroidsAndReleaseEmbeddings();

			expect(state.embeddingDimension).toBe(2);
			expect(state.documentCentroids.size).toBe(2);
			expect(state.documentCentroids.get('Notes/a.md')?.[0]).toBeCloseTo(Math.SQRT1_2, 5);
			expect(state.documentCentroids.get('Notes/a.md')?.[1]).toBeCloseTo(Math.SQRT1_2, 5);
			expect(state.documentCentroids.get('Notes/b.md')?.[0]).toBeCloseTo(0, 5);
			expect(state.documentCentroids.get('Notes/b.md')?.[1]).toBeCloseTo(1, 5);
			for (const c of state.childChunks) {
				expect(c.embedding).toBeUndefined();
			}
		});

		it('이미 embedding이 해제된 상태에서 재호출하면 documentCentroids가 비워진다(비멱등성)', () => {
			const state = new IndexState();
			state.childChunks.push(makeChild('c1', 'p1', 'Notes/a.md', [1, 0]));

			state.rebuildCentroidsAndReleaseEmbeddings();
			expect(state.documentCentroids.size).toBe(1);

			state.rebuildCentroidsAndReleaseEmbeddings();
			expect(state.documentCentroids.size).toBe(0);
		});
	});

	describe('getCorpusTokenDf 캐시 및 무효화', () => {
		it('contextPrefix와 text를 결합해 청크당 중복 없이 DF를 계산하고 캐시를 재사용한다', () => {
			const state = new IndexState();
			state.parentChunks.push(
				makeParent('p1', 'a.md', 'alpha alpha beta', 'heading'),
				makeParent('p2', 'b.md', 'alpha gamma'),
			);

			const df1 = state.getCorpusTokenDf();
			expect(df1.get('alpha')).toBe(2);
			expect(df1.get('beta')).toBe(1);
			expect(df1.get('gamma')).toBe(1);
			expect(df1.get('heading')).toBe(1);

			// 동일 상태 재호출 시 캐시된 Map 참조를 반환해야 함
			const df2 = state.getCorpusTokenDf();
			expect(df2).toBe(df1);
		});

		it('markCorpusDfDirty, removePaths, loadFrom, clear 호출 시 DF 캐시가 무효화된다', () => {
			const state = new IndexState();
			state.parentChunks.push(
				makeParent('p1', 'a.md', 'alpha beta'),
				makeParent('p2', 'b.md', 'alpha gamma'),
			);
			const initial = state.getCorpusTokenDf();
			expect(initial.get('alpha')).toBe(2);

			// 1) markCorpusDfDirty
			state.parentChunks.push(makeParent('p3', 'c.md', 'alpha delta'));
			state.markCorpusDfDirty();
			const afterDirty = state.getCorpusTokenDf();
			expect(afterDirty).not.toBe(initial);
			expect(afterDirty.get('alpha')).toBe(3);

			// 2) removePaths
			state.removePaths(new Set(['c.md']));
			const afterRemove = state.getCorpusTokenDf();
			expect(afterRemove).not.toBe(afterDirty);
			expect(afterRemove.get('alpha')).toBe(2);
			expect(afterRemove.get('delta')).toBeUndefined();

			// 3) loadFrom
			state.loadFrom({
				chunks: [makeParent('p9', 'z.md', 'omega')],
				childChunks: [],
				indexedPaths: new Set(['z.md']),
				fileMtimes: { 'z.md': 1 },
				fileHashes: { 'z.md': 1 },
				needsFullReindex: false,
			});
			const afterLoad = state.getCorpusTokenDf();
			expect(afterLoad).not.toBe(afterRemove);
			expect(afterLoad.get('omega')).toBe(1);
			expect(afterLoad.get('alpha')).toBeUndefined();

			// 4) clear
			state.clear();
			const afterClear = state.getCorpusTokenDf();
			expect(afterClear.size).toBe(0);
		});
	});

	describe('getPathsWithMissingEmbeddings & invalidatePathsForReembed', () => {
		it('임베딩이 누락된 childChunk 경로와 유효 childChunk가 없는 parentChunk 경로를 탐지한다', () => {
			const state = new IndexState();
			state.parentChunks.push(
				makeParent('p1', 'ok.md', 'valid content'),
				makeParent('p2', 'missing-undef.md', 'content'),
				makeParent('p3', 'missing-empty.md', 'content'),
				makeParent('p4', 'orphan-parent.md', 'non-empty text'),
				makeParent('p5', 'blank-parent.md', '   \n\t  '),
			);
			state.childChunks.push(
				makeChild('c1', 'p1', 'ok.md', [0.1, 0.2]),
				makeChild('c2', 'p2', 'missing-undef.md', undefined),
				makeChild('c3', 'p3', 'missing-empty.md', []),
			);

			const missing = state.getPathsWithMissingEmbeddings();
			expect(missing).toEqual(new Set(['missing-undef.md', 'missing-empty.md', 'orphan-parent.md']));
		});

		it('invalidatePathsForReembed는 지정 경로의 메타데이터만 제거한다', () => {
			const state = new IndexState();
			state.indexedPaths = new Set(['a.md', 'b.md']);
			state.fileMtimes = { 'a.md': 100, 'b.md': 200 };
			state.fileHashes = { 'a.md': 11, 'b.md': 22 };

			state.invalidatePathsForReembed(['a.md']);

			expect(state.indexedPaths).toEqual(new Set(['b.md']));
			expect(state.fileMtimes).toEqual({ 'b.md': 200 });
			expect(state.fileHashes).toEqual({ 'b.md': 22 });
			expect(state.indexedFileCount).toBe(1);
		});
	});

	describe('removePaths & getRemovedChildChunks', () => {
		it('경로 제거 시 청크·메타데이터·centroid를 일관되게 정리한다', () => {
			const state = new IndexState();
			state.parentChunks.push(
				makeParent('p1', 'a.md', 'alpha'),
				makeParent('p2', 'b.md', 'beta'),
			);
			state.childChunks.push(
				makeChild('c1', 'p1', 'a.md', [1, 0]),
				makeChild('c2', 'p2', 'b.md', [0, 1]),
			);
			state.indexedPaths = new Set(['a.md', 'b.md']);
			state.fileMtimes = { 'a.md': 10, 'b.md': 20 };
			state.fileHashes = { 'a.md': 1, 'b.md': 2 };
			state.updateDocumentCentroid('a.md', [state.childChunks[0]]);
			state.updateDocumentCentroid('b.md', [state.childChunks[1]]);

			const removedChildren = state.getRemovedChildChunks(new Set(['a.md']));
			expect(removedChildren.map(c => c.id)).toEqual(['c1']);

			state.removePaths(new Set(['a.md']));

			expect(state.parentChunks.map(p => p.path)).toEqual(['b.md']);
			expect(state.childChunks.map(c => c.path)).toEqual(['b.md']);
			expect(state.indexedPaths).toEqual(new Set(['b.md']));
			expect(state.fileMtimes).toEqual({ 'b.md': 20 });
			expect(state.fileHashes).toEqual({ 'b.md': 2 });
			expect(state.documentCentroids.has('a.md')).toBe(false);
			expect(state.documentCentroids.has('b.md')).toBe(true);
			expect(state.indexedFileCount).toBe(1);
		});
	});
});

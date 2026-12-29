import { describe, it, expect } from 'vitest';
import { TFile, type App } from 'obsidian';
import type LuminaPlugin from '../../../../main';
import { detectDuplicateNotes } from '../duplicateDetector';

function makeFile(path: string, size = 200, mtime = 1000): TFile {
	const name = path.split('/').pop() ?? path;
	return Object.assign(new TFile(), {
		path,
		name,
		basename: name.replace(/\.md$/i, ''),
		extension: 'md',
		stat: { ctime: mtime, mtime, size },
	});
}

describe('duplicateDetector', () => {
	it('RAG 인덱싱된 임베딩이 없으면 ragAvailable=false를 반환한다', async () => {
		const app = { vault: { getMarkdownFiles: () => [] } } as unknown as App;
		const plugin = { indexer: null, settings: {} } as unknown as LuminaPlugin;

		const res = await detectDuplicateNotes(app, plugin);
		expect(res).toEqual({ ragAvailable: false, pairs: [], totalPairs: 0 });
	});

	it('코사인 유사도가 임계값 이상인 중복 쌍만 탐지하고 짧은 파일·제외 경로를 걸러낸다', async () => {
		const fileA = makeFile('Notes/a.md', 250, 2000);
		const fileB = makeFile('Notes/b.md', 240, 1500);
		const fileC = makeFile('Notes/c.md', 240, 1000);
		const tinyFile = makeFile('Notes/tiny.md', 20, 1000);
		const excludedFile = makeFile('backups/copy.md', 250, 1000);

		const app = {
			vault: {
				getMarkdownFiles: () => [fileA, fileB, fileC, tinyFile, excludedFile],
			},
			metadataCache: { getFileCache: () => null },
		} as unknown as App;

		const plugin = {
			settings: { connections: { embedding: { mode: 'default' } }, rag: { duplicateThreshold: 0.9 } },
			indexer: {
				indexedChildChunks: [
					{ id: '1', parentId: 'p1', path: 'Notes/a.md', text: '', chunkIndex: 0, embedding: [1, 0, 0] },
					{ id: '2', parentId: 'p2', path: 'Notes/b.md', text: '', chunkIndex: 0, embedding: [0.99, 0.14, 0] },
					{ id: '3', parentId: 'p3', path: 'Notes/c.md', text: '', chunkIndex: 0, embedding: [0, 1, 0] },
					{ id: '4', parentId: 'p4', path: 'Notes/tiny.md', text: '', chunkIndex: 0, embedding: [1, 0, 0] },
					{ id: '5', parentId: 'p5', path: 'backups/copy.md', text: '', chunkIndex: 0, embedding: [1, 0, 0] },
				],
			},
		} as unknown as LuminaPlugin;

		const res = await detectDuplicateNotes(app, plugin, { excludedPaths: ['backups'] });
		expect(res.ragAvailable).toBe(true);
		expect(res.pairs).toHaveLength(1);
		expect(res.pairs[0].pathA).toBe('Notes/a.md');
		expect(res.pairs[0].pathB).toBe('Notes/b.md');
		expect(res.pairs[0].similarity).toBeGreaterThan(0.95);
	});

	it('AbortSignal이 이미 중단된 상태면 쌍 비교 루프를 즉시 건너뛴다', async () => {
		const fileA = makeFile('Notes/a.md', 250);
		const fileB = makeFile('Notes/b.md', 250);
		const app = {
			vault: { getMarkdownFiles: () => [fileA, fileB] },
			metadataCache: { getFileCache: () => null },
		} as unknown as App;
		const plugin = {
			settings: { connections: {}, rag: {} },
			indexer: {
				indexedChildChunks: [
					{ id: '1', parentId: 'p1', path: 'Notes/a.md', text: '', chunkIndex: 0, embedding: [1, 0] },
					{ id: '2', parentId: 'p2', path: 'Notes/b.md', text: '', chunkIndex: 0, embedding: [1, 0] },
				],
			},
		} as unknown as LuminaPlugin;

		const ac = new AbortController();
		ac.abort();
		const res = await detectDuplicateNotes(app, plugin, { signal: ac.signal });
		expect(res.ragAvailable).toBe(true);
		expect(res.pairs).toEqual([]);
	});

	it('childChunks의 embedding이 해제되어 있으면 documentCentroids 캐시로 중복 쌍을 탐지한다', async () => {
		const fileA = makeFile('Notes/a.md', 250, 2000);
		const fileB = makeFile('Notes/b.md', 240, 1500);
		const app = {
			vault: { getMarkdownFiles: () => [fileA, fileB] },
			metadataCache: { getFileCache: () => null },
		} as unknown as App;
		const plugin = {
			settings: { connections: { embedding: { mode: 'default' } }, rag: { duplicateThreshold: 0.9 } },
			indexer: {
				indexedChildChunks: [
					{ id: '1', parentId: 'p1', path: 'Notes/a.md', text: '', chunkIndex: 0 },
					{ id: '2', parentId: 'p2', path: 'Notes/b.md', text: '', chunkIndex: 0 },
				],
				documentCentroids: new Map<string, Float32Array>([
					['Notes/a.md', new Float32Array([1, 0, 0])],
					['Notes/b.md', new Float32Array([0.99, 0.141, 0])],
				]),
			},
		} as unknown as LuminaPlugin;

		const res = await detectDuplicateNotes(app, plugin);
		expect(res.ragAvailable).toBe(true);
		expect(res.pairs).toHaveLength(1);
		expect(res.pairs[0].pathA).toBe('Notes/a.md');
		expect(res.pairs[0].pathB).toBe('Notes/b.md');
	});

	it('documentCentroids가 있더라도 indexedChildChunks에 인라인 embedding이 주입되면 이를 우선 사용한다', async () => {
		const dupAlpha = makeFile('E2E/DupAlpha.md', 250, 2000);
		const dupBeta = makeFile('E2E/DupBeta.md', 240, 1500);
		const other = makeFile('Notes/other.md', 240, 1000);
		const app = {
			vault: { getMarkdownFiles: () => [dupAlpha, dupBeta, other] },
			metadataCache: { getFileCache: () => null },
		} as unknown as App;
		const plugin = {
			settings: { connections: { embedding: { mode: 'default' } }, rag: { duplicateThreshold: 0.9 } },
			indexer: {
				indexedChildChunks: [
					{ id: '1', parentId: 'p1', path: 'E2E/DupAlpha.md', text: '', chunkIndex: 0, embedding: [1, 0, 0, 0] },
					{ id: '2', parentId: 'p2', path: 'E2E/DupBeta.md', text: '', chunkIndex: 0, embedding: [0.99, 0.141067, 0, 0] },
				],
				documentCentroids: new Map<string, Float32Array>([
					['Notes/other.md', new Float32Array([0, 0, 1, 0])],
				]),
			},
		} as unknown as LuminaPlugin;

		const res = await detectDuplicateNotes(app, plugin);
		expect(res.ragAvailable).toBe(true);
		expect(res.pairs).toHaveLength(1);
		expect(res.pairs[0].pathA).toBe('E2E/DupAlpha.md');
		expect(res.pairs[0].pathB).toBe('E2E/DupBeta.md');
	});

	it('documentCentroids에 NaN 또는 Infinity가 포함된 벡터가 있어도 NaN 유사도 쌍을 생성하지 않는다', async () => {
		const fileA = makeFile('Notes/a.md', 250, 3000);
		const fileB = makeFile('Notes/b.md', 240, 2000);
		const fileCorrupt = makeFile('Notes/corrupt.md', 240, 1500);
		const fileInf = makeFile('Notes/inf.md', 240, 1000);
		const app = {
			vault: { getMarkdownFiles: () => [fileA, fileB, fileCorrupt, fileInf] },
			metadataCache: { getFileCache: () => null },
		} as unknown as App;
		const plugin = {
			settings: { connections: { embedding: { mode: 'default' } }, rag: { duplicateThreshold: 0.9 } },
			indexer: {
				indexedChildChunks: [],
				documentCentroids: new Map<string, Float32Array>([
					['Notes/a.md', new Float32Array([1, 0, 0])],
					['Notes/b.md', new Float32Array([0.99, 0.141, 0])],
					['Notes/corrupt.md', new Float32Array([Number.NaN, 0, 0])],
					['Notes/inf.md', new Float32Array([Number.POSITIVE_INFINITY, 0, 0])],
				]),
			},
		} as unknown as LuminaPlugin;

		const res = await detectDuplicateNotes(app, plugin);
		expect(res.ragAvailable).toBe(true);
		expect(res.pairs).toHaveLength(1);
		expect(res.pairs[0].pathA).toBe('Notes/a.md');
		expect(res.pairs[0].pathB).toBe('Notes/b.md');
		expect(Number.isFinite(res.pairs[0].similarity)).toBe(true);
	});

	it('indexedChildChunks에 NaN 임베딩이 포함되어도 정상 청크만 사용해 유한 유사도만 반환한다', async () => {
		const fileA = makeFile('Notes/a.md', 250, 2000);
		const fileB = makeFile('Notes/b.md', 240, 1500);
		const fileBad = makeFile('Notes/bad.md', 240, 1000);
		const app = {
			vault: { getMarkdownFiles: () => [fileA, fileB, fileBad] },
			metadataCache: { getFileCache: () => null },
		} as unknown as App;
		const plugin = {
			settings: { connections: { embedding: { mode: 'default' } }, rag: { duplicateThreshold: 0.9 } },
			indexer: {
				indexedChildChunks: [
					{ id: '1', parentId: 'p1', path: 'Notes/a.md', text: '', chunkIndex: 0, embedding: [Number.NaN, 0] },
					{ id: '2', parentId: 'p1', path: 'Notes/a.md', text: '', chunkIndex: 1, embedding: [1, 0] },
					{ id: '3', parentId: 'p2', path: 'Notes/b.md', text: '', chunkIndex: 0, embedding: [1, 0] },
					{ id: '4', parentId: 'p3', path: 'Notes/bad.md', text: '', chunkIndex: 0, embedding: [Number.NaN, Number.NaN] },
				],
			},
		} as unknown as LuminaPlugin;

		const res = await detectDuplicateNotes(app, plugin);
		expect(res.ragAvailable).toBe(true);
		expect(res.pairs).toHaveLength(1);
		expect(res.totalPairs).toBe(1);
		expect(res.pairs[0].pathA).toBe('Notes/a.md');
		expect(res.pairs[0].pathB).toBe('Notes/b.md');
		expect(res.pairs[0].similarity).toBeCloseTo(1, 5);
	});

	it('고유 중복 쌍이 100개를 초과하면 pairs는 상위 100건만 반환하고 totalPairs에는 실제 전체 개수를 유지한다', async () => {
		const clusterCount = 120;
		const files: TFile[] = [];
		const centroids = new Map<string, Float32Array>();

		for (let k = 0; k < clusterCount; k++) {
			const vec = new Float32Array(clusterCount);
			vec[k] = 1;
			const pathA = `Notes/c${String(k).padStart(3, '0')}-a.md`;
			const pathB = `Notes/c${String(k).padStart(3, '0')}-b.md`;
			files.push(makeFile(pathA, 250, 2000), makeFile(pathB, 240, 1500));
			centroids.set(pathA, vec);
			centroids.set(pathB, vec);
		}

		const app = {
			vault: { getMarkdownFiles: () => files },
			metadataCache: { getFileCache: () => null },
		} as unknown as App;
		const plugin = {
			settings: { connections: { embedding: { mode: 'default' } }, rag: { duplicateThreshold: 0.9 } },
			indexer: {
				indexedChildChunks: [],
				documentCentroids: centroids,
			},
		} as unknown as LuminaPlugin;

		const res = await detectDuplicateNotes(app, plugin);
		expect(res.ragAvailable).toBe(true);
		expect(res.pairs).toHaveLength(100);
		expect(res.totalPairs).toBe(120);
	});
});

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
		expect(res).toEqual({ ragAvailable: false, pairs: [] });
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
});

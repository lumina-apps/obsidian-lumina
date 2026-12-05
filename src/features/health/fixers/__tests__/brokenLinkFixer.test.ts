import { describe, it, expect, vi, beforeEach } from 'vitest';
import { TFile, type App } from 'obsidian';
import type LuminaPlugin from '../../../../main';
import { getBatchState, resetBatchStore } from '../../../../core/store/batchStore';
import { restoreBatchSnapshots } from '../../../../core/vault/snapshotRollback';
import {
	applyBrokenLinkFixes,
	findRagCandidatesForBrokenLink,
	previewBrokenLinkFixes,
} from '../brokenLinkFixer';

function makeFile(path: string): TFile {
	const name = path.split('/').pop() ?? path;
	return Object.assign(new TFile(), {
		path,
		name,
		basename: name.replace(/\.md$/i, ''),
		extension: 'md',
		stat: { ctime: 0, mtime: 0, size: 100 },
	});
}

describe('brokenLinkFixer', () => {
	beforeEach(() => {
		resetBatchStore();
	});

	it('on-demand RAG 후보 조회 시 풀텍스트·벡터 검색 결과를 병합하고 embed 실패 시에도 폴백한다', async () => {
		const fTarget = makeFile('Notes/Vector Search Guide.md');
		const fLocal = makeFile('Notes/Search Basics.md');
		const fileMap: Record<string, TFile> = {
			[fTarget.path]: fTarget,
			[fLocal.path]: fLocal,
		};

		const app = {
			vault: {
				getAbstractFileByPath: (p: string) => fileMap[p] ?? null,
			},
		} as unknown as App;

		const plugin = {
			indexer: {
				indexedParentChunks: [{ id: 'p1', path: fTarget.path, text: 'vector search' }],
				oramaDb: {
					searchFulltext: vi.fn(async () => [{ id: 'c1', parentId: 'p1' }]),
					search: vi.fn(async () => []),
				},
				embed: vi.fn(async () => {
					throw new Error('offline');
				}),
			},
		} as unknown as LuminaPlugin;

		const cands = await findRagCandidatesForBrokenLink(app, plugin, {
			targetLink: 'Vector Serch',
			sourcePaths: ['Notes/index.md'],
			count: 1,
			candidates: [
				{
					path: fLocal.path,
					basename: 'Search Basics',
					score: 0.6,
					reason: 'fuzzy-name',
				},
			],
		});

		expect(cands.map((c) => c.path)).toContain(fTarget.path);
		expect(cands[0].reason).toBe('rag');
	});

	it('동일 소스 파일의 여러 깨진 링크를 합산 미리보기하고 적용 후 롤백 복원을 지원한다', async () => {
		const srcFile = makeFile('Notes/index.md');
		const targetA = makeFile('Notes/Alpha.md');
		const targetB = makeFile('Notes/Beta.md');

		const fileMap: Record<string, TFile> = {
			[srcFile.path]: srcFile,
			[targetA.path]: targetA,
			[targetB.path]: targetB,
		};
		const original = 'See [[Alfa]] and [[Bta#Section]].\n';
		const contents: Record<string, string> = {
			[srcFile.path]: original,
		};

		const app = {
			vault: {
				getMarkdownFiles: () => [srcFile, targetA, targetB],
				getAbstractFileByPath: (p: string) => fileMap[p] ?? null,
				read: vi.fn(async (f: TFile) => contents[f.path] ?? ''),
				modify: vi.fn(async (f: TFile, next: string) => {
					contents[f.path] = next;
				}),
			},
		} as unknown as App;

		const previews = await previewBrokenLinkFixes(app, [
			{ targetLink: 'Alfa', sourcePaths: [srcFile.path], replacementPath: targetA.path },
			{ targetLink: 'Bta', sourcePaths: [srcFile.path], replacementPath: targetB.path },
		]);

		expect(previews).toHaveLength(1);
		expect(previews[0].afterContent).toBe('See [[Alpha]] and [[Beta#Section]].\n');

		const applied = await applyBrokenLinkFixes(app, previews, 'Fixed 1 file');
		expect(applied.modifiedCount).toBe(1);
		expect(contents[srcFile.path]).toBe('See [[Alpha]] and [[Beta#Section]].\n');

		const hist = getBatchState().history;
		expect(hist).toHaveLength(1);
		expect(hist[0].source).toBe('health');

		const restored = await restoreBatchSnapshots(app, hist[0].snapshots, new Set(), vi.fn());
		expect(restored).toBe(1);
		expect(contents[srcFile.path]).toBe(original);
	});
});

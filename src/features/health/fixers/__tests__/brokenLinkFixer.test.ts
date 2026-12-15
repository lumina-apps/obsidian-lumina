import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { TFile, type App } from 'obsidian';
import type LuminaPlugin from '../../../../main';
import { getBatchState, resetBatchStore } from '../../../../core/store/batchStore';
import {
	resetEntitlementState,
	setEntitlementState,
} from '../../../../core/store/entitlementStore';
import { restoreBatchSnapshots } from '../../../../core/vault/snapshotRollback';
import { t } from '../../../../shared/locales/helpers';
import {
	applyBrokenLinkFixes,
	applySingleBrokenLinkFix,
	findRagCandidatesForBrokenLink,
	findRagCandidatesForBrokenLinksBatch,
	HealthPreviewStaleError,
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
		resetEntitlementState();
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['vault-health']),
		});
	});

	afterEach(() => {
		resetEntitlementState();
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

	it('findRagCandidatesForBrokenLinksBatch: 배치 임베딩·진행률 보고 및 AbortSignal 중단을 지원한다', async () => {
		const fA = makeFile('Notes/Alpha.md');
		const fB = makeFile('Notes/Beta.md');
		const fC = makeFile('Notes/Gamma.md');
		const fileMap: Record<string, TFile> = {
			[fA.path]: fA,
			[fB.path]: fB,
			[fC.path]: fC,
		};

		const app = {
			vault: {
				getAbstractFileByPath: (p: string) => fileMap[p] ?? null,
			},
		} as unknown as App;

		const embedMock = vi.fn(async (queries: string[]) =>
			queries.map((q) => (q.includes('Alpha') ? [1, 0] : q.includes('Beta') ? [0, 1] : [0.5, 0.5])),
		);
		const searchMock = vi.fn(async (vec: number[]) => {
			if (vec[0] === 1) return [{ score: 0.92, activeDocument: { path: fA.path } }];
			if (vec[1] === 1) return [{ score: 0.88, activeDocument: { path: fB.path } }];
			return [{ score: 0.81, activeDocument: { path: fC.path } }];
		});

		const plugin = {
			indexer: {
				indexedParentChunks: [],
				oramaDb: {
					searchFulltext: vi.fn(async () => []),
					search: searchMock,
				},
				embed: embedMock,
			},
		} as unknown as LuminaPlugin;

		const issues = [
			{ targetLink: 'Alpha', sourcePaths: ['Notes/x.md'], count: 1, candidates: [] },
			{ targetLink: 'Beta', sourcePaths: ['Notes/x.md'], count: 1, candidates: [] },
			{ targetLink: 'Gamma', sourcePaths: ['Notes/x.md'], count: 1, candidates: [] },
		];

		const progressCalls: Array<[number, number]> = [];
		const batchRes = await findRagCandidatesForBrokenLinksBatch(app, plugin, issues, {
			batchSize: 2,
			onProgress: (completed, total) => progressCalls.push([completed, total]),
		});

		expect(embedMock).toHaveBeenCalledTimes(2);
		expect(embedMock).toHaveBeenNthCalledWith(1, ['Alpha', 'Beta'], undefined);
		expect(embedMock).toHaveBeenNthCalledWith(2, ['Gamma'], undefined);
		expect(progressCalls).toEqual([
			[1, 3],
			[2, 3],
			[3, 3],
		]);
		expect(batchRes['Alpha']?.[0]?.path).toBe(fA.path);
		expect(batchRes['Beta']?.[0]?.path).toBe(fB.path);
		expect(batchRes['Gamma']?.[0]?.path).toBe(fC.path);

		// AbortSignal 중단 시 AbortError 발생 및 후속 배치 호출 안 함
		embedMock.mockClear();
		const controller = new AbortController();
		controller.abort();
		await expect(
			findRagCandidatesForBrokenLinksBatch(app, plugin, issues, {
				batchSize: 2,
				signal: controller.signal,
			}),
		).rejects.toMatchObject({ name: 'AbortError' });
		expect(embedMock).not.toHaveBeenCalled();
	});

	it('무료(Free) 상태에서는 previewBrokenLinkFixes만 허용되고 RAG 매칭/일괄 적용은 차단된다', async () => {
		resetEntitlementState();
		const app = { vault: { getAbstractFileByPath: () => null } } as unknown as App;
		const plugin = {} as unknown as LuminaPlugin;
		const issue = { targetLink: 'Alpha', sourcePaths: ['Notes/x.md'], count: 1, candidates: [] };

		await expect(previewBrokenLinkFixes(app, [])).resolves.toEqual([]);
		await expect(findRagCandidatesForBrokenLink(app, plugin, issue)).rejects.toThrow(
			t('vaultHealth.proLockedReason'),
		);
		await expect(findRagCandidatesForBrokenLinksBatch(app, plugin, [issue])).rejects.toThrow(
			t('vaultHealth.proLockedReason'),
		);
		await expect(applyBrokenLinkFixes(app, [], 'Fix')).rejects.toThrow(
			t('vaultHealth.proLockedReason'),
		);
	});

	it('미리보기 이후 원문이 외부에서 수정되면 HealthPreviewStaleError로 중단하고 modify와 히스토리 저장을 수행하지 않는다', async () => {
		const srcFile = makeFile('Notes/source.md');
		const targetFile = makeFile('Notes/Alpha.md');
		const fileMap: Record<string, TFile> = {
			[srcFile.path]: srcFile,
			[targetFile.path]: targetFile,
		};
		let currentSourceContent = 'See [[Alfa]].\n';
		const modifyMock = vi.fn(async (_f: TFile, next: string) => {
			currentSourceContent = next;
		});

		const app = {
			vault: {
				getMarkdownFiles: () => [srcFile, targetFile],
				getAbstractFileByPath: (p: string) => fileMap[p] ?? null,
				read: vi.fn(async (f: TFile) =>
					f.path === srcFile.path ? currentSourceContent : '',
				),
				modify: modifyMock,
			},
		} as unknown as App;

		const previews = await previewBrokenLinkFixes(app, [
			{ targetLink: 'Alfa', sourcePaths: [srcFile.path], replacementPath: targetFile.path },
		]);
		expect(previews).toHaveLength(1);

		// 적용 직전 사용자가 파일을 직접 수정
		currentSourceContent = 'See [[Alfa]] and my new notes.\n';

		await expect(applyBrokenLinkFixes(app, previews, 'Fix')).rejects.toBeInstanceOf(
			HealthPreviewStaleError,
		);
		expect(modifyMock).not.toHaveBeenCalled();
		expect(getBatchState().history).toHaveLength(0);
		expect(currentSourceContent).toBe('See [[Alfa]] and my new notes.\n');
	});

	it('applySingleBrokenLinkFix는 무료 상태에서 단일 targetLink 수정과 롤백 히스토리를 허용하고 복수 타겟 우회 호출은 Pro 차단한다', async () => {
		resetEntitlementState();
		const srcFile = makeFile('Notes/source.md');
		const targetFile = makeFile('Notes/Alpha.md');
		const fileMap: Record<string, TFile> = {
			[srcFile.path]: srcFile,
			[targetFile.path]: targetFile,
		};
		let sourceContent = 'See [[Alfa]] and [[Bta]].\n';

		const app = {
			vault: {
				getMarkdownFiles: () => [srcFile, targetFile],
				getAbstractFileByPath: (p: string) => fileMap[p] ?? null,
				read: vi.fn(async () => sourceContent),
				modify: vi.fn(async (_f: TFile, next: string) => {
					sourceContent = next;
				}),
			},
		} as unknown as App;

		// 1) 단일 targetLink 미리보기는 무료 상태에서 수정 적용 + 스냅샷 기록 성공
		const singlePreviews = await previewBrokenLinkFixes(app, [
			{ targetLink: 'Alfa', sourcePaths: [srcFile.path], replacementPath: targetFile.path },
		]);
		const res = await applySingleBrokenLinkFix(app, 'Alfa', singlePreviews, 'Fix single [[Alfa]]');
		expect(res.modifiedCount).toBe(1);
		expect(sourceContent).toBe('See [[Alpha]] and [[Bta]].\n');
		expect(getBatchState().history).toHaveLength(1);

		// 2) 복수 targetLink가 섞인 미리보기를 단건 API로 우회 호출하면 Pro 차단
		const multiPreviews = await previewBrokenLinkFixes(app, [
			{ targetLink: 'Alfa', sourcePaths: [srcFile.path], replacementPath: targetFile.path },
			{ targetLink: 'Bta', sourcePaths: [srcFile.path], replacementPath: targetFile.path },
		]);
		await expect(
			applySingleBrokenLinkFix(app, 'Alfa', multiPreviews, 'Bypass'),
		).rejects.toThrow(t('vaultHealth.proLockedReason'));
	});
});

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { TFile, type App } from 'obsidian';
import {
	addBatchHistoryEntry,
	getBatchState,
	resetBatchStore,
} from '../store/batchStore';
import {
	resetEntitlementState,
	setEntitlementState,
	setReleasedFeatures,
} from '../store/entitlementStore';
import { restoreBatchSnapshots, rollbackHistoryEntryById } from './snapshotRollback';

function makeFile(path: string): TFile {
	const name = path.split('/').pop() ?? path;
	return Object.assign(new TFile(), {
		path,
		name,
		basename: name.replace(/\.md$/i, ''),
		extension: 'md',
		stat: { ctime: 0, mtime: 0, size: 50 },
	});
}

describe('snapshotRollback', () => {
	beforeEach(() => {
		resetBatchStore();
		resetEntitlementState();
	});

	afterEach(() => {
		resetBatchStore();
		resetEntitlementState();
		vi.restoreAllMocks();
	});

	it('created=true 스냅샷은 롤백 시 휴지통으로 제거하고 역순 복원을 수행한다', async () => {
		const noteA = makeFile('Notes/a.md');
		const createdReport = makeFile('Reports/weekly.md');
		const fileMap: Record<string, TFile> = {
			'Notes/a.md': noteA,
			'Reports/weekly.md': createdReport,
		};
		const contents: Record<string, string> = {
			'Notes/a.md': 'modified content',
			'Reports/weekly.md': 'report content',
		};
		const callOrder: string[] = [];

		const mockApp = {
			vault: {
				getAbstractFileByPath: (p: string) => fileMap[p] ?? null,
				read: vi.fn(async (f: TFile) => contents[f.path] ?? ''),
				modify: vi.fn(async (f: TFile, next: string) => {
					callOrder.push(`modify:${f.path}`);
					contents[f.path] = next;
				}),
				create: vi.fn(async (p: string, body: string) => {
					const created = makeFile(p);
					fileMap[p] = created;
					contents[p] = body;
					return created;
				}),
				getFolderByPath: () => ({}),
			},
			fileManager: {
				trashFile: vi.fn(async (f: TFile) => {
					callOrder.push(`trash:${f.path}`);
					delete fileMap[f.path];
				}),
				renameFile: vi.fn(),
			},
		} as unknown as App;

		const restored = await restoreBatchSnapshots(
			mockApp,
			[
				{ path: 'Notes/a.md', originalRawContent: 'original content' },
				{ path: 'Reports/weekly.md', originalRawContent: '', created: true },
			],
			new Set(),
			vi.fn(),
		);

		expect(restored).toBe(2);
		expect(fileMap['Reports/weekly.md']).toBeUndefined();
		expect(contents['Notes/a.md']).toBe('original content');
		expect(callOrder).toEqual(['trash:Reports/weekly.md', 'modify:Notes/a.md']);
	});

	it('rollbackHistoryEntryById는 vault-health 권한으로도 히스토리 롤백을 실행한다', async () => {
		setReleasedFeatures([]);
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['vault-health']),
		});

		const note = makeFile('Notes/fix.md');
		let content = 'after';
		const mockApp = {
			vault: {
				getAbstractFileByPath: (p: string) => (p === 'Notes/fix.md' ? note : null),
				read: vi.fn(async () => content),
				modify: vi.fn(async (_f: TFile, next: string) => {
					content = next;
				}),
			},
			fileManager: {
				trashFile: vi.fn(),
				renameFile: vi.fn(),
			},
		} as unknown as App;

		addBatchHistoryEntry({
			id: 'health-1',
			timestamp: Date.now(),
			recipeId: 'autolink',
			appliedCount: 1,
			rolledBack: false,
			source: 'health',
			actionLabel: 'Fixed 1 item',
			snapshots: [{ path: 'Notes/fix.md', originalRawContent: 'before' }],
		});

		const count = await rollbackHistoryEntryById(mockApp, 'health-1');
		expect(count).toBe(1);
		expect(content).toBe('before');
		expect(getBatchState().history[0].rolledBack).toBe(true);
	});

	it('skipLinkUpdateOnRollback=true 스냅샷은 롤백 시 vault.rename을 사용하고 기본값은 fileManager.renameFile을 사용한다', async () => {
		const movedFile1 = makeFile('Archive/one.md');
		const movedFile2 = makeFile('Archive/two.md');
		const fileMap: Record<string, TFile> = {
			'Archive/one.md': movedFile1,
			'Archive/two.md': movedFile2,
		};
		const contents: Record<string, string> = {
			'Archive/one.md': 'body 1',
			'Archive/two.md': 'body 2',
		};

		const vaultRename = vi.fn(async (f: TFile, nextPath: string) => {
			const oldPath = f.path;
			delete fileMap[oldPath];
			f.path = nextPath;
			fileMap[nextPath] = f;
			contents[nextPath] = contents[oldPath];
			delete contents[oldPath];
		});
		const fmRename = vi.fn(async (f: TFile, nextPath: string) => {
			const oldPath = f.path;
			delete fileMap[oldPath];
			f.path = nextPath;
			fileMap[nextPath] = f;
			contents[nextPath] = contents[oldPath];
			delete contents[oldPath];
		});

		const mockApp = {
			vault: {
				getAbstractFileByPath: (p: string) => fileMap[p] ?? null,
				getFolderByPath: () => ({}),
				createFolder: vi.fn(async () => undefined),
				read: vi.fn(async (f: TFile) => contents[f.path] ?? ''),
				modify: vi.fn(),
				rename: vaultRename,
			},
			fileManager: {
				renameFile: fmRename,
				trashFile: vi.fn(),
			},
		} as unknown as App;

		const restored = await restoreBatchSnapshots(
			mockApp,
			[
				{
					path: 'Notes/one.md',
					originalRawContent: 'body 1',
					movedFromPath: 'Notes/one.md',
					movedToPath: 'Archive/one.md',
					skipLinkUpdateOnRollback: true,
				},
				{
					path: 'Notes/two.md',
					originalRawContent: 'body 2',
					movedFromPath: 'Notes/two.md',
					movedToPath: 'Archive/two.md',
				},
			],
			new Set(),
			vi.fn(),
		);

		expect(restored).toBe(2);
		expect(vaultRename).toHaveBeenCalledTimes(1);
		expect(vaultRename).toHaveBeenCalledWith(movedFile1, 'Notes/one.md');
		expect(fmRename).toHaveBeenCalledTimes(1);
		expect(fmRename).toHaveBeenCalledWith(movedFile2, 'Notes/two.md');
	});

	it('충돌 등으로 0건 복원된 경우 rolledBack=false로 유지하고 복원 성공 시 appliedMoveToPath를 초기화한다', async () => {
		const mockAppMissing = {
			vault: {
				getAbstractFileByPath: () => null,
				read: vi.fn(),
				modify: vi.fn(),
			},
			fileManager: {
				trashFile: vi.fn(),
				renameFile: vi.fn(),
			},
		} as unknown as App;

		addBatchHistoryEntry({
			id: 'zero-1',
			timestamp: Date.now(),
			recipeId: 'frontmatter',
			appliedCount: 1,
			rolledBack: false,
			snapshots: [{ path: 'Missing/a.md', originalRawContent: 'orig' }],
		});

		const zeroRestored = await rollbackHistoryEntryById(mockAppMissing, 'zero-1');
		expect(zeroRestored).toBe(0);
		expect(getBatchState().history[0].rolledBack).toBe(false);

		// 복원 성공 시 큐 항목의 appliedMoveToPath도 함께 초기화
		const movedFile = makeFile('Archive/a (1).md');
		const fileMap: Record<string, TFile> = { 'Archive/a (1).md': movedFile };
		const mockAppMove = {
			vault: {
				getAbstractFileByPath: (p: string) => fileMap[p] ?? null,
				getFolderByPath: () => ({}),
				createFolder: vi.fn(async () => undefined),
				read: vi.fn(async () => 'orig'),
				modify: vi.fn(async () => undefined),
			},
			fileManager: {
				trashFile: vi.fn(),
				renameFile: vi.fn(async (f: TFile, next: string) => {
					delete fileMap[f.path];
					f.path = next;
					fileMap[next] = f;
				}),
			},
		} as unknown as App;

		const { setBatchQueue } = await import('../store/batchStore');
		setBatchQueue([
			{
				path: 'Notes/a.md',
				basename: 'a',
				status: 'applied',
				selected: false,
				appliedMoveToPath: 'Archive/a (1).md',
			},
		]);
		addBatchHistoryEntry({
			id: 'move-1',
			timestamp: Date.now(),
			recipeId: 'folder-move',
			appliedCount: 1,
			rolledBack: false,
			snapshots: [
				{
					path: 'Notes/a.md',
					originalRawContent: 'orig',
					movedFromPath: 'Notes/a.md',
					movedToPath: 'Archive/a (1).md',
				},
			],
		});

		const moveRestored = await rollbackHistoryEntryById(mockAppMove, 'move-1');
		expect(moveRestored).toBe(1);
		expect(getBatchState().queue[0].status).toBe('staged');
		expect(getBatchState().queue[0].appliedMoveToPath).toBeUndefined();
	});

	it('동일 historyId에 대해 동시 롤백 호출 시 1회만 복원이 실행된다', async () => {
		const note = makeFile('Notes/dup-rollback.md');
		let releaseModify!: () => void;
		const modifySpy = vi.fn(
			() =>
				new Promise<void>((resolve) => {
					releaseModify = resolve;
				}),
		);
		const mockApp = {
			vault: {
				getAbstractFileByPath: (p: string) => (p === note.path ? note : null),
				read: vi.fn(async () => 'after'),
				modify: modifySpy,
			},
			fileManager: {
				trashFile: vi.fn(),
				renameFile: vi.fn(),
			},
		} as unknown as App;

		addBatchHistoryEntry({
			id: 'concurrent-1',
			timestamp: Date.now(),
			recipeId: 'autolink',
			appliedCount: 1,
			rolledBack: false,
			snapshots: [{ path: note.path, originalRawContent: 'before' }],
		});

		const p1 = rollbackHistoryEntryById(mockApp, 'concurrent-1');
		const p2 = rollbackHistoryEntryById(mockApp, 'concurrent-1');
		await Promise.resolve();
		releaseModify();
		const [r1, r2] = await Promise.all([p1, p2]);

		expect(r1).toBe(1);
		expect(r2).toBe(0);
		expect(modifySpy).toHaveBeenCalledTimes(1);
	});
});

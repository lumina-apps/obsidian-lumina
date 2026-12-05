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
});

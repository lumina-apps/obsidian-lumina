import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TFile, type App } from 'obsidian';
import type LuminaPlugin from '../../../../main';
import { createProvider } from '../../../../core/llm-providers';
import { DEFAULT_SETTINGS } from '../../../../core/settings/defaultSettings';
import { getBatchState, resetBatchStore } from '../../../../core/store/batchStore';
import {
	resetEntitlementState,
	setEntitlementState,
} from '../../../../core/store/entitlementStore';
import { restoreBatchSnapshots } from '../../../../core/vault/snapshotRollback';
import { t } from '../../../../shared/locales/helpers';
import type { HealthScanReport } from '../../../../shared/types/health.types';
import {
	DEFAULT_GARDENER_REPORT_FOLDER,
	moveStaleInboxNotes,
	proposeWeeklyGardenerReport,
	saveWeeklyGardenerReport,
} from '../gardenerReportService';

vi.mock('../../../../core/llm-providers', () => ({
	createProvider: vi.fn(),
}));

function makeFile(path: string, mtime = 1000): TFile {
	const name = path.split('/').pop() ?? path;
	return Object.assign(new TFile(), {
		path,
		name,
		basename: name.replace(/\.md$/i, ''),
		extension: 'md',
		stat: { ctime: mtime, mtime, size: 200 },
	});
}

function createTestReport(stalePath: string, inboxPath: string): HealthScanReport {
	return {
		scannedAt: Date.now(),
		totalMarkdown: 40,
		score: 76,
		totalIssues: 5,
		ragAvailable: true,
		duplicates: [],
		orphans: [],
		brokenLinks: [],
		tagFragments: [],
		missingFrontmatter: [],
		staleTasks: [
			{
				path: stalePath,
				basename: 'Project Plan',
				folder: 'Projects',
				pendingTaskCount: 2,
				taskLines: [2, 3],
				isInboxNote: false,
				mtime: 1000,
				ageDays: 45,
			},
			{
				path: inboxPath,
				basename: 'Quick Idea',
				folder: 'Inbox',
				pendingTaskCount: 0,
				taskLines: [],
				isInboxNote: true,
				mtime: 1000,
				ageDays: 38,
			},
		],
		breakdown: {
			duplicates: { count: 0, penalty: 0, maxPenalty: 25 },
			orphans: { count: 1, penalty: 2, maxPenalty: 20 },
			brokenLinks: { count: 0, penalty: 0, maxPenalty: 20 },
			tagHygiene: { count: 0, penalty: 0, maxPenalty: 15 },
			staleTasks: { count: 2, penalty: 6, maxPenalty: 20 },
		},
	};
}

function createPluginWithProvider(app: App, responseContent: string): LuminaPlugin {
	const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as typeof DEFAULT_SETTINGS;
	settings.connections.providers = [
		{
			id: 'p1',
			type: 'openai',
			credential: 'sk-test',
			baseUrl: '',
			isVerified: true,
			availableModels: ['gpt-4o-mini'],
		},
	];
	settings.connections.taskProviderId = 'p1';
	settings.connections.taskModelId = 'gpt-4o-mini';

	const mockChat = vi.fn().mockResolvedValue({
		content: responseContent,
		usage: { totalTokens: 210 },
	});
	vi.mocked(createProvider).mockReturnValue({ chat: mockChat } as never);

	return { app, settings } as unknown as LuminaPlugin;
}

describe('gardenerReportService', () => {
	beforeEach(() => {
		resetBatchStore();
		resetEntitlementState();
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['vault-health']),
		});
		vi.clearAllMocks();
	});

	afterEach(() => {
		resetEntitlementState();
	});

	it('proposeWeeklyGardenerReport: 방치 할 일 줄을 읽어 AI 리포트 초안과 생성 Diff를 만든다', async () => {
		const staleFile = makeFile('Projects/Project Plan.md');
		const inboxFile = makeFile('Inbox/Quick Idea.md');
		const contents: Record<string, string> = {
			[staleFile.path]: '# Project Plan\n- [ ] Write specs\n- [ ] Review PR',
			[inboxFile.path]: '# Quick Idea\nUnprocessed thought',
		};
		const fileMap: Record<string, TFile> = {
			[staleFile.path]: staleFile,
			[inboxFile.path]: inboxFile,
		};

		const app = {
			vault: {
				configDir: '.obsidian',
				getAbstractFileByPath: (p: string) => fileMap[p] ?? null,
				read: vi.fn(async (f: TFile) => contents[f.path] ?? ''),
			},
		} as unknown as App;

		const plugin = createPluginWithProvider(
			app,
			'```markdown\n# Weekly Gardener Report\n- [[Projects/Project Plan]]\n- [[Inbox/Quick Idea]]\n```',
		);

		const report = createTestReport(staleFile.path, inboxFile.path);
		const proposal = await proposeWeeklyGardenerReport(app, plugin, { report });

		expect(proposal.folder).toBe(DEFAULT_GARDENER_REPORT_FOLDER);
		expect(proposal.targetPath).toMatch(/^Reports\/Gardener\/Gardener Report \d{4}-\d{2}-\d{2}\.md$/);
		expect(proposal.content).toBe('# Weekly Gardener Report\n- [[Projects/Project Plan]]\n- [[Inbox/Quick Idea]]');
		expect(proposal.diffLines.some((l) => l.type === 'added')).toBe(true);
		expect(proposal.tokensUsed).toBe(210);
		expect(proposal.taskSummaryCount).toBe(2);
		expect(proposal.inboxSummaryCount).toBe(1);
	});

	it('saveWeeklyGardenerReport: 리포트 노트를 생성하고 히스토리 롤백 시 휴지통으로 삭제한다', async () => {
		const fileMap: Record<string, TFile> = {};
		const contents: Record<string, string> = {};
		const trashedPaths: string[] = [];

		const app = {
			vault: {
				configDir: '.obsidian',
				getAbstractFileByPath: (p: string) => fileMap[p] ?? null,
				createFolder: vi.fn(async () => undefined),
				create: vi.fn(async (p: string, body: string) => {
					const created = makeFile(p);
					fileMap[p] = created;
					contents[p] = body;
					return created;
				}),
			},
			fileManager: {
				trashFile: vi.fn(async (f: TFile) => {
					trashedPaths.push(f.path);
					delete fileMap[f.path];
					delete contents[f.path];
				}),
			},
		} as unknown as App;

		const proposal = {
			targetPath: 'Reports/Gardener/Gardener Report 2026-12-05.md',
			folder: 'Reports/Gardener',
			content: '# Weekly Report\nDone.',
			diffLines: [{ type: 'added' as const, text: '# Weekly Report' }],
			tokensUsed: 100,
			taskSummaryCount: 1,
			inboxSummaryCount: 1,
		};

		const saved = await saveWeeklyGardenerReport(app, proposal, {
			actionLabel: 'Weekly Report Saved',
		});
		expect(saved.savedPath).toBe('Reports/Gardener/Gardener Report 2026-12-05.md');
		expect(fileMap[saved.savedPath]).toBeDefined();

		const history = getBatchState().history;
		expect(history).toHaveLength(1);
		expect(history[0].source).toBe('health');
		expect(history[0].snapshots[0].created).toBe(true);

		const restoredCount = await restoreBatchSnapshots(
			app,
			history[0].snapshots,
			new Set(),
			() => undefined,
		);
		expect(restoredCount).toBe(1);
		expect(trashedPaths).toEqual([saved.savedPath]);
		expect(fileMap[saved.savedPath]).toBeUndefined();
	});

	it('saveWeeklyGardenerReport & moveStaleInboxNotes: .obsidian 및 경로 순회 대상은 차단한다', async () => {
		const app = {
			vault: {
				configDir: '.obsidian',
				getAbstractFileByPath: () => null,
			},
		} as unknown as App;

		await expect(
			saveWeeklyGardenerReport(app, {
				targetPath: '.obsidian/report.md',
				folder: '.obsidian/reports',
				content: 'blocked',
				diffLines: [],
				tokensUsed: 0,
				taskSummaryCount: 0,
				inboxSummaryCount: 0,
			}),
		).rejects.toThrow();

		await expect(
			moveStaleInboxNotes(app, ['Inbox/a.md'], '../outside'),
		).rejects.toThrow();
	});

	it('moveStaleInboxNotes: 방치 인박스 노트를 안전 이동하고 히스토리 롤백 시 본문 손실 없이 복원한다', async () => {
		const noteA = makeFile('Inbox/NoteA.md');
		const alreadyMoved = makeFile('Archive/Inbox/NoteB.md');
		const fileMap: Record<string, TFile> = {
			[noteA.path]: noteA,
			[alreadyMoved.path]: alreadyMoved,
		};
		const contents: Record<string, string> = {
			[noteA.path]: 'Content of Note A',
			[alreadyMoved.path]: 'Already archived',
		};

		const app = {
			vault: {
				configDir: '.obsidian',
				getAbstractFileByPath: (p: string) => fileMap[p] ?? null,
				createFolder: vi.fn(async () => undefined),
				read: vi.fn(async (f: TFile) => contents[f.path] ?? ''),
				modify: vi.fn(async (f: TFile, next: string) => {
					contents[f.path] = next;
				}),
			},
			fileManager: {
				renameFile: vi.fn(async (f: TFile, newPath: string) => {
					const oldPath = f.path;
					delete fileMap[oldPath];
					const body = contents[oldPath];
					delete contents[oldPath];
					f.path = newPath;
					f.name = newPath.split('/').pop() ?? newPath;
					f.basename = f.name.replace(/\.md$/i, '');
					fileMap[newPath] = f;
					contents[newPath] = body;
				}),
			},
		} as unknown as App;

		const res = await moveStaleInboxNotes(
			app,
			[noteA.path, alreadyMoved.path, 'Inbox/Missing.md'],
			'Archive/Inbox',
			{ actionLabel: 'Move inbox batch' },
		);

		expect(res.movedCount).toBe(1);
		expect(res.skippedCount).toBe(2);
		expect(res.movedPaths).toEqual([
			{ from: 'Inbox/NoteA.md', to: 'Archive/Inbox/NoteA.md' },
		]);
		expect(fileMap['Archive/Inbox/NoteA.md']).toBeDefined();
		expect(contents['Archive/Inbox/NoteA.md']).toBe('Content of Note A');

		const history = getBatchState().history;
		expect(history).toHaveLength(1);
		expect(history[0].source).toBe('health');
		expect(history[0].recipeId).toBe('folder-move');
		expect(history[0].snapshots[0].originalRawContent).toBe('Content of Note A');

		const restored = await restoreBatchSnapshots(
			app,
			history[0].snapshots,
			new Set(),
			() => undefined,
		);
		expect(restored).toBe(1);
		expect(fileMap['Inbox/NoteA.md']).toBeDefined();
		expect(fileMap['Archive/Inbox/NoteA.md']).toBeUndefined();
		expect(contents['Inbox/NoteA.md']).toBe('Content of Note A');
	});

	it('proposeWeeklyGardenerReport는 로컬 자정 직후에도 UTC 전날이 아닌 로컬 날짜를 사용한다', async () => {
		const localMidnightAfter = new Date(2026, 11, 6, 0, 15, 0);
		const expectedLocalDate = [
			localMidnightAfter.getFullYear(),
			String(localMidnightAfter.getMonth() + 1).padStart(2, '0'),
			String(localMidnightAfter.getDate()).padStart(2, '0'),
		].join('-');

		vi.useFakeTimers();
		try {
			vi.setSystemTime(localMidnightAfter);
			const app = {
				vault: {
					configDir: '.obsidian',
					getAbstractFileByPath: () => null,
				},
			} as unknown as App;

			const plugin = createPluginWithProvider(app, '# Gardener Report');
			const proposal = await proposeWeeklyGardenerReport(app, plugin, { report: null });

			expect(proposal.targetPath).toBe(
				`Reports/Gardener/Gardener Report ${expectedLocalDate}.md`,
			);
		} finally {
			vi.useRealTimers();
		}
	});

	it('moveStaleInboxNotes: 일부 스킵 시 함수형 actionLabel에 실제 이동 건수를 전달하고 0건 이동 시 히스토리를 남기지 않는다', async () => {
		const noteA = makeFile('Inbox/NoteA.md');
		const alreadyMoved = makeFile('Archive/Inbox/NoteB.md');
		const fileMap: Record<string, TFile> = {
			[noteA.path]: noteA,
			[alreadyMoved.path]: alreadyMoved,
		};
		const contents: Record<string, string> = {
			[noteA.path]: 'Body A',
			[alreadyMoved.path]: 'Already in archive',
		};

		const app = {
			vault: {
				configDir: '.obsidian',
				getAbstractFileByPath: (p: string) => fileMap[p] ?? null,
				createFolder: vi.fn(async () => undefined),
				read: vi.fn(async (f: TFile) => contents[f.path] ?? ''),
			},
			fileManager: {
				renameFile: vi.fn(async (f: TFile, newPath: string) => {
					delete fileMap[f.path];
					contents[newPath] = contents[f.path];
					f.path = newPath;
					fileMap[newPath] = f;
				}),
			},
		} as unknown as App;

		const partialRes = await moveStaleInboxNotes(
			app,
			[noteA.path, alreadyMoved.path, 'Inbox/Missing.md'],
			'Archive/Inbox',
			{
				actionLabel: (movedCount, folder) => `Moved ${movedCount} -> ${folder}`,
			},
		);

		expect(partialRes.movedCount).toBe(1);
		expect(partialRes.skippedCount).toBe(2);
		expect(getBatchState().history[0].actionLabel).toBe('Moved 1 -> Archive/Inbox');
		expect(getBatchState().history[0].appliedCount).toBe(1);

		const noopRes = await moveStaleInboxNotes(
			app,
			[alreadyMoved.path],
			'Archive/Inbox',
			{ actionLabel: (movedCount, folder) => `Moved ${movedCount} -> ${folder}` },
		);
		expect(noopRes.movedCount).toBe(0);
		expect(noopRes.historyId).toBeNull();
		expect(getBatchState().history).toHaveLength(1);
	});

	it('무료(Free) 상태에서는 주간 정원사 리포트 생성/저장 및 인박스 일괄 이관이 차단된다', async () => {
		resetEntitlementState();
		const app = {} as App;
		const plugin = { app, settings: DEFAULT_SETTINGS } as unknown as LuminaPlugin;

		await expect(
			proposeWeeklyGardenerReport(app, plugin, { report: null }),
		).rejects.toThrow(t('vaultHealth.proLockedReason'));

		await expect(
			saveWeeklyGardenerReport(app, {
				targetPath: 'Reports/Gardener/Test.md',
				folder: 'Reports/Gardener',
				content: '# Report',
				diffLines: [],
				tokensUsed: 0,
				taskSummaryCount: 0,
				inboxSummaryCount: 0,
			}),
		).rejects.toThrow(t('vaultHealth.proLockedReason'));

		await expect(
			moveStaleInboxNotes(app, ['Inbox/a.md'], 'Archive/Inbox'),
		).rejects.toThrow(t('vaultHealth.proLockedReason'));
	});
});

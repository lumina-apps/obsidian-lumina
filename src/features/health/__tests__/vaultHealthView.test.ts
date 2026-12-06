import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { flushSync } from 'svelte';
import { TFile, type WorkspaceLeaf } from 'obsidian';
import type LuminaPlugin from '../../../main';
import { DEFAULT_SETTINGS } from '../../../core/settings/defaultSettings';
import { addBatchHistoryEntry, resetBatchStore } from '../../../core/store/batchStore';
import {
	resetEntitlementState,
	setEntitlementState,
	setReleasedFeatures,
} from '../../../core/store/entitlementStore';
import { getHealthState, resetHealthStore } from '../../../core/store/healthStore';
import { initProjectStore, setActiveProject } from '../../../core/store/projectStore';
import { t } from '../../../shared/locales/helpers';
import { DEFAULT_PROJECT_ID } from '../../../shared/types/project.types';
import { VaultHealthView } from '../vaultHealthView';

describe('VaultHealthView 권한 가드 및 탭 전환', () => {
	beforeEach(() => {
		resetEntitlementState();
		resetBatchStore();
		resetHealthStore();
	});

	afterEach(() => {
		resetEntitlementState();
		resetBatchStore();
		resetHealthStore();
		initProjectStore([], DEFAULT_PROJECT_ID);
		vi.restoreAllMocks();
	});

	it('vault-health 접근 권한이 비활성화된 상태에서 onOpen이 호출되면 UI를 마운트하지 않고 즉시 leaf.detach()한다', async () => {
		setReleasedFeatures([]);
		const detach = vi.fn();
		const leaf = { detach } as unknown as WorkspaceLeaf;
		const plugin = {} as LuminaPlugin;
		const view = new VaultHealthView(leaf, plugin);
		const contentEl = document.createElement('div');
		Object.assign(view as unknown as { leaf: WorkspaceLeaf; contentEl: HTMLElement }, {
			leaf,
			contentEl,
		});

		await view.onOpen();

		expect(detach).toHaveBeenCalledTimes(1);
		expect(contentEl.childElementCount).toBe(0);
	});

	it('vault-health 권한이 활성화된 상태에서 onOpen이 호출되면 VaultHealthPanel을 마운트하고 개요·고아노트·태그·히스토리 탭을 전환한다', async () => {
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['vault-health']),
		});
		addBatchHistoryEntry({
			id: 'hist-orphan-1',
			timestamp: 1_700_000_000_000,
			recipeId: 'autolink',
			appliedCount: 1,
			rolledBack: false,
			source: 'orphan',
			actionLabel: 'Archive 1 orphan',
			snapshots: [{ path: 'Orphan/old.md', originalRawContent: '원본' }],
		});

		const detach = vi.fn();
		const leaf = { detach } as unknown as WorkspaceLeaf;
		const sampleFile = Object.assign(new TFile(), {
			path: 'Notes/demo.md',
			name: 'demo.md',
			basename: 'demo',
			extension: 'md',
			stat: { ctime: 0, mtime: 0, size: 200 },
		});
		const plugin = {
			app: {
				vault: {
					getMarkdownFiles: () => [sampleFile],
					getAllLoadedFiles: () => [sampleFile],
					on: vi.fn(() => ({})),
					offref: vi.fn(),
				},
				metadataCache: {
					resolvedLinks: {},
					unresolvedLinks: {},
					getFileCache: () => null,
					on: vi.fn(() => ({})),
					offref: vi.fn(),
				},
				workspace: {
					openLinkText: vi.fn(),
				},
			},
			settings: JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as typeof DEFAULT_SETTINGS,
		} as unknown as LuminaPlugin;

		const view = new VaultHealthView(leaf, plugin);
		const contentEl = document.createElement('div');
		Object.assign(view as unknown as { leaf: WorkspaceLeaf; contentEl: HTMLElement }, {
			leaf,
			contentEl,
		});

		await view.onOpen();
		flushSync();

		expect(detach).not.toHaveBeenCalled();
		expect(contentEl.querySelector('.lumina-vault-health')).not.toBeNull();
		expect(contentEl.querySelector('.lumina-health-overview')).not.toBeNull();

		const orphansTab = contentEl.querySelector('[data-tab="orphans"]') as HTMLButtonElement | null;
		orphansTab?.click();
		flushSync();
		expect(contentEl.querySelector('.lumina-orphan-tab')).not.toBeNull();

		const tagsTab = contentEl.querySelector('[data-tab="tags"]') as HTMLButtonElement | null;
		tagsTab?.click();
		flushSync();
		expect(contentEl.querySelector('.lumina-health-subtabs')).not.toBeNull();

		const historyTab = contentEl.querySelector('[data-tab="history"]') as HTMLButtonElement | null;
		expect(historyTab).not.toBeNull();
		historyTab?.click();
		flushSync();

		expect(contentEl.querySelector('.lumina-batch-history-pane')).not.toBeNull();
		expect(contentEl.textContent).toContain('Archive 1 orphan');

		await view.onClose();
	});

	it('디스크에 저장된 건강검진 캐시가 있으면 재시작 후 열었을 때 중복노트와 깨진링크 결과를 재스캔 없이 즉시 복원한다', async () => {
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['vault-health']),
		});

		const { saveHealthReportCache } = await import('../healthReportPersistence');
		const files = new Map<string, string>();
		const adapter = {
			exists: vi.fn(async (p: string) => files.has(p)),
			read: vi.fn(async (p: string) => files.get(p) ?? ''),
			write: vi.fn(async (p: string, data: string) => {
				files.set(p, data);
			}),
			mkdir: vi.fn(async () => {}),
			rename: vi.fn(async (from: string, to: string) => {
				const content = files.get(from);
				if (content !== undefined) {
					files.delete(from);
					files.set(to, content);
				}
			}),
			remove: vi.fn(async (p: string) => {
				files.delete(p);
			}),
		};

		const plugin = {
			app: {
				vault: {
					configDir: '.obsidian',
					adapter,
					getMarkdownFiles: () => [],
					getAllLoadedFiles: () => [],
					on: vi.fn(() => ({})),
					offref: vi.fn(),
				},
				metadataCache: {
					resolvedLinks: {},
					unresolvedLinks: {},
					getFileCache: () => null,
					on: vi.fn(() => ({})),
					offref: vi.fn(),
				},
				workspace: {
					openLinkText: vi.fn(),
				},
			},
			// 재시작 직후 RAG 인덱서가 아직 초기화되지 않은 상태 시뮬레이션
			indexer: null,
			settings: JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as typeof DEFAULT_SETTINGS,
		} as unknown as LuminaPlugin;

		await saveHealthReportCache(
			plugin.app,
			{
				scannedAt: Date.now() - 60_000,
				totalMarkdown: 12,
				score: 79,
				totalIssues: 2,
				ragAvailable: true,
				duplicates: [
					{
						id: 'Notes/dupA.md::Notes/dupB.md',
						pathA: 'Notes/dupA.md',
						pathB: 'Notes/dupB.md',
						basenameA: 'dupA',
						basenameB: 'dupB',
						similarity: 0.94,
						sizeA: 300,
						sizeB: 320,
						mtimeA: 100,
						mtimeB: 200,
					},
				],
				orphans: [],
				brokenLinks: [
					{
						targetLink: 'GhostNote',
						sourcePaths: ['Notes/dupA.md'],
						count: 1,
						candidates: [],
					},
				],
				tagFragments: [],
				missingFrontmatter: [],
				staleTasks: [],
				breakdown: {
					duplicates: { count: 1, penalty: 10, maxPenalty: 20 },
					orphans: { count: 0, penalty: 0, maxPenalty: 20 },
					brokenLinks: { count: 1, penalty: 11, maxPenalty: 20 },
					tagHygiene: { count: 0, penalty: 0, maxPenalty: 20 },
					staleTasks: { count: 0, penalty: 0, maxPenalty: 20 },
				},
			},
			{
				GhostNote: [
					{
						path: 'Notes/RealNote.md',
						basename: 'RealNote',
						score: 0.91,
						reason: 'rag',
					},
				],
			},
			plugin.settings.projects?.activeProjectId ?? '',
		);

		const leaf = { detach: vi.fn() } as unknown as WorkspaceLeaf;
		const view = new VaultHealthView(leaf, plugin);
		const contentEl = document.createElement('div');
		Object.assign(view as unknown as { leaf: WorkspaceLeaf; contentEl: HTMLElement }, {
			leaf,
			contentEl,
		});

		await view.onOpen();
		// 비동기 캐시 로드 microtask 플러시
		await new Promise((r) => setTimeout(r, 10));
		flushSync();

		expect(contentEl.textContent).toContain('79');

		const dupTab = contentEl.querySelector('[data-tab="duplicates"]') as HTMLButtonElement | null;
		dupTab?.click();
		flushSync();
		expect(contentEl.textContent).toContain('dupA');
		expect(contentEl.textContent).toContain('dupB');

		const brokenTab = contentEl.querySelector('[data-tab="broken-links"]') as HTMLButtonElement | null;
		brokenTab?.click();
		flushSync();
		expect(contentEl.textContent).toContain('GhostNote');
		expect(contentEl.textContent).toContain('RealNote');

		await view.onClose();
	});

	it('스캔 진행 중 탭을 닫으면 isScanning이 false로 복구되고 다시 열었을 때 재스캔이 가능하다', async () => {
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['vault-health']),
		});

		const files: TFile[] = [];
		const childChunks: Array<{ path: string; embedding: number[] }> = [];
		for (let i = 0; i < 45; i++) {
			const path = `Notes/doc-${i}.md`;
			files.push(
				Object.assign(new TFile(), {
					path,
					name: `doc-${i}.md`,
					basename: `doc-${i}`,
					extension: 'md',
					stat: { ctime: 0, mtime: 1000, size: 120 },
				}),
			);
			childChunks.push({ path, embedding: [1, 0, 0] });
		}

		const plugin = {
			app: {
				vault: {
					getMarkdownFiles: () => files,
					getAllLoadedFiles: () => files,
					on: vi.fn(() => ({})),
					offref: vi.fn(),
				},
				metadataCache: {
					resolvedLinks: {},
					unresolvedLinks: {},
					getFileCache: () => null,
					on: vi.fn(() => ({})),
					offref: vi.fn(),
				},
				workspace: {
					openLinkText: vi.fn(),
				},
			},
			indexer: {
				indexedChildChunks: childChunks,
			},
			settings: JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as typeof DEFAULT_SETTINGS,
		} as unknown as LuminaPlugin;

		const leaf = { detach: vi.fn() } as unknown as WorkspaceLeaf;
		const view = new VaultHealthView(leaf, plugin);
		const contentEl = document.createElement('div');
		Object.assign(view as unknown as { leaf: WorkspaceLeaf; contentEl: HTMLElement }, {
			leaf,
			contentEl,
		});

		await view.onOpen();
		// hydrateHealthReportFromDisk 미존재 후 runScan이 detectDuplicateNotes 첫 yield에 진입할 때까지 대기
		await new Promise((r) => setTimeout(r, 0));
		flushSync();
		expect(getHealthState().isScanning).toBe(true);

		// 스캔 완료 전에 탭 닫기 → 지연 unmount(setTimeout 0)까지 플러시
		await view.onClose();
		await new Promise((r) => setTimeout(r, 10));
		expect(getHealthState().isScanning).toBe(false);

		// 다시 열었을 때 재스캔 버튼이 잠기지 않고 정상 완료되어야 함
		const reopenView = new VaultHealthView(leaf, plugin);
		const reopenEl = document.createElement('div');
		Object.assign(reopenView as unknown as { leaf: WorkspaceLeaf; contentEl: HTMLElement }, {
			leaf,
			contentEl: reopenEl,
		});

		await reopenView.onOpen();
		await new Promise((r) => setTimeout(r, 20));
		flushSync();

		const rescanBtn = reopenEl.querySelector('.lumina-health-rescan-btn') as HTMLButtonElement | null;
		expect(rescanBtn?.disabled).toBe(false);
		expect(getHealthState().isScanning).toBe(false);
		expect(getHealthState().report).not.toBeNull();

		await reopenView.onClose();
		await new Promise((r) => setTimeout(r, 10));
	});

	it('패널이 열린 상태에서 활성 프로젝트가 전환되면 이전 프로젝트 캐시를 새 프로젝트 캐시로 교체한다', async () => {
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['vault-health']),
		});

		const makeProject = (id: string, name: string) => ({
			id,
			name,
			ragIncludedPaths: [],
			ragExcludedPaths: [],
			historySubfolder: '',
			defaultProviderId: '',
			defaultModelId: '',
			systemPromptId: '',
			createdAt: 0,
		});
		const projectList = [makeProject('proj-a', 'Project A'), makeProject('proj-b', 'Project B')];
		initProjectStore(projectList, 'proj-a');

		const { saveHealthReportCache } = await import('../healthReportPersistence');
		const files = new Map<string, string>();
		const adapter = {
			exists: vi.fn(async (p: string) => files.has(p)),
			read: vi.fn(async (p: string) => files.get(p) ?? ''),
			write: vi.fn(async (p: string, data: string) => {
				files.set(p, data);
			}),
			mkdir: vi.fn(async () => {}),
			rename: vi.fn(async (from: string, to: string) => {
				const content = files.get(from);
				if (content !== undefined) {
					files.delete(from);
					files.set(to, content);
				}
			}),
			remove: vi.fn(async (p: string) => {
				files.delete(p);
			}),
		};

		const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as typeof DEFAULT_SETTINGS;
		settings.projects = {
			activeProjectId: 'proj-a',
			list: projectList,
		};

		const plugin = {
			app: {
				vault: {
					configDir: '.obsidian',
					adapter,
					getMarkdownFiles: () => [],
					getAllLoadedFiles: () => [],
					on: vi.fn(() => ({})),
					offref: vi.fn(),
				},
				metadataCache: {
					resolvedLinks: {},
					unresolvedLinks: {},
					getFileCache: () => null,
					on: vi.fn(() => ({})),
					offref: vi.fn(),
				},
				workspace: {
					openLinkText: vi.fn(),
				},
			},
			indexer: null,
			settings,
		} as unknown as LuminaPlugin;

		const makeReport = (score: number) => ({
			scannedAt: Date.now(),
			totalMarkdown: 10,
			score,
			totalIssues: 0,
			ragAvailable: false,
			duplicates: [],
			orphans: [],
			brokenLinks: [],
			tagFragments: [],
			missingFrontmatter: [],
			staleTasks: [],
			breakdown: {
				duplicates: { count: 0, penalty: 0, maxPenalty: 0, skipped: true },
				orphans: { count: 0, penalty: 0, maxPenalty: 25 },
				brokenLinks: { count: 0, penalty: 0, maxPenalty: 25 },
				tagHygiene: { count: 0, penalty: 0, maxPenalty: 25 },
				staleTasks: { count: 0, penalty: 0, maxPenalty: 25 },
			},
		});

		await saveHealthReportCache(plugin.app, makeReport(64), {}, 'proj-a');
		await saveHealthReportCache(plugin.app, makeReport(93), {}, 'proj-b');

		const leaf = { detach: vi.fn() } as unknown as WorkspaceLeaf;
		const view = new VaultHealthView(leaf, plugin);
		const contentEl = document.createElement('div');
		Object.assign(view as unknown as { leaf: WorkspaceLeaf; contentEl: HTMLElement }, {
			leaf,
			contentEl,
		});

		await view.onOpen();
		await new Promise((r) => setTimeout(r, 15));
		flushSync();
		expect(getHealthState().report?.score).toBe(64);
		expect(contentEl.textContent).toContain('64');

		// 프로젝트 B로 전환
		settings.projects.activeProjectId = 'proj-b';
		setActiveProject('proj-b');
		flushSync();
		await new Promise((r) => setTimeout(r, 15));
		flushSync();

		expect(getHealthState().report?.score).toBe(93);
		expect(getHealthState().reportProjectId).toBe('proj-b');
		expect(contentEl.textContent).toContain('93');

		await view.onClose();
		await new Promise((r) => setTimeout(r, 10));
	});

	it('개요 카드에 설정된 방치 기준 일수(staleTaskDays)가 반영되고, 중복 병합 패널에서 유지/흡수 배지가 방향 전환에 따라 바뀐다', async () => {
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['vault-health']),
		});

		const { saveHealthReportCache } = await import('../healthReportPersistence');
		const files = new Map<string, string>();
		const adapter = {
			exists: vi.fn(async (p: string) => files.has(p)),
			read: vi.fn(async (p: string) => files.get(p) ?? ''),
			write: vi.fn(async (p: string, data: string) => {
				files.set(p, data);
			}),
			mkdir: vi.fn(async () => {}),
			rename: vi.fn(async (from: string, to: string) => {
				const content = files.get(from);
				if (content !== undefined) {
					files.delete(from);
					files.set(to, content);
				}
			}),
			remove: vi.fn(async (p: string) => {
				files.delete(p);
			}),
		};

		const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as typeof DEFAULT_SETTINGS;
		settings.vaultHealth = {
			staleTaskDays: 14,
			inboxFolders: [],
			requiredFrontmatterKeys: [],
		};

		const plugin = {
			app: {
				vault: {
					configDir: '.obsidian',
					adapter,
					getMarkdownFiles: () => [],
					getAllLoadedFiles: () => [],
					on: vi.fn(() => ({})),
					offref: vi.fn(),
				},
				metadataCache: {
					resolvedLinks: {},
					unresolvedLinks: {},
					getFileCache: () => null,
					on: vi.fn(() => ({})),
					offref: vi.fn(),
				},
				workspace: {
					openLinkText: vi.fn(),
				},
			},
			indexer: null,
			settings,
		} as unknown as LuminaPlugin;

		await saveHealthReportCache(
			plugin.app,
			{
				scannedAt: Date.now(),
				totalMarkdown: 5,
				score: 85,
				totalIssues: 1,
				ragAvailable: true,
				duplicates: [
					{
						id: 'Notes/alpha.md::Notes/beta.md',
						pathA: 'Notes/alpha.md',
						pathB: 'Notes/beta.md',
						basenameA: 'alpha',
						basenameB: 'beta',
						similarity: 0.92,
						sizeA: 400,
						sizeB: 200,
						mtimeA: 100,
						mtimeB: 100,
					},
				],
				orphans: [],
				brokenLinks: [],
				tagFragments: [],
				missingFrontmatter: [],
				staleTasks: [],
				breakdown: {
					duplicates: { count: 1, penalty: 15, maxPenalty: 20 },
					orphans: { count: 0, penalty: 0, maxPenalty: 20 },
					brokenLinks: { count: 0, penalty: 0, maxPenalty: 20 },
					tagHygiene: { count: 0, penalty: 0, maxPenalty: 20 },
					staleTasks: { count: 0, penalty: 0, maxPenalty: 20 },
				},
			},
			{},
			plugin.settings.projects?.activeProjectId ?? '',
		);

		const leaf = { detach: vi.fn() } as unknown as WorkspaceLeaf;
		const view = new VaultHealthView(leaf, plugin);
		const contentEl = document.createElement('div');
		Object.assign(view as unknown as { leaf: WorkspaceLeaf; contentEl: HTMLElement }, {
			leaf,
			contentEl,
		});

		await view.onOpen();
		await new Promise((r) => setTimeout(r, 15));
		flushSync();

		const staleCardDesc = contentEl.querySelector(
			'[data-category="stale-tasks"] .lumina-health-card__desc',
		);
		expect(staleCardDesc?.textContent).toContain('14');

		const dupTab = contentEl.querySelector('[data-tab="duplicates"]') as HTMLButtonElement | null;
		dupTab?.click();
		flushSync();

		// 병합 패널 열기 전에는 역할 배지가 표시되지 않음
		expect(contentEl.querySelectorAll('[data-merge-role]')).toHaveLength(0);

		const mergeBtn = contentEl.querySelector('.lumina-health-btn.is-pro-action') as HTMLButtonElement;
		mergeBtn.click();
		flushSync();

		const rolesBefore = Array.from(contentEl.querySelectorAll('[data-merge-role]')).map((el) =>
			el.getAttribute('data-merge-role'),
		);
		expect(rolesBefore).toEqual(['keep', 'absorb']);

		const swapBtn = contentEl.querySelector(
			`button[title="${t('vaultHealth.mergeSwapBtn')}"]`,
		) as HTMLButtonElement;
		expect(swapBtn).not.toBeNull();
		swapBtn.click();
		flushSync();

		const rolesAfter = Array.from(contentEl.querySelectorAll('[data-merge-role]')).map((el) =>
			el.getAttribute('data-merge-role'),
		);
		expect(rolesAfter).toEqual(['absorb', 'keep']);

		await view.onClose();
		await new Promise((r) => setTimeout(r, 10));
	});
});

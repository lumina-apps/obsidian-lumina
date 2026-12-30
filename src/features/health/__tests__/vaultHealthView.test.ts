import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { flushSync } from 'svelte';
import { TFile, type WorkspaceLeaf } from 'obsidian';
import type LuminaPlugin from '../../../main';
import { DEFAULT_SETTINGS } from '../../../core/settings/defaultSettings';
import { addBatchHistoryEntry, getBatchState, resetBatchStore } from '../../../core/store/batchStore';
import {
	resetEntitlementState,
	setEntitlementState,
	setReleasedFeatures,
} from '../../../core/store/entitlementStore';
import { getHealthState, resetHealthStore } from '../../../core/store/healthStore';
import { initProjectStore, setActiveProject } from '../../../core/store/projectStore';
import { t } from '../../../shared/locales/helpers';
import { DEFAULT_PROJECT_ID } from '../../../shared/types/project.types';
import * as viewHelper from '../../../core/views/viewHelper';
import * as proUpgradeModal from '../../../shared/utils/proUpgradeModal';
import { BATCH_STUDIO_VIEW_TYPE } from '../../../shared/constants/viewTypes';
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

	it('Freemium 상태에서는 모든 진단 탭 결과를 무료로 노출하고 각 탭의 Pro 치유 버튼 클릭 시 업그레이드 모달을 호출한다', async () => {
		resetEntitlementState();
		setReleasedFeatures(['vault-health']);
		const upgradeSpy = vi
			.spyOn(proUpgradeModal, 'requestProUpgrade')
			.mockImplementation(() => {});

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

		const tagFile = Object.assign(new TFile(), {
			path: 'Notes/tag-note.md',
			name: 'tag-note.md',
			basename: 'tag-note',
			extension: 'md',
			stat: { ctime: 0, mtime: 0, size: 150 },
		});
		const staleFile = Object.assign(new TFile(), {
			path: 'Inbox/stale-note.md',
			name: 'stale-note.md',
			basename: 'stale-note',
			extension: 'md',
			stat: { ctime: 0, mtime: 0, size: 150 },
		});
		const vaultContents: Record<string, string> = {
			'Notes/tag-note.md': '---\ntags: [AI]\n---\n본문 #AI\n',
			'Inbox/stale-note.md': '# Stale Inbox\n- [ ] 오래된 미완료 태스크\n',
		};
		const fileMap = new Map<string, TFile>([
			[tagFile.path, tagFile],
			[staleFile.path, staleFile],
		]);

		const plugin = {
			app: {
				vault: {
					configDir: '.obsidian',
					adapter,
					getMarkdownFiles: () => [tagFile, staleFile],
					getAllLoadedFiles: () => [tagFile, staleFile],
					getAbstractFileByPath: (p: string) => fileMap.get(p) ?? null,
					read: vi.fn(async (f: TFile) => vaultContents[f.path] ?? ''),
					cachedRead: vi.fn(async (f: TFile) => vaultContents[f.path] ?? ''),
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
			settings: JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as typeof DEFAULT_SETTINGS,
		} as unknown as LuminaPlugin;

		await saveHealthReportCache(
			plugin.app,
			{
				scannedAt: Date.now(),
				totalMarkdown: 10,
				score: 52,
				totalIssues: 5,
				ragAvailable: true,
				duplicates: [
					{
						id: 'Notes/dup1.md::Notes/dup2.md',
						pathA: 'Notes/dup1.md',
						pathB: 'Notes/dup2.md',
						basenameA: 'dup1',
						basenameB: 'dup2',
						similarity: 0.91,
						sizeA: 300,
						sizeB: 280,
						mtimeA: 100,
						mtimeB: 100,
					},
				],
				orphans: [],
				brokenLinks: [
					{
						targetLink: 'MissingTarget',
						sourcePaths: ['Notes/tag-note.md'],
						count: 1,
						candidates: [
							{
								path: 'Notes/Candidate.md',
								basename: 'Candidate',
								score: 0.85,
								reason: 'fuzzy-name',
							},
						],
					},
				],
				tagFragments: [
					{
						canonicalKey: 'ai',
						recommendedTag: 'ai',
						totalOccurrences: 3,
						affectedFiles: ['Notes/tag-note.md'],
						variants: [
							{ tag: 'AI', count: 2, files: ['Notes/tag-note.md'] },
							{ tag: 'ai', count: 1, files: [] },
						],
					},
				],
				missingFrontmatter: [
					{
						path: 'Inbox/stale-note.md',
						basename: 'stale-note',
						folder: 'Inbox',
						mtime: 0,
						missingKeys: ['tags'],
					},
				],
				staleTasks: [
					{
						path: 'Inbox/stale-note.md',
						basename: 'stale-note',
						folder: 'Inbox',
						ageDays: 45,
						mtime: Date.now() - 45 * 86_400_000,
						pendingTaskCount: 1,
						taskLines: [2],
						isInboxNote: true,
					},
				],
				breakdown: {
					duplicates: { count: 1, penalty: 10, maxPenalty: 20 },
					orphans: { count: 0, penalty: 0, maxPenalty: 20 },
					brokenLinks: { count: 1, penalty: 10, maxPenalty: 20 },
					tagHygiene: { count: 2, penalty: 14, maxPenalty: 20 },
					staleTasks: { count: 1, penalty: 14, maxPenalty: 20 },
				},
			},
			{},
			plugin.settings.projects?.activeProjectId ?? '',
		);

		const detach = vi.fn();
		const leaf = { detach } as unknown as WorkspaceLeaf;
		const view = new VaultHealthView(leaf, plugin);
		const contentEl = document.createElement('div');
		Object.assign(view as unknown as { leaf: WorkspaceLeaf; contentEl: HTMLElement }, {
			leaf,
			contentEl,
		});

		await view.onOpen();
		await new Promise((r) => setTimeout(r, 20));
		flushSync();

		expect(detach).not.toHaveBeenCalled();
		expect(contentEl.textContent).toContain('52');

		// 0) Overview 탭: AI 정리 리포트 버튼 잠금(🔒 + requestProUpgrade)
		const overviewWeeklyBtn = Array.from(contentEl.querySelectorAll('button')).find((b) =>
			b.textContent?.includes(t('vaultHealth.proWeeklyReportBtn')),
		) as HTMLButtonElement;
		expect(overviewWeeklyBtn.textContent).toContain('🔒');
		overviewWeeklyBtn.click();
		flushSync();
		expect(upgradeSpy).toHaveBeenCalledWith(plugin.app, {
			focusFeature: 'vault-health',
			reasonMessage: t('vaultHealth.proLockedReason'),
		});
		expect(contentEl.querySelector('.lumina-health-action-box')).toBeNull();

		// 1) Duplicates 탭: 진단 결과 노출 + Pro 병합 버튼 잠금(🔒 + requestProUpgrade)
		upgradeSpy.mockClear();
		(contentEl.querySelector('[data-tab="duplicates"]') as HTMLButtonElement).click();
		flushSync();
		expect(contentEl.textContent).toContain('dup1');
		const dupMergeBtn = contentEl.querySelector('.lumina-health-btn.is-pro-action') as HTMLButtonElement;
		expect(dupMergeBtn.textContent).toContain('🔒');
		dupMergeBtn.click();
		flushSync();
		expect(upgradeSpy).toHaveBeenCalledWith(plugin.app, {
			focusFeature: 'vault-health',
			reasonMessage: t('vaultHealth.proLockedReason'),
		});
		expect(contentEl.querySelector('.lumina-health-merge-box')).toBeNull();

		// 2) Broken Links 탭: 깨진 링크·후보 무료 노출 + Pro 매칭 버튼 잠금
		upgradeSpy.mockClear();
		(contentEl.querySelector('[data-tab="broken-links"]') as HTMLButtonElement).click();
		flushSync();
		expect(contentEl.textContent).toContain('MissingTarget');
		expect(contentEl.textContent).toContain('Candidate');
		const brokenProBtn = contentEl.querySelector('.lumina-health-pro-btn') as HTMLButtonElement;
		expect(brokenProBtn.textContent).toContain('🔒');
		brokenProBtn.click();
		flushSync();
		expect(upgradeSpy).toHaveBeenCalledWith(plugin.app, {
			focusFeature: 'vault-health',
			reasonMessage: t('vaultHealth.proLockedReason'),
		});

		// 3) Tag Hygiene 탭: 무료 Diff 미리보기 동작 + Pro 정규화/프론트매터 버튼 잠금
		upgradeSpy.mockClear();
		(contentEl.querySelector('[data-tab="tags"]') as HTMLButtonElement).click();
		flushSync();
		expect(contentEl.textContent).toContain('#AI');
		const tagPreviewBtn = Array.from(contentEl.querySelectorAll('button')).find((b) =>
			b.textContent?.includes(t('vaultHealth.previewDiffBtn')),
		) as HTMLButtonElement;
		tagPreviewBtn.click();
		await new Promise((r) => setTimeout(r, 15));
		flushSync();
		expect(contentEl.querySelector('.lumina-health-diff-stack')).not.toBeNull();

		const tagNormalizeBtn = Array.from(contentEl.querySelectorAll('button')).find((b) =>
			b.textContent?.includes(t('vaultHealth.proTagNormalizeBtn')),
		) as HTMLButtonElement;
		expect(tagNormalizeBtn.textContent).toContain('🔒');
		tagNormalizeBtn.click();
		expect(upgradeSpy).toHaveBeenCalledTimes(1);

		const fmSubTab = contentEl.querySelectorAll('.lumina-health-subtab')[1] as HTMLButtonElement;
		fmSubTab.click();
		flushSync();
		expect(contentEl.textContent).toContain('stale-note');
		const activateMainSpy = vi.spyOn(viewHelper, 'activateMainView').mockResolvedValue(undefined);
		const fmFillBtn = Array.from(contentEl.querySelectorAll('button')).find((b) =>
			b.textContent?.includes(t('vaultHealth.proFrontmatterFillBtn')),
		) as HTMLButtonElement;
		expect(fmFillBtn.textContent).not.toContain('🔒');
		fmFillBtn.click();
		expect(upgradeSpy).toHaveBeenCalledTimes(1);
		expect(getBatchState().activeRecipeId).toBe('frontmatter');
		expect(getBatchState().scopeConfig.skipIfAlreadyHasTarget).toBe(true);
		expect(activateMainSpy).toHaveBeenCalledWith(plugin.app.workspace, BATCH_STUDIO_VIEW_TYPE);

		// 4) Stale Tasks 탭: 설정 토글 + 상세 태스크 펼치기 + Pro 인박스 치유 버튼 2종 잠금
		upgradeSpy.mockClear();
		(contentEl.querySelector('[data-tab="stale-tasks"]') as HTMLButtonElement).click();
		flushSync();
		expect(contentEl.textContent).toContain('stale-note');

		const settingsToggleBtn = Array.from(contentEl.querySelectorAll('button')).find((b) =>
			b.textContent?.includes(t('vaultHealth.settingsToggleBtn')),
		) as HTMLButtonElement;
		settingsToggleBtn.click();
		flushSync();
		expect(contentEl.querySelector('input.lumina-health-number-input')).not.toBeNull();

		const loadTasksBtn = Array.from(contentEl.querySelectorAll('button')).find((b) =>
			b.textContent?.includes(t('vaultHealth.loadTasksBtn')),
		) as HTMLButtonElement;
		loadTasksBtn.click();
		await new Promise((r) => setTimeout(r, 15));
		flushSync();
		expect(contentEl.textContent).toContain('오래된 미완료 태스크');

		(contentEl.querySelector('.lumina-health-subtab[data-subtab="inbox"]') as HTMLButtonElement).click();
		flushSync();

		const inboxMoveBtn = Array.from(contentEl.querySelectorAll('button')).find((b) =>
			b.textContent?.includes(t('vaultHealth.inboxMoveBtn', { count: 0 })),
		) as HTMLButtonElement;
		const watchRuleBtn = Array.from(contentEl.querySelectorAll('button')).find((b) =>
			b.textContent?.includes(t('vaultHealth.inboxWatchRuleBtn')),
		) as HTMLButtonElement;

		expect(inboxMoveBtn.textContent).toContain('🔒');
		expect(watchRuleBtn.textContent).toContain('🔒');

		inboxMoveBtn.click();
		watchRuleBtn.click();
		expect(upgradeSpy).toHaveBeenCalledTimes(2);

		await view.onClose();
		await new Promise((r) => setTimeout(r, 10));
	});

	it('Pro 활성 상태에서 개요 탭 정원사 리포트 패널 토글과 Stale Tasks 탭 인박스 이동 버튼 활성화를 지원한다', async () => {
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
		const inboxFile = Object.assign(new TFile(), {
			path: 'Inbox/old-item.md',
			name: 'old-item.md',
			basename: 'old-item',
			extension: 'md',
			stat: { ctime: 0, mtime: 0, size: 120 },
		});
		const plugin = {
			app: {
				vault: {
					configDir: '.obsidian',
					adapter,
					getMarkdownFiles: () => [inboxFile],
					getAllLoadedFiles: () => [inboxFile],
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
			settings: JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as typeof DEFAULT_SETTINGS,
		} as unknown as LuminaPlugin;

		await saveHealthReportCache(
			plugin.app,
			{
				scannedAt: Date.now(),
				totalMarkdown: 1,
				score: 80,
				totalIssues: 1,
				ragAvailable: false,
				duplicates: [],
				orphans: [],
				brokenLinks: [],
				tagFragments: [],
				missingFrontmatter: [],
				staleTasks: [
					{
						path: 'Inbox/old-item.md',
						basename: 'old-item',
						folder: 'Inbox',
						ageDays: 40,
						mtime: Date.now() - 40 * 86_400_000,
						pendingTaskCount: 0,
						taskLines: [],
						isInboxNote: true,
					},
				],
				breakdown: {
					duplicates: { count: 0, penalty: 0, maxPenalty: 0, skipped: true },
					orphans: { count: 0, penalty: 0, maxPenalty: 25 },
					brokenLinks: { count: 0, penalty: 0, maxPenalty: 25 },
					tagHygiene: { count: 0, penalty: 0, maxPenalty: 25 },
					staleTasks: { count: 1, penalty: 20, maxPenalty: 25 },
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
		await new Promise((r) => setTimeout(r, 20));
		flushSync();

		// 1) 개요 탭에서 정원사 리포트 패널 바로 토글
		const weeklyBtn = Array.from(contentEl.querySelectorAll('button')).find((b) =>
			b.textContent?.includes(t('vaultHealth.proWeeklyReportBtn')),
		) as HTMLButtonElement;
		expect(weeklyBtn.textContent).not.toContain('🔒');
		weeklyBtn.click();
		flushSync();
		expect(
			Array.from(contentEl.querySelectorAll('button')).some((b) =>
				b.textContent?.includes(t('vaultHealth.gardenerDraftBtn')),
			),
		).toBe(true);

		(contentEl.querySelector('[data-tab="stale-tasks"]') as HTMLButtonElement).click();
		flushSync();
		(contentEl.querySelector('.lumina-health-subtab[data-subtab="inbox"]') as HTMLButtonElement).click();
		flushSync();

		// 2) 인박스 미선택 시 이동 버튼 비활성 -> 체크박스 선택 시 활성화
		const getMoveBtn = () =>
			Array.from(contentEl.querySelectorAll('button')).find((b) =>
				b.textContent?.includes(t('vaultHealth.inboxMoveBtn', { count: 0 }).split('(')[0].trim()),
			) as HTMLButtonElement;
		expect(getMoveBtn().disabled).toBe(true);

		const checkbox = contentEl.querySelector('.lumina-health-checkbox') as HTMLInputElement;
		checkbox.checked = true;
		checkbox.dispatchEvent(new Event('change', { bubbles: true }));
		flushSync();
		expect(getMoveBtn().disabled).toBe(false);

		await view.onClose();
		await new Promise((r) => setTimeout(r, 10));
	});

	it('Pro 상태에서 깨진 링크는 RAG 매칭 없이 수정 선택 버튼으로 수정 UI와 드롭다운을 열고 닫을 수 있다', async () => {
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
		const srcFile = Object.assign(new TFile(), {
			path: 'Notes/source.md',
			name: 'source.md',
			basename: 'source',
			extension: 'md',
			stat: { ctime: 0, mtime: 0, size: 80 },
		});
		const candFile = Object.assign(new TFile(), {
			path: 'Notes/Candidate.md',
			name: 'Candidate.md',
			basename: 'Candidate',
			extension: 'md',
			stat: { ctime: 0, mtime: 0, size: 80 },
		});
		const fileMap: Record<string, TFile> = {
			[srcFile.path]: srcFile,
			[candFile.path]: candFile,
		};
		const embedSpy = vi.fn();

		const plugin = {
			app: {
				vault: {
					configDir: '.obsidian',
					adapter,
					getMarkdownFiles: () => [srcFile, candFile],
					getAllLoadedFiles: () => [srcFile, candFile],
					getAbstractFileByPath: (p: string) => fileMap[p] ?? null,
					read: vi.fn(async (f: TFile) =>
						f.path === srcFile.path ? 'Broken [[MissingTarget]] link\n' : '',
					),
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
			indexer: { embed: embedSpy },
			settings: JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as typeof DEFAULT_SETTINGS,
		} as unknown as LuminaPlugin;

		await saveHealthReportCache(
			plugin.app,
			{
				scannedAt: Date.now(),
				totalMarkdown: 2,
				score: 85,
				totalIssues: 1,
				ragAvailable: false,
				duplicates: [],
				orphans: [],
				brokenLinks: [
					{
						targetLink: 'MissingTarget',
						sourcePaths: [srcFile.path],
						count: 1,
						candidates: [
							{
								path: candFile.path,
								basename: candFile.basename,
								score: 0.85,
								reason: 'fuzzy-name',
							},
						],
					},
				],
				tagFragments: [],
				missingFrontmatter: [],
				staleTasks: [],
				breakdown: {
					duplicates: { count: 0, penalty: 0, maxPenalty: 0, skipped: true },
					orphans: { count: 0, penalty: 0, maxPenalty: 25 },
					brokenLinks: { count: 1, penalty: 15, maxPenalty: 25 },
					tagHygiene: { count: 0, penalty: 0, maxPenalty: 25 },
					staleTasks: { count: 0, penalty: 0, maxPenalty: 25 },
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
		await new Promise((r) => setTimeout(r, 20));
		flushSync();

		(contentEl.querySelector('[data-tab="broken-links"]') as HTMLButtonElement).click();
		flushSync();

		expect(contentEl.querySelector('.lumina-health-fix-panel')).toBeNull();
		expect(contentEl.querySelector('.lumina-health-list')).not.toBeNull();

		const quickSelectBtn = contentEl.querySelector<HTMLButtonElement>(
			'.lumina-health-quick-select-btn',
		);
		expect(quickSelectBtn).not.toBeNull();
		quickSelectBtn!.click();
		flushSync();

		const openFixBtn = contentEl.querySelector<HTMLButtonElement>(
			'.lumina-health-review-btn',
		)!;
		expect(openFixBtn).not.toBeNull();
		expect(openFixBtn.disabled).toBe(false);
		openFixBtn.click();
		await new Promise((r) => setTimeout(r, 20));
		flushSync();

		expect(embedSpy).not.toHaveBeenCalled();
		expect(contentEl.querySelector('.lumina-health-fix-panel')).not.toBeNull();
		expect(contentEl.querySelector('.lumina-health-list')).toBeNull();
		const selectEl = contentEl.querySelector('select.lumina-health-review-select') as HTMLSelectElement;
		expect(selectEl).not.toBeNull();
		expect(selectEl.classList.contains('dropdown')).toBe(true);
		expect(selectEl.value).toBe(candFile.path);

		// 목록으로 버튼 클릭 시 검토 화면이 닫히고 목록 화면으로 복귀
		const backBtn = Array.from(contentEl.querySelectorAll('button')).find((b) =>
			b.textContent?.includes(t('vaultHealth.brokenLinkBackToListBtn')),
		) as HTMLButtonElement;
		expect(backBtn).toBeDefined();
		backBtn.click();
		flushSync();

		expect(contentEl.querySelector('.lumina-health-fix-panel')).toBeNull();
		expect(contentEl.querySelector('.lumina-health-list')).not.toBeNull();

		await view.onClose();
		await new Promise((r) => setTimeout(r, 10));
	});

	it('Stale Tasks 탭에서 프로젝트 전환 시 기존 인박스 선택 상태가 초기화된다', async () => {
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
		settings.projects = { activeProjectId: 'proj-a', list: projectList };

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
				workspace: { openLinkText: vi.fn() },
			},
			indexer: null,
			settings,
		} as unknown as LuminaPlugin;

		const makeStaleReport = (inboxPath: string, inboxName: string) => ({
			scannedAt: Date.now(),
			totalMarkdown: 1,
			score: 80,
			totalIssues: 1,
			ragAvailable: false,
			duplicates: [],
			orphans: [],
			brokenLinks: [],
			tagFragments: [],
			missingFrontmatter: [],
			staleTasks: [
				{
					path: inboxPath,
					basename: inboxName,
					folder: 'Inbox',
					ageDays: 40,
					mtime: Date.now() - 40 * 86_400_000,
					pendingTaskCount: 0,
					taskLines: [],
					isInboxNote: true,
				},
			],
			breakdown: {
				duplicates: { count: 0, penalty: 0, maxPenalty: 0, skipped: true },
				orphans: { count: 0, penalty: 0, maxPenalty: 25 },
				brokenLinks: { count: 0, penalty: 0, maxPenalty: 25 },
				tagHygiene: { count: 0, penalty: 0, maxPenalty: 25 },
				staleTasks: { count: 1, penalty: 20, maxPenalty: 25 },
			},
		});

		await saveHealthReportCache(
			plugin.app,
			makeStaleReport('Inbox/proj-a-item.md', 'proj-a-item'),
			{},
			'proj-a',
		);
		await saveHealthReportCache(
			plugin.app,
			makeStaleReport('Inbox/proj-b-item.md', 'proj-b-item'),
			{},
			'proj-b',
		);

		const leaf = { detach: vi.fn() } as unknown as WorkspaceLeaf;
		const view = new VaultHealthView(leaf, plugin);
		const contentEl = document.createElement('div');
		Object.assign(view as unknown as { leaf: WorkspaceLeaf; contentEl: HTMLElement }, {
			leaf,
			contentEl,
		});

		await view.onOpen();
		await new Promise((r) => setTimeout(r, 20));
		flushSync();

		(contentEl.querySelector('[data-tab="stale-tasks"]') as HTMLButtonElement).click();
		flushSync();
		(contentEl.querySelector('.lumina-health-subtab[data-subtab="inbox"]') as HTMLButtonElement).click();
		flushSync();

		const checkboxA = contentEl.querySelector('.lumina-health-checkbox') as HTMLInputElement;
		checkboxA.checked = true;
		checkboxA.dispatchEvent(new Event('change', { bubbles: true }));
		flushSync();

		const getMoveBtn = () =>
			Array.from(contentEl.querySelectorAll('button')).find((b) =>
				b.textContent?.includes(t('vaultHealth.inboxMoveBtn', { count: 0 }).split('(')[0].trim()),
			) as HTMLButtonElement;
		expect(getMoveBtn().textContent).toContain('(1)');

		// 프로젝트 B로 전환 후 선택 초기화 확인
		settings.projects.activeProjectId = 'proj-b';
		setActiveProject('proj-b');
		flushSync();
		await new Promise((r) => setTimeout(r, 20));
		flushSync();

		expect(getMoveBtn().disabled).toBe(true);
		expect(getMoveBtn().textContent).toContain('(0)');
		expect((contentEl.querySelector('.lumina-health-checkbox') as HTMLInputElement).checked).toBe(
			false,
		);

		await view.onClose();
		await new Promise((r) => setTimeout(r, 10));
	});

	it('Tag Hygiene 탭에서 추정 그룹은 접힌 details에 표시되고 대표 태그 선택 전까지 적용 버튼이 비활성화된다', async () => {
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
				workspace: { openLinkText: vi.fn() },
			},
			indexer: null,
			settings: JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as typeof DEFAULT_SETTINGS,
		} as unknown as LuminaPlugin;

		await saveHealthReportCache(
			plugin.app,
			{
				scannedAt: Date.now(),
				totalMarkdown: 2,
				score: 95,
				totalIssues: 0,
				ragAvailable: false,
				duplicates: [],
				orphans: [],
				brokenLinks: [],
				tagFragments: [],
				tagFragmentSuggestions: [
					{
						canonicalKey: 'note',
						recommendedTag: 'note',
						totalOccurrences: 2,
						affectedFiles: ['Notes/a.md', 'Notes/b.md'],
						variants: [
							{ tag: 'note', count: 1, files: ['Notes/a.md'] },
							{ tag: 'notes', count: 1, files: ['Notes/b.md'] },
						],
					},
				],
				missingFrontmatter: [],
				staleTasks: [],
				breakdown: {
					duplicates: { count: 0, penalty: 0, maxPenalty: 0, skipped: true },
					orphans: { count: 0, penalty: 0, maxPenalty: 25 },
					brokenLinks: { count: 0, penalty: 0, maxPenalty: 25 },
					tagHygiene: { count: 0, penalty: 0, maxPenalty: 25 },
					staleTasks: { count: 0, penalty: 0, maxPenalty: 25 },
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
		await new Promise((r) => setTimeout(r, 20));
		flushSync();

		(contentEl.querySelector('[data-tab="tags"]') as HTMLButtonElement).click();
		flushSync();

		// 서브탭 카운트는 확정 그룹 기준 0
		const subTabBtn = contentEl.querySelector('.lumina-health-subtab') as HTMLButtonElement;
		expect(subTabBtn.textContent).toContain('(0)');

		// 추정 그룹 details가 기본 접힘 상태로 렌더링됨
		const details = contentEl.querySelector(
			'details.lumina-health-suggested-section',
		) as HTMLDetailsElement;
		expect(details).not.toBeNull();
		expect(details.open).toBe(false);

		const applyBtn = Array.from(details.querySelectorAll('button')).find((b) =>
			b.textContent?.includes(t('vaultHealth.proTagNormalizeBtn')),
		) as HTMLButtonElement;
		expect(applyBtn.disabled).toBe(true);
		expect(details.textContent).toContain(t('vaultHealth.tagSuggestedSelectFirst'));

		// 태그 칩을 직접 선택하면 적용 버튼 활성화
		const noteChip = Array.from(details.querySelectorAll('.lumina-health-variant-chip')).find((b) =>
			b.textContent?.includes('#note'),
		) as HTMLButtonElement;
		noteChip.click();
		flushSync();

		expect(applyBtn.disabled).toBe(false);

		await view.onClose();
		await new Promise((r) => setTimeout(r, 10));
	});

	it('무료(Free) 상태에서 깨진 링크 탭은 로컬 후보 기반 개별 1건 Diff 미리보기와 수정을 허용하고 RAG·일괄 수정은 Pro 잠금을 유지한다', async () => {
		setReleasedFeatures(['vault-health']);
		const upgradeSpy = vi.spyOn(proUpgradeModal, 'requestProUpgrade').mockImplementation(() => {});

		const srcFile = Object.assign(new TFile(), {
			path: 'Notes/source.md',
			name: 'source.md',
			basename: 'source',
			extension: 'md',
			stat: { ctime: 0, mtime: 0, size: 50 },
		});
		const candFile = Object.assign(new TFile(), {
			path: 'Notes/Candidate.md',
			name: 'Candidate.md',
			basename: 'Candidate',
			extension: 'md',
			stat: { ctime: 0, mtime: 0, size: 50 },
		});
		let srcContent = 'Link to [[MissingTarget]].\n';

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
		const plugin = {
			app: {
				vault: {
					configDir: '.obsidian',
					adapter,
					getMarkdownFiles: () => [srcFile, candFile],
					getAllLoadedFiles: () => [srcFile, candFile],
					getAbstractFileByPath: (p: string) => {
						if (p === srcFile.path) return srcFile;
						if (p === candFile.path) return candFile;
						return null;
					},
					read: vi.fn(async (f: TFile) => (f.path === srcFile.path ? srcContent : '')),
					modify: vi.fn(async (f: TFile, next: string) => {
						if (f.path === srcFile.path) srcContent = next;
					}),
					on: vi.fn(() => ({})),
					offref: vi.fn(),
				},
				workspace: {
					onLayoutReady: (cb: () => void) => cb(),
				},
				metadataCache: {
					resolvedLinks: {},
					unresolvedLinks: {},
					getFileCache: () => null,
					on: vi.fn(() => ({})),
					offref: vi.fn(),
				},
			},
			settings,
		} as unknown as LuminaPlugin;

		await saveHealthReportCache(
			plugin.app,
			{
				scannedAt: Date.now(),
				totalMarkdown: 2,
				score: 85,
				totalIssues: 1,
				ragAvailable: false,
				duplicates: [],
				orphans: [],
				brokenLinks: [
					{
						targetLink: 'MissingTarget',
						sourcePaths: [srcFile.path],
						count: 1,
						candidates: [
							{
								path: candFile.path,
								basename: candFile.basename,
								score: 0.9,
								reason: 'fuzzy-name',
							},
						],
					},
				],
				tagFragments: [],
				missingFrontmatter: [],
				staleTasks: [],
				breakdown: {
					duplicates: { count: 0, penalty: 0, maxPenalty: 0, skipped: true },
					orphans: { count: 0, penalty: 0, maxPenalty: 25 },
					brokenLinks: { count: 1, penalty: 15, maxPenalty: 25 },
					tagHygiene: { count: 0, penalty: 0, maxPenalty: 25 },
					staleTasks: { count: 0, penalty: 0, maxPenalty: 25 },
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
		await new Promise((r) => setTimeout(r, 20));
		flushSync();

		(contentEl.querySelector('[data-tab="broken-links"]') as HTMLButtonElement).click();
		flushSync();

		// 1) 상단 일괄 수정 선택 버튼은 여전히 Pro 잠금
		const openBulkFixBtn = Array.from(contentEl.querySelectorAll('button')).find((b) =>
			b.textContent?.includes(t('vaultHealth.brokenLinkOpenFixBtn')),
		) as HTMLButtonElement;
		expect(openBulkFixBtn.textContent).toContain('🔒');
		openBulkFixBtn.click();
		expect(upgradeSpy).toHaveBeenCalledTimes(1);

		// 2) 카드 내 단건 Diff 미리보기 버튼은 무료 동작
		const singlePreviewBtn = contentEl.querySelector(
			'.lumina-health-single-preview-btn',
		) as HTMLButtonElement;
		expect(singlePreviewBtn).not.toBeNull();
		singlePreviewBtn.click();
		await new Promise((r) => setTimeout(r, 20));
		flushSync();

		expect(contentEl.querySelector('.lumina-health-single-preview')).not.toBeNull();

		// 3) 카드 내 단건 수정 버튼은 무료로 파일 치환 + 히스토리 기록 수행
		const singleApplyBtn = contentEl.querySelector(
			'.lumina-health-single-apply-btn',
		) as HTMLButtonElement;
		expect(singleApplyBtn).not.toBeNull();
		singleApplyBtn.click();
		await new Promise((r) => setTimeout(r, 20));
		flushSync();

		expect(srcContent).toBe('Link to [[Candidate]].\n');
		expect(getBatchState().history).toHaveLength(1);
		expect(upgradeSpy).toHaveBeenCalledTimes(1);

		await view.onClose();
		await new Promise((r) => setTimeout(r, 10));
	});

	it('깨진 링크 탭에서 후보 변경 시 단건 미리보기를 초기화하고 HealthPreviewStaleError 시 최신 diff를 다시 표시하며 Pro 일괄 워크스페이스 전환 시 단건 행을 숨긴다', async () => {
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['vault-health']),
		});

		const srcFile = Object.assign(new TFile(), {
			path: 'Notes/source.md',
			name: 'source.md',
			basename: 'source',
			extension: 'md',
			stat: { ctime: 0, mtime: 100, size: 50 },
		});
		const candA = Object.assign(new TFile(), {
			path: 'Notes/CandidateA.md',
			name: 'CandidateA.md',
			basename: 'CandidateA',
			extension: 'md',
			stat: { ctime: 0, mtime: 100, size: 50 },
		});
		const candB = Object.assign(new TFile(), {
			path: 'Notes/CandidateB.md',
			name: 'CandidateB.md',
			basename: 'CandidateB',
			extension: 'md',
			stat: { ctime: 0, mtime: 100, size: 50 },
		});

		let srcContent = 'Link to [[MissingTarget]].\n';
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
		const plugin = {
			app: {
				vault: {
					configDir: '.obsidian',
					adapter,
					getMarkdownFiles: () => [srcFile, candA, candB],
					getAllLoadedFiles: () => [srcFile, candA, candB],
					getAbstractFileByPath: (p: string) => {
						if (p === srcFile.path) return srcFile;
						if (p === candA.path) return candA;
						if (p === candB.path) return candB;
						return null;
					},
					read: vi.fn(async (f: TFile) => (f.path === srcFile.path ? srcContent : '')),
					modify: vi.fn(async (f: TFile, next: string) => {
						if (f.path === srcFile.path) srcContent = next;
					}),
					on: vi.fn(() => ({})),
					offref: vi.fn(),
				},
				workspace: {
					onLayoutReady: (cb: () => void) => cb(),
				},
				metadataCache: {
					resolvedLinks: {},
					unresolvedLinks: {},
					getFileCache: () => null,
					on: vi.fn(() => ({})),
					offref: vi.fn(),
				},
			},
			settings,
		} as unknown as LuminaPlugin;

		const { saveHealthReportCache } = await import('../healthReportPersistence');
		await saveHealthReportCache(
			plugin.app,
			{
				scannedAt: Date.now(),
				totalMarkdown: 3,
				score: 85,
				totalIssues: 1,
				ragAvailable: false,
				duplicates: [],
				orphans: [],
				brokenLinks: [
					{
						targetLink: 'MissingTarget',
						sourcePaths: [srcFile.path],
						count: 1,
						candidates: [
							{ path: candA.path, basename: candA.basename, score: 0.9, reason: 'fuzzy-name' },
							{ path: candB.path, basename: candB.basename, score: 0.8, reason: 'fuzzy-name' },
						],
					},
				],
				tagFragments: [],
				missingFrontmatter: [],
				staleTasks: [],
				breakdown: {
					duplicates: { count: 0, penalty: 0, maxPenalty: 0, skipped: true },
					orphans: { count: 0, penalty: 0, maxPenalty: 25 },
					brokenLinks: { count: 1, penalty: 15, maxPenalty: 25 },
					tagHygiene: { count: 0, penalty: 0, maxPenalty: 25 },
					staleTasks: { count: 0, penalty: 0, maxPenalty: 25 },
				},
			},
			{},
			plugin.settings.projects?.activeProjectId ?? '',
		);

		const leaf = { detach: vi.fn() } as unknown as WorkspaceLeaf;
		const view = new VaultHealthView(leaf, plugin);
		const contentEl = document.createElement('div');
		Object.assign(view as unknown as { leaf: WorkspaceLeaf; contentEl: HTMLElement }, { leaf, contentEl });

		await view.onOpen();
		await new Promise((r) => setTimeout(r, 20));
		flushSync();

		(contentEl.querySelector('[data-tab="broken-links"]') as HTMLButtonElement).click();
		flushSync();

		// 1) 단건 미리보기 후 후보 셀렉트 변경 시 미리보기 초기화
		(contentEl.querySelector('.lumina-health-single-preview-btn') as HTMLButtonElement).click();
		await new Promise((r) => setTimeout(r, 20));
		flushSync();
		expect(contentEl.querySelector('.lumina-health-single-preview')).not.toBeNull();

		const selectEl = contentEl.querySelector('.lumina-health-single-select') as HTMLSelectElement;
		selectEl.value = candB.path;
		selectEl.dispatchEvent(new Event('change', { bubbles: true }));
		flushSync();
		expect(contentEl.querySelector('.lumina-health-single-preview')).toBeNull();

		// 2) 단건 적용 시 외부 mtime 변경(HealthPreviewStaleError) 발생 시 최신 미리보기 자동 재렌더링
		(contentEl.querySelector('.lumina-health-single-preview-btn') as HTMLButtonElement).click();
		await new Promise((r) => setTimeout(r, 20));
		flushSync();

		srcFile.stat.mtime = 999;
		srcContent = 'Updated externally with [[MissingTarget]].\n';
		(contentEl.querySelector('.lumina-health-single-apply-btn') as HTMLButtonElement).click();
		await new Promise((r) => setTimeout(r, 30));
		flushSync();
		expect(contentEl.querySelector('.lumina-health-single-preview')).not.toBeNull();

		// 3) Pro 일괄 수정 화면 전환 시 단건 수정 행 숨김
		const quickSelectBtn = contentEl.querySelector<HTMLButtonElement>(
			'.lumina-health-quick-select-btn',
		)!;
		quickSelectBtn.click();
		flushSync();

		const openBulkFixBtn = contentEl.querySelector<HTMLButtonElement>(
			'.lumina-health-review-btn',
		)!;
		openBulkFixBtn.click();
		await new Promise((r) => setTimeout(r, 20));
		flushSync();
		expect(contentEl.querySelector('.lumina-health-fix-panel')).not.toBeNull();
		expect(contentEl.querySelector('.lumina-health-single-fix-row')).toBeNull();

		await view.onClose();
		await new Promise((r) => setTimeout(r, 10));
	});
});

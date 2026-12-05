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
import { resetHealthStore } from '../../../core/store/healthStore';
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
});

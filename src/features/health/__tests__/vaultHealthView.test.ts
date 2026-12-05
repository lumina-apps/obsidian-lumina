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
});

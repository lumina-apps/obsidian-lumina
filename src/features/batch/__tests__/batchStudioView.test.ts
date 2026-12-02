import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { flushSync } from 'svelte';
import { TFile, type WorkspaceLeaf } from 'obsidian';
import type LuminaPlugin from '../../../main';
import { DEFAULT_SETTINGS } from '../../../core/settings/defaultSettings';
import { resetBatchStore } from '../../../core/store/batchStore';
import {
	resetEntitlementState,
	setEntitlementState,
	setReleasedFeatures,
} from '../../../core/store/entitlementStore';
import { BatchStudioView } from '../batchStudioView';

describe('BatchStudioView 권한 가드', () => {
	beforeEach(() => {
		resetEntitlementState();
		resetBatchStore();
	});

	afterEach(() => {
		resetEntitlementState();
		resetBatchStore();
		vi.restoreAllMocks();
	});

	it('Pro 권한이 비활성화된 상태에서 onOpen이 호출되면 UI를 마운트하지 않고 즉시 leaf.detach()한다', async () => {
		setReleasedFeatures([]);
		const detach = vi.fn();
		const leaf = { detach } as unknown as WorkspaceLeaf;
		const plugin = {} as LuminaPlugin;
		const view = new BatchStudioView(leaf, plugin);
		const contentEl = document.createElement('div');
		Object.assign(view as unknown as { leaf: WorkspaceLeaf; contentEl: HTMLElement }, {
			leaf,
			contentEl,
		});

		await view.onOpen();

		expect(detach).toHaveBeenCalledTimes(1);
		expect(contentEl.childElementCount).toBe(0);
	});

	it('Pro 권한이 활성화된 상태에서 onOpen이 호출되면 BatchStudioPanel UI를 정상 마운트하고 onClose에서 정리한다', async () => {
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['batch-studio']),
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

		const view = new BatchStudioView(leaf, plugin);
		const contentEl = document.createElement('div');
		Object.assign(view as unknown as { leaf: WorkspaceLeaf; contentEl: HTMLElement }, {
			leaf,
			contentEl,
		});

		await view.onOpen();
		flushSync();

		expect(detach).not.toHaveBeenCalled();
		expect(contentEl.querySelector('.lumina-batch-studio')).not.toBeNull();
		expect(contentEl.querySelectorAll('.lumina-batch-recipe-tab')).toHaveLength(5);
		const mainTabs = contentEl.querySelectorAll('.lumina-batch-main-tab');
		expect(mainTabs).toHaveLength(4);

		// 두 번째 메인 탭('고아 노트') 클릭 시 BatchOrphanTab 마운트 확인
		(mainTabs[1] as HTMLButtonElement).click();
		flushSync();
		expect(contentEl.querySelector('.lumina-orphan-tab')).not.toBeNull();

		// 작업 공간 탭으로 돌아와 폴더 이동 -> 태그 조건별 이동 행 구조 확인
		(mainTabs[0] as HTMLButtonElement).click();
		flushSync();
		const recipeTabs = contentEl.querySelectorAll('.lumina-batch-recipe-tab');
		(recipeTabs[4] as HTMLButtonElement).click();
		flushSync();
		const moveModeSelect = contentEl.querySelector('#lumina-batch-move-mode') as HTMLSelectElement;
		expect(moveModeSelect).not.toBeNull();
		moveModeSelect.value = 'by-tag';
		moveModeSelect.dispatchEvent(new Event('change', { bubbles: true }));
		flushSync();

		const tagMapRow = contentEl.querySelector('.lumina-batch-field-split.is-tag-mapping');
		expect(tagMapRow).not.toBeNull();
		expect(tagMapRow?.querySelector('input.lumina-batch-input')).not.toBeNull();
		expect(tagMapRow?.querySelector('.lumina-folder-select')).not.toBeNull();
		expect(tagMapRow?.querySelector('button.lumina-batch-btn')).not.toBeNull();

		await view.onClose();
	});

	it('이미 Batch Studio 뷰가 열려 있으면 activateMainView가 새 탭을 만들지 않고 기존 리프를 활성화한다(ENT-03)', async () => {
		const { activateMainView } = await import('../../../core/views/viewHelper');
		const { BATCH_STUDIO_VIEW_TYPE } = await import('../batchStudioView');

		const existingLeaf = { id: 'existing-batch-leaf' } as unknown as WorkspaceLeaf;
		const revealLeaf = vi.fn(async () => undefined);
		const getLeaf = vi.fn();
		const workspace = {
			getLeavesOfType: vi.fn((type: string) =>
				type === BATCH_STUDIO_VIEW_TYPE ? [existingLeaf] : [],
			),
			revealLeaf,
			getLeaf,
		};

		await activateMainView(workspace as unknown as Parameters<typeof activateMainView>[0], BATCH_STUDIO_VIEW_TYPE);

		expect(revealLeaf).toHaveBeenCalledTimes(1);
		expect(revealLeaf).toHaveBeenCalledWith(existingLeaf);
		expect(getLeaf).not.toHaveBeenCalled();
	});
});

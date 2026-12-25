/** @vitest-environment jsdom */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { WorkspaceLeaf } from 'obsidian';
import type LuminaPlugin from '../../../main';
import {
	resetEntitlementState,
	setReleasedFeatures,
} from '../../../core/store/entitlementStore';
import { DAILY_HUB_VIEW_TYPE } from '../../../shared/constants/viewTypes';
import { debugLogger } from '../../../shared/debugLogger';
import { t } from '../../../shared/locales/helpers';
import { DailyNoteManager } from '../dailyNoteManager';
import { DEFAULT_SETTINGS } from '../../../core/settings/defaultSettings';
import { DailyHubView } from './DailyHubView';

function createMockLeaf(): { leaf: WorkspaceLeaf; detach: ReturnType<typeof vi.fn> } {
	const detach = vi.fn();
	const leaf = { detach } as unknown as WorkspaceLeaf;
	return { leaf, detach };
}

function createMockPlugin(): {
	plugin: LuminaPlugin;
	ensureDailyNoteManager: ReturnType<typeof vi.fn>;
	cancelSpy: ReturnType<typeof vi.fn>;
} {
	const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as LuminaPlugin['settings'];
	const cancelSpy = vi.fn();
	const plugin = {
		app: {
			vault: {
				getName: () => 'TestVault',
				getAbstractFileByPath: vi.fn(() => null),
				adapter: {
					exists: vi.fn().mockResolvedValue(false),
					read: vi.fn().mockResolvedValue(''),
				},
			},
			workspace: {
				getLeaf: vi.fn(() => ({ openFile: vi.fn().mockResolvedValue(undefined) })),
				getLeavesOfType: vi.fn(() => []),
			},
		},
		settings,
		dailyNoteManager: null as DailyNoteManager | null,
		ensureDailyNoteManager: vi.fn(),
	} as unknown as LuminaPlugin;

	const manager = new DailyNoteManager(plugin);
	vi.spyOn(manager, 'cancelActiveRunIfNoOtherViews').mockImplementation(cancelSpy);
	plugin.dailyNoteManager = manager;
	vi.mocked(plugin.ensureDailyNoteManager).mockResolvedValue(manager);

	return {
		plugin,
		ensureDailyNoteManager: vi.mocked(plugin.ensureDailyNoteManager),
		cancelSpy,
	};
}

function createView(leaf: WorkspaceLeaf, plugin: LuminaPlugin): DailyHubView {
	const view = new DailyHubView(leaf, plugin);
	const mutable = view as unknown as { leaf: WorkspaceLeaf; contentEl: HTMLDivElement };
	mutable.leaf = leaf;
	mutable.contentEl = document.createElement('div');
	return view;
}

describe('DailyHubView', () => {
	beforeEach(() => {
		resetEntitlementState();
		setReleasedFeatures(['daily-note']);
	});

	afterEach(() => {
		vi.restoreAllMocks();
		resetEntitlementState();
	});

	it('getViewType, getDisplayText, getIcon을 올바르게 반환한다', () => {
		const { leaf } = createMockLeaf();
		const { plugin } = createMockPlugin();
		const view = createView(leaf, plugin);

		expect(view.getViewType()).toBe(DAILY_HUB_VIEW_TYPE);
		expect(view.getDisplayText()).toBe(t('dailyNote.hub.title'));
		expect(view.getIcon()).toBe('lumina-daily-note');
	});

	it('daily-note 권한이 없으면 ensureDailyNoteManager를 호출하지 않고 leaf를 detach한다', async () => {
		setReleasedFeatures([]);
		const { leaf, detach } = createMockLeaf();
		const { plugin, ensureDailyNoteManager } = createMockPlugin();
		const view = createView(leaf, plugin);

		await view.onOpen();

		expect(detach).toHaveBeenCalledTimes(1);
		expect(ensureDailyNoteManager).not.toHaveBeenCalled();
	});

	it('ensureDailyNoteManager가 null을 반환하거나 실패하면 에러 로그 후 leaf를 detach한다', async () => {
		const warnFree = createMockLeaf();
		const nullCtx = createMockPlugin();
		nullCtx.ensureDailyNoteManager.mockResolvedValueOnce(null);
		const nullView = createView(warnFree.leaf, nullCtx.plugin);
		await nullView.onOpen();
		expect(warnFree.detach).toHaveBeenCalledTimes(1);

		const errSpy = vi.spyOn(debugLogger, 'logError').mockImplementation(() => {});
		const errLeaf = createMockLeaf();
		const errCtx = createMockPlugin();
		errCtx.ensureDailyNoteManager.mockRejectedValueOnce(new Error('manager boom'));
		const errView = createView(errLeaf.leaf, errCtx.plugin);
		await errView.onOpen();

		expect(errSpy).toHaveBeenCalledTimes(1);
		expect(errLeaf.detach).toHaveBeenCalledTimes(1);
	});

	it('onOpen에서 DailyHubPanel을 마운트하고 onClose에서 언마운트·취소 확인·contentEl 비우기를 수행한다', async () => {
		const { leaf, detach } = createMockLeaf();
		const { plugin, ensureDailyNoteManager, cancelSpy } = createMockPlugin();
		const view = createView(leaf, plugin);

		await view.onOpen();

		expect(detach).not.toHaveBeenCalled();
		expect(ensureDailyNoteManager).toHaveBeenCalledTimes(1);
		expect(view.contentEl.classList.contains('lumina-daily-hub-view')).toBe(true);
		expect(view.contentEl.querySelector('.lumina-daily-hub')).not.toBeNull();

		await view.onClose();

		expect(cancelSpy).toHaveBeenCalledWith(leaf);
		expect(view.contentEl.children.length).toBe(0);
	});
});

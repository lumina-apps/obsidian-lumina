import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { WorkspaceLeaf } from 'obsidian';
import type LuminaPlugin from '../../main';
import { getDailyState, patchDailyState, resetDailyStore } from '../../core/store/dailyStore';
import { resetEntitlementState, setReleasedFeatures } from '../../core/store/entitlementStore';
import * as viewHelper from '../../core/views/viewHelper';
import { DAILY_HUB_VIEW_TYPE } from '../../shared/constants/viewTypes';
import { DailyNoteManager } from './dailyNoteManager';
import * as dailyRollupService from './dailyRollupService';

function createMockPlugin(leaves: WorkspaceLeaf[] = []): LuminaPlugin {
	return {
		app: {
			vault: {
				getAbstractFileByPath: vi.fn(() => null),
			},
			workspace: {
				getLeavesOfType: vi.fn(() => leaves),
				getLeaf: vi.fn(() => ({ openFile: vi.fn().mockResolvedValue(undefined) })),
			},
		},
		settings: {},
	} as unknown as LuminaPlugin;
}

describe('DailyNoteManager', () => {
	beforeEach(() => {
		resetEntitlementState();
		resetDailyStore();
	});

	afterEach(() => {
		vi.restoreAllMocks();
		resetDailyStore();
	});

	it('openHub는 권한 활성 시 activeTab을 설정하고 메인 탭 뷰를 활성화한다', async () => {
		const activateSpy = vi.spyOn(viewHelper, 'activateMainView').mockResolvedValue(undefined);
		const plugin = createMockPlugin();
		const manager = new DailyNoteManager(plugin);
		manager.init();

		await manager.openHub('rollup');

		expect(getDailyState().activeTab).toBe('rollup');
		expect(activateSpy).toHaveBeenCalledWith(plugin.app.workspace, DAILY_HUB_VIEW_TYPE);
	});

	it('openHub는 daily-note 권한이 없으면 무시한다', async () => {
		setReleasedFeatures([]);
		const activateSpy = vi.spyOn(viewHelper, 'activateMainView').mockResolvedValue(undefined);
		const plugin = createMockPlugin();
		const manager = new DailyNoteManager(plugin);
		manager.init();

		await manager.openHub('rollup');

		expect(getDailyState().activeTab).toBe('briefing');
		expect(activateSpy).not.toHaveBeenCalled();
	});

	it('cancelActiveRunIfNoOtherViews는 다른 Daily Hub 탭이 없을 때만 진행 중인 실행을 중단한다', async () => {
		const leafA = { id: 'a' } as unknown as WorkspaceLeaf;
		const leafB = { id: 'b' } as unknown as WorkspaceLeaf;
		let capturedSignal: AbortSignal | undefined;

		vi.spyOn(dailyRollupService, 'generatePeriodicRollup').mockImplementation(
			async (_plugin, params) => {
				capturedSignal = params.signal;
				return new Promise((_resolve, reject) => {
					params.signal?.addEventListener('abort', () => {
						const err = new Error('aborted');
						err.name = 'AbortError';
						reject(err);
					});
				});
			},
		);

		// 다른 탭(leafB)이 열려 있으면 leafA를 닫아도 취소하지 않음
		const pluginWithTwo = createMockPlugin([leafA, leafB]);
		const manager = new DailyNoteManager(pluginWithTwo);
		manager.init();
		patchDailyState({ startDate: '2026-12-19', endDate: '2026-12-25', rollupPeriod: 'weekly' });
		const runPromise = manager.runRollupInHub();
		await Promise.resolve();

		manager.cancelActiveRunIfNoOtherViews(leafA);
		expect(capturedSignal?.aborted).toBe(false);

		// 마지막 탭만 남아 있으면 취소됨
		vi.mocked(pluginWithTwo.app.workspace.getLeavesOfType).mockReturnValue([leafA]);
		manager.cancelActiveRunIfNoOtherViews(leafA);
		expect(capturedSignal?.aborted).toBe(true);
		await runPromise;
	});
});

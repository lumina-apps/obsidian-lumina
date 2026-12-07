import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type LuminaPlugin from '../../../main';
import { DEFAULT_SETTINGS } from '../../../core/settings/defaultSettings';
import {
	resetEntitlementState,
	setEntitlementState,
	setReleasedFeatures,
} from '../../../core/store/entitlementStore';
import {
	addSplitTurn,
	getSplitChatState,
	initSplitSlots,
	resetSplitChat,
	setSplitSessionMeta,
} from '../../../core/store/splitChatStore';
import * as historyModule from '../history';
import * as splitHistory from './splitHistory';
import { SplitHistoryService } from './splitHistoryService';

function createPlugin(autoSaveHistory = true): LuminaPlugin {
	const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as typeof DEFAULT_SETTINGS;
	settings.chat.autoSaveHistory = autoSaveHistory;
	settings.connections.taskProviderId = 'task-p';
	settings.connections.taskModelId = 'task-m';
	settings.connections.providers = [
		{
			id: 'task-p',
			type: 'openai',
			credential: 'sk-task',
			availableModels: ['task-m'],
			isVerified: true,
		},
		{
			id: 'p1',
			type: 'openai',
			credential: 'sk-1',
			availableModels: ['gpt-4o'],
			isVerified: true,
		},
	];

	return {
		app: {
			vault: { getAbstractFileByPath: vi.fn() },
			workspace: { getActiveFile: vi.fn().mockReturnValue(null) },
		},
		settings,
		saveSettings: vi.fn().mockResolvedValue(undefined),
	} as unknown as LuminaPlugin;
}

function seedTurn(): void {
	initSplitSlots([
		{ slotId: 's1', label: 'S1', providerId: 'p1', modelId: 'gpt-4o' },
	]);
	addSplitTurn({
		id: 't1',
		userMessage: {
			id: 'u1',
			role: 'user',
			content: '첫 번째 비교 질문',
			isStreaming: false,
			timestamp: 1000,
		},
		ragStep: null,
		responses: {
			s1: {
				slotId: 's1',
				providerId: 'p1',
				modelId: 'gpt-4o',
				status: 'done',
				content: '응답',
				metrics: { startedAt: 1000, finishedAt: 1100 },
			},
		},
		isRevealed: true,
	});
}

describe('SplitHistoryService', () => {
	let onResetSpy: ReturnType<typeof vi.fn<() => void>>;
	let service: SplitHistoryService;

	beforeEach(() => {
		vi.useFakeTimers();
		resetSplitChat(true);
		resetEntitlementState();
		setReleasedFeatures(['split-chat']);
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['split-chat']),
		});
		onResetSpy = vi.fn();
		service = new SplitHistoryService(createPlugin(true), onResetSpy);
	});

	afterEach(() => {
		service.destroy();
		vi.useRealTimers();
		resetSplitChat(true);
		resetEntitlementState();
		vi.restoreAllMocks();
	});

	it('scheduleAutoSave()는 800ms 디바운스 후 저장하며 연속 호출 시 마지막 호출만 실행한다', async () => {
		seedTurn();
		setSplitSessionMeta('sess-1', '제목');
		const saveSpy = vi.spyOn(splitHistory, 'saveSplitSession').mockResolvedValue(undefined);

		service.scheduleAutoSave();
		await vi.advanceTimersByTimeAsync(500);
		service.scheduleAutoSave();
		await vi.advanceTimersByTimeAsync(799);
		expect(saveSpy).not.toHaveBeenCalled();

		await vi.advanceTimersByTimeAsync(1);
		expect(saveSpy).toHaveBeenCalledTimes(1);
	});

	it('saveCurrentHistory() 동시 호출 시 _pendingSave로 직렬화하여 2회 저장을 보장한다', async () => {
		seedTurn();
		setSplitSessionMeta('sess-concurrent', '동시성 제목');

		let releaseFirstSave!: () => void;
		const firstGate = new Promise<void>((res) => {
			releaseFirstSave = res;
		});

		let callCount = 0;
		const saveSpy = vi.spyOn(splitHistory, 'saveSplitSession').mockImplementation(async () => {
			callCount++;
			if (callCount === 1) {
				await firstGate;
			}
		});

		const firstCall = service.saveCurrentHistory();
		// 첫 저장 진행 중 두 번째 저장 요청 -> _pendingSave 예약
		await service.saveCurrentHistory();
		expect(saveSpy).toHaveBeenCalledTimes(1);

		releaseFirstSave();
		await firstCall;
		await Promise.resolve();
		await Promise.resolve();

		expect(saveSpy).toHaveBeenCalledTimes(2);
	});

	it('세션 제목이 없으면 Task 모델 → 슬롯 모델 → generateTitle 순으로 폴백해 제목을 생성한다', async () => {
		seedTurn();
		const saveSpy = vi.spyOn(splitHistory, 'saveSplitSession').mockResolvedValue(undefined);
		const llmTitleSpy = vi
			.spyOn(historyModule, 'generateTitleWithLLM')
			.mockRejectedValueOnce(new Error('task model error'))
			.mockResolvedValueOnce('슬롯 모델 제목');

		await service.saveCurrentHistory();

		expect(llmTitleSpy).toHaveBeenCalledTimes(2);
		expect(saveSpy.mock.calls[0][1].title).toBe('슬롯 모델 제목');
		expect(getSplitChatState().sessionTitle).toBe('슬롯 모델 제목');
	});

	it('모두 실패 시 로컬 generateTitle로 폴백한다', async () => {
		seedTurn();
		const saveSpy = vi.spyOn(splitHistory, 'saveSplitSession').mockResolvedValue(undefined);
		vi.spyOn(historyModule, 'generateTitleWithLLM').mockRejectedValue(new Error('all fail'));
		const localTitleSpy = vi.spyOn(historyModule, 'generateTitle').mockReturnValue('로컬 폴백 제목');

		await service.saveCurrentHistory();

		expect(localTitleSpy).toHaveBeenCalledTimes(1);
		expect(saveSpy.mock.calls[0][1].title).toBe('로컬 폴백 제목');
	});

	it('destroy()는 대기 중인 autoSaveTimer를 취소하고 권한 활성 시 즉시 저장한다', async () => {
		seedTurn();
		setSplitSessionMeta('sess-flush', '언로드 저장');
		const saveSpy = vi.spyOn(splitHistory, 'saveSplitSession').mockResolvedValue(undefined);

		service.scheduleAutoSave();
		expect(saveSpy).not.toHaveBeenCalled();

		service.destroy();
		await Promise.resolve();
		await Promise.resolve();

		expect(saveSpy).toHaveBeenCalledTimes(1);
	});

	it('destroy() 시 split-chat 권한이 비활성화되어 있으면 예약된 자동저장을 flush하지 않는다', async () => {
		seedTurn();
		setSplitSessionMeta('sess-no-flush', '비활성');
		const saveSpy = vi.spyOn(splitHistory, 'saveSplitSession').mockResolvedValue(undefined);

		service.scheduleAutoSave();
		resetEntitlementState();
		setReleasedFeatures([]);

		service.destroy();
		await vi.advanceTimersByTimeAsync(1000);

		expect(saveSpy).not.toHaveBeenCalled();
	});
});

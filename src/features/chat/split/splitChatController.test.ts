import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { get } from 'svelte/store';
import type LuminaPlugin from '../../../main';
import { DEFAULT_SETTINGS } from '../../../core/settings/defaultSettings';
import {
	resetEntitlementState,
	setEntitlementState,
	setReleasedFeatures,
} from '../../../core/store/entitlementStore';
import {
	getSplitChatState,
	initSplitSlots,
	resetSplitChat,
	setSplitContextMode,
	setSplitMode,
	setSplitTurnWinner,
} from '../../../core/store/splitChatStore';
import { messages, sessionModelId, sessionProviderId, resetChat } from '../../../core/store/chatStore';
import * as contextBuilder from '../utils/contextBuilder';
import * as splitExecutor from './splitLlmExecutor';
import * as splitHistory from './splitHistory';
import * as viewHelper from '../../../core/views/viewHelper';
import * as proUpgradeModal from '../../../shared/utils/proUpgradeModal';
import { SplitChatController } from './splitChatController';
import { buildSlotHistory } from './splitTurnProjection';
import type { SplitTurn } from '../../../shared/types/splitChat.types';

function createMockPlugin() {
	const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as typeof DEFAULT_SETTINGS;
	settings.chat.autoSaveHistory = false;
	settings.connections.providers = [
		{
			id: 'p1',
			type: 'openai',
			credential: 'sk-1',
			availableModels: ['gpt-4o'],
			isVerified: true,
		},
		{
			id: 'p2',
			type: 'anthropic',
			credential: 'sk-2',
			availableModels: ['claude-sonnet'],
			isVerified: true,
		},
	];

	return {
		app: {
			vault: {
				getAbstractFileByPath: vi.fn(),
			},
			workspace: {
				getActiveFile: vi.fn().mockReturnValue(null),
			},
		},
		settings,
		saveSettings: vi.fn().mockResolvedValue(undefined),
	} as unknown as LuminaPlugin;
}

describe('splitChatController', () => {
	let plugin: LuminaPlugin;
	let ctrl: SplitChatController;

	beforeEach(() => {
		resetEntitlementState();
		resetSplitChat(false);
		resetChat();
		plugin = createMockPlugin();
		ctrl = new SplitChatController(plugin);
		initSplitSlots([
			{ slotId: 's1', label: 'A', providerId: 'p1', modelId: 'gpt-4o' },
			{ slotId: 's2', label: 'B', providerId: 'p2', modelId: 'claude-sonnet' },
		]);
	});

	afterEach(() => {
		vi.useRealTimers();
		ctrl.destroy();
		vi.restoreAllMocks();
	});

	it('Pro 권한이 비활성화된 경우 sendPrompt·retry·promote·history 호출이 모두 차단된다', async () => {
		setReleasedFeatures([]);
		const prepSpy = vi.spyOn(contextBuilder, 'prepareSharedTurnContext');
		await ctrl.sendPrompt('차단 테스트', []);
		expect(prepSpy).not.toHaveBeenCalled();
		expect(getSplitChatState().turns).toHaveLength(0);

		expect(await ctrl.fetchHistorySessions()).toEqual([]);
		expect(await ctrl.promoteToSingleChat('s1')).toBe(false);
		expect(await ctrl.exportCurrentComparison()).toBe(false);
	});

	it('Pro 활성 시 공유 컨텍스트를 1회만 준비하고 부분 실패를 격리하며 개별 재시도가 가능하다', async () => {
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['split-chat']),
		});

		const prepSpy = vi.spyOn(contextBuilder, 'prepareSharedTurnContext').mockResolvedValue({
			attachmentContext: '',
			multimodalImages: [],
			failedAttachments: [],
			ragContext: '공유 RAG 컨텍스트',
			ragChunksForLog: undefined,
			activeFilePath: undefined,
			activeFileTitle: undefined,
			attachments: [],
			ragSkipReason: null,
			historyTurnsUsed: 0,
			summaryApplied: false,
			historyAttachmentsRestored: 0,
		});

		const execSpy = vi
			.spyOn(splitExecutor, 'executeSplitSlotCall')
			.mockImplementation(async (params) => {
				if (params.slot.slotId === 's1') {
					return {
						content: 'GPT 응답 성공',
						tokenUsage: { inputTokens: 10, outputTokens: 20, totalTokens: 30 },
						hasTokenLimitBeenHit: false,
						metrics: { startedAt: 1000, finishedAt: 1500, durationMs: 500, tokensPerSecond: 40 },
					};
				}
				throw new Error('HTTP 429 rate limit');
			});

		await ctrl.sendPrompt('병렬 질문', []);

		expect(prepSpy).toHaveBeenCalledTimes(1);
		expect(execSpy).toHaveBeenCalledTimes(2);

		const state = getSplitChatState();
		expect(state.turns).toHaveLength(1);
		const turn = state.turns[0];
		expect(turn.responses['s1'].status).toBe('done');
		expect(turn.responses['s1'].content).toBe('GPT 응답 성공');
		expect(turn.responses['s2'].status).toBe('error');
		expect(turn.responses['s2'].errorMessage).toBeTruthy();

		// 실패한 슬롯만 단독 재시도 시 prepareSharedTurnContext는 캐시 재사용으로 추가 호출되지 않아야 함
		execSpy.mockResolvedValueOnce({
			content: 'Claude 재시도 성공',
			tokenUsage: { inputTokens: 10, outputTokens: 25, totalTokens: 35 },
			hasTokenLimitBeenHit: false,
			metrics: { startedAt: 2000, finishedAt: 2600, durationMs: 600, tokensPerSecond: 41.7 },
		});

		await ctrl.retrySlot(turn.id, 's2');
		expect(prepSpy).toHaveBeenCalledTimes(1);
		const updatedTurn = getSplitChatState().turns[0];
		expect(updatedTurn.responses['s2'].status).toBe('done');
		expect(updatedTurn.responses['s2'].content).toBe('Claude 재시도 성공');
	});

	it('Blind 모드에서는 셔플된 blindOrder와 isRevealed=false로 턴을 생성한다', async () => {
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['split-chat']),
		});
		setSplitMode('blind');

		vi.spyOn(contextBuilder, 'prepareSharedTurnContext').mockResolvedValue({
			attachmentContext: '',
			multimodalImages: [],
			failedAttachments: [],
			ragContext: undefined,
			ragChunksForLog: undefined,
			activeFilePath: undefined,
			activeFileTitle: undefined,
			attachments: [],
			ragSkipReason: 'disabled',
			historyTurnsUsed: 0,
			summaryApplied: false,
			historyAttachmentsRestored: 0,
		});
		vi.spyOn(splitExecutor, 'executeSplitSlotCall').mockResolvedValue({
			content: '블라인드 답변',
			hasTokenLimitBeenHit: false,
			metrics: { startedAt: 1000, finishedAt: 1100, durationMs: 100 },
		});

		await ctrl.sendPrompt('블라인드 테스트', []);

		const turn = getSplitChatState().turns[0];
		expect(turn.isRevealed).toBe(false);
		expect(turn.blindOrder).toBeDefined();
		expect(new Set(turn.blindOrder)).toEqual(new Set(['s1', 's2']));
	});

	it('buildSlotHistory는 independent와 winner 컨텍스트 전략에 따라 이전 턴 응답을 올바르게 투영한다', () => {
		const turns: SplitTurn[] = [
			{
				id: 't1',
				userMessage: { id: 'u1', role: 'user', content: '1차 질문', isStreaming: false, timestamp: 100 },
				ragStep: null,
				isRevealed: true,
				winnerSlotId: 's2',
				responses: {
					s1: {
						slotId: 's1',
						providerId: 'p1',
						modelId: 'gpt-4o',
						status: 'done',
						content: 'A의 1차 답변',
						metrics: { startedAt: 100, finishedAt: 200 },
					},
					s2: {
						slotId: 's2',
						providerId: 'p2',
						modelId: 'claude-sonnet',
						status: 'done',
						content: 'B의 1차 우승 답변',
						metrics: { startedAt: 100, finishedAt: 250 },
					},
				},
			},
		];

		const indHistory = buildSlotHistory(turns, 's1', 'independent');
		expect(indHistory.map((m) => m.content)).toEqual(['1차 질문', 'A의 1차 답변']);

		const winnerHistory = buildSlotHistory(turns, 's1', 'winner');
		expect(winnerHistory.map((m) => m.content)).toEqual(['1차 질문', 'B의 1차 우승 답변']);
	});

	it('promoteToSingleChat은 선택 슬롯의 대화를 일반 chatStore로 승격하고 ChatView를 활성화한다', async () => {
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['split-chat']),
		});
		setSplitContextMode('winner');

		vi.spyOn(contextBuilder, 'prepareSharedTurnContext').mockResolvedValue({
			attachmentContext: '',
			multimodalImages: [],
			failedAttachments: [],
			ragContext: undefined,
			ragChunksForLog: undefined,
			activeFilePath: undefined,
			activeFileTitle: undefined,
			attachments: [],
			ragSkipReason: 'disabled',
			historyTurnsUsed: 0,
			summaryApplied: false,
			historyAttachmentsRestored: 0,
		});
		vi.spyOn(splitExecutor, 'executeSplitSlotCall').mockImplementation(async (params) => ({
			content: `${params.slot.modelId} 답변`,
			hasTokenLimitBeenHit: false,
			metrics: { startedAt: 1000, finishedAt: 1200, durationMs: 200 },
		}));
		const activateSpy = vi.spyOn(viewHelper, 'activateView').mockResolvedValue(undefined);

		await ctrl.sendPrompt('질문', []);
		setSplitTurnWinner(getSplitChatState().turns[0].id, 's1');

		const ok = await ctrl.promoteToSingleChat('s2');
		expect(ok).toBe(true);
		expect(get(sessionProviderId)).toBe('p2');
		expect(get(sessionModelId)).toBe('claude-sonnet');
		expect(get(messages).map((m) => m.content)).toEqual(['질문', 'claude-sonnet 답변']);
		expect(activateSpy).toHaveBeenCalled();
	});

	it('persistPreferences는 settings.chat.splitChat을 저장하고 autoSaveHistory=true 시 자동 저장을 호출한다', async () => {
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['split-chat']),
		});
		plugin.settings.chat.autoSaveHistory = true;
		const saveHistorySpy = vi.spyOn(splitHistory, 'saveSplitSession').mockResolvedValue(undefined);

		vi.spyOn(contextBuilder, 'prepareSharedTurnContext').mockResolvedValue({
			attachmentContext: '',
			multimodalImages: [],
			failedAttachments: [],
			ragContext: undefined,
			ragChunksForLog: undefined,
			activeFilePath: undefined,
			activeFileTitle: undefined,
			attachments: [],
			ragSkipReason: 'disabled',
			historyTurnsUsed: 0,
			summaryApplied: false,
			historyAttachmentsRestored: 0,
		});
		vi.spyOn(splitExecutor, 'executeSplitSlotCall').mockResolvedValue({
			content: '응답',
			hasTokenLimitBeenHit: false,
			metrics: { startedAt: 1000, finishedAt: 1100, durationMs: 100 },
		});

		await ctrl.persistPreferences({ useRagContext: false });
		expect(plugin.settings.chat.splitChat?.lastSlots).toHaveLength(2);
		expect(plugin.settings.chat.splitChat?.useRagContext).toBe(false);
		expect(plugin.saveSettings).toHaveBeenCalled();

		// 이후 일반 선호 설정 저장 시에도 기존 useRagContext 값이 유지되어야 함
		await ctrl.persistPreferences();
		expect(plugin.settings.chat.splitChat?.useRagContext).toBe(false);

		await ctrl.sendPrompt('자동 저장 질문', []);
		expect(saveHistorySpy).toHaveBeenCalledTimes(1);
	});

	it('Freemium(무료 노출) 상태에서는 2슬롯만 실행되고 Blind/Winner/내보내기는 제한된다', async () => {
		setReleasedFeatures(['split-chat']);
		initSplitSlots([
			{ slotId: 's1', label: 'A', providerId: 'p1', modelId: 'gpt-4o' },
			{ slotId: 's2', label: 'B', providerId: 'p2', modelId: 'claude-sonnet' },
			{ slotId: 's3', label: 'C', providerId: 'p1', modelId: 'gpt-4o' },
		]);
		setSplitMode('blind');
		setSplitContextMode('winner');

		vi.spyOn(contextBuilder, 'prepareSharedTurnContext').mockResolvedValue({
			attachmentContext: '',
			multimodalImages: [],
			failedAttachments: [],
			ragContext: undefined,
			ragChunksForLog: undefined,
			activeFilePath: undefined,
			activeFileTitle: undefined,
			attachments: [],
			ragSkipReason: 'disabled',
			historyTurnsUsed: 0,
			summaryApplied: false,
			historyAttachmentsRestored: 0,
		});
		const execSpy = vi.spyOn(splitExecutor, 'executeSplitSlotCall').mockImplementation(async (params) => ({
			content: `${params.slot.slotId}-응답`,
			hasTokenLimitBeenHit: false,
			metrics: { startedAt: 1000, finishedAt: 1100, durationMs: 100 },
		}));

		await ctrl.sendPrompt('무료 모드 테스트', []);
		expect(execSpy).toHaveBeenCalledTimes(2);
		const turn1 = getSplitChatState().turns[0];
		expect(Object.keys(turn1.responses)).toEqual(['s1', 's2']);
		expect(turn1.isRevealed).toBe(true);
		expect(turn1.blindOrder).toBeUndefined();

		setSplitTurnWinner(turn1.id, 's2');
		await ctrl.sendPrompt('2번째 질문', []);
		const firstSlotSecondCallHistory = execSpy.mock.calls[2][0].history;
		expect(firstSlotSecondCallHistory.map((m) => m.content)).toEqual(['무료 모드 테스트', 's1-응답']);

		const exportCurrentOk = await ctrl.exportCurrentComparison();
		const exportHistoryOk = await ctrl.exportHistorySession('any-id');
		expect(exportCurrentOk).toBe(false);
		expect(exportHistoryOk).toBe(false);

		const activateSpy = vi.spyOn(viewHelper, 'activateView').mockResolvedValue(undefined);
		expect(await ctrl.promoteToSingleChat('s1')).toBe(true);
		expect(activateSpy).toHaveBeenCalled();
	});

	it('abortSlot 호출 후 스트림이 예외 없이 정상 종료되어도 해당 슬롯 상태를 aborted로 기록한다', async () => {
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['split-chat']),
		});
		initSplitSlots([
			{ slotId: 's1', label: 'A', providerId: 'p1', modelId: 'gpt-4o' },
			{ slotId: 's2', label: 'B', providerId: 'p2', modelId: 'claude-sonnet' },
		]);

		vi.spyOn(contextBuilder, 'prepareSharedTurnContext').mockResolvedValue({
			attachmentContext: '',
			multimodalImages: [],
			failedAttachments: [],
			ragContext: undefined,
			ragChunksForLog: undefined,
			activeFilePath: undefined,
			activeFileTitle: undefined,
			attachments: [],
			ragSkipReason: 'disabled',
			historyTurnsUsed: 0,
			summaryApplied: false,
			historyAttachmentsRestored: 0,
		});

		// readStreamLines가 signal.aborted 시 예외 없이 루프를 탈출해 정상 반환하는 경우 재현
		vi.spyOn(splitExecutor, 'executeSplitSlotCall').mockImplementation(async (params) => {
			if (params.slot.slotId === 's1') {
				return {
					content: 'A 완료',
					hasTokenLimitBeenHit: false,
					metrics: { startedAt: 1000, finishedAt: 1050, durationMs: 50 },
				};
			}
			await new Promise<void>((resolve) => {
				if (params.signal?.aborted) {
					resolve();
					return;
				}
				params.signal?.addEventListener('abort', () => resolve(), { once: true });
			});
			return {
				content: '부분 응답',
				hasTokenLimitBeenHit: false,
				metrics: { startedAt: 1000, finishedAt: 1120, durationMs: 120 },
			};
		});

		const promptPromise = ctrl.sendPrompt('개별 중단 테스트', []);
		// 턴 생성 및 슬롯 실행 진입 대기 후 s2만 중단
		await new Promise((r) => setTimeout(r, 20));
		const turnId = getSplitChatState().turns[0].id;
		ctrl.abortSlot(turnId, 's2');
		await promptPromise;

		const finalTurn = getSplitChatState().turns[0];
		expect(finalTurn.responses['s1'].status).toBe('done');
		expect(finalTurn.responses['s2'].status).toBe('aborted');
	});

	it('abortAll과 RAG 컨텍스트 준비 실패/중단 시 모든 슬롯 상태를 error 또는 aborted로 전이한다', async () => {
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['split-chat']),
		});

		// 1) RAG 준비 실패 -> 모든 슬롯 error
		vi.spyOn(contextBuilder, 'prepareSharedTurnContext').mockRejectedValueOnce(new Error('RAG network failure'));
		await ctrl.sendPrompt('RAG 오류 질문', []);

		const errTurn = getSplitChatState().turns[0];
		expect(errTurn.responses['s1'].status).toBe('error');
		expect(errTurn.responses['s2'].status).toBe('error');
		expect(errTurn.responses['s1'].errorMessage).toBeTruthy();

		// 2) RAG 도중 abortAll() 호출 -> 모든 슬롯 aborted
		vi.spyOn(contextBuilder, 'prepareSharedTurnContext').mockImplementationOnce(
			async ({ signal }) =>
				new Promise((_, reject) => {
					signal?.addEventListener('abort', () => {
						const e = new Error('Aborted');
						e.name = 'AbortError';
						reject(e);
					});
				}),
		);
		const pendingRag = ctrl.sendPrompt('RAG 중단 질문', []);
		await new Promise((r) => setTimeout(r, 10));
		ctrl.abortAll();
		await pendingRag;

		const abortedRagTurn = getSplitChatState().turns[1];
		expect(abortedRagTurn.responses['s1'].status).toBe('aborted');
		expect(abortedRagTurn.responses['s2'].status).toBe('aborted');

		// 3) 실행 중 슬롯들에 대한 abortAll()
		vi.spyOn(contextBuilder, 'prepareSharedTurnContext').mockResolvedValueOnce({
			attachmentContext: '',
			multimodalImages: [],
			failedAttachments: [],
			ragContext: undefined,
			ragChunksForLog: undefined,
			activeFilePath: undefined,
			activeFileTitle: undefined,
			attachments: [],
			ragSkipReason: 'disabled',
			historyTurnsUsed: 0,
			summaryApplied: false,
			historyAttachmentsRestored: 0,
		});
		vi.spyOn(splitExecutor, 'executeSplitSlotCall').mockImplementation(
			async (params) =>
				new Promise((_, reject) => {
					params.signal?.addEventListener('abort', () => {
						const e = new Error('Aborted');
						e.name = 'AbortError';
						reject(e);
					});
				}),
		);
		const pendingRun = ctrl.sendPrompt('전체 슬롯 중단 질문', []);
		await new Promise((r) => setTimeout(r, 20));
		ctrl.abortAll();
		await pendingRun;

		const abortedSlotsTurn = getSplitChatState().turns[2];
		expect(abortedSlotsTurn.responses['s1'].status).toBe('aborted');
		expect(abortedSlotsTurn.responses['s2'].status).toBe('aborted');
	});

	it('editTurnAndResend는 후속 턴을 제거하고 active_note·빈 첨부를 걸러낸 뒤 수정된 프롬프트를 재전송한다', async () => {
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['split-chat']),
		});

		vi.spyOn(contextBuilder, 'prepareSharedTurnContext').mockResolvedValue({
			attachmentContext: '',
			multimodalImages: [],
			failedAttachments: [],
			ragContext: undefined,
			ragChunksForLog: undefined,
			activeFilePath: undefined,
			activeFileTitle: undefined,
			attachments: [],
			ragSkipReason: 'disabled',
			historyTurnsUsed: 0,
			summaryApplied: false,
			historyAttachmentsRestored: 0,
		});
		vi.spyOn(contextBuilder, 'resolveAttachmentsWithActiveNote').mockImplementation(
			async (_app, atts) => atts,
		);
		const execSpy = vi.spyOn(splitExecutor, 'executeSplitSlotCall').mockResolvedValue({
			content: '응답 완료',
			hasTokenLimitBeenHit: false,
			metrics: { startedAt: 1000, finishedAt: 1100, durationMs: 100 },
		});

		await ctrl.sendPrompt('1차 원문', [
			{ type: 'active_note', name: 'Active.md', path: 'Active.md' },
			{ type: 'external_file', name: 'empty.pdf', path: 'empty.pdf', content: '' },
			{ type: 'file', name: 'keep.md', path: 'keep.md', content: '보존 내용' },
		]);
		await ctrl.sendPrompt('2차 원문(삭제될 턴)', []);
		expect(getSplitChatState().turns).toHaveLength(2);

		const firstTurnId = getSplitChatState().turns[0].id;
		execSpy.mockClear();

		await ctrl.editTurnAndResend(firstTurnId, '1차 수정 질문');

		const state = getSplitChatState();
		expect(state.turns).toHaveLength(1);
		expect(state.turns[0].userMessage.content).toBe('1차 수정 질문');
		expect(state.turns[0].userMessage.attachments?.map((a) => a.name)).toEqual(['keep.md']);
		expect(execSpy).toHaveBeenCalledTimes(2);
	});

	it('히스토리 조회·복원·이름 변경·삭제 및 Pro 내보내기 전체 CRUD 경로가 정상 동작한다', async () => {
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['split-chat']),
		});

		const { TFile } = await import('obsidian');
		const summaryList = [
			{
				id: 'sess-1',
				title: '비교 세션',
				createdAt: 1000,
				updatedAt: 1000,
				mode: 'side-by-side' as const,
				turnCount: 1,
				modelLabels: ['gpt-4o'],
				hasWinner: false,
			},
		];
		const mockSession = {
			id: 'sess-1',
			sessionType: 'split' as const,
			title: '비교 세션',
			slots: [{ slotId: 's1', label: 'A', providerId: 'p1', modelId: 'gpt-4o' }],
			turns: [
				{
					id: 't1',
					userMessage: { id: 'u1', role: 'user' as const, content: '질문', isStreaming: false, timestamp: 1000 },
					ragStep: null,
					isRevealed: true,
					responses: {},
				},
			],
			mode: 'side-by-side' as const,
			contextMode: 'independent' as const,
			createdAt: 1000,
			updatedAt: 1000,
		};

		vi.spyOn(splitHistory, 'loadSplitSessionsList').mockResolvedValue(summaryList);
		vi.spyOn(splitHistory, 'loadSplitSession')
			.mockResolvedValueOnce(mockSession)
			.mockResolvedValueOnce(null)
			.mockResolvedValueOnce(mockSession)
			.mockResolvedValueOnce(null);
		vi.spyOn(splitHistory, 'renameSplitSession').mockResolvedValue({ ...mockSession, title: '새 제목' });
		vi.spyOn(splitHistory, 'deleteSplitSession').mockResolvedValue(true);
		const exportSpy = vi
			.spyOn(splitHistory, 'exportSplitSessionToMarkdown')
			.mockResolvedValue(Object.assign(new TFile(), { path: 'Exports/s1.md' }));

		// 1. 목록 조회 & 복원
		expect(await ctrl.fetchHistorySessions()).toEqual(summaryList);
		expect(await ctrl.restoreHistorySession('sess-1')).toBe(true);
		expect(getSplitChatState().sessionId).toBe('sess-1');
		expect(await ctrl.restoreHistorySession('missing')).toBe(false);

		// 2. 이름 변경 (공백 거절 & 정상 반영)
		expect(await ctrl.renameHistorySession('sess-1', '   ')).toBe(false);
		expect(await ctrl.renameHistorySession('sess-1', '새 제목')).toBe(true);
		expect(getSplitChatState().sessionTitle).toBe('새 제목');

		// 3. Pro 내보내기 (현재 세션 & 특정 세션 & 존재하지 않는 세션)
		expect(await ctrl.exportCurrentComparison()).toBe(true);
		expect(exportSpy).toHaveBeenCalledTimes(1);
		expect(await ctrl.exportHistorySession('sess-1')).toBe(true);
		expect(exportSpy).toHaveBeenCalledTimes(2);
		expect(await ctrl.exportHistorySession('missing')).toBe(false);

		// 4. 현재 활성 세션 삭제 시 스토어 초기화
		expect(await ctrl.deleteHistorySession('sess-1')).toBe(true);
		expect(getSplitChatState().sessionId).toBeNull();
		expect(getSplitChatState().turns).toHaveLength(0);
		expect(await ctrl.exportCurrentComparison()).toBe(false);
	});

	it('deleteHistorySession은 삭제 중 예외가 발생해도 크래시하지 않고 false를 반환하며, 활성 세션 삭제 시 예약된 자동저장 타이머를 취소한다', async () => {
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['split-chat']),
		});
		plugin.settings.chat.autoSaveHistory = true;

		vi.spyOn(splitHistory, 'loadSplitSession').mockResolvedValueOnce({
			id: 'sess-timer',
			sessionType: 'split',
			title: '타이머 테스트',
			slots: [{ slotId: 's1', label: 'A', providerId: 'p1', modelId: 'gpt-4o' }],
			turns: [
				{
					id: 't1',
					userMessage: { id: 'u1', role: 'user', content: '질문', isStreaming: false, timestamp: 1000 },
					ragStep: null,
					isRevealed: true,
					responses: {},
				},
			],
			mode: 'side-by-side',
			contextMode: 'independent',
			createdAt: 1000,
			updatedAt: 1000,
		});
		const saveSpy = vi.spyOn(splitHistory, 'saveSplitSession').mockResolvedValue(undefined);
		const delSpy = vi
			.spyOn(splitHistory, 'deleteSplitSession')
			.mockRejectedValueOnce(new Error('trash failed'))
			.mockResolvedValueOnce(true);

		vi.useFakeTimers();
		expect(await ctrl.restoreHistorySession('sess-timer')).toBe(true);
		ctrl.scheduleAutoSave();

		// 1) 예외 발생 시 false 반환 (unhandled rejection 없음)
		expect(await ctrl.deleteHistorySession('sess-timer')).toBe(false);

		// 2) 정상 삭제 시 예약된 autoSaveTimer 취소되어 삭제 후 재저장되지 않음
		expect(await ctrl.deleteHistorySession('sess-timer')).toBe(true);
		await vi.advanceTimersByTimeAsync(900);
		expect(delSpy).toHaveBeenCalledTimes(2);
		expect(saveSpy).not.toHaveBeenCalled();
	});

	it('무료 상태에서 과거 Pro 4슬롯 세션을 복원한 뒤 숨겨진 3~4번 슬롯 retrySlot은 차단되고 1~2번 슬롯은 정상 재시도된다', async () => {
		resetEntitlementState();
		setReleasedFeatures(['split-chat']);

		initSplitSlots([
			{ slotId: 's1', label: 'A', providerId: 'p1', modelId: 'gpt-4o' },
			{ slotId: 's2', label: 'B', providerId: 'p2', modelId: 'claude-3-5-sonnet' },
		]);

		vi.spyOn(splitHistory, 'loadSplitSession').mockResolvedValueOnce({
			id: 'sess-4slot',
			sessionType: 'split',
			title: '4슬롯 Pro 기록',
			slots: [
				{ slotId: 's1', label: 'A', providerId: 'p1', modelId: 'gpt-4o' },
				{ slotId: 's2', label: 'B', providerId: 'p2', modelId: 'claude-3-5-sonnet' },
				{ slotId: 's3', label: 'C', providerId: 'p1', modelId: 'gpt-4o' },
				{ slotId: 's4', label: 'D', providerId: 'p2', modelId: 'claude-3-5-sonnet' },
			],
			turns: [
				{
					id: 't-pro',
					userMessage: { id: 'u1', role: 'user', content: '비교 질문', isStreaming: false, timestamp: 1000 },
					ragStep: null,
					isRevealed: true,
					responses: {
						s1: { slotId: 's1', providerId: 'p1', modelId: 'gpt-4o', status: 'done', content: 'R1', metrics: { startedAt: 1 } },
						s2: { slotId: 's2', providerId: 'p2', modelId: 'claude-3-5-sonnet', status: 'done', content: 'R2', metrics: { startedAt: 1 } },
						s3: { slotId: 's3', providerId: 'p1', modelId: 'gpt-4o', status: 'done', content: 'R3', metrics: { startedAt: 1 } },
						s4: { slotId: 's4', providerId: 'p2', modelId: 'claude-3-5-sonnet', status: 'done', content: 'R4', metrics: { startedAt: 1 } },
					},
				},
			],
			mode: 'side-by-side',
			contextMode: 'independent',
			createdAt: 1000,
			updatedAt: 1000,
		});

		expect(await ctrl.restoreHistorySession('sess-4slot')).toBe(true);
		// 무료 UI 클램핑(2슬롯)과 동일한 상태를 시뮬레이션하기 전에 복원된 4슬롯 상태 자체에서도 s3/s4는 FREE_MAX_SPLIT_SLOTS 밖임
		const upgradeSpy = vi.spyOn(proUpgradeModal, 'requestProUpgrade').mockImplementation(() => {});
		const prepSpy = vi.spyOn(contextBuilder, 'prepareSharedTurnContext').mockResolvedValue({
			attachmentContext: '',
			multimodalImages: [],
			failedAttachments: [],
			ragContext: undefined,
			ragChunksForLog: undefined,
			activeFilePath: undefined,
			activeFileTitle: undefined,
			attachments: [],
			ragSkipReason: 'disabled',
			historyTurnsUsed: 0,
			summaryApplied: false,
			historyAttachmentsRestored: 0,
		});
		const execSpy = vi.spyOn(splitExecutor, 'executeSplitSlotCall').mockResolvedValue({
			content: '무료 슬롯2 재시도 성공',
			hasTokenLimitBeenHit: false,
			metrics: { startedAt: 2000, finishedAt: 2100, durationMs: 100 },
		});

		// 1) 숨겨진 3번 슬롯(s3) 재시도 -> LLM 호출 없이 업그레이드 모달만 오픈
		await ctrl.retrySlot('t-pro', 's3');
		expect(execSpy).not.toHaveBeenCalled();
		expect(prepSpy).not.toHaveBeenCalled();
		expect(upgradeSpy).toHaveBeenCalledTimes(1);

		// 2) 허용된 2번 슬롯(s2) 재시도 -> 정상 실행
		await ctrl.retrySlot('t-pro', 's2');
		expect(execSpy).toHaveBeenCalledTimes(1);
		expect(getSplitChatState().turns[0].responses['s2'].content).toBe('무료 슬롯2 재시도 성공');
	});

	it('무료 상태에서 contextMode가 winner여도 promoteToSingleChat은 independent 맥락으로만 승격한다', async () => {
		resetEntitlementState();
		setReleasedFeatures(['split-chat']);
		setSplitContextMode('winner');

		vi.spyOn(contextBuilder, 'prepareSharedTurnContext').mockResolvedValue({
			attachmentContext: '',
			multimodalImages: [],
			failedAttachments: [],
			ragContext: undefined,
			ragChunksForLog: undefined,
			activeFilePath: undefined,
			activeFileTitle: undefined,
			attachments: [],
			ragSkipReason: 'disabled',
			historyTurnsUsed: 0,
			summaryApplied: false,
			historyAttachmentsRestored: 0,
		});
		vi.spyOn(splitExecutor, 'executeSplitSlotCall').mockImplementation(async (params) => ({
			content: `${params.slot.slotId}:${params.userText}`,
			hasTokenLimitBeenHit: false,
			metrics: { startedAt: 1000, finishedAt: 1200, durationMs: 200 },
		}));
		vi.spyOn(viewHelper, 'activateView').mockResolvedValue(undefined);

		await ctrl.sendPrompt('1턴', []);
		setSplitTurnWinner(getSplitChatState().turns[0].id, 's1');
		await ctrl.sendPrompt('2턴', []);

		const ok = await ctrl.promoteToSingleChat('s2');
		expect(ok).toBe(true);
		// winner(s1:1턴)가 아니라 s2 본인의 independent 맥락(s2:1턴)만 승격되어야 함
		expect(get(messages).map((m) => m.content)).toEqual(['1턴', 's2:1턴', '2턴', 's2:2턴']);
	});

	it('turnSharedContextCache는 최대 8턴 LRU로 퇴거되며 퇴거된 턴 retrySlot 시 컨텍스트를 재계산한다', async () => {
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['split-chat']),
		});

		const prepSpy = vi.spyOn(contextBuilder, 'prepareSharedTurnContext').mockResolvedValue({
			attachmentContext: '',
			multimodalImages: [],
			failedAttachments: [],
			ragContext: undefined,
			ragChunksForLog: undefined,
			activeFilePath: undefined,
			activeFileTitle: undefined,
			attachments: [],
			ragSkipReason: 'disabled',
			historyTurnsUsed: 0,
			summaryApplied: false,
			historyAttachmentsRestored: 0,
		});
		vi.spyOn(splitExecutor, 'executeSplitSlotCall').mockResolvedValue({
			content: 'ok',
			hasTokenLimitBeenHit: false,
			metrics: { startedAt: 1000, finishedAt: 1100, durationMs: 100 },
		});

		// 9개 턴 실행 -> 가장 오래된 1번 턴이 LRU 캐시에서 퇴거되어야 함
		for (let i = 1; i <= 9; i++) {
			await ctrl.sendPrompt(`턴 ${i}`, []);
		}
		expect(prepSpy).toHaveBeenCalledTimes(9);

		const turns = getSplitChatState().turns;
		// 최근 9번 턴 재시도 -> 캐시 적중 (재계산 없음)
		await ctrl.retrySlot(turns[8].id, 's1');
		expect(prepSpy).toHaveBeenCalledTimes(9);

		// 퇴거된 1번 턴 재시도 -> 캐시 미스 (prepareSharedTurnContext 1회 추가 호출)
		await ctrl.retrySlot(turns[0].id, 's1');
		expect(prepSpy).toHaveBeenCalledTimes(10);
	});

	it('auto_summary 설정 시 Split 모드는 contextWindowTurns 폴백으로 과거 첨부 히스토리를 제한한다', async () => {
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['split-chat']),
		});
		plugin.settings.chat.memoryMethod = 'auto_summary';
		plugin.settings.chat.contextWindowTurns = 2;

		const prepSpy = vi.spyOn(contextBuilder, 'prepareSharedTurnContext').mockResolvedValue({
			attachmentContext: '',
			multimodalImages: [],
			failedAttachments: [],
			ragContext: undefined,
			ragChunksForLog: undefined,
			activeFilePath: undefined,
			activeFileTitle: undefined,
			attachments: [],
			ragSkipReason: 'disabled',
			historyTurnsUsed: 0,
			summaryApplied: false,
			historyAttachmentsRestored: 0,
		});
		vi.spyOn(splitExecutor, 'executeSplitSlotCall').mockResolvedValue({
			content: 'ok',
			hasTokenLimitBeenHit: false,
			metrics: { startedAt: 1000, finishedAt: 1100, durationMs: 100 },
		});

		await ctrl.sendPrompt('q1', []);
		await ctrl.sendPrompt('q2', []);
		await ctrl.sendPrompt('q3', []);
		await ctrl.sendPrompt('q4', []);

		const lastCallHistory = prepSpy.mock.calls[3][0].history;
		expect(lastCallHistory.map((m) => m.content)).toEqual(['q2', 'q3']);
	});
});

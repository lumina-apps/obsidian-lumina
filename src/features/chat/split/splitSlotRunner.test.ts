import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type LuminaPlugin from '../../../main';
import { DEFAULT_SETTINGS } from '../../../core/settings/defaultSettings';
import { memorySessionPaused } from '../../../core/store/chatStore';
import {
	resetEntitlementState,
	setEntitlementState,
	setReleasedFeatures,
} from '../../../core/store/entitlementStore';
import {
	addSplitTurn,
	getSplitChatState,
	resetSplitChat,
} from '../../../core/store/splitChatStore';
import { debugLogger } from '../../../shared/debugLogger';
import type { SharedTurnContext } from '../utils/contextBuilder';
import * as splitExecutor from './splitLlmExecutor';
import { runSplitSlotExecution } from './splitSlotRunner';

function createSharedContext(): SharedTurnContext {
	return {
		systemPrompt: 'sys',
		userContent: 'hello',
		attachments: [],
		ragSources: [],
	} as unknown as SharedTurnContext;
}

function createPlugin(memoryEnabled = false): LuminaPlugin {
	const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as typeof DEFAULT_SETTINGS;
	settings.connections.providers = [
		{
			id: 'p1',
			type: 'openai',
			credential: 'sk-1',
			availableModels: ['gpt-4o'],
			isVerified: true,
		},
	];
	settings.memory = {
		...(settings.memory || { rootPath: 'Lumina/Memory', writeMode: 'auto', maxTotalTokens: 1500 }),
		enabled: memoryEnabled,
	};

	return {
		settings,
		ensureMemoryManager: vi.fn().mockResolvedValue({
			getSnapshot: vi.fn().mockResolvedValue({
				totalCount: 1,
				globalScope: {
					entries: [
						{
							id: 'm1',
							content: 'user likes concise notes',
							category: 'preference',
							createdAt: '2026-01-01',
							updatedAt: '2026-01-01',
						},
					],
				},
				projectScope: {
					projectId: 'default',
					projectName: 'Default',
					entries: [],
				},
			}),
		}),
	} as unknown as LuminaPlugin;
}

function seedTurn(turnId: string, slotId: string): void {
	addSplitTurn({
		id: turnId,
		userMessage: {
			id: `u-${turnId}`,
			role: 'user',
			content: 'hello',
			isStreaming: false,
			timestamp: 1000,
		},
		ragStep: null,
		responses: {
			[slotId]: {
				slotId,
				providerId: 'p1',
				modelId: 'gpt-4o',
				status: 'waiting',
				content: '',
				metrics: { startedAt: 1000 },
			},
		},
		isRevealed: true,
	});
}

describe('splitSlotRunner', () => {
	beforeEach(() => {
		resetSplitChat(true);
		resetEntitlementState();
		setReleasedFeatures(['split-chat']);
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['split-chat']),
		});
		memorySessionPaused.set(false);
	});

	afterEach(() => {
		memorySessionPaused.set(false);
		resetSplitChat(true);
		resetEntitlementState();
		vi.restoreAllMocks();
	});

	it('정상 스트리밍 시 onFirstToken/onChunkFlush를 거쳐 done 상태로 완료하고 AbortController를 정리한다', async () => {
		const plugin = createPlugin(false);
		seedTurn('t1', 's1');
		const slotAbortControllers = new Map<string, AbortController>();

		vi.spyOn(splitExecutor, 'executeSplitSlotCall').mockImplementation(async (opts) => {
			expect(slotAbortControllers.has('t1:s1')).toBe(true);
			opts.onFirstToken?.(1050, 50);
			expect(getSplitChatState().turns[0].responses.s1.status).toBe('streaming');
			opts.onChunkFlush?.('Hello ');
			opts.onChunkFlush?.('World');
			return {
				content: 'Hello World',
				thinking: 'thought',
				tokenUsage: { inputTokens: 10, outputTokens: 20, totalTokens: 30 },
				hasTokenLimitBeenHit: false,
				metrics: { startedAt: 1000, firstTokenAt: 1050, finishedAt: 1100, durationMs: 100 },
			};
		});

		await runSplitSlotExecution({
			plugin,
			turnId: 't1',
			slot: { slotId: 's1', label: 'Slot 1', providerId: 'p1', modelId: 'gpt-4o' },
			userText: 'hello',
			priorTurns: [],
			sharedContext: createSharedContext(),
			abortKey: 't1:s1',
			slotAbortControllers,
		});

		const resp = getSplitChatState().turns[0].responses.s1;
		expect(resp.status).toBe('done');
		expect(resp.content).toBe('Hello World');
		expect(resp.thinking).toBe('thought');
		expect(slotAbortControllers.size).toBe(0);
	});

	it('장기메모리가 활성화되고 일시정지되지 않았으면 memoryPromptBlock을 전달하고, 일시정지 시 생략한다', async () => {
		const plugin = createPlugin(true);
		seedTurn('t1', 's1');
		const slotAbortControllers = new Map<string, AbortController>();

		const execSpy = vi.spyOn(splitExecutor, 'executeSplitSlotCall').mockResolvedValue({
			content: 'ok',
			hasTokenLimitBeenHit: false,
			metrics: { startedAt: 1000, finishedAt: 1010, durationMs: 10 },
		});

		await runSplitSlotExecution({
			plugin,
			turnId: 't1',
			slot: { slotId: 's1', label: 'Slot 1', providerId: 'p1', modelId: 'gpt-4o' },
			userText: 'hello',
			priorTurns: [],
			sharedContext: createSharedContext(),
			abortKey: 't1:s1',
			slotAbortControllers,
		});

		expect(execSpy.mock.calls[0][0].memoryPromptBlock).toContain('user likes concise notes');

		// 일시정지 시 전달하지 않아야 함
		memorySessionPaused.set(true);
		seedTurn('t2', 's1');
		await runSplitSlotExecution({
			plugin,
			turnId: 't2',
			slot: { slotId: 's1', label: 'Slot 1', providerId: 'p1', modelId: 'gpt-4o' },
			userText: 'hello',
			priorTurns: [],
			sharedContext: createSharedContext(),
			abortKey: 't2:s1',
			slotAbortControllers,
		});

		expect(execSpy.mock.calls[1][0].memoryPromptBlock).toBeUndefined();
	});

	it('signal.aborted 상태로 정상 반환되거나 AbortError가 발생하면 aborted 상태로 기록한다', async () => {
		const plugin = createPlugin(false);
		seedTurn('t1', 's1');
		seedTurn('t2', 's1');
		const slotAbortControllers = new Map<string, AbortController>();

		vi.spyOn(splitExecutor, 'executeSplitSlotCall')
			.mockImplementationOnce(async (opts) => {
				slotAbortControllers.get('t1:s1')?.abort();
				expect(opts.signal?.aborted).toBe(true);
				return {
					content: 'partial',
					hasTokenLimitBeenHit: false,
					metrics: { startedAt: 1000, finishedAt: 1050, durationMs: 50 },
				};
			})
			.mockImplementationOnce(async () => {
				const err = new Error('aborted');
				err.name = 'AbortError';
				throw err;
			});

		await runSplitSlotExecution({
			plugin,
			turnId: 't1',
			slot: { slotId: 's1', label: 'Slot 1', providerId: 'p1', modelId: 'gpt-4o' },
			userText: 'hello',
			priorTurns: [],
			sharedContext: createSharedContext(),
			abortKey: 't1:s1',
			slotAbortControllers,
		});
		expect(getSplitChatState().turns[0].responses.s1.status).toBe('aborted');

		await runSplitSlotExecution({
			plugin,
			turnId: 't2',
			slot: { slotId: 's1', label: 'Slot 1', providerId: 'p1', modelId: 'gpt-4o' },
			userText: 'hello',
			priorTurns: [],
			sharedContext: createSharedContext(),
			abortKey: 't2:s1',
			slotAbortControllers,
		});
		expect(getSplitChatState().turns[1].responses.s1.status).toBe('aborted');
	});

	it('일반 예외 발생 시 error 상태와 오류 메시지를 기록하고 debugLogger.logError를 호출한다', async () => {
		const plugin = createPlugin(false);
		seedTurn('t1', 's1');
		const slotAbortControllers = new Map<string, AbortController>();
		const logSpy = vi.spyOn(debugLogger, 'logError').mockImplementation(() => {});

		vi.spyOn(splitExecutor, 'executeSplitSlotCall').mockRejectedValueOnce(new Error('network down'));

		await runSplitSlotExecution({
			plugin,
			turnId: 't1',
			slot: { slotId: 's1', label: 'Slot 1', providerId: 'p1', modelId: 'gpt-4o' },
			userText: 'hello',
			priorTurns: [],
			sharedContext: createSharedContext(),
			abortKey: 't1:s1',
			slotAbortControllers,
		});

		const resp = getSplitChatState().turns[0].responses.s1;
		expect(resp.status).toBe('error');
		expect(resp.errorMessage).toContain('network down');
		expect(logSpy).toHaveBeenCalledWith('split-llm', expect.any(Error));
		expect(slotAbortControllers.size).toBe(0);
	});
});

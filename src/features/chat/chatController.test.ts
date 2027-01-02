/**
 * chatController.test.ts
 * ChatController의 취소(Abort) 직후 후처리·백그라운드 자동 요약 차단 동작 검증
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { get } from 'svelte/store';
import type LuminaPlugin from '../../main';
import { ChatController } from './chatController';
import {
	resetChat,
	getMessages,
	messages,
	isLoading,
} from '../../core/store/chatStore';
import { executeLlmCall } from './utils/llmExecutor';
import { buildLlmContext, resolveAttachmentsWithActiveNote } from './utils/contextBuilder';
import { handleLlmResponse } from './utils/responseFormatter';
import { triggerAutoSummarization } from './utils/summarizationHelper';

vi.mock('./utils/llmExecutor', () => ({
	resolveModelId: vi.fn((_cfg: unknown, modelId: string) => modelId || 'gpt-4o'),
	executeLlmCall: vi.fn(),
}));

vi.mock('./utils/contextBuilder', () => ({
	resolveAttachmentsWithActiveNote: vi.fn(async (_app: unknown, atts: unknown[]) => atts),
	buildLlmContext: vi.fn(async () => ({
		llmMessages: [{ role: 'user', content: 'hi' }],
		attachments: [],
		ragChunksForLog: undefined,
		useTextTools: false,
		mcpTools: [],
		toolServerMap: {},
	})),
}));

vi.mock('./utils/responseFormatter', () => ({
	handleLlmResponse: vi.fn(),
}));

vi.mock('./utils/summarizationHelper', () => ({
	triggerAutoSummarization: vi.fn(async () => undefined),
}));

function createMockPlugin(): LuminaPlugin {
	return {
		app: {
			vault: { configDir: '.obsidian' },
		},
		settings: {
			connections: {
				ragEnabled: false,
				providers: [
					{
						id: 'p1',
						type: 'openai',
						credential: 'sk-test',
						availableModels: ['gpt-4o'],
						isVerified: true,
					},
				],
			},
			chat: {
				historyPath: 'chatHistory',
				autoSaveHistory: false,
				memoryMethod: 'auto_summary',
				contextWindowTurns: 4,
				streaming: true,
				temperature: 0.7,
				maxOutputTokens: 1024,
			},
			rag: {
				includeActiveNote: false,
			},
		},
		skillManager: null,
	} as unknown as LuminaPlugin;
}

describe('ChatController - Abort 가드', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		resetChat();
	});

	afterEach(() => {
		resetChat();
	});

	it('executeLlmCall 도중 signal이 abort되어 정상 반환되면 handleLlmResponse와 triggerAutoSummarization을 건너뛴다', async () => {
		const plugin = createMockPlugin();
		const ctrl = new ChatController(plugin);
		const ac = new AbortController();

		vi.mocked(executeLlmCall).mockImplementationOnce(async () => {
			ac.abort();
			return {
				fullResponse: '',
				tokenUsage: { inputTokens: 10, outputTokens: 2, totalTokens: 12 },
				hasTokenLimitBeenHit: false,
			};
		});

		await ctrl.sendMessage('hello', [], 'p1', 'gpt-4o', undefined, ac.signal);

		expect(handleLlmResponse).not.toHaveBeenCalled();
		expect(triggerAutoSummarization).not.toHaveBeenCalled();
		expect(get(isLoading)).toBe(false);

		const assistantMsg = getMessages().find((m) => m.role === 'assistant');
		expect(assistantMsg?.isStreaming).toBe(false);
		expect(assistantMsg?.content).toBe('');
		expect(assistantMsg?.tokenUsage).toEqual({ inputTokens: 10, outputTokens: 2, totalTokens: 12 });

		ctrl.destroy();
	});

	it('buildLlmContext 도중 signal이 abort되면 executeLlmCall 및 후처리를 건너뛴다', async () => {
		const plugin = createMockPlugin();
		const ctrl = new ChatController(plugin);
		const ac = new AbortController();

		vi.mocked(buildLlmContext).mockImplementationOnce(async () => {
			ac.abort();
			return {
				llmMessages: [{ role: 'user', content: 'hi' }],
				attachments: [],
				ragChunksForLog: undefined,
				useTextTools: false,
				mcpTools: [],
				toolServerMap: {},
			};
		});

		await ctrl.sendMessage('hello', [], 'p1', 'gpt-4o', undefined, ac.signal);

		expect(resolveAttachmentsWithActiveNote).toHaveBeenCalledTimes(1);
		expect(executeLlmCall).not.toHaveBeenCalled();
		expect(handleLlmResponse).not.toHaveBeenCalled();
		expect(triggerAutoSummarization).not.toHaveBeenCalled();
		expect(get(isLoading)).toBe(false);

		const assistantMsg = getMessages().find((m) => m.role === 'assistant');
		expect(assistantMsg?.isStreaming).toBe(false);

		ctrl.destroy();
	});
});

describe('ChatController - editMessageAndResend 빈 본문 가드', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		resetChat();
	});

	afterEach(() => {
		resetChat();
	});

	it('첨부파일 없는 메시지를 공백으로 수정하면 기존 대화를 절단하거나 전송하지 않는다', async () => {
		const plugin = createMockPlugin();
		const ctrl = new ChatController(plugin);
		messages.set([
			{ id: 'u1', role: 'user', content: 'first', timestamp: 1, attachments: [], isStreaming: false },
			{ id: 'a1', role: 'assistant', content: 'reply', timestamp: 2, isStreaming: false },
		]);

		await ctrl.editMessageAndResend('u1', '   \n  ', 'p1', 'gpt-4o', undefined);

		expect(getMessages()).toHaveLength(2);
		expect(getMessages()[0].content).toBe('first');
		expect(executeLlmCall).not.toHaveBeenCalled();

		ctrl.destroy();
	});

	it('유효한 첨부파일이 있는 메시지는 본문이 비어도 재전송한다', async () => {
		const plugin = createMockPlugin();
		const ctrl = new ChatController(plugin);
		vi.mocked(executeLlmCall).mockResolvedValueOnce({
			fullResponse: 'ok',
			tokenUsage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
			hasTokenLimitBeenHit: false,
		});
		messages.set([
			{
				id: 'u1',
				role: 'user',
				content: 'caption',
				timestamp: 1,
				attachments: [{ type: 'file', path: 'note.md', name: 'note.md' }],
				isStreaming: false,
			},
			{ id: 'a1', role: 'assistant', content: 'reply', timestamp: 2, isStreaming: false },
		]);

		await ctrl.editMessageAndResend('u1', '   ', 'p1', 'gpt-4o', undefined);

		expect(executeLlmCall).toHaveBeenCalledTimes(1);
		expect(getMessages()[0].content).toBe('   ');

		ctrl.destroy();
	});
});

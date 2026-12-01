import { describe, it, expect, vi, beforeEach } from 'vitest';
import { runAgentLoop, isTokenLimitReached } from './agentLoop';
import type { ILLMProvider, ChatMessage, ChatOptions, ToolCall } from '../../shared/types/llm.types';
import type { ChatSettings } from '../../core/settings/settings.types';

vi.mock('../../core/store/chatStore', () => ({
	appendChunk: vi.fn(),
	syncMessageContent: vi.fn(),
	addExecutingTool: vi.fn(),
	removeExecutingTool: vi.fn(),
	addMessageUsedSkill: vi.fn(),
	addMessageMemoryEvent: vi.fn(),
}));

vi.mock('./utils/toolExecutor', () => ({
	executeToolCall: vi.fn().mockImplementation(async (tc: ToolCall) => ({
		role: 'tool',
		content: `Result for ${tc.name}`,
		tool_call_id: tc.id,
	})),
}));

describe('agentLoop', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	describe('isTokenLimitReached', () => {
		it('토큰 한도 관련 finishReason을 올바르게 감지한다', () => {
			expect(isTokenLimitReached('length')).toBe(true);
			expect(isTokenLimitReached('max_tokens')).toBe(true);
			expect(isTokenLimitReached('MAX_TOKENS')).toBe(true);
			expect(isTokenLimitReached('stop')).toBe(false);
			expect(isTokenLimitReached('tool_calls')).toBe(false);
			expect(isTokenLimitReached(undefined)).toBe(false);
		});
	});

	describe('runAgentLoop', () => {
		const baseSettings: ChatSettings = {
			agentMaxSteps: 5,
			streaming: false,
		} as any;

		it('tool call이 없으면 단일 턴에서 루프를 정상 완료한다', async () => {
			const mockProvider: ILLMProvider = {
				chat: vi.fn().mockResolvedValue({
					content: 'Simple direct answer',
					toolCalls: [],
					usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
					finishReason: 'stop',
				}),
			} as any;

			const result = await runAgentLoop({
				assistantId: 'msg-1',
				messagesForLLM: [{ role: 'user', content: 'Hello' }],
				chatOptions: {} as ChatOptions,
				provider: mockProvider,
				chatSettings: baseSettings,
				mcpManager: null,
				toolServerMap: {},
				useTextTools: false,
			});

			expect(result.fullResponse).toBe('Simple direct answer');
			expect(result.hasTokenLimitBeenHit).toBe(false);
			expect(result.tokenUsage).toEqual({ inputTokens: 10, outputTokens: 5, totalTokens: 15 });
			expect(mockProvider.chat).toHaveBeenCalledTimes(1);
		});

		it('동일한 도구 호출이 3회 연속 발생하면 무한 루프로 간주하여 강제 탈출한다', async () => {
			const toolCall: ToolCall = {
				id: 'call-1',
				name: 'read_note',
				arguments: { path: 'loop.md' },
			};

			const mockProvider: ILLMProvider = {
				chat: vi.fn().mockResolvedValue({
					content: 'Let me read the note',
					toolCalls: [toolCall],
					usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
					finishReason: 'tool_calls',
				}),
			} as any;

			const result = await runAgentLoop({
				assistantId: 'msg-loop',
				messagesForLLM: [{ role: 'user', content: 'Loop test' }],
				chatOptions: {} as ChatOptions,
				provider: mockProvider,
				chatSettings: baseSettings,
				mcpManager: null,
				toolServerMap: {},
				useTextTools: false,
			});

			// 3회 반복 후 중복 감지되어 탈출해야 함
			expect(mockProvider.chat).toHaveBeenCalledTimes(3);
			expect(result.tokenUsage).toEqual({ inputTokens: 30, outputTokens: 15, totalTokens: 45 });
			// 반복 중 누적된 중간 추론 텍스트가 think 블록으로 포함되어 반환되어야 함
			expect(result.fullResponse).toContain('<think>\nLet me read the note\n</think>');
		});

		it('A-B-A-B 교차 패턴 도구 호출 감지 시 루프를 조기 탈출한다', async () => {
			let callCount = 0;
			const toolA: ToolCall = { id: 'a', name: 'toolA', arguments: {} };
			const toolB: ToolCall = { id: 'b', name: 'toolB', arguments: {} };

			const mockProvider: ILLMProvider = {
				chat: vi.fn().mockImplementation(async () => {
					callCount++;
					const tool = callCount % 2 === 1 ? toolA : toolB;
					return {
						content: `Calling ${tool.name}`,
						toolCalls: [tool],
						usage: { inputTokens: 5, outputTokens: 5, totalTokens: 10 },
						finishReason: 'tool_calls',
					};
				}),
			} as any;

			const result = await runAgentLoop({
				assistantId: 'msg-pattern',
				messagesForLLM: [{ role: 'user', content: 'Pattern test' }],
				chatOptions: {} as ChatOptions,
				provider: mockProvider,
				chatSettings: baseSettings,
				mcpManager: null,
				toolServerMap: {},
				useTextTools: false,
			});

			// 4회째(A-B-A-B) 패턴 감지되어 탈출해야 함
			expect(callCount).toBe(4);
			expect(result.tokenUsage).toEqual({ inputTokens: 20, outputTokens: 20, totalTokens: 40 });
			expect(result.fullResponse).toContain('<think>\nCalling toolA\n</think>');
			expect(result.fullResponse).toContain('<think>\nCalling toolB\n</think>');
		});

		it('AbortSignal이 트리거되면 즉시 루프를 중단한다', async () => {
			const controller = new AbortController();
			const toolCall: ToolCall = { id: '1', name: 'slow_tool', arguments: {} };

			const mockProvider: ILLMProvider = {
				chat: vi.fn().mockImplementation(async () => {
					// 1회 호출 후 사용자 취소 발생
					controller.abort();
					return {
						content: 'First turn',
						toolCalls: [toolCall],
						finishReason: 'tool_calls',
					};
				}),
			} as any;

			const result = await runAgentLoop({
				assistantId: 'msg-abort',
				messagesForLLM: [{ role: 'user', content: 'Stop test' }],
				chatOptions: {} as ChatOptions,
				provider: mockProvider,
				chatSettings: baseSettings,
				mcpManager: null,
				toolServerMap: {},
				useTextTools: false,
				signal: controller.signal,
			});

			// 추가 라운드 진행 없이 1턴 후 즉시 종료되어야 함
			expect(mockProvider.chat).toHaveBeenCalledTimes(1);
			expect(result.fullResponse).toBeDefined();
		});

		it('토큰 한도 도달 시 hasTokenLimitBeenHit 플래그를 true로 반환하고 해당 라운드 usage를 보존한다', async () => {
			const mockProvider: ILLMProvider = {
				chat: vi.fn().mockResolvedValue({
					content: 'Cut off answer...',
					toolCalls: [],
					usage: { inputTokens: 120, outputTokens: 100, totalTokens: 220 },
					finishReason: 'max_tokens',
				}),
			} as any;

			const result = await runAgentLoop({
				assistantId: 'msg-limit',
				messagesForLLM: [{ role: 'user', content: 'Long request' }],
				chatOptions: {} as ChatOptions,
				provider: mockProvider,
				chatSettings: baseSettings,
				mcpManager: null,
				toolServerMap: {},
				useTextTools: false,
			});

			expect(result.hasTokenLimitBeenHit).toBe(true);
			expect(result.fullResponse).toContain('Cut off answer...');
			expect(result.tokenUsage).toEqual({ inputTokens: 120, outputTokens: 100, totalTokens: 220 });
		});

		it('streaming이 false이면 provider.chat에 onChunk 콜백을 전달하지 않는다', async () => {
			const chatMock = vi.fn().mockResolvedValue({
				content: 'Non-streaming response',
				toolCalls: [],
				finishReason: 'stop',
			});
			const mockProvider = { chat: chatMock } as unknown as ILLMProvider;

			await runAgentLoop({
				assistantId: 'msg-non-stream',
				messagesForLLM: [{ role: 'user', content: 'Hi' }],
				chatOptions: {} as ChatOptions,
				provider: mockProvider,
				chatSettings: { ...baseSettings, streaming: false },
				mcpManager: null,
				toolServerMap: {},
				useTextTools: false,
			});

			expect(chatMock).toHaveBeenCalledTimes(1);
			expect(chatMock.mock.calls[0][2]).toBeUndefined();
		});

		it('멀티 라운드 에이전트 실행 시 cacheReadTokens와 cacheCreationTokens를 누적 합산한다', async () => {
			let round = 0;
			const mockProvider: ILLMProvider = {
				chat: vi.fn().mockImplementation(async () => {
					round++;
					if (round === 1) {
						return {
							content: 'Calling read_note',
							toolCalls: [{ id: 'c1', name: 'read_note', arguments: { path: 'a.md' } }],
							usage: { inputTokens: 1000, outputTokens: 20, totalTokens: 1020, cacheCreationTokens: 900 },
							finishReason: 'tool_calls',
						};
					}
					return {
						content: 'Final answer',
						toolCalls: [],
						usage: { inputTokens: 1200, outputTokens: 30, totalTokens: 1230, cacheReadTokens: 900, cacheCreationTokens: 200 },
						finishReason: 'stop',
					};
				}),
			} as unknown as ILLMProvider;

			const result = await runAgentLoop({
				assistantId: 'msg-cache-acc',
				messagesForLLM: [{ role: 'user', content: 'Read a.md' }],
				chatOptions: {} as ChatOptions,
				provider: mockProvider,
				chatSettings: baseSettings,
				mcpManager: null,
				toolServerMap: {},
				useTextTools: false,
			});

			expect(result.tokenUsage).toEqual({
				inputTokens: 2200,
				outputTokens: 50,
				totalTokens: 2250,
				cacheReadTokens: 900,
				cacheCreationTokens: 1100,
			});
		});

		it('streaming이 true이면 provider.chat에 onChunk 콜백을 전달한다', async () => {
			const chatMock = vi.fn().mockImplementation(async (_msgs, _opts, onChunk?: (c: string) => void) => {
				onChunk?.('Streamed chunk');
				return {
					content: 'Streamed chunk',
					toolCalls: [],
					finishReason: 'stop',
				};
			});
			const mockProvider = { chat: chatMock } as unknown as ILLMProvider;

			const result = await runAgentLoop({
				assistantId: 'msg-stream',
				messagesForLLM: [{ role: 'user', content: 'Hi' }],
				chatOptions: {} as ChatOptions,
				provider: mockProvider,
				chatSettings: { ...baseSettings, streaming: true },
				mcpManager: null,
				toolServerMap: {},
				useTextTools: false,
			});

			expect(chatMock).toHaveBeenCalledTimes(1);
			expect(typeof chatMock.mock.calls[0][2]).toBe('function');
			expect(result.fullResponse).toBe('Streamed chunk');
		});

		it('Anthropic thinkingBlocks가 반환되면 다음 도구 라운드 assistant 메시지에 그대로 보존한다', async () => {
			const capturedMessages: ChatMessage[][] = [];
			let round = 0;
			const mockProvider: ILLMProvider = {
				chat: vi.fn().mockImplementation(async (msgs: ChatMessage[]) => {
					capturedMessages.push(msgs.map((m) => ({ ...m })));
					round++;
					if (round === 1) {
						return {
							content: '<think>\nThinking\n</think>\n',
							toolCalls: [{ id: 'tc1', name: 'read_note', arguments: { path: 'x.md' } }],
							thinkingBlocks: [{ type: 'thinking', thinking: 'Thinking', signature: 'sig-round-1' }],
							finishReason: 'tool_use',
						};
					}
					return {
						content: 'Final reply',
						toolCalls: [],
						finishReason: 'end_turn',
					};
				}),
			} as unknown as ILLMProvider;

			const result = await runAgentLoop({
				assistantId: 'msg-thinking-preserve',
				messagesForLLM: [{ role: 'user', content: 'Check x.md' }],
				chatOptions: {} as ChatOptions,
				provider: mockProvider,
				chatSettings: baseSettings,
				mcpManager: null,
				toolServerMap: {},
				useTextTools: false,
			});

			expect(result.fullResponse).toContain('Final reply');
			expect(capturedMessages).toHaveLength(2);
			const round2Assistant = capturedMessages[1].find((m) => m.role === 'assistant');
			expect(round2Assistant?.thinkingBlocks).toEqual([
				{ type: 'thinking', thinking: 'Thinking', signature: 'sig-round-1' },
			]);
		});

		it('메모리 도구가 실행되어 onMemoryEvent가 호출되면 addMessageMemoryEvent로 기록한다', async () => {
			const { addMessageMemoryEvent } = await import('../../core/store/chatStore');
			const { executeToolCall } = await import('./utils/toolExecutor');

			const sampleEvent = {
				id: 'mem-evt-1',
				action: 'save' as const,
				scope: 'global' as const,
				entryId: 'm1',
				content: '항상 한국어 주석 사용',
				filePath: 'Lumina/Memory/global.md',
			};

			vi.mocked(executeToolCall).mockImplementationOnce(async (tc, _mcp, _map, _txt, _ws, _sig, _skill, memoryCtx) => {
				memoryCtx?.onMemoryEvent?.(sampleEvent);
				return {
					role: 'tool',
					content: '[Memory Saved: m1 (global)] 항상 한국어 주석 사용',
					tool_call_id: tc.id,
				};
			});

			let round = 0;
			const mockProvider = {
				chat: vi.fn().mockImplementation(async () => {
					round++;
					if (round === 1) {
						return {
							content: '',
							toolCalls: [{ id: 'tc-mem', name: 'lumina_save_memory', arguments: { scope: 'global', content: '항상 한국어 주석 사용' } }],
							finishReason: 'tool_calls',
						};
					}
					return {
						content: '기억해 두었습니다.',
						toolCalls: [],
						finishReason: 'stop',
					};
				}),
			} as unknown as ILLMProvider;

			const result = await runAgentLoop({
				assistantId: 'msg-memory-evt',
				messagesForLLM: [{ role: 'user', content: '한국어 주석 선호해' }],
				chatOptions: {} as ChatOptions,
				provider: mockProvider,
				chatSettings: baseSettings,
				mcpManager: null,
				toolServerMap: { lumina_save_memory: '__long_term_memory__' },
				useTextTools: false,
				memoryManager: {} as import('../../core/memory/memoryManager').MemoryManager,
				memoryWriteMode: 'auto',
			});

			expect(result.fullResponse).toBe('기억해 두었습니다.');
			expect(addMessageMemoryEvent).toHaveBeenCalledWith('msg-memory-evt', sampleEvent);
		});
	});
});

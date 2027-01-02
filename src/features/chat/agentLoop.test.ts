import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
	runAgentLoop,
	isTokenLimitReached,
} from './agentLoop';
import {
	pruneMessagesToTokenBudget,
	calculateLoopInputTokenBudget,
} from './utils/agentContextPruner';
import { t } from '../../shared/locales/helpers';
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

		it('Anthropic anthropicContentBlocks와 DeepSeek reasoningContent를 다음 라운드 및 최종 반환에 보존한다', async () => {
			const interleaved = [
				{ type: 'thinking' as const, thinking: 'T1', signature: 's1' },
				{ type: 'text' as const, text: 'Mid' },
				{ type: 'tool_use' as const, id: 'tc1', name: 'read_note', input: { path: 'x.md' } },
			];
			const responseItems = [
				{ type: 'reasoning', id: 'rs_1', encrypted_content: 'enc-round-1' },
				{ type: 'function_call', call_id: 'tc1', name: 'read_note', arguments: '{"path":"x.md"}' },
			];
			const capturedMessages: ChatMessage[][] = [];
			let round = 0;
			const mockProvider: ILLMProvider = {
				chat: vi.fn().mockImplementation(async (msgs: ChatMessage[]) => {
					capturedMessages.push(msgs.map((m) => ({ ...m })));
					round++;
					if (round === 1) {
						return {
							content: 'Mid',
							toolCalls: [{ id: 'tc1', name: 'read_note', arguments: { path: 'x.md' } }],
							anthropicContentBlocks: interleaved,
							openaiResponseItems: responseItems,
							reasoningContent: 'r1-raw-reasoning',
							finishReason: 'tool_use',
						};
					}
					return {
						content: 'Final reply',
						toolCalls: [],
						reasoningContent: 'r2-final-reasoning',
						finishReason: 'end_turn',
					};
				}),
			} as unknown as ILLMProvider;

			const result = await runAgentLoop({
				assistantId: 'msg-ordered-preserve',
				messagesForLLM: [{ role: 'user', content: 'Check x.md' }],
				chatOptions: {} as ChatOptions,
				provider: mockProvider,
				chatSettings: baseSettings,
				mcpManager: null,
				toolServerMap: {},
				useTextTools: false,
			});

			const round2Assistant = capturedMessages[1].find((m) => m.role === 'assistant');
			expect(round2Assistant?.anthropicContentBlocks).toEqual(interleaved);
			expect(round2Assistant?.openaiResponseItems).toEqual(responseItems);
			expect(round2Assistant?.reasoningContent).toBe('r1-raw-reasoning');
			expect(result.reasoningContent).toBe('r2-final-reasoning');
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

		it('2라운드 이상에서 토큰 한도에 도달해도 이전 <think>와 현재 라운드 최신 응답을 모두 보존한다 (!useTextTools)', async () => {
			let round = 0;
			const mockProvider = {
				chat: vi.fn().mockImplementation(async () => {
					round++;
					if (round === 1) {
						return {
							content: '노트를 먼저 읽어보겠습니다.',
							toolCalls: [{ id: 'tc-1', name: 'read_note', arguments: { path: 'a.md' } }],
							finishReason: 'tool_calls',
						};
					}
					return {
						content: '요약 결과 본문입니다...',
						toolCalls: [],
						finishReason: 'max_tokens',
					};
				}),
			} as unknown as ILLMProvider;

			const result = await runAgentLoop({
				assistantId: 'msg-r2-limit',
				messagesForLLM: [{ role: 'user', content: '요약해줘' }],
				chatOptions: {} as ChatOptions,
				provider: mockProvider,
				chatSettings: baseSettings,
				mcpManager: null,
				toolServerMap: { read_note: 'obsidian-lumina' },
				useTextTools: false,
			});

			expect(result.hasTokenLimitBeenHit).toBe(true);
			expect(result.fullResponse).toContain('<think>\n노트를 먼저 읽어보겠습니다.\n</think>');
			expect(result.fullResponse).toContain('요약 결과 본문입니다...');
		});

		it('2라운드 이상 useTextTools 경로에서 토큰 한도(length) 도달 시 정제된 현재 라운드 응답을 보존한다', async () => {
			let round = 0;
			const mockProvider = {
				chat: vi.fn().mockImplementation(async () => {
					round++;
					if (round === 1) {
						return {
							content: '조회 중입니다.<tool_call>{"name":"read_note","arguments":{"path":"a.md"}}</tool_call>',
							toolCalls: [],
							finishReason: 'stop',
						};
					}
					return {
						content: '로컬 모델 최종 답변 중간 절단...',
						toolCalls: [],
						finishReason: 'length',
					};
				}),
			} as unknown as ILLMProvider;

			const result = await runAgentLoop({
				assistantId: 'msg-r2-text-limit',
				messagesForLLM: [{ role: 'user', content: '알려줘' }],
				chatOptions: {} as ChatOptions,
				provider: mockProvider,
				chatSettings: baseSettings,
				mcpManager: null,
				toolServerMap: { read_note: 'obsidian-lumina' },
				useTextTools: true,
			});

			expect(result.hasTokenLimitBeenHit).toBe(true);
			expect(result.fullResponse).toContain('<think>\n조회 중입니다.\n</think>');
			expect(result.fullResponse).toContain('로컬 모델 최종 답변 중간 절단...');
		});

		it('중복 도구 호출 및 최대 라운드 종료 시 <think> 블록이 있어도 중단 안내 문구를 함께 반환한다', async () => {
			const toolCall: ToolCall = { id: 'dup', name: 'read_note', arguments: { path: 'a.md' } };
			const loopProvider = {
				chat: vi.fn().mockResolvedValue({
					content: '다시 확인합니다.',
					toolCalls: [toolCall],
					finishReason: 'tool_calls',
				}),
			} as unknown as ILLMProvider;

			const loopRes = await runAgentLoop({
				assistantId: 'msg-dup-notice',
				messagesForLLM: [{ role: 'user', content: '반복' }],
				chatOptions: {} as ChatOptions,
				provider: loopProvider,
				chatSettings: { ...baseSettings, agentMaxSteps: 5 },
				mcpManager: null,
				toolServerMap: {},
				useTextTools: false,
			});
			expect(loopRes.fullResponse).toContain('<think>\n다시 확인합니다.\n</think>');
			expect(loopRes.fullResponse).toContain(t('uiMessages.agentRepeatedToolCalls'));

			let step = 0;
			const maxStepsProvider = {
				chat: vi.fn().mockImplementation(async () => {
					step++;
					return {
						content: `단계 ${step}`,
						toolCalls: [{ id: `id-${step}`, name: `tool_${step}`, arguments: {} }],
						finishReason: 'tool_calls',
					};
				}),
			} as unknown as ILLMProvider;

			const maxRes = await runAgentLoop({
				assistantId: 'msg-max-notice',
				messagesForLLM: [{ role: 'user', content: '최대' }],
				chatOptions: {} as ChatOptions,
				provider: maxStepsProvider,
				chatSettings: { ...baseSettings, agentMaxSteps: 2 },
				mcpManager: null,
				toolServerMap: {},
				useTextTools: false,
			});
			expect(maxRes.fullResponse).toContain('<think>\n단계 1\n</think>');
			expect(maxRes.fullResponse).toContain(t('uiMessages.agentMaxStepsReached'));
		});

		it('AbortSignal로 루프가 종료되면 최대 라운드 도달 안내 문구를 추가하지 않는다', async () => {
			const controller = new AbortController();
			const mockProvider = {
				chat: vi.fn().mockImplementation(async () => {
					controller.abort();
					return {
						content: '중단 전 추론',
						toolCalls: [{ id: 'tc1', name: 'read_note', arguments: {} }],
						finishReason: 'tool_calls',
					};
				}),
			} as unknown as ILLMProvider;

			const result = await runAgentLoop({
				assistantId: 'msg-abort-clean',
				messagesForLLM: [{ role: 'user', content: '중단' }],
				chatOptions: {} as ChatOptions,
				provider: mockProvider,
				chatSettings: { ...baseSettings, agentMaxSteps: 1 },
				mcpManager: null,
				toolServerMap: {},
				useTextTools: false,
				signal: controller.signal,
			});

			expect(result.fullResponse).not.toContain(t('uiMessages.agentMaxStepsReached'));
		});

		it('컨텍스트 예산 초과 시 오래된 툴 결과를 축약하고 assistant-tool 쌍 무결성을 유지한다', () => {
			const bigText = 'A'.repeat(20_000);
			const messages: ChatMessage[] = [
				{ role: 'system', content: 'System prompt' },
				{ role: 'user', content: 'User question' },
				{ role: 'assistant', content: '', tool_calls: [{ id: 'c1', name: 'read_note', arguments: {} }] },
				{ role: 'tool', name: 'read_note', tool_call_id: 'c1', content: bigText },
				{ role: 'assistant', content: '', tool_calls: [{ id: 'c2', name: 'read_note', arguments: {} }] },
				{ role: 'tool', name: 'read_note', tool_call_id: 'c2', content: bigText },
				{ role: 'assistant', content: '', tool_calls: [{ id: 'c3', name: 'read_note', arguments: {} }] },
				{ role: 'tool', name: 'read_note', tool_call_id: 'c3', content: 'recent result' },
			];

			// 예산 내에서는 원본을 변경하지 않음
			const untouched = pruneMessagesToTokenBudget(messages, 2, 100_000, 'openai', undefined, false);
			expect(untouched.pruned).toBe(false);
			expect(untouched.messages).toBe(messages);

			// 예산 초과 시 오래된 툴 결과 축약 + 최근 라운드와 assistant-tool 짝 유지
			const pruned = pruneMessagesToTokenBudget(messages, 2, 4_000, 'openai', undefined, false);
			expect(pruned.pruned).toBe(true);
			expect(pruned.messages[0]).toEqual({ role: 'system', content: 'System prompt' });
			expect(pruned.messages[1]).toEqual({ role: 'user', content: 'User question' });

			const lastMsg = pruned.messages[pruned.messages.length - 1];
			expect(lastMsg.content).toBe('recent result');

			// 모든 tool 메시지는 직전 assistant 메시지(또는 같은 라운드)와 짝이 맞아야 함
			for (let i = 0; i < pruned.messages.length; i++) {
				if (pruned.messages[i].role === 'tool') {
					const hasPrevAssistant = pruned.messages
						.slice(0, i)
						.some((m) => m.role === 'assistant');
					expect(hasPrevAssistant).toBe(true);
				}
			}

			// 모델별 기본 예산 계산 검증 (로컬 32k 모델 vs 클라우드 모델)
			expect(calculateLoopInputTokenBudget('unknown-local', 'ollama', 4096)).toBeLessThan(32768);
			expect(calculateLoopInputTokenBudget('claude-3-5-sonnet', 'anthropic', 4096)).toBeGreaterThan(100_000);
		});

		it('다회차 루프에서 2단계 과거 히스토리 제거 이후 재프루닝이 일어나도 assistant-tool 쌍을 유지한다', async () => {
			const sentHistorySnapshots: ChatMessage[][] = [];
			const mockProvider: ILLMProvider = {
				providerId: 'mock',
				listModels: vi.fn(),
				stream: vi.fn(),
				embed: vi.fn(),
				chat: vi.fn().mockImplementation(async (msgs: ChatMessage[]) => {
					sentHistorySnapshots.push(msgs.map((m) => ({ ...m })));
					const round = sentHistorySnapshots.length;
					if (round === 1) {
						return {
							content: '',
							toolCalls: [{ id: 'tc-1', name: 'read_note', arguments: { path: 'a.md' } }],
							finishReason: 'tool_calls',
						};
					}
					if (round === 2) {
						return {
							content: '',
							toolCalls: [{ id: 'tc-2', name: 'read_note', arguments: { path: 'b.md' } }],
							finishReason: 'tool_calls',
						};
					}
					return { content: '완료', finishReason: 'stop' };
				}),
			};

			const { executeToolCall } = await import('./utils/toolExecutor');
			vi.mocked(executeToolCall).mockImplementation(async (tc: ToolCall) => ({
				role: 'tool',
				name: tc.name,
				content: 'T'.repeat(8_000),
				tool_call_id: tc.id,
			}));

			const initialMessages: ChatMessage[] = [
				{ role: 'system', content: 'sys' },
				{ role: 'user', content: 'OLD_U1_' + 'x'.repeat(12_000) },
				{ role: 'assistant', content: 'OLD_A1_' + 'y'.repeat(12_000) },
				{ role: 'user', content: 'CURRENT_QUESTION' },
			];

			const result = await runAgentLoop({
				assistantId: 'asst-prune-loop',
				messagesForLLM: initialMessages,
				chatOptions: { model: 'custom-small', maxOutputTokens: 1024 } as ChatOptions,
				provider: mockProvider,
				providerType: 'ollama',
				chatSettings: { agentMaxSteps: 5, streaming: false } as unknown as ChatSettings,
				mcpManager: null,
				toolServerMap: { read_note: 's1' },
				useTextTools: false,
			});

			expect(result.fullResponse).toBe('완료');
			expect(sentHistorySnapshots).toHaveLength(3);

			// 모든 라운드 요청에서 고아 tool 메시지가 없어야 하며, 모든 tool 메시지의 직전 라운드 assistant가 남아 있어야 함
			for (const snapshot of sentHistorySnapshots) {
				let activeToolCallIds = new Set<string>();
				for (const msg of snapshot) {
					if (msg.role === 'assistant') {
						activeToolCallIds = new Set((msg.tool_calls ?? []).map((tc) => tc.id));
					} else if (msg.role === 'tool') {
						expect(activeToolCallIds.has(msg.tool_call_id ?? '')).toBe(true);
					} else {
						activeToolCallIds.clear();
					}
				}
			}
			expect(sentHistorySnapshots[0].some((m) => m.content === 'CURRENT_QUESTION')).toBe(true);
		});

		it('물리 한도를 초과하는 초대형 현재 턴 첨부는 하드 절단해 API에 전달한다', async () => {
			let sentMessages: ChatMessage[] = [];
			const mockProvider: ILLMProvider = {
				providerId: 'mock',
				listModels: vi.fn(),
				stream: vi.fn(),
				embed: vi.fn(),
				chat: vi.fn().mockImplementation(async (msgs: ChatMessage[]) => {
					sentMessages = msgs;
					return { content: '완료', finishReason: 'stop' };
				}),
			};

			const hugeContext = '한'.repeat(40_000); // ~60K tokens (> 32K local hard limit)
			await runAgentLoop({
				assistantId: 'asst-hard-cut',
				messagesForLLM: [
					{ role: 'system', content: 'sys' },
					{
						role: 'user',
						content: `<context>\n${hugeContext}\n</context>\n\nUser Question: 요약해줘`,
					},
				],
				chatOptions: { model: 'custom-small', maxOutputTokens: 2048 } as ChatOptions,
				provider: mockProvider,
				providerType: 'ollama',
				chatSettings: { agentMaxSteps: 3, streaming: false } as unknown as ChatSettings,
				mcpManager: null,
				toolServerMap: {},
				useTextTools: false,
			});

			expect(sentMessages).toHaveLength(2);
			expect(String(sentMessages[1].content)).toContain('User Question: 요약해줘');
			expect(String(sentMessages[1].content)).toContain('[... truncated to fit model context limit ...]');
			expect(String(sentMessages[1].content).length).toBeLessThan(hugeContext.length);
		});

		it('1라운드 이후 과거 턴이 제거될 때도 누락된 dedupedCurrentAttachmentFallbacks를 복구하고 예산을 재검증한다', async () => {
			const sentSnapshots: ChatMessage[][] = [];
			const mockProvider: ILLMProvider = {
				providerId: 'mock',
				listModels: vi.fn(),
				stream: vi.fn(),
				embed: vi.fn(),
				chat: vi.fn().mockImplementation(async (msgs: ChatMessage[]) => {
					sentSnapshots.push(msgs.map((m) => ({ ...m })));
					if (sentSnapshots.length === 1) {
						return {
							content: '',
							toolCalls: [{ id: 'tc-r1', name: 'read_note', arguments: { path: 'x.md' } }],
							finishReason: 'tool_calls',
						};
					}
					return { content: 'done', finishReason: 'stop' };
				}),
			};

			const { executeToolCall } = await import('./utils/toolExecutor');
			vi.mocked(executeToolCall).mockResolvedValueOnce({
				role: 'tool',
				name: 'read_note',
				content: 'T'.repeat(60_000),
				tool_call_id: 'tc-r1',
			});

			await runAgentLoop({
				assistantId: 'asst-r2-recover',
				messagesForLLM: [
					{ role: 'system', content: 'sys' },
					{ role: 'user', content: 'SPEC_DOC_BODY ' + 'a'.repeat(40_000) },
					{ role: 'assistant', content: 'prev-a' },
					{ role: 'user', content: 'follow-up question' },
				],
				chatOptions: { model: 'custom-small', maxOutputTokens: 2048 } as ChatOptions,
				provider: mockProvider,
				providerType: 'ollama',
				chatSettings: { agentMaxSteps: 4, streaming: false } as unknown as ChatSettings,
				mcpManager: null,
				toolServerMap: { read_note: 's1' },
				useTextTools: false,
				dedupedCurrentAttachmentFallbacks: [{ sourceTurnId: 'u1', text: 'SPEC_DOC_BODY' }],
			});

			expect(sentSnapshots).toHaveLength(2);
			const round2InitialUser = sentSnapshots[1].find((m) => m.role === 'user');
			expect(String(round2InitialUser?.content)).toContain('SPEC_DOC_BODY');
			expect(String(round2InitialUser?.content)).toContain('follow-up question');
		});

		it('재프루닝으로 두 번째 과거 턴이 탈락해도 다회전 복구로 두 첨부를 모두 보존한다', async () => {
			let sentMessages: ChatMessage[] = [];
			const mockProvider: ILLMProvider = {
				providerId: 'mock',
				listModels: vi.fn(),
				stream: vi.fn(),
				embed: vi.fn(),
				chat: vi.fn().mockImplementation(async (msgs: ChatMessage[]) => {
					sentMessages = msgs.map((m) => ({ ...m }));
					return { content: 'done', finishReason: 'stop' };
				}),
			};

			const budget = calculateLoopInputTokenBudget('custom-small', 'ollama', 2048);
			const fallbackA = `FALLBACK_A:${'a'.repeat(Math.floor(budget * 2.6))}`;
			const fallbackB = 'FALLBACK_B_MARKER';

			await runAgentLoop({
				assistantId: 'asst-multipass-recover',
				messagesForLLM: [
					{ role: 'system', content: 'sys' },
					{ role: 'user', content: `OLD_A:${'x'.repeat(Math.floor(budget * 2))}` },
					{ role: 'assistant', content: 'ack-a' },
					{ role: 'user', content: `OLD_B:${'y'.repeat(Math.floor(budget * 2))}` },
					{ role: 'assistant', content: 'ack-b' },
					{ role: 'user', content: 'final question' },
				],
				chatOptions: { model: 'custom-small', maxOutputTokens: 2048 } as ChatOptions,
				provider: mockProvider,
				providerType: 'ollama',
				chatSettings: { agentMaxSteps: 3, streaming: false } as unknown as ChatSettings,
				mcpManager: null,
				toolServerMap: {},
				useTextTools: false,
				dedupedCurrentAttachmentFallbacks: [
					{ sourceTurnId: 'uA', text: fallbackA },
					{ sourceTurnId: 'uB', text: fallbackB },
				],
			});

			const userMsg = sentMessages.find((m) => m.role === 'user');
			expect(String(userMsg?.content)).toContain('FALLBACK_A:');
			expect(String(userMsg?.content)).toContain('FALLBACK_B_MARKER');
			expect(String(userMsg?.content)).toContain('final question');
		});
	});
});

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { get } from 'svelte/store';
import type LuminaPlugin from '../../../main';
import { DEFAULT_SETTINGS } from '../../../core/settings/defaultSettings';
import {
	messages,
	sessionSummary,
	summaryUpToMessageId,
	currentSessionId,
	currentSessionTitle,
	resetChat,
} from '../../../core/store/chatStore';
import type { LLMProviderConfig } from '../../../shared/types/settings.types';
import type { UIChatMessage } from '../../../shared/types/chat.types';

vi.mock('../../../core/llm-providers', () => ({
	createProvider: vi.fn(),
}));

vi.mock('../history', () => ({
	saveSession: vi.fn().mockResolvedValue(undefined),
}));

import { createProvider } from '../../../core/llm-providers';
import { saveSession } from '../history';
import { triggerAutoSummarization, summarizeConversation } from './summarizationHelper';

function makeMessages(turns: number): UIChatMessage[] {
	const list: UIChatMessage[] = [];
	for (let i = 1; i <= turns; i++) {
		list.push({
			id: `u-${i}`,
			role: 'user',
			content: `질문 ${i}`,
			isStreaming: false,
			timestamp: i * 1000,
		});
		list.push({
			id: `a-${i}`,
			role: 'assistant',
			content: `답변 ${i}`,
			isStreaming: false,
			timestamp: i * 1000 + 500,
		});
	}
	return list;
}

function createPlugin(overrides?: {
	taskProviderId?: string;
	taskModelId?: string;
	autoSaveHistory?: boolean;
	providers?: LLMProviderConfig[];
}) {
	const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as typeof DEFAULT_SETTINGS;
	settings.chat.autoSaveHistory = overrides?.autoSaveHistory ?? false;
	settings.connections.taskProviderId = overrides?.taskProviderId ?? '';
	settings.connections.taskModelId = overrides?.taskModelId ?? '';
	settings.connections.providers = overrides?.providers ?? [];

	return {
		app: {
			vault: { adapter: { getBasePath: () => '' } },
		},
		settings,
	} as unknown as LuminaPlugin;
}

const mainProvider: LLMProviderConfig = {
	id: 'openai-main',
	type: 'openai',
	credential: 'sk-main',
	availableModels: ['gpt-4o'],
	isVerified: true,
};

const taskProvider: LLMProviderConfig = {
	id: 'openai-task',
	type: 'openai',
	credential: 'sk-task',
	availableModels: ['gpt-4o-mini'],
	isVerified: true,
};

describe('summarizationHelper', () => {
	beforeEach(() => {
		resetChat();
		vi.clearAllMocks();
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	describe('triggerAutoSummarization', () => {
		it('CLI 프로바이더는 자동 요약을 건너뛴다', async () => {
			messages.set(makeMessages(10));
			const cliProvider: LLMProviderConfig = {
				id: 'cli-1',
				type: 'cli-claude-code',
				credential: '',
				availableModels: ['claude'],
				isVerified: true,
			};
			await triggerAutoSummarization(createPlugin(), cliProvider, 'claude', 3);
			expect(createProvider).not.toHaveBeenCalled();
		});

		it('미요약 메시지 수가 contextWindowTurns * 2 미만이면 요약을 실행하지 않는다', async () => {
			messages.set(makeMessages(2)); // 4 messages < 3 * 2
			await triggerAutoSummarization(createPlugin(), mainProvider, 'gpt-4o', 3);
			expect(createProvider).not.toHaveBeenCalled();
		});

		it('임계치 이상일 때 최근 2턴을 제외하고 요약하며 <think> 태그를 제거해 스토어와 히스토리에 반영한다', async () => {
			messages.set(makeMessages(4)); // 8 messages >= 3 * 2 -> summarize first 4, keep last 4
			currentSessionId.set('sess-1');
			currentSessionTitle.set('테스트 대화');

			const chatSpy = vi.fn().mockResolvedValue({
				content: '<think>내부 사고</think>\n핵심 요약 내용',
				usage: { inputTokens: 10, outputTokens: 20, totalTokens: 30 },
			});
			vi.mocked(createProvider).mockReturnValue({ chat: chatSpy } as unknown as ReturnType<typeof createProvider>);

			const plugin = createPlugin({ autoSaveHistory: true, providers: [mainProvider] });
			await triggerAutoSummarization(plugin, mainProvider, 'gpt-4o', 3);

			expect(chatSpy).toHaveBeenCalledTimes(1);
			expect(get(sessionSummary)).toBe('핵심 요약 내용');
			expect(get(summaryUpToMessageId)).toBe('a-2');
			expect(saveSession).toHaveBeenCalledTimes(1);
		});

		it('태스크 모델이 실패하면 검증된 메인 모델로 폴백한다', async () => {
			messages.set(makeMessages(4));
			const taskChat = vi.fn().mockRejectedValue(new Error('Task model 503'));
			const mainChat = vi.fn().mockResolvedValue({ content: '메인 모델 폴백 요약' });

			vi.mocked(createProvider)
				.mockReturnValueOnce({ chat: taskChat } as unknown as ReturnType<typeof createProvider>)
				.mockReturnValueOnce({ chat: mainChat } as unknown as ReturnType<typeof createProvider>);

			const plugin = createPlugin({
				taskProviderId: taskProvider.id,
				taskModelId: 'gpt-4o-mini',
				providers: [mainProvider, taskProvider],
			});

			await triggerAutoSummarization(plugin, mainProvider, 'gpt-4o', 3);

			expect(taskChat).toHaveBeenCalledTimes(1);
			expect(mainChat).toHaveBeenCalledTimes(1);
			expect(get(sessionSummary)).toBe('메인 모델 폴백 요약');
		});

		it('턴 수 미만이어도 미요약 토큰이 임계치 이상이면 조기 요약을 발동하고 장문 코드/<think>를 전처리한다', async () => {
			const hugeCode = '```ts\n' + 'const a = 1;\n'.repeat(200) + '```';
			const longText = `<think>hidden</think>\n${hugeCode}\n${'z'.repeat(5000)}`;
			// 3턴(6개 메시지) -> 기본 contextWindowTurns=10(20개) 미만이지만 토큰 임계치(8K/24K) 초과
			messages.set([
				{
					id: 'u-1',
					role: 'user',
					content: longText,
					attachments: [{ type: 'file', path: 'src/app.ts', name: 'app.ts' }],
					isStreaming: false,
					timestamp: 1,
				},
				{ id: 'a-1', role: 'assistant', content: '가'.repeat(6000), isStreaming: false, timestamp: 2 },
				{ id: 'u-2', role: 'user', content: '두번째', isStreaming: false, timestamp: 3 },
				{ id: 'a-2', role: 'assistant', content: '답변2', isStreaming: false, timestamp: 4 },
				{ id: 'u-3', role: 'user', content: '세번째', isStreaming: false, timestamp: 5 },
				{ id: 'a-3', role: 'assistant', content: '답변3', isStreaming: false, timestamp: 6 },
			]);

			const chatSpy = vi.fn().mockResolvedValue({ content: '조기 요약 결과' });
			vi.mocked(createProvider).mockReturnValue({ chat: chatSpy } as unknown as ReturnType<typeof createProvider>);

			const localProvider: LLMProviderConfig = {
				id: 'local-1',
				type: 'ollama',
				credential: '',
				availableModels: ['qwen3:8b'],
				isVerified: true,
			};
			await triggerAutoSummarization(createPlugin(), localProvider, 'qwen3:8b', 10);

			expect(chatSpy).toHaveBeenCalledTimes(1);
			const sentPrompt = String((chatSpy.mock.calls[0][0] as Array<{ content: string }>)[0].content);
			expect(sentPrompt).not.toContain('hidden');
			expect(sentPrompt).toContain('[Attachments: app.ts]');
			expect(sentPrompt).toContain('code block truncated');
			expect(sentPrompt).toContain('truncated for summary');
			expect(get(sessionSummary)).toBe('조기 요약 결과');
		});

		it('최신 2턴만 토큰 임계치를 초과하고 요약 대상(이전 턴)이 짧으면 조기 요약을 발동하지 않는다', async () => {
			messages.set([
				{ id: 'u-1', role: 'user', content: '짧은 질문', isStreaming: false, timestamp: 1 },
				{ id: 'a-1', role: 'assistant', content: '짧은 답변', isStreaming: false, timestamp: 2 },
				{ id: 'u-2', role: 'user', content: '가'.repeat(10_000), isStreaming: false, timestamp: 3 },
				{ id: 'a-2', role: 'assistant', content: '가'.repeat(10_000), isStreaming: false, timestamp: 4 },
				{ id: 'u-3', role: 'user', content: '최근 질문', isStreaming: false, timestamp: 5 },
				{ id: 'a-3', role: 'assistant', content: '최근 답변', isStreaming: false, timestamp: 6 },
			]);

			const localProvider: LLMProviderConfig = {
				id: 'local-1',
				type: 'ollama',
				credential: '',
				availableModels: ['qwen3:8b'],
				isVerified: true,
			};
			await triggerAutoSummarization(createPlugin(), localProvider, 'qwen3:8b', 10);

			expect(createProvider).not.toHaveBeenCalled();
		});

		it('자동 요약 진행 중 중복 호출을 차단하고, 세션 전환 시 이전 결과를 폐기한다', async () => {
			messages.set(makeMessages(4));
			let resolveSummary: ((v: { content: string }) => void) | null = null;
			const chatSpy = vi.fn().mockImplementation(
				() =>
					new Promise<{ content: string }>((resolve) => {
						resolveSummary = resolve;
					}),
			);
			vi.mocked(createProvider).mockReturnValue({ chat: chatSpy } as unknown as ReturnType<typeof createProvider>);

			const plugin = createPlugin({ providers: [mainProvider] });
			const p1 = triggerAutoSummarization(plugin, mainProvider, 'gpt-4o', 3);
			// 진행 중 중복 호출은 즉시 반환되어 chatSpy가 1회만 호출돼야 함
			await triggerAutoSummarization(plugin, mainProvider, 'gpt-4o', 3);
			expect(chatSpy).toHaveBeenCalledTimes(1);

			// 요약 완료 전에 세션 전환
			resetChat();
			resolveSummary!({ content: '구 세션 요약' });
			await p1;

			expect(get(sessionSummary)).toBeUndefined();
			expect(get(summaryUpToMessageId)).toBeUndefined();
		});
	});

	describe('summarizeConversation', () => {
		it('대화가 2턴(4개 메시지) 이하이면 too-short를 반환한다', async () => {
			messages.set(makeMessages(2));
			const res = await summarizeConversation(createPlugin(), mainProvider, 'gpt-4o');
			expect(res).toEqual({ status: 'too-short' });
			expect(createProvider).not.toHaveBeenCalled();
		});

		it('이전 요약 대상 외 새로 압축할 메시지가 없으면 too-short를 반환한다', async () => {
			messages.set(makeMessages(3)); // 6 messages -> target = first 2 (u-1, a-1)
			summaryUpToMessageId.set('a-1');
			const res = await summarizeConversation(createPlugin(), mainProvider, 'gpt-4o');
			expect(res).toEqual({ status: 'too-short' });
		});

		it('수동 압축 성공 시 이전 메시지를 합성 요약 메시지 1개로 치환하고 최신 2턴을 유지한다', async () => {
			messages.set(makeMessages(4)); // 8 messages -> compress 4, keep 4
			vi.mocked(createProvider).mockReturnValue({
				chat: vi.fn().mockResolvedValue({ content: '압축된 대화 요약' }),
			} as unknown as ReturnType<typeof createProvider>);

			const res = await summarizeConversation(createPlugin(), mainProvider, 'gpt-4o');

			expect(res.status).toBe('ok');
			if (res.status === 'ok') {
				expect(res.messages).toBe(4);
				expect(res.tokens).toBeGreaterThan(0);
			}

			const updated = get(messages);
			expect(updated).toHaveLength(5); // 1 synthetic summary + 4 recent messages
			expect(updated[0].isContextSummary).toBe(true);
			expect(updated[0].content).toContain('압축된 대화 요약');
			expect(get(sessionSummary)).toBe('압축된 대화 요약');
			expect(get(summaryUpToMessageId)).toBe(updated[0].id);
		});

		it('모델이 빈 응답을 반환하면 error 상태를 반환하고 스토어를 변경하지 않는다', async () => {
			messages.set(makeMessages(4));
			vi.mocked(createProvider).mockReturnValue({
				chat: vi.fn().mockResolvedValue({ content: '   ' }),
			} as unknown as ReturnType<typeof createProvider>);

			const res = await summarizeConversation(createPlugin(), mainProvider, 'gpt-4o');
			expect(res.status).toBe('error');
			if (res.status === 'error') {
				expect(res.reason).toBe('Empty response from model');
			}
			expect(get(messages)).toHaveLength(8);
		});
	});
});

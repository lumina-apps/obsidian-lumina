/**
 * reasoningSafeCall.test.ts
 * 공용 추론-안전 호출 헬퍼(`resolveSafeMaxOutputTokens`, `chatWithTruncationRetry`, `streamWithTruncationRetry`) 검증
 */
import { describe, it, expect, vi } from 'vitest';
import type { ChatMessage, ChatOptions, ILLMProvider } from '../../shared/types/llm.types';
import {
	SAFE_MAX_OUTPUT_TOKENS_CEILING,
	chatWithTruncationRetry,
	resolveSafeMaxOutputTokens,
	streamWithTruncationRetry,
} from './reasoningSafeCall';
import { RepetitionLoopError } from './repetitionGuard';

function makeProvider(overrides: Partial<ILLMProvider>): ILLMProvider {
	return {
		providerId: 'mock',
		listModels: vi.fn().mockResolvedValue(['m']),
		chat: vi.fn(),
		stream: vi.fn(),
		embed: vi.fn().mockResolvedValue([]),
		...overrides,
	};
}

const BASE_MESSAGES: ChatMessage[] = [
	{ role: 'system', content: 'Base system instruction' },
	{ role: 'user', content: 'Summarize this' },
];

const BASE_OPTIONS: ChatOptions = {
	model: 'gemini-2.5-flash',
	temperature: 0.3,
	maxOutputTokens: 8192,
};

describe('reasoningSafeCall', () => {
	describe('resolveSafeMaxOutputTokens', () => {
		it('미설정·하한 미만·상한 초과·정상값을 올바르게 보정한다', () => {
			expect(resolveSafeMaxOutputTokens(undefined, 8192)).toBe(8192);
			expect(resolveSafeMaxOutputTokens(0, 8192)).toBe(8192);
			expect(resolveSafeMaxOutputTokens(-100, 8192)).toBe(8192);
			expect(resolveSafeMaxOutputTokens(2000, 8192)).toBe(8192);
			expect(resolveSafeMaxOutputTokens(12000.8, 8192)).toBe(12000);
			expect(resolveSafeMaxOutputTokens(100_000, 8192)).toBe(SAFE_MAX_OUTPUT_TOKENS_CEILING);
		});
	});

	describe('chatWithTruncationRetry', () => {
		it('1차 응답이 비어 있지 않고 잘리지 않으면 재시도하지 않는다', async () => {
			const chatSpy = vi.fn().mockResolvedValue({
				content: 'Complete answer',
				finishReason: 'stop',
				usage: { inputTokens: 10, outputTokens: 20, totalTokens: 30 },
			});
			const onRetry = vi.fn();

			const res = await chatWithTruncationRetry({
				provider: makeProvider({ chat: chatSpy }),
				messages: BASE_MESSAGES,
				options: BASE_OPTIONS,
				onRetry,
			});

			expect(chatSpy).toHaveBeenCalledTimes(1);
			expect(onRetry).not.toHaveBeenCalled();
			expect(res).toMatchObject({
				cleanedContent: 'Complete answer',
				finishReason: 'stop',
				retried: false,
				truncated: false,
				hadOnlyReasoning: false,
			});
		});

		it.each(['length', 'max_tokens', 'MAX_TOKENS'])(
			'1차 응답이 %s로 잘리면 reasoning: off + 간결 지시문으로 1회 재시도한다',
			async (reason) => {
				const chatSpy = vi
					.fn()
					.mockResolvedValueOnce({ content: 'Partial output', finishReason: reason })
					.mockResolvedValueOnce({ content: 'Recovered full output', finishReason: 'stop' });
				const onRetry = vi.fn();

				const res = await chatWithTruncationRetry({
					provider: makeProvider({ chat: chatSpy }),
					messages: BASE_MESSAGES,
					options: BASE_OPTIONS,
					retryTemperature: 0.1,
					onRetry,
				});

				expect(chatSpy).toHaveBeenCalledTimes(2);
				expect(onRetry).toHaveBeenCalledWith('truncated');
				expect(chatSpy.mock.calls[1][0][0].content).toContain('Base system instruction');
				expect(chatSpy.mock.calls[1][0][0].content).toContain('CRITICAL:');
				expect(chatSpy.mock.calls[1][1]).toMatchObject({
					reasoning: { effort: 'off' },
					temperature: 0.1,
				});
				expect(res).toMatchObject({
					cleanedContent: 'Recovered full output',
					retried: true,
					truncated: false,
					hadOnlyReasoning: false,
				});
			},
		);

		it('1차가 추론 태그만으로 본문이 비었을 때 재시도하고, 재시도 결과가 짧아진 잘림이면 1차를 유지한다', async () => {
			// 빈 본문 → 재시도 성공
			const emptyChat = vi
				.fn()
				.mockResolvedValueOnce({ content: '<|channel>thought thinking only<channel|>', finishReason: 'MAX_TOKENS' })
				.mockResolvedValueOnce({ content: 'Final body', finishReason: 'stop' });
			const onRetry = vi.fn();
			const emptyRes = await chatWithTruncationRetry({
				provider: makeProvider({ chat: emptyChat }),
				messages: [{ role: 'user', content: 'No system msg' }],
				options: BASE_OPTIONS,
				onRetry,
			});
			expect(onRetry).toHaveBeenCalledWith('empty');
			expect(emptyChat.mock.calls[1][0][0].role).toBe('system');
			expect(emptyRes.cleanedContent).toBe('Final body');

			// 재시도도 잘렸는데 1차보다 짧으면 1차 유지
			const shorterChat = vi
				.fn()
				.mockResolvedValueOnce({ content: 'Much longer first partial result', finishReason: 'length' })
				.mockResolvedValueOnce({ content: 'Short', finishReason: 'length' });
			const keptRes = await chatWithTruncationRetry({
				provider: makeProvider({ chat: shorterChat }),
				messages: BASE_MESSAGES,
				options: BASE_OPTIONS,
			});
			expect(keptRes).toMatchObject({
				cleanedContent: 'Much longer first partial result',
				retried: true,
				truncated: true,
			});
		});

		it('AbortSignal이 이미 중단되었으면 재시도하지 않고 네트워크 에러는 즉시 전파한다', async () => {
			const ac = new AbortController();
			const chatAbort = vi.fn(async () => {
				ac.abort();
				return { content: '', finishReason: 'length' };
			});
			const abortRes = await chatWithTruncationRetry({
				provider: makeProvider({ chat: chatAbort }),
				messages: BASE_MESSAGES,
				options: { ...BASE_OPTIONS, signal: ac.signal },
			});
			expect(chatAbort).toHaveBeenCalledTimes(1);
			expect(abortRes.retried).toBe(false);

			const netChat = vi.fn().mockRejectedValue(new Error('503 Service Unavailable'));
			await expect(
				chatWithTruncationRetry({
					provider: makeProvider({ chat: netChat }),
					messages: BASE_MESSAGES,
					options: BASE_OPTIONS,
				}),
			).rejects.toThrow('503 Service Unavailable');
			expect(netChat).toHaveBeenCalledTimes(1);
		});
	});

	describe('streamWithTruncationRetry', () => {
		it('부분 출력 후 MAX_TOKENS 잘림 시 reasoning: off로 재시도하고 비어 있지 않을 때만 청크를 갱신한다', async () => {
			const chunks: string[] = [];
			const streamSpy = vi
				.fn()
				.mockImplementationOnce(async (_m: unknown, _o: unknown, onChunk: (c: string) => void) => {
					onChunk('Partial first');
					return { finishReason: 'MAX_TOKENS' };
				})
				.mockImplementationOnce(async (_m: unknown, _o: unknown, onChunk: (c: string) => void) => {
					onChunk('<think>short</think>');
					onChunk('Complete second answer');
					return { finishReason: 'stop' };
				});

			const res = await streamWithTruncationRetry({
				provider: makeProvider({ stream: streamSpy }),
				messages: BASE_MESSAGES,
				options: BASE_OPTIONS,
				onChunk: (acc) => chunks.push(acc),
			});

			expect(streamSpy).toHaveBeenCalledTimes(2);
			expect(streamSpy.mock.calls[1][1]).toMatchObject({ reasoning: { effort: 'off' } });
			// 재시도 중 추론 태그만 들어온 순간에 빈 문자열이 UI에 전달되지 않아야 함
			expect(chunks).not.toContain('');
			expect(chunks[chunks.length - 1]).toBe('Complete second answer');
			expect(res).toMatchObject({
				cleanedContent: 'Complete second answer',
				retried: true,
				truncated: false,
				hadOnlyReasoning: false,
			});
		});

		it('양쪽 모두 추론 토큰만 출력해 본문이 비면 hadOnlyReasoning: true를 반환한다', async () => {
			const streamSpy = vi
				.fn()
				.mockImplementationOnce(async (_m: unknown, _o: unknown, onChunk: (c: string) => void) => {
					onChunk('<think>exhausted 1');
					return { finishReason: 'length' };
				})
				.mockImplementationOnce(async (_m: unknown, _o: unknown, onChunk: (c: string) => void) => {
					onChunk('<|channel>thought exhausted 2');
					return { finishReason: 'MAX_TOKENS' };
				});

			const res = await streamWithTruncationRetry({
				provider: makeProvider({ stream: streamSpy }),
				messages: BASE_MESSAGES,
				options: BASE_OPTIONS,
			});

			expect(res).toMatchObject({
				cleanedContent: '',
				retried: true,
				truncated: true,
				hadOnlyReasoning: true,
			});
		});

		it('스트리밍 도중 AbortSignal이 중단되면 재시도하지 않는다', async () => {
			const ac = new AbortController();
			const streamSpy = vi.fn(async (_m: unknown, _o: unknown, onChunk: (c: string) => void) => {
				onChunk('partial');
				ac.abort();
				return { finishReason: 'length' };
			});

			const res = await streamWithTruncationRetry({
				provider: makeProvider({ stream: streamSpy }),
				messages: BASE_MESSAGES,
				options: { ...BASE_OPTIONS, signal: ac.signal },
			});

			expect(streamSpy).toHaveBeenCalledTimes(1);
			expect(res.retried).toBe(false);
		});

		it('스트리밍 중 반복 퇴화 루프가 감지되면 내부 시그널을 즉시 중단하고 재시도 없이 RepetitionLoopError를 던진다', async () => {
			let abortedMidStream = false;
			let chunksDelivered = 0;
			const onRetry = vi.fn();
			const streamSpy = vi.fn(
				async (_m: unknown, opts: ChatOptions, onChunk: (c: string) => void) => {
					onChunk('정상 보고서 서두입니다.\n');
					for (let i = 0; i < 40; i++) {
						if (opts.signal?.aborted) {
							abortedMidStream = true;
							const abortErr = new Error('Aborted');
							abortErr.name = 'AbortError';
							throw abortErr;
						}
						chunksDelivered++;
						onChunk('formation');
					}
					return { finishReason: 'length' };
				},
			);

			await expect(
				streamWithTruncationRetry({
					provider: makeProvider({ stream: streamSpy }),
					messages: BASE_MESSAGES,
					options: BASE_OPTIONS,
					onRetry,
				}),
			).rejects.toBeInstanceOf(RepetitionLoopError);

			expect(abortedMidStream).toBe(true);
			expect(chunksDelivered).toBeLessThan(20);
			// length 잘림으로 오인해 2차 재시도하지 않아야 함
			expect(streamSpy).toHaveBeenCalledTimes(1);
			expect(onRetry).not.toHaveBeenCalled();
		});

		it('스트리밍 청크가 짧은 시간에 몰려도 스로틀링해 cleanOutput·onChunk 호출을 줄이고 종료 시 최종 본문을 플러시한다', async () => {
			vi.useFakeTimers();
			try {
				const cleanSpy = vi.fn((raw: string) => raw.trim());
				const received: string[] = [];
				const streamSpy = vi.fn(async (_m: unknown, _o: unknown, onChunk: (c: string) => void) => {
					for (let i = 1; i <= 20; i++) {
						onChunk(`token${i} `);
					}
					return { finishReason: 'stop' };
				});

				const res = await streamWithTruncationRetry({
					provider: makeProvider({ stream: streamSpy }),
					messages: BASE_MESSAGES,
					options: BASE_OPTIONS,
					cleanOutput: cleanSpy,
					chunkThrottleMs: 60,
					onChunk: (acc) => received.push(acc),
				});

				// 첫 청크(leading) + 종료 시 최종 플러시로 20회보다 훨씬 적게 호출되어야 함
				expect(received.length).toBeLessThanOrEqual(2);
				expect(received[received.length - 1]).toBe(res.cleanedContent);
				expect(res.cleanedContent).toContain('token20');
				// 미해제 타이머가 남아 있지 않아야 함
				expect(vi.getTimerCount()).toBe(0);
			} finally {
				vi.useRealTimers();
			}
		});
	});

	describe('chatWithTruncationRetry 반복 루프 가드', () => {
		it('비스트리밍 응답 말미에 반복 루프가 감지되면 재시도 없이 RepetitionLoopError를 던진다', async () => {
			const onRetry = vi.fn();
			const chatSpy = vi.fn().mockResolvedValue({
				content: `정상 문장 후 ${'formation'.repeat(16)}`,
				finishReason: 'length',
			});

			await expect(
				chatWithTruncationRetry({
					provider: makeProvider({ chat: chatSpy }),
					messages: BASE_MESSAGES,
					options: BASE_OPTIONS,
					onRetry,
				}),
			).rejects.toBeInstanceOf(RepetitionLoopError);

			expect(chatSpy).toHaveBeenCalledTimes(1);
			expect(onRetry).not.toHaveBeenCalled();
		});
	});
});

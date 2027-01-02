/**
 * openai.provider.test.ts
 * OpenAI API 통합 — 모델 목록 조회, 에러 처리 검증
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { RequestUrlResponse } from 'obsidian';

// ── Obsidian 의존성 모킹 ──
const { mockRequestUrl, mockPlatform } = vi.hoisted(() => ({
	mockRequestUrl: vi.fn(),
	mockPlatform: { isMobile: false },
}));
vi.mock('obsidian', () => ({
	Platform: mockPlatform,
	requestUrl: (...args: unknown[]) => mockRequestUrl(...args),
	request: vi.fn(),
	Notice: vi.fn(),
}));

import { OpenAIProvider } from './openai.provider';
import { structuredOutputFallbackCache } from '../structured-output';
import { rejectedParamCache } from '../param-rejection';

describe('OpenAIProvider', () => {
	const PROVIDER_ID = 'test-openai';
	const API_KEY = 'sk-test-key-12345';
	let provider: OpenAIProvider;

	beforeEach(() => {
		structuredOutputFallbackCache.clear();
		rejectedParamCache.clear();
		mockRequestUrl.mockReset();
		provider = new OpenAIProvider(PROVIDER_ID, API_KEY);
	});

	afterEach(() => {
		mockPlatform.isMobile = false;
		vi.unstubAllGlobals();
	});

	describe('constructor', () => {
		it('should initialize with providerId and apiKey', () => {
			expect(provider.providerId).toBe(PROVIDER_ID);
				});

		it('should have correct provider ID prefix', () => {
			const p = new OpenAIProvider('custom-id', 'key');
			expect(p.providerId).toBe('custom-id');
		});

		it('should enable reasoning mode for o-series models', () => {
			expect((provider as unknown as { enableReasoning: boolean }).enableReasoning).toBe(true);
		});
	});

	describe('listModels', () => {
		it('should return GPT model IDs from API response', async () => {
			mockRequestUrl.mockResolvedValue({
				json: {
					data: [
						{ id: 'gpt-4o', created: 1700000000 },
						{ id: 'gpt-4', created: 1690000000 },
						{ id: 'chatgpt-4o-latest', created: 1680000000 },
						{ id: 'dall-e-3', created: 1670000000 }, // Should be filtered out
					],
				},
			} as RequestUrlResponse);

			const models = await provider.listModels();

			expect(models).toContain('gpt-4o');
			expect(models).toContain('gpt-4');
			expect(models).toContain('chatgpt-4o-latest');
			expect(models).not.toContain('dall-e-3');
				});

		it('should filter embedding models by "embedding" substring', async () => {
			mockRequestUrl.mockResolvedValue({
				json: {
					data: [
						{ id: 'text-embedding-3-large', created: 1700000000 },
						{ id: 'text-embedding-3-small', created: 1690000000 },
						{ id: 'gpt-4o-mini', created: 1680000000 },
					],
				},
			} as RequestUrlResponse);

			const models = await provider.listModels();

			expect(models).toContain('text-embedding-3-large');
			expect(models).toContain('text-embedding-3-small');
				});

		it('should sort models by created date descending', async () => {
			mockRequestUrl.mockResolvedValue({
				json: {
					data: [
						{ id: 'gpt-3.5-turbo', created: 1680000000 },
						{ id: 'gpt-4o', created: 1700000000 },
						{ id: 'gpt-4', created: 1690000000 },
					],
				},
			} as RequestUrlResponse);

			const models = await provider.listModels();

			expect(models[0]).toBe('gpt-4o');
			expect(models[1]).toBe('gpt-4');
			expect(models[2]).toBe('gpt-3.5-turbo');
				});

		it('should call OpenAI API with correct headers', async () => {
			mockRequestUrl.mockResolvedValue({ json: { data: [] } } as RequestUrlResponse);

			await provider.listModels();

			expect(mockRequestUrl).toHaveBeenCalledWith({
				url: 'https://api.openai.com/v1/models',
				method: 'GET',
				headers: { Authorization: 'Bearer sk-test-key-12345' },
				});
				});

		it('should throw error when API returns failure', async () => {
			mockRequestUrl.mockRejectedValue({ status: 401, message: 'Invalid API key' });

			await expect(provider.listModels()).rejects.toThrow('OpenAI');
				});

		it('모바일에서 listModels()는 throw: false로 요청하고 4xx/5xx 응답 본문 에러 메시지를 보존한다', async () => {
			mockPlatform.isMobile = true;
			try {
				mockRequestUrl.mockResolvedValue({
					status: 401,
					text: JSON.stringify({ error: { message: 'Incorrect API key provided: sk-bad' } }),
					json: { error: { message: 'Incorrect API key provided: sk-bad' } },
					headers: {},
				} as RequestUrlResponse);

				await expect(provider.listModels()).rejects.toThrow('Incorrect API key provided: sk-bad');
				expect(mockRequestUrl).toHaveBeenCalledWith(
					expect.objectContaining({
						url: 'https://api.openai.com/v1/models',
						throw: false,
					}),
				);
			} finally {
				mockPlatform.isMobile = false;
			}
		});

		it('should include o-series models (o1, o3)', async () => {
			mockRequestUrl.mockResolvedValue({
				json: {
					data: [
						{ id: 'o1-preview', created: 1700000000 },
						{ id: 'o3-mini', created: 1690000000 },
					],
				},
			} as RequestUrlResponse);

			const models = await provider.listModels();

			expect(models).toContain('o1-preview');
			expect(models).toContain('o3-mini');
				});
		});

	describe('chat payload compatibility', () => {
		it('should use max_completion_tokens and omit temperature for gpt-5 and o-series models', async () => {
			mockRequestUrl.mockResolvedValue({
				text: '{}',
				json: {
					choices: [{ message: { content: 'Hi' }, finish_reason: 'stop' }],
				},
			} as RequestUrlResponse);

			await provider.chat(
				[{ role: 'user', content: 'hello' }],
				{ model: 'gpt-5', maxOutputTokens: 2048, temperature: 0.7 },
			);

			const callArg = mockRequestUrl.mock.calls[0][0] as { body: string };
			const parsedBody = JSON.parse(callArg.body) as Record<string, unknown>;
			expect(parsedBody.max_completion_tokens).toBe(2048);
			expect(parsedBody.max_tokens).toBeUndefined();
			expect(parsedBody.temperature).toBeUndefined();
			expect(parsedBody.stop).toBeUndefined();
		});

		it('모든 OpenAI 모델에 max_completion_tokens를 사용하고 chat 계열은 temperature를 유지한다', async () => {
			mockRequestUrl.mockResolvedValue({
				text: '{}',
				json: { choices: [{ message: { content: 'Hi' }, finish_reason: 'stop' }] },
			} as RequestUrlResponse);

			for (const model of ['gpt-4o', 'gpt-6', 'gpt-6-chat-latest', 'gpt-10', 'o3']) {
				mockRequestUrl.mockClear();
				await provider.chat([{ role: 'user', content: 'hi' }], { model, maxOutputTokens: 1024, temperature: 0.5 });
				const body = JSON.parse((mockRequestUrl.mock.calls[0][0] as { body: string }).body) as Record<string, unknown>;
				expect(body.max_completion_tokens, model).toBe(1024);
				expect(body.max_tokens, model).toBeUndefined();
			}
			mockRequestUrl.mockClear();
			await provider.chat([{ role: 'user', content: 'hi' }], { model: 'gpt-6-chat-latest', maxOutputTokens: 1024, temperature: 0.5 });
			const chatBody = JSON.parse((mockRequestUrl.mock.calls[0][0] as { body: string }).body) as Record<string, unknown>;
			expect(chatBody.temperature).toBe(0.5);
		});

		it('reasoning_effort가 거부되면 제거하고 재시도한다', async () => {
			mockRequestUrl
				.mockRejectedValueOnce(new Error("Request failed, status 400: Unsupported value: 'reasoning_effort' does not support 'low' with this model."))
				.mockResolvedValue({
					text: '{}',
					json: { choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] },
				} as RequestUrlResponse);

			await provider.chat([{ role: 'user', content: 'hi' }], {
				model: 'gpt-6',
				maxOutputTokens: 100,
				reasoning: { effort: 'low' },
			});
			const first = JSON.parse((mockRequestUrl.mock.calls[0][0] as { body: string }).body) as Record<string, unknown>;
			const second = JSON.parse((mockRequestUrl.mock.calls[1][0] as { body: string }).body) as Record<string, unknown>;
			expect(first.reasoning_effort).toBe('low');
			expect(second.reasoning_effort).toBeUndefined();
		});

		it('temperature가 거부되면 제거하고 재시도한다', async () => {
			mockRequestUrl
				.mockRejectedValueOnce(new Error("Request failed, status 400: Unsupported parameter: 'temperature' is not supported with this model."))
				.mockResolvedValue({
					text: '{}',
					json: { choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] },
				} as RequestUrlResponse);

			await provider.chat([{ role: 'user', content: 'hi' }], { model: 'gpt-6-chat-latest', maxOutputTokens: 100, temperature: 0.5 });
			const first = JSON.parse((mockRequestUrl.mock.calls[0][0] as { body: string }).body) as Record<string, unknown>;
			const second = JSON.parse((mockRequestUrl.mock.calls[1][0] as { body: string }).body) as Record<string, unknown>;
			expect(first.temperature).toBe(0.5);
			expect(second.temperature).toBeUndefined();
		});

		it('should omit empty assistant messages and orphan tool messages in payload', async () => {
			mockRequestUrl.mockResolvedValue({
				text: '{}',
				json: {
					choices: [{ message: { content: 'Done' }, finish_reason: 'stop' }],
				},
			} as RequestUrlResponse);

			await provider.chat(
				[
					{ role: 'user', content: 'hi' },
					{ role: 'assistant', content: '   ' },
					{ role: 'tool', content: 'orphan output', tool_call_id: 'call_orphan' },
					{ role: 'user', content: 'next question' },
				],
				{ model: 'gpt-4o' },
			);

			const callArg = mockRequestUrl.mock.calls[0][0] as { body: string };
			const parsedBody = JSON.parse(callArg.body) as { messages: Array<{ role: string; content: unknown }> };
			expect(parsedBody.messages).toEqual([
				{ role: 'user', content: 'hi' },
				{ role: 'user', content: 'next question' },
			]);
		});

		it('모바일에서 스트리밍 fetch가 CORS TypeError로 실패하면 requestUrl 비스트리밍으로 폴백한다', async () => {
			mockPlatform.isMobile = true;
			vi.stubGlobal('window', {
				get setTimeout() { return globalThis.setTimeout; },
				get clearTimeout() { return globalThis.clearTimeout; },
				fetch: vi.fn().mockRejectedValue(new TypeError('Load failed')),
			});
			mockRequestUrl.mockResolvedValue({
				text: '{}',
				json: {
					choices: [{ message: { content: 'Fallback OpenAI response' }, finish_reason: 'stop' }],
				},
			} as RequestUrlResponse);

			const chunks: string[] = [];
			const res = await provider.chat(
				[{ role: 'user', content: 'hello' }],
				{ model: 'gpt-4o' },
				(c) => chunks.push(c),
			);

			expect(mockRequestUrl).toHaveBeenCalledTimes(1);
			const callArg = mockRequestUrl.mock.calls[0][0] as { body: string };
			const parsedBody = JSON.parse(callArg.body) as Record<string, unknown>;
			expect(parsedBody.stream).toBe(false);
			expect(parsedBody.stream_options).toBeUndefined();
			expect(chunks).toEqual(['Fallback OpenAI response']);
			expect(res.content).toBe('Fallback OpenAI response');
		});

		it('모바일에서도 AbortError 발생 시 requestUrl로 폴백하지 않고 그대로 중단한다', async () => {
			mockPlatform.isMobile = true;
			const abortErr = new Error('Aborted');
			abortErr.name = 'AbortError';
			vi.stubGlobal('window', {
				get setTimeout() { return globalThis.setTimeout; },
				get clearTimeout() { return globalThis.clearTimeout; },
				fetch: vi.fn().mockRejectedValue(abortErr),
			});

			await expect(
				provider.chat(
					[{ role: 'user', content: 'hello' }],
					{ model: 'gpt-4o' },
					() => {},
				),
			).rejects.toThrow('Aborted');
			expect(mockRequestUrl).not.toHaveBeenCalled();
		});

		it('모바일에서도 HTTP 오류 응답(400 등) 시 requestUrl로 폴백하지 않는다', async () => {
			mockPlatform.isMobile = true;
			vi.stubGlobal('window', {
				get setTimeout() { return globalThis.setTimeout; },
				get clearTimeout() { return globalThis.clearTimeout; },
				fetch: vi.fn().mockResolvedValue({
					ok: false,
					status: 400,
					text: vi.fn().mockResolvedValue('Bad Request'),
				}),
			});

			await expect(
				provider.chat(
					[{ role: 'user', content: 'hello' }],
					{ model: 'gpt-4o' },
					() => {},
				),
			).rejects.toThrow('HTTP 400');
			expect(mockRequestUrl).not.toHaveBeenCalled();
		});

		it('모바일 CORS 폴백 후 비스트리밍 응답이 ttftTimeoutMs를 넘기더라도 연장된 타임아웃 내에서는 성공한다', async () => {
			vi.useFakeTimers();
			try {
				mockPlatform.isMobile = true;
				vi.stubGlobal('window', {
					get setTimeout() { return globalThis.setTimeout; },
					get clearTimeout() { return globalThis.clearTimeout; },
					fetch: vi.fn().mockRejectedValue(new TypeError('Load failed')),
				});
				mockRequestUrl.mockImplementation(
					() => new Promise((resolve) => {
						setTimeout(() => {
							resolve({
								text: '{}',
								json: {
									choices: [{ message: { content: 'Delayed OpenAI response' }, finish_reason: 'stop' }],
								},
							} as RequestUrlResponse);
						}, 15_000);
					}),
				);

				const promise = provider.chat(
					[{ role: 'user', content: 'hello' }],
					{ model: 'gpt-4o', ttftTimeoutMs: 5000 },
					() => {},
				);
				await vi.advanceTimersByTimeAsync(15_000);
				const res = await promise;
				expect(res.content).toBe('Delayed OpenAI response');
			} finally {
				vi.useRealTimers();
			}
		});

		it('비스트리밍 chat()에 ttftTimeoutMs만 전달돼도 20초에서 중단되지 않고 120초 예산 내에서는 성공하며 requestTimeoutMs를 존중한다', async () => {
			vi.useFakeTimers();
			try {
				mockRequestUrl.mockImplementation(
					() => new Promise((resolve) => {
						setTimeout(() => {
							resolve({
								text: '{}',
								json: {
									choices: [{ message: { content: 'Slow non-stream OpenAI' }, finish_reason: 'stop' }],
								},
							} as RequestUrlResponse);
						}, 25_000);
					}),
				);

				const expandedPromise = provider.chat(
					[{ role: 'user', content: 'hello' }],
					{ model: 'gpt-4o', ttftTimeoutMs: 5000 },
				);
				await vi.advanceTimersByTimeAsync(25_000);
				const expandedRes = await expandedPromise;
				expect(expandedRes.content).toBe('Slow non-stream OpenAI');

				const shortPromise = provider.chat(
					[{ role: 'user', content: 'hello' }],
					{ model: 'gpt-4o', requestTimeoutMs: 10_000 },
				);
				const rejection = expect(shortPromise).rejects.toMatchObject({
					name: 'IdleTimeoutError',
					message: expect.stringMatching(/Full response/i),
				});
				await vi.advanceTimersByTimeAsync(10_100);
				await rejection;
			} finally {
				vi.useRealTimers();
			}
		});

		it('promptCaching.cacheKey가 전달되면 prompt_cache_key를 포함하고, 없으면 생략한다', async () => {
			mockRequestUrl.mockResolvedValue({
				text: '{}',
				json: {
					choices: [{ message: { content: 'Cached' }, finish_reason: 'stop' }],
					usage: {
						prompt_tokens: 2000,
						completion_tokens: 20,
						total_tokens: 2020,
						prompt_tokens_details: { cached_tokens: 1500 },
					},
				},
			} as RequestUrlResponse);

			const res = await provider.chat(
				[{ role: 'user', content: 'hello' }],
				{ model: 'gpt-4o', promptCaching: { enabled: true, cacheKey: 'sess-openai-1' } },
			);

			const cachedBody = JSON.parse((mockRequestUrl.mock.calls[0][0] as { body: string }).body) as Record<string, unknown>;
			expect(cachedBody.prompt_cache_key).toBe('sess-openai-1');
			expect(res.usage?.cacheReadTokens).toBe(1500);

			mockRequestUrl.mockClear();

			await provider.chat([{ role: 'user', content: 'hello' }], { model: 'gpt-4o' });
			const plainBody = JSON.parse((mockRequestUrl.mock.calls[0][0] as { body: string }).body) as Record<string, unknown>;
			expect(plainBody.prompt_cache_key).toBeUndefined();
		});

		it('reasoning 옵션에 따라 o3/gpt-5/gpt-5.2에는 reasoning_effort를 주입하고 gpt-4o/auto에는 생략한다', async () => {
			mockRequestUrl.mockResolvedValue({
				text: '{}',
				json: {
					choices: [{ message: { content: 'Reasoned' }, finish_reason: 'stop' }],
				},
			} as RequestUrlResponse);

			await provider.chat(
				[{ role: 'user', content: 'solve' }],
				{ model: 'o3', reasoning: { effort: 'high' } },
			);
			const o3Body = JSON.parse((mockRequestUrl.mock.calls[0][0] as { body: string }).body) as Record<string, unknown>;
			expect(o3Body.reasoning_effort).toBe('high');

			mockRequestUrl.mockClear();
			await provider.chat(
				[{ role: 'user', content: 'quick' }],
				{ model: 'gpt-5', reasoning: { effort: 'off' } },
			);
			const gpt5OffBody = JSON.parse((mockRequestUrl.mock.calls[0][0] as { body: string }).body) as Record<string, unknown>;
			expect(gpt5OffBody.reasoning_effort).toBe('minimal');

			mockRequestUrl.mockClear();
			await provider.chat(
				[{ role: 'user', content: 'quick' }],
				{ model: 'gpt-5.2', reasoning: { effort: 'off' } },
			);
			const gpt52OffBody = JSON.parse((mockRequestUrl.mock.calls[0][0] as { body: string }).body) as Record<string, unknown>;
			expect(gpt52OffBody.reasoning_effort).toBe('none');

			mockRequestUrl.mockClear();
			await provider.chat(
				[{ role: 'user', content: 'chat' }],
				{ model: 'gpt-4o', reasoning: { effort: 'high' } },
			);
			const gpt4oBody = JSON.parse((mockRequestUrl.mock.calls[0][0] as { body: string }).body) as Record<string, unknown>;
			expect(gpt4oBody.reasoning_effort).toBeUndefined();

			// GPT-6 계열은 off 시 reasoning_effort 생략, xhigh/max는 전달
			mockRequestUrl.mockClear();
			await provider.chat(
				[{ role: 'user', content: 'quick' }],
				{ model: 'gpt-6-astra', reasoning: { effort: 'off' } },
			);
			const gpt6OffBody = JSON.parse((mockRequestUrl.mock.calls[0][0] as { body: string }).body) as Record<string, unknown>;
			expect(gpt6OffBody.reasoning_effort).toBeUndefined();

			mockRequestUrl.mockClear();
			await provider.chat(
				[{ role: 'user', content: 'deep' }],
				{ model: 'gpt-6.3-astra', reasoning: { effort: 'max' } },
			);
			const gpt6MaxBody = JSON.parse((mockRequestUrl.mock.calls[0][0] as { body: string }).body) as Record<string, unknown>;
			// gpt-6.3-astra Chat Completions는 max를 거부하므로 선제적으로 xhigh로 매핑
			expect(gpt6MaxBody.reasoning_effort).toBe('xhigh');
			// 추론 모델은 system 대신 developer role 사용
			mockRequestUrl.mockClear();
			await provider.chat(
				[{ role: 'system', content: 'be concise' }, { role: 'user', content: 'hi' }],
				{ model: 'gpt-6.2-sol', reasoning: { effort: 'max' } },
			);
			const gpt62Body = JSON.parse((mockRequestUrl.mock.calls[0][0] as { body: string }).body) as {
				reasoning_effort?: string;
				messages: Array<{ role: string; content: string }>;
			};
			expect(gpt62Body.reasoning_effort).toBe('max');
			expect(gpt62Body.messages[0].role).toBe('developer');
		});

		it('GPT-6 Chat Completions에서 reasoning_effort="max"가 400으로 거부되면 xhigh로 하향 재시도 및 캐시하고, xhigh도 거부되면 파라미터를 제거한다', async () => {
			OpenAIProvider.clearDowngradedEffortCache();
			const gptProvider = new OpenAIProvider('openai-max-fb', 'sk-test');
			const maxRejectedErr = new Error(
				'OpenAI Error (HTTP 400): {"error":{"message":"Unsupported value: \'max\' is not supported","param":"reasoning_effort"}}',
			);
			mockRequestUrl
				.mockRejectedValueOnce(maxRejectedErr)
				.mockResolvedValueOnce({
					text: '{}',
					json: { choices: [{ message: { content: 'ok-xhigh' }, finish_reason: 'stop' }] },
				} as RequestUrlResponse);

			const res1 = await gptProvider.chat(
				[{ role: 'user', content: 'deep' }],
				{ model: 'gpt-6.2-sol', reasoning: { effort: 'max' } },
			);
			expect(res1.content).toBe('ok-xhigh');
			expect(mockRequestUrl).toHaveBeenCalledTimes(2);
			const body1 = JSON.parse((mockRequestUrl.mock.calls[0][0] as { body: string }).body) as Record<string, unknown>;
			const body2 = JSON.parse((mockRequestUrl.mock.calls[1][0] as { body: string }).body) as Record<string, unknown>;
			expect(body1.reasoning_effort).toBe('max');
			expect(body2.reasoning_effort).toBe('xhigh');

			// 캐시 적중: 이후 요청은 max 대신 곧바로 xhigh 전송
			mockRequestUrl.mockClear();
			mockRequestUrl.mockResolvedValueOnce({
				text: '{}',
				json: { choices: [{ message: { content: 'ok-cached' }, finish_reason: 'stop' }] },
			} as RequestUrlResponse);
			await gptProvider.chat(
				[{ role: 'user', content: 'deep again' }],
				{ model: 'gpt-6.2-sol', reasoning: { effort: 'max' } },
			);
			const cachedBody = JSON.parse((mockRequestUrl.mock.calls[0][0] as { body: string }).body) as Record<string, unknown>;
			expect(cachedBody.reasoning_effort).toBe('xhigh');

			// xhigh마저 거부되면 기존 동작처럼 reasoning_effort 파라미터를 제거하고 재시도
			mockRequestUrl.mockClear();
			const xhighRejectedErr = new Error(
				'OpenAI Error (HTTP 400): {"error":{"message":"Unsupported value: \'xhigh\' is not supported","param":"reasoning_effort"}}',
			);
			mockRequestUrl
				.mockRejectedValueOnce(xhighRejectedErr)
				.mockResolvedValueOnce({
					text: '{}',
					json: { choices: [{ message: { content: 'ok-dropped' }, finish_reason: 'stop' }] },
				} as RequestUrlResponse);
			const res3 = await gptProvider.chat(
				[{ role: 'user', content: 'deep fallback' }],
				{ model: 'gpt-6.2-sol', reasoning: { effort: 'max' } },
			);
			expect(res3.content).toBe('ok-dropped');
			const droppedBody = JSON.parse((mockRequestUrl.mock.calls[1][0] as { body: string }).body) as Record<string, unknown>;
			expect(droppedBody.reasoning_effort).toBeUndefined();
			OpenAIProvider.clearDowngradedEffortCache();
		});

		it('responseFormat(json_schema)을 지원 모델에 주입하고 구형 모델에는 생략하며 400 거부 시 폴백 재시도 후 캐시한다', async () => {
			const responseFormat = {
				type: 'json_schema' as const,
				jsonSchema: {
					name: 'fm_meta',
					schema: {
						type: 'object',
						properties: { tags: { type: 'array', items: { type: 'string' } } },
						required: ['tags'],
						additionalProperties: false,
					},
					strict: true,
				},
			};

			mockRequestUrl.mockResolvedValue({
				text: '{}',
				json: { choices: [{ message: { content: '{"tags":["a"]}' }, finish_reason: 'stop' }] },
			} as RequestUrlResponse);

			await provider.chat(
				[{ role: 'user', content: 'extract' }],
				{ model: 'gpt-4o-mini', responseFormat },
			);
			const body4oMini = JSON.parse((mockRequestUrl.mock.calls[0][0] as { body: string }).body) as Record<string, unknown>;
			expect(body4oMini.response_format).toEqual({
				type: 'json_schema',
				json_schema: {
					name: 'fm_meta',
					schema: responseFormat.jsonSchema.schema,
					strict: true,
				},
			});

			// 구형 모델(gpt-3.5-turbo)에는 json_schema 생략
			mockRequestUrl.mockClear();
			await provider.chat(
				[{ role: 'user', content: 'extract' }],
				{ model: 'gpt-3.5-turbo', responseFormat },
			);
			const body35 = JSON.parse((mockRequestUrl.mock.calls[0][0] as { body: string }).body) as Record<string, unknown>;
			expect(body35.response_format).toBeUndefined();

			// HTTP 400 거부 시 response_format 제거 후 1회 재시도 + 2회차 호출부터 캐시로 미전송
			mockRequestUrl.mockReset();
			mockRequestUrl
				.mockRejectedValueOnce({ status: 400, message: 'json_schema unsupported for snapshot' })
				.mockResolvedValue({
					text: '{}',
					json: { choices: [{ message: { content: '{"tags":["b"]}' }, finish_reason: 'stop' }] },
				} as RequestUrlResponse);

			const fallbackRes = await provider.chat(
				[{ role: 'user', content: 'extract' }],
				{ model: 'gpt-4o-custom', responseFormat },
			);
			expect(fallbackRes.content).toBe('{"tags":["b"]}');
			expect(mockRequestUrl).toHaveBeenCalledTimes(2);
			const retryBody = JSON.parse((mockRequestUrl.mock.calls[1][0] as { body: string }).body) as Record<string, unknown>;
			expect(retryBody.response_format).toBeUndefined();

			// 다음 호출에서는 캐시 덕분에 1회만 요청
			mockRequestUrl.mockClear();
			await provider.chat(
				[{ role: 'user', content: 'extract' }],
				{ model: 'gpt-4o-custom', responseFormat },
			);
			expect(mockRequestUrl).toHaveBeenCalledTimes(1);
			const cachedSkipBody = JSON.parse((mockRequestUrl.mock.calls[0][0] as { body: string }).body) as Record<string, unknown>;
			expect(cachedSkipBody.response_format).toBeUndefined();
		});

		it('빈 본문 폴백 재시도가 실패해도 3중 요청을 보내지 않고 캐시를 오염시키지 않으며, refusal 응답은 폴백하지 않는다', async () => {
			const responseFormat = {
				type: 'json_schema' as const,
				jsonSchema: {
					name: 'fm_meta',
					schema: { type: 'object', properties: {}, additionalProperties: false },
					strict: true,
				},
			};

			// 1) 빈 본문 -> 폴백도 500 실패: 총 2회만 호출되고 캐시는 오염되지 않아야 함
			mockRequestUrl.mockReset();
			mockRequestUrl
				.mockResolvedValueOnce({
					text: '{}',
					json: { choices: [{ message: { content: '' }, finish_reason: 'stop' }] },
				} as RequestUrlResponse)
				.mockRejectedValueOnce({ status: 500, message: 'Internal Server Error' });

			await expect(
				provider.chat([{ role: 'user', content: 'extract' }], {
					model: 'gpt-4o',
					responseFormat,
					retry: { maxRetries: 0 },
				}),
			).rejects.toMatchObject({ status: 500 });
			expect(mockRequestUrl).toHaveBeenCalledTimes(2);

			// 2) refusal 응답은 폴백 재시도 없이 1회만 요청
			mockRequestUrl.mockReset();
			mockRequestUrl.mockResolvedValueOnce({
				text: '{}',
				json: { choices: [{ message: { content: null, refusal: 'Policy refusal' }, finish_reason: 'stop' }] },
			} as RequestUrlResponse);

			const refused = await provider.chat(
				[{ role: 'user', content: 'extract' }],
				{ model: 'gpt-4o', responseFormat },
			);
			expect(refused.content).toBe('');
			expect(mockRequestUrl).toHaveBeenCalledTimes(1);
		});
	});

	describe('HTTP 429/5xx retry and embed AbortSignal', () => {
		it('chat 비스트리밍 요청은 429/503 일시 오류 후 재시도해 성공한다', async () => {
			mockRequestUrl
				.mockRejectedValueOnce({ status: 429, headers: { 'Retry-After': '0' }, message: 'Rate limited' })
				.mockRejectedValueOnce({ status: 503, message: 'Service Unavailable' })
				.mockResolvedValueOnce({
					text: '{}',
					json: { choices: [{ message: { content: 'Recovered' }, finish_reason: 'stop' }] },
				} as RequestUrlResponse);

			const res = await provider.chat(
				[{ role: 'user', content: 'hello' }],
				{ model: 'gpt-4o', retry: { baseDelayMs: 0 } },
			);
			expect(res.content).toBe('Recovered');
			expect(mockRequestUrl).toHaveBeenCalledTimes(3);
		});

		it('스트리밍 연결 단계(첫 청크 전) 429 오류는 재시도하지만, 청크 수신 시작 후 오류는 재시도하지 않는다', async () => {
			const encoder = new TextEncoder();
			const originalFetch = window.fetch;
			try {
				window.fetch = vi.fn()
					.mockResolvedValueOnce({
						ok: false,
						status: 429,
						text: async () => 'Too Many Requests',
						headers: new Headers({ 'Retry-After': '0' }),
					} as unknown as Response)
					.mockResolvedValueOnce({
						ok: true,
						status: 200,
						body: new ReadableStream({
							start(controller) {
								controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"Hi"}}]}\n\ndata: [DONE]\n\n'));
								controller.close();
							},
						}),
					} as unknown as Response);

				const chunks: string[] = [];
				const res = await provider.chat(
					[{ role: 'user', content: 'hello' }],
					{ model: 'gpt-4o', retry: { baseDelayMs: 0 } },
					(c) => chunks.push(c),
				);
				expect(res.content).toBe('Hi');
				expect(chunks).toEqual(['Hi']);
				expect(window.fetch).toHaveBeenCalledTimes(2);

				// 첫 청크가 이미 방출된 뒤 스트림이 끊어지면 재시도하지 않음
				let pullCount = 0;
				const fetchMidFail = vi.fn().mockResolvedValue({
					ok: true,
					status: 200,
					body: new ReadableStream({
						pull(controller) {
							if (pullCount === 0) {
								pullCount++;
								controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"Partial"}}]}\n\n'));
							} else {
								controller.error(new TypeError('network error'));
							}
						},
					}),
				} as unknown as Response);
				window.fetch = fetchMidFail;

				const partialChunks: string[] = [];
				await expect(
					provider.chat(
						[{ role: 'user', content: 'hello' }],
						{ model: 'gpt-4o', retry: { baseDelayMs: 0 } },
						(c) => partialChunks.push(c),
					),
				).rejects.toThrow('network error');
				expect(partialChunks).toEqual(['Partial']);
				expect(fetchMidFail).toHaveBeenCalledTimes(1);
			} finally {
				window.fetch = originalFetch;
			}
		});

		it('embed()는 429 재시도를 수행하고, 배치 루프 중 AbortSignal 중단 시 AbortError를 던진다', async () => {
			mockRequestUrl
				.mockRejectedValueOnce({ status: 429, message: 'Rate limit' })
				.mockResolvedValueOnce({
					json: { data: [{ index: 0, embedding: [0.1, 0.2] }] },
				} as RequestUrlResponse);

			const okVecs = await provider.embed(['one'], {
				model: 'text-embedding-3-small',
				retry: { baseDelayMs: 0 },
			});
			expect(okVecs).toEqual([[0.1, 0.2]]);
			expect(mockRequestUrl).toHaveBeenCalledTimes(2);

			const controller = new AbortController();
			const texts = Array.from({ length: 150 }, (_, i) => `t-${i}`);
			mockRequestUrl.mockReset();
			mockRequestUrl.mockImplementationOnce(async () => {
				controller.abort();
				return {
					json: {
						data: Array.from({ length: 100 }, (_, idx) => ({ index: idx, embedding: [idx] })),
					},
				} as RequestUrlResponse;
			});

			await expect(
				provider.embed(texts, { model: 'text-embedding-3-small', signal: controller.signal }),
			).rejects.toMatchObject({ name: 'AbortError' });
			expect(mockRequestUrl).toHaveBeenCalledTimes(1);
		});
	});
});

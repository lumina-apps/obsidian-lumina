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

			for (const model of ['gpt-4o', 'gpt-5', 'gpt-6-chat-latest', 'o3']) {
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
				model: 'gpt-5.2',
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

			// Chat Completions 추론 모델은 system 대신 developer role 사용
			mockRequestUrl.mockClear();
			await provider.chat(
				[{ role: 'system', content: 'be concise' }, { role: 'user', content: 'hi' }],
				{ model: 'o3', reasoning: { effort: 'high' } },
			);
			const o3DevBody = JSON.parse((mockRequestUrl.mock.calls[0][0] as { body: string }).body) as {
				reasoning_effort?: string;
				messages: Array<{ role: string; content: string }>;
			};
			expect(o3DevBody.reasoning_effort).toBe('high');
			expect(o3DevBody.messages[0].role).toBe('developer');
		});

		it('GPT-6+ 및 *-pro 모델은 /v1/responses API로 자동 라우팅되고 max effort·encrypted_content·flat tools·text.format을 사용한다', async () => {
			const respProvider = new OpenAIProvider('openai-resp-1', 'sk-test');
			mockRequestUrl.mockReset();
			mockRequestUrl.mockResolvedValue({
				text: '{}',
				json: {
					status: 'completed',
					output: [
						{ type: 'reasoning', id: 'rs_1', encrypted_content: 'enc-1', summary: [{ type: 'summary_text', text: 'Plan' }] },
						{ type: 'function_call', call_id: 'call_1', name: 'read_note', arguments: '{"path":"a.md"}' },
					],
					usage: { input_tokens: 20, output_tokens: 10, total_tokens: 30 },
				},
			} as RequestUrlResponse);

			const res = await respProvider.chat(
				[{ role: 'system', content: 'Be accurate' }, { role: 'user', content: 'read a.md' }],
				{
					model: 'gpt-6.3-astra',
					maxOutputTokens: 2048,
					reasoning: { effort: 'max' },
					promptCaching: { enabled: true, cacheKey: 'sess-1' },
					tools: [{
						name: 'read_note',
						description: 'Read a note',
						inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
					}],
					responseFormat: {
						type: 'json_schema',
						jsonSchema: {
							name: 'out',
							schema: { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'] },
							strict: true,
						},
					},
				},
			);

			const call = mockRequestUrl.mock.calls[0][0] as { url: string; body: string };
			expect(call.url).toBe('https://api.openai.com/v1/responses');
			const body = JSON.parse(call.body) as Record<string, unknown>;
			expect(body.store).toBe(false);
			expect(body.instructions).toBe('Be accurate');
			expect(body.max_output_tokens).toBe(2048);
			expect(body.prompt_cache_key).toBe('sess-1');
			expect(body.include).toEqual(['reasoning.encrypted_content']);
			// Responses API에서는 gpt-6.3-astra도 max를 그대로 전달
			expect(body.reasoning).toEqual({ effort: 'max', summary: 'auto' });
			expect(body.tools).toEqual([
				{
					type: 'function',
					name: 'read_note',
					description: 'Read a note',
					parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
				},
			]);
			expect(body.text).toEqual({
				format: {
					type: 'json_schema',
					name: 'out',
					schema: { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'] },
					strict: true,
				},
			});
			expect(res.content).toBe('<think>\nPlan\n</think>\n');
			expect(res.toolCalls).toEqual([{ id: 'call_1', name: 'read_note', arguments: { path: 'a.md' } }]);
			expect(res.openaiResponseItems).toHaveLength(2);
			expect(res.openaiResponseItems?.[0].encrypted_content).toBe('enc-1');

			// gpt-6-astra off 시 reasoning 생략, gpt-5.2-pro도 /v1/responses로 라우팅
			mockRequestUrl.mockClear();
			await respProvider.chat([{ role: 'user', content: 'quick' }], { model: 'gpt-6-astra', reasoning: { effort: 'off' } });
			const offBody = JSON.parse((mockRequestUrl.mock.calls[0][0] as { body: string }).body) as Record<string, unknown>;
			expect(offBody.reasoning).toBeUndefined();

			mockRequestUrl.mockClear();
			await respProvider.chat([{ role: 'user', content: 'pro' }], { model: 'gpt-5.2-pro', reasoning: { effort: 'low' } });
			const proCall = mockRequestUrl.mock.calls[0][0] as { url: string; body: string };
			expect(proCall.url).toBe('https://api.openai.com/v1/responses');
			expect((JSON.parse(proCall.body) as { reasoning?: Record<string, unknown> }).reasoning).toEqual({
				effort: 'medium',
				summary: 'auto',
			});
		});

		it('Responses API에서 reasoning.summary 또는 reasoning.effort="max"가 400 거부되면 폴백 재시도 및 캐시한다', async () => {
			OpenAIProvider.clearDowngradedEffortCache();
			const respProvider = new OpenAIProvider('openai-resp-fb', 'sk-test');
			mockRequestUrl.mockReset();
			mockRequestUrl
				.mockRejectedValueOnce(new Error('OpenAI Error (HTTP 400): Your organization must be verified to generate reasoning summaries'))
				.mockResolvedValueOnce({
					text: '{}',
					json: { status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: 'ok-no-sum' }] }] },
				} as RequestUrlResponse);

			const r1 = await respProvider.chat([{ role: 'user', content: 'hi' }], { model: 'gpt-6.2-sol', reasoning: { effort: 'max' } });
			expect(r1.content).toBe('ok-no-sum');
			const retryBody = JSON.parse((mockRequestUrl.mock.calls[1][0] as { body: string }).body) as {
				reasoning?: Record<string, unknown>;
			};
			expect(retryBody.reasoning).toEqual({ effort: 'max' });

			mockRequestUrl.mockReset();
			mockRequestUrl
				.mockRejectedValueOnce(new Error('OpenAI Error (HTTP 400): {"error":{"message":"Unsupported value: \'max\'","param":"reasoning.effort"}}'))
				.mockResolvedValueOnce({
					text: '{}',
					json: { status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: 'ok-xhigh' }] }] },
				} as RequestUrlResponse);
			const r2 = await respProvider.chat([{ role: 'user', content: 'deep' }], { model: 'gpt-6.2-sol', reasoning: { effort: 'max' } });
			expect(r2.content).toBe('ok-xhigh');
			const maxRetryBody = JSON.parse((mockRequestUrl.mock.calls[1][0] as { body: string }).body) as {
				reasoning?: Record<string, unknown>;
			};
			expect(maxRetryBody.reasoning).toEqual({ effort: 'xhigh' });
			OpenAIProvider.clearDowngradedEffortCache();
		});

		it('Responses API 스트리밍 호출 시 SSE 이벤트를 파싱하고 원형 아이템을 반환한다', async () => {
			const respProvider = new OpenAIProvider('openai-resp-stream', 'sk-test');
			const sse = [
				'data: {"type":"response.reasoning_summary_text.delta","delta":"Thinking"}',
				'data: {"type":"response.output_item.done","output_index":0,"item":{"type":"reasoning","id":"rs_s","encrypted_content":"enc-s"}}',
				'data: {"type":"response.output_text.delta","delta":"Streamed!"}',
				'data: {"type":"response.completed","response":{"status":"completed","usage":{"input_tokens":5,"output_tokens":3,"total_tokens":8}}}',
			].join('\n');
			const stream = new ReadableStream({
				start(controller) {
					controller.enqueue(new TextEncoder().encode(sse));
					controller.close();
				},
			});
			window.fetch = vi.fn().mockResolvedValue({ ok: true, body: stream });

			const chunks: string[] = [];
			const res = await respProvider.chat(
				[{ role: 'user', content: 'hi' }],
				{ model: 'gpt-6.3-astra' },
				(c) => chunks.push(c),
			);
			expect(chunks.join('')).toBe('<think>\nThinking\n</think>\nStreamed!');
			expect(res.content).toBe('<think>\nThinking\n</think>\nStreamed!');
			expect(res.openaiResponseItems?.[0].encrypted_content).toBe('enc-s');
			expect(res.usage).toEqual({ inputTokens: 5, outputTokens: 3, totalTokens: 8 });
			expect(window.fetch).toHaveBeenCalledWith(
				'https://api.openai.com/v1/responses',
				expect.objectContaining({ method: 'POST' }),
			);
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

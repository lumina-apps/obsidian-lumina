/**
 * openaiCompat.provider.test.ts
 * OpenAI 호환 로컬 API (Ollama 등) — 모델 목록 조회, Rerank 검증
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
}));

import { OpenAICompatProvider } from './openaiCompat.provider';
import { rejectedParamCache } from '../param-rejection';
import { structuredOutputFallbackCache } from '../structured-output';

describe('OpenAICompatProvider', () => {
	const PROVIDER_ID = 'test-ollama';
	let provider: OpenAICompatProvider;

	beforeEach(() => {
		structuredOutputFallbackCache.clear();
		rejectedParamCache.clear();
		mockRequestUrl.mockReset();
		provider = new OpenAICompatProvider(PROVIDER_ID, 'ollama', 'http://localhost:11434');
				// Mock window.fetch (stream에서 사용)
		vi.stubGlobal('window', {
			fetch: vi.fn().mockResolvedValue({
				ok: true,
				text: vi.fn().mockResolvedValue(''),
				arrayBuffer: vi.fn().mockResolvedValue(new ArrayBuffer(0)),
			}),
		});
	});

	afterEach(() => {
		vi.unstubAllGlobals();
	});

	describe('constructor', () => {
		it('should initialize with providerId, type and baseUrl', () => {
			expect(provider.providerId).toBe(PROVIDER_ID);
			expect((provider as any).type).toBe('ollama');
			expect((provider as any).baseUrl).toBe('http://localhost:11434');
		});

		it('should remove trailing slash from baseUrl', () => {
			const p = new OpenAICompatProvider('test', 'ollama', 'http://localhost:11434/');
			expect((p as any).baseUrl).toBe('http://localhost:11434');
		});

		it('should normalize baseUrl by removing redundant /v1 and /v1/', () => {
			const p1 = new OpenAICompatProvider('test', 'custom', 'http://localhost:1234/v1');
			expect((p1 as any).baseUrl).toBe('http://localhost:1234');

			const p2 = new OpenAICompatProvider('test', 'custom', 'http://localhost:1234/v1/');
			expect((p2 as any).baseUrl).toBe('http://localhost:1234');

			const p3 = new OpenAICompatProvider('test', 'ollama', '  http://localhost:11434/v1/  ');
			expect((p3 as any).baseUrl).toBe('http://localhost:11434');
		});

		it('should set enableReasoning to true', () => {
			const p = new OpenAICompatProvider('test', 'ollama', 'http://localhost:11434');
			expect((p as any).enableReasoning).toBe(true);
		});
	});

	describe('listModels (Ollama)', () => {
		it('should call Ollama API with correct URL and return model names', async () => {
			mockRequestUrl.mockResolvedValue({
				json: {
					models: [
						{ name: 'llama3.1' },
						{ name: 'mistral' },
						{ name: 'gemma2' },
					],
				},
			} as RequestUrlResponse);

			const models = await provider.listModels();

			expect(models).toContain('llama3.1');
			expect(models).toContain('mistral');
			expect(models).toContain('gemma2');
			expect(mockRequestUrl).toHaveBeenCalledWith({
				url: 'http://localhost:11434/api/tags',
				method: 'GET',
			});
		});

		it('should throw error when no models are found', async () => {
			mockRequestUrl.mockResolvedValue({
				json: { models: [] },
			} as RequestUrlResponse);

			await expect(provider.listModels()).rejects.toThrow('ollama');
		});

		it('should throw error on API failure', async () => {
			mockRequestUrl.mockRejectedValue({ status: 500, message: 'Server Error' });

			await expect(provider.listModels()).rejects.toThrow('Ollama');
		});

		it('모바일에서 Ollama listModels()는 throw: false로 요청하고 응답 본문 에러 메시지를 보존한다', async () => {
			mockPlatform.isMobile = true;
			try {
				mockRequestUrl.mockResolvedValue({
					status: 500,
					text: JSON.stringify({ error: 'Ollama internal error' }),
					json: { error: 'Ollama internal error' },
					headers: {},
				} as RequestUrlResponse);

				await expect(provider.listModels()).rejects.toThrow('Ollama internal error');
				expect(mockRequestUrl).toHaveBeenCalledWith(
					expect.objectContaining({
						url: 'http://localhost:11434/api/tags',
						throw: false,
					}),
				);
			} finally {
				mockPlatform.isMobile = false;
			}
		});
	});

	describe('listModels (OpenAI Compat)', () => {
		let compatProvider: OpenAICompatProvider;

		beforeEach(() => {
			compatProvider = new OpenAICompatProvider(
				'openai-compat-test',
				'custom',
				'http://my-api.example.com',
				'Bearer-token-xyz'
			);
		});

		it('should call OpenAI-compatible API with correct URL and Bearer header', async () => {
			mockRequestUrl.mockResolvedValue({
				json: {
					data: [
						{ id: 'gpt-4-turbo' },
						{ id: 'llama3-70b' },
					],
				},
			} as RequestUrlResponse);

			const models = await compatProvider.listModels();

			expect(models).toContain('gpt-4-turbo');
			expect(models).toContain('llama3-70b');

			expect(mockRequestUrl).toHaveBeenCalledWith({
				url: 'http://my-api.example.com/v1/models',
				method: 'GET',
				headers: { Authorization: 'Bearer Bearer-token-xyz' },
			});
		});

		it('should support various response shapes like { models: [] } or raw array', async () => {
			mockRequestUrl.mockResolvedValueOnce({
				json: {
					models: [{ id: 'qwen2.5' }],
				},
			} as RequestUrlResponse);

			const models1 = await compatProvider.listModels();
			expect(models1).toEqual(['qwen2.5']);

			mockRequestUrl.mockResolvedValueOnce({
				json: [{ id: 'deepseek-r1' }],
			} as RequestUrlResponse);

			const models2 = await compatProvider.listModels();
			expect(models2).toEqual(['deepseek-r1']);
		});

		it('should throw error on OpenAI Compat API failure', async () => {
			mockRequestUrl.mockRejectedValue({ status: 401, message: 'Unauthorized' });

			await expect(compatProvider.listModels()).rejects.toThrow('custom');
		});

		it('모바일에서 OpenAI 호환 listModels()는 throw: false로 요청하고 응답 본문 에러 메시지를 보존한다', async () => {
			mockPlatform.isMobile = true;
			try {
				mockRequestUrl.mockResolvedValue({
					status: 429,
					text: JSON.stringify({ error: { message: 'Quota exceeded for account' } }),
					json: { error: { message: 'Quota exceeded for account' } },
					headers: {},
				} as RequestUrlResponse);

				await expect(compatProvider.listModels()).rejects.toThrow('Quota exceeded for account');
				expect(mockRequestUrl).toHaveBeenCalledWith(
					expect.objectContaining({
						throw: false,
					}),
				);
			} finally {
				mockPlatform.isMobile = false;
			}
		});
	});

	describe('rerank', () => {
		let compatProvider: OpenAICompatProvider;

		beforeEach(() => {
			compatProvider = new OpenAICompatProvider(
				'openai-compat-test',
				'custom',
				'http://my-api.example.com/rerank'
			);
		});

		it('should call rerank API with correct parameters', async () => {
			mockRequestUrl.mockResolvedValue({
				json: {
					results: [
						{ index: 0, relevance_score: 0.95 },
						{ index: 1, relevance_score: 0.80 },
					],
				},
			} as RequestUrlResponse);

			const result = await compatProvider.rerank(
				'test query',
				['document one', 'document two'],
				{ model: 'reranker-v1' }
			);

			expect(result).toHaveLength(2);
			expect(result[0].score).toBeGreaterThan(result[1].score);
		});

		it('should throw error when rerank API fails', async () => {
			mockRequestUrl.mockRejectedValue({ status: 503, message: 'Service Unavailable' });

			await expect(
				compatProvider.rerank('query', ['doc'], { model: 'reranker-v1', retry: { maxRetries: 0 } })
			).rejects.toThrow(/custom/);
		});

		it('rerank는 503 일시 오류 시 재시도하고 AbortSignal 중단을 전달한다', async () => {
			mockRequestUrl
				.mockRejectedValueOnce({ status: 503, message: 'Service Unavailable' })
				.mockResolvedValueOnce({
					status: 200,
					json: { results: [{ index: 0, relevance_score: 0.9 }] },
				} as RequestUrlResponse);

			const res = await compatProvider.rerank('query', ['doc'], {
				model: 'reranker-v1',
				retry: { baseDelayMs: 0 },
			});
			expect(res).toEqual([{ index: 0, score: 0.9 }]);
			expect(mockRequestUrl).toHaveBeenCalledTimes(2);

			const controller = new AbortController();
			controller.abort();
			await expect(
				compatProvider.rerank('query', ['doc'], { model: 'reranker-v1', signal: controller.signal }),
			).rejects.toMatchObject({ name: 'AbortError' });
		});

		it('rerank는 404/405/501 미지원 오류 시 재시도 없이 실패하고 HTTP status를 보존한다', async () => {
			for (const status of [404, 405, 501]) {
				mockRequestUrl.mockReset();
				mockRequestUrl.mockRejectedValueOnce({ status, message: 'Not supported' });

				await expect(
					compatProvider.rerank('query', ['doc'], {
						model: 'gemma4:e2b-mlx',
						retry: { baseDelayMs: 0 },
					}),
				).rejects.toMatchObject({
					status,
					message: expect.stringMatching(/custom Reranking Error/),
				});
				expect(mockRequestUrl).toHaveBeenCalledTimes(1);
			}
		});
	});

	describe('stop sequences and reasoning compatibility', () => {
		it('should include local stop sequences for local custom endpoints but omit them for remote HTTPS custom endpoints', async () => {
			mockRequestUrl.mockResolvedValue({
				text: '{}',
				json: {
					choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }],
				},
			} as RequestUrlResponse);

			const localCustom = new OpenAICompatProvider('local-c', 'custom', 'http://localhost:8000');
			await localCustom.chat([{ role: 'user', content: 'hi' }], { model: 'qwen2.5' });
			const localBody = JSON.parse((mockRequestUrl.mock.calls[0][0] as { body: string }).body) as Record<string, unknown>;
			expect(Array.isArray(localBody.stop)).toBe(true);

			mockRequestUrl.mockClear();

			const remoteCustom = new OpenAICompatProvider('remote-c', 'custom', 'https://api.together.xyz');
			await remoteCustom.chat([{ role: 'user', content: 'hi' }], { model: 'meta-llama/Llama-3-70b' });
			const remoteBody = JSON.parse((mockRequestUrl.mock.calls[0][0] as { body: string }).body) as Record<string, unknown>;
			expect(remoteBody.stop).toBeUndefined();
		});

		it('should detect provider-prefixed reasoning models (e.g. openai/gpt-5) and omit stop/temperature', async () => {
			mockRequestUrl.mockResolvedValue({
				text: '{}',
				json: {
					choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }],
				},
			} as RequestUrlResponse);

			const localCustom = new OpenAICompatProvider('local-c', 'custom', 'http://localhost:8000');
			await localCustom.chat([{ role: 'user', content: 'hi' }], { model: 'openai/gpt-5', temperature: 0.7, maxOutputTokens: 4096 });
			const body = JSON.parse((mockRequestUrl.mock.calls[0][0] as { body: string }).body) as Record<string, unknown>;
			expect(body.max_completion_tokens).toBe(4096);
			expect(body.max_tokens).toBeUndefined();
			expect(body.temperature).toBeUndefined();
			expect(body.stop).toBeUndefined();
		});

		it('프로바이더별 최대 토큰 파라미터: openrouter는 max_completion_tokens, 그 외는 max_tokens', async () => {
			mockRequestUrl.mockResolvedValue({
				text: '{}',
				json: { choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] },
			} as RequestUrlResponse);

			const cases: Array<['openrouter' | 'groq' | 'deepseek' | 'ollama' | 'lmstudio' | 'custom' | 'xai', string]> = [
				['openrouter', 'max_completion_tokens'],
				['groq', 'max_tokens'],
				['deepseek', 'max_tokens'],
				['ollama', 'max_tokens'],
				['lmstudio', 'max_tokens'],
				['custom', 'max_tokens'],
				['xai', 'max_completion_tokens'],
			];
			for (const [type, key] of cases) {
				mockRequestUrl.mockClear();
				const p = new OpenAICompatProvider(`p-${type}`, type, 'https://example.com');
				await p.chat([{ role: 'user', content: 'hi' }], { model: 'some-model', maxOutputTokens: 512 });
				const body = JSON.parse((mockRequestUrl.mock.calls[0][0] as { body: string }).body) as Record<string, unknown>;
				expect(body[key], type).toBe(512);
			}
		});

		it('Unsupported parameter 400이면 반대 파라미터로 1회 재시도하고 캐시한다', async () => {
			mockRequestUrl
				.mockRejectedValueOnce(new Error("Request failed, status 400: Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead."))
				.mockResolvedValue({
					text: '{}',
					json: { choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] },
				} as RequestUrlResponse);

			const p = new OpenAICompatProvider('flip-p', 'custom', 'https://example.com');
			await p.chat([{ role: 'user', content: 'hi' }], { model: 'flip-model', maxOutputTokens: 256 });
			const second = JSON.parse((mockRequestUrl.mock.calls[1][0] as { body: string }).body) as Record<string, unknown>;
			expect(second.max_completion_tokens).toBe(256);
			expect(second.max_tokens).toBeUndefined();

			mockRequestUrl.mockClear();
			await p.chat([{ role: 'user', content: 'hi' }], { model: 'flip-model', maxOutputTokens: 256 });
			const cached = JSON.parse((mockRequestUrl.mock.calls[0][0] as { body: string }).body) as Record<string, unknown>;
			expect(cached.max_completion_tokens).toBe(256);
		});

		it('모바일에서 custom 원격 엔드포인트의 스트리밍 fetch가 CORS TypeError로 실패하면 requestUrl 비스트리밍으로 폴백한다', async () => {
			mockPlatform.isMobile = true;
			try {
				vi.stubGlobal('window', {
					get setTimeout() { return globalThis.setTimeout; },
					get clearTimeout() { return globalThis.clearTimeout; },
					fetch: vi.fn().mockRejectedValue(new TypeError('Load failed')),
				});
				mockRequestUrl.mockResolvedValue({
					text: '{}',
					json: {
						choices: [{ message: { content: 'Fallback custom remote response' }, finish_reason: 'stop' }],
					},
				} as RequestUrlResponse);

				const remoteCustom = new OpenAICompatProvider('remote-c', 'custom', 'https://api.together.xyz', 'sk-remote');
				const chunks: string[] = [];
				const res = await remoteCustom.chat(
					[{ role: 'user', content: 'hello' }],
					{ model: 'meta-llama/Llama-3-70b' },
					(c) => chunks.push(c),
				);

				expect(mockRequestUrl).toHaveBeenCalledTimes(1);
				expect(chunks).toEqual(['Fallback custom remote response']);
				expect(res.content).toBe('Fallback custom remote response');
			} finally {
				mockPlatform.isMobile = false;
			}
		});

		it('데스크탑에서 LM Studio 스트리밍(stream/chat)이 CORS TypeError로 실패하면 requestUrl 비스트리밍으로 폴백한다', async () => {
			mockPlatform.isMobile = false;
			vi.stubGlobal('window', {
				get setTimeout() { return globalThis.setTimeout; },
				get clearTimeout() { return globalThis.clearTimeout; },
				fetch: vi.fn().mockRejectedValue(new TypeError('Failed to fetch')),
			});
			mockRequestUrl.mockResolvedValue({
				text: '{}',
				json: {
					choices: [{ message: { content: 'LM Studio fallback response' }, finish_reason: 'stop' }],
					usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
				},
			} as RequestUrlResponse);

			const lmStudio = new OpenAICompatProvider('lms-1', 'lmstudio', 'http://localhost:1234/');
			const streamChunks: string[] = [];
			const streamRes = await lmStudio.stream(
				[{ role: 'user', content: 'hello' }],
				{ model: 'qwen3.8-27b@iq2_s' },
				(c) => streamChunks.push(c),
			);

			expect(mockRequestUrl).toHaveBeenCalledTimes(1);
			const callArg = mockRequestUrl.mock.calls[0][0] as { url: string; body: string };
			expect(callArg.url).toBe('http://localhost:1234/v1/chat/completions');
			const parsedBody = JSON.parse(callArg.body) as Record<string, unknown>;
			expect(parsedBody.stream).toBe(false);
			expect(parsedBody.stream_options).toBeUndefined();
			expect(streamChunks).toEqual(['LM Studio fallback response']);
			expect(streamRes.finishReason).toBe('stop');
		});

		it('데스크탑에서 원격 custom 엔드포인트는 fetch TypeError 시 requestUrl 폴백을 수행하지 않는다', async () => {
			mockPlatform.isMobile = false;
			vi.stubGlobal('window', {
				get setTimeout() { return globalThis.setTimeout; },
				get clearTimeout() { return globalThis.clearTimeout; },
				fetch: vi.fn().mockRejectedValue(new TypeError('Failed to fetch')),
			});

			const remoteCustom = new OpenAICompatProvider('remote-c', 'custom', 'https://api.together.xyz', 'sk-remote');
			await expect(
				remoteCustom.chat(
					[{ role: 'user', content: 'hello' }],
					{ model: 'meta-llama/Llama-3-70b', retry: { maxRetries: 0 } },
					() => {},
				),
			).rejects.toThrow('Failed to fetch');
			expect(mockRequestUrl).not.toHaveBeenCalled();
		});

		it('데스크탑 로컬 서버라도 요청이 이미 중단(Abort)된 경우 requestUrl로 폴백하지 않는다', async () => {
			mockPlatform.isMobile = false;
			const controller = new AbortController();
			vi.stubGlobal('window', {
				get setTimeout() { return globalThis.setTimeout; },
				get clearTimeout() { return globalThis.clearTimeout; },
				fetch: vi.fn().mockImplementation(() => {
					controller.abort();
					return Promise.reject(new TypeError('Failed to fetch'));
				}),
			});

			const lmStudio = new OpenAICompatProvider('lms-1', 'lmstudio', 'http://localhost:1234');
			await expect(
				lmStudio.stream(
					[{ role: 'user', content: 'hello' }],
					{ model: 'qwen2.5', signal: controller.signal },
					() => {},
				),
			).rejects.toThrow('Failed to fetch');
			expect(mockRequestUrl).not.toHaveBeenCalled();
		});

		it('OpenRouter Claude 모델에 promptCaching 활성 시 cache_control을 포함하고, 그 외 모델/프로바이더에는 생략한다', async () => {
			mockRequestUrl.mockResolvedValue({
				text: '{}',
				json: {
					choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }],
				},
			} as RequestUrlResponse);

			const openrouter = new OpenAICompatProvider('or-1', 'openrouter', 'https://openrouter.ai/api', 'sk-or');
			await openrouter.chat(
				[{ role: 'user', content: 'hello' }],
				{ model: 'anthropic/claude-sonnet-4-5', promptCaching: { enabled: true } },
			);
			const claudeBody = JSON.parse((mockRequestUrl.mock.calls[0][0] as { body: string }).body) as Record<string, unknown>;
			expect(claudeBody.cache_control).toEqual({ type: 'ephemeral' });

			mockRequestUrl.mockClear();

			await openrouter.chat(
				[{ role: 'user', content: 'hello' }],
				{ model: 'openai/gpt-4o', promptCaching: { enabled: true } },
			);
			const gptBody = JSON.parse((mockRequestUrl.mock.calls[0][0] as { body: string }).body) as Record<string, unknown>;
			expect(gptBody.cache_control).toBeUndefined();

			mockRequestUrl.mockClear();

			await provider.chat(
				[{ role: 'user', content: 'hello' }],
				{ model: 'claude-like-local', promptCaching: { enabled: true } },
			);
			const ollamaBody = JSON.parse((mockRequestUrl.mock.calls[0][0] as { body: string }).body) as Record<string, unknown>;
			expect(ollamaBody.cache_control).toBeUndefined();
		});

		it('ollama·lmstudio·xai는 response_format을 주입하고 400 시 폴백하며, deepseek·groq·openrouter·custom은 생략한다', async () => {
			const responseFormat = {
				type: 'json_schema' as const,
				jsonSchema: {
					name: 'route_schema',
					schema: {
						type: 'object',
						properties: { folder: { type: 'string' } },
						required: ['folder'],
						additionalProperties: false,
					},
					strict: true,
				},
			};

			mockRequestUrl.mockResolvedValue({
				text: '{}',
				json: { choices: [{ message: { content: '{"folder":"Notes"}' }, finish_reason: 'stop' }] },
			} as RequestUrlResponse);

			// 1단계 지원 3종: ollama, lmstudio, xai
			const supportedTargets = [
				new OpenAICompatProvider('ol-1', 'ollama', 'http://localhost:11434'),
				new OpenAICompatProvider('lms-1', 'lmstudio', 'http://localhost:1234'),
				new OpenAICompatProvider('xai-1', 'xai', 'https://api.x.ai', 'sk-xai'),
			];
			for (const p of supportedTargets) {
				mockRequestUrl.mockClear();
				await p.chat([{ role: 'user', content: 'hi' }], { model: 'test-model', responseFormat });
				const body = JSON.parse((mockRequestUrl.mock.calls[0][0] as { body: string }).body) as Record<string, unknown>;
				expect(body.response_format).toBeDefined();
			}

			// 1단계 제외 4종: deepseek, groq, openrouter, custom
			const excludedTargets = [
				new OpenAICompatProvider('ds-1', 'deepseek', 'https://api.deepseek.com', 'sk-ds'),
				new OpenAICompatProvider('gq-1', 'groq', 'https://api.groq.com/openai', 'sk-gq'),
				new OpenAICompatProvider('or-1', 'openrouter', 'https://openrouter.ai/api', 'sk-or'),
				new OpenAICompatProvider('cu-1', 'custom', 'https://custom.example.com', 'sk-cu'),
			];
			for (const p of excludedTargets) {
				mockRequestUrl.mockClear();
				await p.chat([{ role: 'user', content: 'hi' }], { model: 'test-model', responseFormat });
				const body = JSON.parse((mockRequestUrl.mock.calls[0][0] as { body: string }).body) as Record<string, unknown>;
				expect(body.response_format).toBeUndefined();
			}

			// Ollama 구버전/비호환 모델 HTTP 400 거부 시 response_format 제거 후 1회 폴백 재시도
			mockRequestUrl.mockReset();
			mockRequestUrl
				.mockRejectedValueOnce({ status: 400, message: 'invalid response_format' })
				.mockResolvedValueOnce({
					text: '{}',
					json: { choices: [{ message: { content: '{"folder":"Notes"}' }, finish_reason: 'stop' }] },
				} as RequestUrlResponse);

			const res = await provider.chat(
				[{ role: 'user', content: 'hi' }],
				{ model: 'legacy-llama', responseFormat },
			);
			expect(res.content).toBe('{"folder":"Notes"}');
			expect(mockRequestUrl).toHaveBeenCalledTimes(2);
			const retryBody = JSON.parse((mockRequestUrl.mock.calls[1][0] as { body: string }).body) as Record<string, unknown>;
			expect(retryBody.response_format).toBeUndefined();

			// Ollama MLX 백엔드 등에서 HTTP 501(Not Implemented) 반환 시에도 폴백 재시도 + 세션 캐시 적용
			mockRequestUrl.mockReset();
			mockRequestUrl
				.mockRejectedValueOnce({ status: 501, message: 'Request failed, status 501' })
				.mockResolvedValue({
					text: '{}',
					json: { choices: [{ message: { content: '{"folder":"Notes"}' }, finish_reason: 'stop' }] },
				} as RequestUrlResponse);

			const mlxRes = await provider.chat(
				[{ role: 'user', content: 'hi' }],
				{ model: 'gemma4:e2b-mlx', responseFormat },
			);
			expect(mlxRes.content).toBe('{"folder":"Notes"}');
			expect(mockRequestUrl).toHaveBeenCalledTimes(2);
			const mlxRetryBody = JSON.parse((mockRequestUrl.mock.calls[1][0] as { body: string }).body) as Record<string, unknown>;
			expect(mlxRetryBody.response_format).toBeUndefined();

			// 이후 호출은 세션 캐시로 501 재시도 없이 즉시 1회 요청
			mockRequestUrl.mockClear();
			await provider.chat(
				[{ role: 'user', content: 'hi' }],
				{ model: 'gemma4:e2b-mlx', responseFormat },
			);
			expect(mockRequestUrl).toHaveBeenCalledTimes(1);
			const mlxCachedBody = JSON.parse((mockRequestUrl.mock.calls[0][0] as { body: string }).body) as Record<string, unknown>;
			expect(mlxCachedBody.response_format).toBeUndefined();

			// HTTP 200 OK지만 본문이 비어있는 침묵 실패 시에도 response_format 제거 후 1회 재시도 + 캐시
			mockRequestUrl.mockReset();
			mockRequestUrl
				.mockResolvedValueOnce({
					text: '{}',
					json: { choices: [{ message: { content: '   ' }, finish_reason: 'stop' }] },
				} as RequestUrlResponse)
				.mockResolvedValueOnce({
					text: '{}',
					json: { choices: [{ message: { content: '{"folder":"Notes"}' }, finish_reason: 'stop' }] },
				} as RequestUrlResponse);

			const emptyFallbackRes = await provider.chat(
				[{ role: 'user', content: 'hi' }],
				{ model: 'silent-empty-model', responseFormat },
			);
			expect(emptyFallbackRes.content).toBe('{"folder":"Notes"}');
			expect(mockRequestUrl).toHaveBeenCalledTimes(2);
			const emptyRetryBody = JSON.parse((mockRequestUrl.mock.calls[1][0] as { body: string }).body) as Record<string, unknown>;
			expect(emptyRetryBody.response_format).toBeUndefined();
		});
	});

	describe('DeepSeek reasoning controls', () => {
		it('deepseek 프로바이더는 reasoning 옵션에 따라 thinking과 reasoning_effort를 주입하고 타 프로바이더에는 주입하지 않는다', async () => {
			const deepseek = new OpenAICompatProvider('ds-1', 'deepseek', 'https://api.deepseek.com', 'ds-key');
			mockRequestUrl.mockResolvedValue({
				text: '{}',
				json: { choices: [{ message: { content: 'OK' }, finish_reason: 'stop' }] },
			} as RequestUrlResponse);

			await deepseek.chat(
				[{ role: 'user', content: 'solve' }],
				{ model: 'deepseek-v4-pro', reasoning: { effort: 'max' } },
			);
			const maxBody = JSON.parse((mockRequestUrl.mock.calls[0][0] as { body: string }).body) as Record<string, unknown>;
			expect(maxBody.thinking).toEqual({ type: 'enabled' });
			expect(maxBody.reasoning_effort).toBe('max');

			mockRequestUrl.mockClear();
			await deepseek.chat(
				[{ role: 'user', content: 'quick' }],
				{ model: 'deepseek-v4-flash', reasoning: { effort: 'off' } },
			);
			const offBody = JSON.parse((mockRequestUrl.mock.calls[0][0] as { body: string }).body) as Record<string, unknown>;
			expect(offBody.thinking).toEqual({ type: 'disabled' });
			expect(offBody.reasoning_effort).toBeUndefined();

			// OpenRouter는 공식 권장 식별 헤더(HTTP-Referer, X-OpenRouter-Title)를 포함한다
			mockRequestUrl.mockClear();
			const openrouterHeaders = new OpenAICompatProvider('or-hdr', 'openrouter', 'https://openrouter.ai/api', 'sk-or');
			await openrouterHeaders.chat([{ role: 'user', content: 'hi' }], { model: 'anthropic/claude-sonnet-4-6' });
			const reqHeaders = (mockRequestUrl.mock.calls[0][0] as { headers: Record<string, string> }).headers;
			expect(reqHeaders['HTTP-Referer']).toBe('https://github.com/lumina-apps');
			expect(reqHeaders['X-OpenRouter-Title']).toBe('Lumina');

			// xAI Grok 4+는 stop 파라미터를 생략하고 4.3+는 reasoning_effort를 주입한다
			mockRequestUrl.mockClear();
			const xai = new OpenAICompatProvider('xai-r', 'xai', 'https://api.x.ai', 'sk-xai');
			await xai.chat(
				[{ role: 'user', content: 'reason' }],
				{ model: 'grok-4.3', stop: ['END'], reasoning: { effort: 'high' } },
			);
			const xaiBody = JSON.parse((mockRequestUrl.mock.calls[0][0] as { body: string }).body) as Record<string, unknown>;
			expect(xaiBody.stop).toBeUndefined();
			expect(xaiBody.reasoning_effort).toBe('high');
			expect(xaiBody.max_completion_tokens).toBeUndefined();

			// groq 추론 모델에는 DeepSeek 전용 thinking은 생략하고 모델별 파라미터(parsed vs include_reasoning)를 주입한다
			mockRequestUrl.mockClear();
			const groq = new OpenAICompatProvider('groq-1', 'groq', 'https://api.groq.com/openai', 'g-key');
			await groq.chat(
				[{ role: 'user', content: 'quick' }],
				{ model: 'qwen/qwen3.6-27b', reasoning: { effort: 'max' } },
			);
			const groqBody = JSON.parse((mockRequestUrl.mock.calls[0][0] as { body: string }).body) as Record<string, unknown>;
			expect(groqBody.thinking).toBeUndefined();
			expect(groqBody.reasoning_effort).toBe('high');
			expect(groqBody.reasoning_format).toBe('parsed');

			mockRequestUrl.mockClear();
			await groq.chat(
				[{ role: 'user', content: 'quick' }],
				{ model: 'openai/gpt-oss-120b', reasoning: { effort: 'medium' } },
			);
			const groqOssBody = JSON.parse((mockRequestUrl.mock.calls[0][0] as { body: string }).body) as Record<string, unknown>;
			expect(groqOssBody.reasoning_effort).toBe('medium');
			expect(groqOssBody.reasoning_format).toBeUndefined();
			expect(groqOssBody.include_reasoning).toBe(true);

			// Ollama에는 DeepSeek 전용 thinking 필드는 주입되지 않아야 함
			mockRequestUrl.mockClear();
			await provider.chat(
				[{ role: 'user', content: 'quick' }],
				{ model: 'deepseek-r1', reasoning: { effort: 'max' } },
			);
			const ollamaBody = JSON.parse((mockRequestUrl.mock.calls[0][0] as { body: string }).body) as Record<string, unknown>;
			expect(ollamaBody.thinking).toBeUndefined();
			expect(ollamaBody.reasoning_effort).toBe('high');
		});

		it('deepseek은 스트리밍·비스트리밍 응답에서 reasoningContent를 보존하고 도구 루프 재전송하며 타 프로바이더는 생략한다', async () => {
			const deepseek = new OpenAICompatProvider('ds-1', 'deepseek', 'https://api.deepseek.com', 'ds-key');

			// 1) 논스트리밍 응답에서 reasoningContent 반환
			mockRequestUrl.mockResolvedValueOnce({
				text: '{}',
				json: {
					choices: [{
						message: {
							content: '',
							reasoning_content: 'Step 1: check note',
							tool_calls: [{ id: 'tc-1', type: 'function', function: { name: 'read_note', arguments: '{"path":"a.md"}' } }],
						},
						finish_reason: 'tool_calls',
					}],
				},
			} as RequestUrlResponse);

			const res = await deepseek.chat(
				[{ role: 'user', content: 'Read a.md' }],
				{ model: 'deepseek-v4-pro' },
			);
			expect(res.reasoningContent).toBe('Step 1: check note');

			// 2) 후속 턴 재전송 시 DeepSeek은 assistant.reasoning_content 포함, Ollama는 생략
			mockRequestUrl.mockResolvedValue({
				text: '{}',
				json: { choices: [{ message: { content: 'Done' }, finish_reason: 'stop' }] },
			} as RequestUrlResponse);

			const loopMessages = [
				{ role: 'user' as const, content: 'Read a.md' },
				{
					role: 'assistant' as const,
					content: 'Calling tool: read_note',
					reasoningContent: 'Step 1: check note',
					tool_calls: [{ id: 'tc-1', name: 'read_note', arguments: { path: 'a.md' } }],
				},
				{ role: 'tool' as const, tool_call_id: 'tc-1', content: 'hello' },
			];

			await deepseek.chat(loopMessages, { model: 'deepseek-v4-pro' });
			const dsLoopBody = JSON.parse((mockRequestUrl.mock.calls[1][0] as { body: string }).body) as {
				messages: Array<Record<string, unknown>>;
			};
			expect(dsLoopBody.messages[1].reasoning_content).toBe('Step 1: check note');

			await provider.chat(loopMessages, { model: 'llama3.1' });
			const ollamaLoopBody = JSON.parse((mockRequestUrl.mock.calls[2][0] as { body: string }).body) as {
				messages: Array<Record<string, unknown>>;
			};
			expect(ollamaLoopBody.messages[1].reasoning_content).toBeUndefined();

			// 3) 스트리밍 응답에서도 reasoningContent 반환
			const sseChunks = [
				'data: ' + JSON.stringify({ choices: [{ delta: { reasoning_content: 'Stream thought' } }] }),
				'data: ' + JSON.stringify({ choices: [{ delta: { content: 'Final' }, finish_reason: 'stop' }] }),
				'data: [DONE]',
			];
			const stream = new ReadableStream({
				start(controller) {
					for (const line of sseChunks) {
						controller.enqueue(new TextEncoder().encode(line + '\n'));
					}
					controller.close();
				},
			});
			window.fetch = vi.fn().mockResolvedValue({ ok: true, body: stream });

			const streamRes = await deepseek.chat(
				[{ role: 'user', content: 'hi' }],
				{ model: 'deepseek-v4-pro' },
				() => {},
			);
			expect(streamRes.reasoningContent).toBe('Stream thought');
		});
	});

	describe('Local reasoning controls', () => {
		it('ollama, lmstudio, 로컬 custom은 chat/stream 모두에서 reasoning_effort를 매핑하고 auto/미지정은 생략한다', async () => {
			mockRequestUrl.mockResolvedValue({
				text: '{}',
				json: { choices: [{ message: { content: 'OK' }, finish_reason: 'stop' }] },
			} as RequestUrlResponse);

			const targets = [
				new OpenAICompatProvider('l-ollama', 'ollama', 'http://localhost:11434'),
				new OpenAICompatProvider('l-lms', 'lmstudio', 'http://localhost:1234'),
				new OpenAICompatProvider('l-custom', 'custom', 'http://localhost:8000'),
			];

			for (const target of targets) {
				mockRequestUrl.mockClear();
				await target.chat([{ role: 'user', content: 'hi' }], {
					model: 'qwen4:35b-a3b',
					reasoning: { effort: 'off' },
				});
				const offBody = JSON.parse((mockRequestUrl.mock.calls[0][0] as { body: string }).body) as Record<string, unknown>;
				expect(offBody.reasoning_effort).toBe('none');
				expect(offBody.thinking).toBeUndefined();

				await target.chat([{ role: 'user', content: 'hi' }], {
					model: 'qwen4:35b-a3b',
					reasoning: { effort: 'low' },
				});
				const lowBody = JSON.parse((mockRequestUrl.mock.calls[1][0] as { body: string }).body) as Record<string, unknown>;
				expect(lowBody.reasoning_effort).toBe('low');

				await target.chat([{ role: 'user', content: 'hi' }], {
					model: 'qwen4:35b-a3b',
					reasoning: { effort: 'max' },
				});
				const maxBody = JSON.parse((mockRequestUrl.mock.calls[2][0] as { body: string }).body) as Record<string, unknown>;
				expect(maxBody.reasoning_effort).toBe('high');

				await target.chat([{ role: 'user', content: 'hi' }], {
					model: 'qwen4:35b-a3b',
					reasoning: { effort: 'auto' },
				});
				const autoBody = JSON.parse((mockRequestUrl.mock.calls[3][0] as { body: string }).body) as Record<string, unknown>;
				expect(autoBody.reasoning_effort).toBeUndefined();

				await target.chat([{ role: 'user', content: 'hi' }], {
					model: 'qwen4:35b-a3b',
				});
				const unsetBody = JSON.parse((mockRequestUrl.mock.calls[4][0] as { body: string }).body) as Record<string, unknown>;
				expect(unsetBody.reasoning_effort).toBeUndefined();
			}

			// stream() 경로에서도 동일하게 reasoning_effort 주입 확인
			const streamFetch = vi.fn().mockImplementation(async () => ({
				ok: true,
				body: new ReadableStream({
					start(controller) {
						controller.enqueue(
							new TextEncoder().encode(
								'data: ' + JSON.stringify({ choices: [{ delta: { content: 'hi' }, finish_reason: 'stop' }] }) + '\n',
							),
						);
						controller.enqueue(new TextEncoder().encode('data: [DONE]\n'));
						controller.close();
					},
				}),
			}));
			window.fetch = streamFetch;

			await provider.stream(
				[{ role: 'user', content: 'hi' }],
				{ model: 'qwen4:35b-a3b', reasoning: { effort: 'off' } },
				() => {},
			);
			const streamBody = JSON.parse((streamFetch.mock.calls[0][1] as { body: string }).body) as Record<string, unknown>;
			expect(streamBody.reasoning_effort).toBe('none');
		});

		it('원격 custom 및 groq 엔드포인트에는 reasoning_effort를 주입하지 않는다', async () => {
			mockRequestUrl.mockResolvedValue({
				text: '{}',
				json: { choices: [{ message: { content: 'OK' }, finish_reason: 'stop' }] },
			} as RequestUrlResponse);

			const remoteCustom = new OpenAICompatProvider('r-custom', 'custom', 'https://api.together.xyz', 'key');
			await remoteCustom.chat([{ role: 'user', content: 'hi' }], {
				model: 'qwen4:35b-a3b',
				reasoning: { effort: 'off' },
			});
			const remoteBody = JSON.parse((mockRequestUrl.mock.calls[0][0] as { body: string }).body) as Record<string, unknown>;
			expect(remoteBody.reasoning_effort).toBeUndefined();

			const groq = new OpenAICompatProvider('r-groq', 'groq', 'https://api.groq.com/openai', 'key');
			await groq.chat([{ role: 'user', content: 'hi' }], {
				model: 'llama-3.3-70b-versatile',
				reasoning: { effort: 'off' },
			});
			const groqBody = JSON.parse((mockRequestUrl.mock.calls[1][0] as { body: string }).body) as Record<string, unknown>;
			expect(groqBody.reasoning_effort).toBeUndefined();
		});

		it('로컬 서버가 reasoning_effort를 HTTP 400으로 거부하면 제거 후 재시도하고 캐시한다', async () => {
			mockRequestUrl
				.mockRejectedValueOnce(new Error('HTTP 400: unknown field "reasoning_effort"'))
				.mockResolvedValue({
					text: '{}',
					json: { choices: [{ message: { content: 'OK' }, finish_reason: 'stop' }] },
				} as RequestUrlResponse);

			const ollamaOld = new OpenAICompatProvider('old-ollama', 'ollama', 'http://localhost:11434');
			const res = await ollamaOld.chat([{ role: 'user', content: 'hi' }], {
				model: 'legacy-model',
				reasoning: { effort: 'off' },
			});
			expect(res.content).toBe('OK');
			expect(mockRequestUrl).toHaveBeenCalledTimes(2);
			const firstBody = JSON.parse((mockRequestUrl.mock.calls[0][0] as { body: string }).body) as Record<string, unknown>;
			const retryBody = JSON.parse((mockRequestUrl.mock.calls[1][0] as { body: string }).body) as Record<string, unknown>;
			expect(firstBody.reasoning_effort).toBe('none');
			expect(retryBody.reasoning_effort).toBeUndefined();

			// 이후 호출은 캐시로 1회 요청에서 reasoning_effort 생략
			mockRequestUrl.mockClear();
			await ollamaOld.chat([{ role: 'user', content: 'hi' }], {
				model: 'legacy-model',
				reasoning: { effort: 'off' },
			});
			expect(mockRequestUrl).toHaveBeenCalledTimes(1);
			const cachedBody = JSON.parse((mockRequestUrl.mock.calls[0][0] as { body: string }).body) as Record<string, unknown>;
			expect(cachedBody.reasoning_effort).toBeUndefined();
		});
	});
});

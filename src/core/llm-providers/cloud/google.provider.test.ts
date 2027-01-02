/**
 * google.provider.test.ts
 * Google Gemini API 통합 — 모델 목록 조회, 에러 처리 검증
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

import { GoogleProvider } from './google.provider';
import { mapUsageMetadata } from './google.types';
import { geminiContextCacheManager } from './gemini-cache-manager';
import { structuredOutputFallbackCache } from '../structured-output';

describe('GoogleProvider', () => {
	const PROVIDER_ID = 'test-google';
	const API_KEY = 'AIza-test-key-12345';
	let provider: GoogleProvider;

	beforeEach(() => {
		structuredOutputFallbackCache.clear();
		mockRequestUrl.mockReset();
		provider = new GoogleProvider(PROVIDER_ID, API_KEY);
			// Mock window.fetch (Google stream 내부에서 사용)
		vi.stubGlobal('window', {
			get setTimeout() { return globalThis.setTimeout; },
			get clearTimeout() { return globalThis.clearTimeout; },
			fetch: vi.fn().mockResolvedValue({
				ok: true,
				text: vi.fn().mockResolvedValue(''),
				arrayBuffer: vi.fn().mockResolvedValue(new ArrayBuffer(0)),
			}),
		});
	});

	afterEach(() => {
		vi.useRealTimers();
		mockPlatform.isMobile = false;
		vi.unstubAllGlobals();
	});

	describe('constructor', () => {
		it('should initialize with providerId and apiKey', () => {
			expect(provider.providerId).toBe(PROVIDER_ID);
		});

		it('should have correct provider ID', () => {
			const p = new GoogleProvider('custom-id', 'key');
			expect(p.providerId).toBe('custom-id');
		});
	});

	describe('listModels', () => {
		it('should return Gemini models with generateContent method and exclude non-text models like TTS/image', async () => {
			mockRequestUrl.mockResolvedValue({
				json: {
					models: [
						{ name: 'models/gemini-2.5-flash', supportedGenerationMethods: ['generateContent'] },
						{ name: 'models/gemini-2.0-flash', supportedGenerationMethods: ['generateContent'] },
						{ name: 'models/gemini-1.5-pro', supportedGenerationMethods: ['generateContent'] },
						{ name: 'models/gemini-2.5-flash-preview-tts', supportedGenerationMethods: ['generateContent'] },
						{ name: 'models/gemini-2.5-flash-image-preview', supportedGenerationMethods: ['generateContent'] },
						{ name: 'models/gemini-2.5-flash-native-audio-preview', supportedGenerationMethods: ['generateContent'] },
						{ name: 'models/gemini-exp', supportedGenerationMethods: ['embedContent'] }, // No generateContent
					],
				},
			} as RequestUrlResponse);

			const models = await provider.listModels();

			expect(models).toContain('gemini-2.5-flash');
			expect(models).toContain('gemini-2.0-flash');
			expect(models).toContain('gemini-1.5-pro');
			expect(models).not.toContain('gemini-2.5-flash-preview-tts');
			expect(models).not.toContain('gemini-2.5-flash-image-preview');
			expect(models).not.toContain('gemini-2.5-flash-native-audio-preview');
			expect(models).not.toContain('gemini-exp'); // Lacks generateContent method
		});

		it('should filter embedding models by "embedding" substring', async () => {
			mockRequestUrl.mockResolvedValue({
				json: {
					models: [
						{ name: 'models/text-embedding-004', supportedGenerationMethods: ['embedContent'] },
						{ name: 'models/gemini-pro', supportedGenerationMethods: ['generateContent'] },
					],
				},
			} as RequestUrlResponse);

			const models = await provider.listModels();

			expect(models).toContain('text-embedding-004');
		});

		it('should call Google API with x-goog-api-key header and without key in URL', async () => {
			mockRequestUrl.mockResolvedValue({
				json: { models: [] },
			} as RequestUrlResponse);

			await provider.listModels();

			expect(mockRequestUrl).toHaveBeenCalledWith({
				url: 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000',
				method: 'GET',
				headers: {
					'x-goog-api-key': API_KEY,
				},
			});
		});

		it('should paginate /v1beta/models using nextPageToken and deduplicate IDs', async () => {
			mockRequestUrl
				.mockResolvedValueOnce({
					json: {
						models: [
							{ name: 'models/gemini-4-neon', supportedGenerationMethods: ['generateContent'] },
						],
						nextPageToken: 'tok-page-2',
					},
				} as RequestUrlResponse)
				.mockResolvedValueOnce({
					json: {
						models: [
							{ name: 'models/gemini-4-neon', supportedGenerationMethods: ['generateContent'] },
							{ name: 'models/gemini-4-helium', supportedGenerationMethods: ['generateContent'] },
						],
					},
				} as RequestUrlResponse);

			const models = await provider.listModels();

			expect(mockRequestUrl).toHaveBeenCalledTimes(2);
			expect(mockRequestUrl).toHaveBeenNthCalledWith(
				2,
				expect.objectContaining({
					url: 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000&pageToken=tok-page-2',
				}),
			);
			expect(models).toEqual(['gemini-4-neon', 'gemini-4-helium']);
		});

		it('should cap /v1beta/models pagination at 5 pages', async () => {
			for (let i = 0; i < 7; i++) {
				mockRequestUrl.mockResolvedValueOnce({
					json: {
						models: [
							{ name: `models/gemini-page-${i}`, supportedGenerationMethods: ['generateContent'] },
						],
						nextPageToken: `tok-${i + 1}`,
					},
				} as RequestUrlResponse);
			}

			const models = await provider.listModels();

			expect(mockRequestUrl).toHaveBeenCalledTimes(5);
			expect(models).toHaveLength(5);
		});

		it('should strip "models/" prefix from returned model IDs', async () => {
			mockRequestUrl.mockResolvedValue({
				json: {
					models: [
						{ name: 'models/gemini-1.0-pro-vision', supportedGenerationMethods: ['generateContent'] },
					],
				},
			} as RequestUrlResponse);

			const models = await provider.listModels();

			expect(models[0].startsWith('models/')).toBe(false); // Should not have "models/" prefix
		});

		it('should return fallback models when API returns empty data', async () => {
			mockRequestUrl.mockResolvedValue({
				json: { models: [] },
			} as RequestUrlResponse);

			const models = await provider.listModels();

			expect(models.length).toBeGreaterThan(0); // Fallback from GOOGLE_MODELS
		});

		it('should throw error when API call fails', async () => {
			mockRequestUrl.mockRejectedValue({ status: 400, message: 'Bad request' });

			await expect(provider.listModels()).rejects.toThrow('Google');
		});

		it('should throw error on network error', async () => {
			mockRequestUrl.mockRejectedValue(new Error('Network error'));

			await expect(provider.listModels()).rejects.toThrow('Google');
		});

		it('모바일에서 listModels()는 throw: false로 요청하고 4xx/5xx 응답 본문 에러 메시지를 보존한다', async () => {
			mockPlatform.isMobile = true;
			try {
				mockRequestUrl.mockResolvedValue({
					status: 401,
					text: JSON.stringify({ error: { message: 'API key not valid.' } }),
					json: { error: { message: 'API key not valid.' } },
					headers: {},
				} as RequestUrlResponse);

				await expect(provider.listModels()).rejects.toThrow('API key not valid.');
				expect(mockRequestUrl).toHaveBeenCalledWith(
					expect.objectContaining({
						url: 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000',
						throw: false,
					}),
				);
			} finally {
				mockPlatform.isMobile = false;
			}
		});
	});

	describe('streaming', () => {
		it('should handle TTFT timeout properly within timeoutCtrl.run', async () => {
			vi.useFakeTimers();
			const fetchMock = vi.fn().mockImplementation((_url: string, init: { signal: AbortSignal }) => {
				return new Promise((_resolve, reject) => {
					init.signal.addEventListener('abort', () => {
						const err = new Error('Aborted');
						err.name = 'AbortError';
						reject(err);
					});
				});
			});
			window.fetch = fetchMock;

			const promise = provider.chat(
				[{ role: 'user', content: 'hello' }],
				{ model: 'gemini-2.0-flash', ttftTimeoutMs: 5000 },
				() => {},
			);

			const rejection = expect(promise).rejects.toThrow();
			await vi.advanceTimersByTimeAsync(5100);
			await rejection;
			vi.useRealTimers();
		});

		it('should not duplicate tool calls when candidate has multiple parts', async () => {
			const chunkPayload = JSON.stringify({
				candidates: [
					{
						content: {
							parts: [
								{ text: 'Let me search for that.' },
								{
									functionCall: {
										name: 'searchVault',
										args: { query: 'test' },
									},
								},
							],
						},
						finishReason: 'STOP',
					},
				],
			});

			const stream = new ReadableStream({
				start(controller) {
					controller.enqueue(new TextEncoder().encode(chunkPayload));
					controller.close();
				},
			});

			window.fetch = vi.fn().mockResolvedValue({
				ok: true,
				body: stream,
			});

			const chunksReceived: string[] = [];
			const result = await provider.chat(
				[{ role: 'user', content: 'find test' }],
				{ model: 'gemini-2.0-flash' },
				(chunk) => {
					chunksReceived.push(chunk);
				},
			);

			expect(chunksReceived).toContain('Let me search for that.');
			expect(result.toolCalls).toBeDefined();
			expect(result.toolCalls).toHaveLength(1);
			expect(result.toolCalls![0].name).toBe('searchVault');
			expect(result.toolCalls![0].arguments).toEqual({ query: 'test' });
			expect(window.fetch).toHaveBeenCalledWith(
				'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:streamGenerateContent?alt=sse',
				expect.objectContaining({
					headers: expect.objectContaining({
						'x-goog-api-key': API_KEY,
					}),
				}),
			);
		});

		it('모바일에서 스트리밍 fetch가 CORS TypeError로 실패하면 requestUrl 비스트리밍으로 폴백한다', async () => {
			mockPlatform.isMobile = true;
			window.fetch = vi.fn().mockRejectedValue(new TypeError('Load failed'));
			mockRequestUrl.mockResolvedValue({
				text: '{}',
				json: {
					candidates: [{
						content: { parts: [{ text: 'Fallback Gemini response' }] },
						finishReason: 'STOP',
					}],
				},
			} as RequestUrlResponse);

			const chunks: string[] = [];
			const res = await provider.chat(
				[{ role: 'user', content: 'hello' }],
				{ model: 'gemini-2.0-flash' },
				(c) => chunks.push(c),
			);

			expect(mockRequestUrl).toHaveBeenCalledTimes(1);
			expect(chunks).toEqual(['Fallback Gemini response']);
			expect(res.content).toBe('Fallback Gemini response');
		});

		it('모바일 CORS 폴백 후 비스트리밍 응답이 ttftTimeoutMs를 넘기더라도 연장된 타임아웃 내에서는 성공한다', async () => {
			vi.useFakeTimers();
			try {
				mockPlatform.isMobile = true;
				window.fetch = vi.fn().mockRejectedValue(new TypeError('Load failed'));
				mockRequestUrl.mockImplementation(
					() => new Promise((resolve) => {
						setTimeout(() => {
							resolve({
								text: '{}',
								json: {
									candidates: [{
										content: { parts: [{ text: 'Delayed Gemini response' }] },
										finishReason: 'STOP',
									}],
								},
							} as RequestUrlResponse);
						}, 15_000);
					}),
				);

				const promise = provider.chat(
					[{ role: 'user', content: 'hello' }],
					{ model: 'gemini-2.0-flash', ttftTimeoutMs: 5000 },
					() => {},
				);
				await vi.advanceTimersByTimeAsync(15_000);
				const res = await promise;
				expect(res.content).toBe('Delayed Gemini response');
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
									candidates: [{
										content: { parts: [{ text: 'Slow non-stream Gemini' }] },
										finishReason: 'STOP',
									}],
								},
							} as RequestUrlResponse);
						}, 25_000);
					}),
				);

				const expandedPromise = provider.chat(
					[{ role: 'user', content: 'hello' }],
					{ model: 'gemini-2.0-flash', ttftTimeoutMs: 5000 },
				);
				await vi.advanceTimersByTimeAsync(25_000);
				const expandedRes = await expandedPromise;
				expect(expandedRes.content).toBe('Slow non-stream Gemini');

				const shortPromise = provider.chat(
					[{ role: 'user', content: 'hello' }],
					{ model: 'gemini-2.0-flash', requestTimeoutMs: 10_000 },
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
	});

	describe('embed', () => {
		it('should return empty array when texts is empty', async () => {
			const res = await provider.embed([], { model: 'text-embedding-004' });
			expect(res).toEqual([]);
			expect(mockRequestUrl).not.toHaveBeenCalled();
		});

		it('should chunk requests when texts exceed 100 items and pass x-goog-api-key header', async () => {
			const texts = Array.from({ length: 150 }, (_, i) => `chunk ${i}`);
			mockRequestUrl.mockImplementation(async (params: { url: string; headers?: Record<string, string>; body: string }) => {
				expect(params.url).not.toContain('key=');
				expect(params.headers?.['x-goog-api-key']).toBe(API_KEY);
				const body = JSON.parse(params.body) as { requests: { content: { parts: { text: string }[] } }[] };
				expect(body.requests.length).toBeLessThanOrEqual(100);
				return {
					json: {
						embeddings: body.requests.map((_, idx) => ({ values: [idx * 0.1, idx * 0.2] })),
					},
				} as RequestUrlResponse;
			});

			const results = await provider.embed(texts, { model: 'text-embedding-004' });
			expect(results).toHaveLength(150);
			expect(mockRequestUrl).toHaveBeenCalledTimes(2);
		});

		it('429 재시도 후 성공하고, AbortSignal 중단 시 AbortError를 반환한다', async () => {
			mockRequestUrl
				.mockRejectedValueOnce({ status: 429, message: 'Resource exhausted' })
				.mockResolvedValueOnce({
					json: { embeddings: [{ values: [0.5, 0.6] }] },
				} as RequestUrlResponse);

			const ok = await provider.embed(['hello'], {
				model: 'text-embedding-004',
				retry: { baseDelayMs: 0 },
			});
			expect(ok).toEqual([[0.5, 0.6]]);
			expect(mockRequestUrl).toHaveBeenCalledTimes(2);

			const controller = new AbortController();
			controller.abort();
			await expect(
				provider.embed(['hello'], { model: 'text-embedding-004', signal: controller.signal }),
			).rejects.toMatchObject({ name: 'AbortError' });
		});
	});

	describe('mapUsageMetadata', () => {
		it('should include thoughtsTokenCount in outputTokens and toolUsePromptTokenCount in inputTokens', () => {
			const mapped = mapUsageMetadata({
				promptTokenCount: 260,
				toolUsePromptTokenCount: 40,
				candidatesTokenCount: 50,
				thoughtsTokenCount: 150,
				cachedContentTokenCount: 100,
				totalTokenCount: 500,
			});

			expect(mapped).toEqual({
				inputTokens: 300,
				outputTokens: 200,
				totalTokens: 500,
				cacheReadTokens: 100,
			});
		});

		it('should compute totalTokens fallback when totalTokenCount is omitted', () => {
			const mapped = mapUsageMetadata({
				promptTokenCount: 100,
				candidatesTokenCount: 20,
				thoughtsTokenCount: 30,
			});

			expect(mapped).toEqual({
				inputTokens: 100,
				outputTokens: 50,
				totalTokens: 150,
			});
		});
	});

	describe('explicit context caching', () => {
		afterEach(async () => {
			await geminiContextCacheManager.destroyAll();
		});

		it('geminiExplicit 활성화 시 cachedContent를 전송하고 systemInstruction/tools를 제외한다', async () => {
			const largeSys = 'System instruction '.repeat(1500);
			mockRequestUrl
				.mockResolvedValueOnce({
					json: {
						name: 'cachedContents/explicit-1',
						expireTime: new Date(Date.now() + 300_000).toISOString(),
					},
				} as RequestUrlResponse)
				.mockResolvedValueOnce({
					text: '{}',
					json: {
						candidates: [{ content: { parts: [{ text: 'Cached reply' }] }, finishReason: 'STOP' }],
						usageMetadata: { promptTokenCount: 1000, cachedContentTokenCount: 900, candidatesTokenCount: 10 },
					},
				} as RequestUrlResponse);

			const res = await provider.chat(
				[
					{ role: 'system', content: largeSys },
					{ role: 'user', content: 'Question' },
				],
				{
					model: 'gemini-2.5-pro',
					tools: [{ name: 'read_note', description: 'Read', inputSchema: { type: 'object', properties: {} } }],
					promptCaching: { enabled: true, geminiExplicit: true, cacheKey: 'sess-g1', geminiTtlSeconds: 300 },
				},
			);

			expect(res.content).toBe('Cached reply');
			expect(res.usage?.cacheReadTokens).toBe(900);
			expect(mockRequestUrl).toHaveBeenCalledTimes(2);
			const genBody = JSON.parse((mockRequestUrl.mock.calls[1][0] as { body: string }).body) as Record<string, unknown>;
			expect(genBody.cachedContent).toBe('cachedContents/explicit-1');
			expect(genBody.systemInstruction).toBeUndefined();
			expect(genBody.tools).toBeUndefined();
		});

		it('Explicit 캐시 참조가 HTTP 404로 거부되면 일반 요청으로 자동 폴백한다', async () => {
			const largeSys = 'System instruction '.repeat(1500);
			mockRequestUrl
				.mockResolvedValueOnce({
					json: {
						name: 'cachedContents/expired-1',
						expireTime: new Date(Date.now() + 300_000).toISOString(),
					},
				} as RequestUrlResponse)
				.mockRejectedValueOnce({ status: 404, message: 'CachedContent not found' })
				.mockResolvedValueOnce({
					text: '{}',
					json: {
						candidates: [{ content: { parts: [{ text: 'Fallback ok' }] }, finishReason: 'STOP' }],
					},
				} as RequestUrlResponse);

			const res = await provider.chat(
				[
					{ role: 'system', content: largeSys },
					{ role: 'user', content: 'Question' },
				],
				{
					model: 'gemini-2.5-pro',
					promptCaching: { enabled: true, geminiExplicit: true, cacheKey: 'sess-g2' },
				},
			);

			expect(res.content).toBe('Fallback ok');
			expect(mockRequestUrl).toHaveBeenCalledTimes(3);
			const fallbackBody = JSON.parse((mockRequestUrl.mock.calls[2][0] as { body: string }).body) as Record<string, unknown>;
			expect(fallbackBody.cachedContent).toBeUndefined();
			expect(fallbackBody.systemInstruction).toBeDefined();
		});
	});

	describe('thinkingConfig & thought part parsing', () => {
		it('Gemini 2.5에는 thinkingBudget, Gemini 3+에는 thinkingLevel만 주입하고 2.0에는 생략한다', async () => {
			mockRequestUrl.mockResolvedValue({
				text: '{}',
				json: {
					candidates: [{ content: { parts: [{ text: 'OK' }] }, finishReason: 'STOP' }],
				},
			} as RequestUrlResponse);

			await provider.chat(
				[{ role: 'user', content: 'hi' }],
				{ model: 'gemini-2.5-pro', reasoning: { effort: 'off' } },
			);
			const body25Pro = JSON.parse((mockRequestUrl.mock.calls[0][0] as { body: string }).body) as {
				generationConfig: { thinkingConfig?: Record<string, unknown> };
			};
			expect(body25Pro.generationConfig.thinkingConfig).toEqual({ thinkingBudget: 128 });

			mockRequestUrl.mockClear();
			await provider.chat(
				[{ role: 'user', content: 'hi' }],
				{ model: 'gemini-3-flash-preview', reasoning: { effort: 'medium', budgetTokens: 4096 } },
			);
			const body3Flash = JSON.parse((mockRequestUrl.mock.calls[0][0] as { body: string }).body) as {
				generationConfig: { thinkingConfig?: Record<string, unknown> };
			};
			expect(body3Flash.generationConfig.thinkingConfig).toEqual({
				thinkingLevel: 'medium',
				includeThoughts: true,
			});

			mockRequestUrl.mockClear();
			await provider.chat(
				[{ role: 'user', content: 'hi' }],
				{ model: 'gemini-2.0-flash', reasoning: { effort: 'high' } },
			);
			const body20 = JSON.parse((mockRequestUrl.mock.calls[0][0] as { body: string }).body) as {
				generationConfig: { thinkingConfig?: Record<string, unknown> };
			};
			expect(body20.generationConfig.thinkingConfig).toBeUndefined();

			// Gemini 4: off 시 minimal 대신 low 전송, xhigh/max 시 xhigh 전송
			mockRequestUrl.mockClear();
			await provider.chat(
				[{ role: 'user', content: 'hi' }],
				{ model: 'gemini-4-neon', reasoning: { effort: 'off' } },
			);
			const body4Off = JSON.parse((mockRequestUrl.mock.calls[0][0] as { body: string }).body) as {
				generationConfig: { thinkingConfig?: Record<string, unknown> };
			};
			expect(body4Off.generationConfig.thinkingConfig).toEqual({ thinkingLevel: 'low' });

			mockRequestUrl.mockClear();
			await provider.chat(
				[{ role: 'user', content: 'hi' }],
				{ model: 'gemini-4-carbon', reasoning: { effort: 'xhigh' } },
			);
			const body4Xhigh = JSON.parse((mockRequestUrl.mock.calls[0][0] as { body: string }).body) as {
				generationConfig: { thinkingConfig?: Record<string, unknown>; temperature?: number };
			};
			expect(body4Xhigh.generationConfig.thinkingConfig).toEqual({
				thinkingLevel: 'high',
				includeThoughts: true,
			});
			expect(body4Xhigh.generationConfig.temperature).toBeUndefined();
		});

		it('스트리밍 및 논스트리밍 응답의 part.thought=true를 <think> 블록으로 래핑한다', async () => {
			const streamPayload = [
				JSON.stringify({ candidates: [{ content: { parts: [{ text: 'Thinking 1', thought: true }] } }] }),
				JSON.stringify({ candidates: [{ content: { parts: [{ text: 'Thinking 2', thought: true }, { text: 'Answer' }] }, finishReason: 'STOP' }] }),
			].join('\n');

			const stream = new ReadableStream({
				start(controller) {
					controller.enqueue(new TextEncoder().encode(streamPayload));
					controller.close();
				},
			});
			window.fetch = vi.fn().mockResolvedValue({ ok: true, body: stream });

			const chunks: string[] = [];
			const streamRes = await provider.chat(
				[{ role: 'user', content: 'hi' }],
				{ model: 'gemini-2.5-flash', reasoning: { effort: 'low' } },
				(c) => chunks.push(c),
			);
			expect(streamRes.content).toBe('<think>\nThinking 1Thinking 2\n</think>\nAnswer');
			expect(chunks.join('')).toBe('<think>\nThinking 1Thinking 2\n</think>\nAnswer');

			mockRequestUrl.mockResolvedValue({
				text: '{}',
				json: {
					candidates: [{
						content: {
							parts: [
								{ text: 'Non-stream thought', thought: true },
								{ text: 'Final text' },
							],
						},
						finishReason: 'STOP',
					}],
				},
			} as RequestUrlResponse);

			const nonStreamRes = await provider.chat(
				[{ role: 'user', content: 'hi' }],
				{ model: 'gemini-2.5-flash', reasoning: { effort: 'low' } },
			);
			expect(nonStreamRes.content).toBe('<think>\nNon-stream thought\n</think>\nFinal text');

			// Gemini 2.5에서 thinkingBudget >= maxOutputTokens인 경우 maxOutputTokens를 자동 상향 보정하고 adjustedMaxOutputTokens는 API에 전송하지 않음
			mockRequestUrl.mockClear();
			await provider.chat(
				[{ role: 'user', content: 'hi' }],
				{ model: 'gemini-2.5-flash', maxOutputTokens: 4000, reasoning: { effort: 'medium' } },
			);
			const adjustedBody = JSON.parse((mockRequestUrl.mock.calls[0][0] as { body: string }).body) as {
				generationConfig: {
					maxOutputTokens?: number;
					thinkingConfig?: Record<string, unknown>;
				};
			};
			expect(adjustedBody.generationConfig.thinkingConfig).toEqual({
				thinkingBudget: 8192,
				includeThoughts: true,
			});
			expect(adjustedBody.generationConfig.maxOutputTokens).toBe(12192);
		});
	});

	describe('structured outputs', () => {
		it('generationConfig에 responseMimeType과 responseJsonSchema를 주입하고 400 거부 시 폴백 재시도 후 캐시한다', async () => {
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
				json: {
					candidates: [{ content: { parts: [{ text: '{"tags":["gemini"]}' }] }, finishReason: 'STOP' }],
				},
			} as RequestUrlResponse);

			await provider.chat(
				[{ role: 'user', content: 'extract' }],
				{ model: 'gemini-2.5-flash', responseFormat },
			);
			const body = JSON.parse((mockRequestUrl.mock.calls[0][0] as { body: string }).body) as {
				generationConfig: Record<string, unknown>;
			};
			expect(body.generationConfig.responseMimeType).toBe('application/json');
			expect(body.generationConfig.responseJsonSchema).toEqual(responseFormat.jsonSchema.schema);

			// HTTP 400 거부 시 responseMimeType/responseJsonSchema 제거 후 1회 재시도 + 이후 캐시 생략
			mockRequestUrl.mockReset();
			mockRequestUrl
				.mockRejectedValueOnce({ status: 400, message: 'Invalid JSON payload: responseJsonSchema' })
				.mockResolvedValue({
					text: '{}',
					json: {
						candidates: [{ content: { parts: [{ text: '{"tags":["fallback"]}' }] }, finishReason: 'STOP' }],
					},
				} as RequestUrlResponse);

			const fallbackRes = await provider.chat(
				[{ role: 'user', content: 'extract' }],
				{ model: 'gemini-1.5-pro', responseFormat },
			);
			expect(fallbackRes.content).toBe('{"tags":["fallback"]}');
			expect(mockRequestUrl).toHaveBeenCalledTimes(2);
			const retryBody = JSON.parse((mockRequestUrl.mock.calls[1][0] as { body: string }).body) as {
				generationConfig: Record<string, unknown>;
			};
			expect(retryBody.generationConfig.responseMimeType).toBeUndefined();
			expect(retryBody.generationConfig.responseJsonSchema).toBeUndefined();

			// 2회차 호출은 캐시 히트로 1회만 요청
			mockRequestUrl.mockClear();
			await provider.chat(
				[{ role: 'user', content: 'extract' }],
				{ model: 'gemini-1.5-pro', responseFormat },
			);
			expect(mockRequestUrl).toHaveBeenCalledTimes(1);
			const cachedBody = JSON.parse((mockRequestUrl.mock.calls[0][0] as { body: string }).body) as {
				generationConfig: Record<string, unknown>;
			};
			expect(cachedBody.generationConfig.responseJsonSchema).toBeUndefined();

			// HTTP 200 빈 본문 반환 시에도 responseJsonSchema 제거 후 1회 폴백 재시도
			mockRequestUrl.mockReset();
			mockRequestUrl
				.mockResolvedValueOnce({
					text: '{}',
					json: { candidates: [{ content: { parts: [{ text: '' }] }, finishReason: 'STOP' }] },
				} as RequestUrlResponse)
				.mockResolvedValueOnce({
					text: '{}',
					json: { candidates: [{ content: { parts: [{ text: '{"tags":["recovered"]}' }] }, finishReason: 'STOP' }] },
				} as RequestUrlResponse);

			const emptyRecovered = await provider.chat(
				[{ role: 'user', content: 'extract' }],
				{ model: 'gemini-2.5-flash-lite', responseFormat },
			);
			expect(emptyRecovered.content).toBe('{"tags":["recovered"]}');
			expect(mockRequestUrl).toHaveBeenCalledTimes(2);

			// SAFETY 차단 또는 일시적 503 장애는 폴백/캐시 오염 없이 종료되어야 함
			mockRequestUrl.mockReset();
			mockRequestUrl.mockResolvedValueOnce({
				text: '{}',
				json: { candidates: [{ content: { parts: [] }, finishReason: 'SAFETY' }] },
			} as RequestUrlResponse);
			const safetyRes = await provider.chat(
				[{ role: 'user', content: 'extract' }],
				{ model: 'gemini-2.5-pro', responseFormat },
			);
			expect(safetyRes.finishReason).toBe('SAFETY');
			expect(mockRequestUrl).toHaveBeenCalledTimes(1);
		});

		it('스트리밍 빈 텍스트 마지막 청크와 논스트리밍 응답에서 비-함수호출 thoughtSignature를 수집한다', async () => {
			const streamPayload = [
				JSON.stringify({ candidates: [{ content: { parts: [{ text: 'Answer text' }] } }] }),
				JSON.stringify({ candidates: [{ content: { parts: [{ text: '', thoughtSignature: 'sig-stream-final' }] }, finishReason: 'STOP' }] }),
			].join('\n');

			const stream = new ReadableStream({
				start(controller) {
					controller.enqueue(new TextEncoder().encode(streamPayload));
					controller.close();
				},
			});
			window.fetch = vi.fn().mockResolvedValue({ ok: true, body: stream });

			const streamRes = await provider.chat(
				[{ role: 'user', content: 'hi' }],
				{ model: 'gemini-4-neon' },
				() => {},
			);
			expect(streamRes.content).toBe('Answer text');
			expect(streamRes.thoughtSignature).toBe('sig-stream-final');

			mockRequestUrl.mockResolvedValueOnce({
				text: '{}',
				json: {
					candidates: [{
						content: { parts: [{ text: 'Non-stream answer', thoughtSignature: 'sig-nonstream' }] },
						finishReason: 'STOP',
					}],
				},
			} as RequestUrlResponse);

			const nonStreamRes = await provider.chat(
				[{ role: 'user', content: 'hi' }],
				{ model: 'gemini-4-neon' },
			);
			expect(nonStreamRes.thoughtSignature).toBe('sig-nonstream');
		});
	});

	describe('custom baseUrl override', () => {
		it('커스텀 baseUrl로 generateContent 및 streamGenerateContent 요청을 라우팅한다', async () => {
			const customProvider = new GoogleProvider('google-local', API_KEY, 'http://127.0.0.1:4001/');

			mockRequestUrl.mockResolvedValueOnce({
				text: '{}',
				json: {
					candidates: [{
						content: { parts: [{ text: 'Local Gemini' }] },
						finishReason: 'STOP',
					}],
				},
			} as RequestUrlResponse);
			const nonStreamRes = await customProvider.chat(
				[{ role: 'user', content: 'hi' }],
				{ model: 'gemini-2.5-flash' },
			);
			expect(nonStreamRes.content).toBe('Local Gemini');
			expect(mockRequestUrl).toHaveBeenCalledWith(
				expect.objectContaining({
					url: 'http://127.0.0.1:4001/v1beta/models/gemini-2.5-flash:generateContent',
					method: 'POST',
				}),
			);

			const stream = new ReadableStream({
				start(controller) {
					controller.enqueue(new TextEncoder().encode('[{"candidates":[{"content":{"parts":[{"text":"Streamed"}]},"finishReason":"STOP"}]}]'));
					controller.close();
				},
			});
			const fetchMock = vi.fn().mockResolvedValue({ ok: true, body: stream });
			window.fetch = fetchMock;
			const streamRes = await customProvider.chat(
				[{ role: 'user', content: 'hi' }],
				{ model: 'gemini-2.5-flash' },
				() => {},
			);
			expect(streamRes.content).toBe('Streamed');
			expect(fetchMock).toHaveBeenCalledWith(
				'http://127.0.0.1:4001/v1beta/models/gemini-2.5-flash:streamGenerateContent?alt=sse',
				expect.objectContaining({ method: 'POST' }),
			);
		});

		it('응답의 functionCall.id가 존재하면 UUID로 덮어쓰지 않고 그대로 보존한다', async () => {
			mockRequestUrl.mockResolvedValueOnce({
				text: '{}',
				json: {
					candidates: [{
						content: {
							parts: [
								{ functionCall: { id: 'fc-server-1', name: 'read_note', args: { path: 'a.md' } } },
								{ functionCall: { id: 'fc-server-2', name: 'read_note', args: { path: 'b.md' } } },
							],
						},
						finishReason: 'STOP',
					}],
				},
			} as RequestUrlResponse);

			const res = await provider.chat(
				[{ role: 'user', content: 'read both' }],
				{ model: 'gemini-3.8-flash' },
			);
			expect(res.toolCalls?.map((tc) => tc.id)).toEqual(['fc-server-1', 'fc-server-2']);
		});

		it('http/https가 아닌 baseUrl 스킴을 거부한다', () => {
			expect(() => new GoogleProvider('google-bad', API_KEY, 'javascript:alert(1)')).toThrow(
				'Google base URL must use http:// or https://.',
			);
			expect(() => new GoogleProvider('google-bad', API_KEY, 'file:///etc/passwd')).toThrow(
				'Google base URL must use http:// or https://.',
			);
		});
	});
});

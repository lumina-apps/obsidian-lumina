/**
 * anthropic.provider.test.ts
 * Anthropic Claude API 통합 — 모델 목록 조회, API 호출 헤더 검증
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

import { AnthropicProvider } from './anthropic.provider';
import { structuredOutputFallbackCache } from '../structured-output';
import { rejectedParamCache } from '../param-rejection';

describe('AnthropicProvider', () => {
	const PROVIDER_ID = 'test-anthropic';
	const API_KEY = 'sk-ant-test-key';
	let provider: AnthropicProvider;

	beforeEach(() => {
		structuredOutputFallbackCache.clear();
		rejectedParamCache.clear();
		mockRequestUrl.mockReset();
		provider = new AnthropicProvider(PROVIDER_ID, API_KEY);
			// Mock window.fetch (Anthropic stream 내부에서 사용)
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
			const p = new AnthropicProvider('custom-provider', 'key');
			expect(p.providerId).toBe('custom-provider');
					});
				});

	describe('listModels', () => {
		it('should return claude models from API response', async () => {
			mockRequestUrl.mockResolvedValue({
				json: {
					data: [
							{ id: 'claude-4-opus', type: 'model' },
							{ id: 'claude-3-5-sonnet', type: 'model' },
							{ id: 'embedding-model', type: 'other' }, // Not claude- prefixed
						],
					},
				} as RequestUrlResponse);

			const models = await provider.listModels();

			expect(models).toContain('claude-4-opus');
			expect(models).toContain('claude-3-5-sonnet');
					});

		it('should filter non-claude models', async () => {
			mockRequestUrl.mockResolvedValue({
				json: {
					data: [
							{ id: 'claude-3-haiku', type: 'model' },
							{ id: 'other-model-v1', type: 'model' },
						],
					},
				} as RequestUrlResponse);

			const models = await provider.listModels();

			expect(models).toContain('claude-3-haiku');
			expect(models).not.toContain('other-model-v1');
					});

		it('should call Anthropic API with correct headers', async () => {
			mockRequestUrl.mockResolvedValue({
				json: { data: [] },
			} as RequestUrlResponse);

			await provider.listModels();

			expect(mockRequestUrl).toHaveBeenCalledWith({
				url: 'https://api.anthropic.com/v1/models?limit=1000',
				method: 'GET',
				headers: {
					'x-api-key': 'sk-ant-test-key',
					'anthropic-version': '2023-06-01',
						},
					});
					});

		it('should paginate /v1/models using after_id and deduplicate model IDs', async () => {
			mockRequestUrl
				.mockResolvedValueOnce({
					json: {
						data: [{ id: 'claude-opus-5-6' }, { id: 'claude-sonnet-5-6' }],
						has_more: true,
						last_id: 'claude-sonnet-5-6',
					},
				} as RequestUrlResponse)
				.mockResolvedValueOnce({
					json: {
						data: [{ id: 'claude-sonnet-5-6' }, { id: 'claude-haiku-5-5' }],
						has_more: false,
						last_id: 'claude-haiku-5-5',
					},
				} as RequestUrlResponse);

			const models = await provider.listModels();

			expect(mockRequestUrl).toHaveBeenCalledTimes(2);
			expect(mockRequestUrl).toHaveBeenNthCalledWith(
				2,
				expect.objectContaining({
					url: 'https://api.anthropic.com/v1/models?limit=1000&after_id=claude-sonnet-5-6',
				}),
			);
			expect(models).toEqual(['claude-opus-5-6', 'claude-sonnet-5-6', 'claude-haiku-5-5']);
		});

		it('should cap /v1/models pagination at 5 pages', async () => {
			for (let i = 0; i < 7; i++) {
				mockRequestUrl.mockResolvedValueOnce({
					json: {
						data: [{ id: `claude-model-${i}` }],
						has_more: true,
						last_id: `claude-model-${i}`,
					},
				} as RequestUrlResponse);
			}

			const models = await provider.listModels();

			expect(mockRequestUrl).toHaveBeenCalledTimes(5);
			expect(models).toHaveLength(5);
		});

		it('should return fallback models when API returns empty data', async () => {
			mockRequestUrl.mockResolvedValue({
				json: { data: [] },
			} as RequestUrlResponse);

			const models = await provider.listModels();

			expect(models.length).toBeGreaterThan(0); // Fallback from ANTHROPIC_MODELS
					});

		it('should throw error when API call fails', async () => {
			mockRequestUrl.mockRejectedValue({ status: 403, message: 'Forbidden' });

			await expect(provider.listModels()).rejects.toThrow('Anthropic');
					});

		it('should throw error on network error', async () => {
			mockRequestUrl.mockRejectedValue(new Error('Network disconnected'));

			await expect(provider.listModels()).rejects.toThrow('Anthropic');
					});

		it('모바일에서 listModels()는 throw: false로 요청하고 4xx/5xx 응답 본문 에러 메시지를 보존한다', async () => {
			mockPlatform.isMobile = true;
			try {
				mockRequestUrl.mockResolvedValue({
					status: 401,
					text: JSON.stringify({ error: { message: 'invalid x-api-key' } }),
					json: { error: { message: 'invalid x-api-key' } },
					headers: {},
				} as RequestUrlResponse);

				await expect(provider.listModels()).rejects.toThrow('invalid x-api-key');
				expect(mockRequestUrl).toHaveBeenCalledWith(
					expect.objectContaining({
						url: 'https://api.anthropic.com/v1/models?limit=1000',
						throw: false,
					}),
				);
			} finally {
				mockPlatform.isMobile = false;
			}
		});
			});

	describe('embed', () => {
		it('should throw error indicating no embedding support', async () => {
			await expect(provider.embed(['test text'], { model: 'embedding-1' }))
				.rejects.toThrow();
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
				{ model: 'claude-3-5-sonnet', ttftTimeoutMs: 5000 },
				() => {},
			);

			const rejection = expect(promise).rejects.toThrow();
			await vi.advanceTimersByTimeAsync(5100);
			await rejection;
			vi.useRealTimers();
		});

		it('should wrap thinking_delta in <think> tags during streaming', async () => {
			const events = [
				'data: ' + JSON.stringify({ type: 'content_block_start', index: 0, content_block: { type: 'thinking' } }),
				'data: ' + JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'Analyzing the request...' } }),
				'data: ' + JSON.stringify({ type: 'content_block_start', index: 1, content_block: { type: 'text' } }),
				'data: ' + JSON.stringify({ type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Here is the answer.' } }),
			];

			const stream = new ReadableStream({
				start(controller) {
					for (const ev of events) {
						controller.enqueue(new TextEncoder().encode(ev + '\n'));
					}
					controller.close();
				},
			});

			window.fetch = vi.fn().mockResolvedValue({
				ok: true,
				body: stream,
			});

			const chunks: string[] = [];
			const result = await provider.chat(
				[{ role: 'user', content: 'hello' }],
				{ model: 'claude-3-7-sonnet' },
				(chunk) => {
					chunks.push(chunk);
				},
			);

			expect(result.content).toContain('<think>\nAnalyzing the request...\n</think>\nHere is the answer.');
			expect(chunks.join('')).toBe('<think>\nAnalyzing the request...\n</think>\nHere is the answer.');
		});

		it('스트리밍 fetch 요청에 모바일 WebView CORS 허용 헤더를 포함한다', async () => {
			const stream = new ReadableStream({
				start(controller) {
					controller.enqueue(new TextEncoder().encode('data: ' + JSON.stringify({ type: 'content_block_start', index: 0, content_block: { type: 'text' } }) + '\n'));
					controller.enqueue(new TextEncoder().encode('data: ' + JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'OK' } }) + '\n'));
					controller.close();
				},
			});

			const fetchSpy = vi.fn().mockResolvedValue({
				ok: true,
				body: stream,
			});
			window.fetch = fetchSpy;

			await provider.chat(
				[{ role: 'user', content: 'hello' }],
				{ model: 'claude-3-5-sonnet' },
				() => {},
			);

			expect(fetchSpy).toHaveBeenCalledTimes(1);
			const init = fetchSpy.mock.calls[0][1] as { headers: Record<string, string> };
			expect(init.headers['anthropic-dangerous-direct-browser-access']).toBe('true');
		});

		it('should omit deprecated temperature parameter for Claude 4.7+ and Claude 5+ models', async () => {
			mockRequestUrl.mockResolvedValue({
				text: '{}',
				json: {
					content: [{ type: 'text', text: 'Hello' }],
					stop_reason: 'end_turn',
				},
			} as RequestUrlResponse);

			await provider.chat(
				[{ role: 'user', content: 'hello' }],
				{ model: 'claude-opus-4-7', temperature: 0.7 },
			);

			const callArg = mockRequestUrl.mock.calls[0][0] as { body: string };
			const parsedBody = JSON.parse(callArg.body) as Record<string, unknown>;
			expect(parsedBody.temperature).toBeUndefined();
		});

		it('temperature가 거부되면 제거하고 1회 재시도한다', async () => {
			mockRequestUrl
				.mockRejectedValueOnce(new Error('Request failed, status 400: `temperature` is deprecated for this model.'))
				.mockResolvedValue({
					text: '{}',
					json: { content: [{ type: 'text', text: 'Hello' }], stop_reason: 'end_turn' },
				} as RequestUrlResponse);

			await provider.chat([{ role: 'user', content: 'hello' }], { model: 'claude-sonnet-4-5', temperature: 0.7 });
			const first = JSON.parse((mockRequestUrl.mock.calls[0][0] as { body: string }).body) as Record<string, unknown>;
			const second = JSON.parse((mockRequestUrl.mock.calls[1][0] as { body: string }).body) as Record<string, unknown>;
			expect(first.temperature).toBe(0.7);
			expect(second.temperature).toBeUndefined();
		});

		it('should include cache_creation_input_tokens and cache_read_input_tokens in inputTokens', async () => {
			mockRequestUrl.mockResolvedValue({
				text: '{}',
				json: {
					content: [{ type: 'text', text: 'Cached response' }],
					stop_reason: 'end_turn',
					usage: {
						input_tokens: 12,
						cache_creation_input_tokens: 100,
						cache_read_input_tokens: 2000,
						output_tokens: 45,
					},
				},
			} as RequestUrlResponse);

			const res = await provider.chat(
				[{ role: 'user', content: 'hello' }],
				{ model: 'claude-sonnet-4-5' },
			);

			expect(res.usage).toEqual({
				inputTokens: 2112,
				outputTokens: 45,
				totalTokens: 2157,
				cacheReadTokens: 2000,
				cacheCreationTokens: 100,
			});
		});

		it('should preserve cached inputTokens across message_start and message_delta in streaming', async () => {
			const events = [
				'data: ' + JSON.stringify({
					type: 'message_start',
					message: {
						usage: {
							input_tokens: 10,
							cache_creation_input_tokens: 50,
							cache_read_input_tokens: 400,
							output_tokens: 1,
						},
					},
				}),
				'data: ' + JSON.stringify({ type: 'content_block_start', index: 0, content_block: { type: 'text' } }),
				'data: ' + JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'OK' } }),
				'data: ' + JSON.stringify({
					type: 'message_delta',
					delta: { stop_reason: 'end_turn' },
					usage: { output_tokens: 25 },
				}),
			];

			const stream = new ReadableStream({
				start(controller) {
					for (const ev of events) {
						controller.enqueue(new TextEncoder().encode(ev + '\n'));
					}
					controller.close();
				},
			});

			window.fetch = vi.fn().mockResolvedValue({
				ok: true,
				body: stream,
			});

			const res = await provider.chat(
				[{ role: 'user', content: 'hello' }],
				{ model: 'claude-sonnet-4-5' },
				() => {},
			);

			expect(res.usage).toEqual({
				inputTokens: 460,
				outputTokens: 25,
				totalTokens: 485,
				cacheReadTokens: 400,
				cacheCreationTokens: 50,
			});
		});

		it('promptCaching.enabled가 true일 때 tools, system, messages에 cache_control을 주입하고 비활성 시 생략한다', async () => {
			mockRequestUrl.mockResolvedValue({
				text: '{}',
				json: {
					content: [{ type: 'text', text: 'OK' }],
					stop_reason: 'end_turn',
				},
			} as RequestUrlResponse);

			await provider.chat(
				[
					{ role: 'system', content: 'System prompt' },
					{ role: 'user', content: 'Hello' },
				],
				{
					model: 'claude-sonnet-4-5',
					tools: [{ name: 'read_note', description: 'Read', inputSchema: { type: 'object', properties: {} } }],
					promptCaching: { enabled: true },
				},
			);

			const cachedBody = JSON.parse((mockRequestUrl.mock.calls[0][0] as { body: string }).body) as {
				system: Array<{ cache_control?: unknown }>;
				tools: Array<{ cache_control?: unknown }>;
				messages: Array<{ content: Array<{ cache_control?: unknown }> }>;
			};
			expect(cachedBody.system[0].cache_control).toEqual({ type: 'ephemeral' });
			expect(cachedBody.tools[0].cache_control).toEqual({ type: 'ephemeral' });
			expect(cachedBody.messages[0].content[0].cache_control).toEqual({ type: 'ephemeral' });

			mockRequestUrl.mockClear();

			await provider.chat(
				[
					{ role: 'system', content: 'System prompt' },
					{ role: 'user', content: 'Hello' },
				],
				{
					model: 'claude-sonnet-4-5',
					tools: [{ name: 'read_note', description: 'Read', inputSchema: { type: 'object', properties: {} } }],
				},
			);

			const plainBody = JSON.parse((mockRequestUrl.mock.calls[0][0] as { body: string }).body) as {
				system: unknown;
				tools: Array<{ cache_control?: unknown }>;
				messages: Array<{ content: unknown }>;
			};
			expect(plainBody.system).toBe('System prompt');
			expect(plainBody.tools[0].cache_control).toBeUndefined();
			expect(plainBody.messages[0].content).toBe('Hello');
		});

		it('모바일에서 스트리밍 fetch가 CORS TypeError로 실패하면 requestUrl 비스트리밍으로 폴백한다', async () => {
			mockPlatform.isMobile = true;
			window.fetch = vi.fn().mockRejectedValue(new TypeError('Load failed'));
			mockRequestUrl.mockResolvedValue({
				text: '{}',
				json: {
					content: [{ type: 'text', text: 'Fallback Claude response' }],
					stop_reason: 'end_turn',
				},
			} as RequestUrlResponse);

			const chunks: string[] = [];
			const res = await provider.chat(
				[{ role: 'user', content: 'hello' }],
				{ model: 'claude-sonnet-4-5' },
				(c) => chunks.push(c),
			);

			expect(mockRequestUrl).toHaveBeenCalledTimes(1);
			expect(chunks).toEqual(['Fallback Claude response']);
			expect(res.content).toBe('Fallback Claude response');
		});

		it('데스크탑에서는 스트리밍 fetch TypeError 시 requestUrl로 폴백하지 않는다', async () => {
			mockPlatform.isMobile = false;
			window.fetch = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));

			await expect(
				provider.chat(
					[{ role: 'user', content: 'hello' }],
					{ model: 'claude-sonnet-4-5', retry: { maxRetries: 0 } },
					() => {},
				),
			).rejects.toThrow('Failed to fetch');
			expect(mockRequestUrl).not.toHaveBeenCalled();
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
									content: [{ type: 'text', text: 'Delayed Claude response' }],
									stop_reason: 'end_turn',
								},
							} as RequestUrlResponse);
						}, 15_000);
					}),
				);

				const promise = provider.chat(
					[{ role: 'user', content: 'hello' }],
					{ model: 'claude-sonnet-4-5', ttftTimeoutMs: 5000 },
					() => {},
				);
				await vi.advanceTimersByTimeAsync(15_000);
				const res = await promise;
				expect(res.content).toBe('Delayed Claude response');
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
									content: [{ type: 'text', text: 'Slow non-stream Claude' }],
									stop_reason: 'end_turn',
								},
							} as RequestUrlResponse);
						}, 25_000);
					}),
				);

				const expandedPromise = provider.chat(
					[{ role: 'user', content: 'hello' }],
					{ model: 'claude-sonnet-4-5', ttftTimeoutMs: 5000 },
				);
				await vi.advanceTimersByTimeAsync(25_000);
				const expandedRes = await expandedPromise;
				expect(expandedRes.content).toBe('Slow non-stream Claude');

				const shortPromise = provider.chat(
					[{ role: 'user', content: 'hello' }],
					{ model: 'claude-sonnet-4-5', requestTimeoutMs: 10_000 },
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

	describe('reasoning / thinking control', () => {
		it('Claude 4.5에서 manual thinking 활성 시 budget_tokens를 설정하고 max_tokens 상향 및 temperature 생략을 적용한다', async () => {
			mockRequestUrl.mockResolvedValue({
				text: '{}',
				json: {
					content: [
						{ type: 'thinking', thinking: 'Step 1', signature: 'sig-123' },
						{ type: 'text', text: 'Final answer' },
					],
					stop_reason: 'end_turn',
				},
			} as RequestUrlResponse);

			const res = await provider.chat(
				[{ role: 'user', content: 'reason' }],
				{ model: 'claude-sonnet-4-5', maxOutputTokens: 4000, temperature: 0.7, reasoning: { effort: 'medium' } },
			);

			const body = JSON.parse((mockRequestUrl.mock.calls[0][0] as { body: string }).body) as Record<string, unknown>;
			expect(body.thinking).toEqual({ type: 'enabled', budget_tokens: 8192 });
			expect(body.max_tokens).toBe(12192);
			expect(body.temperature).toBeUndefined();
			expect(res.content).toBe('<think>\nStep 1\n</think>\nFinal answer');
			expect(res.thinkingBlocks).toEqual([{ type: 'thinking', thinking: 'Step 1', signature: 'sig-123' }]);
		});

		it('Claude 4.7+에서는 adaptive + display:summarized와 output_config.effort를 전송하고 budget_tokens를 무시한다', async () => {
			mockRequestUrl.mockResolvedValue({
				text: '{}',
				json: {
					content: [{ type: 'text', text: 'OK' }],
					stop_reason: 'end_turn',
				},
			} as RequestUrlResponse);

			await provider.chat(
				[{ role: 'user', content: 'reason' }],
				{
					model: 'claude-opus-4-7',
					maxOutputTokens: 4000,
					reasoning: { effort: 'high', budgetTokens: 16000 },
				},
			);

			const body = JSON.parse((mockRequestUrl.mock.calls[0][0] as { body: string }).body) as Record<string, unknown>;
			expect(body.thinking).toEqual({ type: 'adaptive', display: 'summarized' });
			expect(body.output_config).toEqual({ effort: 'high' });
			expect(body.max_tokens).toBe(4000);
			expect(body.temperature).toBeUndefined();
		});

		it('effort=off 시 thinking.type=disabled를 전송하고 미지원(3.5) 모델에는 생략한다', async () => {
			mockRequestUrl.mockResolvedValue({
				text: '{}',
				json: {
					content: [{ type: 'text', text: 'OK' }],
					stop_reason: 'end_turn',
				},
			} as RequestUrlResponse);

			await provider.chat(
				[{ role: 'user', content: 'fast' }],
				{ model: 'claude-opus-4-7', reasoning: { effort: 'off' } },
			);
			const body47 = JSON.parse((mockRequestUrl.mock.calls[0][0] as { body: string }).body) as Record<string, unknown>;
			expect(body47.thinking).toEqual({ type: 'disabled' });

			mockRequestUrl.mockClear();
			await provider.chat(
				[{ role: 'user', content: 'fast' }],
				{ model: 'claude-3-5-sonnet-latest', reasoning: { effort: 'high' } },
			);
			const body35 = JSON.parse((mockRequestUrl.mock.calls[0][0] as { body: string }).body) as Record<string, unknown>;
			expect(body35.thinking).toBeUndefined();

			// Claude 5.5 모델별 off/xhigh 분기
			mockRequestUrl.mockClear();
			await provider.chat(
				[{ role: 'user', content: 'fast' }],
				{ model: 'claude-opus-5-5', reasoning: { effort: 'off' } },
			);
			const bodyOpus55Off = JSON.parse((mockRequestUrl.mock.calls[0][0] as { body: string }).body) as Record<string, unknown>;
			expect(bodyOpus55Off.thinking).toBeUndefined();
			expect(bodyOpus55Off.temperature).toBeUndefined();

			mockRequestUrl.mockClear();
			await provider.chat(
				[{ role: 'user', content: 'fast' }],
				{ model: 'claude-sonnet-5-5', reasoning: { effort: 'off' } },
			);
			const bodySonnet55Off = JSON.parse((mockRequestUrl.mock.calls[0][0] as { body: string }).body) as Record<string, unknown>;
			expect(bodySonnet55Off.thinking).toEqual({ type: 'between_tools' });
			expect(bodySonnet55Off.temperature).toBeUndefined();

			mockRequestUrl.mockClear();
			await provider.chat(
				[{ role: 'user', content: 'deep' }],
				{ model: 'claude-opus-5-5', reasoning: { effort: 'xhigh' } },
			);
			const bodyOpus55Xhigh = JSON.parse((mockRequestUrl.mock.calls[0][0] as { body: string }).body) as Record<string, unknown>;
			expect(bodyOpus55Xhigh.thinking).toEqual({ type: 'adaptive', display: 'summarized' });
			expect(bodyOpus55Xhigh.output_config).toEqual({ effort: 'xhigh' });
		});

		it('스트리밍 시 signature_delta와 redacted_thinking 블록을 수집하여 반환한다', async () => {
			const events = [
				'data: ' + JSON.stringify({ type: 'content_block_start', index: 0, content_block: { type: 'thinking' } }),
				'data: ' + JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'Deep thought' } }),
				'data: ' + JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'sig-part-1' } }),
				'data: ' + JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: '-part-2' } }),
				'data: ' + JSON.stringify({ type: 'content_block_start', index: 1, content_block: { type: 'redacted_thinking', data: 'enc-blob' } }),
				'data: ' + JSON.stringify({ type: 'content_block_start', index: 2, content_block: { type: 'text' } }),
				'data: ' + JSON.stringify({ type: 'content_block_delta', index: 2, delta: { type: 'text_delta', text: 'Done' } }),
			];
			const stream = new ReadableStream({
				start(controller) {
					for (const ev of events) {
						controller.enqueue(new TextEncoder().encode(ev + '\n'));
					}
					controller.close();
				},
			});
			window.fetch = vi.fn().mockResolvedValue({ ok: true, body: stream });

			const res = await provider.chat(
				[{ role: 'user', content: 'hi' }],
				{ model: 'claude-sonnet-4-5', reasoning: { effort: 'low' } },
				() => {},
			);

			expect(res.content).toBe('<think>\nDeep thought\n</think>\nDone');
			expect(res.thinkingBlocks).toEqual([
				{ type: 'thinking', thinking: 'Deep thought', signature: 'sig-part-1-part-2' },
				{ type: 'redacted_thinking', data: 'enc-blob' },
			]);
		});
	});

	describe('structured outputs', () => {
		it('지원 모델에서 output_config.format을 주입하고 effort와 병합하며 구형 모델에는 생략한다', async () => {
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
				json: { content: [{ type: 'text', text: '{"tags":["claude"]}' }], stop_reason: 'end_turn' },
			} as RequestUrlResponse);

			// Claude 4.7에서 adaptive thinking의 output_config.effort와 병합 확인
			await provider.chat(
				[{ role: 'user', content: 'extract' }],
				{
					model: 'claude-opus-4-7',
					reasoning: { effort: 'high' },
					responseFormat,
				},
			);
			const body47 = JSON.parse((mockRequestUrl.mock.calls[0][0] as { body: string }).body) as {
				output_config?: Record<string, unknown>;
			};
			expect(body47.output_config).toEqual({
				effort: 'high',
				format: {
					type: 'json_schema',
					schema: responseFormat.jsonSchema.schema,
				},
			});

			// 구형 Claude 3.5 모델에는 output_config.format 생략
			mockRequestUrl.mockClear();
			await provider.chat(
				[{ role: 'user', content: 'extract' }],
				{ model: 'claude-3-5-sonnet-latest', responseFormat },
			);
			const body35 = JSON.parse((mockRequestUrl.mock.calls[0][0] as { body: string }).body) as Record<string, unknown>;
			expect(body35.output_config).toBeUndefined();

			// HTTP 400 거부 시 output_config.format 제거 후 1회 재시도 + 캐시 등록
			mockRequestUrl.mockReset();
			mockRequestUrl
				.mockRejectedValueOnce({ status: 400, message: 'output_config.format not supported' })
				.mockResolvedValue({
					text: '{}',
					json: { content: [{ type: 'text', text: '{"tags":["fallback"]}' }], stop_reason: 'end_turn' },
				} as RequestUrlResponse);

			const fallbackRes = await provider.chat(
				[{ role: 'user', content: 'extract' }],
				{ model: 'claude-sonnet-4-5', responseFormat },
			);
			expect(fallbackRes.content).toBe('{"tags":["fallback"]}');
			expect(mockRequestUrl).toHaveBeenCalledTimes(2);
			const retryBody = JSON.parse((mockRequestUrl.mock.calls[1][0] as { body: string }).body) as Record<string, unknown>;
			expect(retryBody.output_config).toBeUndefined();

			// 2회차 호출은 캐시 히트로 1회만 요청
			mockRequestUrl.mockClear();
			await provider.chat(
				[{ role: 'user', content: 'extract' }],
				{ model: 'claude-sonnet-4-5', responseFormat },
			);
			expect(mockRequestUrl).toHaveBeenCalledTimes(1);

			// HTTP 200 빈 본문 반환 시에도 output_config.format 제거 후 1회 폴백 재시도
			mockRequestUrl.mockReset();
			mockRequestUrl
				.mockResolvedValueOnce({
					text: '{}',
					json: { content: [{ type: 'text', text: '' }], stop_reason: 'end_turn' },
				} as RequestUrlResponse)
				.mockResolvedValueOnce({
					text: '{}',
					json: { content: [{ type: 'text', text: '{"tags":["recovered"]}' }], stop_reason: 'end_turn' },
				} as RequestUrlResponse);

			const emptyRecovered = await provider.chat(
				[{ role: 'user', content: 'extract' }],
				{ model: 'claude-haiku-4-5', responseFormat },
			);
			expect(emptyRecovered.content).toBe('{"tags":["recovered"]}');
			expect(mockRequestUrl).toHaveBeenCalledTimes(2);

			// stop_reason='refusal' 이나 일시적 529 장애는 캐시를 오염시키지 않아야 함
			mockRequestUrl.mockReset();
			mockRequestUrl.mockResolvedValueOnce({
				text: '{}',
				json: { content: [], stop_reason: 'refusal' },
			} as RequestUrlResponse);
			await provider.chat(
				[{ role: 'user', content: 'extract' }],
				{ model: 'claude-opus-4-5', responseFormat },
			);
			expect(mockRequestUrl).toHaveBeenCalledTimes(1);

			mockRequestUrl.mockReset();
			mockRequestUrl.mockRejectedValueOnce({ status: 529, message: 'overloaded_error' });
			await expect(
				provider.chat([{ role: 'user', content: 'extract' }], {
					model: 'claude-opus-4-5',
					responseFormat,
					retry: { maxRetries: 0 },
				}),
			).rejects.toMatchObject({ status: 529 });
			expect(mockRequestUrl).toHaveBeenCalledTimes(1);
		});

		it('429/529 일시 장애 시 지수 백오프로 재시도하여 복구한다', async () => {
			mockRequestUrl.mockReset();
			mockRequestUrl
				.mockRejectedValueOnce({ status: 529, message: 'overloaded_error' })
				.mockResolvedValueOnce({
					text: '{}',
					json: { content: [{ type: 'text', text: 'Recovered Claude' }], stop_reason: 'end_turn' },
				} as RequestUrlResponse);

			const res = await provider.chat(
				[{ role: 'user', content: 'hello' }],
				{ model: 'claude-opus-4-5', retry: { baseDelayMs: 0 } },
			);
			expect(res.content).toBe('Recovered Claude');
			expect(mockRequestUrl).toHaveBeenCalledTimes(2);
		});
	});

	describe('custom baseUrl override', () => {
		it('커스텀 baseUrl로 /v1/messages 요청을 라우팅하고 말미 슬래시를 제거한다', async () => {
			mockRequestUrl.mockReset();
			mockRequestUrl.mockResolvedValueOnce({
				text: '{}',
				json: { content: [{ type: 'text', text: 'Local mock' }], stop_reason: 'end_turn' },
			} as RequestUrlResponse);

			const customProvider = new AnthropicProvider('anth-local', 'sk-ant-test', 'http://127.0.0.1:4000/');
			const res = await customProvider.chat(
				[{ role: 'user', content: 'hello' }],
				{ model: 'claude-sonnet-4-6' },
			);
			expect(res.content).toBe('Local mock');
			expect(mockRequestUrl).toHaveBeenCalledWith(
				expect.objectContaining({
					url: 'http://127.0.0.1:4000/v1/messages',
					method: 'POST',
				}),
			);
		});

		it('http/https가 아닌 baseUrl 스킴을 거부한다', () => {
			expect(() => new AnthropicProvider('anth-bad', 'sk-ant-test', 'javascript:alert(1)')).toThrow(
				'Anthropic base URL must use http:// or https://.',
			);
			expect(() => new AnthropicProvider('anth-bad', 'sk-ant-test', 'file:///etc/passwd')).toThrow(
				'Anthropic base URL must use http:// or https://.',
			);
		});
	});

	describe('Jan 2027 spec compliance', () => {
		it('claude-fable-5-2는 adaptive thinking을 사용하고 temperature를 생략한다', async () => {
			mockRequestUrl.mockReset();
			mockRequestUrl.mockResolvedValueOnce({
				text: '{}',
				json: { content: [{ type: 'text', text: 'Fable response' }], stop_reason: 'end_turn' },
			} as RequestUrlResponse);

			await provider.chat(
				[{ role: 'user', content: 'analyze' }],
				{ model: 'claude-fable-5-2', temperature: 0.5, reasoning: { effort: 'high' } },
			);
			const body = JSON.parse((mockRequestUrl.mock.calls[0][0] as { body: string }).body) as Record<string, unknown>;
			expect(body.temperature).toBeUndefined();
			expect(body.thinking).toEqual({ type: 'adaptive', display: 'summarized' });
			expect(body.output_config).toEqual({ effort: 'high' });
		});

		it('공백 없는 SSE 라인(data:{...})과 interleaved thinking 원본 순서를 보존한다', async () => {
			const events = [
				'data:{"type":"content_block_start","index":0,"content_block":{"type":"thinking","thinking":""}}',
				'data:{"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"T1"}}',
				'data:{"type":"content_block_delta","index":0,"delta":{"type":"signature_delta","signature":"sig-1"}}',
				'data:{"type":"content_block_start","index":1,"content_block":{"type":"text"}}',
				'data:{"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"Hi"}}',
				'data:{"type":"content_block_start","index":2,"content_block":{"type":"tool_use","id":"tu-1","name":"read_note"}}',
				'data:{"type":"content_block_delta","index":2,"delta":{"type":"input_json_delta","partial_json":"{\\"path\\":\\"a.md\\"}"}}',
				'data:{"type":"message_delta","delta":{"stop_reason":"tool_use"}}',
			].join('\n');
			const stream = new ReadableStream({
				start(controller) {
					controller.enqueue(new TextEncoder().encode(events));
					controller.close();
				},
			});
			window.fetch = vi.fn().mockResolvedValue({ ok: true, body: stream });

			const res = await provider.chat(
				[{ role: 'user', content: 'go' }],
				{ model: 'claude-sonnet-5-6' },
				() => {},
			);
			expect(res.anthropicContentBlocks).toEqual([
				{ type: 'thinking', thinking: 'T1', signature: 'sig-1' },
				{ type: 'text', text: 'Hi' },
				{ type: 'tool_use', id: 'tu-1', name: 'read_note', input: { path: 'a.md' } },
			]);
		});

		it('schema_enforcement_failed 반환 시 비스트리밍은 스키마 제거 후 1회 재시도하고 캐시를 오염시키지 않으며, 스트리밍은 toolCalls를 폐기한다', async () => {
			const responseFormat = {
				type: 'json_schema' as const,
				jsonSchema: { name: 'tags', schema: { type: 'object', properties: {} } },
			};
			mockRequestUrl.mockReset();
			mockRequestUrl
				.mockResolvedValueOnce({
					text: '{}',
					json: {
						content: [{ type: 'tool_use', id: 'bad-tu', name: 'write_note', input: {} }],
						stop_reason: 'schema_enforcement_failed',
					},
				} as RequestUrlResponse)
				.mockResolvedValueOnce({
					text: '{}',
					json: { content: [{ type: 'text', text: 'recovered' }], stop_reason: 'end_turn' },
				} as RequestUrlResponse);

			const res = await provider.chat(
				[{ role: 'user', content: 'extract' }],
				{ model: 'claude-sonnet-5-6', responseFormat },
			);
			expect(res.content).toBe('recovered');
			expect(mockRequestUrl).toHaveBeenCalledTimes(2);
			// 캐시 미오염 확인: 다음 요청에도 output_config.format이 포함됨
			mockRequestUrl.mockClear();
			mockRequestUrl.mockResolvedValueOnce({
				text: '{}',
				json: { content: [{ type: 'text', text: '{}' }], stop_reason: 'end_turn' },
			} as RequestUrlResponse);
			await provider.chat(
				[{ role: 'user', content: 'extract again' }],
				{ model: 'claude-sonnet-5-6', responseFormat },
			);
			const nextBody = JSON.parse((mockRequestUrl.mock.calls[0][0] as { body: string }).body) as {
				output_config?: Record<string, unknown>;
			};
			expect(nextBody.output_config?.format).toBeDefined();

			// 스트리밍에서 schema_enforcement_failed면 검증되지 않은 toolCalls 폐기
			const stream = new ReadableStream({
				start(controller) {
					controller.enqueue(new TextEncoder().encode([
						'data: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"bad-s","name":"delete_note"}}',
						'data: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{}"}}',
						'data: {"type":"message_delta","delta":{"stop_reason":"schema_enforcement_failed"}}',
					].join('\n')));
					controller.close();
				},
			});
			window.fetch = vi.fn().mockResolvedValue({ ok: true, body: stream });
			const streamRes = await provider.chat(
				[{ role: 'user', content: 'go' }],
				{ model: 'claude-sonnet-5-6' },
				() => {},
			);
			expect(streamRes.toolCalls).toBeUndefined();
			expect(streamRes.finishReason).toBe('schema_enforcement_failed');
		});
	});
});


import type {
	ChatMessage,
	ChatOptions,
	ChatResponse,
	HttpRetryOptions,
	ILLMProvider,
	TokenUsage,
	ToolCall,
} from '../../../shared/types/llm.types';
import { GOOGLE_MODELS, mapUsageMetadata } from './google.types';
import type { GeminiResponse } from './google.types';
import { formatGeminiMessages, formatGeminiTools, getGeminiSystemInstruction } from './google-message-formatter';
import { readGeminiStreamChunks } from './google-stream-parser';
import {
	raiseApiError,
	requestUrlWithAbort,
	IdleTimeoutController,
	isMobileStreamingCorsFallbackError,
	resolveNonStreamingTimeoutMs,
} from '../provider-helpers';
import { createAbortError, createHttpStatusError, withHttpRetry } from '../retry-helper';
import { debugLogger } from '../../../shared/debugLogger';
import {
	geminiContextCacheManager,
	type ResolvedExplicitCache,
} from './gemini-cache-manager';
import { isGeminiTempDeprecatedModel, resolveGeminiThinkingConfig } from '../reasoning-config';
import { isGoogleNonTextModel } from '../../../shared/utils/modelUtils';
import {
	buildGeminiResponseFormatConfig,
	isEmptyStructuredOutputResponse,
	isStructuredOutputRetryableError,
	structuredOutputFallbackCache,
} from '../structured-output';
import { isValidHttpUrl } from '../../../shared/utils/webSearchConfig';

import { generateUUID } from '../../../shared/utils/uuid';
const DEFAULT_GOOGLE_BASE_URL = 'https://generativelanguage.googleapis.com';

type GeminiCandidate = NonNullable<GeminiResponse['candidates']>[number];

/** Explicit 캐시 참조가 만료되었거나 거부(HTTP 400/404)된 오류인지 판별합니다. */
function isExplicitCacheRetryableError(err: unknown): boolean {
	if (!err || typeof err !== 'object') return false;
	const status = (err as { status?: number }).status;
	if (status === 400 || status === 404) return true;
	const msg = err instanceof Error ? err.message : String(err);
	return /HTTP (?:400|404)\b|status (?:400|404)\b|cachedContent|CachedContent/i.test(msg);
}

const GEMINI_SAFETY_BLOCK_REASONS = new Set<string>([
	'SAFETY',
	'RECITATION',
	'PROHIBITED_CONTENT',
	'BLOCKLIST',
	'SPII',
	'IMAGE_SAFETY',
]);

export class GoogleProvider implements ILLMProvider {
	readonly providerId: string;
	private apiKey: string;
	private readonly baseUrl: string;

	constructor(providerId: string, apiKey: string, baseUrl?: string) {
		this.providerId = providerId;
		this.apiKey = apiKey.trim();
		const trimmedBaseUrl = baseUrl?.trim();
		if (trimmedBaseUrl) {
			if (!isValidHttpUrl(trimmedBaseUrl)) {
				throw new Error('Google base URL must use http:// or https://.');
			}
			this.baseUrl = trimmedBaseUrl.replace(/\/+$/, '');
		} else {
			this.baseUrl = DEFAULT_GOOGLE_BASE_URL;
		}
	}

	async listModels(): Promise<string[]> {
		try {
			const MAX_PAGES = 5;
			const seen = new Set<string>();
			const apiModels: string[] = [];
			let pageToken: string | undefined;

			for (let page = 0; page < MAX_PAGES; page++) {
				const query = pageToken
					? `?pageSize=1000&pageToken=${encodeURIComponent(pageToken)}`
					: '?pageSize=1000';
				const res = await requestUrlWithAbort({
					url: `${this.baseUrl}/v1beta/models${query}`,
					method: 'GET',
					headers: {
						'x-goog-api-key': this.apiKey,
					},
				});
				const data = res.json as {
					models?: { name: string; supportedGenerationMethods?: string[] }[];
					nextPageToken?: string;
				};
				const list = Array.isArray(data?.models) ? data.models : [];
				for (const m of list) {
					const isEligible =
						(
							m.name.startsWith('models/gemini') &&
							(m.supportedGenerationMethods ?? []).includes('generateContent') &&
							!isGoogleNonTextModel(m.name.replace('models/', ''))
						) ||
						m.name.includes('embedding');
					if (!isEligible) continue;
					const id = m.name.replace('models/', '');
					if (!seen.has(id)) {
						seen.add(id);
						apiModels.push(id);
					}
				}
				if (typeof data?.nextPageToken === 'string' && data.nextPageToken.length > 0 && data.nextPageToken !== pageToken) {
					pageToken = data.nextPageToken;
					continue;
				}
				break;
			}

			return apiModels.length > 0 ? apiModels : GOOGLE_MODELS;
		} catch (error) {
			raiseApiError(error, 'Google');
		}
	}

	async chat(messages: ChatMessage[], options: ChatOptions, onChunk?: (chunk: string) => void): Promise<ChatResponse> {
		if (onChunk) {
			const { content, toolCalls, usage, finishReason, thoughtSignature } = await this.streamInternal(
				messages,
				options,
				onChunk,
				true,
			);

			return {
				content,
				usage,
				toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
				finishReason,
				...(thoughtSignature ? { thoughtSignature } : {}),
			};
		}

		const explicitCache = await this.tryResolveExplicitCache(options, messages, true, options.signal);
		let res;
		let activeExplicitCache = explicitCache ?? undefined;
		let activeOptions = options;
		let retriedCache = false;
		let retriedStructured = false;
		let pendingMarkStructuredUnsupported = false;

		while (true) {
			const req = this.buildRequest('generateContent', activeOptions, messages, true, activeExplicitCache);
			try {
				res = await withHttpRetry(
					async () => {
						const timeoutCtrl = IdleTimeoutController.forNonStreaming(
							options.signal,
							resolveNonStreamingTimeoutMs(options),
						);
						return await timeoutCtrl.run(() =>
							requestUrlWithAbort(
								{ url: req.url, method: 'POST', headers: req.headers, body: JSON.stringify(req.payload) },
								timeoutCtrl.signal,
							),
						);
					},
					{
						...options.retry,
						signal: options.signal,
						shouldRetry: (err) => {
							if (activeExplicitCache && !retriedCache && isExplicitCacheRetryableError(err)) {
								return false;
							}
							if (req.hasResponseFormat && !retriedStructured && isStructuredOutputRetryableError(err)) {
								return false;
							}
							return true;
						},
						label: 'Google chat',
					},
				);
				const data = res.json as GeminiResponse & { promptFeedback?: { blockReason?: string } };
				const candidate = data.candidates?.[0];
				const isPromptBlocked = Boolean(data.promptFeedback?.blockReason);
				if (!candidate) {
					if (req.hasResponseFormat && !retriedStructured && !isPromptBlocked) {
						debugLogger.logWarn(
							'llm',
							`Google structured output returned empty candidates (${activeOptions.model}); retrying without responseJsonSchema`,
						);
						activeOptions = { ...activeOptions, responseFormat: undefined };
						retriedStructured = true;
						pendingMarkStructuredUnsupported = true;
						continue;
					}
					throw new Error(`Google Gemini API returned an empty response. Response: ${res.text}`);
				}

				const { fullContent, toolCalls, thoughtSignature } = parseNonStreamingResponse(candidate);
				const isSafetyBlocked = GEMINI_SAFETY_BLOCK_REASONS.has(candidate.finishReason ?? '');
				if (
					req.hasResponseFormat &&
					!retriedStructured &&
					!isSafetyBlocked &&
					isEmptyStructuredOutputResponse({
						content: fullContent,
						toolCalls,
						finishReason: candidate.finishReason,
					})
				) {
					debugLogger.logWarn(
						'llm',
						`Google structured output returned empty content (${activeOptions.model}); retrying without responseJsonSchema`,
					);
					activeOptions = { ...activeOptions, responseFormat: undefined };
					retriedStructured = true;
					pendingMarkStructuredUnsupported = true;
					continue;
				}

				if (pendingMarkStructuredUnsupported) {
					structuredOutputFallbackCache.markUnsupported(this.providerId, activeOptions.model);
				}

				const usage = data.usageMetadata ? mapUsageMetadata(data.usageMetadata) : undefined;
				return {
					content: fullContent,
					usage,
					toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
					finishReason: candidate.finishReason || undefined,
					...(thoughtSignature ? { thoughtSignature } : {}),
				};
			} catch (err: unknown) {
				if (activeExplicitCache && !retriedCache && isExplicitCacheRetryableError(err)) {
					debugLogger.logWarn('llm', 'Gemini explicit cache rejected; retrying with standard request');
					geminiContextCacheManager.invalidate(activeExplicitCache.cacheHash);
					activeExplicitCache = undefined;
					retriedCache = true;
					continue;
				}
				if (req.hasResponseFormat && !retriedStructured && isStructuredOutputRetryableError(err)) {
					debugLogger.logWarn(
						'llm',
						`Google structured output rejected (${activeOptions.model}); retrying without responseJsonSchema`,
					);
					activeOptions = { ...activeOptions, responseFormat: undefined };
					retriedStructured = true;
					pendingMarkStructuredUnsupported = true;
					continue;
				}
				throw err;
			}
		}
	}

	async stream(
		messages: ChatMessage[],
		options: ChatOptions,
		onChunk: (chunk: string) => void,
	): Promise<{ usage?: TokenUsage; finishReason?: string; thoughtSignature?: string }> {
		const { usage, finishReason, thoughtSignature } = await this.streamInternal(messages, options, (text) => onChunk(text), true);
		return { usage, finishReason, ...(thoughtSignature ? { thoughtSignature } : {}) };
	}

	async embed(
		texts: string[],
		options: { model: string; signal?: AbortSignal; retry?: HttpRetryOptions },
	): Promise<number[][]> {
		if (texts.length === 0) return [];
		try {
			const modelName = options.model.startsWith('models/') ? options.model : `models/${options.model}`;
			const url = `${this.baseUrl}/v1beta/${modelName}:batchEmbedContents`;
			const BATCH_SIZE = 100;
			const allEmbeddings: number[][] = [];

			for (let i = 0; i < texts.length; i += BATCH_SIZE) {
				if (options.signal?.aborted) {
					throw createAbortError(options.signal.reason);
				}
				const slice = texts.slice(i, i + BATCH_SIZE);
				const requests = slice.map((text) => ({
					model: modelName,
					content: {
						parts: [{ text }],
					},
				}));

				const res = await withHttpRetry(
					() =>
						requestUrlWithAbort(
							{
								url,
								method: 'POST',
								headers: {
									'Content-Type': 'application/json',
									'x-goog-api-key': this.apiKey,
								},
								body: JSON.stringify({ requests }),
							},
							options.signal,
						),
					{
						...options.retry,
						signal: options.signal,
						label: 'Google embed',
					},
				);

				const data = res.json as { embeddings?: { values: number[] }[] };
				if (!data?.embeddings || !Array.isArray(data.embeddings)) {
					throw new Error(`Invalid response from Gemini embedding API: ${res.text || 'No embeddings'}`);
				}
				allEmbeddings.push(...data.embeddings.map((e) => e.values));
			}

			return allEmbeddings;
		} catch (error) {
			if (error instanceof Error && error.name === 'AbortError') {
				throw error;
			}
			throw new Error(`Google Gemini Embedding Error: ${error instanceof Error ? error.message : String(error)}`);
		}
	}

	// ─── Private ──────────────────────────────────────────────────────────

	private async tryResolveExplicitCache(
		options: ChatOptions,
		messages: ChatMessage[],
		includeTools: boolean,
		signal?: AbortSignal,
	): Promise<ResolvedExplicitCache | null> {
		if (!options.promptCaching?.enabled || !options.promptCaching.geminiExplicit) {
			return null;
		}
		const formattedContents = formatGeminiMessages(messages);
		const systemInstruction = getGeminiSystemInstruction(messages);
		const formattedTools = includeTools ? formatGeminiTools(options.tools) : undefined;
		return geminiContextCacheManager.getOrCreateCache({
			providerId: this.providerId,
			apiKey: this.apiKey,
			baseUrl: this.baseUrl,
			model: options.model,
			formattedContents,
			systemInstruction,
			formattedTools,
			ttlSeconds: options.promptCaching.geminiTtlSeconds,
			sessionKey: options.promptCaching.cacheKey,
			signal: signal ?? options.signal,
		});
	}

	private buildRequest(
		method: 'generateContent' | 'streamGenerateContent',
		options: ChatOptions,
		messages: ChatMessage[],
		includeTools: boolean,
		explicitCache?: ResolvedExplicitCache,
	): { url: string; headers: Record<string, string>; payload: Record<string, unknown>; hasResponseFormat: boolean } {
		const cleanModel = options.model.replace(/^models\//, '');
		const querySuffix = method === 'streamGenerateContent' ? '?alt=sse' : '';
		const url = `${this.baseUrl}/v1beta/models/${cleanModel}:${method}${querySuffix}`;

		const headers: Record<string, string> = {
			'Content-Type': 'application/json',
			'x-goog-api-key': this.apiKey,
		};

		const resolvedThinking = resolveGeminiThinkingConfig(options.model, options.reasoning, options.maxOutputTokens);
		const thinkingConfig = resolvedThinking
			? (() => {
				const { adjustedMaxOutputTokens: _omit, ...apiThinkingConfig } = resolvedThinking;
				return apiThinkingConfig;
			})()
			: undefined;
		const effectiveMaxOutputTokens = resolvedThinking?.adjustedMaxOutputTokens ?? options.maxOutputTokens;
		const responseFormatConfig = !structuredOutputFallbackCache.isUnsupported(this.providerId, options.model)
			? buildGeminiResponseFormatConfig(options.model, options.responseFormat)
			: undefined;
		// Gemini 3.5+ / 4+ 모델은 temperature가 deprecated/무시되거나 일부 변형에서 400이므로 생략
		const omitTemperature = isGeminiTempDeprecatedModel(options.model);
		const generationConfig: Record<string, unknown> = {
			...(omitTemperature ? {} : { temperature: options.temperature ?? 0.7 }),
			maxOutputTokens: effectiveMaxOutputTokens,
			...(options.stop?.length ? { stopSequences: options.stop } : {}),
			...(thinkingConfig ? { thinkingConfig } : {}),
			...(responseFormatConfig ?? {}),
		};

		if (explicitCache) {
			// Gemini REST API 제약: cachedContent 지정 시 systemInstruction 및 tools 중복 전송 시 HTTP 400 발생
			const payload: Record<string, unknown> = {
				cachedContent: explicitCache.cacheName,
				contents: explicitCache.tailContents,
				generationConfig,
			};
			return { url, headers, payload, hasResponseFormat: Boolean(responseFormatConfig) };
		}

		const formattedContents = formatGeminiMessages(messages);
		const systemInstruction = getGeminiSystemInstruction(messages);

		const payload: Record<string, unknown> = {
			contents: formattedContents,
			generationConfig,
		};

		if (systemInstruction) {
			payload.systemInstruction = systemInstruction;
		}

		if (includeTools) {
			const formattedTools = formatGeminiTools(options.tools);
			if (formattedTools) {
				payload.tools = formattedTools;
			}
		}

		return { url, headers, payload, hasResponseFormat: Boolean(responseFormatConfig) };
	}

	private async streamInternal(
		messages: ChatMessage[],
		options: ChatOptions,
		onChunk?: (text: string) => void,
		includeTools = true,
	): Promise<{ content: string; toolCalls: ToolCall[]; usage?: TokenUsage; finishReason?: string; thoughtSignature?: string }> {
		const explicitCache = await this.tryResolveExplicitCache(options, messages, includeTools, options.signal);
		let activeExplicitCache = explicitCache ?? undefined;
		let activeOptions = options;
		let retriedCache = false;
		let retriedStructured = false;
		let pendingMarkStructuredUnsupported = false;

		while (true) {
			const hadResponseFormat = Boolean(
				!structuredOutputFallbackCache.isUnsupported(this.providerId, activeOptions.model) &&
				buildGeminiResponseFormatConfig(activeOptions.model, activeOptions.responseFormat),
			);
			try {
				const streamResult = await this.executeStreamAttempt(
					messages,
					activeOptions,
					onChunk,
					includeTools,
					activeExplicitCache,
					() => ({
						excludeCache: Boolean(activeExplicitCache && !retriedCache),
						excludeStructured: Boolean(hadResponseFormat && !retriedStructured),
					}),
				);
				if (pendingMarkStructuredUnsupported) {
					structuredOutputFallbackCache.markUnsupported(this.providerId, activeOptions.model);
				}
				return streamResult;
			} catch (err: unknown) {
				if (activeExplicitCache && !retriedCache && isExplicitCacheRetryableError(err)) {
					debugLogger.logWarn('llm', 'Gemini explicit cache stream rejected; retrying with standard request');
					geminiContextCacheManager.invalidate(activeExplicitCache.cacheHash);
					activeExplicitCache = undefined;
					retriedCache = true;
					continue;
				}
				if (hadResponseFormat && !retriedStructured && isStructuredOutputRetryableError(err)) {
					debugLogger.logWarn(
						'llm',
						`Google streaming structured output rejected (${activeOptions.model}); retrying without responseJsonSchema`,
					);
					activeOptions = { ...activeOptions, responseFormat: undefined };
					retriedStructured = true;
					pendingMarkStructuredUnsupported = true;
					continue;
				}
				throw err;
			}
		}
	}

	private async executeStreamAttempt(
		messages: ChatMessage[],
		options: ChatOptions,
		onChunk: ((text: string) => void) | undefined,
		includeTools: boolean,
		explicitCache: ResolvedExplicitCache | undefined,
		getSkipFlags: () => { excludeCache: boolean; excludeStructured: boolean },
	): Promise<{ content: string; toolCalls: ToolCall[]; usage?: TokenUsage; finishReason?: string; thoughtSignature?: string }> {
		const { url, headers, payload } = this.buildRequest('streamGenerateContent', options, messages, includeTools, explicitCache);

		const acquisition = await withHttpRetry(
			async () => {
				const timeoutCtrl = new IdleTimeoutController(
					options.signal,
					options.ttftTimeoutMs,
					options.interTokenTimeoutMs,
				);
				try {
					let response: Response;
					try {
						response = await window.fetch(url, {
							method: 'POST',
							headers,
							body: JSON.stringify(payload),
							signal: timeoutCtrl.signal,
						});
					} catch (err: unknown) {
						if (isMobileStreamingCorsFallbackError(err)) {
							debugLogger.logWarn('llm', `Google streaming fetch blocked on mobile, falling back to requestUrl: ${err.message}`);
							timeoutCtrl.switchToNonStreamingFallback();
							const fallback = this.buildRequest('generateContent', options, messages, includeTools, explicitCache);
							const res = await requestUrlWithAbort(
								{
									url: fallback.url,
									method: 'POST',
									headers: fallback.headers,
									body: JSON.stringify(fallback.payload),
								},
								timeoutCtrl.signal,
							);
							const data = res.json as GeminiResponse;
							const candidate = data.candidates?.[0];
							if (!candidate) {
								throw new Error(`Google Gemini API returned an empty response. Response: ${res.text}`);
							}
							const parsed = parseNonStreamingResponse(candidate);
							const fallbackUsage = data.usageMetadata ? mapUsageMetadata(data.usageMetadata) : undefined;
							timeoutCtrl.cleanup();
							return {
								kind: 'fallback' as const,
								result: {
									content: parsed.fullContent,
									toolCalls: parsed.toolCalls,
									usage: fallbackUsage,
									finishReason: candidate.finishReason || undefined,
									...(parsed.thoughtSignature ? { thoughtSignature: parsed.thoughtSignature } : {}),
								},
							};
						}
						throw err;
					}

					if (!response.ok) {
						const errText = await response.text();
						throw createHttpStatusError(
							`Google Gemini Error (HTTP ${response.status}): ${errText}`,
							response.status,
							response.headers,
						);
					}

					return { kind: 'stream' as const, response, timeoutCtrl };
				} catch (err: unknown) {
					const mappedErr = timeoutCtrl.unwrapAbortError(err);
					timeoutCtrl.cleanup();
					throw mappedErr;
				}
			},
			{
				...options.retry,
				signal: options.signal,
				shouldRetry: (err) => {
					const flags = getSkipFlags();
					if (flags.excludeCache && isExplicitCacheRetryableError(err)) {
						return false;
					}
					if (flags.excludeStructured && isStructuredOutputRetryableError(err)) {
						return false;
					}
					return true;
				},
				label: 'Google stream',
			},
		);

		if (acquisition.kind === 'fallback') {
			if (acquisition.result.content) {
				onChunk?.(acquisition.result.content);
			}
			return acquisition.result;
		}

		const { response, timeoutCtrl } = acquisition;
		let fullContent = '';
		let isThinking = false;
		const accumulatedToolCalls: ToolCall[] = [];
		let lastNonToolThoughtSignature: string | undefined;
		let usage: TokenUsage | undefined;
		let finishReason: string | undefined;

		try {
			await readGeminiStreamChunks(response, timeoutCtrl.signal, (chunk) => {
				timeoutCtrl.onChunkReceived();
				const candidate = chunk.candidates?.[0];
				if (candidate) {
					if (candidate.finishReason) {
						finishReason = candidate.finishReason;
					}
					const parts = candidate.content?.parts;
					if (parts) {
						for (const part of parts) {
							if (part.text) {
								if (part.thought) {
									if (!isThinking) {
										isThinking = true;
										const openTag = '<think>\n';
										fullContent += openTag;
										onChunk?.(openTag);
									}
								} else if (isThinking) {
									isThinking = false;
									const closeTag = '\n</think>\n';
									fullContent += closeTag;
									onChunk?.(closeTag);
								}
								fullContent += part.text;
								onChunk?.(part.text);
							}
							if (part.functionCall) {
								if (isThinking) {
									isThinking = false;
									const closeTag = '\n</think>\n';
									fullContent += closeTag;
									onChunk?.(closeTag);
								}
								accumulatedToolCalls.push({
									id: part.functionCall.id || generateUUID(),
									name: part.functionCall.name,
									arguments: part.functionCall.args || {},
									thoughtSignature: part.thoughtSignature,
								});
							} else if (part.thoughtSignature) {
								// 스트리밍 마지막 청크는 빈 text("")와 함께 thoughtSignature만 올 수 있으므로 part.text 블록 밖에서 수집
								lastNonToolThoughtSignature = part.thoughtSignature;
							}
						}
					}
				}
				if (chunk.usageMetadata) {
					const mapped = mapUsageMetadata(chunk.usageMetadata);
					const prevCacheRead = usage?.cacheReadTokens ?? 0;
					const nextCacheRead = Math.max(prevCacheRead, mapped.cacheReadTokens ?? 0);
					usage = {
						...mapped,
						...(nextCacheRead > 0 ? { cacheReadTokens: nextCacheRead } : {}),
					};
				}
			});
		} catch (err: unknown) {
			throw timeoutCtrl.unwrapAbortError(err);
		} finally {
			timeoutCtrl.cleanup();
		}

		if (isThinking) {
			isThinking = false;
			const closeTag = '\n</think>\n';
			fullContent += closeTag;
			onChunk?.(closeTag);
		}

		return {
			content: fullContent,
			toolCalls: accumulatedToolCalls,
			usage,
			finishReason,
			...(lastNonToolThoughtSignature ? { thoughtSignature: lastNonToolThoughtSignature } : {}),
		};
	}
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

function parseNonStreamingResponse(candidate: GeminiCandidate): {
	fullContent: string;
	toolCalls: ToolCall[];
	thoughtSignature?: string;
} {
	let fullContent = '';
	let isThinking = false;
	const toolCalls: ToolCall[] = [];
	let lastNonToolThoughtSignature: string | undefined;
	const parts = candidate?.content?.parts;

	if (parts) {
		for (const part of parts) {
			if (part.text) {
				if (part.thought) {
					if (!isThinking) {
						isThinking = true;
						fullContent += '<think>\n';
					}
				} else if (isThinking) {
					isThinking = false;
					fullContent += '\n</think>\n';
				}
				fullContent += part.text;
			}
			if (part.functionCall) {
				if (isThinking) {
					isThinking = false;
					fullContent += '\n</think>\n';
				}
				toolCalls.push({
					id: part.functionCall.id || generateUUID(),
					name: part.functionCall.name,
					arguments: part.functionCall.args || {},
					thoughtSignature: part.thoughtSignature,
				});
			} else if (part.thoughtSignature) {
				lastNonToolThoughtSignature = part.thoughtSignature;
			}
		}
	}

	if (isThinking) {
		fullContent += '\n</think>\n';
	}

	return {
		fullContent,
		toolCalls,
		...(lastNonToolThoughtSignature ? { thoughtSignature: lastNonToolThoughtSignature } : {}),
	};
}
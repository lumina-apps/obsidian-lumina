/**
 * anthropic.provider.ts
 * Anthropic Claude API 프로바이더
 */
import type {
	AnthropicContentBlock,
	AnthropicThinkingBlock,
	ChatMessage,
	ChatOptions,
	ChatResponse,
	HttpRetryOptions,
	ILLMProvider,
	TokenUsage,
	ToolCall,
} from '../../../shared/types/llm.types';
import { t } from '../../../shared/locales/helpers';
import {
	extractSystemContent,
	raiseApiError,
	readStreamLines,
	requestUrlWithAbort,
	IdleTimeoutController,
	isMobileStreamingCorsFallbackError,
	resolveNonStreamingTimeoutMs,
} from '../provider-helpers';
import { createHttpStatusError, withHttpRetry } from '../retry-helper';
import { debugLogger } from '../../../shared/debugLogger';
import { ANTHROPIC_MODELS } from './anthropic.types';
import type { AnthropicResponse } from './anthropic.types';
import {
	applyAnthropicMessageCacheBreakpoints,
	formatAnthropicMessages,
	formatAnthropicSystem,
	formatAnthropicTools,
} from './anthropic-message-formatter';
import { AnthropicStreamAccumulator, parseAnthropicNonStreamResponse } from './anthropic-stream-parser';
import { isAnthropicAdaptiveOnlyModel, resolveAnthropicThinking } from '../reasoning-config';
import { extractRejectedParam, rejectedParamCache } from '../param-rejection';
import {
	buildAnthropicOutputFormat,
	isEmptyStructuredOutputResponse,
	isStructuredOutputRetryableError,
	structuredOutputFallbackCache,
} from '../structured-output';
import { isValidHttpUrl } from '../../../shared/utils/webSearchConfig';

const DEFAULT_ANTHROPIC_BASE_URL = 'https://api.anthropic.com';

export class AnthropicProvider implements ILLMProvider {
	readonly providerId: string;
	private apiKey: string;
	private readonly baseUrl: string;

	constructor(providerId: string, apiKey: string, baseUrl?: string) {
		this.providerId = providerId;
		this.apiKey = apiKey.trim();
		const trimmedBaseUrl = baseUrl?.trim();
		if (trimmedBaseUrl) {
			if (!isValidHttpUrl(trimmedBaseUrl)) {
				throw new Error('Anthropic base URL must use http:// or https://.');
			}
			this.baseUrl = trimmedBaseUrl.replace(/\/+$/, '');
		} else {
			this.baseUrl = DEFAULT_ANTHROPIC_BASE_URL;
		}
	}

	async listModels(): Promise<string[]> {
		try {
			const MAX_PAGES = 5;
			const seen = new Set<string>();
			const apiModels: string[] = [];
			let afterId: string | undefined;

			for (let page = 0; page < MAX_PAGES; page++) {
				const query = afterId
					? `?limit=1000&after_id=${encodeURIComponent(afterId)}`
					: '?limit=1000';
				const res = await requestUrlWithAbort({
					url: `${this.baseUrl}/v1/models${query}`,
					method: 'GET',
					headers: {
						'x-api-key': this.apiKey,
						'anthropic-version': '2023-06-01',
					},
				});
				const data = res.json as {
					data?: { id: string; type?: string }[];
					has_more?: boolean;
					last_id?: string;
				};
				const pageModels = Array.isArray(data?.data) ? data.data : [];
				for (const m of pageModels) {
					if (m?.id && m.id.startsWith('claude-') && !seen.has(m.id)) {
						seen.add(m.id);
						apiModels.push(m.id);
					}
				}
				if (data?.has_more === true && typeof data.last_id === 'string' && data.last_id.length > 0 && data.last_id !== afterId) {
					afterId = data.last_id;
					continue;
				}
				break;
			}

			return apiModels.length > 0 ? apiModels : [...ANTHROPIC_MODELS];
		} catch (error) {
			raiseApiError(error, 'Anthropic');
		}
	}

	/** temperature 등 거부된 선택 파라미터를 기록하고 재시도 가능 여부를 반환합니다. */
	private tryAdaptRejectedParam(err: unknown, options: ChatOptions): boolean {
		const param = extractRejectedParam(err);
		if (param !== 'temperature' && param !== 'top_p') return false;
		if (!rejectedParamCache.add(this.providerId, options.model, param)) return false;
		debugLogger.logWarn('llm', `Anthropic rejected '${param}' (${options.model}); retrying without it`);
		return true;
	}

	async chat(messages: ChatMessage[], options: ChatOptions, onChunk?: (chunk: string) => void): Promise<ChatResponse> {
		try {
			return await this.chatOnce(messages, options, onChunk);
		} catch (err: unknown) {
			if (this.tryAdaptRejectedParam(err, options)) {
				return await this.chatOnce(messages, options, onChunk);
			}
			throw err;
		}
	}

	private async chatOnce(messages: ChatMessage[], options: ChatOptions, onChunk?: (chunk: string) => void): Promise<ChatResponse> {
		if (onChunk) {
			const { fullContent, toolCalls, thinkingBlocks, anthropicContentBlocks, usage, finishReason } = await this.streamInternal(messages, options, onChunk);

			return {
				content: fullContent,
				usage,
				toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
				...(thinkingBlocks ? { thinkingBlocks } : {}),
				...(anthropicContentBlocks ? { anthropicContentBlocks } : {}),
				finishReason,
			};
		}

		// Non-streaming
		const url = `${this.baseUrl}/v1/messages`;
		const headers = this.buildHeaders();
		const payload = this.buildPayload(options, messages, false);
		const hasStructuredOutput = Boolean(
			payload.output_config &&
			typeof payload.output_config === 'object' &&
			'format' in (payload.output_config as Record<string, unknown>),
		);

		const runNonStreamingAttempt = async (reqPayload: Record<string, unknown>, allowStructuredSkip: boolean) => {
			return await withHttpRetry(
				async () => {
					const timeoutCtrl = IdleTimeoutController.forNonStreaming(
						options.signal,
						resolveNonStreamingTimeoutMs(options),
					);
					return await timeoutCtrl.run(() =>
						requestUrlWithAbort(
							{
								url,
								method: 'POST',
								headers,
								body: JSON.stringify(reqPayload),
							},
							timeoutCtrl.signal,
						),
					);
				},
				{
					...options.retry,
					signal: options.signal,
					shouldRetry: allowStructuredSkip
						? (err) => !isStructuredOutputRetryableError(err)
						: undefined,
					label: 'Anthropic chat',
				},
			);
		};

		let res;
		let retriedStructured = false;
		try {
			res = await runNonStreamingAttempt(payload, hasStructuredOutput);
		} catch (err: unknown) {
			if (hasStructuredOutput && isStructuredOutputRetryableError(err)) {
				debugLogger.logWarn(
					'llm',
					`Anthropic structured output rejected (${options.model}); retrying without output_config.format`,
				);
				const fallbackPayload = this.buildPayload({ ...options, responseFormat: undefined }, messages, false);
				res = await runNonStreamingAttempt(fallbackPayload, false);
				structuredOutputFallbackCache.markUnsupported(this.providerId, options.model);
				retriedStructured = true;
			} else {
				throw err;
			}
		}

		let data = res.json as AnthropicResponse;
		let parsed = parseAnthropicNonStreamResponse(res.text, data);

		// Claude 5.5+ 스키마 강제 실패(schema_enforcement_failed): 응답·도구 호출을 신뢰할 수 없으므로 폐기
		if (parsed.finishReason === 'schema_enforcement_failed') {
			if (hasStructuredOutput && !retriedStructured) {
				debugLogger.logWarn(
					'llm',
					`Anthropic schema enforcement failed (${options.model}); retrying once without output_config.format`,
				);
				// 모델 미지원이 아닌 단발성 강제 실패이므로 structuredOutputFallbackCache에 기록하지 않음
				const fallbackPayload = this.buildPayload({ ...options, responseFormat: undefined }, messages, false);
				res = await runNonStreamingAttempt(fallbackPayload, false);
				data = res.json as AnthropicResponse;
				parsed = parseAnthropicNonStreamResponse(res.text, data);
				retriedStructured = true;
			}
			if (parsed.finishReason === 'schema_enforcement_failed') {
				throw new Error(`Anthropic schema enforcement failed for model ${options.model}.`);
			}
		}

		if (
			hasStructuredOutput &&
			!retriedStructured &&
			parsed.finishReason !== 'refusal' &&
			isEmptyStructuredOutputResponse({
				content: parsed.fullContent,
				toolCalls: parsed.toolCalls,
				finishReason: parsed.finishReason,
			})
		) {
			debugLogger.logWarn(
				'llm',
				`Anthropic structured output returned empty content (${options.model}); retrying without output_config.format`,
			);
			const fallbackPayload = this.buildPayload({ ...options, responseFormat: undefined }, messages, false);
			res = await runNonStreamingAttempt(fallbackPayload, false);
			data = res.json as AnthropicResponse;
			parsed = parseAnthropicNonStreamResponse(res.text, data);
			if (
				parsed.finishReason === 'refusal' ||
				!isEmptyStructuredOutputResponse({
					content: parsed.fullContent,
					toolCalls: parsed.toolCalls,
					finishReason: parsed.finishReason,
				})
			) {
				structuredOutputFallbackCache.markUnsupported(this.providerId, options.model);
			}
		}

		const { fullContent, toolCalls, thinkingBlocks, anthropicContentBlocks, usage, finishReason } = parsed;

		return {
			content: fullContent,
			usage,
			toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
			...(thinkingBlocks ? { thinkingBlocks } : {}),
			...(anthropicContentBlocks ? { anthropicContentBlocks } : {}),
			finishReason,
		};
	}

	async stream(
		messages: ChatMessage[],
		options: ChatOptions,
		onChunk: (chunk: string) => void,
	): Promise<{ usage?: TokenUsage; finishReason?: string }> {
		try {
			const { usage, finishReason } = await this.streamInternal(messages, options, onChunk);
			return { usage, finishReason };
		} catch (err: unknown) {
			if (!this.tryAdaptRejectedParam(err, options)) throw err;
			const { usage, finishReason } = await this.streamInternal(messages, options, onChunk);
			return { usage, finishReason };
		}
	}

	async embed(_texts: string[], _options: { model: string; signal?: AbortSignal; retry?: HttpRetryOptions }): Promise<number[][]> {
		throw new Error(t('settings.providerErrors.anthropicNoEmbed'));
	}

	// ─── Private ──────────────────────────────────────────────────────────

	private buildHeaders(): Record<string, string> {
		return {
			'content-type': 'application/json',
			'x-api-key': this.apiKey,
			'anthropic-version': '2023-06-01',
		};
	}

	private buildPayload(
		options: ChatOptions,
		messages: ChatMessage[],
		stream: boolean,
	): Record<string, unknown> {
		const enableCaching = Boolean(options.promptCaching?.enabled);
		const system = extractSystemContent(messages);
		const formattedMessages = formatAnthropicMessages(messages);
		const finalMessages = enableCaching
			? applyAnthropicMessageCacheBreakpoints(formattedMessages)
			: formattedMessages;
		const formattedTools = formatAnthropicTools(options.tools, enableCaching);
		const requestedMaxTokens = options.maxOutputTokens ?? 4096;
		const resolvedThinking = resolveAnthropicThinking(options.model, options.reasoning, requestedMaxTokens);

		const payload: Record<string, unknown> = {
			model: options.model,
			messages: finalMessages,
			max_tokens: resolvedThinking?.adjustedMaxTokens ?? requestedMaxTokens,
			tools: formattedTools,
			stream,
		};

		// Claude 4.7+ / 5+ / Fable / Mythos 모델 또는 thinking 활성 시 temperature 전송하면 HTTP 400 발생하므로 생략
		const isTempDeprecated = isAnthropicAdaptiveOnlyModel(options.model);
		if (!resolvedThinking?.omitTemperature && !isTempDeprecated && !rejectedParamCache.has(this.providerId, options.model, 'temperature')) {
			payload.temperature = options.temperature ?? 0.7;
		}

		if (resolvedThinking) {
			payload.thinking = resolvedThinking.thinking;
			if (resolvedThinking.outputConfig) {
				payload.output_config = resolvedThinking.outputConfig;
			}
		}

		// Structured Outputs (GA output_config.format): 기존 output_config.effort를 보존하며 병합
		const anthropicFormat = !structuredOutputFallbackCache.isUnsupported(this.providerId, options.model)
			? buildAnthropicOutputFormat(options.model, options.responseFormat)
			: undefined;
		if (anthropicFormat) {
			const existingOutputConfig =
				payload.output_config && typeof payload.output_config === 'object'
					? (payload.output_config as Record<string, unknown>)
					: {};
			payload.output_config = {
				...existingOutputConfig,
				format: anthropicFormat,
			};
		}

		if (options.stop && options.stop.length > 0) {
			payload.stop_sequences = options.stop;
		}

		if (system) {
			payload.system = formatAnthropicSystem(system, enableCaching);
		}

		return payload;
	}

	private async acquireStreamResponse(
		url: string,
		headers: Record<string, string>,
		messages: ChatMessage[],
		options: ChatOptions,
		payload: Record<string, unknown>,
		allowStructuredSkip: boolean,
	): Promise<
		| { kind: 'stream'; response: Response; timeoutCtrl: IdleTimeoutController }
		| {
			kind: 'fallback';
			parsed: {
				fullContent: string;
				toolCalls: ToolCall[];
				thinkingBlocks?: AnthropicThinkingBlock[];
				anthropicContentBlocks?: AnthropicContentBlock[];
				usage?: TokenUsage;
				finishReason?: string;
			};
		}
	> {
		return await withHttpRetry(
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
							debugLogger.logWarn('llm', `Anthropic streaming fetch blocked on mobile, falling back to requestUrl: ${err.message}`);
							timeoutCtrl.switchToNonStreamingFallback();
							const nonStreamPayload = this.buildPayload(options, messages, false);
							const res = await requestUrlWithAbort(
								{
									url,
									method: 'POST',
									headers: this.buildHeaders(),
									body: JSON.stringify(nonStreamPayload),
								},
								timeoutCtrl.signal,
							);
							const data = res.json as AnthropicResponse;
							const parsed = parseAnthropicNonStreamResponse(res.text, data);
							timeoutCtrl.cleanup();
							return { kind: 'fallback' as const, parsed };
						}
						throw err;
					}

					if (!response.ok) {
						const errText = await response.text();
						throw createHttpStatusError(
							`Anthropic Error (HTTP ${response.status}): ${errText}`,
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
				shouldRetry: allowStructuredSkip
					? (err) => !isStructuredOutputRetryableError(err)
					: undefined,
				label: 'Anthropic stream',
			},
		);
	}

	private async streamInternal(
		messages: ChatMessage[],
		options: ChatOptions,
		onChunk?: (chunk: string) => void,
	): Promise<{
		fullContent: string;
		toolCalls: ToolCall[];
		thinkingBlocks?: AnthropicThinkingBlock[];
		anthropicContentBlocks?: AnthropicContentBlock[];
		usage?: TokenUsage;
		finishReason?: string;
	}> {
		const url = `${this.baseUrl}/v1/messages`;
		// 모바일 WebView 등 브라우저 fetch 환경에서 Anthropic CORS 허용 헤더 포함
		const headers: Record<string, string> = {
			...this.buildHeaders(),
			'anthropic-dangerous-direct-browser-access': 'true',
		};
		const payload = this.buildPayload(options, messages, true);
		const hasStructuredOutput = Boolean(
			payload.output_config &&
			typeof payload.output_config === 'object' &&
			'format' in (payload.output_config as Record<string, unknown>),
		);

		let usedStructuredFallback = false;
		let acquisition: Awaited<ReturnType<AnthropicProvider['acquireStreamResponse']>>;
		try {
			acquisition = await this.acquireStreamResponse(
				url,
				headers,
				messages,
				options,
				payload,
				hasStructuredOutput,
			);
		} catch (err: unknown) {
			if (hasStructuredOutput && isStructuredOutputRetryableError(err)) {
				debugLogger.logWarn(
					'llm',
					`Anthropic streaming structured output rejected (${options.model}); retrying without output_config.format`,
				);
				const fallbackOptions = { ...options, responseFormat: undefined };
				const fallbackPayload = this.buildPayload(fallbackOptions, messages, true);
				acquisition = await this.acquireStreamResponse(
					url,
					headers,
					messages,
					fallbackOptions,
					fallbackPayload,
					false,
				);
				usedStructuredFallback = true;
			} else {
				throw err;
			}
		}

		if (usedStructuredFallback) {
			structuredOutputFallbackCache.markUnsupported(this.providerId, options.model);
		}

		if (acquisition.kind === 'fallback') {
			if (acquisition.parsed.finishReason === 'schema_enforcement_failed') {
				debugLogger.logWarn(
					'llm',
					`Anthropic schema enforcement failed (${options.model}); discarding unverified tool calls`,
				);
				if (acquisition.parsed.fullContent) {
					onChunk?.(acquisition.parsed.fullContent);
				}
				return { ...acquisition.parsed, toolCalls: [] };
			}
			if (acquisition.parsed.fullContent) {
				onChunk?.(acquisition.parsed.fullContent);
			}
			return acquisition.parsed;
		}

		const { response, timeoutCtrl } = acquisition;
		const accumulator = new AnthropicStreamAccumulator(onChunk);

		try {
			await readStreamLines(response, timeoutCtrl.signal, (line) => {
				timeoutCtrl.onChunkReceived();
				accumulator.processLine(line);
			});
		} catch (err: unknown) {
			throw timeoutCtrl.unwrapAbortError(err);
		} finally {
			timeoutCtrl.cleanup();
		}

		const result = accumulator.getResult();
		if (result.finishReason === 'schema_enforcement_failed') {
			debugLogger.logWarn(
				'llm',
				`Anthropic streaming schema enforcement failed (${options.model}); discarding unverified tool calls`,
			);
			return { ...result, toolCalls: [] };
		}
		return result;
	}
}
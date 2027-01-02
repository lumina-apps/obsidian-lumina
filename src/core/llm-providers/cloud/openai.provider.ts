import type {
	ChatMessage,
	ChatOptions,
	ChatResponse,
	TokenUsage,
} from '../../../shared/types/llm.types';
import { debugLogger } from '../../../shared/debugLogger';
import {
	IdleTimeoutController,
	isStreamingCorsFallbackError,
	raiseApiError,
	readStreamLines,
	requestUrlWithAbort,
	resolveNonStreamingTimeoutMs,
} from '../provider-helpers';
import { createHttpStatusError, withHttpRetry } from '../retry-helper';
import { BaseOpenAIProvider } from '../baseOpenAI.provider';
import { extractRejectedParam, isDroppableParam, rejectedParamCache } from '../param-rejection';
import {
	isOpenAIReasoningParamStyleModel,
	resolveOpenAIReasoningEffort,
	shouldUseOpenAIResponsesApi,
} from '../reasoning-config';
import {
	isEmptyStructuredOutputResponse,
	isStructuredOutputRetryableError,
	structuredOutputFallbackCache,
} from '../structured-output';
import {
	buildOpenAIResponsesTextFormat,
	formatOpenAIResponsesInput,
	formatOpenAIResponsesTools,
} from './openai-responses-formatter';
import {
	OpenAIResponsesStreamAccumulator,
	parseOpenAIResponsesNonStream,
	type OpenAIResponsesParsedResult,
	type OpenAIResponsesRawResponse,
} from './openai-responses-stream';

export class OpenAIProvider extends BaseOpenAIProvider {
	readonly providerId: string;
	protected readonly type = 'OpenAI';
	protected readonly baseUrl = 'https://api.openai.com';

	/** reasoning_effort: 'max'가 거부된 모델 캐시 ('max' → 'xhigh' 단계 하향) */
	private static readonly downgradedMaxEffortModels = new Set<string>();

	/** 테스트용 'max' → 'xhigh' 하향 캐시 초기화 */
	static clearDowngradedEffortCache(): void {
		OpenAIProvider.downgradedMaxEffortModels.clear();
	}

	constructor(providerId: string, apiKey: string) {
		super(apiKey?.trim() ?? '');
		this.providerId = providerId;
		this.enableReasoning = true;
	}

	/** OpenAI 공식 API Structured Outputs 지원 식별자 반환 */
	protected override getStructuredOutputProvider(): 'openai' {
		return 'openai';
	}

	/** OpenAI 공식 API는 max_tokens가 deprecated이므로 항상 max_completion_tokens를 사용합니다. */
	protected override getDefaultMaxTokensParamName(): 'max_completion_tokens' {
		return 'max_completion_tokens';
	}

	/** OpenAI 추론 모델(o1/o3/gpt-5+/gpt-6+)은 system 대신 developer role 표준을 사용합니다. */
	protected override getSystemMessageRole(options: ChatOptions): 'system' | 'developer' {
		return isOpenAIReasoningParamStyleModel(options.model) ? 'developer' : 'system';
	}

	override async chat(
		messages: ChatMessage[],
		options: ChatOptions,
		onChunk?: (chunk: string) => void,
	): Promise<ChatResponse> {
		if (!shouldUseOpenAIResponsesApi(options.model)) {
			return await super.chat(messages, options, onChunk);
		}
		try {
			return await this.chatViaResponsesOnce(messages, options, onChunk);
		} catch (err: unknown) {
			if (this.tryAdaptResponsesRejectedParam(err, options)) {
				return await this.chatViaResponsesOnce(messages, options, onChunk);
			}
			throw err;
		}
	}

	override async stream(
		messages: ChatMessage[],
		options: ChatOptions,
		onChunk: (chunk: string) => void,
	): Promise<{ usage?: TokenUsage; finishReason?: string }> {
		if (!shouldUseOpenAIResponsesApi(options.model)) {
			return await super.stream(messages, options, onChunk);
		}
		try {
			const res = await this.streamViaResponsesOnce(messages, options, onChunk, false);
			return { usage: res.usage, finishReason: res.finishReason };
		} catch (err: unknown) {
			if (this.tryAdaptResponsesRejectedParam(err, options)) {
				const res = await this.streamViaResponsesOnce(messages, options, onChunk, false);
				return { usage: res.usage, finishReason: res.finishReason };
			}
			throw err;
		}
	}

	/** 'max' → 'xhigh' 하향 캐시를 반영한 실효 reasoning effort 값을 반환합니다. */
	private resolveEffectiveReasoningEffort(
		options: ChatOptions,
		apiMode: 'chat_completions' | 'responses',
	) {
		const resolved = resolveOpenAIReasoningEffort(options.model, options.reasoning, apiMode);
		if (
			resolved === 'max' &&
			OpenAIProvider.downgradedMaxEffortModels.has(`${this.providerId}::${options.model}`)
		) {
			return 'xhigh' as const;
		}
		return resolved;
	}

	/**
	 * Chat Completions: reasoning_effort: 'max' 거부 400 오류 발생 시
	 * 'xhigh'로 1단계 하향 재시도 및 모델별 캐시를 기록합니다.
	 */
	protected override tryAdaptRejectedParam(err: unknown, options: ChatOptions): boolean {
		const param = extractRejectedParam(err);
		if (param === 'reasoning_effort') {
			const cacheKey = `${this.providerId}::${options.model}`;
			const rawEffort = resolveOpenAIReasoningEffort(options.model, options.reasoning, 'chat_completions');
			if (rawEffort === 'max' && !OpenAIProvider.downgradedMaxEffortModels.has(cacheKey)) {
				OpenAIProvider.downgradedMaxEffortModels.add(cacheKey);
				debugLogger.logWarn(
					'llm',
					`OpenAI rejected reasoning_effort='max' (${options.model}); retrying with 'xhigh'`,
				);
				return true;
			}
		}
		return super.tryAdaptRejectedParam(err, options);
	}

	/** Responses API 거부 파라미터(reasoning.summary, reasoning.effort max 등)를 감지해 캐시하고 재시도 가능 여부를 반환합니다. */
	private tryAdaptResponsesRejectedParam(err: unknown, options: ChatOptions): boolean {
		const msg = err instanceof Error ? err.message : String(err);
		const is400 = /\b400\b|invalid_request|unsupported|not supported/i.test(msg);
		if (!is400) return false;

		if (
			/reasoning[._]summary|reasoning summaries|organization must be verified/i.test(msg) &&
			rejectedParamCache.add(this.providerId, options.model, 'reasoning.summary')
		) {
			debugLogger.logWarn(
				'llm',
				`OpenAI Responses rejected 'reasoning.summary' (${options.model}); retrying without summary`,
			);
			return true;
		}

		const param = extractRejectedParam(err);
		if (param === 'reasoning_effort' || param === 'reasoning.effort' || param === 'effort') {
			const cacheKey = `${this.providerId}::${options.model}`;
			const rawEffort = resolveOpenAIReasoningEffort(options.model, options.reasoning, 'responses');
			if (rawEffort === 'max' && !OpenAIProvider.downgradedMaxEffortModels.has(cacheKey)) {
				OpenAIProvider.downgradedMaxEffortModels.add(cacheKey);
				debugLogger.logWarn(
					'llm',
					`OpenAI Responses rejected reasoning.effort='max' (${options.model}); retrying with 'xhigh'`,
				);
				return true;
			}
			if (rejectedParamCache.add(this.providerId, options.model, 'reasoning_effort')) {
				debugLogger.logWarn(
					'llm',
					`OpenAI Responses rejected 'reasoning.effort' (${options.model}); retrying without it`,
				);
				return true;
			}
		}

		if (param && isDroppableParam(param) && rejectedParamCache.add(this.providerId, options.model, param)) {
			debugLogger.logWarn('llm', `OpenAI Responses rejected '${param}' (${options.model}); retrying without it`);
			return true;
		}
		return false;
	}

	/** OpenAI 공식 API 프롬프트 캐시 키 및 추론 강도(reasoning_effort)를 주입합니다. */
	protected override buildPayload(
		options: ChatOptions,
		messages: ChatMessage[],
		stream: boolean,
	): Record<string, unknown> {
		const payload = super.buildPayload(options, messages, stream);
		if (options.promptCaching?.enabled && options.promptCaching.cacheKey) {
			payload.prompt_cache_key = options.promptCaching.cacheKey;
		}
		const reasoningEffort = this.resolveEffectiveReasoningEffort(options, 'chat_completions');
		if (reasoningEffort) {
			payload.reasoning_effort = reasoningEffort;
		}
		return this.finalizePayload(payload, options);
	}

	/** 스트리밍 전용 요청에도 prompt_cache_key와 reasoning_effort를 일관되게 주입합니다. */
	protected override buildStreamOnlyPayload(
		options: ChatOptions,
		messages: ChatMessage[],
	): Record<string, unknown> {
		const payload = super.buildStreamOnlyPayload(options, messages);
		if (options.promptCaching?.enabled && options.promptCaching.cacheKey) {
			payload.prompt_cache_key = options.promptCaching.cacheKey;
		}
		const reasoningEffort = this.resolveEffectiveReasoningEffort(options, 'chat_completions');
		if (reasoningEffort) {
			payload.reasoning_effort = reasoningEffort;
		}
		return this.finalizePayload(payload, options);
	}

	// ─── OpenAI Responses API (`/v1/responses`) ──────────────────────────

	private buildResponsesPayload(
		options: ChatOptions,
		messages: ChatMessage[],
		stream: boolean,
		includeTools: boolean,
	): Record<string, unknown> {
		const { instructions, input } = formatOpenAIResponsesInput(messages);
		const payload: Record<string, unknown> = {
			model: options.model,
			input,
			store: false,
			stream,
		};

		if (instructions) {
			payload.instructions = instructions;
		}
		if (typeof options.maxOutputTokens === 'number') {
			payload.max_output_tokens = options.maxOutputTokens;
		}
		if (includeTools) {
			const tools = formatOpenAIResponsesTools(options.tools);
			if (tools) {
				payload.tools = tools;
			}
		}
		if (options.promptCaching?.enabled && options.promptCaching.cacheKey) {
			payload.prompt_cache_key = options.promptCaching.cacheKey;
		}

		// 추론 설정 및 stateless 멀티턴 도구 루프용 encrypted_content 요청
		const allowSummary = !rejectedParamCache.has(this.providerId, options.model, 'reasoning.summary');
		const allowEffort = !rejectedParamCache.has(this.providerId, options.model, 'reasoning_effort');
		const effort = allowEffort
			? this.resolveEffectiveReasoningEffort(options, 'responses')
			: undefined;

		if (effort) {
			payload.reasoning = {
				effort,
				...(allowSummary ? { summary: 'auto' } : {}),
			};
		} else if (allowSummary && options.reasoning?.effort !== 'off') {
			payload.reasoning = { summary: 'auto' };
		}

		payload.include = ['reasoning.encrypted_content'];

		if (!structuredOutputFallbackCache.isUnsupported(this.providerId, options.model)) {
			const textFormat = buildOpenAIResponsesTextFormat(options.model, options.responseFormat);
			if (textFormat) {
				payload.text = textFormat;
			}
		}

		return payload;
	}

	private async chatViaResponsesOnce(
		messages: ChatMessage[],
		options: ChatOptions,
		onChunk?: (chunk: string) => void,
	): Promise<ChatResponse> {
		if (onChunk) {
			const parsed = await this.streamViaResponsesOnce(messages, options, onChunk, true);
			return {
				content: parsed.content,
				usage: parsed.usage,
				toolCalls: parsed.toolCalls.length > 0 ? parsed.toolCalls : undefined,
				...(parsed.openaiResponseItems ? { openaiResponseItems: parsed.openaiResponseItems } : {}),
				finishReason: parsed.finishReason,
			};
		}

		const url = `${this.baseUrl}/v1/responses`;
		const headers = this.buildHeaders();
		const payload = this.buildResponsesPayload(options, messages, false, true);
		const hasStructured = payload.text !== undefined;

		const runAttempt = async (reqPayload: Record<string, unknown>, allowStructuredSkip: boolean) => {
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
					label: 'OpenAI Responses chat',
				},
			);
		};

		let res;
		let retriedStructured = false;
		try {
			res = await runAttempt(payload, hasStructured);
		} catch (err: unknown) {
			if (hasStructured && isStructuredOutputRetryableError(err)) {
				debugLogger.logWarn(
					'llm',
					`OpenAI Responses structured output rejected (${options.model}); retrying without text.format`,
				);
				const fallbackPayload = this.buildResponsesPayload(
					{ ...options, responseFormat: undefined },
					messages,
					false,
					true,
				);
				res = await runAttempt(fallbackPayload, false);
				structuredOutputFallbackCache.markUnsupported(this.providerId, options.model);
				retriedStructured = true;
			} else {
				throw err;
			}
		}

		let parsed = parseOpenAIResponsesNonStream(res.text, res.json as OpenAIResponsesRawResponse);
		if (
			hasStructured &&
			!retriedStructured &&
			!parsed.isRefusal &&
			isEmptyStructuredOutputResponse(parsed)
		) {
			debugLogger.logWarn(
				'llm',
				`OpenAI Responses structured output returned empty content (${options.model}); retrying without text.format`,
			);
			const fallbackPayload = this.buildResponsesPayload(
				{ ...options, responseFormat: undefined },
				messages,
				false,
				true,
			);
			res = await runAttempt(fallbackPayload, false);
			parsed = parseOpenAIResponsesNonStream(res.text, res.json as OpenAIResponsesRawResponse);
			if (!isEmptyStructuredOutputResponse(parsed) || parsed.isRefusal) {
				structuredOutputFallbackCache.markUnsupported(this.providerId, options.model);
			}
		}

		return {
			content: parsed.content,
			usage: parsed.usage,
			toolCalls: parsed.toolCalls.length > 0 ? parsed.toolCalls : undefined,
			...(parsed.openaiResponseItems ? { openaiResponseItems: parsed.openaiResponseItems } : {}),
			finishReason: parsed.finishReason,
		};
	}

	private async acquireResponsesStream(
		url: string,
		headers: Record<string, string>,
		payload: Record<string, unknown>,
		options: ChatOptions,
		allowStructuredSkip: boolean,
	): Promise<
		| { kind: 'stream'; response: Response; timeoutCtrl: IdleTimeoutController }
		| { kind: 'fallback'; parsed: OpenAIResponsesParsedResult }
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
						if (!timeoutCtrl.signal.aborted && isStreamingCorsFallbackError(err, false)) {
							debugLogger.logWarn(
								'llm',
								`OpenAI Responses streaming fetch blocked, falling back to requestUrl: ${err.message}`,
							);
							timeoutCtrl.switchToNonStreamingFallback();
							const nonStreamPayload: Record<string, unknown> = { ...payload, stream: false };
							const res = await requestUrlWithAbort(
								{
									url,
									method: 'POST',
									headers,
									body: JSON.stringify(nonStreamPayload),
								},
								timeoutCtrl.signal,
							);
							const parsed = parseOpenAIResponsesNonStream(res.text, res.json as OpenAIResponsesRawResponse);
							timeoutCtrl.cleanup();
							return { kind: 'fallback' as const, parsed };
						}
						throw err;
					}

					if (!response.ok) {
						const errText = await response.text();
						throw createHttpStatusError(
							`OpenAI Error (HTTP ${response.status}): ${errText}`,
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
				shouldRetry:
					allowStructuredSkip && payload.text !== undefined
						? (err) => !isStructuredOutputRetryableError(err)
						: undefined,
				label: 'OpenAI Responses stream',
			},
		);
	}

	private async streamViaResponsesOnce(
		messages: ChatMessage[],
		options: ChatOptions,
		onChunk: (chunk: string) => void,
		includeTools: boolean,
	): Promise<OpenAIResponsesParsedResult> {
		const url = `${this.baseUrl}/v1/responses`;
		const headers = this.buildHeaders();
		const payload = this.buildResponsesPayload(options, messages, true, includeTools);
		const hasStructured = payload.text !== undefined;

		let usedStructuredFallback = false;
		let acquisition: Awaited<ReturnType<OpenAIProvider['acquireResponsesStream']>>;
		try {
			acquisition = await this.acquireResponsesStream(url, headers, payload, options, hasStructured);
		} catch (err: unknown) {
			if (hasStructured && isStructuredOutputRetryableError(err)) {
				debugLogger.logWarn(
					'llm',
					`OpenAI Responses streaming structured output rejected (${options.model}); retrying without text.format`,
				);
				const fallbackPayload = this.buildResponsesPayload(
					{ ...options, responseFormat: undefined },
					messages,
					true,
					includeTools,
				);
				acquisition = await this.acquireResponsesStream(url, headers, fallbackPayload, options, false);
				usedStructuredFallback = true;
			} else {
				throw err;
			}
		}

		if (usedStructuredFallback) {
			structuredOutputFallbackCache.markUnsupported(this.providerId, options.model);
		}

		if (acquisition.kind === 'fallback') {
			if (acquisition.parsed.content) {
				onChunk(acquisition.parsed.content);
			}
			return acquisition.parsed;
		}

		const { response, timeoutCtrl } = acquisition;
		const accumulator = new OpenAIResponsesStreamAccumulator(onChunk);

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

		return accumulator.getResult();
	}

	async listModels(): Promise<string[]> {
		try {
			const res = await requestUrlWithAbort({
				url: `${this.baseUrl}/v1/models`,
				method: 'GET',
				headers: { Authorization: `Bearer ${this.apiKey}` },
			});
			const data = res.json as { data?: { id: string; created?: number }[] };
			const list = Array.isArray(data?.data) ? data.data : [];

			return list
				.filter((m) => /^gpt-|^o\d|^chatgpt-|^ft:gpt-/.test(m.id) || m.id.includes('embedding'))
				.sort((a, b) => (b.created ?? 0) - (a.created ?? 0))
				.map((m) => m.id);
		} catch (error) {
			raiseApiError(error, 'OpenAI');
			return []; // should not reach here since raiseApiError throws
		}
	}
}
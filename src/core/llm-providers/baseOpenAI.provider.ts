import type {
	ChatMessage,
	ChatOptions,
	ChatResponse,
	HttpRetryOptions,
	ILLMProvider,
	TokenUsage,
} from '../../shared/types/llm.types';
import { formatOpenAIMessages, formatOpenAITools } from './openai-formatter';
import type { OpenAIResponse, OpenAIToolCallInfo } from './openai-types';
import {
	readStreamLines,
	requestUrlWithAbort,
	IdleTimeoutController,
	isStreamingCorsFallbackError,
	resolveNonStreamingTimeoutMs,
} from './provider-helpers';
import { createAbortError, createHttpStatusError, withHttpRetry } from './retry-helper';
import { debugLogger } from '../../shared/debugLogger';
import {
	mapOpenAIUsage,
	convertOpenAIToolCalls,
	wrapReasoningContent,
	StreamChunkAccumulator,
} from './stream-accumulator';
import {
	buildOpenAIResponseFormat,
	isEmptyStructuredOutputResponse,
	isStructuredOutputRetryableError,
	structuredOutputFallbackCache,
	type StructuredOutputProvider,
} from './structured-output';
import { isAnthropicAdaptiveOnlyModel, isOpenAIReasoningParamStyleModel } from './reasoning-config';
import { extractRejectedParam, isDroppableParam, rejectedParamCache } from './param-rejection';

type MaxTokensParamName = 'max_tokens' | 'max_completion_tokens';

export abstract class BaseOpenAIProvider implements ILLMProvider {
	abstract readonly providerId: string;
	protected abstract readonly type: string;
	protected abstract readonly baseUrl: string;
	protected apiKey: string;
	protected enableReasoning = false;

	constructor(apiKey: string) {
		this.apiKey = apiKey;
	}

	abstract listModels(): Promise<string[]>;

	/** 최대 토큰 파라미터 이름 (프로바이더·모델별 400 폴백 결과 캐시) */
	private static readonly maxTokensParamOverrides = new Map<string, MaxTokensParamName>();

	/** 최대 출력 토큰 파라미터 이름을 결정합니다. 하위 클래스에서 override 가능합니다. */
	protected getDefaultMaxTokensParamName(options: ChatOptions): MaxTokensParamName {
		return isOpenAIReasoningParamStyleModel(options.model) ? 'max_completion_tokens' : 'max_tokens';
	}

	/** 400 폴백 캐시를 우선 적용한 최대 토큰 파라미터 이름을 반환합니다. */
	protected getMaxTokensParamName(options: ChatOptions): MaxTokensParamName {
		return (
			BaseOpenAIProvider.maxTokensParamOverrides.get(`${this.providerId}::${options.model}`) ??
			this.getDefaultMaxTokensParamName(options)
		);
	}

	/** 거부 이력이 있는 선택 파라미터(temperature, reasoning_effort 등)를 페이로드에서 제거합니다. */
	protected finalizePayload(payload: Record<string, unknown>, options: ChatOptions): Record<string, unknown> {
		rejectedParamCache.strip(this.providerId, options.model, payload);
		return payload;
	}

	/**
	 * 파라미터 거부 400 오류를 분석해 재시도 가능하면 true를 반환합니다.
	 * - max_tokens ↔ max_completion_tokens: 반대 파라미터로 전환
	 * - temperature/reasoning_effort/stop/top_p: 이후 요청에서 제거
	 */
	protected tryAdaptRejectedParam(err: unknown, options: ChatOptions): boolean {
		const param = extractRejectedParam(err);
		if (!param) return false;

		if (param === 'max_tokens' || param === 'max_completion_tokens') {
			const current = this.getMaxTokensParamName(options);
			if (param !== current) return false;
			const next: MaxTokensParamName = current === 'max_tokens' ? 'max_completion_tokens' : 'max_tokens';
			BaseOpenAIProvider.maxTokensParamOverrides.set(`${this.providerId}::${options.model}`, next);
			debugLogger.logWarn('llm', `${this.type} rejected '${current}' (${options.model}); retrying with '${next}'`);
			return true;
		}

		if (isDroppableParam(param) && rejectedParamCache.add(this.providerId, options.model, param)) {
			debugLogger.logWarn('llm', `${this.type} rejected '${param}' (${options.model}); retrying without it`);
			return true;
		}
		return false;
	}

	async chat(
		messages: ChatMessage[],
		options: ChatOptions,
		onChunk?: (chunk: string) => void,
	): Promise<ChatResponse> {
		try {
			return await this.chatOnce(messages, options, onChunk);
		} catch (err: unknown) {
			if (this.tryAdaptRejectedParam(err, options)) {
				return await this.chatOnce(messages, options, onChunk);
			}
			throw err;
		}
	}

	private async chatOnce(
		messages: ChatMessage[],
		options: ChatOptions,
		onChunk?: (chunk: string) => void,
	): Promise<ChatResponse> {
		const url = `${this.baseUrl}/v1/chat/completions`;
		const headers = this.buildHeaders();
		const payload = this.buildPayload(options, messages, !!onChunk);

		if (onChunk) {
			return await this.handleStreamingChat(
				url,
				headers,
				payload,
				options,
				onChunk,
				payload.response_format !== undefined
					? () => this.buildPayload({ ...options, responseFormat: undefined }, messages, true)
					: undefined,
				options.model,
			);
		}

		const runNonStreamingAttempt = async (reqPayload: Record<string, unknown>) => {
			return await withHttpRetry(
				async () => {
					const timeoutCtrl = IdleTimeoutController.forNonStreaming(
						options.signal,
						resolveNonStreamingTimeoutMs(options),
					);
					return await timeoutCtrl.run(() =>
						this.handleNonStreamingChatWithMeta(url, headers, reqPayload, timeoutCtrl),
					);
				},
				{
					...options.retry,
					signal: options.signal,
					shouldRetry:
						reqPayload.response_format !== undefined
							? (err) => !isStructuredOutputRetryableError(err)
							: undefined,
					label: `${this.type} chat`,
				},
			);
		};

		let outcome: { response: ChatResponse; isRefusal: boolean };
		try {
			outcome = await runNonStreamingAttempt(payload);
		} catch (err: unknown) {
			if (payload.response_format !== undefined && isStructuredOutputRetryableError(err)) {
				debugLogger.logWarn(
					'llm',
					`${this.type} structured output rejected (${options.model}); retrying without response_format`,
				);
				const fallbackPayload = this.buildPayload({ ...options, responseFormat: undefined }, messages, false);
				outcome = await runNonStreamingAttempt(fallbackPayload);
				structuredOutputFallbackCache.markUnsupported(this.providerId, options.model);
				return outcome.response;
			}
			throw err;
		}

		if (
			payload.response_format !== undefined &&
			!outcome.isRefusal &&
			isEmptyStructuredOutputResponse(outcome.response)
		) {
			debugLogger.logWarn(
				'llm',
				`${this.type} structured output returned empty content (${options.model}); retrying without response_format`,
			);
			const fallbackPayload = this.buildPayload({ ...options, responseFormat: undefined }, messages, false);
			const fallbackOutcome = await runNonStreamingAttempt(fallbackPayload);
			if (!isEmptyStructuredOutputResponse(fallbackOutcome.response) || fallbackOutcome.isRefusal) {
				structuredOutputFallbackCache.markUnsupported(this.providerId, options.model);
			}
			return fallbackOutcome.response;
		}
		return outcome.response;
	}

	async stream(
		messages: ChatMessage[],
		options: ChatOptions,
		onChunk: (chunk: string) => void,
	): Promise<{ usage?: TokenUsage; finishReason?: string; reasoningContent?: string }> {
		try {
			return await this.streamOnce(messages, options, onChunk);
		} catch (err: unknown) {
			if (this.tryAdaptRejectedParam(err, options)) {
				return await this.streamOnce(messages, options, onChunk);
			}
			throw err;
		}
	}

	private async streamOnce(
		messages: ChatMessage[],
		options: ChatOptions,
		onChunk: (chunk: string) => void,
	): Promise<{ usage?: TokenUsage; finishReason?: string; reasoningContent?: string }> {
		const url = `${this.baseUrl}/v1/chat/completions`;
		const headers = this.buildHeaders();
		const payload = this.buildStreamOnlyPayload(options, messages);

		return await this.handleStreamingChatRaw(
			url,
			headers,
			payload,
			options,
			onChunk,
			payload.response_format !== undefined
				? () => this.buildStreamOnlyPayload({ ...options, responseFormat: undefined }, messages)
				: undefined,
			options.model,
		);
	}

	async embed(
		texts: string[],
		options: { model: string; signal?: AbortSignal; retry?: HttpRetryOptions },
	): Promise<number[][]> {
		if (texts.length === 0) return [];
		try {
			const BATCH_SIZE = 100;
			const allEmbeddings: number[][] = [];

			for (let i = 0; i < texts.length; i += BATCH_SIZE) {
				if (options.signal?.aborted) {
					throw createAbortError(options.signal.reason);
				}
				const slice = texts.slice(i, i + BATCH_SIZE);
				const res = await withHttpRetry(
					() =>
						requestUrlWithAbort(
							{
								url: `${this.baseUrl}/v1/embeddings`,
								method: 'POST',
								headers: this.buildHeaders(),
								body: JSON.stringify({
									input: slice,
									model: options.model,
								}),
							},
							options.signal,
						),
					{
						...options.retry,
						signal: options.signal,
						label: `${this.type} embed`,
					},
				);
				const data = res.json as { data?: { embedding: number[]; index?: number }[] };
				if (!data?.data || !Array.isArray(data.data)) {
					throw new Error(`Invalid response format from embeddings endpoint: ${res.text || 'No data array'}`);
				}
				const sorted = [...data.data].sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
				allEmbeddings.push(...sorted.map((d) => d.embedding));
			}

			return allEmbeddings;
		} catch (error) {
			if (error instanceof Error && error.name === 'AbortError') {
				throw error;
			}
			throw new Error(`${this.type} Embedding Error: ${error instanceof Error ? error.message : String(error)}`);
		}
	}

	// ─── Protected / Private helpers ─────────────────────────────────────────

	protected buildHeaders(): Record<string, string> {
		return {
			'Content-Type': 'application/json',
			Authorization: `Bearer ${this.apiKey}`,
		};
	}

	protected getStopSequences(options: ChatOptions): string[] | undefined {
		if (options.stop && options.stop.length > 0) {
			return options.stop;
		}
		return undefined;
	}

	/**
	 * 데스크탑 환경에서 스트리밍 fetch가 CORS/네트워크 TypeError로 차단됐을 때
	 * requestUrl 기반 비스트리밍 폴백을 허용할지 여부를 반환합니다.
	 */
	protected shouldAllowDesktopCorsFallback(): boolean {
		return false;
	}

	/** Structured Outputs(response_format) 지원 프로바이더 식별자 (미지원 시 undefined) */
	protected getStructuredOutputProvider(): Exclude<StructuredOutputProvider, 'google' | 'anthropic'> | undefined {
		return undefined;
	}

	/** 프로바이더 지원 여부·캐시·모델 가드를 확인해 response_format 페이로드를 생성합니다. */
	protected resolveResponseFormatPayload(options: ChatOptions): Record<string, unknown> | undefined {
		const structuredProvider = this.getStructuredOutputProvider();
		if (!structuredProvider || !options.responseFormat) {
			return undefined;
		}
		if (structuredOutputFallbackCache.isUnsupported(this.providerId, options.model)) {
			return undefined;
		}
		return buildOpenAIResponseFormat(structuredProvider, options.model, options.responseFormat);
	}

	/** assistant 메시지 직렬화 시 reasoning_content 필드 포함 여부 (DeepSeek 전용) */
	protected shouldIncludeReasoningContent(): boolean {
		return false;
	}

	/** system 메시지 직렬화 role 결정 (OpenAI 추론 모델은 override하여 'developer' 반환) */
	protected getSystemMessageRole(_options: ChatOptions): 'system' | 'developer' {
		return 'system';
	}

	protected buildPayload(
		options: ChatOptions,
		messages: ChatMessage[],
		stream: boolean,
	): Record<string, unknown> {
		const isReasoning = isOpenAIReasoningParamStyleModel(options.model);
		const formattedTools = formatOpenAITools(options.tools);
		const payload: Record<string, unknown> = {
			model: options.model,
			messages: formatOpenAIMessages(messages, {
				includeReasoningContent: this.shouldIncludeReasoningContent()
					? (formattedTools ? 'all_turns' : 'current_turn_only')
					: false,
				systemRole: this.getSystemMessageRole(options),
			}),
			tools: formattedTools,
			stream,
		};

		// Reasoning/GPT-5 계열 및 Anthropic 4.7+/5+ 모델(OpenRouter 경유 포함)은 커스텀 temperature를 생략
		if (!isReasoning && !isAnthropicAdaptiveOnlyModel(options.model)) {
			payload.temperature = options.temperature ?? 0.7;
		}
		payload[this.getMaxTokensParamName(options)] = options.maxOutputTokens;

		if (stream) {
			payload.stream_options = { include_usage: true };
		}

		if (!isReasoning) {
			const stopSeq = this.getStopSequences(options);
			if (stopSeq) {
				payload.stop = stopSeq;
			}
		}

		const responseFormatPayload = this.resolveResponseFormatPayload(options);
		if (responseFormatPayload) {
			payload.response_format = responseFormatPayload;
		}

		return this.finalizePayload(payload, options);
	}

	protected buildStreamOnlyPayload(
		options: ChatOptions,
		messages: ChatMessage[],
	): Record<string, unknown> {
		const isReasoning = isOpenAIReasoningParamStyleModel(options.model);
		const payload: Record<string, unknown> = {
			model: options.model,
			messages: formatOpenAIMessages(messages, {
				includeReasoningContent: this.shouldIncludeReasoningContent()
					? 'current_turn_only'
					: false,
				systemRole: this.getSystemMessageRole(options),
			}),
			stream: true,
			stream_options: { include_usage: true },
		};

		// Reasoning/GPT-5 계열 및 Anthropic 4.7+/5+ 모델(OpenRouter 경유 포함)은 커스텀 temperature를 생략
		if (!isReasoning && !isAnthropicAdaptiveOnlyModel(options.model)) {
			payload.temperature = options.temperature ?? 0.7;
		}
		payload[this.getMaxTokensParamName(options)] = options.maxOutputTokens;

		if (!isReasoning) {
			const stopSeq = this.getStopSequences(options);
			if (stopSeq) {
				payload.stop = stopSeq;
			}
		}

		const responseFormatPayload = this.resolveResponseFormatPayload(options);
		if (responseFormatPayload) {
			payload.response_format = responseFormatPayload;
		}

		return this.finalizePayload(payload, options);
	}

	private async acquireStreamingResponse(
		url: string,
		headers: Record<string, string>,
		payload: Record<string, unknown>,
		options: ChatOptions,
		allowStructuredSkip: boolean,
	): Promise<
		| { kind: 'stream'; response: Response; timeoutCtrl: IdleTimeoutController }
		| { kind: 'fallback'; result: ChatResponse }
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
						if (!timeoutCtrl.signal.aborted && isStreamingCorsFallbackError(err, this.shouldAllowDesktopCorsFallback())) {
							debugLogger.logWarn(
								'llm',
								`${this.type} streaming fetch blocked (CORS/network), falling back to requestUrl: ${err.message}`,
							);
							timeoutCtrl.switchToNonStreamingFallback();
							const nonStreamPayload: Record<string, unknown> = { ...payload, stream: false };
							delete nonStreamPayload.stream_options;
							const fallbackRes = await this.handleNonStreamingChat(url, headers, nonStreamPayload, timeoutCtrl);
							timeoutCtrl.cleanup();
							return { kind: 'fallback' as const, result: fallbackRes };
						}
						throw err;
					}

					if (!response.ok) {
						const errText = await response.text();
						throw createHttpStatusError(
							`${this.type} Error (HTTP ${response.status}): ${errText}`,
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
					allowStructuredSkip && payload.response_format !== undefined
						? (err) => !isStructuredOutputRetryableError(err)
						: undefined,
				label: `${this.type} stream`,
			},
		);
	}

	private async handleStreamingChat(
		url: string,
		headers: Record<string, string>,
		payload: Record<string, unknown>,
		options: ChatOptions,
		onChunk: (chunk: string) => void,
		buildFallbackPayload?: () => Record<string, unknown>,
		modelForCache?: string,
	): Promise<ChatResponse> {
		let usedStructuredFallback = false;
		let acquisition:
			| { kind: 'stream'; response: Response; timeoutCtrl: IdleTimeoutController }
			| { kind: 'fallback'; result: ChatResponse };

		try {
			acquisition = await this.acquireStreamingResponse(
				url,
				headers,
				payload,
				options,
				Boolean(buildFallbackPayload),
			);
		} catch (err: unknown) {
			if (
				payload.response_format !== undefined &&
				buildFallbackPayload &&
				isStructuredOutputRetryableError(err)
			) {
				debugLogger.logWarn(
					'llm',
					`${this.type} streaming structured output rejected (${modelForCache ?? 'unknown'}); retrying without response_format`,
				);
				acquisition = await this.acquireStreamingResponse(
					url,
					headers,
					buildFallbackPayload(),
					options,
					false,
				);
				usedStructuredFallback = true;
			} else {
				throw err;
			}
		}

		if (usedStructuredFallback && modelForCache) {
			structuredOutputFallbackCache.markUnsupported(this.providerId, modelForCache);
		}

		if (acquisition.kind === 'fallback') {
			if (acquisition.result.content) {
				onChunk(acquisition.result.content);
			}
			return acquisition.result;
		}

		const { response, timeoutCtrl } = acquisition;
		const accumulator = new StreamChunkAccumulator(onChunk, this.enableReasoning ? { enableReasoning: true } : undefined);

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

		accumulator.finalize();

		const result = accumulator.getResult();
		return {
			content: result.content,
			usage: result.usage,
			...(result.reasoningContent ? { reasoningContent: result.reasoningContent } : {}),
			toolCalls: result.toolCalls.length > 0 ? result.toolCalls : undefined,
			finishReason: result.finishReason,
		};
	}

	private async handleStreamingChatRaw(
		url: string,
		headers: Record<string, string>,
		payload: Record<string, unknown>,
		options: ChatOptions,
		onChunk: (chunk: string) => void,
		buildFallbackPayload?: () => Record<string, unknown>,
		modelForCache?: string,
	): Promise<{ usage?: TokenUsage; finishReason?: string; reasoningContent?: string }> {
		const result = await this.handleStreamingChat(
			url,
			headers,
			payload,
			options,
			onChunk,
			buildFallbackPayload,
			modelForCache,
		);
		return {
			usage: result.usage,
			finishReason: result.finishReason,
			...(result.reasoningContent !== undefined ? { reasoningContent: result.reasoningContent } : {}),
		};
	}

	private async handleNonStreamingChat(
		url: string,
		headers: Record<string, string>,
		payload: Record<string, unknown>,
		timeoutCtrl: IdleTimeoutController,
	): Promise<ChatResponse> {
		const { response } = await this.handleNonStreamingChatWithMeta(url, headers, payload, timeoutCtrl);
		return response;
	}

	private async handleNonStreamingChatWithMeta(
		url: string,
		headers: Record<string, string>,
		payload: Record<string, unknown>,
		timeoutCtrl: IdleTimeoutController,
	): Promise<{ response: ChatResponse; isRefusal: boolean }> {
		const res = await requestUrlWithAbort({
			url,
			method: 'POST',
			headers,
			body: JSON.stringify(payload),
		}, timeoutCtrl.signal);

		const data = res.json as OpenAIResponse;
		const choice = data.choices?.[0];
		const message = choice?.message;
		if (!message) {
			throw new Error(`${this.type} API returned an empty response. Response: ${res.text}`);
		}
		const finishReason = choice?.finish_reason || undefined;

		const toolCalls = message.tool_calls
			? convertOpenAIToolCalls(message.tool_calls.map((tc): OpenAIToolCallInfo => ({
					id: tc.id,
					name: tc.function.name,
					arguments: tc.function.arguments,
				})))
			: [];

		const usage = mapOpenAIUsage(data.usage);

		let content = message.content || '';
		const isRefusal = Boolean(message.refusal) || finishReason === 'content_filter';
		if (!content && message.refusal) {
			debugLogger.logWarn('llm', `${this.type} structured output refusal: ${message.refusal}`);
		}
		let rawReasoning: string | undefined;
		if (this.enableReasoning) {
			rawReasoning = (message.reasoning_content ?? message.reasoning) ?? undefined;
			content = wrapReasoningContent(rawReasoning, content);
		}

		return {
			response: {
				content,
				usage,
				...(rawReasoning ? { reasoningContent: rawReasoning } : {}),
				toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
				finishReason,
			},
			isRefusal,
		};
	}
}

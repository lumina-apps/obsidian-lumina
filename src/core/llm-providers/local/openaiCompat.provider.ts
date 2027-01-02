import type { ProviderType } from '../../../shared/types/settings.types';
import type { ChatMessage, ChatOptions, HttpRetryOptions } from '../../../shared/types/llm.types';
import { t } from '../../../shared/locales/helpers';
import { PROVIDER_CATEGORIES } from '../../../shared/types/settings.types';
import { raiseApiError, requestUrlWithAbort } from '../provider-helpers';
import { createHttpStatusError, extractHttpStatus, withHttpRetry } from '../retry-helper';
import { BaseOpenAIProvider } from '../baseOpenAI.provider';
import { isLocalEndpointUrl } from '../index';
import {
	isXaiGrok4PlusModel,
	resolveDeepSeekReasoning,
	resolveGroqReasoning,
	resolveLocalReasoningEffort,
	resolveXaiReasoningEffort,
} from '../reasoning-config';

/** 로컬 모델에서 사용하는 기본 stop 시퀀스 */
const LOCAL_STOP_SEQUENCES: string[] = [
	'<|im_end|>',
	'<|endoftext|>',
	'<|eot_id|>',
	'<|end_of_text|>',
];

export class OpenAICompatProvider extends BaseOpenAIProvider {
	readonly providerId: string;
	protected readonly type: ProviderType;
	protected readonly baseUrl: string;

	constructor(providerId: string, type: ProviderType, baseUrl: string, apiKey = 'ollama') {
		super(apiKey?.trim() || 'ollama');
		this.providerId = providerId;
		this.type = type;
		// 후행 슬래시 및 중복 /v1 제거 정규화
		this.baseUrl = baseUrl.trim().replace(/\/+$/, '').replace(/\/v1$/, '');
		this.enableReasoning = true;
	}

	/** OpenRouter를 통해 Anthropic Claude 모델을 호출하는 경우인지 판별합니다. */
	private isOpenRouterClaudeModel(model: string): boolean {
		return this.type === 'openrouter' && (/^anthropic\//i.test(model) || /(?:^|\/)claude/i.test(model));
	}

	/** 1단계 지원 대상 OpenAI 호환 프로바이더(xai, ollama, lmstudio)만 Structured Outputs 식별자 반환 */
	protected override getStructuredOutputProvider(): 'xai' | 'ollama' | 'lmstudio' | undefined {
		if (this.type === 'xai' || this.type === 'ollama' || this.type === 'lmstudio') {
			return this.type;
		}
		return undefined;
	}

	/** OpenRouter 공식 권장 앱 식별 헤더(HTTP-Referer, X-OpenRouter-Title)를 추가합니다. */
	protected override buildHeaders(): Record<string, string> {
		const headers = super.buildHeaders();
		if (this.type === 'openrouter') {
			headers['HTTP-Referer'] = 'https://github.com/lumina-apps';
			headers['X-OpenRouter-Title'] = 'Lumina';
		}
		return headers;
	}

	/** OpenRouter 및 xAI는 max_completion_tokens를 권장하며, 그 외는 모델 판별식(기본 동작)을 따릅니다. */
	protected override getDefaultMaxTokensParamName(options: ChatOptions): 'max_tokens' | 'max_completion_tokens' {
		if (this.type === 'openrouter' || this.type === 'xai') return 'max_completion_tokens';
		return super.getDefaultMaxTokensParamName(options);
	}

	/** DeepSeek Thinking Mode 멀티턴 도구 루프에서만 reasoning_content 필드를 재전송합니다. */
	protected override shouldIncludeReasoningContent(): boolean {
		return this.type === 'deepseek';
	}

	/** DeepSeek, xAI, Groq 및 로컬 OpenAI 호환 서버의 추론 파라미터를 페이로드에 주입합니다. */
	private applyProviderReasoning(payload: Record<string, unknown>, options: ChatOptions): void {
		if (this.type === 'deepseek') {
			const resolved = resolveDeepSeekReasoning(options.model, options.reasoning);
			if (resolved?.thinking) {
				payload.thinking = resolved.thinking;
			}
			if (resolved?.reasoning_effort) {
				payload.reasoning_effort = resolved.reasoning_effort;
			}
		} else if (this.type === 'xai') {
			const xaiEffort = resolveXaiReasoningEffort(options.model, options.reasoning);
			if (xaiEffort) {
				payload.reasoning_effort = xaiEffort;
			}
		} else if (this.type === 'groq') {
			const groqResolved = resolveGroqReasoning(options.model, options.reasoning);
			if (groqResolved) {
				payload.reasoning_effort = groqResolved.reasoning_effort;
				if (groqResolved.reasoning_format) {
					payload.reasoning_format = groqResolved.reasoning_format;
				}
				if (groqResolved.include_reasoning !== undefined) {
					payload.include_reasoning = groqResolved.include_reasoning;
				}
			}
		} else if (this.isLocalTarget()) {
			const localEffort = resolveLocalReasoningEffort(options.reasoning);
			if (localEffort) {
				payload.reasoning_effort = localEffort;
			}
		}
	}

	/** OpenRouter Claude 모델 cache_control 패스스루 및 프로바이더별 추론 파라미터 주입 */
	protected override buildPayload(
		options: ChatOptions,
		messages: ChatMessage[],
		stream: boolean,
	): Record<string, unknown> {
		const payload = super.buildPayload(options, messages, stream);
		if (options.promptCaching?.enabled && this.isOpenRouterClaudeModel(options.model)) {
			payload.cache_control = { type: 'ephemeral' };
		}
		this.applyProviderReasoning(payload, options);
		return this.finalizePayload(payload, options);
	}

	/** 스트리밍 전용 요청에서도 OpenRouter Claude cache_control 및 프로바이더별 추론 파라미터를 일관되게 주입합니다. */
	protected override buildStreamOnlyPayload(
		options: ChatOptions,
		messages: ChatMessage[],
	): Record<string, unknown> {
		const payload = super.buildStreamOnlyPayload(options, messages);
		if (options.promptCaching?.enabled && this.isOpenRouterClaudeModel(options.model)) {
			payload.cache_control = { type: 'ephemeral' };
		}
		this.applyProviderReasoning(payload, options);
		return this.finalizePayload(payload, options);
	}

	/** 로컬/사설 네트워크 대상 엔드포인트인지 판별합니다. */
	private isLocalTarget(): boolean {
		const category = PROVIDER_CATEGORIES[this.type];
		return category === 'local' || (this.type === 'custom' && isLocalEndpointUrl(this.baseUrl));
	}

	/** 데스크탑 로컬 서버(LM Studio, Ollama 등)에서 CORS 비활성화로 fetch가 차단된 경우 requestUrl 폴백을 허용합니다. */
	protected override shouldAllowDesktopCorsFallback(): boolean {
		return this.isLocalTarget();
	}

	protected getStopSequences(options: ChatOptions): string[] | undefined {
		// xAI Grok 4+ 계열은 stop 시퀀스를 지원하지 않으므로 선제 생략
		if (this.type === 'xai' && isXaiGrok4PlusModel(options.model)) {
			return undefined;
		}
		if (options.stop && options.stop.length > 0) {
			return options.stop;
		}
		if (this.isLocalTarget()) {
			return LOCAL_STOP_SEQUENCES;
		}
		return undefined;
	}

	async listModels(): Promise<string[]> {
		if (this.type === 'ollama') {
			return this.listOllamaModels();
		}
		return this.listOpenAICompatModels();
	}

	private async listOllamaModels(): Promise<string[]> {
		try {
			const res = await requestUrlWithAbort({
				url: `${this.baseUrl}/api/tags`,
				method: 'GET',
			});
			const data = res.json as { models?: { name: string }[] };
			const models = (data?.models ?? [])
				.map((m) => m?.name?.trim())
				.filter((name): name is string => typeof name === 'string' && name.length > 0);
			if (!models.length) throw new Error(t('settings.providerErrors.ollamaNoModel'));
			return models;
		} catch (error) {
			raiseApiError(error, 'Ollama');
			return []; // should not reach here since raiseApiError throws
		}
	}

	private async listOpenAICompatModels(): Promise<string[]> {
		try {
			const res = await requestUrlWithAbort({
				url: `${this.baseUrl}/v1/models`,
				method: 'GET',
				headers: { Authorization: `Bearer ${this.apiKey}` },
			});
			const data = res.json as { data?: { id?: string; name?: string }[]; models?: { id?: string; name?: string }[] } | { id?: string; name?: string }[];
			const list = Array.isArray(data)
				? data
				: (Array.isArray(data?.data) ? data.data : (Array.isArray(data?.models) ? data.models : []));
			const models = list
				.map((m) => m?.id || m?.name)
				.filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
				.map((id) => id.trim());
			if (models.length === 0) {
				throw new Error(t('settings.providerErrors.ollamaNoModel'));
			}
			return models;
		} catch (error) {
			raiseApiError(error, this.type);
			return []; // should not reach here since raiseApiError throws
		}
	}

	async rerank(
		query: string,
		documents: string[],
		options: { model: string; topN?: number; signal?: AbortSignal; retry?: HttpRetryOptions }
	): Promise<{ index: number; score: number }[]> {
		try {
			const res = await withHttpRetry(
				async () => {
					const response = await requestUrlWithAbort(
						{
							url: `${this.baseUrl}/v1/rerank`,
							method: 'POST',
							headers: this.buildHeaders(),
							body: JSON.stringify({
								model: options.model,
								query,
								documents,
								top_n: options.topN,
							}),
						},
						options.signal,
					);

					if (response.status >= 400) {
						throw createHttpStatusError(
							`Rerank API Error (HTTP ${response.status}): ${response.text}`,
							response.status,
							response.headers,
						);
					}
					return response;
				},
				{
					...options.retry,
					signal: options.signal,
					label: `${this.type} rerank`,
				},
			);

			const data = res.json as { results: { index: number; relevance_score: number }[] };
			if (!data.results) {
				throw new Error('Invalid response from rerank API');
			}

			return data.results.map((r) => ({
				index: r.index,
				score: r.relevance_score,
			}));
		} catch (error) {
			if (error instanceof Error && error.name === 'AbortError') {
				throw error;
			}
			const message = `${this.type} Reranking Error: ${error instanceof Error ? error.message : String(error)}`;
			const status = extractHttpStatus(error);
			if (status !== undefined) {
				throw createHttpStatusError(message, status);
			}
			throw new Error(message);
		}
	}
}
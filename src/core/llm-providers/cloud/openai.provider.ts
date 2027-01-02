import type { ChatMessage, ChatOptions } from '../../../shared/types/llm.types';
import { debugLogger } from '../../../shared/debugLogger';
import { raiseApiError, requestUrlWithAbort } from '../provider-helpers';
import { BaseOpenAIProvider } from '../baseOpenAI.provider';
import { extractRejectedParam } from '../param-rejection';
import { isOpenAIReasoningParamStyleModel, resolveOpenAIReasoningEffort } from '../reasoning-config';

export class OpenAIProvider extends BaseOpenAIProvider {
	readonly providerId: string;
	protected readonly type = 'OpenAI';
	protected readonly baseUrl = 'https://api.openai.com';

	/** Chat Completions에서 reasoning_effort: 'max'가 거부된 모델 캐시 ('max' → 'xhigh' 단계 하향) */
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

	/** 'max' → 'xhigh' 하향 캐시를 반영한 실효 reasoning_effort 값을 반환합니다. */
	private resolveEffectiveReasoningEffort(options: ChatOptions) {
		const resolved = resolveOpenAIReasoningEffort(options.model, options.reasoning);
		if (
			resolved === 'max' &&
			OpenAIProvider.downgradedMaxEffortModels.has(`${this.providerId}::${options.model}`)
		) {
			return 'xhigh' as const;
		}
		return resolved;
	}

	/**
	 * reasoning_effort: 'max' 거부 400 오류 발생 시 파라미터 전체를 제거하지 않고
	 * 'xhigh'로 1단계 하향 재시도 및 모델별 캐시를 기록합니다.
	 */
	protected override tryAdaptRejectedParam(err: unknown, options: ChatOptions): boolean {
		const param = extractRejectedParam(err);
		if (param === 'reasoning_effort') {
			const cacheKey = `${this.providerId}::${options.model}`;
			const rawEffort = resolveOpenAIReasoningEffort(options.model, options.reasoning);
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
		const reasoningEffort = this.resolveEffectiveReasoningEffort(options);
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
		const reasoningEffort = this.resolveEffectiveReasoningEffort(options);
		if (reasoningEffort) {
			payload.reasoning_effort = reasoningEffort;
		}
		return this.finalizePayload(payload, options);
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
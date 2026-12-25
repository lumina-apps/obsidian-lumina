/**
 * structured-output.ts
 * 프로바이더별 네이티브 Structured Outputs(JSON Schema 강제) 매핑,
 * 모델 지원 가드 및 HTTP 400/422 자동 폴백 세션 캐시 모듈.
 */

import type { ResponseFormatOptions } from '../../shared/types/llm.types';
import type { ProviderType } from '../../shared/types/settings.types';
import {
	isTruncatedFinishReason,
	stripAllReasoningBlocks,
} from '../../shared/utils/llmTextSanitizer';

/** Structured Outputs 1단계 지원 프로바이더 타입 */
export type StructuredOutputProvider =
	| 'openai'
	| 'google'
	| 'anthropic'
	| 'xai'
	| 'ollama'
	| 'lmstudio';

const STRUCTURED_OUTPUT_PROVIDERS: ReadonlySet<ProviderType> = new Set<ProviderType>([
	'openai',
	'google',
	'anthropic',
	'xai',
	'ollama',
	'lmstudio',
]);

/**
 * 프로바이더 타입이 Structured Outputs 1단계 지원 대상인지 판별합니다.
 * deepseek, groq, openrouter, custom, cli-*는 undefined를 반환합니다.
 */
export function toStructuredOutputProvider(type: ProviderType): StructuredOutputProvider | undefined {
	if (STRUCTURED_OUTPUT_PROVIDERS.has(type)) {
		return type as StructuredOutputProvider;
	}
	return undefined;
}

// ─── 모델 지원 가드 (순수 함수) ────────────────────────────────────────────────

const OPENAI_NON_CHAT_REGEX = /embed|audio|realtime|image|tts|whisper|dall-e|transcribe|search/i;
const GEMINI_NON_CHAT_REGEX = /embed|imagen|veo|tts|aqa|robotics|image|audio/i;
const COMPAT_NON_CHAT_REGEX = /embed|rerank|whisper|tts|dall-e|image/i;

/**
 * OpenAI 공식 모델의 Structured Outputs 지원 여부를 판별합니다.
 * - json_object: 최신 채팅 모델 전반 지원 (구형 gpt-4/0613/32k 및 o1-mini/preview 제외)
 * - json_schema: gpt-4o*(2024-05-13 제외), gpt-4.1*, gpt-4.5*, gpt-5+, o1(mini/preview 제외), o3*, o4*
 */
export function isOpenAIStructuredOutputModel(
	model: string,
	formatType: ResponseFormatOptions['type'],
): boolean {
	const trimmed = model.trim();
	if (!trimmed || OPENAI_NON_CHAT_REGEX.test(trimmed)) return false;

	if (formatType === 'json_object') {
		if (/^(?:gpt-4(?:$|-(?:0\d{3}|32k)(?:$|[-._]))|o1-(?:mini|preview)(?:$|[-._]))/i.test(trimmed)) {
			return false;
		}
		return /^(?:gpt-(?:3\.5|4|5|[6-9])|chatgpt-4o|o[134](?:[-._]|$)|ft:gpt-)/i.test(trimmed);
	}

	// json_schema 미지원 레거시 모델 명시적 제외 (chatgpt-4o-latest 포함)
	if (/^(?:gpt-3\.5|gpt-4o-2024-05-13(?:$|[-._])|chatgpt-4o|o1-(?:mini|preview)(?:$|[-._]))/i.test(trimmed)) {
		return false;
	}
	// 구형 gpt-4 / gpt-4-turbo / gpt-4-0613 / gpt-4-32k 제외 (gpt-4o, gpt-4.1, gpt-4.5와 구분)
	if (/^gpt-4(?:$|-(?:turbo|32k|\d{4}))/i.test(trimmed)) {
		return false;
	}

	return /^(?:gpt-4o|gpt-4\.[15]|gpt-[5-9]|o1(?:$|-pro|-\d{4})|o[34](?:$|[-._]))/i.test(trimmed);
}

/**
 * Google Gemini 모델의 responseMimeType / responseJsonSchema 지원 여부를 판별합니다.
 */
export function isGeminiStructuredOutputModel(model: string): boolean {
	const clean = model.replace(/^models\//i, '').trim();
	if (!clean || GEMINI_NON_CHAT_REGEX.test(clean)) return false;
	return /^gemini-/i.test(clean);
}

/**
 * Anthropic Claude 모델의 output_config.format(json_schema) 지원 여부를 판별합니다.
 * Claude 4.1 Opus, Claude 4.5+, Claude 5+ 세대에서 지원됩니다.
 */
export function isAnthropicStructuredOutputModel(model: string): boolean {
	const trimmed = model.trim();
	if (!trimmed) return false;
	return (
		/^claude-opus-4[-.]1(?:[-._]|$)/i.test(trimmed) ||
		/^claude-(?:(?:opus|sonnet|haiku)-)?4[-.](?:[5-9]|\d{2})(?:[-._]|$)/i.test(trimmed) ||
		/^claude-(?:(?:opus|sonnet|haiku)-)?[5-9](?:[-._]|$)/i.test(trimmed)
	);
}

/**
 * OpenAI 호환 프로바이더(xai, ollama, lmstudio) 모델의 기본 허용 여부를 판별합니다.
 */
export function isOpenAICompatStructuredOutputModel(
	provider: 'xai' | 'ollama' | 'lmstudio',
	model: string,
	formatType?: ResponseFormatOptions['type'],
): boolean {
	const trimmed = model.trim();
	if (!trimmed || COMPAT_NON_CHAT_REGEX.test(trimmed)) return false;
	// LM Studio 서버는 response_format.type으로 json_schema / text만 허용하고 json_object는 HTTP 400 거부
	if (provider === 'lmstudio' && formatType === 'json_object') return false;
	return true;
}

// ─── 페이로드 빌더 (순수 함수) ────────────────────────────────────────────────

/**
 * OpenAI 및 호환 프로바이더용 response_format 페이로드 객체를 생성합니다.
 */
export function buildOpenAIResponseFormat(
	provider: 'openai' | 'xai' | 'ollama' | 'lmstudio',
	model: string,
	responseFormat?: ResponseFormatOptions,
): Record<string, unknown> | undefined {
	if (!responseFormat) return undefined;

	const supported =
		provider === 'openai'
			? isOpenAIStructuredOutputModel(model, responseFormat.type)
			: isOpenAICompatStructuredOutputModel(provider, model, responseFormat.type);

	if (!supported) return undefined;

	if (responseFormat.type === 'json_object') {
		return { type: 'json_object' };
	}

	return {
		type: 'json_schema',
		json_schema: {
			name: responseFormat.jsonSchema.name,
			...(responseFormat.jsonSchema.description ? { description: responseFormat.jsonSchema.description } : {}),
			schema: responseFormat.jsonSchema.schema,
			strict: responseFormat.jsonSchema.strict ?? true,
		},
	};
}

/**
 * Google Gemini generationConfig용 responseMimeType / responseJsonSchema 조각을 생성합니다.
 */
export function buildGeminiResponseFormatConfig(
	model: string,
	responseFormat?: ResponseFormatOptions,
): { responseMimeType: 'application/json'; responseJsonSchema?: Record<string, unknown> } | undefined {
	if (!responseFormat || !isGeminiStructuredOutputModel(model)) return undefined;

	if (responseFormat.type === 'json_object') {
		return { responseMimeType: 'application/json' };
	}

	return {
		responseMimeType: 'application/json',
		responseJsonSchema: responseFormat.jsonSchema.schema,
	};
}

/**
 * Anthropic Messages API용 output_config.format 객체를 생성합니다.
 * Anthropic은 json_object 단독 모드를 지원하지 않으므로 json_schema일 때만 반환합니다.
 */
export function buildAnthropicOutputFormat(
	model: string,
	responseFormat?: ResponseFormatOptions,
): { type: 'json_schema'; schema: Record<string, unknown> } | undefined {
	if (!responseFormat || responseFormat.type !== 'json_schema') return undefined;
	if (!isAnthropicStructuredOutputModel(model)) return undefined;

	return {
		type: 'json_schema',
		schema: responseFormat.jsonSchema.schema,
	};
}

// ─── 세션 폴백 캐시 & 재시도 가능 오류 판별 ────────────────────────────────────

class StructuredOutputFallbackCache {
	private unsupportedKeys = new Set<string>();

	private makeKey(providerId: string, model: string): string {
		return `${providerId}::${model.trim().toLowerCase()}`;
	}

	/** 현재 세션에서 해당 프로바이더/모델이 스키마 미지원으로 판명되었는지 확인 */
	isUnsupported(providerId: string, model: string): boolean {
		return this.unsupportedKeys.has(this.makeKey(providerId, model));
	}

	/** HTTP 400/422 거부 시 세션 동안 네이티브 스키마 전송을 생략하도록 기록 */
	markUnsupported(providerId: string, model: string): void {
		this.unsupportedKeys.add(this.makeKey(providerId, model));
	}

	/** 테스트용 캐시 초기화 */
	clear(): void {
		this.unsupportedKeys.clear();
	}
}

/** 프로바이더/모델별 Structured Outputs 400 폴백 세션 캐시 싱글턴 */
export const structuredOutputFallbackCache = new StructuredOutputFallbackCache();

const NON_RETRYABLE_ERROR_REGEX =
	/context_length|maximum context|too many tokens|token limit|prompt is too long|exceeds the maximum number of tokens|invalid_api_key|invalid x-api-key|authentication|unauthorized|forbidden|billing|credit balance|quota|rate_limit|rate limit|overloaded|service unavailable|gateway timeout|content_filter|econnrefused|econnreset|enotfound|etimedout|socket hang up|err_connection|err_internet_disconnected|network error|failed to fetch|load failed/i;

const NON_RETRYABLE_HTTP_STATUSES = new Set<number>([401, 402, 403, 408, 429, 503, 504, 529]);

/**
 * 오류가 Structured Outputs(`responseFormat`) 제거 후 1회 폴백 재시도를 시도할 대상인지 판별합니다.
 * 블랙리스트 방식: 중단(Abort/Timeout)·인증/과금(401/402/403)·요청타임아웃(408)·Rate Limit(429)·
 * 일시적 서버 과부하/장애(503/504/529)·컨텍스트 초과·네트워크 단절을 제외하고
 * 스키마 거부/로컬 미지원(400, 422, 500, 501, 502)에서 폴백합니다.
 */
export function isStructuredOutputRetryableError(err: unknown): boolean {
	if (!err) return false;
	if (err instanceof Error && (err.name === 'AbortError' || err.name === 'IdleTimeoutError')) {
		return false;
	}

	const errObj = typeof err === 'object' ? (err as Record<string, unknown>) : null;
	const status = typeof errObj?.status === 'number' ? errObj.status : undefined;
	if (status !== undefined && NON_RETRYABLE_HTTP_STATUSES.has(status)) {
		return false;
	}

	const message = err instanceof Error ? err.message : typeof errObj?.message === 'string' ? errObj.message : String(err);
	const text = typeof errObj?.text === 'string' ? errObj.text : '';
	let jsonStr = '';
	if (errObj?.json !== undefined) {
		try {
			jsonStr = JSON.stringify(errObj.json);
		} catch {
			jsonStr = '';
		}
	}

	const blob = `${message} ${text} ${jsonStr}`;
	if (/\b(?:HTTP|status)\s*(?:401|402|403|408|429|503|504|529)\b/i.test(blob)) {
		return false;
	}
	if (NON_RETRYABLE_ERROR_REGEX.test(blob)) {
		return false;
	}

	return true;
}

/**
 * Structured Outputs 요청이 HTTP 200으로 성공했으나 본문(사고 블록 제외)과 도구 호출이 모두 비어 있는
 * 침묵 실패(예: 일부 로컬 모델의 grammar 제약 실패)인지 판별합니다.
 */
export function isEmptyStructuredOutputResponse(res: {
	content: string;
	toolCalls?: readonly unknown[];
	finishReason?: string;
}): boolean {
	// 출력 토큰 한도 잘림(추론 토큰 소진 등)은 스키마 미지원으로 오판하지 않도록 제외
	if (isTruncatedFinishReason(res.finishReason)) return false;
	const visibleContent = stripAllReasoningBlocks(res.content).trim();
	return !visibleContent && (!res.toolCalls || res.toolCalls.length === 0);
}

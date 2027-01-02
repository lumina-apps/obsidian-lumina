/**
 * reasoning-config.ts
 * Cloud 직접 API 3사(OpenAI, Anthropic, Google Gemini)의 모델 세대별
 * Reasoning / Thinking 파라미터 매핑 및 호환성 가드 순수 함수 모음.
 */
import type { ReasoningEffort, ReasoningOptions } from '../../shared/types/llm.types';
import { isCliProvider, type ProviderType } from '../../shared/types/settings.types';

/** 강도별 기본 사고 토큰 예산 프리셋 (수동 budget_tokens / thinkingBudget용) */
export const REASONING_BUDGET_PRESETS: Readonly<Record<'low' | 'medium' | 'high' | 'xhigh' | 'max', number>> = {
	low: 2048,
	medium: 8192,
	high: 24576,
	xhigh: 32768,
	max: 49152,
};

/** Anthropic extended thinking 최소 예산 토큰 */
export const ANTHROPIC_MIN_BUDGET_TOKENS = 1024;

/** Gemini 2.5 Pro 최소 사고 예산 토큰 (0 비활성화 불가) */
export const GEMINI_25_PRO_MIN_BUDGET_TOKENS = 128;

/** Gemini 2.5 Flash-Lite 활성화 시 최소 사고 예산 토큰 */
export const GEMINI_25_FLASH_LITE_MIN_BUDGET_TOKENS = 512;

/** Gemini 2.5 Flash / Flash-Lite 최대 사고 예산 토큰 */
export const GEMINI_25_FLASH_MAX_BUDGET_TOKENS = 24576;

/** Gemini 2.5 Pro 최대 사고 예산 토큰 */
export const GEMINI_25_PRO_MAX_BUDGET_TOKENS = 32768;

/** Gemini 2.5 최대 출력 토큰 상한 */
export const GEMINI_25_MAX_OUTPUT_TOKENS = 65536;

export type ReasoningSupportMode =
	| 'openai_effort'
	| 'anthropic_manual'
	| 'anthropic_adaptive_46'
	| 'anthropic_adaptive_47'
	| 'gemini_budget'
	| 'gemini_level'
	| 'deepseek_effort'
	| 'xai_effort'
	| 'groq_effort';

export interface ModelReasoningSupport {
	supported: boolean;
	provider?: 'openai' | 'anthropic' | 'google' | 'deepseek' | 'xai' | 'groq';
	mode?: ReasoningSupportMode;
	/** 사용자가 수동 budgetTokens를 지정했을 때 실제 적용되는 모델인지 여부 */
	supportsCustomBudget: boolean;
}

export type EffectiveReasoningSummaryKey =
	| 'summaryAuto'
	| 'summaryOffOpenAIUnsupported'
	| 'summaryOffOpenAIMinimal'
	| 'summaryOffOpenAINone'
	| 'summaryOffAnthropic'
	| 'summaryOffAnthropicBetweenTools'
	| 'summaryOffAnthropicUnsupported'
	| 'summaryOffGeminiZero'
	| 'summaryOffGeminiProMin'
	| 'summaryOffGeminiLevel'
	| 'summaryOffDeepSeek'
	| 'summaryOpenAIEffort'
	| 'summaryAnthropicManual'
	| 'summaryAnthropicAdaptive'
	| 'summaryGeminiBudget'
	| 'summaryGeminiLevel'
	| 'summaryDeepSeekEffort'
	| 'summaryXaiEffort'
	| 'summaryOffXaiNone'
	| 'summaryOffXaiUnsupported'
	| 'summaryGroqEffort'
	| 'summaryOffGroqNone'
	| 'summaryOffGroqUnsupported';

export interface EffectiveReasoningDescription {
	key: EffectiveReasoningSummaryKey;
	params?: Record<string, string | number>;
}

export interface ResolvedAnthropicThinking {
	thinking:
		| { type: 'disabled' }
		| { type: 'between_tools' }
		| { type: 'enabled'; budget_tokens: number }
		| { type: 'adaptive'; display?: 'summarized' | 'omitted' };
	outputConfig?: { effort: 'low' | 'medium' | 'high' | 'xhigh' | 'max' };
	/** thinking 활성 시 temperature 파라미터 생략 여부 */
	omitTemperature: boolean;
	/** max_tokens > budget_tokens 제약을 충족하기 위해 보정된 max_tokens */
	adjustedMaxTokens?: number;
}

export interface ResolvedGeminiThinkingConfig {
	thinkingBudget?: number;
	thinkingLevel?: 'minimal' | 'low' | 'medium' | 'high' | 'xhigh';
	includeThoughts?: boolean;
	/** Gemini 2.5에서 thinkingBudget >= maxOutputTokens로 인한 응답 잘림을 막기 위해 상향 보정된 maxOutputTokens */
	adjustedMaxOutputTokens?: number;
}

export interface ResolvedDeepSeekReasoning {
	thinking?: { type: 'enabled' | 'disabled' };
	reasoning_effort?: 'none' | 'low' | 'high' | 'max';
}

// ─── OpenAI 모델 분류 및 매핑 ─────────────────────────────────────────────────

const OPENAI_NON_REASONING_REGEX = /embed|audio|realtime|image|tts|whisper|dall-e|transcribe|search|chat/i;

/**
 * OpenAI 추론 계열 페이로드 규칙(`max_completion_tokens` 사용, `temperature`/`stop` 생략)을 따르는 모델 여부.
 * (`o1-mini`, `o1-preview` 포함)
 */
export function isOpenAIReasoningParamStyleModel(model: string): boolean {
	const trimmed = model.trim();
	if (!trimmed || OPENAI_NON_REASONING_REGEX.test(trimmed)) return false;
	return /(?:^|\/)(o\d|gpt-(?:[5-9]|[1-9]\d))(?:[-._]|$)/i.test(trimmed);
}

/** OpenAI 추론(`reasoning_effort`) 지원 모델 여부 (`o1-mini`, `o1-preview`, `*-chat-latest` 제외) */
export function isOpenAIReasoningModel(model: string): boolean {
	const trimmed = model.trim();
	if (!isOpenAIReasoningParamStyleModel(trimmed)) return false;
	if (/(?:^|\/)o1-(?:mini|preview)(?:[-._]|$)/i.test(trimmed)) return false;
	return true;
}

/** OpenAI Pro 추론 변형(`gpt-5.2-pro`, `gpt-6-pro` 등 `medium` 이상만 허용) 판별 (`gpt-5-pro`는 2026-12-11 종료) */
function isOpenAIProReasoningModel(model: string): boolean {
	return /(?:^|\/)gpt-[5-9](?:\.\d+)?[-._]pro(?:[-._]|$)/i.test(model.trim());
}

/** GPT-6+ 세대 (`none`/`minimal` 미지원, `xhigh`/`max` 지원)인지 판별 */
function isOpenAIGpt6Plus(model: string): boolean {
	return /(?:^|\/)gpt-(?:[6-9]|[1-9]\d)(?:[-._]|$)/i.test(model);
}

/** GPT-5.1 / 5.2+ 세대 (`reasoning_effort: 'none'` 지원, GPT-6+ 제외)인지 판별 */
function isOpenAIGpt51Plus(model: string): boolean {
	return /(?:^|\/)gpt-5\.[1-9]\d*(?:[-._]|$)/i.test(model);
}

/** GPT-5.2+ 또는 GPT-6+ 등 `xhigh` 확장 강도를 지원하는 세대인지 판별 */
function supportsOpenAIExtendedEffort(model: string): boolean {
	return /(?:^|\/)(?:gpt-5\.[2-9]\d*|gpt-(?:[6-9]|[1-9]\d))(?:[-._]|$)/i.test(model);
}

/** GPT-5.0 계열(`minimal` 지원, `none` 미지원)인지 판별 */
function isOpenAIGpt50(model: string): boolean {
	return !isOpenAIGpt51Plus(model) && !isOpenAIGpt6Plus(model) && /(?:^|\/)gpt-5(?:[-._]|$)/i.test(model);
}

/** Chat Completions API에서 reasoning_effort: 'max'를 거부하는 GPT-6.3 Astra 판별 */
function isOpenAIGpt63Astra(model: string): boolean {
	return /(?:^|\/)gpt-6\.3-astra(?:[-._]|$)/i.test(model.trim());
}

/** OpenAI Responses API(`/v1/responses`) 사용 대상 모델(GPT-6+ 계열 및 `*-pro` 추론 변형)인지 판별합니다. */
export function shouldUseOpenAIResponsesApi(model: string): boolean {
	const trimmed = model.trim();
	if (!isOpenAIReasoningModel(trimmed)) return false;
	return isOpenAIGpt6Plus(trimmed) || isOpenAIProReasoningModel(trimmed);
}

/**
 * OpenAI Chat Completions / Responses API용 `reasoning_effort` 값을 결정합니다.
 * 미지원 모델이거나 `'auto'`, 또는 o-시리즈/Pro 변형/GPT-6+의 `'off'` 요청 시 `undefined`를 반환합니다.
 * (`apiMode === 'responses'`에서는 `gpt-6.3-astra`의 `'max'`를 그대로 허용)
 */
export function resolveOpenAIReasoningEffort(
	model: string,
	reasoning?: ReasoningOptions,
	apiMode: 'chat_completions' | 'responses' = 'chat_completions',
): 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max' | undefined {
	if (!reasoning || reasoning.effort === 'auto') return undefined;
	if (!isOpenAIReasoningModel(model)) return undefined;

	const shouldDowngradeGpt63Max = apiMode === 'chat_completions' && isOpenAIGpt63Astra(model);

	if (isOpenAIProReasoningModel(model)) {
		// gpt-5.2-pro / gpt-6-pro 등은 off(none/minimal) 및 low를 지원하지 않아 medium 이상만 전송
		if (reasoning.effort === 'off') return undefined;
		if (reasoning.effort === 'low') return 'medium';
		if (reasoning.effort === 'xhigh' || reasoning.effort === 'max') {
			return isOpenAIGpt6Plus(model)
				? (reasoning.effort === 'max' && shouldDowngradeGpt63Max ? 'xhigh' : reasoning.effort)
				: supportsOpenAIExtendedEffort(model)
					? 'xhigh'
					: 'high';
		}
		return reasoning.effort;
	}

	if (reasoning.effort === 'off') {
		// GPT-6 계열(Astra/Sol 등)은 'none'/'minimal' 전송 시 HTTP 400 → 파라미터 생략
		if (isOpenAIGpt6Plus(model)) return undefined;
		if (isOpenAIGpt51Plus(model)) return 'none';
		if (isOpenAIGpt50(model)) return 'minimal';
		// o1/o3/o4 시리즈는 off(none/minimal) 미지원 → 생략하여 HTTP 400 방지
		return undefined;
	}

	if (reasoning.effort === 'xhigh' || reasoning.effort === 'max') {
		if (isOpenAIGpt6Plus(model)) {
			// gpt-6.3-astra Chat Completions는 'max'를 HTTP 400으로 거부 → 선제적으로 'xhigh' 매핑
			if (reasoning.effort === 'max' && shouldDowngradeGpt63Max) return 'xhigh';
			return reasoning.effort;
		}
		if (supportsOpenAIExtendedEffort(model)) return 'xhigh';
		return 'high';
	}

	return reasoning.effort;
}

// ─── Anthropic 모델 분류 및 매핑 ──────────────────────────────────────────────

/** Claude Opus 5.5+ 항상-적응형 모델 (`disabled` 및 `between_tools` 모두 HTTP 400) 판별 */
export function isAnthropicOpus55PlusModel(model: string): boolean {
	return /^claude-opus-(?:5[-.](?:[5-9]|\d{2})|[6-9])(?:[-._]|$)/i.test(model.trim());
}

/** Claude Sonnet 5.5 전용 모델 (`between_tools`는 오직 claude-sonnet-5-5에서만 허용) 판별 */
export function isAnthropicSonnet55OnlyModel(model: string): boolean {
	return /^claude-sonnet-5[-.]5(?:[-._]|$)/i.test(model.trim());
}

/** @deprecated `isAnthropicSonnet55OnlyModel` 사용 권장 — `claude-sonnet-5-6` 이상은 always-on 모델 */
export function isAnthropicSonnet55PlusModel(model: string): boolean {
	return /^claude-sonnet-(?:5[-.](?:[5-9]|\d{2})|[6-9])(?:[-._]|$)/i.test(model.trim());
}

/** Anthropic always-on 적응형 사고 모델 (`disabled` 및 `between_tools` 모두 HTTP 400) 판별 */
export function isAnthropicAlwaysOnThinkingModel(model: string): boolean {
	const trimmed = model.trim();
	return (
		isAnthropicOpus55PlusModel(trimmed) ||
		/^claude-sonnet-(?:5[-.](?:[6-9]|\d{2})|[6-9])(?:[-._]|$)/i.test(trimmed) ||
		/^claude-(?:fable|mythos)-[5-9](?:[-._]|$)/i.test(trimmed)
	);
}

/** Claude 4.7+ 및 5+/Fable/Mythos 세대 (adaptive + display: 'summarized' 전용, enabled/budget_tokens 전송 시 400; OpenRouter 접두사 허용) */
export function isAnthropicAdaptiveOnlyModel(model: string): boolean {
	return /(?:^|\/)claude-(?:(?:opus|sonnet|haiku|fable|mythos)-)?(?:4[-.](?:[7-9]|\d{2})(?:[-._]|$)|[5-9](?:[-._]|$))/i.test(
		model.trim(),
	);
}

/** Claude 4.6 전환 세대 (adaptive + output_config.effort 권장, 수동 budget_tokens도 호환) */
export function isAnthropicClaude46Model(model: string): boolean {
	return /^claude-(?:(?:opus|sonnet|haiku)-)?4[-.]6(?:[-._]|$)/i.test(model.trim());
}

/** Claude 3.7 ~ 4.5 세대 (수동 enabled + budget_tokens 전용) */
export function isAnthropicManualThinkingModel(model: string): boolean {
	const trimmed = model.trim();
	if (isAnthropicAdaptiveOnlyModel(trimmed) || isAnthropicClaude46Model(trimmed)) {
		return false;
	}
	return /^claude-(?:(?:opus|sonnet|haiku)-)?(?:3[-.]7|4)(?:[-._]|$)/i.test(trimmed);
}

/** Anthropic thinking 지원 모델 여부 */
export function isAnthropicThinkingModel(model: string): boolean {
	return (
		isAnthropicAdaptiveOnlyModel(model) ||
		isAnthropicClaude46Model(model) ||
		isAnthropicManualThinkingModel(model)
	);
}

/** Anthropic 모델별 최대 max_tokens 상한을 반환합니다. (claude-opus-4/4.1: 32k, 4.6+/5+/Fable/Mythos: 128k, 기타 3.7~4.5: 64k) */
export function getAnthropicMaxOutputLimit(model: string): number {
	const trimmed = model.trim();
	if (isAnthropicClaude46Model(trimmed) || isAnthropicAdaptiveOnlyModel(trimmed)) {
		return 128000;
	}
	if (
		/^claude-opus-4(?:[-.]1)?(?:[-._]|$)/i.test(trimmed) &&
		!/^claude-opus-4[-.](?:[2-9]|\d{2})(?:[-._]|$)/i.test(trimmed)
	) {
		return 32000;
	}
	return 64000;
}

/** 유효한 수동 budget_tokens 값을 모델별 허용 범위 [1024, maxLimit - 1024] 내 정수로 정규화 */
function resolveAnthropicManualBudget(
	model: string,
	effort: 'low' | 'medium' | 'high' | 'xhigh' | 'max',
	budgetTokens?: number,
): number {
	const maxLimit = getAnthropicMaxOutputLimit(model);
	const maxAllowedBudget = Math.max(ANTHROPIC_MIN_BUDGET_TOKENS, maxLimit - ANTHROPIC_MIN_BUDGET_TOKENS);
	const raw = typeof budgetTokens === 'number' && budgetTokens > 0
		? Math.floor(budgetTokens)
		: REASONING_BUDGET_PRESETS[effort];
	return Math.max(ANTHROPIC_MIN_BUDGET_TOKENS, Math.min(maxAllowedBudget, raw));
}

/** budget_tokens보다 max_tokens가 작거나 같으면 HTTP 400이 발생하므로 모델 상한 내에서 안전하게 보정 */
function adjustMaxTokensForBudget(requestedMaxTokens: number, budgetTokens: number, model: string): number {
	const maxLimit = getAnthropicMaxOutputLimit(model);
	if (requestedMaxTokens >= budgetTokens + ANTHROPIC_MIN_BUDGET_TOKENS) {
		return Math.min(maxLimit, requestedMaxTokens);
	}
	const answerReserve = Math.max(ANTHROPIC_MIN_BUDGET_TOKENS, Math.min(requestedMaxTokens, 4096));
	return Math.min(maxLimit, budgetTokens + answerReserve);
}

/**
 * Anthropic Messages API용 `thinking`, `output_config`, `max_tokens` 보정값을 결정합니다.
 */
export function resolveAnthropicThinking(
	model: string,
	reasoning?: ReasoningOptions,
	requestedMaxTokens = 4096,
): ResolvedAnthropicThinking | undefined {
	if (!reasoning || reasoning.effort === 'auto') return undefined;
	if (!isAnthropicThinkingModel(model)) return undefined;

	if (reasoning.effort === 'off') {
		// Opus 5.5+, Sonnet 5.6+, Fable/Mythos 5+는 always-on이라 disabled/between_tools 모두 HTTP 400 → 파라미터 생략
		if (isAnthropicAlwaysOnThinkingModel(model)) {
			return undefined;
		}
		// Claude Sonnet 5.5는 disabled 시 HTTP 400 → between_tools로 사전 사고만 비활성화 (xhigh/max와 조합 금지)
		if (isAnthropicSonnet55OnlyModel(model)) {
			return {
				thinking: { type: 'between_tools' },
				omitTemperature: true,
			};
		}
		return {
			thinking: { type: 'disabled' },
			omitTemperature: false,
		};
	}

	const effort = reasoning.effort;

	if (isAnthropicAdaptiveOnlyModel(model)) {
		// Claude 4.7+ 기본 display는 omitted이므로 UI 표시를 위해 summarized를 명시
		return {
			thinking: { type: 'adaptive', display: 'summarized' },
			outputConfig: { effort },
			omitTemperature: true,
		};
	}

	if (isAnthropicClaude46Model(model)) {
		if (typeof reasoning.budgetTokens === 'number' && reasoning.budgetTokens > 0) {
			const budget = resolveAnthropicManualBudget(model, effort, reasoning.budgetTokens);
			return {
				thinking: { type: 'enabled', budget_tokens: budget },
				omitTemperature: true,
				adjustedMaxTokens: adjustMaxTokensForBudget(requestedMaxTokens, budget, model),
			};
		}
		// Claude 4.6은 effort: 'max' 지원, 'xhigh'만 미지원 → 'xhigh'만 'high'로 안전 매핑
		const effort46: 'low' | 'medium' | 'high' | 'max' =
			effort === 'xhigh' ? 'high' : effort;
		return {
			thinking: { type: 'adaptive' },
			outputConfig: { effort: effort46 },
			omitTemperature: true,
		};
	}

	// Claude 3.7 ~ 4.5 수동 모드
	const budget = resolveAnthropicManualBudget(model, effort, reasoning.budgetTokens);
	return {
		thinking: { type: 'enabled', budget_tokens: budget },
		omitTemperature: true,
		adjustedMaxTokens: adjustMaxTokensForBudget(requestedMaxTokens, budget, model),
	};
}

// ─── Google Gemini 모델 분류 및 매핑 ───────────────────────────────────────────

const GEMINI_NON_CHAT_REGEX = /embed|imagen|veo|tts|aqa|robotics|image|audio/i;

function cleanGeminiModelName(model: string): string {
	return model.replace(/^models\//i, '').trim();
}

/** Gemini 4.x+ 세대 (`minimal` 미지원, `low`~`xhigh` 지원) 판별 — `-4-` 없는 코드네임 포함 */
export function isGemini4PlusModel(cleanModel: string): boolean {
	return /^gemini-(?:(?:[4-9]|\d{2})|helium|carbon|neon|hydrogen)(?:[-._]|$)/i.test(cleanModel);
}

/** Gemini 3.x / 4.x+ 세대 (`thinkingLevel` 사용) 판별 */
export function isGemini3PlusModel(model: string): boolean {
	const clean = cleanGeminiModelName(model);
	if (!clean || GEMINI_NON_CHAT_REGEX.test(clean)) return false;
	return isGemini4PlusModel(clean) || /^gemini-3(?:[-._]|$)/i.test(clean);
}

/** Gemini 2.5 세대 (`thinkingBudget` 사용) 판별 */
export function isGemini25Model(model: string): boolean {
	const clean = cleanGeminiModelName(model);
	if (!clean || GEMINI_NON_CHAT_REGEX.test(clean)) return false;
	return /^gemini-2\.5(?:[-._]|$)/i.test(clean);
}

function isGeminiProVariant(cleanModel: string): boolean {
	return /(?:^|[-._])pro(?:[-._]|$)/i.test(cleanModel);
}

function isGemini30ProOnly(cleanModel: string): boolean {
	return /^gemini-3(?:[-._]0)?[-._]pro(?:[-._]|$)/i.test(cleanModel);
}

/** Gemini `thinkingLevel: 'xhigh'` 지원 모델 (neon, helium, hydrogen 계열; carbon 제외) 판별 */
function isGeminiXHighSupportedModel(cleanModel: string): boolean {
	if (/^gemini-(?:4[-._])?carbon(?:[-._]|$)/i.test(cleanModel)) {
		return false;
	}
	return /^gemini-(?:(?:4[-._])?(?:neon|helium|hydrogen)|(?:[5-9]|\d{2}))(?:[-._]|$)/i.test(cleanModel);
}

/** Gemini `thinkingLevel: 'minimal'` 지원 모델 (helium, 3.6-flash, 3-flash*, 3.0-flash*; 3.8-flash/3.7-flash/pro/carbon/neon/hydrogen 제외) 판별 */
function isGeminiMinimalSupportedModel(cleanModel: string): boolean {
	if (/^gemini-(?:4[-._])?helium(?:[-._]|$)/i.test(cleanModel) && !/^gemini-4[-._]helium/i.test(cleanModel)) {
		return true;
	}
	return /^gemini-3(?:[-._](?:0|6))?[-._]flash(?:[-._]|$)/i.test(cleanModel);
}

/** Gemini 3.5+ / 4+ 세대 (`temperature` 파라미터 deprecated/무시 또는 일부 변형 HTTP 400) 판별 */
export function isGeminiTempDeprecatedModel(model: string): boolean {
	const clean = cleanGeminiModelName(model);
	if (!clean || GEMINI_NON_CHAT_REGEX.test(clean)) return false;
	return isGemini4PlusModel(clean) || /^gemini-3\.(?:[5-9]|\d{2,})(?:[-._]|$)/i.test(clean);
}

/**
 * Google Gemini REST API용 `generationConfig.thinkingConfig`를 결정합니다.
 * 세대에 따라 `thinkingBudget`(2.5)과 `thinkingLevel`(3+)을 배타적으로 생성합니다.
 */
export function resolveGeminiThinkingConfig(
	model: string,
	reasoning?: ReasoningOptions,
	requestedMaxOutputTokens?: number,
): ResolvedGeminiThinkingConfig | undefined {
	if (!reasoning || reasoning.effort === 'auto') return undefined;
	const clean = cleanGeminiModelName(model);
	const isPro = isGeminiProVariant(clean);

	if (isGemini3PlusModel(clean)) {
		if (reasoning.effort === 'off') {
			// minimal 미지원 모델(gemini-3.8-flash, gemini-4-carbon/neon/hydrogen, pro 등)은 low로 안전 매핑
			return {
				thinkingLevel: isGeminiMinimalSupportedModel(clean) ? 'minimal' : 'low',
			};
		}
		let level: 'minimal' | 'low' | 'medium' | 'high' | 'xhigh';
		if (reasoning.effort === 'xhigh' || reasoning.effort === 'max') {
			// xhigh 미지원 모델(gemini-4-carbon, gemini-3.x)은 high로 안전 하향
			level = isGeminiXHighSupportedModel(clean) ? 'xhigh' : 'high';
		} else if (isGemini30ProOnly(clean) && reasoning.effort === 'medium') {
			// 초기 gemini-3-pro는 medium 미지원 가능성 → high로 안전 매핑
			level = 'high';
		} else {
			level = reasoning.effort;
		}
		return {
			thinkingLevel: level,
			includeThoughts: true,
		};
	}

	if (isGemini25Model(clean)) {
		if (reasoning.effort === 'off') {
			return {
				thinkingBudget: isPro ? GEMINI_25_PRO_MIN_BUDGET_TOKENS : 0,
			};
		}
		const isFlashLite = /flash[-._]lite/i.test(clean);
		const minBudget = isPro
			? GEMINI_25_PRO_MIN_BUDGET_TOKENS
			: isFlashLite
				? GEMINI_25_FLASH_LITE_MIN_BUDGET_TOKENS
				: 1;
		const maxBudget = isPro ? GEMINI_25_PRO_MAX_BUDGET_TOKENS : GEMINI_25_FLASH_MAX_BUDGET_TOKENS;
		const rawBudget =
			typeof reasoning.budgetTokens === 'number' && reasoning.budgetTokens > 0
				? Math.floor(reasoning.budgetTokens)
				: REASONING_BUDGET_PRESETS[reasoning.effort];
		const budget = Math.max(minBudget, Math.min(maxBudget, rawBudget));

		let adjustedMaxOutputTokens: number | undefined;
		if (
			typeof requestedMaxOutputTokens === 'number' &&
			requestedMaxOutputTokens > 0 &&
			requestedMaxOutputTokens <= budget
		) {
			const answerReserve = Math.max(1024, Math.min(requestedMaxOutputTokens, 4096));
			adjustedMaxOutputTokens = Math.min(GEMINI_25_MAX_OUTPUT_TOKENS, budget + answerReserve);
		}

		return {
			thinkingBudget: budget,
			includeThoughts: true,
			...(adjustedMaxOutputTokens !== undefined ? { adjustedMaxOutputTokens } : {}),
		};
	}

	return undefined;
}

// ─── DeepSeek 모델 매핑 ────────────────────────────────────────────────────────

/**
 * DeepSeek API용 `thinking` 및 `reasoning_effort` 파라미터를 결정합니다.
 * `auto`이거나 미지정이면 `undefined`를 반환해 모델 기본값을 유지합니다.
 */
export function resolveDeepSeekReasoning(
	_model: string,
	reasoning?: ReasoningOptions,
): ResolvedDeepSeekReasoning | undefined {
	if (!reasoning || reasoning.effort === 'auto') return undefined;

	switch (reasoning.effort) {
		case 'off':
			return { thinking: { type: 'disabled' } };
		case 'low':
			return { thinking: { type: 'enabled' }, reasoning_effort: 'low' };
		case 'medium':
		case 'high':
		case 'xhigh':
			return { thinking: { type: 'enabled' }, reasoning_effort: 'high' };
		case 'max':
			return { thinking: { type: 'enabled' }, reasoning_effort: 'max' };
	}
}

// ─── xAI (Grok) 모델 분류 및 매핑 ──────────────────────────────────────────────

/** xAI Grok 4+ 세대(`stop` 파라미터 미지원)인지 판별합니다. */
export function isXaiGrok4PlusModel(model: string): boolean {
	return /(?:^|\/)grok-(?:[4-9]|\d{2})(?:[-._]|$)/i.test(model.trim());
}

/** xAI `reasoning_effort` 지원 모델(Grok 4.20 / 4.3+ / 5+)인지 판별합니다. */
export function isXaiReasoningModel(model: string): boolean {
	return /(?:^|\/)grok-(?:4[.-](?:[3-9]|20)|[5-9])(?:[-._]|$)/i.test(model.trim());
}

/**
 * xAI Chat Completions API용 `reasoning_effort` 값을 결정합니다.
 * - `none`: grok-4.3 전용 (4.5+/4.20/5-beta는 생략)
 * - `xhigh`: grok-4.6/4.7/4.20-multi-agent/5+ 지원
 * - `max`: grok-5+ 지원 (4.6/4.7/4.20은 xhigh, 그 외는 high)
 * - `high`: grok-4.3 포함 지원 모델 전체 허용
 */
export function resolveXaiReasoningEffort(
	model: string,
	reasoning?: ReasoningOptions,
): 'none' | 'low' | 'medium' | 'high' | 'xhigh' | 'max' | undefined {
	if (!reasoning || reasoning.effort === 'auto') return undefined;
	if (!isXaiReasoningModel(model)) return undefined;

	const trimmed = model.trim();
	const isGrok43 = /(?:^|\/)grok-4[.-]3(?:[-._]|$)/i.test(trimmed);
	const isGrok5Plus = /(?:^|\/)grok-[5-9](?:[-._]|$)/i.test(trimmed);
	const supportsXHigh = /(?:^|\/)grok-(?:4[.-](?:[6-9]|20)|[5-9])(?:[-._]|$)/i.test(trimmed);

	if (reasoning.effort === 'off') {
		return isGrok43 ? 'none' : undefined;
	}
	if (reasoning.effort === 'max') {
		return isGrok5Plus ? 'max' : supportsXHigh ? 'xhigh' : 'high';
	}
	if (reasoning.effort === 'xhigh') {
		return supportsXHigh ? 'xhigh' : 'high';
	}
	return reasoning.effort;
}

// ─── Groq 모델 분류 및 매핑 ────────────────────────────────────────────────────

const GROQ_NON_REASONING_REGEX = /whisper|tts|embed|guard/i;

export interface ResolvedGroqReasoning {
	reasoning_effort: 'none' | 'low' | 'medium' | 'high';
	reasoning_format?: 'parsed';
	include_reasoning?: boolean;
}

/** Groq 공식 추론 파라미터 지원 모델(`gpt-oss`, `qwen3`, `minimax-m2.7`, `muse-spark-open`)인지 판별합니다. */
export function isGroqReasoningModel(model: string): boolean {
	const trimmed = model.trim();
	if (!trimmed || GROQ_NON_REASONING_REGEX.test(trimmed)) return false;
	return /(?:^|\/)(?:gpt-oss|qwen3|minimax-m2[.-]7|muse-spark-open)/i.test(trimmed);
}

/** Groq OpenAI gpt-oss 계열(`none` 미지원, `include_reasoning` 사용)인지 판별합니다. */
function isGroqGptOssModel(model: string): boolean {
	return /(?:^|\/)gpt-oss(?:[-._]|$)/i.test(model.trim());
}

/**
 * Groq API용 `reasoning_effort` 및 `reasoning_format` / `include_reasoning` 파라미터를 결정합니다.
 */
export function resolveGroqReasoning(
	model: string,
	reasoning?: ReasoningOptions,
): ResolvedGroqReasoning | undefined {
	if (!reasoning || reasoning.effort === 'auto') return undefined;
	if (!isGroqReasoningModel(model)) return undefined;

	if (isGroqGptOssModel(model)) {
		// gpt-oss는 'none'을 HTTP 400으로 거부하며 reasoning_format 대신 include_reasoning 사용
		if (reasoning.effort === 'off') return undefined;
		const effort: 'low' | 'medium' | 'high' =
			reasoning.effort === 'xhigh' || reasoning.effort === 'max' ? 'high' : reasoning.effort;
		return { reasoning_effort: effort, include_reasoning: true };
	}

	if (reasoning.effort === 'off') {
		return { reasoning_effort: 'none' };
	}
	const effort: 'low' | 'medium' | 'high' =
		reasoning.effort === 'xhigh' || reasoning.effort === 'max' ? 'high' : reasoning.effort;
	return { reasoning_effort: effort, reasoning_format: 'parsed' };
}

// ─── 로컬 OpenAI 호환 서버 매핑 ───────────────────────────────────────────────

/**
 * 로컬 OpenAI 호환 서버(Ollama, LM Studio 등) `/v1/chat/completions`용 `reasoning_effort` 값을 결정합니다.
 * `auto`이거나 미지정이면 `undefined`를 반환해 서버 기본값을 유지하고, `off`는 `'none'`으로 매핑합니다.
 */
export function resolveLocalReasoningEffort(
	reasoning?: ReasoningOptions,
): 'none' | 'low' | 'medium' | 'high' | undefined {
	if (!reasoning || reasoning.effort === 'auto') return undefined;
	if (reasoning.effort === 'off') return 'none';
	if (reasoning.effort === 'xhigh' || reasoning.effort === 'max') return 'high';
	return reasoning.effort;
}

// ─── UI 지원 여부 판별 & 요약 설명 ────────────────────────────────────────────

/**
 * 선택된 프로바이더 타입과 모델 ID가 API 추론 제어를 지원하는지 반환합니다.
 * OpenAI, Anthropic, Google Gemini, DeepSeek 직접 API를 지원하며, OpenRouter/로컬/CLI는 false를 반환합니다.
 */
export function getModelReasoningSupport(
	providerType: ProviderType | undefined,
	modelId: string | undefined,
): ModelReasoningSupport {
	if (!providerType || !modelId) {
		return { supported: false, supportsCustomBudget: false };
	}

	if (providerType === 'deepseek') {
		return {
			supported: true,
			provider: 'deepseek',
			mode: 'deepseek_effort',
			supportsCustomBudget: false,
		};
	}

	if (providerType === 'xai') {
		if (!isXaiReasoningModel(modelId)) {
			return { supported: false, supportsCustomBudget: false };
		}
		return {
			supported: true,
			provider: 'xai',
			mode: 'xai_effort',
			supportsCustomBudget: false,
		};
	}

	if (providerType === 'groq') {
		if (!isGroqReasoningModel(modelId)) {
			return { supported: false, supportsCustomBudget: false };
		}
		return {
			supported: true,
			provider: 'groq',
			mode: 'groq_effort',
			supportsCustomBudget: false,
		};
	}

	if (providerType === 'openai') {
		if (!isOpenAIReasoningModel(modelId)) {
			return { supported: false, supportsCustomBudget: false };
		}
		return {
			supported: true,
			provider: 'openai',
			mode: 'openai_effort',
			supportsCustomBudget: false,
		};
	}

	if (providerType === 'anthropic') {
		if (isAnthropicAdaptiveOnlyModel(modelId)) {
			return {
				supported: true,
				provider: 'anthropic',
				mode: 'anthropic_adaptive_47',
				supportsCustomBudget: false,
			};
		}
		if (isAnthropicClaude46Model(modelId)) {
			return {
				supported: true,
				provider: 'anthropic',
				mode: 'anthropic_adaptive_46',
				supportsCustomBudget: true,
			};
		}
		if (isAnthropicManualThinkingModel(modelId)) {
			return {
				supported: true,
				provider: 'anthropic',
				mode: 'anthropic_manual',
				supportsCustomBudget: true,
			};
		}
		return { supported: false, supportsCustomBudget: false };
	}

	if (providerType === 'google') {
		if (isGemini3PlusModel(modelId)) {
			return {
				supported: true,
				provider: 'google',
				mode: 'gemini_level',
				supportsCustomBudget: false,
			};
		}
		if (isGemini25Model(modelId)) {
			return {
				supported: true,
				provider: 'google',
				mode: 'gemini_budget',
				supportsCustomBudget: true,
			};
		}
		return { supported: false, supportsCustomBudget: false };
	}

	return { supported: false, supportsCustomBudget: false };
}

/** 주어진 모델 목록(예: Split Chat 슬롯) 중 추론 제어를 지원하는 모델이 하나라도 있는지 확인 */
export function isAnyModelReasoningSupported(
	targets: ReadonlyArray<{ providerType?: ProviderType; modelId?: string }>,
): boolean {
	return targets.some((t) => getModelReasoningSupport(t.providerType, t.modelId).supported);
}

/** 팝오버 하단 안내용: 현재 모델에 실제로 전송될 추론 파라미터 요약을 반환 */
export function describeEffectiveReasoning(
	providerType: ProviderType | undefined,
	modelId: string | undefined,
	effort: ReasoningEffort,
	budgetTokens = 0,
): EffectiveReasoningDescription {
	if (effort === 'auto') {
		return { key: 'summaryAuto' };
	}

	const support = getModelReasoningSupport(providerType, modelId);
	if (!support.supported || !modelId) {
		return { key: 'summaryAuto' };
	}

	const reasoning: ReasoningOptions = {
		effort,
		...(budgetTokens > 0 ? { budgetTokens } : {}),
	};

	if (support.provider === 'openai') {
		const apiMode = shouldUseOpenAIResponsesApi(modelId) ? 'responses' : 'chat_completions';
		const resolved = resolveOpenAIReasoningEffort(modelId, reasoning, apiMode);
		if (!resolved) {
			return { key: 'summaryOffOpenAIUnsupported' };
		}
		if (resolved === 'minimal') return { key: 'summaryOffOpenAIMinimal' };
		if (resolved === 'none') return { key: 'summaryOffOpenAINone' };
		return { key: 'summaryOpenAIEffort', params: { effort: resolved } };
	}

	if (support.provider === 'anthropic') {
		const resolved = resolveAnthropicThinking(modelId, reasoning);
		if (!resolved) {
			return { key: 'summaryOffAnthropicUnsupported' };
		}
		if (resolved.thinking.type === 'between_tools') {
			return { key: 'summaryOffAnthropicBetweenTools' };
		}
		if (resolved.thinking.type === 'disabled') {
			return { key: 'summaryOffAnthropic' };
		}
		if (resolved.thinking.type === 'enabled') {
			return {
				key: 'summaryAnthropicManual',
				params: { budget: resolved.thinking.budget_tokens.toLocaleString() },
			};
		}
		return {
			key: 'summaryAnthropicAdaptive',
			params: { effort: resolved.outputConfig?.effort ?? effort },
		};
	}

	if (support.provider === 'deepseek') {
		const resolved = resolveDeepSeekReasoning(modelId, reasoning);
		if (!resolved) return { key: 'summaryAuto' };
		if (resolved.thinking?.type === 'disabled') {
			return { key: 'summaryOffDeepSeek' };
		}
		return {
			key: 'summaryDeepSeekEffort',
			params: { effort: resolved.reasoning_effort ?? effort },
		};
	}

	if (support.provider === 'xai') {
		const resolved = resolveXaiReasoningEffort(modelId, reasoning);
		if (!resolved) {
			return effort === 'off' ? { key: 'summaryOffXaiUnsupported' } : { key: 'summaryAuto' };
		}
		if (resolved === 'none') return { key: 'summaryOffXaiNone' };
		return {
			key: 'summaryXaiEffort',
			params: { effort: resolved },
		};
	}

	if (support.provider === 'groq') {
		const resolved = resolveGroqReasoning(modelId, reasoning);
		if (!resolved) {
			return effort === 'off' ? { key: 'summaryOffGroqUnsupported' } : { key: 'summaryAuto' };
		}
		if (resolved.reasoning_effort === 'none') return { key: 'summaryOffGroqNone' };
		return {
			key: 'summaryGroqEffort',
			params: { effort: resolved.reasoning_effort },
		};
	}

	if (support.provider === 'google') {
		const resolved = resolveGeminiThinkingConfig(modelId, reasoning);
		if (!resolved) return { key: 'summaryAuto' };
		if (resolved.thinkingLevel !== undefined) {
			if (effort === 'off') {
				return { key: 'summaryOffGeminiLevel', params: { level: resolved.thinkingLevel } };
			}
			return { key: 'summaryGeminiLevel', params: { level: resolved.thinkingLevel } };
		}
		if (resolved.thinkingBudget !== undefined) {
			if (effort === 'off') {
				return resolved.thinkingBudget === 0
					? { key: 'summaryOffGeminiZero' }
					: { key: 'summaryOffGeminiProMin' };
			}
			return {
				key: 'summaryGeminiBudget',
				params: { budget: resolved.thinkingBudget.toLocaleString() },
			};
		}
	}

	return { key: 'summaryAuto' };
}

/**
 * 현재 선택된 프로바이더·모델·추론 강도 조합에서 `temperature` 파라미터가
 * API 요청 시 자동으로 생략(미적용)되는지 판별합니다.
 * (`BaseOpenAIProvider` 및 `AnthropicProvider`의 페이로드 규칙과 일치)
 */
export function isTemperatureOmittedForModel(
	providerType: ProviderType | undefined,
	modelId: string | undefined,
	effort: ReasoningEffort = 'auto',
	budgetTokens = 0,
): boolean {
	if (!providerType) return false;
	if (isCliProvider(providerType)) return true;
	if (!modelId) return false;

	if (providerType === 'openai' || providerType === 'openrouter' || providerType === 'custom') {
		return isOpenAIReasoningParamStyleModel(modelId) || isAnthropicAdaptiveOnlyModel(modelId);
	}

	if (providerType === 'anthropic') {
		if (isAnthropicAdaptiveOnlyModel(modelId)) return true;
		const resolved = resolveAnthropicThinking(modelId, {
			effort,
			...(budgetTokens > 0 ? { budgetTokens } : {}),
		});
		return resolved?.omitTemperature === true;
	}

	if (providerType === 'google') {
		return isGeminiTempDeprecatedModel(modelId);
	}

	return false;
}

/**
 * 디버그 로그(`LLMRequestLog.reasoning`)에 기록할 실효 추론/사고 파라미터 요약을 생성합니다.
 * `'auto'`이거나 추론 제어가 적용되지 않는 모델/프로바이더이면 `undefined`를 반환합니다.
 */
export function formatReasoningForDebugLog(
	providerType: string | undefined,
	modelId: string,
	reasoning?: ReasoningOptions,
	requestedMaxTokens = 4096,
): string | undefined {
	if (!reasoning || reasoning.effort === 'auto') return undefined;

	if (providerType === 'openai') {
		if (!isOpenAIReasoningModel(modelId)) return undefined;
		const apiMode = shouldUseOpenAIResponsesApi(modelId) ? 'responses' : 'chat_completions';
		const resolved = resolveOpenAIReasoningEffort(modelId, reasoning, apiMode);
		if (!resolved) return 'off (omitted)';
		return apiMode === 'responses' ? `reasoning.effort=${resolved}` : `reasoning_effort=${resolved}`;
	}

	if (providerType === 'anthropic') {
		const resolved = resolveAnthropicThinking(modelId, reasoning, requestedMaxTokens);
		if (!resolved) {
			if (reasoning.effort === 'off' && isAnthropicAlwaysOnThinkingModel(modelId)) {
				return 'off (omitted)';
			}
			return undefined;
		}
		const parts = [`thinking=${JSON.stringify(resolved.thinking)}`];
		if (resolved.outputConfig) {
			parts.push(`output_config=${JSON.stringify(resolved.outputConfig)}`);
		}
		if (resolved.adjustedMaxTokens && resolved.adjustedMaxTokens !== requestedMaxTokens) {
			parts.push(`max_tokens=${resolved.adjustedMaxTokens}`);
		}
		return parts.join(', ');
	}

	if (providerType === 'google') {
		const resolved = resolveGeminiThinkingConfig(modelId, reasoning);
		if (!resolved) return undefined;
		return `thinkingConfig=${JSON.stringify(resolved)}`;
	}

	if (providerType === 'deepseek') {
		const resolved = resolveDeepSeekReasoning(modelId, reasoning);
		if (!resolved) return undefined;
		const parts: string[] = [];
		if (resolved.thinking) parts.push(`thinking=${JSON.stringify(resolved.thinking)}`);
		if (resolved.reasoning_effort) parts.push(`reasoning_effort=${resolved.reasoning_effort}`);
		return parts.join(', ');
	}

	if (providerType === 'xai') {
		if (!isXaiReasoningModel(modelId)) return undefined;
		const resolved = resolveXaiReasoningEffort(modelId, reasoning);
		if (!resolved) return reasoning.effort === 'off' ? 'off (omitted)' : undefined;
		return `reasoning_effort=${resolved}`;
	}

	if (providerType === 'groq') {
		if (!isGroqReasoningModel(modelId)) return undefined;
		const resolved = resolveGroqReasoning(modelId, reasoning);
		if (!resolved) return reasoning.effort === 'off' ? 'off (omitted)' : undefined;
		const parts = [`reasoning_effort=${resolved.reasoning_effort}`];
		if (resolved.reasoning_format) {
			parts.push(`reasoning_format=${resolved.reasoning_format}`);
		}
		if (resolved.include_reasoning !== undefined) {
			parts.push(`include_reasoning=${resolved.include_reasoning}`);
		}
		return parts.join(', ');
	}

	if (providerType === 'ollama' || providerType === 'lmstudio') {
		const resolved = resolveLocalReasoningEffort(reasoning);
		if (!resolved) return undefined;
		return `reasoning_effort=${resolved}`;
	}

	return undefined;
}

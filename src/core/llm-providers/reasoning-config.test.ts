import { describe, it, expect } from 'vitest';
import {
	isGemini3PlusModel,
	isGemini4PlusModel,
	shouldUseOpenAIResponsesApi,
	resolveOpenAIReasoningEffort,
	resolveAnthropicThinking,
	resolveGeminiThinkingConfig,
	resolveLocalReasoningEffort,
	resolveXaiReasoningEffort,
	resolveGroqReasoning,
	getModelReasoningSupport,
	isAnyModelReasoningSupported,
	describeEffectiveReasoning,
	isTemperatureOmittedForModel,
	formatReasoningForDebugLog,
} from './reasoning-config';

describe('reasoning-config', () => {
	describe('OpenAI reasoning_effort mapping', () => {
		it('auto 이거나 비추론 모델이면 undefined를 반환한다', () => {
			expect(resolveOpenAIReasoningEffort('o3', { effort: 'auto' })).toBeUndefined();
			expect(resolveOpenAIReasoningEffort('gpt-4o', { effort: 'high' })).toBeUndefined();
			expect(resolveOpenAIReasoningEffort('gpt-4.1', { effort: 'medium' })).toBeUndefined();
			expect(resolveOpenAIReasoningEffort('gpt-5-search-api', { effort: 'low' })).toBeUndefined();
			expect(resolveOpenAIReasoningEffort('gpt-5-chat-latest', { effort: 'high' })).toBeUndefined();
			expect(resolveOpenAIReasoningEffort('gpt-5.2-chat-latest', { effort: 'off' })).toBeUndefined();
			expect(resolveOpenAIReasoningEffort('o1-mini', { effort: 'high' })).toBeUndefined();
			expect(resolveOpenAIReasoningEffort('o1-preview', { effort: 'low' })).toBeUndefined();
		});

		it('o1/o3/o4 시리즈는 low/medium/high만 전달하고 off는 생략, xhigh/max는 high로 하향한다', () => {
			expect(resolveOpenAIReasoningEffort('o3-mini', { effort: 'low' })).toBe('low');
			expect(resolveOpenAIReasoningEffort('o4-mini', { effort: 'high' })).toBe('high');
			expect(resolveOpenAIReasoningEffort('o3', { effort: 'off' })).toBeUndefined();
			expect(resolveOpenAIReasoningEffort('o3', { effort: 'xhigh' })).toBe('high');
			expect(resolveOpenAIReasoningEffort('o3', { effort: 'max' })).toBe('high');
		});

		it('gpt-5.0 계열은 off를 minimal로, gpt-5.1+는 off를 none으로 매핑하며 Pro 변형은 off 생략 및 low를 medium으로 보정한다', () => {
			expect(resolveOpenAIReasoningEffort('gpt-5', { effort: 'off' })).toBe('minimal');
			expect(resolveOpenAIReasoningEffort('gpt-5-mini', { effort: 'off' })).toBe('minimal');
			expect(resolveOpenAIReasoningEffort('gpt-5.1', { effort: 'off' })).toBe('none');
			expect(resolveOpenAIReasoningEffort('gpt-5.2-pro', { effort: 'off' })).toBeUndefined();
			expect(resolveOpenAIReasoningEffort('gpt-5.2-pro', { effort: 'low' })).toBe('medium');
			expect(resolveOpenAIReasoningEffort('gpt-5.2-pro', { effort: 'xhigh' })).toBe('xhigh');
			expect(resolveOpenAIReasoningEffort('gpt-5-pro', { effort: 'off' })).toBeUndefined();
			expect(resolveOpenAIReasoningEffort('gpt-5-pro', { effort: 'high' })).toBe('high');
			expect(resolveOpenAIReasoningEffort('gpt-5.2', { effort: 'high' })).toBe('high');
			expect(resolveOpenAIReasoningEffort('gpt-5.2', { effort: 'xhigh' })).toBe('xhigh');
		});

		it('GPT-6 계열은 off 시 reasoning_effort를 생략하고 chat_completions에서는 gpt-6.3-astra의 max를 xhigh로, responses에서는 max 그대로 전달한다', () => {
			expect(resolveOpenAIReasoningEffort('gpt-6-astra', { effort: 'off' })).toBeUndefined();
			expect(resolveOpenAIReasoningEffort('gpt-6.1-sol', { effort: 'off' })).toBeUndefined();
			expect(resolveOpenAIReasoningEffort('gpt-6.2-sol', { effort: 'off' })).toBeUndefined();
			expect(resolveOpenAIReasoningEffort('gpt-6.3-astra', { effort: 'xhigh' })).toBe('xhigh');
			expect(resolveOpenAIReasoningEffort('gpt-6.3-astra', { effort: 'max' }, 'chat_completions')).toBe('xhigh');
			expect(resolveOpenAIReasoningEffort('gpt-6.3-astra', { effort: 'max' }, 'responses')).toBe('max');
			expect(resolveOpenAIReasoningEffort('gpt-6.2-sol', { effort: 'max' })).toBe('max');

			expect(shouldUseOpenAIResponsesApi('gpt-6.3-astra')).toBe(true);
			expect(shouldUseOpenAIResponsesApi('gpt-6.2-sol')).toBe(true);
			expect(shouldUseOpenAIResponsesApi('gpt-5.2-pro')).toBe(true);
			expect(shouldUseOpenAIResponsesApi('gpt-6-chat-latest')).toBe(false);
			expect(shouldUseOpenAIResponsesApi('gpt-5.2')).toBe(false);
			expect(shouldUseOpenAIResponsesApi('o3')).toBe(false);
			expect(shouldUseOpenAIResponsesApi('gpt-4o')).toBe(false);
		});
	});

	describe('Anthropic thinking mapping', () => {
		it('auto 이거나 Claude 3.5 이하 비지원 모델이면 undefined를 반환한다', () => {
			expect(resolveAnthropicThinking('claude-sonnet-4-5', { effort: 'auto' })).toBeUndefined();
			expect(resolveAnthropicThinking('claude-3-5-sonnet-latest', { effort: 'high' })).toBeUndefined();
			expect(resolveAnthropicThinking('claude-3-haiku-20240307', { effort: 'low' })).toBeUndefined();
		});

		it('off 요청 시 모델 세대별로 disabled / between_tools / 생략으로 안전 분기한다', () => {
			expect(resolveAnthropicThinking('claude-opus-4-5', { effort: 'off' })).toEqual({
				thinking: { type: 'disabled' },
				omitTemperature: false,
			});
			expect(resolveAnthropicThinking('claude-opus-4-7', { effort: 'off' })).toEqual({
				thinking: { type: 'disabled' },
				omitTemperature: false,
			});
			expect(resolveAnthropicThinking('claude-sonnet-5-5', { effort: 'off' })).toEqual({
				thinking: { type: 'between_tools' },
				omitTemperature: true,
			});
			// Claude Opus 5.5 / Sonnet 5.6 / Fable 5.2 / Mythos 5.2는 disabled/between_tools 모두 400이므로 생략
			expect(resolveAnthropicThinking('claude-opus-5-5', { effort: 'off' })).toBeUndefined();
			expect(resolveAnthropicThinking('claude-sonnet-5-6', { effort: 'off' })).toBeUndefined();
			expect(resolveAnthropicThinking('claude-fable-5-2', { effort: 'off' })).toBeUndefined();
			expect(resolveAnthropicThinking('claude-mythos-5-2', { effort: 'off' })).toBeUndefined();
		});

		it('Claude 3.7~4.5는 enabled+budget_tokens를 사용하고 max_tokens를 안전 보정한다', () => {
			const res = resolveAnthropicThinking('claude-sonnet-4-20250514', { effort: 'medium' }, 4000);
			expect(res).toEqual({
				thinking: { type: 'enabled', budget_tokens: 8192 },
				omitTemperature: true,
				adjustedMaxTokens: 12192,
			});

			const custom = resolveAnthropicThinking(
				'claude-3-7-sonnet-20250219',
				{ effort: 'low', budgetTokens: 500 },
				10000,
			);
			expect(custom).toEqual({
				thinking: { type: 'enabled', budget_tokens: 1024 },
				omitTemperature: true,
				adjustedMaxTokens: 10000,
			});

			// Opus 4.1 최대 출력(32000) 상한을 초과하지 않도록 클램핑
			const capped = resolveAnthropicThinking(
				'claude-opus-4-1-20250805',
				{ effort: 'high', budgetTokens: 40000 },
				4000,
			);
			expect(capped).toEqual({
				thinking: { type: 'enabled', budget_tokens: 30976 },
				omitTemperature: true,
				adjustedMaxTokens: 32000,
			});
		});

		it('Claude 4.6은 기본 adaptive이며 max를 허용하고 xhigh만 high로 하향하며, 수동 budget 지정 시 enabled로 전환한다', () => {
			expect(resolveAnthropicThinking('claude-sonnet-4-6', { effort: 'high' }, 4000)).toEqual({
				thinking: { type: 'adaptive' },
				outputConfig: { effort: 'high' },
				omitTemperature: true,
			});
			expect(resolveAnthropicThinking('claude-opus-4-6', { effort: 'max' }, 4000)).toEqual({
				thinking: { type: 'adaptive' },
				outputConfig: { effort: 'max' },
				omitTemperature: true,
			});
			expect(resolveAnthropicThinking('claude-sonnet-4-6', { effort: 'xhigh' }, 4000)).toEqual({
				thinking: { type: 'adaptive' },
				outputConfig: { effort: 'high' },
				omitTemperature: true,
			});

			expect(
				resolveAnthropicThinking('claude-opus-4-6', { effort: 'medium', budgetTokens: 6000 }, 4000),
			).toEqual({
				thinking: { type: 'enabled', budget_tokens: 6000 },
				omitTemperature: true,
				adjustedMaxTokens: 10000,
			});
			// Claude 4.6 max_tokens 상한은 128K
			expect(
				resolveAnthropicThinking('claude-opus-4-6', { effort: 'max', budgetTokens: 80000 }, 4000),
			).toEqual({
				thinking: { type: 'enabled', budget_tokens: 80000 },
				omitTemperature: true,
				adjustedMaxTokens: 84000,
			});
		});

		it('Claude 4.7+ 및 5+는 adaptive+summarized와 output_config.effort를 사용하며 수동 budget은 무시한다', () => {
			expect(
				resolveAnthropicThinking('claude-opus-4-7', { effort: 'high', budgetTokens: 16000 }, 4000),
			).toEqual({
				thinking: { type: 'adaptive', display: 'summarized' },
				outputConfig: { effort: 'high' },
				omitTemperature: true,
			});

			expect(resolveAnthropicThinking('claude-sonnet-5-5', { effort: 'low' }, 4000)).toEqual({
				thinking: { type: 'adaptive', display: 'summarized' },
				outputConfig: { effort: 'low' },
				omitTemperature: true,
			});

			expect(resolveAnthropicThinking('claude-opus-5-5', { effort: 'xhigh' }, 4000)).toEqual({
				thinking: { type: 'adaptive', display: 'summarized' },
				outputConfig: { effort: 'xhigh' },
				omitTemperature: true,
			});

			expect(resolveAnthropicThinking('claude-opus-5-5', { effort: 'max' }, 4000)).toEqual({
				thinking: { type: 'adaptive', display: 'summarized' },
				outputConfig: { effort: 'max' },
				omitTemperature: true,
			});
		});
	});

	describe('Google Gemini thinkingConfig mapping', () => {
		it('auto 이거나 Gemini 2.0/1.5/이미지/오디오 비추론 모델이면 undefined를 반환한다', () => {
			expect(resolveGeminiThinkingConfig('gemini-2.5-flash', { effort: 'auto' })).toBeUndefined();
			expect(resolveGeminiThinkingConfig('gemini-2.0-flash', { effort: 'high' })).toBeUndefined();
			expect(resolveGeminiThinkingConfig('gemini-1.5-pro', { effort: 'medium' })).toBeUndefined();
			expect(resolveGeminiThinkingConfig('gemini-embedding-001', { effort: 'high' })).toBeUndefined();
			expect(resolveGeminiThinkingConfig('gemini-2.5-flash-image', { effort: 'high' })).toBeUndefined();
			expect(resolveGeminiThinkingConfig('gemini-2.5-flash-preview-native-audio-dialog', { effort: 'medium' })).toBeUndefined();
		});

		it('Gemini 2.5 Flash는 thinkingBudget=0으로 off가 가능하고 Pro/Flash-Lite 하한·상한 및 maxOutputTokens를 보정한다', () => {
			expect(resolveGeminiThinkingConfig('gemini-2.5-flash', { effort: 'off' })).toEqual({
				thinkingBudget: 0,
			});
			expect(resolveGeminiThinkingConfig('models/gemini-2.5-pro', { effort: 'off' })).toEqual({
				thinkingBudget: 128,
			});
			expect(
				resolveGeminiThinkingConfig('gemini-2.5-flash', { effort: 'medium', budgetTokens: 4096 }),
			).toEqual({
				thinkingBudget: 4096,
				includeThoughts: true,
			});
			expect(
				resolveGeminiThinkingConfig('gemini-2.5-flash-lite', { effort: 'low', budgetTokens: 100 }),
			).toEqual({
				thinkingBudget: 512,
				includeThoughts: true,
			});
			expect(
				resolveGeminiThinkingConfig('gemini-2.5-flash', { effort: 'high', budgetTokens: 50000 }, 4000),
			).toEqual({
				thinkingBudget: 24576,
				includeThoughts: true,
				adjustedMaxOutputTokens: 28576,
			});
		});

		it('Gemini 3+는 thinkingLevel만 사용하고 thinkingBudget을 절대 포함하지 않는다', () => {
			const flashOff = resolveGeminiThinkingConfig('gemini-3-flash-preview', { effort: 'off' });
			expect(flashOff).toEqual({ thinkingLevel: 'minimal' });
			expect(flashOff?.thinkingBudget).toBeUndefined();

			const proOff = resolveGeminiThinkingConfig('gemini-3-pro-preview', { effort: 'off' });
			expect(proOff).toEqual({ thinkingLevel: 'low' });

			// 초기 gemini-3-pro의 medium은 high로 안전 폴백
			expect(resolveGeminiThinkingConfig('gemini-3-pro-preview', { effort: 'medium' })).toEqual({
				thinkingLevel: 'high',
				includeThoughts: true,
			});

			expect(
				resolveGeminiThinkingConfig('gemini-3.1-pro-preview', { effort: 'medium', budgetTokens: 12000 }),
			).toEqual({
				thinkingLevel: 'medium',
				includeThoughts: true,
			});

			// Gemini 3.8-flash는 minimal 미지원 → off 시 low, xhigh/max는 high로 안전 하향
			expect(resolveGeminiThinkingConfig('gemini-3.8-flash', { effort: 'off' })).toEqual({
				thinkingLevel: 'low',
			});
			expect(resolveGeminiThinkingConfig('gemini-3.7-flash', { effort: 'off' })).toEqual({
				thinkingLevel: 'low',
			});
			expect(resolveGeminiThinkingConfig('gemini-3.6-flash', { effort: 'off' })).toEqual({
				thinkingLevel: 'minimal',
			});
			expect(resolveGeminiThinkingConfig('gemini-3.8-flash', { effort: 'xhigh' })).toEqual({
				thinkingLevel: 'high',
				includeThoughts: true,
			});

			// Gemini 4는 모델별 지원 범위 반영: carbon은 low~high만, neon/hydrogen은 low~xhigh, helium은 minimal~xhigh
			expect(resolveGeminiThinkingConfig('gemini-4-neon', { effort: 'off' })).toEqual({
				thinkingLevel: 'low',
			});
			expect(resolveGeminiThinkingConfig('gemini-4-hydrogen', { effort: 'off' })).toEqual({
				thinkingLevel: 'low',
			});
			expect(resolveGeminiThinkingConfig('gemini-4-carbon', { effort: 'xhigh' })).toEqual({
				thinkingLevel: 'high',
				includeThoughts: true,
			});
			expect(resolveGeminiThinkingConfig('gemini-4-neon', { effort: 'max' })).toEqual({
				thinkingLevel: 'xhigh',
				includeThoughts: true,
			});

			// `-4-` 없는 Gemini 4 코드네임도 동일하게 처리 (helium은 minimal/xhigh 모두 지원)
			expect(isGemini4PlusModel('gemini-helium')).toBe(true);
			expect(isGemini3PlusModel('gemini-helium')).toBe(true);
			expect(resolveGeminiThinkingConfig('gemini-helium', { effort: 'off' })).toEqual({
				thinkingLevel: 'minimal',
			});
			expect(resolveGeminiThinkingConfig('gemini-helium', { effort: 'xhigh' })).toEqual({
				thinkingLevel: 'xhigh',
				includeThoughts: true,
			});
		});
	});

	describe('UI support & summary helpers', () => {
		it('직접 Cloud API 지원 모델만 supported=true를 반환한다', () => {
			expect(getModelReasoningSupport('openai', 'gpt-5.2').supported).toBe(true);
			expect(getModelReasoningSupport('openai', 'gpt-4o').supported).toBe(false);
			expect(getModelReasoningSupport('openrouter', 'openai/o3').supported).toBe(false);
			expect(getModelReasoningSupport('anthropic', 'claude-opus-4-7')).toEqual({
				supported: true,
				provider: 'anthropic',
				mode: 'anthropic_adaptive_47',
				supportsCustomBudget: false,
			});
			expect(getModelReasoningSupport('google', 'gemini-2.5-flash')).toEqual({
				supported: true,
				provider: 'google',
				mode: 'gemini_budget',
				supportsCustomBudget: true,
			});

			expect(
				isAnyModelReasoningSupported([
					{ providerType: 'openai', modelId: 'gpt-4o' },
					{ providerType: 'google', modelId: 'gemini-3-flash' },
				]),
			).toBe(true);
			expect(
				isAnyModelReasoningSupported([
					{ providerType: 'openai', modelId: 'gpt-4o' },
					{ providerType: 'ollama', modelId: 'deepseek-r1' },
				]),
			).toBe(false);
		});

		it('describeEffectiveReasoning이 모델별 실효 요약 키를 반환한다', () => {
			expect(describeEffectiveReasoning('openai', 'o3', 'off')).toEqual({
				key: 'summaryOffOpenAIUnsupported',
			});
			expect(describeEffectiveReasoning('openai', 'gpt-6-astra', 'off')).toEqual({
				key: 'summaryOffOpenAIUnsupported',
			});
			expect(describeEffectiveReasoning('anthropic', 'claude-opus-4-7', 'high')).toEqual({
				key: 'summaryAnthropicAdaptive',
				params: { effort: 'high' },
			});
			expect(describeEffectiveReasoning('anthropic', 'claude-sonnet-5-5', 'off')).toEqual({
				key: 'summaryOffAnthropicBetweenTools',
			});
			expect(describeEffectiveReasoning('anthropic', 'claude-opus-5-5', 'off')).toEqual({
				key: 'summaryOffAnthropicUnsupported',
			});
			expect(describeEffectiveReasoning('deepseek', 'deepseek-v4-pro', 'off')).toEqual({
				key: 'summaryOffDeepSeek',
			});
			expect(describeEffectiveReasoning('deepseek', 'deepseek-v4-pro', 'max')).toEqual({
				key: 'summaryDeepSeekEffort',
				params: { effort: 'max' },
			});
			expect(describeEffectiveReasoning('google', 'gemini-2.5-pro', 'off')).toEqual({
				key: 'summaryOffGeminiProMin',
			});
			expect(describeEffectiveReasoning('xai', 'grok-4.3', 'off')).toEqual({
				key: 'summaryOffXaiNone',
			});
			expect(describeEffectiveReasoning('xai', 'grok-4.5', 'off')).toEqual({
				key: 'summaryOffXaiUnsupported',
			});
			expect(describeEffectiveReasoning('xai', 'grok-4.3', 'max')).toEqual({
				key: 'summaryXaiEffort',
				params: { effort: 'high' },
			});
			expect(describeEffectiveReasoning('groq', 'openai/gpt-oss-120b', 'off')).toEqual({
				key: 'summaryOffGroqUnsupported',
			});
			expect(describeEffectiveReasoning('groq', 'qwen/qwen3.6-27b', 'off')).toEqual({
				key: 'summaryOffGroqNone',
			});
			expect(describeEffectiveReasoning('groq', 'qwen/qwen3.6-27b', 'medium')).toEqual({
				key: 'summaryGroqEffort',
				params: { effort: 'medium' },
			});
		});

		it('xAI 및 Groq 추론 헬퍼가 지원 모델만 매핑하고 비지원 모델은 생략한다', () => {
			expect(resolveXaiReasoningEffort('grok-4.3', { effort: 'off' })).toBe('none');
			expect(resolveXaiReasoningEffort('grok-4.3', { effort: 'high' })).toBe('high');
			expect(resolveXaiReasoningEffort('grok-4.3', { effort: 'max' })).toBe('high');
			expect(resolveXaiReasoningEffort('grok-4.5', { effort: 'off' })).toBeUndefined();
			expect(resolveXaiReasoningEffort('grok-4.6', { effort: 'xhigh' })).toBe('xhigh');
			expect(resolveXaiReasoningEffort('grok-4.7', { effort: 'max' })).toBe('xhigh');
			expect(resolveXaiReasoningEffort('grok-5-beta', { effort: 'off' })).toBeUndefined();
			expect(resolveXaiReasoningEffort('grok-5-beta', { effort: 'max' })).toBe('max');
			expect(resolveXaiReasoningEffort('grok-4.20-multi-agent', { effort: 'high' })).toBe('high');
			expect(resolveXaiReasoningEffort('grok-4.20-multi-agent', { effort: 'xhigh' })).toBe('xhigh');
			expect(resolveXaiReasoningEffort('grok-4.20-multi-agent', { effort: 'off' })).toBeUndefined();
			expect(resolveXaiReasoningEffort('grok-3', { effort: 'high' })).toBeUndefined();
			expect(getModelReasoningSupport('xai', 'grok-4.3').supported).toBe(true);
			expect(getModelReasoningSupport('xai', 'grok-4.20-multi-agent').supported).toBe(true);
			expect(getModelReasoningSupport('xai', 'grok-3').supported).toBe(false);

			expect(resolveGroqReasoning('openai/gpt-oss-120b', { effort: 'off' })).toBeUndefined();
			expect(resolveGroqReasoning('openai/gpt-oss-20b', { effort: 'high' })).toEqual({
				reasoning_effort: 'high',
				include_reasoning: true,
			});
			expect(resolveGroqReasoning('qwen/qwen3.6-27b', { effort: 'off' })).toEqual({
				reasoning_effort: 'none',
			});
			expect(resolveGroqReasoning('qwen/qwen3.6-27b', { effort: 'xhigh' })).toEqual({
				reasoning_effort: 'high',
				reasoning_format: 'parsed',
			});
			expect(resolveGroqReasoning('minimaxai/minimax-m2.7', { effort: 'medium' })).toEqual({
				reasoning_effort: 'medium',
				reasoning_format: 'parsed',
			});
			expect(resolveGroqReasoning('meta-models/muse-spark-open', { effort: 'low' })).toEqual({
				reasoning_effort: 'low',
				reasoning_format: 'parsed',
			});
			expect(resolveGroqReasoning('deepseek-r1', { effort: 'high' })).toBeUndefined();
			expect(resolveGroqReasoning('qwq-32b', { effort: 'high' })).toBeUndefined();
			expect(resolveGroqReasoning('llama-3.3-70b-versatile', { effort: 'high' })).toBeUndefined();
			expect(getModelReasoningSupport('groq', 'llama-3.3-70b-versatile').supported).toBe(false);
			expect(getModelReasoningSupport('groq', 'openai/gpt-oss-120b').supported).toBe(true);
			expect(formatReasoningForDebugLog('xai', 'grok-4.3', { effort: 'low' })).toBe('reasoning_effort=low');
			expect(formatReasoningForDebugLog('xai', 'grok-4.5', { effort: 'off' })).toBe('off (omitted)');
			expect(formatReasoningForDebugLog('groq', 'openai/gpt-oss-120b', { effort: 'off' })).toBe('off (omitted)');
			expect(formatReasoningForDebugLog('groq', 'openai/gpt-oss-120b', { effort: 'high' })).toBe(
				'reasoning_effort=high, include_reasoning=true',
			);
			expect(formatReasoningForDebugLog('groq', 'qwen/qwen3.6-27b', { effort: 'high' })).toBe(
				'reasoning_effort=high, reasoning_format=parsed',
			);
		});

		it('formatReasoningForDebugLog가 프로바이더별 실효 파라미터 요약 또는 undefined를 반환한다', () => {
			expect(formatReasoningForDebugLog('openai', 'o3', { effort: 'auto' })).toBeUndefined();
			expect(formatReasoningForDebugLog('openai', 'gpt-4o', { effort: 'high' })).toBeUndefined();
			expect(formatReasoningForDebugLog('openrouter', 'openai/o3', { effort: 'high' })).toBeUndefined();

			expect(formatReasoningForDebugLog('openai', 'o3', { effort: 'off' })).toBe('off (omitted)');
			expect(formatReasoningForDebugLog('openai', 'gpt-5.2', { effort: 'high' })).toBe('reasoning_effort=high');
			expect(formatReasoningForDebugLog('openai', 'gpt-6.3-astra', { effort: 'max' })).toBe('reasoning.effort=max');
			expect(formatReasoningForDebugLog('anthropic', 'claude-opus-5-5', { effort: 'off' })).toBe('off (omitted)');
			expect(formatReasoningForDebugLog('deepseek', 'deepseek-v4-pro', { effort: 'max' })).toBe(
				'thinking={"type":"enabled"}, reasoning_effort=max',
			);

			expect(
				formatReasoningForDebugLog('anthropic', 'claude-sonnet-4-5', { effort: 'medium' }, 4000),
			).toBe('thinking={"type":"enabled","budget_tokens":8192}, max_tokens=12192');

			expect(
				formatReasoningForDebugLog('anthropic', 'claude-opus-4-7', { effort: 'high' }, 4000),
			).toBe('thinking={"type":"adaptive","display":"summarized"}, output_config={"effort":"high"}');

			expect(
				formatReasoningForDebugLog('google', 'gemini-3-flash-preview', { effort: 'low' }),
			).toBe('thinkingConfig={"thinkingLevel":"low","includeThoughts":true}');

			expect(formatReasoningForDebugLog('ollama', 'qwen4:35b-a3b', { effort: 'off' })).toBe(
				'reasoning_effort=none',
			);
			expect(formatReasoningForDebugLog('lmstudio', 'qwen3', { effort: 'low' })).toBe(
				'reasoning_effort=low',
			);
			expect(formatReasoningForDebugLog('ollama', 'qwen4:35b-a3b', { effort: 'auto' })).toBeUndefined();
		});

		it('resolveLocalReasoningEffort가 auto는 생략하고 off는 none, xhigh/max는 high로 매핑한다', () => {
			expect(resolveLocalReasoningEffort()).toBeUndefined();
			expect(resolveLocalReasoningEffort({ effort: 'auto' })).toBeUndefined();
			expect(resolveLocalReasoningEffort({ effort: 'off' })).toBe('none');
			expect(resolveLocalReasoningEffort({ effort: 'low' })).toBe('low');
			expect(resolveLocalReasoningEffort({ effort: 'medium' })).toBe('medium');
			expect(resolveLocalReasoningEffort({ effort: 'high' })).toBe('high');
			expect(resolveLocalReasoningEffort({ effort: 'xhigh' })).toBe('high');
			expect(resolveLocalReasoningEffort({ effort: 'max' })).toBe('high');
		});

		it('isTemperatureOmittedForModel이 프로바이더·모델·추론 강도별 온도 생략 여부를 정확히 판별한다', () => {
			// OpenAI / OpenRouter 추론 모델 및 Anthropic 4.7+/5+(접두사 포함)은 항상 생략, chat 계열·GPT-4o는 유지
			expect(isTemperatureOmittedForModel('openai', 'o3', 'auto')).toBe(true);
			expect(isTemperatureOmittedForModel('openai', 'gpt-5', 'auto')).toBe(true);
			expect(isTemperatureOmittedForModel('openrouter', 'openai/o4-mini', 'auto')).toBe(true);
			expect(isTemperatureOmittedForModel('openrouter', 'anthropic/claude-opus-5.5', 'auto')).toBe(true);
			expect(isTemperatureOmittedForModel('openrouter', 'anthropic/claude-opus-4.7', 'auto')).toBe(true);
			expect(isTemperatureOmittedForModel('custom', 'claude-opus-5-5', 'auto')).toBe(true);
			expect(isTemperatureOmittedForModel('openrouter', 'anthropic/claude-sonnet-4.5', 'auto')).toBe(false);
			expect(isTemperatureOmittedForModel('openai', 'gpt-4o', 'auto')).toBe(false);
			expect(isTemperatureOmittedForModel('openai', 'gpt-5-chat-latest', 'auto')).toBe(false);

			// Anthropic: Claude 4.7+/5+는 항상 생략, 3.7~4.6은 thinking 활성 시만 생략
			expect(isTemperatureOmittedForModel('anthropic', 'claude-opus-4-7', 'auto')).toBe(true);
			expect(isTemperatureOmittedForModel('anthropic', 'claude-opus-5-5', 'auto')).toBe(true);
			expect(isTemperatureOmittedForModel('anthropic', 'claude-sonnet-5-5', 'off')).toBe(true);
			expect(isTemperatureOmittedForModel('anthropic', 'claude-sonnet-4-5', 'auto')).toBe(false);
			expect(isTemperatureOmittedForModel('anthropic', 'claude-sonnet-4-5', 'off')).toBe(false);
			expect(isTemperatureOmittedForModel('anthropic', 'claude-sonnet-4-5', 'medium')).toBe(true);

			// CLI 프로바이더는 temperature 미적용
			expect(isTemperatureOmittedForModel('cli-claude-code', 'claude-opus-5-5', 'auto')).toBe(true);
			expect(isTemperatureOmittedForModel('cli-codex', 'o3', 'auto')).toBe(true);

			// Google Gemini: 2.5/3.0~3.4는 유지, 3.5+/4+는 생략
			expect(isTemperatureOmittedForModel('google', 'gemini-2.5-pro', 'high')).toBe(false);
			expect(isTemperatureOmittedForModel('google', 'gemini-3.8-flash', 'high')).toBe(true);
			expect(isTemperatureOmittedForModel('google', 'gemini-4-carbon', 'auto')).toBe(true);
			expect(isTemperatureOmittedForModel('google', 'gemini-helium', 'auto')).toBe(true);
			expect(isTemperatureOmittedForModel('ollama', 'deepseek-r1', 'auto')).toBe(false);
			expect(isTemperatureOmittedForModel(undefined, 'o3', 'auto')).toBe(false);
		});
	});
});

/**
 * CJK 문자 (한글, 한자, 히라가나, 가타카나, CJK 기호/문장부호, 전각 기호 등) 정규식
 */
const CJK_REGEX = /[\u1100-\u11FF\u3000-\u303F\u3040-\u309F\u30A0-\u30FF\u3130-\u318F\u4E00-\u9FFF\uAC00-\uD7AF\uFF00-\uFFEF]/g;

/** 토큰 추정 시 사용하는 실효 벤더 식별자 */
export type EffectiveTokenVendor =
	| 'openai'
	| 'anthropic'
	| 'google'
	| 'deepseek'
	| 'groq'
	| 'xai'
	| 'default';

/**
 * 프로바이더 타입과 모델 ID를 조합해 토큰 추정에 사용할 실효 벤더를 판별합니다.
 * `openrouter`, `cli-antigravity`, `cli-opencode`, `custom` 등 멀티벤더 프로바이더나
 * 프로바이더 미지정 시 모델명 패턴으로 원 벤더를 추론합니다.
 */
export function resolveEffectiveVendor(
	providerType?: string,
	modelId?: string,
): EffectiveTokenVendor {
	const normalizedProvider = providerType?.toLowerCase().trim() ?? '';
	const normalizedModel = modelId?.toLowerCase().trim() ?? '';

	const isMultiVendorOrEmpty =
		!normalizedProvider ||
		normalizedProvider === 'openrouter' ||
		normalizedProvider === 'cli-antigravity' ||
		normalizedProvider === 'cli-opencode' ||
		normalizedProvider === 'custom';

	if (isMultiVendorOrEmpty && normalizedModel) {
		if (/(?:^|\/)(?:claude|anthropic)/.test(normalizedModel)) return 'anthropic';
		if (/(?:^|\/)(?:gpt-|o[134](?:[-._]|$)|chatgpt-)/.test(normalizedModel)) return 'openai';
		if (/(?:^|\/)gemini/.test(normalizedModel)) return 'google';
		if (/(?:^|\/)deepseek/.test(normalizedModel)) return 'deepseek';
	}

	if (normalizedProvider === 'openai' || normalizedProvider === 'cli-codex') return 'openai';
	if (normalizedProvider === 'anthropic' || normalizedProvider === 'cli-claude-code') return 'anthropic';
	if (normalizedProvider === 'google' || normalizedProvider === 'cli-antigravity') return 'google';
	if (normalizedProvider === 'deepseek') return 'deepseek';
	if (normalizedProvider === 'groq') return 'groq';
	if (normalizedProvider === 'xai') return 'xai';
	return 'default';
}

/**
 * 프로바이더 및 모델별 CJK(한글/한자/일본어) 글자당 추정 토큰 가중치를 반환합니다.
 * - OpenAI(`o200k_base`) 및 Google Gemini(SentencePiece 256k) 계열: ~0.95
 * - DeepSeek 계열: 0.9 (한자 ~0.6 + 한국어 혼합 안전 보정)
 * - Anthropic Claude 및 로컬 모델/미지정(보수적 안전 상한): 1.5
 */
export function getCjkTokenWeight(providerType?: string, modelId?: string): number {
	const vendor = resolveEffectiveVendor(providerType, modelId);
	if (vendor === 'openai' || vendor === 'google') {
		return 0.95;
	}
	if (vendor === 'deepseek') {
		return 0.9;
	}
	return 1.5;
}

/**
 * 프로바이더 및 모델별 비-CJK(영문/숫자/기호) 글자당 추정 토큰 가중치를 반환합니다.
 * - DeepSeek 계열: 0.3 (공식 문서 근사치)
 * - 그 외: 0.25 (약 4글자당 1토큰)
 */
export function getNonCjkTokenWeight(providerType?: string, modelId?: string): number {
	const vendor = resolveEffectiveVendor(providerType, modelId);
	return vendor === 'deepseek' ? 0.3 : 0.25;
}

/** 프로바이더 미지정 또는 보수적 기본 이미지 1장당 예상 토큰 수 */
export const DEFAULT_IMAGE_TOKEN_ESTIMATE = 1_600;

/**
 * 프로바이더 및 모델 세대별 공식 비전 토큰 기준(Lumina 1568px 리사이즈 + 보수적 여유) 이미지당 예상 토큰을 반환합니다.
 * - OpenAI: GPT-5.2+/6+ 2,500 / GPT-4.1-mini·nano 1,650 / GPT-5·5.1 630 / 구세대·미지정 765
 * - Anthropic: Claude 4.7+/5+/Fable 3,000 / Claude ≤4.6·미지정 1,600
 * - Google Gemini: Gemini 1.5/2.0/2.5 1,548 / Gemini 3·4·코드네임·미지정 1,120
 * - Groq: qwen3.8* 2,048 / muse-spark* 1,026 / 기타 1,600
 * - xAI / DeepSeek / 기본값: 1,600
 */
export function getImageTokenEstimate(providerType?: string, modelId?: string): number {
	const vendor = resolveEffectiveVendor(providerType, modelId);
	const m = modelId?.toLowerCase().trim() ?? '';

	if (vendor === 'openai') {
		if (/(?:^|\/)(?:gpt-5\.[2-9]\d*|gpt-(?:[6-9]|[1-9]\d))(?:[-._]|$)/.test(m)) {
			return 2_500;
		}
		if (/(?:^|\/)gpt-4\.1-(?:mini|nano)(?:[-._]|$)/.test(m)) {
			return 1_650;
		}
		if (/(?:^|\/)gpt-5(?:\.[01])?(?:[-._]|$)/.test(m)) {
			return 630;
		}
		return 765;
	}

	if (vendor === 'anthropic') {
		if (
			/(?:^|\/)claude-(?:(?:opus|sonnet|haiku|fable)-)?(?:4[-.](?:[7-9]|\d{2})(?:[-._]|$)|[5-9](?:[-._]|$))|(?:^|\/)claude-fable(?:[-._]|$)/.test(
				m,
			)
		) {
			return 3_000;
		}
		return DEFAULT_IMAGE_TOKEN_ESTIMATE;
	}

	if (vendor === 'google') {
		if (/(?:^|\/)gemini-(?:1\.5|2\.[05])(?:[-._]|$)/.test(m)) {
			return 1_548;
		}
		return 1_120;
	}

	if (vendor === 'groq') {
		if (/(?:^|\/)(?:qwen\/)?qwen3\.8(?:[-._]|$)/.test(m)) {
			return 2_048;
		}
		if (/muse-spark/.test(m)) {
			return 1_026;
		}
		return DEFAULT_IMAGE_TOKEN_ESTIMATE;
	}

	return DEFAULT_IMAGE_TOKEN_ESTIMATE;
}

/**
 * 텍스트의 대략적인 토큰 길이를 추정합니다.
 * - 한글/CJK 문자는 프로바이더·모델에 따라 0.95(OpenAI/Google), 0.9(DeepSeek), 1.5(Anthropic/로컬/기본)
 * - 영문, 숫자, 일반 기호 등은 0.3(DeepSeek) 또는 0.25(그 외 약 4글자당 1토큰)
 *
 * `text.match(/.../g)` 대신 `exec` 루프를 사용하여 거대 텍스트나 실시간 타이핑 시 불필요한 메모리 할당(GC)을 최소화합니다.
 */
export function estimateTokens(text: string, providerType?: string, modelId?: string): number {
	if (!text) return 0;

	CJK_REGEX.lastIndex = 0;
	let cjkCount = 0;
	while (CJK_REGEX.exec(text) !== null) {
		cjkCount++;
	}

	const cjkWeight = getCjkTokenWeight(providerType, modelId);
	const nonCjkWeight = getNonCjkTokenWeight(providerType, modelId);
	const otherCount = text.length - cjkCount;
	const tokens = (cjkCount * cjkWeight) + (otherCount * nonCjkWeight);
	return Math.ceil(tokens);
}


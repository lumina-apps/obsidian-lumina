/** LLM 응답 텍스트 정제 유틸리티 */
import { TOOL_CALL_TAG_ALT } from "../constants/toolCallTags";

/** <|mask_start|>...<|mask_end|> 특수 토큰 제거 */
export function stripMaskTokens(text: string): string {
	return text
		.replace(/<\|mask_start\|>[\s\S]*?<\|mask_end\|>/g, '')
		.replace(/<\|mask_start\|>/g, '')
		.replace(/<\|mask_end\|>/g, '')
		.trim();
}

/** <think>/<thinking>/<thought>/<reasoning> 등 추론/사고 블록 제거 */
export function stripThinkTags(text: string): string {
	const thinkTags = ['think', 'thinking', 'thought', 'reasoning'];
	let result = text;
	for (const tag of thinkTags) {
		const pattern = new RegExp(`<${tag}>([\\s\\S]*?)(?:<\\/${tag}>|$)`, 'gi');
		result = result.replace(pattern, '');
	}
	return result.trim();
}

/**
 * 표준 `<think>/<thought>/<reasoning>` 태그, HTML 이스케이프된 `&lt;think&gt;` 태그,
 * Gemma 4 / MLX 계열의 `<|channel>thought...<channel|>`, `<|thought|>...<|/thought|>` 채널 토큰을 모두 제거합니다.
 */
export function stripAllReasoningBlocks(raw: string): string {
	let cleaned = raw
		.replace(/&lt;think&gt;/gi, '<think>')
		.replace(/&lt;\/think&gt;/gi, '</think>')
		.replace(/<\|channel>thought[\s\S]*?(?:<channel\|>|$)/gi, '')
		.replace(/<\|thought\|>[\s\S]*?(?:<\|\/thought\|>|$)/gi, '');
	cleaned = stripThinkTags(cleaned);
	return cleaned.replace(/<\|[^|]+\|>/g, '').trim();
}

/** 텍스트 기반 tool call 태그 제거 */
export function stripToolCallTags(text: string): string {
	const pattern = new RegExp(`<(${TOOL_CALL_TAG_ALT})>[\\s\\S]*?(?:<\\/\\1>|$)`, 'gi');
	return text.replace(pattern, '').trim();
}

/** <think>/<thinking>/<thought>/<reasoning> 블록 내용만 추출 (UI 표시용) */
export function extractThinkBlocks(text: string): string[] {
	const thinkTags = ['think', 'thinking', 'thought', 'reasoning'];
	const results: string[] = [];
	for (const tag of thinkTags) {
		const pattern = new RegExp(`<${tag}>([\\s\\S]*?)(?:<\\/${tag}>|$)`, 'gi');
		const matches = Array.from(text.matchAll(pattern));
		results.push(...matches.map(m => m[1].trim()).filter(Boolean));
	}
	return results;
}

/** 모든 특수 태그 제거 후 표시용 콘텐츠 반환 */
export function sanitizeDisplayContent(text: string): string {
	let content = stripThinkTags(text);
	content = stripToolCallTags(content);
	content = stripMaskTokens(content);
	return content;
}

/**
 * 프로바이더별 종료 사유가 출력 토큰 한도 잘림인지 정규화하여 판별합니다.
 * (`length`, `max_tokens`, `MAX_TOKENS` 등을 모두 감지)
 */
export function isTruncatedFinishReason(finishReason?: string): boolean {
	if (!finishReason) return false;
	const normalized = finishReason.trim().toLowerCase();
	return normalized === 'length' || normalized === 'max_tokens';
}
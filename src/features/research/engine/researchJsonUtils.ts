/**
 * researchJsonUtils.ts
 *
 * 딥리서치 엔진 모듈(Planner / Gap Analyzer / Synthesizer)이 공용으로 사용하는
 * LLM 응답 JSON 객체 추출 유틸리티입니다.
 */

import { stripAllReasoningBlocks } from '../../../shared/utils/llmTextSanitizer';

/**
 * 응답 텍스트에서 JSON 객체를 안전하게 추출합니다 (코드펜스·앞뒤 설명문 허용).
 * 파싱 실패 시 예외를 던지지 않고 `null`을 반환합니다.
 */
export function extractJsonObject(rawText: string): Record<string, unknown> | null {
	const cleaned = stripAllReasoningBlocks(rawText).trim();
	if (!cleaned) return null;

	const candidates: string[] = [cleaned];
	const fenceMatch = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/i);
	if (fenceMatch && fenceMatch[1]) {
		candidates.unshift(fenceMatch[1].trim());
	}
	const firstBrace = cleaned.indexOf('{');
	const lastBrace = cleaned.lastIndexOf('}');
	if (firstBrace !== -1 && lastBrace > firstBrace) {
		candidates.push(cleaned.slice(firstBrace, lastBrace + 1));
	}

	for (const candidate of candidates) {
		try {
			const parsed: unknown = JSON.parse(candidate);
			if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
				return parsed as Record<string, unknown>;
			}
		} catch {
			// 다음 후보 시도
		}
	}
	return null;
}

/** MCP 툴 실행 결과 텍스트 변환 및 길이 제한 유틸리티 */

import { t } from '../locales/helpers';
import { stripMaskTokens } from './llmTextSanitizer';
import { debugLogger } from '../debugLogger';

/** 단일 툴 결과 텍스트 최대 길이 (외부 MCP 폭주 방지 안전선) */
export const MAX_TOOL_RESULT_CHARS = 60_000;
/** 목록·검색 계열 툴 결과 텍스트 최대 길이 */
export const MAX_LIST_SEARCH_TOOL_RESULT_CHARS = 15_000;

/** 툴 이름 성격에 따라 결과 텍스트 최대 길이를 반환합니다. */
export function getToolResultCharLimit(toolName: string): number {
	const lower = toolName.toLowerCase();
	if (/^(?:list_|glob_|grep_|search_|query_)/.test(lower)) {
		return MAX_LIST_SEARCH_TOOL_RESULT_CHARS;
	}
	return MAX_TOOL_RESULT_CHARS;
}

/** MCP tool call 결과에서 텍스트 추출 */
export function extractToolResultText(toolResult: unknown): string {
	if (toolResult == null) return '';
	const typedResult = toolResult as {
		content?: Array<{ text?: string }>;
		isError?: boolean;
	};
	if (typedResult?.content) {
		return typedResult.content.map((c) => c.text ?? '').join('\n');
	}
	if (typeof toolResult === 'string') return toolResult;
	return JSON.stringify(toolResult) ?? '';
}

/** 툴 결과 텍스트를 성격별 최대 길이로 자르고 마스크 토큰 제거 */
export function truncateToolResult(text: string, toolName: string): string {
	const sanitized = stripMaskTokens(text);
	const maxChars = getToolResultCharLimit(toolName);
	if (sanitized.length <= maxChars) return sanitized;

	const truncationNote = t('uiMessages.agentToolTruncatedNote', {
		total: sanitized.length,
		max: maxChars,
	});
	debugLogger.logMcp(
		'Tool Result',
		`⚠️ ${toolName} 결과 잘림: ${sanitized.length}자 → ${maxChars}자`,
	);
	return sanitized.substring(0, maxChars) + truncationNote;
}
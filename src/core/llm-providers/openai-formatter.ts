/**
 * openai-formatter.ts
 * ChatMessage / ToolDefinition 을 OpenAI 호환 API 요청 형식으로 변환하는 포맷터
 */

import type { ChatMessage, ToolDefinition } from '../../shared/types/llm.types';

/**
 * assistant content가 mock tool call 텍스트인지 판별합니다.
 * "Calling tool"로 시작하는 텍스트는 실제 응답이 아닌 UI 표시용입니다.
 */
export function isMockToolText(content: string): boolean {
	return content.startsWith('Calling tool');
}

export interface FormatOpenAIMessagesOptions {
	/** DeepSeek Thinking Mode 멀티턴 도구 루프에서 assistant 메시지의 reasoning_content를 직렬화할지 여부 */
	includeReasoningContent?: boolean | 'all_turns' | 'current_turn_only';
	/** system 메시지의 직렬화 role (OpenAI 추론 모델은 'developer' 표준) */
	systemRole?: 'system' | 'developer';
}

/**
 * ChatMessage 배열을 OpenAI 호환 messages 배열로 변환합니다.
 */
export function formatOpenAIMessages(
	messages: ChatMessage[],
	options?: FormatOpenAIMessagesOptions,
): Record<string, unknown>[] {
	const sanitized: ChatMessage[] = [];
	let canAcceptToolResult = false;
	for (const m of messages) {
		if (m.role === 'system') {
			sanitized.push(m);
			continue;
		}
		if (m.role === 'tool') {
			// 선행 assistant tool_calls 없이 남은 고아 tool 메시지 제거
			if (!canAcceptToolResult) {
				continue;
			}
			sanitized.push(m);
			continue;
		}
		if (m.role === 'assistant') {
			const hasToolCalls = !!(m.tool_calls && m.tool_calls.length > 0);
			const contentText = typeof m.content === 'string' ? m.content : '';
			if (!hasToolCalls && !contentText.trim()) {
				continue;
			}
			canAcceptToolResult = hasToolCalls;
			sanitized.push(m);
			continue;
		}
		canAcceptToolResult = false;
		sanitized.push(m);
	}

	const reasoningMode = options?.includeReasoningContent === true
		? 'current_turn_only'
		: options?.includeReasoningContent || false;

	// 현재 턴만 포함 모드일 때 마지막 user 메시지 인덱스 탐색
	let lastUserIdx = -1;
	if (reasoningMode === 'current_turn_only') {
		for (let i = sanitized.length - 1; i >= 0; i--) {
			if (sanitized[i].role === 'user') {
				lastUserIdx = i;
				break;
			}
		}
	}

	const systemRole = options?.systemRole ?? 'system';

	return sanitized.map((m, idx) => {
		if (m.role === 'system') {
			return { role: systemRole, content: m.content };
		}
		if (m.role === 'user') {
			return { role: 'user', content: m.content };
		}
		if (m.role === 'assistant') {
			const contentText = typeof m.content === 'string' ? m.content : '';
			const hasToolCalls = !!(m.tool_calls && m.tool_calls.length > 0);
			const effectiveContent =
				contentText && !isMockToolText(contentText)
					? contentText
					: !hasToolCalls && contentText
						? contentText
						: null;
			const payload: Record<string, unknown> = {
				role: 'assistant',
				content: effectiveContent,
			};
			const shouldAttachReasoning =
				m.reasoningContent !== undefined &&
				(reasoningMode === 'all_turns' || (reasoningMode === 'current_turn_only' && idx > lastUserIdx));
			if (shouldAttachReasoning) {
				payload.reasoning_content = m.reasoningContent;
			}
			if (hasToolCalls) {
				payload.tool_calls = m.tool_calls!.map((tc) => ({
					id: tc.id,
					type: 'function',
					function: {
						name: tc.name,
						arguments: JSON.stringify(tc.arguments),
					},
				}));
			}
			return payload;
		}
		if (m.role === 'tool') {
			return {
				role: 'tool',
				tool_call_id: m.tool_call_id,
				content: typeof m.content === 'string' ? m.content : JSON.stringify(m.content),
			};
		}
		return { role: 'user', content: String(m.content) };
	});
}

/**
 * ToolDefinition 배열을 OpenAI 호환 tools 배열로 변환합니다.
 */
export function formatOpenAITools(tools?: ToolDefinition[]): Array<{
	type: 'function';
	function: { name: string; description: string; parameters: ToolDefinition['inputSchema'] };
}> | undefined {
	if (!tools || tools.length === 0) return undefined;
	return tools.map((td) => ({
		type: 'function' as const,
		function: {
			name: td.name,
			description: td.description,
			parameters: td.inputSchema,
		},
	}));
}
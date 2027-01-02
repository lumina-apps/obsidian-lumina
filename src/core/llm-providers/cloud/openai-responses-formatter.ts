/**
 * openai-responses-formatter.ts
 * ChatMessage / ToolDefinition / ResponseFormatOptions를
 * OpenAI Responses API(`/v1/responses`) 요청 형식으로 변환하고 메타데이터를 매핑하는 순수 함수 모음.
 */
import type {
	ChatMessage,
	ResponseFormatOptions,
	TokenUsage,
	ToolDefinition,
} from '../../../shared/types/llm.types';
import { isMockToolText } from '../openai-formatter';
import { isOpenAIStructuredOutputModel } from '../structured-output';

export interface OpenAIResponsesUsagePayload {
	input_tokens?: number;
	output_tokens?: number;
	total_tokens?: number;
	input_tokens_details?: {
		cached_tokens?: number;
	};
}

export interface FormattedResponsesInput {
	/** system 메시지를 병합한 최상위 instructions (없으면 undefined) */
	instructions?: string;
	/** Responses API input 아이템 배열 */
	input: Record<string, unknown>[];
}

/**
 * ChatMessage[]를 OpenAI Responses API의 `{ instructions, input }` 구조로 변환합니다.
 * - `system` 역할 메시지는 `instructions`로 분리 병합합니다.
 * - 선행 `function_call` 없는 고아 `tool` 메시지와 빈 `assistant` 메시지는 제거합니다.
 * - `assistant` 메시지에 `openaiResponseItems`가 있으면 `reasoning.encrypted_content` 및
 *   `function_call`의 원본 순서를 그대로 보존해 재전송합니다.
 */
export function formatOpenAIResponsesInput(messages: ChatMessage[]): FormattedResponsesInput {
	const systemParts: string[] = [];
	const sanitized: ChatMessage[] = [];
	let canAcceptToolResult = false;

	for (const m of messages) {
		if (m.role === 'system') {
			const text = typeof m.content === 'string' ? m.content.trim() : JSON.stringify(m.content);
			if (text) systemParts.push(text);
			continue;
		}
		if (m.role === 'tool') {
			if (!canAcceptToolResult) continue;
			sanitized.push(m);
			continue;
		}
		if (m.role === 'assistant') {
			const hasRawItems = !!(m.openaiResponseItems && m.openaiResponseItems.length > 0);
			const hasToolCalls = !!(m.tool_calls && m.tool_calls.length > 0);
			const contentText = typeof m.content === 'string' ? m.content : '';
			if (!hasRawItems && !hasToolCalls && !contentText.trim()) continue;
			canAcceptToolResult =
				hasToolCalls ||
				(hasRawItems && Boolean(m.openaiResponseItems?.some((item) => item.type === 'function_call')));
			sanitized.push(m);
			continue;
		}
		canAcceptToolResult = false;
		sanitized.push(m);
	}

	const input: Record<string, unknown>[] = [];
	for (const m of sanitized) {
		if (m.role === 'user') {
			if (Array.isArray(m.content)) {
				const contentParts = m.content.map((part) => {
					if (part.type === 'text') {
						return { type: 'input_text', text: part.text };
					}
					// Responses API의 input_image.image_url은 객체가 아닌 문자열 URL
					return { type: 'input_image', image_url: part.image_url.url };
				});
				input.push({ type: 'message', role: 'user', content: contentParts });
			} else {
				input.push({ type: 'message', role: 'user', content: m.content });
			}
			continue;
		}

		if (m.role === 'assistant') {
			if (m.openaiResponseItems && m.openaiResponseItems.length > 0) {
				for (const item of m.openaiResponseItems) {
					input.push({ ...item });
				}
				continue;
			}
			const contentText = typeof m.content === 'string' ? m.content : '';
			const hasToolCalls = !!(m.tool_calls && m.tool_calls.length > 0);
			const effectiveText =
				contentText && !isMockToolText(contentText)
					? contentText
					: !hasToolCalls && contentText
						? contentText
						: '';
			if (effectiveText) {
				input.push({
					type: 'message',
					role: 'assistant',
					content: [{ type: 'output_text', text: effectiveText }],
				});
			}
			if (hasToolCalls && m.tool_calls) {
				for (const tc of m.tool_calls) {
					input.push({
						type: 'function_call',
						call_id: tc.id,
						name: tc.name,
						arguments: JSON.stringify(tc.arguments),
					});
				}
			}
			continue;
		}

		if (m.role === 'tool') {
			input.push({
				type: 'function_call_output',
				call_id: m.tool_call_id || '',
				output: typeof m.content === 'string' ? m.content : JSON.stringify(m.content),
			});
		}
	}

	const instructions = systemParts.length > 0 ? systemParts.join('\n\n') : undefined;
	return {
		...(instructions ? { instructions } : {}),
		input,
	};
}

/**
 * ToolDefinition[]을 OpenAI Responses API의 flat 함수 도구 정의 배열로 변환합니다.
 */
export function formatOpenAIResponsesTools(
	tools?: ToolDefinition[],
): Array<{
	type: 'function';
	name: string;
	description: string;
	parameters: ToolDefinition['inputSchema'];
}> | undefined {
	if (!tools || tools.length === 0) return undefined;
	return tools.map((td) => ({
		type: 'function' as const,
		name: td.name,
		description: td.description,
		parameters: td.inputSchema,
	}));
}

/**
 * OpenAI Responses API용 `text.format` 구조화 출력 설정을 생성합니다.
 * (`json_schema`는 Chat Completions와 달리 flat 구조를 사용)
 */
export function buildOpenAIResponsesTextFormat(
	model: string,
	responseFormat?: ResponseFormatOptions,
): { format: Record<string, unknown> } | undefined {
	if (!responseFormat || !isOpenAIStructuredOutputModel(model, responseFormat.type)) {
		return undefined;
	}
	if (responseFormat.type === 'json_object') {
		return { format: { type: 'json_object' } };
	}
	return {
		format: {
			type: 'json_schema',
			name: responseFormat.jsonSchema.name,
			...(responseFormat.jsonSchema.description
				? { description: responseFormat.jsonSchema.description }
				: {}),
			schema: responseFormat.jsonSchema.schema,
			strict: responseFormat.jsonSchema.strict ?? true,
		},
	};
}

/**
 * OpenAI Responses API `usage` 객체를 Lumina `TokenUsage`로 변환합니다.
 */
export function mapOpenAIResponsesUsage(
	usage: OpenAIResponsesUsagePayload | undefined,
): TokenUsage | undefined {
	if (!usage) return undefined;
	const inputTokens = usage.input_tokens ?? 0;
	const outputTokens = usage.output_tokens ?? 0;
	const totalTokens = usage.total_tokens ?? (inputTokens + outputTokens);
	const cacheReadTokens = usage.input_tokens_details?.cached_tokens ?? 0;
	return {
		inputTokens,
		outputTokens,
		totalTokens,
		...(cacheReadTokens > 0 ? { cacheReadTokens } : {}),
	};
}

/**
 * OpenAI Responses API의 `status` / `incomplete_details.reason`을
 * Lumina 공통 `finishReason` 값으로 정규화합니다.
 */
export function mapOpenAIResponsesFinishReason(
	status?: string,
	incompleteReason?: string,
	hasToolCalls = false,
): string | undefined {
	if (status === 'incomplete') {
		if (incompleteReason === 'max_output_tokens') return 'length';
		if (incompleteReason === 'content_filter') return 'content_filter';
		return incompleteReason || 'incomplete';
	}
	if (hasToolCalls) return 'tool_calls';
	if (status === 'completed') return 'stop';
	return status || undefined;
}

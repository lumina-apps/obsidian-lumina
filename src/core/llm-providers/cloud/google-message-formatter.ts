/**
 * google-message-formatter.ts
 * ChatMessage 배열을 Gemini API 요청 형식으로 변환
 */
import type { ChatMessage, ToolDefinition } from '../../../shared/types/llm.types';
import { isMockToolText } from '../openai-formatter';

/**
 * system instruction 추출 (Gemini 전용: { parts: [{ text }] } 형식)
 */
export function getGeminiSystemInstruction(messages: ChatMessage[]) {
	const systemMsgs = messages.filter(m => m.role === 'system');
	if (systemMsgs.length === 0) return undefined;
	return {
		parts: [{ text: systemMsgs.map(m => m.content).join('\n') }]
	};
}

/**
 * ChatMessage[] → Gemini contents[]
 * - system role은 getGeminiSystemInstruction으로 분리했으므로 제외
 * - user role은 text + image_url multimodal 지원
 * - assistant role은 model role로 매핑 (text + functionCall parts)
 * - tool role은 user role로 매핑 (functionResponse parts)
 */
export function formatGeminiMessages(messages: ChatMessage[]) {
	const filtered = messages.filter(m => m.role !== 'system');
	const formatted = filtered.map((m) => {
		switch (m.role) {
			case 'user':
				return formatUserMessage(m);
			case 'assistant':
				return formatAssistantMessage(m);
			case 'tool':
				return formatToolMessage(m);
			default:
				return { role: 'user', parts: [{ text: String(m.content) }] };
		}
	});

	// 연속된 tool(functionResponse) 메시지를 단일 user 메시지로 병합 (병렬 함수 호출 대응)
	const toolMerged: typeof formatted = [];
	for (const msg of formatted) {
		const prev = toolMerged[toolMerged.length - 1];
		if (
			prev && prev.role === 'user' && msg.role === 'user'
			&& prev.parts.every(p => 'functionResponse' in p)
			&& msg.parts.every(p => 'functionResponse' in p)
		) {
			(prev.parts as unknown[]).push(...(msg.parts as unknown[]));
		} else {
			toolMerged.push(msg);
		}
	}

	// Gemini API 제약: 첫 메시지는 반드시 일반 'user' 역할이어야 함 (model이나 단독 functionResponse로 시작 불가)
	while (
		toolMerged.length > 0 &&
		(toolMerged[0].role !== 'user' || toolMerged[0].parts.some(p => 'functionResponse' in p))
	) {
		toolMerged.shift();
	}

	// 빈 model 파트 제거 및 연속된 동일 role(user->user, model->model) 안전 병합
	const merged: typeof formatted = [];
	for (const msg of toolMerged) {
		if (msg.role === 'model' && msg.parts.length === 0) {
			continue;
		}
		const prev = merged[merged.length - 1];
		if (prev && prev.role === msg.role) {
			(prev.parts as unknown[]).push(...(msg.parts as unknown[]));
		} else {
			merged.push(msg);
		}
	}

	return merged;
}

/**
 * Gemini tools → [{ functionDeclarations }] 형식 (원본 JSON Schema 호환을 위해 parametersJsonSchema 사용)
 */
export function formatGeminiTools(tools?: ToolDefinition[]) {
	if (!tools || tools.length === 0) return undefined;
	return [{
		functionDeclarations: tools.map(td => ({
			name: td.name,
			description: td.description,
			parametersJsonSchema: td.inputSchema,
		}))
	}];
}

// ─── Internal helpers ──────────────────────────────────────────────────────

function formatUserMessage(m: ChatMessage) {
	if (Array.isArray(m.content)) {
		const parts = m.content.map(c => {
			if (c.type === 'text') {
				return { text: c.text };
			} else {
				const match = c.image_url.url.match(/^data:([^;]+);base64,(.+)$/);
				if (match) {
					return {
						inlineData: {
							mimeType: match[1],
							data: match[2],
						}
					};
				}
				return { text: '[Image Url]' };
			}
		});
		return { role: 'user', parts };
	}
	return { role: 'user', parts: [{ text: m.content }] };
}

function formatAssistantMessage(m: ChatMessage) {
	const parts: Array<
		| { text: string; thoughtSignature?: string }
		| { functionCall: { id?: string; name: string; args: Record<string, unknown> }; thoughtSignature?: string }
	> = [];

	const contentText = typeof m.content === 'string' ? m.content : '';
	if (contentText && !isMockToolText(contentText)) {
		parts.push({ text: contentText });
	}

	if (m.tool_calls && m.tool_calls.length > 0) {
		for (const tc of m.tool_calls) {
			parts.push({
				functionCall: {
					...(tc.id ? { id: tc.id } : {}),
					name: tc.name,
					args: tc.arguments,
				},
				...(tc.thoughtSignature ? { thoughtSignature: tc.thoughtSignature } : {})
			});
		}
	}

	if (parts.length === 0 && contentText) {
		parts.push({ text: contentText });
	}

	// 비-함수호출 model 응답의 thoughtSignature가 있으면 마지막 text 파트에 보존
	if (m.thoughtSignature) {
		for (let i = parts.length - 1; i >= 0; i--) {
			const p = parts[i];
			if ('text' in p) {
				p.thoughtSignature = m.thoughtSignature;
				break;
			}
		}
	}

	return { role: 'model', parts };
}

function formatToolMessage(m: ChatMessage) {
	let responseObj: Record<string, unknown> = { content: m.content };
	try {
		if (typeof m.content === 'string') {
			const parsed = JSON.parse(m.content) as unknown;
			if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
				responseObj = parsed as Record<string, unknown>;
			}
		}
	} catch {
		// not a JSON string, keep wrapping
	}

	return {
		role: 'user',
		parts: [
			{
				functionResponse: {
					...(m.tool_call_id ? { id: m.tool_call_id } : {}),
					name: m.name || '',
					response: responseObj,
				},
			}
		]
	};
}
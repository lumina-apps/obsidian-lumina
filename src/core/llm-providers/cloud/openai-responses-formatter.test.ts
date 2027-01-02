import { describe, it, expect } from 'vitest';
import {
	buildOpenAIResponsesTextFormat,
	formatOpenAIResponsesInput,
	formatOpenAIResponsesTools,
	mapOpenAIResponsesFinishReason,
	mapOpenAIResponsesUsage,
} from './openai-responses-formatter';
import type { ChatMessage, ToolDefinition } from '../../../shared/types/llm.types';

describe('openai-responses-formatter', () => {
	it('system 메시지를 instructions로 분리하고 멀티모달 input_image URL을 문자열로 변환한다', () => {
		const messages: ChatMessage[] = [
			{ role: 'system', content: 'Rule 1' },
			{ role: 'system', content: 'Rule 2' },
			{
				role: 'user',
				content: [
					{ type: 'text', text: 'Inspect this' },
					{ type: 'image_url', image_url: { url: 'data:image/png;base64,AAA=' } },
				],
			},
		];

		const res = formatOpenAIResponsesInput(messages);
		expect(res.instructions).toBe('Rule 1\n\nRule 2');
		expect(res.input).toEqual([
			{
				type: 'message',
				role: 'user',
				content: [
					{ type: 'input_text', text: 'Inspect this' },
					{ type: 'input_image', image_url: 'data:image/png;base64,AAA=' },
				],
			},
		]);
	});

	it('고아 tool 메시지와 빈 assistant 메시지를 제거하고 openaiResponseItems 원형 순서를 보존한다', () => {
		const rawItems = [
			{ type: 'reasoning', id: 'rs_1', encrypted_content: 'enc-abc', summary: [{ type: 'summary_text', text: 'plan' }] },
			{ type: 'function_call', call_id: 'call_1', name: 'read_note', arguments: '{"path":"a.md"}' },
		];
		const messages: ChatMessage[] = [
			{ role: 'tool', tool_call_id: 'orphan', content: 'drop me' },
			{ role: 'assistant', content: '   ' },
			{ role: 'user', content: 'Read a.md' },
			{
				role: 'assistant',
				content: 'Calling tool: read_note',
				openaiResponseItems: rawItems,
			},
			{ role: 'tool', tool_call_id: 'call_1', content: '{"ok":true}' },
			{ role: 'assistant', content: 'Done' },
		];

		const res = formatOpenAIResponsesInput(messages);
		expect(res.instructions).toBeUndefined();
		expect(res.input).toEqual([
			{ type: 'message', role: 'user', content: 'Read a.md' },
			{ ...rawItems[0] },
			{ ...rawItems[1] },
			{ type: 'function_call_output', call_id: 'call_1', output: '{"ok":true}' },
			{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Done' }] },
		]);
	});

	it('formatOpenAIResponsesTools는 flat 스키마를 반환하고 buildOpenAIResponsesTextFormat은 flat json_schema를 생성한다', () => {
		const tools: ToolDefinition[] = [
			{
				name: 'get_note',
				description: 'Read a note',
				inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
			},
		];
		expect(formatOpenAIResponsesTools(tools)).toEqual([
			{
				type: 'function',
				name: 'get_note',
				description: 'Read a note',
				parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
			},
		]);
		expect(formatOpenAIResponsesTools([])).toBeUndefined();

		expect(buildOpenAIResponsesTextFormat('gpt-6.2-sol', { type: 'json_object' })).toEqual({
			format: { type: 'json_object' },
		});
		expect(
			buildOpenAIResponsesTextFormat('gpt-6.2-sol', {
				type: 'json_schema',
				jsonSchema: {
					name: 'result',
					description: 'Result payload',
					schema: { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'] },
					strict: true,
				},
			}),
		).toEqual({
			format: {
				type: 'json_schema',
				name: 'result',
				description: 'Result payload',
				schema: { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'] },
				strict: true,
			},
		});
	});

	it('usage 및 finishReason을 Responses API 규격에 맞게 매핑한다', () => {
		expect(
			mapOpenAIResponsesUsage({
				input_tokens: 100,
				output_tokens: 40,
				total_tokens: 140,
				input_tokens_details: { cached_tokens: 30 },
			}),
		).toEqual({
			inputTokens: 100,
			outputTokens: 40,
			totalTokens: 140,
			cacheReadTokens: 30,
		});
		expect(mapOpenAIResponsesUsage(undefined)).toBeUndefined();

		expect(mapOpenAIResponsesFinishReason('incomplete', 'max_output_tokens', false)).toBe('length');
		expect(mapOpenAIResponsesFinishReason('incomplete', 'content_filter', false)).toBe('content_filter');
		expect(mapOpenAIResponsesFinishReason('completed', undefined, true)).toBe('tool_calls');
		expect(mapOpenAIResponsesFinishReason('completed', undefined, false)).toBe('stop');
	});
});

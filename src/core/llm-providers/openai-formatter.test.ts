import { describe, it, expect } from 'vitest';
import { isMockToolText, formatOpenAIMessages, formatOpenAITools } from './openai-formatter';
import type { ChatMessage, ToolDefinition } from '../../shared/types/llm.types';

describe('openai-formatter', () => {
	it('isMockToolText는 Calling tool 프리픽스만 true를 반환한다', () => {
		expect(isMockToolText('Calling tool read_note...')).toBe(true);
		expect(isMockToolText('Normal assistant text')).toBe(false);
	});

	it('formatOpenAIMessages는 고아 tool 메시지와 공백 assistant 메시지를 제거하고 정상 tool 체인을 유지한다', () => {
		const messages: ChatMessage[] = [
			{ role: 'system', content: 'System prompt' },
			{ role: 'tool', tool_call_id: 'orphan-1', content: 'orphan result' },
			{ role: 'assistant', content: '   ' },
			{ role: 'user', content: 'Read file A' },
			{
				role: 'assistant',
				content: 'Calling tool read_file',
				tool_calls: [{ id: 'tc-1', name: 'read_file', arguments: { path: 'A.md' } }],
			},
			{ role: 'tool', tool_call_id: 'tc-1', content: 'File A body' },
			{ role: 'assistant', content: 'Done reading A.' },
		];

		const formatted = formatOpenAIMessages(messages);

		expect(formatted).toEqual([
			{ role: 'system', content: 'System prompt' },
			{ role: 'user', content: 'Read file A' },
			{
				role: 'assistant',
				content: null,
				tool_calls: [
					{
						id: 'tc-1',
						type: 'function',
						function: { name: 'read_file', arguments: '{"path":"A.md"}' },
					},
				],
			},
			{ role: 'tool', tool_call_id: 'tc-1', content: 'File A body' },
			{ role: 'assistant', content: 'Done reading A.' },
		]);
	});

	it('formatOpenAIMessages는 tool_calls 없는 Calling tool 텍스트는 보존하고 비문자열 tool content를 직렬화한다', () => {
		const messages = [
			{ role: 'assistant', content: 'Calling tool display text' },
			{
				role: 'assistant',
				content: 'Calling tool search',
				tool_calls: [{ id: 'tc-2', name: 'search', arguments: { q: 'hi' } }],
			},
			{ role: 'tool', tool_call_id: 'tc-2', content: { ok: true } },
		] as unknown as ChatMessage[];

		const formatted = formatOpenAIMessages(messages);
		expect(formatted[0]).toEqual({ role: 'assistant', content: 'Calling tool display text' });
		expect(formatted[2]).toEqual({ role: 'tool', tool_call_id: 'tc-2', content: '{"ok":true}' });
	});

	it('formatOpenAITools는 빈 배열이면 undefined를 반환하고 도구가 있으면 OpenAI function 스키마로 변환한다', () => {
		expect(formatOpenAITools()).toBeUndefined();
		expect(formatOpenAITools([])).toBeUndefined();

		const tools: ToolDefinition[] = [
			{
				name: 'get_note',
				description: 'Read a note',
				inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
			},
		];

		expect(formatOpenAITools(tools)).toEqual([
			{
				type: 'function',
				function: {
					name: 'get_note',
					description: 'Read a note',
					parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
				},
			},
		]);
	});
});

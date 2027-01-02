import { describe, it, expect } from 'vitest';
import {
	OpenAIResponsesStreamAccumulator,
	parseOpenAIResponsesNonStream,
} from './openai-responses-stream';

describe('openai-responses-stream', () => {
	it('비스트리밍 응답에서 reasoning 요약, 텍스트, function_call, 원형 아이템을 파싱한다', () => {
		const res = parseOpenAIResponsesNonStream('{}', {
			status: 'completed',
			output: [
				{
					type: 'reasoning',
					id: 'rs_1',
					encrypted_content: 'enc-xyz',
					summary: [{ type: 'summary_text', text: 'Checking note' }],
				},
				{
					type: 'message',
					content: [{ type: 'output_text', text: 'Opening now.' }],
				},
				{
					type: 'function_call',
					call_id: 'call_42',
					name: 'read_note',
					arguments: '{"path":"a.md"}',
				},
			],
			usage: {
				input_tokens: 50,
				output_tokens: 20,
				total_tokens: 70,
				input_tokens_details: { cached_tokens: 10 },
			},
		});

		expect(res.content).toBe('<think>\nChecking note\n</think>\nOpening now.');
		expect(res.toolCalls).toEqual([
			{ id: 'call_42', name: 'read_note', arguments: { path: 'a.md' } },
		]);
		expect(res.openaiResponseItems).toHaveLength(3);
		expect(res.openaiResponseItems?.[0].encrypted_content).toBe('enc-xyz');
		expect(res.usage).toEqual({
			inputTokens: 50,
			outputTokens: 20,
			totalTokens: 70,
			cacheReadTokens: 10,
		});
		expect(res.finishReason).toBe('tool_calls');
		expect(res.isRefusal).toBe(false);
	});

	it('비스트리밍 failed 상태는 에러를 던진다', () => {
		expect(() =>
			parseOpenAIResponsesNonStream('{}', {
				status: 'failed',
				error: { message: 'boom' },
			}),
		).toThrow('boom');
	});

	it('SSE 스트림에서 reasoning 요약·텍스트·function_call 인자·encrypted_content·공백 없는 data 라인을 누적한다', () => {
		const chunks: string[] = [];
		const acc = new OpenAIResponsesStreamAccumulator((c) => chunks.push(c));
		const lines = [
			'event: response.created',
			'data: {"type":"response.created","response":{"id":"resp_1","status":"in_progress"}}',
			'data:{"type":"response.reasoning_summary_text.delta","delta":"Step 1"}',
			'data: {"type":"response.output_item.done","output_index":0,"item":{"type":"reasoning","id":"rs_1","encrypted_content":"enc-stream"}}',
			'data: {"type":"response.output_text.delta","delta":"Hello "}',
			'data: {"type":"response.output_text.delta","delta":"World"}',
			'data: {"type":"response.output_item.added","output_index":2,"item":{"type":"function_call","call_id":"call_9","name":"search","arguments":""}}',
			'data: {"type":"response.function_call_arguments.delta","output_index":2,"delta":"{\\"q\\":\\"ok\\"}"}',
			'data: {"type":"response.output_item.done","output_index":2,"item":{"type":"function_call","call_id":"call_9","name":"search","arguments":"{\\"q\\":\\"ok\\"}"}}',
			'data: {"type":"response.completed","response":{"status":"completed","usage":{"input_tokens":12,"output_tokens":8,"total_tokens":20}}}',
			'data: [DONE]',
		];
		for (const line of lines) acc.processLine(line);

		const res = acc.getResult();
		expect(chunks.join('')).toBe('<think>\nStep 1\n</think>\nHello World');
		expect(res.content).toBe('<think>\nStep 1\n</think>\nHello World');
		expect(res.toolCalls).toEqual([{ id: 'call_9', name: 'search', arguments: { q: 'ok' } }]);
		expect(res.openaiResponseItems?.[0]).toEqual({
			type: 'reasoning',
			id: 'rs_1',
			encrypted_content: 'enc-stream',
		});
		expect(res.usage).toEqual({ inputTokens: 12, outputTokens: 8, totalTokens: 20 });
		expect(res.finishReason).toBe('tool_calls');
	});

	it('incomplete(max_output_tokens)와 error/failed 이벤트를 정확히 처리한다', () => {
		const inc = new OpenAIResponsesStreamAccumulator();
		inc.processLine('data: {"type":"response.output_text.delta","delta":"partial"}');
		inc.processLine('data: {"type":"response.incomplete","response":{"status":"incomplete","incomplete_details":{"reason":"max_output_tokens"}}}');
		expect(inc.getResult().finishReason).toBe('length');

		const errAcc = new OpenAIResponsesStreamAccumulator();
		expect(() =>
			errAcc.processLine('data: {"type":"response.failed","response":{"error":{"message":"quota exceeded"}}}'),
		).toThrow('quota exceeded');
	});
});

/**
 * google-stream-parser.test.ts
 * Gemini JSON 스트림 파서의 정상 파싱 및 AbortSignal 중단 처리 검증
 */
import { describe, it, expect, vi } from 'vitest';
import { readGeminiStreamChunks } from './google-stream-parser';
import type { GeminiStreamChunk } from './google.types';

describe('readGeminiStreamChunks', () => {
	it('배열로 감싸진 Gemini JSON 스트림 청크를 순서대로 파싱한다', async () => {
		const chunks: GeminiStreamChunk[] = [];
		const encoder = new TextEncoder();
		const payload = JSON.stringify([
			{ candidates: [{ content: { parts: [{ text: 'Hello ' }] } }] },
			{ candidates: [{ content: { parts: [{ text: 'Gemini' }] } }] },
		]);
		const stream = new ReadableStream({
			start(controller) {
				controller.enqueue(encoder.encode(payload));
				controller.close();
			},
		});
		const response = new Response(stream);

		await readGeminiStreamChunks(response, undefined, (chunk) => {
			chunks.push(chunk);
		});

		expect(chunks).toHaveLength(2);
		expect(chunks[0].candidates?.[0]?.content?.parts?.[0]?.text).toBe('Hello ');
		expect(chunks[1].candidates?.[0]?.content?.parts?.[0]?.text).toBe('Gemini');
	});

	it('시작 전에 signal이 이미 aborted 상태면 reader.cancel() 후 AbortError를 던진다', async () => {
		const cancelSpy = vi.fn().mockResolvedValue(undefined);
		const controller = new AbortController();
		controller.abort();

		const stream = new ReadableStream({
			cancel: cancelSpy,
		});
		const response = new Response(stream);

		await expect(
			readGeminiStreamChunks(response, controller.signal, () => {}),
		).rejects.toMatchObject({ name: 'AbortError' });
		expect(cancelSpy).toHaveBeenCalledTimes(1);
	});

	it('onChunk 콜백 도중 signal이 abort되면 남은 청크를 건너뛰고 reader.cancel() 후 AbortError를 던진다', async () => {
		const chunks: GeminiStreamChunk[] = [];
		const controller = new AbortController();
		const cancelSpy = vi.fn().mockResolvedValue(undefined);
		const encoder = new TextEncoder();
		const payload = JSON.stringify([
			{ candidates: [{ content: { parts: [{ text: 'first' }] } }] },
			{ candidates: [{ content: { parts: [{ text: 'second' }] } }] },
		]);
		const stream = new ReadableStream({
			start(ctrl) {
				ctrl.enqueue(encoder.encode(payload));
			},
			cancel: cancelSpy,
		});
		const response = new Response(stream);

		await expect(
			readGeminiStreamChunks(response, controller.signal, (chunk) => {
				chunks.push(chunk);
				controller.abort();
			}),
		).rejects.toMatchObject({ name: 'AbortError' });

		expect(chunks).toHaveLength(1);
		expect(cancelSpy).toHaveBeenCalledTimes(1);
	});

	it('?alt=sse 표준 SSE 스트림(data: / data: 공백 없음 / [DONE])을 파싱한다', async () => {
		const chunks: GeminiStreamChunk[] = [];
		const encoder = new TextEncoder();
		const ssePayload = [
			': keep-alive',
			'data: {"candidates":[{"content":{"parts":[{"text":"SSE "}]}}]}',
			'data:{"candidates":[{"content":{"parts":[{"text":"OK"}]}}]}',
			'data: [DONE]',
			'',
		].join('\n');
		const stream = new ReadableStream({
			start(controller) {
				controller.enqueue(encoder.encode(ssePayload));
				controller.close();
			},
		});
		const response = new Response(stream, {
			headers: { 'Content-Type': 'text/event-stream' },
		});

		await readGeminiStreamChunks(response, undefined, (chunk) => {
			chunks.push(chunk);
		});

		expect(chunks).toHaveLength(2);
		expect(chunks[0].candidates?.[0]?.content?.parts?.[0]?.text).toBe('SSE ');
		expect(chunks[1].candidates?.[0]?.content?.parts?.[0]?.text).toBe('OK');
	});
});

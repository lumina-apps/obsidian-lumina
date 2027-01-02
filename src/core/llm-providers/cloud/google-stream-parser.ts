/**
 * google-stream-parser.ts
 * Gemini JSON 스트림 응답을 파싱하여 청크 단위로 전달
 */
import type { GeminiStreamChunk } from './google.types';
import { debugLogger } from '../../../shared/debugLogger';
import { createAbortError } from '../retry-helper';

/**
 * Gemini stream response body를 읽어 JSON 객체 단위로 onChunk 콜백 호출.
 * - 공식 `?alt=sse` 표준(`text/event-stream`, `data: {...}` / `data:{...}`)과
 * - 레거시/프록시 raw JSON 배열(`[...]`) 및 줄바꿈 JSON 스트림을 모두 지원합니다.
 */
export async function readGeminiStreamChunks(
	response: Response,
	signal: AbortSignal | undefined,
	onChunk: (chunk: GeminiStreamChunk) => void
): Promise<void> {
	const reader = response.body?.getReader();
	if (!reader) {
		throw new Error('Response body is not readable');
	}
	const contentType = response.headers?.get('content-type')?.toLowerCase() ?? '';
	let mode: 'auto' | 'sse' | 'json' = contentType.includes('text/event-stream') ? 'sse' : 'auto';

	const decoder = new TextDecoder('utf-8');
	let buffer = '';
	let braceCount = 0;
	let inString = false;
	let escape = false;
	let objectStart = -1;

	const emitJsonObject = async (rawJson: string): Promise<void> => {
		try {
			const chunk = JSON.parse(rawJson) as GeminiStreamChunk;
			onChunk(chunk);
		} catch (e) {
			debugLogger.logError('Gemini Stream Parse', `Failed to parse chunk: "${rawJson}". Error: ${e instanceof Error ? e.message : String(e)}`);
		}
		if (signal?.aborted) {
			await reader.cancel();
			throw createAbortError(signal.reason);
		}
	};

	const processSseLines = async (flush: boolean): Promise<void> => {
		while (true) {
			const newlineIdx = buffer.indexOf('\n');
			if (newlineIdx === -1) {
				if (!flush) break;
				const last = buffer.trim();
				buffer = '';
				if (!last) break;
				const match = last.match(/^data:\s?(.*)$/);
				if (match) {
					const payload = match[1].trim();
					if (payload && payload !== '[DONE]') {
						await emitJsonObject(payload);
					}
				}
				break;
			}
			const rawLine = buffer.slice(0, newlineIdx);
			buffer = buffer.slice(newlineIdx + 1);
			const line = rawLine.trim();
			if (!line || line.startsWith(':') || line.startsWith('event:')) continue;
			const match = line.match(/^data:\s?(.*)$/);
			if (!match) continue;
			const payload = match[1].trim();
			if (!payload || payload === '[DONE]') continue;
			await emitJsonObject(payload);
		}
	};

	const processJsonBuffer = async (): Promise<void> => {
		let i = 0;
		while (i < buffer.length) {
			const char = buffer[i];

			if (inString) {
				if (escape) {
					escape = false;
				} else if (char === '\\') {
					escape = true;
				} else if (char === '"') {
					inString = false;
				}
			} else {
				if (char === '"') {
					inString = true;
				} else if (char === '{') {
					if (braceCount === 0) {
						objectStart = i;
					}
					braceCount++;
				} else if (char === '}') {
					braceCount--;
					if (braceCount === 0 && objectStart !== -1) {
						const objStr = buffer.substring(objectStart, i + 1);
						await emitJsonObject(objStr);
						buffer = buffer.substring(i + 1);
						i = -1;
						objectStart = -1;
					}
				}
			}
			i++;
		}
	};

	try {
		while (true) {
			if (signal?.aborted) {
				await reader.cancel();
				throw createAbortError(signal.reason);
			}
			const { done, value } = await reader.read();
			if (done) break;

			buffer += decoder.decode(value, { stream: true });

			if (mode === 'auto') {
				const trimmed = buffer.trimStart();
				if (!trimmed) continue;
				if (trimmed.startsWith('data:') || trimmed.startsWith('event:') || trimmed.startsWith(':')) {
					mode = 'sse';
				} else if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
					mode = 'json';
				} else {
					continue;
				}
			}

			if (mode === 'sse') {
				await processSseLines(false);
			} else {
				await processJsonBuffer();
			}
		}

		if (mode === 'sse') {
			await processSseLines(true);
		}
		if (signal?.aborted) {
			throw createAbortError(signal.reason);
		}
	} finally {
		reader.releaseLock();
	}
}
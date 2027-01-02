/**
 * openai-responses-stream.ts
 * OpenAI Responses API(`/v1/responses`)의 스트리밍 SSE 이벤트 및 비스트리밍 응답 파서.
 */
import type {
	OpenAIResponseOutputItem,
	TokenUsage,
	ToolCall,
} from '../../../shared/types/llm.types';
import { debugLogger } from '../../../shared/debugLogger';
import { generateUUID } from '../../../shared/utils/uuid';
import {
	mapOpenAIResponsesFinishReason,
	mapOpenAIResponsesUsage,
	type OpenAIResponsesUsagePayload,
} from './openai-responses-formatter';

export interface OpenAIResponsesRawResponse {
	id?: string;
	status?: string;
	output?: OpenAIResponseOutputItem[];
	usage?: OpenAIResponsesUsagePayload;
	incomplete_details?: {
		reason?: string;
	};
	error?: {
		message?: string;
		code?: string;
	} | null;
}

export interface OpenAIResponsesStreamEvent {
	type?: string;
	delta?: string;
	output_index?: number;
	item?: OpenAIResponseOutputItem;
	response?: OpenAIResponsesRawResponse;
	message?: string;
	error?: {
		message?: string;
		code?: string;
	};
}

export interface OpenAIResponsesParsedResult {
	content: string;
	toolCalls: ToolCall[];
	openaiResponseItems?: OpenAIResponseOutputItem[];
	usage?: TokenUsage;
	finishReason?: string;
	isRefusal: boolean;
}

/** 함수 호출 arguments JSON 문자열을 안전하게 파싱합니다. */
function parseToolArguments(rawArgs: unknown): Record<string, unknown> {
	if (rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs)) {
		return rawArgs as Record<string, unknown>;
	}
	if (typeof rawArgs !== 'string' || !rawArgs.trim()) {
		return {};
	}
	try {
		const parsed: unknown = JSON.parse(rawArgs);
		if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
			return parsed as Record<string, unknown>;
		}
		return {};
	} catch {
		debugLogger.logDebug('OpenAI Responses', `Failed to parse function_call arguments: ${rawArgs}`);
		return {};
	}
}

/** 보존 대상 output 아이템 타입(`reasoning`, `message`, `function_call`)인지 판별합니다. */
function isPreservableOutputItem(item: OpenAIResponseOutputItem): boolean {
	return item.type === 'reasoning' || item.type === 'message' || item.type === 'function_call';
}

/** reasoning 아이템의 `summary` 배열에서 텍스트 요약을 추출합니다. */
function extractReasoningSummaryText(item: OpenAIResponseOutputItem): string {
	const summary = item.summary;
	if (!Array.isArray(summary)) return '';
	const parts: string[] = [];
	for (const entry of summary) {
		if (entry && typeof entry === 'object') {
			const text = (entry as { text?: unknown }).text;
			if (typeof text === 'string' && text) {
				parts.push(text);
			}
		}
	}
	return parts.join('');
}

/**
 * OpenAI Responses API 비스트리밍 응답을 파싱합니다.
 */
export function parseOpenAIResponsesNonStream(
	rawBody: string,
	data: OpenAIResponsesRawResponse,
): OpenAIResponsesParsedResult {
	if (data.status === 'failed' || data.error) {
		const message = data.error?.message || `OpenAI Responses API failed. Response: ${rawBody}`;
		throw new Error(`OpenAI Responses Error: ${message}`);
	}
	if (!Array.isArray(data.output)) {
		throw new Error(`OpenAI API returned an empty response. Response: ${rawBody}`);
	}

	let content = '';
	let isRefusal = false;
	const toolCalls: ToolCall[] = [];
	const preservedItems: OpenAIResponseOutputItem[] = [];

	for (const item of data.output) {
		if (!item || typeof item !== 'object') continue;
		if (isPreservableOutputItem(item)) {
			preservedItems.push(item);
		}
		if (item.type === 'reasoning') {
			const summaryText = extractReasoningSummaryText(item);
			if (summaryText) {
				content += `<think>\n${summaryText}\n</think>\n`;
			}
		} else if (item.type === 'message') {
			const parts = item.content;
			if (Array.isArray(parts)) {
				for (const part of parts) {
					if (!part || typeof part !== 'object') continue;
					const record = part as { type?: string; text?: string; refusal?: string };
					if (record.type === 'output_text' && typeof record.text === 'string') {
						content += record.text;
					} else if (record.type === 'refusal') {
						isRefusal = true;
						if (typeof record.refusal === 'string' && record.refusal) {
							debugLogger.logWarn('llm', `OpenAI Responses refusal: ${record.refusal}`);
						}
					}
				}
			}
		} else if (item.type === 'function_call') {
			const callId = typeof item.call_id === 'string' && item.call_id
				? item.call_id
				: typeof item.id === 'string' && item.id
					? item.id
					: generateUUID();
			const name = typeof item.name === 'string' ? item.name : '';
			toolCalls.push({
				id: callId,
				name,
				arguments: parseToolArguments(item.arguments),
			});
		}
	}

	const usage = mapOpenAIResponsesUsage(data.usage);
	const finishReason = mapOpenAIResponsesFinishReason(
		data.status,
		data.incomplete_details?.reason,
		toolCalls.length > 0,
	);

	return {
		content,
		toolCalls,
		...(preservedItems.length > 0 ? { openaiResponseItems: preservedItems } : {}),
		usage,
		finishReason,
		isRefusal,
	};
}

/**
 * OpenAI Responses API SSE 스트림 이벤트를 누적해 최종 결과를 조립하는 상태 머신입니다.
 */
export class OpenAIResponsesStreamAccumulator {
	private content = '';
	private isThinking = false;
	private isRefusal = false;
	private status: string | undefined;
	private incompleteReason: string | undefined;
	private usage: TokenUsage | undefined;
	private readonly outputItems: Array<OpenAIResponseOutputItem | undefined> = [];
	private readonly finalizedIndices = new Set<number>();
	private readonly fnArgsBuffers = new Map<number, string>();
	private readonly onChunk: ((text: string) => void) | undefined;

	constructor(onChunk?: (text: string) => void) {
		this.onChunk = onChunk;
	}

	/** SSE 라인 한 줄을 처리합니다. (`data: {...}` 및 공백 없는 `data:{...}` 모두 지원) */
	processLine(line: string): void {
		const cleanLine = line.trim();
		if (!cleanLine || cleanLine.startsWith(':') || cleanLine.startsWith('event:')) return;
		const match = cleanLine.match(/^data:\s?(.*)$/);
		if (!match) return;
		const dataStr = match[1].trim();
		if (!dataStr || dataStr === '[DONE]') return;

		let event: OpenAIResponsesStreamEvent;
		try {
			event = JSON.parse(dataStr) as OpenAIResponsesStreamEvent;
		} catch {
			return;
		}
		this.processEvent(event);
	}

	/** 누적된 최종 결과를 반환합니다. */
	getResult(): OpenAIResponsesParsedResult {
		this.closeThinkingIfOpen();

		const preservedItems: OpenAIResponseOutputItem[] = [];
		const toolCalls: ToolCall[] = [];

		for (let i = 0; i < this.outputItems.length; i++) {
			const item = this.outputItems[i];
			if (!item) continue;

			if (item.type === 'function_call') {
				const rawArgs = typeof item.arguments === 'string' && item.arguments
					? item.arguments
					: this.fnArgsBuffers.get(i) ?? '';
				const normalizedItem: OpenAIResponseOutputItem = {
					...item,
					arguments: rawArgs,
				};
				preservedItems.push(normalizedItem);
				const callId = typeof item.call_id === 'string' && item.call_id
					? item.call_id
					: typeof item.id === 'string' && item.id
						? item.id
						: generateUUID();
				const name = typeof item.name === 'string' ? item.name : '';
				toolCalls.push({
					id: callId,
					name,
					arguments: parseToolArguments(rawArgs),
				});
			} else if (isPreservableOutputItem(item)) {
				preservedItems.push(item);
			}
		}

		const finishReason = mapOpenAIResponsesFinishReason(
			this.status,
			this.incompleteReason,
			toolCalls.length > 0,
		);

		return {
			content: this.content,
			toolCalls,
			...(preservedItems.length > 0 ? { openaiResponseItems: preservedItems } : {}),
			usage: this.usage,
			finishReason,
			isRefusal: this.isRefusal,
		};
	}

	// ─── Private ──────────────────────────────────────────────────────────

	private openThinkingIfNeeded(): void {
		if (!this.isThinking) {
			this.isThinking = true;
			const openTag = '<think>\n';
			this.content += openTag;
			this.onChunk?.(openTag);
		}
	}

	private closeThinkingIfOpen(): void {
		if (this.isThinking) {
			this.isThinking = false;
			const closeTag = '\n</think>\n';
			this.content += closeTag;
			this.onChunk?.(closeTag);
		}
	}

	private processEvent(event: OpenAIResponsesStreamEvent): void {
		const type = event.type;
		if (!type) return;

		if (type === 'error') {
			const msg = event.error?.message || event.message || 'Unknown OpenAI Responses stream error';
			throw new Error(`OpenAI Responses Stream Error: ${msg}`);
		}

		if (type === 'response.failed') {
			const msg =
				event.response?.error?.message ||
				event.error?.message ||
				'OpenAI Responses stream failed';
			throw new Error(`OpenAI Responses Stream Failed: ${msg}`);
		}

		if (
			(type === 'response.reasoning_summary_text.delta' || type === 'response.reasoning_text.delta') &&
			typeof event.delta === 'string' &&
			event.delta
		) {
			this.openThinkingIfNeeded();
			this.content += event.delta;
			this.onChunk?.(event.delta);
			return;
		}

		if (type === 'response.output_text.delta' && typeof event.delta === 'string' && event.delta) {
			this.closeThinkingIfOpen();
			this.content += event.delta;
			this.onChunk?.(event.delta);
			return;
		}

		if (type === 'response.refusal.delta' || type === 'response.refusal.done') {
			this.isRefusal = true;
			return;
		}

		if (type === 'response.output_item.added' && event.item) {
			const idx = typeof event.output_index === 'number' ? event.output_index : this.outputItems.length;
			this.outputItems[idx] = event.item;
			if (event.item.type === 'function_call') {
				const initialArgs = typeof event.item.arguments === 'string' ? event.item.arguments : '';
				if (!this.fnArgsBuffers.has(idx)) {
					this.fnArgsBuffers.set(idx, initialArgs);
				}
			}
			return;
		}

		if (type === 'response.function_call_arguments.delta' && typeof event.delta === 'string') {
			this.closeThinkingIfOpen();
			const idx = typeof event.output_index === 'number' ? event.output_index : Math.max(0, this.outputItems.length - 1);
			this.fnArgsBuffers.set(idx, (this.fnArgsBuffers.get(idx) ?? '') + event.delta);
			return;
		}

		if (type === 'response.output_item.done' && event.item) {
			const idx = typeof event.output_index === 'number' ? event.output_index : this.outputItems.length;
			this.outputItems[idx] = event.item;
			this.finalizedIndices.add(idx);
			if (event.item.type === 'function_call' && typeof event.item.arguments === 'string') {
				this.fnArgsBuffers.set(idx, event.item.arguments);
			}
			return;
		}

		if ((type === 'response.completed' || type === 'response.incomplete') && event.response) {
			this.closeThinkingIfOpen();
			this.status = event.response.status ?? (type === 'response.incomplete' ? 'incomplete' : 'completed');
			this.incompleteReason = event.response.incomplete_details?.reason;
			const mappedUsage = mapOpenAIResponsesUsage(event.response.usage);
			if (mappedUsage) {
				this.usage = mappedUsage;
			}
			if (Array.isArray(event.response.output)) {
				for (let i = 0; i < event.response.output.length; i++) {
					if (!this.finalizedIndices.has(i) && event.response.output[i]) {
						this.outputItems[i] = event.response.output[i];
					}
				}
			}
		}
	}
}

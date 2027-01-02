/**
 * anthropic-stream-parser.ts
 * Anthropic API 스트림 응답 파싱 및 non-streaming 응답 변환
 */
import type {
	AnthropicContentBlock,
	AnthropicThinkingBlock,
	TokenUsage,
	ToolCall,
} from '../../../shared/types/llm.types';
import type { AnthropicBlock, AnthropicStreamChunk, AnthropicResponse, AnthropicUsagePayload } from './anthropic.types';
import { debugLogger } from '../../../shared/debugLogger';

/** Anthropic usage 객체를 TokenUsage로 변환하며 0보다 큰 캐시 토큰만 선택적으로 포함합니다. */
import { generateUUID } from '../../../shared/utils/uuid';
function buildAnthropicTokenUsage(
	usage: AnthropicUsagePayload,
	prevUsage?: TokenUsage,
	hasInputFields = true,
): TokenUsage {
	const cacheReadTokens = usage.cache_read_input_tokens ?? prevUsage?.cacheReadTokens ?? 0;
	const cacheCreationTokens = usage.cache_creation_input_tokens ?? prevUsage?.cacheCreationTokens ?? 0;
	const inputTokens = hasInputFields
		? (usage.input_tokens ?? 0) + cacheCreationTokens + cacheReadTokens
		: (prevUsage?.inputTokens ?? 0);
	const outputTokens = usage.output_tokens ?? prevUsage?.outputTokens ?? 0;

	return {
		inputTokens,
		outputTokens,
		totalTokens: inputTokens + outputTokens,
		...(cacheReadTokens > 0 ? { cacheReadTokens } : {}),
		...(cacheCreationTokens > 0 ? { cacheCreationTokens } : {}),
	};
}

// ─── Stream Accumulator ─────────────────────────────────────────────────────

/**
 * SSE 라인을 한 줄씩 받아 Anthropic 스트리밍 응답을 누적하는 상태 머신입니다.
 * `readStreamLines` 콜백 내에서 `processLine()`을 호출하여 사용합니다.
 */
export class AnthropicStreamAccumulator {
	private fullContent = '';
	private readonly accumulatedBlocks: AnthropicBlock[] = [];
	private usage: TokenUsage | undefined;
	private finishReason: string | undefined;
	private onChunk: ((text: string) => void) | undefined;
	private isThinking = false;

	constructor(onChunk?: (text: string) => void) {
		this.onChunk = onChunk;
	}

	/** SSE 라인 한 줄을 처리합니다 */
	processLine(line: string): void {
		const cleanLine = line.trim();
		if (!cleanLine) return;

		const dataMatch = cleanLine.match(/^data:\s?(.*)$/);
		if (!dataMatch) return;
		const dataStr = dataMatch[1];

		try {
			const chunk = JSON.parse(dataStr) as AnthropicStreamChunk;
			this.processChunk(chunk);
		} catch {
			// ignore parse errors
		}
	}

	/** 누적된 결과를 반환합니다 */
	getResult(): {
		fullContent: string;
		toolCalls: ToolCall[];
		thinkingBlocks?: AnthropicThinkingBlock[];
		anthropicContentBlocks?: AnthropicContentBlock[];
		usage?: TokenUsage;
		finishReason?: string;
	} {
		if (this.isThinking) {
			this.isThinking = false;
			const closeTag = '\n</think>\n';
			this.fullContent += closeTag;
			this.onChunk?.(closeTag);
		}
		const { toolCalls, anthropicContentBlocks } = this.extractToolCallsAndOrderedBlocks();
		const thinkingBlocks = this.extractThinkingBlocks();
		return {
			fullContent: this.fullContent,
			toolCalls,
			...(thinkingBlocks ? { thinkingBlocks } : {}),
			...(thinkingBlocks && anthropicContentBlocks ? { anthropicContentBlocks } : {}),
			usage: this.usage,
			finishReason: this.finishReason,
		};
	}

	// ─── Private ──────────────────────────────────────────────────────────

	private processChunk(chunk: AnthropicStreamChunk): void {
		if (chunk.type === 'error') {
			const errorMsg = chunk.error?.message || 'Unknown Anthropic stream error';
			throw new Error(`Anthropic Stream Error: ${errorMsg}`);
		}
		if (chunk.type === 'message_start' && chunk.message?.usage) {
			this.usage = buildAnthropicTokenUsage(chunk.message.usage);
		}
		else if (chunk.type === 'content_block_start') {
			const index = chunk.index ?? 0;
			this.accumulatedBlocks[index] = {
				type: chunk.content_block?.type,
				id: chunk.content_block?.id || '',
				name: chunk.content_block?.name || '',
				input: '',
				text: '',
				thinking: chunk.content_block?.thinking || '',
				signature: chunk.content_block?.signature || '',
				data: chunk.content_block?.data || '',
			};
		}
		else if (chunk.type === 'content_block_delta') {
			const index = chunk.index ?? 0;
			const block = this.accumulatedBlocks[index];
			if (block) {
				if (chunk.delta?.type === 'thinking_delta' && chunk.delta.thinking) {
					if (!this.isThinking) {
						this.isThinking = true;
						const openTag = '<think>\n';
						this.fullContent += openTag;
						this.onChunk?.(openTag);
					}
					block.thinking = (block.thinking || '') + chunk.delta.thinking;
					this.fullContent += chunk.delta.thinking;
					this.onChunk?.(chunk.delta.thinking);
				}
				else if (chunk.delta?.type === 'signature_delta' && chunk.delta.signature) {
					block.signature = (block.signature || '') + chunk.delta.signature;
				}
				else if (chunk.delta?.type === 'text_delta' && chunk.delta.text && block.type === 'text') {
					if (this.isThinking) {
						this.isThinking = false;
						const closeTag = '\n</think>\n';
						this.fullContent += closeTag;
						this.onChunk?.(closeTag);
					}
					block.text = (block.text || '') + chunk.delta.text;
					this.fullContent += chunk.delta.text;
					this.onChunk?.(chunk.delta.text);
				}
				else if (chunk.delta?.type === 'input_json_delta' && chunk.delta.partial_json) {
					if (this.isThinking) {
						this.isThinking = false;
						const closeTag = '\n</think>\n';
						this.fullContent += closeTag;
						this.onChunk?.(closeTag);
					}
					block.input = (block.input || '') + chunk.delta.partial_json;
				}
			}
		}
		else if (chunk.type === 'message_delta') {
			if (this.isThinking) {
				this.isThinking = false;
				const closeTag = '\n</think>\n';
				this.fullContent += closeTag;
				this.onChunk?.(closeTag);
			}
			if (chunk.delta?.stop_reason) {
				this.finishReason = chunk.delta.stop_reason;
			}
			if (chunk.usage) {
				const hasInputFields =
					typeof chunk.usage.input_tokens === 'number' ||
					typeof chunk.usage.cache_creation_input_tokens === 'number' ||
					typeof chunk.usage.cache_read_input_tokens === 'number';
				this.usage = buildAnthropicTokenUsage(chunk.usage, this.usage, hasInputFields);
			}
		}
	}

	/**
	 * tool_use 목록과 interleaved thinking 원본 순서를 보존한 content 블록 배열을 함께 추출합니다.
	 * tool_use 블록의 id를 양쪽에서 동일하게 유지합니다.
	 */
	private extractToolCallsAndOrderedBlocks(): {
		toolCalls: ToolCall[];
		anthropicContentBlocks?: AnthropicContentBlock[];
	} {
		const toolCalls: ToolCall[] = [];
		const orderedBlocks: AnthropicContentBlock[] = [];
		for (const block of this.accumulatedBlocks) {
			if (!block) continue;
			if (block.type === 'thinking' && block.signature) {
				orderedBlocks.push({
					type: 'thinking',
					thinking: block.thinking || '',
					signature: block.signature,
				});
			} else if (block.type === 'redacted_thinking' && block.data) {
				orderedBlocks.push({
					type: 'redacted_thinking',
					data: block.data,
				});
			} else if (block.type === 'text' && block.text) {
				orderedBlocks.push({
					type: 'text',
					text: block.text,
				});
			} else if (block.type === 'tool_use') {
				try {
					const id = block.id || generateUUID();
					const name = block.name || '';
					const args = block.input ? JSON.parse(block.input) as Record<string, unknown> : {};
					toolCalls.push({ id, name, arguments: args });
					orderedBlocks.push({ type: 'tool_use', id, name, input: args });
				} catch {
					debugLogger.logDebug('Anthropic Stream', `Failed to parse Anthropic tool arguments: ${block.input}`);
				}
			}
		}
		return {
			toolCalls,
			anthropicContentBlocks: orderedBlocks.length > 0 ? orderedBlocks : undefined,
		};
	}

	/** 도구 호출 다중 턴 재전송을 위해 서명이 포함된 thinking/redacted_thinking 블록을 추출합니다. */
	private extractThinkingBlocks(): AnthropicThinkingBlock[] | undefined {
		const blocks: AnthropicThinkingBlock[] = [];
		for (const block of this.accumulatedBlocks) {
			if (!block) continue;
			if (block.type === 'thinking' && block.signature) {
				blocks.push({
					type: 'thinking',
					thinking: block.thinking || '',
					signature: block.signature,
				});
			} else if (block.type === 'redacted_thinking' && block.data) {
				blocks.push({
					type: 'redacted_thinking',
					data: block.data,
				});
			}
		}
		return blocks.length > 0 ? blocks : undefined;
	}
}

// ─── Non-Streaming Response Parser ──────────────────────────────────────────

/**
 * Anthropic non-streaming 응답을 파싱하여 content, toolCalls, thinkingBlocks, usage, finishReason을 반환합니다.
 * 응답이 비어 있으면 Error를 throw합니다.
 */
export function parseAnthropicNonStreamResponse(rawBody: string, data: AnthropicResponse): {
	fullContent: string;
	toolCalls: ToolCall[];
	thinkingBlocks?: AnthropicThinkingBlock[];
	anthropicContentBlocks?: AnthropicContentBlock[];
	usage?: TokenUsage;
	finishReason?: string;
} {
	if (!data.content) {
		throw new Error(`Anthropic API returned an empty response. Response: ${rawBody}`);
	}

	let fullContent = '';
	const toolCalls: ToolCall[] = [];
	const thinkingBlocks: AnthropicThinkingBlock[] = [];
	const orderedBlocks: AnthropicContentBlock[] = [];

	for (const block of data.content) {
		if (block.type === 'thinking') {
			if (block.thinking) {
				fullContent += `<think>\n${block.thinking}\n</think>\n`;
			}
			if (block.signature) {
				const thinkingBlock: AnthropicThinkingBlock = {
					type: 'thinking',
					thinking: block.thinking || '',
					signature: block.signature,
				};
				thinkingBlocks.push(thinkingBlock);
				orderedBlocks.push(thinkingBlock);
			}
		} else if (block.type === 'redacted_thinking' && block.data) {
			const redactedBlock: AnthropicThinkingBlock = {
				type: 'redacted_thinking',
				data: block.data,
			};
			thinkingBlocks.push(redactedBlock);
			orderedBlocks.push(redactedBlock);
		} else if (block.type === 'text') {
			const text = block.text || '';
			fullContent += text;
			if (text) {
				orderedBlocks.push({ type: 'text', text });
			}
		} else if (block.type === 'tool_use') {
			const id = block.id || generateUUID();
			const name = block.name || '';
			const args = block.input || {};
			toolCalls.push({ id, name, arguments: args });
			orderedBlocks.push({ type: 'tool_use', id, name, input: args });
		}
	}

	const usage = data.usage ? buildAnthropicTokenUsage(data.usage) : undefined;

	return {
		fullContent,
		toolCalls,
		...(thinkingBlocks.length > 0 ? { thinkingBlocks } : {}),
		...(thinkingBlocks.length > 0 && orderedBlocks.length > 0 ? { anthropicContentBlocks: orderedBlocks } : {}),
		usage,
		finishReason: data.stop_reason || undefined,
	};
}
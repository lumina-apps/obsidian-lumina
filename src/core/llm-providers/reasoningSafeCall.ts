/**
 * reasoningSafeCall.ts
 *
 * 기본 추론(thinking)이 켜지는 채팅 모델 사용 시 출력 토큰 소진으로 인한
 * 잘림·빈 응답을 감지하고 `reasoning: { effort: 'off' }`로 1회 복구 재시도하는 공용 헬퍼입니다.
 */

import type {
	ChatMessage,
	ChatOptions,
	ILLMProvider,
	TokenUsage,
} from '../../shared/types/llm.types';
import {
	isTruncatedFinishReason,
	stripAllReasoningBlocks,
} from '../../shared/utils/llmTextSanitizer';

/** 사용자 설정 `maxOutputTokens`가 과도하게 큰 경우의 안전 상한 */
export const SAFE_MAX_OUTPUT_TOKENS_CEILING = 32_768;

/** 잘림·빈 응답 복구 재시도 시 시스템 프롬프트에 덧붙이는 기본 간결 출력 지시문 */
export const DEFAULT_CONCISE_RETRY_INSTRUCTION =
	'CRITICAL: Keep internal thinking minimal and output the complete response directly so it fits comfortably within the output token limit without truncation.';

/**
 * 사용자 설정 `maxOutputTokens`를 고려하되 `minTokens` 이상, `ceiling` 이하의 안전한 출력 토큰 상한을 계산합니다.
 */
export function resolveSafeMaxOutputTokens(
	configuredMaxTokens: number | undefined,
	minTokens: number,
	ceiling: number = SAFE_MAX_OUTPUT_TOKENS_CEILING,
): number {
	if (typeof configuredMaxTokens === 'number' && Number.isFinite(configuredMaxTokens) && configuredMaxTokens > 0) {
		return Math.min(ceiling, Math.max(minTokens, Math.trunc(configuredMaxTokens)));
	}
	return minTokens;
}

/**
 * 메시지 배열을 변경하지 않고 첫 번째 문자열 system 메시지에(없으면 맨 앞에) 재시도 지시문을 덧붙입니다.
 */
function appendRetryInstruction(
	messages: readonly ChatMessage[],
	instruction: string,
): ChatMessage[] {
	const copy = [...messages];
	const sysIdx = copy.findIndex((m) => m.role === 'system' && typeof m.content === 'string');
	if (sysIdx !== -1) {
		const target = copy[sysIdx];
		copy[sysIdx] = {
			...target,
			content: `${target.content as string}\n\n${instruction}`,
		};
		return copy;
	}
	return [{ role: 'system', content: instruction }, ...copy];
}

/** 잘림·빈 응답 1회 재시도 호출 결과 */
export interface TruncationRetryResult {
	/** 채택된 응답의 원문 텍스트 */
	rawContent: string;
	/** 정제 함수가 적용된 본문 텍스트 */
	cleanedContent: string;
	/** 채택된 응답의 종료 사유 */
	finishReason?: string;
	/** 채택된 응답의 토큰 사용량 */
	usage?: TokenUsage;
	/** 1회 복구 재시도 수행 여부 */
	retried: boolean;
	/** 최종 채택된 응답이 출력 토큰 한도에서 잘렸는지 여부 */
	truncated: boolean;
	/** 본문은 비어 있었으나 원문에 추론 토큰/태그 흔적이 있었는지 여부 */
	hadOnlyReasoning: boolean;
}

/**
 * 비스트리밍 `provider.chat()` 호출에 대해 빈 본문 또는 출력 토큰 한도 잘림 감지 시
 * `reasoning: { effort: 'off' }` + 간결 지시문으로 1회 복구 재시도합니다.
 */
export async function chatWithTruncationRetry(params: {
	provider: ILLMProvider;
	messages: ChatMessage[];
	options: ChatOptions;
	cleanOutput?: (raw: string) => string;
	retryInstruction?: string;
	retryTemperature?: number;
	onRetry?: (reason: 'empty' | 'truncated') => void;
}): Promise<TruncationRetryResult> {
	const clean = params.cleanOutput ?? ((raw: string) => stripAllReasoningBlocks(raw).trim());
	const res1 = await params.provider.chat(params.messages, params.options);
	const cleaned1 = clean(res1.content);
	const truncated1 = isTruncatedFinishReason(res1.finishReason);

	if (params.options.signal?.aborted) {
		return {
			rawContent: res1.content,
			cleanedContent: cleaned1,
			finishReason: res1.finishReason,
			usage: res1.usage,
			retried: false,
			truncated: truncated1,
			hadOnlyReasoning: !cleaned1 && res1.content.trim().length > 0,
		};
	}

	if (cleaned1.length > 0 && !truncated1) {
		return {
			rawContent: res1.content,
			cleanedContent: cleaned1,
			finishReason: res1.finishReason,
			usage: res1.usage,
			retried: false,
			truncated: false,
			hadOnlyReasoning: false,
		};
	}

	params.onRetry?.(!cleaned1 ? 'empty' : 'truncated');
	const retryMessages = appendRetryInstruction(
		params.messages,
		params.retryInstruction ?? DEFAULT_CONCISE_RETRY_INSTRUCTION,
	);
	const res2 = await params.provider.chat(retryMessages, {
		...params.options,
		reasoning: { effort: 'off' },
		temperature: params.retryTemperature ?? params.options.temperature,
	});
	const cleaned2 = clean(res2.content);
	const truncated2 = isTruncatedFinishReason(res2.finishReason);

	if (params.options.signal?.aborted) {
		return {
			rawContent: res2.content || res1.content,
			cleanedContent: cleaned2 || cleaned1,
			finishReason: res2.finishReason ?? res1.finishReason,
			usage: res2.usage ?? res1.usage,
			retried: true,
			truncated: truncated2 || truncated1,
			hadOnlyReasoning: false,
		};
	}

	if (cleaned2.length > 0 && (!truncated2 || cleaned2.length >= cleaned1.length)) {
		return {
			rawContent: res2.content,
			cleanedContent: cleaned2,
			finishReason: res2.finishReason,
			usage: res2.usage,
			retried: true,
			truncated: truncated2,
			hadOnlyReasoning: false,
		};
	}

	if (cleaned1.length > 0) {
		return {
			rawContent: res1.content,
			cleanedContent: cleaned1,
			finishReason: res1.finishReason,
			usage: res1.usage,
			retried: true,
			truncated: truncated1,
			hadOnlyReasoning: false,
		};
	}

	return {
		rawContent: res2.content || res1.content,
		cleanedContent: '',
		finishReason: res2.finishReason ?? res1.finishReason,
		usage: res2.usage ?? res1.usage,
		retried: true,
		truncated: truncated1 || truncated2,
		hadOnlyReasoning: res1.content.trim().length > 0 || res2.content.trim().length > 0,
	};
}

/**
 * 스트리밍 `provider.stream()` 호출에 대해 빈 본문 또는 출력 토큰 한도 잘림 감지 시
 * `reasoning: { effort: 'off' }` + 간결 지시문으로 1회 복구 재시도합니다.
 * 재시도 초반 추론 태그 출력 중 기존 화면이 빈 문자열로 깜빡이지 않도록 비어 있지 않을 때만 청크를 전달합니다.
 */
export async function streamWithTruncationRetry(params: {
	provider: ILLMProvider;
	messages: ChatMessage[];
	options: ChatOptions;
	cleanOutput?: (raw: string) => string;
	onChunk?: (cleanedAccumulated: string) => void;
	retryInstruction?: string;
	retryTemperature?: number;
	onRetry?: (reason: 'empty' | 'truncated') => void;
}): Promise<TruncationRetryResult> {
	const clean = params.cleanOutput ?? ((raw: string) => stripAllReasoningBlocks(raw).trim());
	let acc1 = '';
	const meta1 = await params.provider.stream(
		params.messages,
		params.options,
		(chunk) => {
			if (params.options.signal?.aborted) return;
			acc1 += chunk;
			params.onChunk?.(clean(acc1));
		},
	);
	const cleaned1 = clean(acc1);
	const truncated1 = isTruncatedFinishReason(meta1?.finishReason);

	if (params.options.signal?.aborted) {
		return {
			rawContent: acc1,
			cleanedContent: cleaned1,
			finishReason: meta1?.finishReason,
			usage: meta1?.usage,
			retried: false,
			truncated: truncated1,
			hadOnlyReasoning: !cleaned1 && acc1.trim().length > 0,
		};
	}

	if (cleaned1.length > 0 && !truncated1) {
		return {
			rawContent: acc1,
			cleanedContent: cleaned1,
			finishReason: meta1?.finishReason,
			usage: meta1?.usage,
			retried: false,
			truncated: false,
			hadOnlyReasoning: false,
		};
	}

	params.onRetry?.(!cleaned1 ? 'empty' : 'truncated');
	const retryMessages = appendRetryInstruction(
		params.messages,
		params.retryInstruction ?? DEFAULT_CONCISE_RETRY_INSTRUCTION,
	);
	let acc2 = '';
	const meta2 = await params.provider.stream(
		retryMessages,
		{
			...params.options,
			reasoning: { effort: 'off' },
			temperature: params.retryTemperature ?? params.options.temperature,
		},
		(chunk) => {
			if (params.options.signal?.aborted) return;
			acc2 += chunk;
			const cleaned2Chunk = clean(acc2);
			if (cleaned2Chunk.length > 0) {
				params.onChunk?.(cleaned2Chunk);
			}
		},
	);
	const cleaned2 = clean(acc2);
	const truncated2 = isTruncatedFinishReason(meta2?.finishReason);

	if (params.options.signal?.aborted) {
		return {
			rawContent: acc2 || acc1,
			cleanedContent: cleaned2 || cleaned1,
			finishReason: meta2?.finishReason ?? meta1?.finishReason,
			usage: meta2?.usage ?? meta1?.usage,
			retried: true,
			truncated: truncated2 || truncated1,
			hadOnlyReasoning: false,
		};
	}

	if (cleaned2.length > 0 && (!truncated2 || cleaned2.length >= cleaned1.length)) {
		params.onChunk?.(cleaned2);
		return {
			rawContent: acc2,
			cleanedContent: cleaned2,
			finishReason: meta2?.finishReason,
			usage: meta2?.usage,
			retried: true,
			truncated: truncated2,
			hadOnlyReasoning: false,
		};
	}

	if (cleaned1.length > 0) {
		params.onChunk?.(cleaned1);
		return {
			rawContent: acc1,
			cleanedContent: cleaned1,
			finishReason: meta1?.finishReason,
			usage: meta1?.usage,
			retried: true,
			truncated: truncated1,
			hadOnlyReasoning: false,
		};
	}

	return {
		rawContent: acc2 || acc1,
		cleanedContent: '',
		finishReason: meta2?.finishReason ?? meta1?.finishReason,
		usage: meta2?.usage ?? meta1?.usage,
		retried: true,
		truncated: truncated1 || truncated2,
		hadOnlyReasoning: acc1.trim().length > 0 || acc2.trim().length > 0,
	};
}

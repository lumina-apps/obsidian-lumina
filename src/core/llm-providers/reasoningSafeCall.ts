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
import { debugLogger } from '../../shared/debugLogger';
import {
	isTruncatedFinishReason,
	stripAllReasoningBlocks,
} from '../../shared/utils/llmTextSanitizer';
import {
	RepetitionLoopError,
	detectRepetitionLoop,
	type RepetitionLoopMatch,
} from './repetitionGuard';

/** 사용자 설정 `maxOutputTokens`가 과도하게 큰 경우의 안전 상한 */
export const SAFE_MAX_OUTPUT_TOKENS_CEILING = 32_768;

/** 스트리밍 중 정제(`clean`) 및 UI 청크 콜백 기본 스로틀 간격(ms) */
export const DEFAULT_STREAM_CHUNK_THROTTLE_MS = 60;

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

/** 반복 루프 감지 시 경고 로그를 남기고 명시적 오류를 던집니다. */
function throwRepetitionLoop(match: RepetitionLoopMatch, model: string): never {
	const preview = match.unit.length > 40 ? `${match.unit.slice(0, 40)}…` : match.unit;
	debugLogger.logWarn(
		'llm',
		`Repetition loop detected (${model}): unit=${JSON.stringify(preview)} x${match.repeatCount} (${match.totalChars} chars)`,
	);
	throw new RepetitionLoopError(match);
}

/**
 * 비스트리밍 `provider.chat()` 호출에 대해 빈 본문 또는 출력 토큰 한도 잘림 감지 시
 * `reasoning: { effort: 'off' }` + 간결 지시문으로 1회 복구 재시도합니다.
 * 응답 말미에서 비정상적 반복 루프가 감지되면 무의미한 재시도 대신 즉시 `RepetitionLoopError`를 던집니다.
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

	const loop1 = detectRepetitionLoop(res1.content);
	if (loop1) {
		throwRepetitionLoop(loop1, params.options.model);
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

	const loop2 = detectRepetitionLoop(res2.content);
	if (loop2) {
		throwRepetitionLoop(loop2, params.options.model);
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

/** 브라우저/Node 테스트 환경 모두에서 안전하게 타이머를 예약합니다. */
function scheduleThrottleTimer(fn: () => void, ms: number): ReturnType<typeof setTimeout> {
	if (typeof window !== 'undefined' && typeof window.setTimeout === 'function') {
		return window.setTimeout(fn, ms) as unknown as ReturnType<typeof setTimeout>;
	}
	return setTimeout(fn, ms);
}

/** 예약된 스로틀 타이머를 해제합니다. */
function clearThrottleTimer(timerId: ReturnType<typeof setTimeout>): void {
	if (typeof window !== 'undefined' && typeof window.clearTimeout === 'function') {
		window.clearTimeout(timerId as unknown as number);
		return;
	}
	clearTimeout(timerId);
}

/**
 * 단일 스트리밍 호출에 반복 루프 조기 중단 가드와 청크 정제·UI 콜백 스로틀링을 적용합니다.
 */
async function runGuardedStreamAttempt(params: {
	provider: ILLMProvider;
	messages: ChatMessage[];
	options: ChatOptions;
	clean: (raw: string) => string;
	onChunk?: (cleanedAccumulated: string) => void;
	skipEmptyChunk: boolean;
	throttleMs: number;
}): Promise<{
	rawContent: string;
	cleanedContent: string;
	finishReason?: string;
	usage?: TokenUsage;
}> {
	const externalSignal = params.options.signal;
	const attemptAbort = new AbortController();
	let onExternalAbort: (() => void) | null = null;
	if (externalSignal) {
		if (externalSignal.aborted) {
			attemptAbort.abort(externalSignal.reason);
		} else {
			onExternalAbort = () => attemptAbort.abort(externalSignal.reason);
			externalSignal.addEventListener('abort', onExternalAbort, { once: true });
		}
	}

	let acc = '';
	let detectedLoop: RepetitionLoopMatch | null = null;
	let lastEmitAt = -Infinity;
	let hasPendingEmit = false;
	let throttleTimer: ReturnType<typeof setTimeout> | null = null;

	const cancelPendingTimer = (): void => {
		if (throttleTimer !== null) {
			clearThrottleTimer(throttleTimer);
			throttleTimer = null;
		}
	};

	const emitCleanedNow = (): void => {
		if (!params.onChunk || externalSignal?.aborted || detectedLoop) return;
		const cleanedChunk = params.clean(acc);
		if (params.skipEmptyChunk && cleanedChunk.length === 0) return;
		lastEmitAt = Date.now();
		params.onChunk(cleanedChunk);
	};

	const scheduleOrEmit = (): void => {
		if (!params.onChunk || externalSignal?.aborted || detectedLoop) return;
		if (params.throttleMs <= 0) {
			emitCleanedNow();
			return;
		}
		const elapsed = Date.now() - lastEmitAt;
		if (elapsed >= params.throttleMs) {
			cancelPendingTimer();
			hasPendingEmit = false;
			emitCleanedNow();
			return;
		}
		hasPendingEmit = true;
		if (throttleTimer === null) {
			const delay = Math.max(1, params.throttleMs - elapsed);
			throttleTimer = scheduleThrottleTimer(() => {
				throttleTimer = null;
				if (!hasPendingEmit || externalSignal?.aborted || detectedLoop) return;
				hasPendingEmit = false;
				emitCleanedNow();
			}, delay);
		}
	};

	try {
		const meta = await params.provider.stream(
			params.messages,
			{ ...params.options, signal: attemptAbort.signal },
			(chunk) => {
				if (externalSignal?.aborted || detectedLoop) return;
				acc += chunk;

				const loopMatch = detectRepetitionLoop(acc);
				if (loopMatch) {
					detectedLoop = loopMatch;
					hasPendingEmit = false;
					cancelPendingTimer();
					attemptAbort.abort(new RepetitionLoopError(loopMatch));
					return;
				}

				scheduleOrEmit();
			},
		);

		cancelPendingTimer();

		if (detectedLoop && !externalSignal?.aborted) {
			throwRepetitionLoop(detectedLoop, params.options.model);
		}

		// 스트림이 abort를 무시했거나 단일 대형 청크로 완료된 경우까지 사후 검증
		if (!externalSignal?.aborted) {
			const postLoop = detectRepetitionLoop(acc);
			if (postLoop) {
				throwRepetitionLoop(postLoop, params.options.model);
			}
		}

		const finalCleaned = params.clean(acc);
		if (hasPendingEmit && !externalSignal?.aborted && params.onChunk) {
			hasPendingEmit = false;
			if (!params.skipEmptyChunk || finalCleaned.length > 0) {
				params.onChunk(finalCleaned);
			}
		}

		return {
			rawContent: acc,
			cleanedContent: finalCleaned,
			finishReason: meta?.finishReason,
			usage: meta?.usage,
		};
	} catch (err) {
		cancelPendingTimer();
		if (detectedLoop && !externalSignal?.aborted) {
			throwRepetitionLoop(detectedLoop, params.options.model);
		}
		throw err;
	} finally {
		cancelPendingTimer();
		if (externalSignal && onExternalAbort) {
			externalSignal.removeEventListener('abort', onExternalAbort);
		}
	}
}

/**
 * 스트리밍 `provider.stream()` 호출에 대해 빈 본문 또는 출력 토큰 한도 잘림 감지 시
 * `reasoning: { effort: 'off' }` + 간결 지시문으로 1회 복구 재시도합니다.
 * - 스트리밍 중 비정상적 반복 루프가 감지되면 즉시 스트림을 중단하고 `RepetitionLoopError`를 던집니다(잘림 재시도 차단).
 * - 매 토큰마다 전체 문자열 정제·UI 갱신이 일어나지 않도록 `chunkThrottleMs`(기본 60ms) 간격으로 스로틀링합니다.
 * - 재시도 초반 추론 태그 출력 중 기존 화면이 빈 문자열로 깜빡이지 않도록 비어 있지 않을 때만 청크를 전달합니다.
 */
export async function streamWithTruncationRetry(params: {
	provider: ILLMProvider;
	messages: ChatMessage[];
	options: ChatOptions;
	cleanOutput?: (raw: string) => string;
	onChunk?: (cleanedAccumulated: string) => void;
	retryInstruction?: string;
	retryTemperature?: number;
	/** 청크 정제 및 `onChunk` 콜백 스로틀 간격(ms, 기본 60ms, 0이면 즉시 전달) */
	chunkThrottleMs?: number;
	onRetry?: (reason: 'empty' | 'truncated') => void;
}): Promise<TruncationRetryResult> {
	const clean = params.cleanOutput ?? ((raw: string) => stripAllReasoningBlocks(raw).trim());
	const throttleMs = params.chunkThrottleMs ?? DEFAULT_STREAM_CHUNK_THROTTLE_MS;

	const attempt1 = await runGuardedStreamAttempt({
		provider: params.provider,
		messages: params.messages,
		options: params.options,
		clean,
		onChunk: params.onChunk,
		skipEmptyChunk: false,
		throttleMs,
	});
	const acc1 = attempt1.rawContent;
	const cleaned1 = attempt1.cleanedContent;
	const truncated1 = isTruncatedFinishReason(attempt1.finishReason);

	if (params.options.signal?.aborted) {
		return {
			rawContent: acc1,
			cleanedContent: cleaned1,
			finishReason: attempt1.finishReason,
			usage: attempt1.usage,
			retried: false,
			truncated: truncated1,
			hadOnlyReasoning: !cleaned1 && acc1.trim().length > 0,
		};
	}

	if (cleaned1.length > 0 && !truncated1) {
		return {
			rawContent: acc1,
			cleanedContent: cleaned1,
			finishReason: attempt1.finishReason,
			usage: attempt1.usage,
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
	const attempt2 = await runGuardedStreamAttempt({
		provider: params.provider,
		messages: retryMessages,
		options: {
			...params.options,
			reasoning: { effort: 'off' },
			temperature: params.retryTemperature ?? params.options.temperature,
		},
		clean,
		onChunk: params.onChunk,
		skipEmptyChunk: true,
		throttleMs,
	});
	const acc2 = attempt2.rawContent;
	const cleaned2 = attempt2.cleanedContent;
	const truncated2 = isTruncatedFinishReason(attempt2.finishReason);

	if (params.options.signal?.aborted) {
		return {
			rawContent: acc2 || acc1,
			cleanedContent: cleaned2 || cleaned1,
			finishReason: attempt2.finishReason ?? attempt1.finishReason,
			usage: attempt2.usage ?? attempt1.usage,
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
			finishReason: attempt2.finishReason,
			usage: attempt2.usage,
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
			finishReason: attempt1.finishReason,
			usage: attempt1.usage,
			retried: true,
			truncated: truncated1,
			hadOnlyReasoning: false,
		};
	}

	return {
		rawContent: acc2 || acc1,
		cleanedContent: '',
		finishReason: attempt2.finishReason ?? attempt1.finishReason,
		usage: attempt2.usage ?? attempt1.usage,
		retried: true,
		truncated: truncated1 || truncated2,
		hadOnlyReasoning: acc1.trim().length > 0 || acc2.trim().length > 0,
	};
}

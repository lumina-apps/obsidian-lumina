/**
 * agentContextPruner — 에이전트 루프 컨텍스트 토큰 예산 계산 및 단계적 압축·정리 유틸리티
 *
 * 누적 메시지가 입력 토큰 예산을 초과할 때만 1~4단계로 축약·정리하며,
 * assistant(toolCalls) ↔ tool(tool_call_id) 쌍 무결성과 프롬프트 캐시 적중률을 보존합니다.
 */

import type { ChatMessage, ChatOptions } from '../../../shared/types/llm.types';
import type { ProviderType } from '../../../shared/types/settings.types';
import { getModelContextLimit } from '../../../shared/utils/modelUtils';
import { estimateTokens } from '../../../shared/utils/tokenEstimator';
import {
	ensureDedupedAttachmentsPresent,
	type DedupedAttachmentFallback,
} from '../promptBuilder';

/** 오래된 툴 결과 축약 시 유지할 앞부분 길이 */
const COMPACTED_TOOL_RESULT_PREVIEW_CHARS = 600;
/** 툴 결과 축약 대상 최소 길이 */
const COMPACT_TOOL_RESULT_THRESHOLD_CHARS = 1500;
/** 초대형 컨텍스트 모델(1M+)에서 에이전트 루프 및 일반 채팅 입력 예산 절대 상한 */
export const MAX_LOOP_INPUT_TOKEN_BUDGET = 160_000;
/** 멀티모달 이미지 1장당 보수적 비전 토큰 추정치 (Base64 문자열 길이 오계산 방지) */
export const ESTIMATED_TOKENS_PER_IMAGE = 1_200;

interface LoopRoundSpan {
	start: number;
	end: number;
}

/**
 * 모델 컨텍스트 한도와 출력 예약 토큰을 고려해 입력 토큰 예산(80% 안전선, 절대 상한 160K)을 계산합니다.
 */
export function calculateLoopInputTokenBudget(
	modelId: string | undefined,
	providerType: string | undefined,
	maxOutputTokens: number,
): number {
	const modelLimit = getModelContextLimit(modelId, providerType as ProviderType | undefined);
	const reservedOutput = Math.max(1024, Math.min(maxOutputTokens, Math.floor(modelLimit * 0.25)));
	return Math.min(MAX_LOOP_INPUT_TOKEN_BUDGET, Math.max(4096, Math.floor((modelLimit - reservedOutput) * 0.8)));
}

/** 단일 메시지 본문(문자열 또는 멀티모달 배열)의 추정 토큰 수를 계산합니다. */
function estimateMessageContentTokens(
	content: ChatMessage['content'],
	providerType?: string,
): number {
	if (typeof content === 'string') {
		return estimateTokens(content, providerType);
	}
	if (Array.isArray(content)) {
		return content.reduce((sum, part) => {
			if (part.type === 'text') {
				return sum + estimateTokens(part.text, providerType);
			}
			if (part.type === 'image_url') {
				return sum + ESTIMATED_TOKENS_PER_IMAGE;
			}
			return sum + estimateTokens(JSON.stringify(part), providerType);
		}, 0);
	}
	return estimateTokens(JSON.stringify(content), providerType);
}

/** 단일 메시지(본문 + tool_calls 인자 + reasoning/thinking 블록)의 추정 토큰 수를 계산합니다. */
function estimateSingleMessageTokens(
	msg: ChatMessage,
	providerType?: string,
): number {
	let total = estimateMessageContentTokens(msg.content, providerType);
	if (msg.tool_calls && msg.tool_calls.length > 0) {
		for (const tc of msg.tool_calls) {
			total += estimateTokens(tc.name, providerType);
			total += estimateTokens(JSON.stringify(tc.arguments ?? {}), providerType);
		}
	}
	if (msg.reasoningContent) {
		total += estimateTokens(msg.reasoningContent, providerType);
	}
	if (msg.thinkingBlocks && msg.thinkingBlocks.length > 0) {
		for (const block of msg.thinkingBlocks) {
			if (block.type === 'thinking') {
				total += estimateTokens(block.thinking, providerType);
			} else if (block.type === 'redacted_thinking') {
				total += Math.ceil(block.data.length / 4);
			}
		}
	}
	return total;
}

/** 메시지 배열 본문만의 추정 토큰 합계를 계산합니다. */
function estimateMessageArrayTokens(
	messages: ChatMessage[],
	providerType?: string,
): number {
	return messages.reduce(
		(acc, m) => acc + estimateSingleMessageTokens(m, providerType),
		0,
	);
}

/** `endExclusive` 이전에서 가장 마지막 `user` 메시지 인덱스를 찾습니다(없으면 -1). */
function findLastUserIndexBefore(messages: ChatMessage[], endExclusive: number): number {
	for (let i = endExclusive - 1; i >= 0; i--) {
		if (messages[i].role === 'user') {
			return i;
		}
	}
	return -1;
}

/** 과거 대화 턴 제거 시 user+assistant 쌍 무결성을 유지하는 삭제 개수를 반환합니다. */
function getRemovableHistoryTurnCount(
	messages: ChatMessage[],
	scanIdx: number,
	protectedUserIdx: number,
): number {
	return (
		messages[scanIdx].role === 'user' &&
		scanIdx + 1 < protectedUserIdx &&
		messages[scanIdx + 1].role === 'assistant'
	)
		? 2
		: 1;
}

/**
 * 현재 LLM 전달 메시지와 bindTools 스키마의 추정 입력 토큰 합계를 계산합니다.
 */
export function estimateMessagesTokens(
	messages: ChatMessage[],
	providerType?: string,
	tools?: ChatOptions['tools'],
	useTextTools?: boolean,
): number {
	const msgTokens = estimateMessageArrayTokens(messages, providerType);
	const toolTokens =
		!useTextTools && tools?.length ? estimateTokens(JSON.stringify(tools), providerType) : 0;
	return msgTokens + toolTokens;
}

/** 툴 결과 본문을 앞부분 미리보기만 남기고 축약합니다. */
function compactToolResultMessage(msg: ChatMessage): ChatMessage {
	if (typeof msg.content !== 'string' || msg.content.length <= COMPACT_TOOL_RESULT_THRESHOLD_CHARS) {
		return msg;
	}
	const omitted = msg.content.length - COMPACTED_TOOL_RESULT_PREVIEW_CHARS;
	return {
		...msg,
		content: `${msg.content.slice(0, COMPACTED_TOOL_RESULT_PREVIEW_CHARS)}\n\n[... ${omitted} chars omitted to stay within context budget ...]`,
	};
}

/**
 * 루프 진입 이후(loopStartIdx 이후) 메시지를 (assistant + 대응 툴 결과들) 라운드 단위로 묶습니다.
 */
function collectLoopRoundSpans(messages: ChatMessage[], loopStartIdx: number): LoopRoundSpan[] {
	const spans: LoopRoundSpan[] = [];
	let currentStart = -1;
	for (let i = loopStartIdx; i < messages.length; i++) {
		if (messages[i].role === 'assistant') {
			if (currentStart !== -1) {
				spans.push({ start: currentStart, end: i });
			}
			currentStart = i;
		}
	}
	if (currentStart !== -1) {
		spans.push({ start: currentStart, end: messages.length });
	}
	return spans;
}

/** 특정 라운드 스팬 내의 툴 결과 메시지를 축약합니다. */
function compactRoundToolResults(
	working: ChatMessage[],
	span: LoopRoundSpan,
	useTextTools?: boolean,
): void {
	for (let i = span.start + 1; i < span.end; i++) {
		const msg = working[i];
		const isToolResult = msg.role === 'tool' || (Boolean(useTextTools) && msg.role === 'user');
		if (isToolResult) {
			working[i] = compactToolResultMessage(msg);
		}
	}
}

/**
 * 누적 메시지가 입력 토큰 예산을 초과할 때만 단계적으로 압축·정리합니다.
 * - 예산 이하이면 원본 배열을 그대로 반환해 프롬프트 캐시 적중률을 보존합니다.
 * - assistant(toolCalls) ↔ tool(tool_call_id) 쌍 무결성을 항상 유지합니다.
 */
export function pruneMessagesToTokenBudget(
	messages: ChatMessage[],
	initialMessageCount: number,
	budgetTokens: number,
	providerType?: string,
	tools?: ChatOptions['tools'],
	useTextTools?: boolean,
): { messages: ChatMessage[]; pruned: boolean; loopStartIdx: number } {
	const clampedInitialLoopStart = Math.min(initialMessageCount, messages.length);
	const toolTokens =
		!useTextTools && tools?.length ? estimateTokens(JSON.stringify(tools), providerType) : 0;
	const isWithinBudget = (candidate: ChatMessage[]): boolean =>
		estimateMessageArrayTokens(candidate, providerType) + toolTokens <= budgetTokens;

	if (isWithinBudget(messages)) {
		return { messages, pruned: false, loopStartIdx: clampedInitialLoopStart };
	}

	const working = messages.map((m) => ({ ...m }));
	let loopStartIdx = clampedInitialLoopStart;

	// 1단계: 최근 라운드(가능하면 최근 2라운드)를 제외한 오래된 루프 툴 결과 본문 축약
	const roundSpans = collectLoopRoundSpans(working, loopStartIdx);
	const compactUpToRound = roundSpans.length > 2 ? roundSpans.length - 2 : Math.max(0, roundSpans.length - 1);
	for (let r = 0; r < compactUpToRound; r++) {
		compactRoundToolResults(working, roundSpans[r], useTextTools);
		if (isWithinBudget(working)) {
			return { messages: working, pruned: true, loopStartIdx };
		}
	}

	// 최근 2번째 라운드까지 축약해야 예산 내로 들어오는 경우(최근 1라운드는 보존)
	if (roundSpans.length >= 2) {
		compactRoundToolResults(working, roundSpans[roundSpans.length - 2], useTextTools);
		if (isWithinBudget(working)) {
			return { messages: working, pruned: true, loopStartIdx };
		}
	}

	// 2단계: 루프 진입 전 과거 대화 히스토리 제거 (system 및 최초 사용자 질문은 보호)
	let initialUserIdx = findLastUserIndexBefore(working, loopStartIdx);
	let scanIdx = 0;
	while (scanIdx < loopStartIdx) {
		if (isWithinBudget(working)) {
			return { messages: working, pruned: true, loopStartIdx };
		}
		if (working[scanIdx].role === 'system' || scanIdx === initialUserIdx) {
			scanIdx++;
			continue;
		}
		const removeCount = getRemovableHistoryTurnCount(working, scanIdx, initialUserIdx);
		working.splice(scanIdx, removeCount);
		loopStartIdx -= removeCount;
		if (initialUserIdx > scanIdx) {
			initialUserIdx -= removeCount;
		}
	}

	// 3단계: 가장 오래된 루프 라운드를 (assistant + 대응 툴 결과) 그룹 단위로 원자적 제거 (최소 최근 1라운드 유지)
	let remainingSpans = collectLoopRoundSpans(working, loopStartIdx);
	while (remainingSpans.length > 1) {
		if (isWithinBudget(working)) {
			return { messages: working, pruned: true, loopStartIdx };
		}
		const oldest = remainingSpans[0];
		working.splice(oldest.start, oldest.end - oldest.start);
		remainingSpans = collectLoopRoundSpans(working, loopStartIdx);
	}

	// 4단계: 단 1개의 최근 라운드만 남았는데도 예산을 초과하는 경우 해당 라운드의 초대형 툴 결과도 축약
	if (remainingSpans.length === 1 && !isWithinBudget(working)) {
		compactRoundToolResults(working, remainingSpans[0], useTextTools);
	}

	return { messages: working, pruned: true, loopStartIdx };
}

/**
 * 일반(비도구) 채팅 및 Split 채팅 메시지가 입력 토큰 예산을 초과할 때 오래된 대화 턴을 제거합니다.
 * - 예산 이하이면 원본 배열 참조를 그대로 반환해 프롬프트 캐시 적중률을 보존합니다.
 * - system 메시지와 마지막 user 메시지(현재 턴)는 항상 보호합니다.
 */
export function pruneNonToolMessagesToTokenBudget(
	messages: ChatMessage[],
	budgetTokens: number,
	providerType?: string,
): {
	messages: ChatMessage[];
	pruned: boolean;
	stillOverBudget: boolean;
	estimatedTokens: number;
} {
	const initialTokens = estimateMessagesTokens(messages, providerType);
	if (initialTokens <= budgetTokens) {
		return {
			messages,
			pruned: false,
			stillOverBudget: false,
			estimatedTokens: initialTokens,
		};
	}

	const working = [...messages];
	let lastUserIdx = findLastUserIndexBefore(working, working.length);

	let scanIdx = 0;
	let estimatedTokens = initialTokens;
	while (scanIdx < lastUserIdx) {
		if (working[scanIdx].role === 'system') {
			scanIdx++;
			continue;
		}
		const removeCount = getRemovableHistoryTurnCount(working, scanIdx, lastUserIdx);
		const removed = working.splice(scanIdx, removeCount);
		lastUserIdx -= removeCount;
		const removedTokens = removed.reduce(
			(sum, m) => sum + estimateSingleMessageTokens(m, providerType),
			0,
		);
		estimatedTokens = Math.max(0, estimatedTokens - removedTokens);
		if (estimatedTokens <= budgetTokens) {
			return {
				messages: working,
				pruned: true,
				stillOverBudget: false,
				estimatedTokens,
			};
		}
	}

	return {
		messages: working,
		pruned: working.length !== messages.length,
		stillOverBudget: estimatedTokens > budgetTokens,
		estimatedTokens,
	};
}

/** 비도구 채팅 입력 토큰 예산 적용 입력 파라미터 */
export interface ApplyNonToolTokenBudgetParams {
	messages: ChatMessage[];
	modelId: string | undefined;
	providerType: string | undefined;
	maxOutputTokens: number;
	dedupedFallbacks?: readonly DedupedAttachmentFallback[];
	allowFallbackRecovery?: boolean;
}

/** 비도구 채팅 입력 토큰 예산 적용 결과 */
export interface ApplyNonToolTokenBudgetResult {
	messages: ChatMessage[];
	inputTokenBudget: number;
	pruned: boolean;
	stillOverBudget: boolean;
	estimatedInputTokens: number;
	prunedEstimatedTokens: number;
}

/**
 * 일반(비도구) 채팅 및 Split 채팅의 토큰 예산 계산, 프루닝, 중복 제외 첨부 폴백 복구를 일괄 수행합니다.
 */
export function applyNonToolTokenBudget(
	params: ApplyNonToolTokenBudgetParams,
): ApplyNonToolTokenBudgetResult {
	const inputTokenBudget = calculateLoopInputTokenBudget(
		params.modelId,
		params.providerType,
		params.maxOutputTokens,
	);
	const pruneResult = pruneNonToolMessagesToTokenBudget(
		params.messages,
		inputTokenBudget,
		params.providerType,
	);
	let effectiveMessages = pruneResult.messages;
	let estimatedInputTokens = pruneResult.estimatedTokens;
	if (
		pruneResult.pruned &&
		params.allowFallbackRecovery !== false &&
		params.dedupedFallbacks?.length
	) {
		const recovered = ensureDedupedAttachmentsPresent(
			effectiveMessages,
			params.dedupedFallbacks,
		);
		if (recovered !== effectiveMessages) {
			effectiveMessages = recovered;
			estimatedInputTokens = estimateMessagesTokens(effectiveMessages, params.providerType);
		}
	}

	return {
		messages: effectiveMessages,
		inputTokenBudget,
		pruned: pruneResult.pruned,
		stillOverBudget: pruneResult.stillOverBudget,
		estimatedInputTokens,
		prunedEstimatedTokens: pruneResult.estimatedTokens,
	};
}

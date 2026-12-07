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

/** 오래된 툴 결과 축약 시 유지할 앞부분 길이 */
const COMPACTED_TOOL_RESULT_PREVIEW_CHARS = 600;
/** 툴 결과 축약 대상 최소 길이 */
const COMPACT_TOOL_RESULT_THRESHOLD_CHARS = 1500;

interface LoopRoundSpan {
	start: number;
	end: number;
}

/**
 * 모델 컨텍스트 한도와 출력 예약 토큰을 고려해 에이전트 루프 입력 토큰 예산(80% 안전선)을 계산합니다.
 */
export function calculateLoopInputTokenBudget(
	modelId: string | undefined,
	providerType: string | undefined,
	maxOutputTokens: number,
): number {
	const modelLimit = getModelContextLimit(modelId, providerType as ProviderType | undefined);
	const reservedOutput = Math.max(1024, Math.min(maxOutputTokens, Math.floor(modelLimit * 0.25)));
	return Math.max(4096, Math.floor((modelLimit - reservedOutput) * 0.8));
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
	const msgTokens = messages.reduce((acc, m) => {
		const c = typeof m.content === 'string' ? m.content : JSON.stringify(m.content);
		return acc + estimateTokens(c, providerType);
	}, 0);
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
): { messages: ChatMessage[]; pruned: boolean } {
	if (estimateMessagesTokens(messages, providerType, tools, useTextTools) <= budgetTokens) {
		return { messages, pruned: false };
	}

	const working = messages.map((m) => ({ ...m }));
	let loopStartIdx = Math.min(initialMessageCount, working.length);

	// 1단계: 최근 라운드(가능하면 최근 2라운드)를 제외한 오래된 루프 툴 결과 본문 축약
	const roundSpans = collectLoopRoundSpans(working, loopStartIdx);
	const compactUpToRound = roundSpans.length > 2 ? roundSpans.length - 2 : Math.max(0, roundSpans.length - 1);
	for (let r = 0; r < compactUpToRound; r++) {
		compactRoundToolResults(working, roundSpans[r], useTextTools);
		if (estimateMessagesTokens(working, providerType, tools, useTextTools) <= budgetTokens) {
			return { messages: working, pruned: true };
		}
	}

	// 최근 2번째 라운드까지 축약해야 예산 내로 들어오는 경우(최근 1라운드는 보존)
	if (roundSpans.length >= 2) {
		compactRoundToolResults(working, roundSpans[roundSpans.length - 2], useTextTools);
		if (estimateMessagesTokens(working, providerType, tools, useTextTools) <= budgetTokens) {
			return { messages: working, pruned: true };
		}
	}

	// 2단계: 루프 진입 전 과거 대화 히스토리 제거 (system 및 최초 사용자 질문은 보호)
	let initialUserIdx = -1;
	for (let i = loopStartIdx - 1; i >= 0; i--) {
		if (working[i].role === 'user') {
			initialUserIdx = i;
			break;
		}
	}
	let scanIdx = 0;
	while (scanIdx < loopStartIdx) {
		if (estimateMessagesTokens(working, providerType, tools, useTextTools) <= budgetTokens) {
			return { messages: working, pruned: true };
		}
		if (working[scanIdx].role === 'system' || scanIdx === initialUserIdx) {
			scanIdx++;
			continue;
		}
		working.splice(scanIdx, 1);
		loopStartIdx--;
		if (initialUserIdx > scanIdx) {
			initialUserIdx--;
		}
	}

	// 3단계: 가장 오래된 루프 라운드를 (assistant + 대응 툴 결과) 그룹 단위로 원자적 제거 (최소 최근 1라운드 유지)
	let remainingSpans = collectLoopRoundSpans(working, loopStartIdx);
	while (remainingSpans.length > 1) {
		if (estimateMessagesTokens(working, providerType, tools, useTextTools) <= budgetTokens) {
			return { messages: working, pruned: true };
		}
		const oldest = remainingSpans[0];
		working.splice(oldest.start, oldest.end - oldest.start);
		remainingSpans = collectLoopRoundSpans(working, loopStartIdx);
	}

	// 4단계: 단 1개의 최근 라운드만 남았는데도 예산을 초과하는 경우 해당 라운드의 초대형 툴 결과도 축약
	if (
		remainingSpans.length === 1 &&
		estimateMessagesTokens(working, providerType, tools, useTextTools) > budgetTokens
	) {
		compactRoundToolResults(working, remainingSpans[0], useTextTools);
	}

	return { messages: working, pruned: true };
}

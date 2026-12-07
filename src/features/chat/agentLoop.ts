/**
 * MCP tool-calling 에이전트 루프.
 * LLM 호출 → tool call 감지 → 실행 → 결과 주입을 반복하며,
 * 최대 라운드 도달, tool call 없음, 중복 3회 연속 감지 시 종료된다.
 */

import { t } from '../../shared/locales/helpers';
import type { ChatMessage, ChatOptions, TokenUsage, ILLMProvider } from '../../shared/types/llm.types';
import type { ProviderType } from '../../shared/types/settings.types';
import type { ChatSettings } from '../../core/settings/settings.types';
import type { McpManager } from '../../core/mcp/mcpManager';
import type { SkillManager } from '../../core/skills/skillManager';
import type { MemoryManager } from '../../core/memory/memoryManager';
import type { MemoryWriteMode } from '../../shared/types/memory.types';
import {
	appendChunk,
	syncMessageContent,
	addExecutingTool,
	removeExecutingTool,
	addMessageUsedSkill,
	addMessageMemoryEvent,
} from '../../core/store/chatStore';
import { LOAD_SKILL_TOOL_NAME } from '../../core/skills/skillTool';
import { debugLogger, formatMessagesForDebugLog, type RagChunkMeta } from '../../shared/debugLogger';
import { formatReasoningForDebugLog } from '../../core/llm-providers/reasoning-config';
import { estimateTokens } from '../../shared/utils/tokenEstimator';
import { getModelContextLimit } from '../../shared/utils/modelUtils';
import { parseTextToolCalls } from './utils/textToolParser';
import { stripMaskTokens } from '../../shared/utils/llmTextSanitizer';
import { buildToolCallKey } from '../../shared/utils/toolCallUtils';
import { buildAssistantToolMessage } from './utils/toolMessageBuilder';
import { executeToolCall } from './utils/toolExecutor';

// ─── 공개 타입 ───────────────────────────────────────────────────────────────

export interface AgentLoopOptions {
	/** 어시스턴트 메시지 ID (chatStore에서 UI 업데이트 시 사용) */
	assistantId: string;
	/** LLM에 보낼 현재 메시지 배열 (복사본을 전달할 것) */
	messagesForLLM: ChatMessage[];
	chatOptions: ChatOptions;
	provider: ILLMProvider;
	/** 디버그 로그 표시용 프로바이더 타입 */
	providerType?: string;
	chatSettings: ChatSettings;
	mcpManager: McpManager | null;
	/** toolName → serverId 매핑 */
	toolServerMap: Record<string, string>;
	/** true = 로컬/추론 모델 텍스트 파싱 모드, false = bindTools 모드 */
	useTextTools: boolean;
	signal?: AbortSignal;
	webSearchSettings?: import('../../core/settings/settings.types').WebSearchSettings;
	/** 1라운드 요청 로그에 첨부할 RAG 청크 메타 */
	ragChunksForLog?: RagChunkMeta[];
	/** Agent Skills 매니저 (내장 스킬 도구 실행용) */
	skillManager?: SkillManager | null;
	/** 장기메모리 매니저 (내장 메모리 도구 실행용) */
	memoryManager?: MemoryManager | null;
	/** 장기메모리 쓰기 모드 */
	memoryWriteMode?: MemoryWriteMode;
	/** 현재 활성 프로젝트 ID */
	activeProjectId?: string;
	/** 현재 활성 프로젝트 이름 */
	activeProjectName?: string;
}

export interface AgentLoopResult {
	fullResponse: string;
	tokenUsage: TokenUsage | undefined;
	hasTokenLimitBeenHit: boolean;
}

// ─── 공개 헬퍼 ───────────────────────────────────────────────────────────────

/**
 * LLM finishReason이 토큰 한도 도달을 의미하는지 판단한다.
 * streaming / non-streaming / tool loop 세 곳에서 공통 사용.
 */
export function isTokenLimitReached(finishReason?: string): boolean {
	return (
		finishReason === 'length' ||
		finishReason === 'max_tokens' ||
		finishReason === 'MAX_TOKENS'
	);
}

// ─── 내부 헬퍼 ───────────────────────────────────────────────────────────────

/** token usage 누적 */
function accumulateTokenUsage(
	current: TokenUsage | undefined,
	incoming: TokenUsage,
): TokenUsage {
	if (!current) {
		return { ...incoming };
	}
	const cacheReadTokens = (current.cacheReadTokens ?? 0) + (incoming.cacheReadTokens ?? 0);
	const cacheCreationTokens = (current.cacheCreationTokens ?? 0) + (incoming.cacheCreationTokens ?? 0);
	return {
		inputTokens: current.inputTokens + incoming.inputTokens,
		outputTokens: current.outputTokens + incoming.outputTokens,
		totalTokens: current.totalTokens + incoming.totalTokens,
		...(cacheReadTokens > 0 ? { cacheReadTokens } : {}),
		...(cacheCreationTokens > 0 ? { cacheCreationTokens } : {}),
	};
}

/** 중간 라운드의 자연어 텍스트를 <think> 블록으로 래핑 */
function wrapThinkBlock(text: string): string {
	const stripped = text.replace(/<\/?think>/gi, '').trim();
	return stripped ? `<think>\n${stripped}\n</think>` : '';
}

/** 오래된 툴 결과 축약 시 유지할 앞부분 길이 */
const COMPACTED_TOOL_RESULT_PREVIEW_CHARS = 600;
/** 툴 결과 축약 대상 최소 길이 */
const COMPACT_TOOL_RESULT_THRESHOLD_CHARS = 1500;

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

interface LoopRoundSpan {
	start: number;
	end: number;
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
		const span = roundSpans[r];
		for (let i = span.start + 1; i < span.end; i++) {
			const msg = working[i];
			const isToolResult = msg.role === 'tool' || (Boolean(useTextTools) && msg.role === 'user');
			if (isToolResult) {
				working[i] = compactToolResultMessage(msg);
			}
		}
		if (estimateMessagesTokens(working, providerType, tools, useTextTools) <= budgetTokens) {
			return { messages: working, pruned: true };
		}
	}

	// 최근 2번째 라운드까지 축약해야 예산 내로 들어오는 경우(최근 1라운드는 보존)
	if (roundSpans.length >= 2) {
		const secondLastSpan = roundSpans[roundSpans.length - 2];
		for (let i = secondLastSpan.start + 1; i < secondLastSpan.end; i++) {
			const msg = working[i];
			const isToolResult = msg.role === 'tool' || (Boolean(useTextTools) && msg.role === 'user');
			if (isToolResult) {
				working[i] = compactToolResultMessage(msg);
			}
		}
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
		const lastSpan = remainingSpans[0];
		for (let i = lastSpan.start + 1; i < lastSpan.end; i++) {
			const msg = working[i];
			const isToolResult = msg.role === 'tool' || (Boolean(useTextTools) && msg.role === 'user');
			if (isToolResult) {
				working[i] = compactToolResultMessage(msg);
			}
		}
	}

	return { messages: working, pruned: true };
}

// ─── 메인 에이전트 루프 ───────────────────────────────────────────────────────

/**
 * MCP tool calling 루프를 실행한다.
 * tool call이 없거나 maxRounds에 도달하면 반환한다.
 */
export async function runAgentLoop(opts: AgentLoopOptions): Promise<AgentLoopResult> {
	const {
		assistantId,
		chatOptions,
		provider,
		chatSettings,
		mcpManager,
		toolServerMap,
		useTextTools,
		signal,
	} = opts;

	let maxRounds = typeof chatSettings.agentMaxSteps === 'number'
		? chatSettings.agentMaxSteps
		: parseInt(String(chatSettings.agentMaxSteps), 10);
	if (isNaN(maxRounds) || maxRounds <= 0) {
		maxRounds = 15;
	}
	let toolRound = 0;
	let messagesForLLM = [...opts.messagesForLLM];
	const initialMessageCount = messagesForLLM.length;
	const lastToolCallKeys: string[] = [];

	let accumulatedText = '';
	let tokenUsage: TokenUsage | undefined;
	let hasTokenLimitBeenHit = false;
	let aborted = false;

	while (toolRound < maxRounds) {
		if (signal?.aborted) {
			aborted = true;
			break;
		}
		toolRound++;

		debugLogger.logMcp('Loop Round', `🔄 툴 루프 라운드 ${toolRound}/${maxRounds} 시작`);

		const roundStart = Date.now();
		const modelLabel = chatOptions.model || 'unknown';
		const maxTokensForLog = chatOptions.maxOutputTokens ?? chatSettings.maxOutputTokens ?? 4096;
		const inputTokenBudget = calculateLoopInputTokenBudget(
			chatOptions.model,
			opts.providerType,
			maxTokensForLog,
		);
		const pruneResult = pruneMessagesToTokenBudget(
			messagesForLLM,
			initialMessageCount,
			inputTokenBudget,
			opts.providerType,
			chatOptions.tools,
			useTextTools,
		);
		if (pruneResult.pruned) {
			messagesForLLM = pruneResult.messages;
			debugLogger.logMcp(
				'Context Prune',
				`✂️ 에이전트 루프 컨텍스트 예산(${inputTokenBudget} tokens) 초과로 오래된 툴 결과를 압축/정리했습니다.`,
			);
		}

		const systemMsg = messagesForLLM.find((m) => m.role === 'system');
		const systemPromptText =
			typeof systemMsg?.content === 'string'
				? systemMsg.content
				: systemMsg?.content
					? JSON.stringify(systemMsg.content)
					: '';
		const estimatedInputTokens = debugLogger.isEnabled
			? estimateMessagesTokens(messagesForLLM, opts.providerType, chatOptions.tools, useTextTools)
			: undefined;

		const reasoningLog = formatReasoningForDebugLog(
			opts.providerType,
			modelLabel,
			chatOptions.reasoning,
			maxTokensForLog,
		);
		const requestId = debugLogger.logRequest({
			provider: opts.providerType ?? provider.providerId ?? 'unknown',
			model: modelLabel,
			temperature: chatOptions.temperature ?? chatSettings.temperature ?? 0.7,
			maxTokens: maxTokensForLog,
			stream: Boolean(chatSettings.streaming),
			systemPrompt: systemPromptText,
			messages: formatMessagesForDebugLog(messagesForLLM),
			...(estimatedInputTokens !== undefined ? { estimatedInputTokens } : {}),
			...(toolRound === 1 && opts.ragChunksForLog ? { ragChunks: opts.ragChunksForLog } : {}),
			...(reasoningLog ? { reasoning: reasoningLog } : {}),
		});

		// ── LLM 호출 ──────────────────────────────────────────────────────────
		let rawResponse: import('../../shared/types/llm.types').ChatResponse;
		try {
			// 비스트리밍 설정 시 onChunk를 전달하지 않아 프로바이더가 requestUrl 기반 비스트리밍 경로를 사용하도록 보장
			const onChunk = chatSettings.streaming
				? (chunk: string) => {
						appendChunk(assistantId, chunk);
					}
				: undefined;
			rawResponse = await provider.chat(messagesForLLM, chatOptions, onChunk);
		} catch (err: unknown) {
			// 스트리밍 중 에러 발생 (컨텍스트 오버플로우, 토큰 한도, 네트워크 에러 등)
			// 누적된 텍스트를 반환하고 루프 종료
			const finalContent = accumulatedText || '';
			const isAborted = (err instanceof Error && err.name === 'AbortError') || Boolean(signal?.aborted);
			debugLogger.logResponse(requestId, {
				model: modelLabel,
				content: finalContent || `❌ [Error] ${err instanceof Error ? err.message : String(err)}`,
				durationMs: Date.now() - roundStart,
				stopReason: isAborted ? 'aborted' : 'error',
			});
			debugLogger.logMcp('Loop Error', `⚠️ 툴 루프 라운드 ${toolRound} 중 에러 발생`, err);
			// 에러가 AbortError면 누적 텍스트만 반환하고 종료
			if (err instanceof Error && err.name === 'AbortError') {
				return { fullResponse: finalContent, tokenUsage, hasTokenLimitBeenHit };
			}
			// 그 외 에러는 throw하여 상위에서 처리하도록 전파
			throw err;
		}

		// ── 텍스트 기반 tool call 파싱 (로컬 모델) ───────────────────────────
		let resolvedToolCalls = rawResponse.toolCalls;
		let currentRoundText = rawResponse.content || '';

		if (useTextTools && currentRoundText) {
			currentRoundText = stripMaskTokens(currentRoundText);
			const parsed = parseTextToolCalls(currentRoundText);
			if (parsed.toolCalls.length > 0) {
				debugLogger.logMcp(
					'Text Parse',
					`📝 텍스트 tool call 파싱: ${parsed.toolCalls.length}개 발견`,
					parsed.toolCalls.map(tc => tc.name),
				);
				resolvedToolCalls = parsed.toolCalls;
				currentRoundText = parsed.cleanContent;
			}
		}

		const responseSummaryForLog =
			rawResponse.content ||
			(resolvedToolCalls && resolvedToolCalls.length > 0
				? `[Tool Calls: ${resolvedToolCalls.map((tc) => tc.name).join(', ')}]`
				: '');
		debugLogger.logResponse(requestId, {
			model: modelLabel,
			content: responseSummaryForLog,
			durationMs: Date.now() - roundStart,
			usage: rawResponse.usage,
			...(rawResponse.finishReason ? { stopReason: rawResponse.finishReason } : {}),
		});

		// ── token usage 누적 (한도 도달 조기 반환 전에도 해당 라운드 사용량 보존) ──
		if (rawResponse.usage) {
			tokenUsage = accumulateTokenUsage(tokenUsage, rawResponse.usage);
		}

		// ── 토큰 한도 체크 ────────────────────────────────────────────────────
		if (isTokenLimitReached(rawResponse.finishReason)) {
			hasTokenLimitBeenHit = true;
			const roundText = currentRoundText.trim() ? currentRoundText : '';
			// 이전 라운드의 <think>와 현재 라운드 최신 응답을 대체하지 않고 결합하여 응답 유실 방지
			// (<think> 분리·제거는 후처리 responseFormatter.ts가 일관되게 담당)
			const fullResponse = roundText
				? (accumulatedText ? `${accumulatedText}\n\n${roundText}` : roundText)
				: accumulatedText;
			if (!chatSettings.streaming) {
				appendChunk(assistantId, fullResponse);
			} else {
				syncMessageContent(assistantId, fullResponse);
			}
			return {
				fullResponse,
				tokenUsage,
				hasTokenLimitBeenHit,
			};
		}

		// ── 현재 라운드 텍스트 누적 ───────────────────────────────────────────
		if (currentRoundText.trim()) {
			let textToAdd = currentRoundText;
			if (resolvedToolCalls && resolvedToolCalls.length > 0) {
				textToAdd = wrapThinkBlock(textToAdd);
			}
			if (textToAdd) {
				accumulatedText = accumulatedText ? accumulatedText + '\n\n' + textToAdd : textToAdd;
			}
		}

		// ── 호출 중 사용자 중단 확인 ──────────────────────────────────────────
		if (signal?.aborted) {
			aborted = true;
			break;
		}

		// ── tool call이 없으면 종료 ───────────────────────────────────────────
		if (!resolvedToolCalls || resolvedToolCalls.length === 0) {
			const fullResponse = accumulatedText;
			debugLogger.logMcp(
				'Loop End',
				`✅ 툴 루프 완료 (라운드 ${toolRound}), 최종 응답: ${fullResponse.length}자`,
			);
			if (!chatSettings.streaming) {
				appendChunk(assistantId, fullResponse);
			} else {
				syncMessageContent(assistantId, fullResponse);
			}
			return { fullResponse, tokenUsage, hasTokenLimitBeenHit };
		}

		// ── streaming 시 UI 정리 (툴 호출 코드 제거) ─────────────────────────
		if (chatSettings.streaming) {
			syncMessageContent(assistantId, accumulatedText);
		}

		// ── 중복 호출 감지 ────────────────────────────────────────────────────
		const currentKey = buildToolCallKey(resolvedToolCalls);
		lastToolCallKeys.push(currentKey);
		
		let isLooping = false;
		if (lastToolCallKeys.length >= 3) {
			const last3 = lastToolCallKeys.slice(-3);
			if (last3[0] === last3[1] && last3[1] === last3[2]) {
				isLooping = true;
				debugLogger.logMcp('Loop Error', '⚠️ 동일한 툴 호출 3회 연속 감지, 루프 강제 종료');
			}
		}
		if (!isLooping && lastToolCallKeys.length >= 4) {
			const last4 = lastToolCallKeys.slice(-4);
			if (last4[0] === last4[2] && last4[1] === last4[3] && last4[0] !== last4[1]) {
				isLooping = true;
				debugLogger.logMcp('Loop Error', '⚠️ 동일한 툴 호출 패턴(A-B-A-B) 반복 감지, 루프 강제 종료');
			}
		}

		if (isLooping) {
			const repeatNotice = t('uiMessages.agentRepeatedToolCalls');
			// 이전 라운드 <think>만 누적된 경우에도 중단 안내 문구가 생략되지 않도록 결합
			const fullResponse = accumulatedText ? `${accumulatedText}\n\n${repeatNotice}` : repeatNotice;
			if (!chatSettings.streaming) {
				appendChunk(assistantId, fullResponse);
			} else {
				syncMessageContent(assistantId, fullResponse);
			}
			return { fullResponse, tokenUsage, hasTokenLimitBeenHit };
		}
		
		if (lastToolCallKeys.length > 4) lastToolCallKeys.shift();

		// ── assistant tool call 메시지 추가 ──────────────────────────────────
		messagesForLLM.push(
			buildAssistantToolMessage(resolvedToolCalls, currentRoundText, useTextTools, rawResponse.thinkingBlocks),
		);

		// ── 각 tool call 실행 후 결과 메시지 추가 ───────────────────────────
		for (const tc of resolvedToolCalls) {
			if (signal?.aborted) {
				aborted = true;
				break;
			}
			addExecutingTool(assistantId, { id: tc.id, name: tc.name });
			try {
				// signal 전달 → 사용자 Stop 시 MCP/승인 대기 중단
				const toolResultMsg = await executeToolCall(
					tc,
					mcpManager,
					toolServerMap,
					useTextTools,
					opts.webSearchSettings,
					signal,
					opts.skillManager,
					opts.memoryManager
						? {
							memoryManager: opts.memoryManager,
							writeMode: opts.memoryWriteMode ?? 'auto',
							projectId: opts.activeProjectId,
							projectName: opts.activeProjectName,
							onMemoryEvent: (event) => addMessageMemoryEvent(assistantId, event),
						}
						: undefined,
				);
				messagesForLLM.push(toolResultMsg);

				// 에이전트가 lumina_load_skill로 스킬을 정상 로드한 경우 어시스턴트 말풍선 배지 기록
				if (tc.name === LOAD_SKILL_TOOL_NAME && typeof toolResultMsg.content === 'string') {
					const loadedMatch = toolResultMsg.content.match(/\[Skill Loaded:\s*([^\]]+)\]/);
					if (loadedMatch) {
						const skillName = loadedMatch[1].trim();
						const sourceMatch = toolResultMsg.content.match(/^Source:\s*(.+)$/m);
						const skillPath = sourceMatch?.[1]?.trim();
						addMessageUsedSkill(assistantId, {
							name: skillName,
							...(skillPath ? { path: skillPath } : {}),
						});
					}
				}
			} finally {
				// 예외 발생 시에도 실행 중 툴 표시가 남지 않도록 보장
				removeExecutingTool(assistantId, tc.id);
			}
		}

		if (aborted || signal?.aborted) {
			aborted = true;
			break;
		}
	}

	// ── 사용자 중단 종료 ──────────────────────────────────────────────────────
	if (aborted) {
		if (chatSettings.streaming) {
			syncMessageContent(assistantId, accumulatedText);
		} else if (accumulatedText) {
			appendChunk(assistantId, accumulatedText);
		}
		return { fullResponse: accumulatedText, tokenUsage, hasTokenLimitBeenHit };
	}

	// ── 최대 라운드 도달 ──────────────────────────────────────────────────────
	const maxStepsNotice = t('uiMessages.agentMaxStepsReached');
	// 이전 라운드 <think>만 누적된 경우에도 최대 라운드 안내 문구를 항상 포함
	const fullResponse = accumulatedText ? `${accumulatedText}\n\n${maxStepsNotice}` : maxStepsNotice;
	debugLogger.logMcp('Loop Error', '⚠️ 최대 툴 루프 라운드 도달');
	if (!chatSettings.streaming) {
		appendChunk(assistantId, fullResponse);
	} else {
		syncMessageContent(assistantId, fullResponse);
	}
	return { fullResponse, tokenUsage, hasTokenLimitBeenHit };
}
/**
 * MCP tool-calling 에이전트 루프.
 * LLM 호출 → tool call 감지 → 실행 → 결과 주입을 반복하며,
 * 최대 라운드 도달, tool call 없음, 중복 3회 연속 감지 시 종료된다.
 */

import { Notice } from 'obsidian';
import { formatReasoningForDebugLog } from '../../core/llm-providers/reasoning-config';
import type { McpManager } from '../../core/mcp/mcpManager';
import type { MemoryManager } from '../../core/memory/memoryManager';
import type { ChatSettings, WebSearchSettings } from '../../core/settings/settings.types';
import type { SkillManager } from '../../core/skills/skillManager';
import { appendChunk, syncMessageContent } from '../../core/store/chatStore';
import { debugLogger, formatMessagesForDebugLog, type RagChunkMeta } from '../../shared/debugLogger';
import { t } from '../../shared/locales/helpers';
import type {
	ChatMessage,
	ChatOptions,
	ChatResponse,
	ILLMProvider,
	TokenUsage,
	ToolCall,
	ToolDefinition,
} from '../../shared/types/llm.types';
import type { MemoryWriteMode } from '../../shared/types/memory.types';
import {
	isTruncatedFinishReason,
	stripMaskTokens,
} from '../../shared/utils/llmTextSanitizer';
import {
	ensureDedupedAttachmentsPresent,
	type DedupedAttachmentFallback,
} from './promptBuilder';
import {
	calculateHardInputTokenLimit,
	calculateLoopInputTokenBudget,
	estimateMessagesTokens,
	pruneMessagesToTokenBudget,
	truncateOversizedCurrentContext,
} from './utils/agentContextPruner';
import {
	detectRepeatedToolCallPattern,
	executeAgentToolCalls,
} from './utils/agentToolBatchRunner';
import { parseTextToolCalls } from './utils/textToolParser';
import { buildAssistantToolMessage } from './utils/toolMessageBuilder';

export {
	calculateLoopInputTokenBudget,
	estimateMessagesTokens,
	pruneMessagesToTokenBudget,
} from './utils/agentContextPruner';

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
	/** 지연 로딩으로 분리된 도구 스키마 맵 */
	deferredToolsMap?: Record<string, ToolDefinition>;
	/** true = 로컬/추론 모델 텍스트 파싱 모드, false = bindTools 모드 */
	useTextTools: boolean;
	signal?: AbortSignal;
	webSearchSettings?: WebSearchSettings;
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
	/** 과거 턴과 중복 제외된 현재 턴 첨부 폴백 목록 (1라운드 프루닝 탈락 복구용) */
	dedupedCurrentAttachmentFallbacks?: DedupedAttachmentFallback[];
}

export interface AgentLoopResult {
	fullResponse: string;
	tokenUsage: TokenUsage | undefined;
	hasTokenLimitBeenHit: boolean;
	thoughtSignature?: string;
}

// ─── 공개 헬퍼 ───────────────────────────────────────────────────────────────

/**
 * LLM finishReason이 토큰 한도 도달을 의미하는지 판단한다.
 * streaming / non-streaming / tool loop 세 곳에서 공통 사용.
 */
export function isTokenLimitReached(finishReason?: string): boolean {
	return isTruncatedFinishReason(finishReason);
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

/** 최종 응답을 스트리밍 여부에 맞춰 채팅 스토어에 반영합니다. */
function flushFinalAssistantContent(
	assistantId: string,
	fullResponse: string,
	streaming: boolean,
): void {
	if (!streaming) {
		appendChunk(assistantId, fullResponse);
	} else {
		syncMessageContent(assistantId, fullResponse);
	}
}

/** 에이전트 라운드 시작 시 디버그 요청 로그를 기록하고 requestId를 반환합니다. */
function logAgentRoundRequest(
	opts: AgentLoopOptions,
	messagesForLLM: ChatMessage[],
	toolRound: number,
	modelLabel: string,
	maxTokensForLog: number,
): string {
	const { chatOptions, provider, chatSettings, useTextTools } = opts;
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
	return debugLogger.logRequest({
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
}

/** 라운드 응답에서 텍스트 기반 tool call(로컬 모델)을 파싱하고 표시용 본문을 정제합니다. */
function resolveRoundToolCalls(
	rawResponse: ChatResponse,
	useTextTools: boolean,
): { resolvedToolCalls: ToolCall[] | undefined; currentRoundText: string } {
	let resolvedToolCalls = rawResponse.toolCalls;
	let currentRoundText = rawResponse.content || '';

	if (useTextTools && currentRoundText) {
		currentRoundText = stripMaskTokens(currentRoundText);
		const parsed = parseTextToolCalls(currentRoundText);
		if (parsed.toolCalls.length > 0) {
			debugLogger.logMcp(
				'Text Parse',
				`📝 텍스트 tool call 파싱: ${parsed.toolCalls.length}개 발견`,
				parsed.toolCalls.map((tc) => tc.name),
			);
			resolvedToolCalls = parsed.toolCalls;
			currentRoundText = parsed.cleanContent;
		}
	}

	return { resolvedToolCalls, currentRoundText };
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
	let initialMessageCount = messagesForLLM.length;
	const lastToolCallKeys: string[] = [];

	let accumulatedText = '';
	let tokenUsage: TokenUsage | undefined;
	let hasTokenLimitBeenHit = false;
	let lastThoughtSignature: string | undefined;
	let aborted = false;
	let hasNotifiedHardTruncate = false;

	const findInitialUserIdx = (msgs: ChatMessage[], loopStartIdx: number): number => {
		for (let i = Math.min(loopStartIdx, msgs.length) - 1; i >= 0; i--) {
			if (msgs[i].role === 'user') {
				return i;
			}
		}
		return -1;
	};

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
		const hardInputLimit = calculateHardInputTokenLimit(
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
			initialMessageCount = pruneResult.loopStartIdx;
			if (opts.dedupedCurrentAttachmentFallbacks?.length) {
				const initialUserIdx = findInitialUserIdx(messagesForLLM, initialMessageCount);
				if (initialUserIdx !== -1) {
					const recovered = ensureDedupedAttachmentsPresent(
						messagesForLLM,
						opts.dedupedCurrentAttachmentFallbacks,
						initialUserIdx,
					);
					if (recovered !== messagesForLLM) {
						messagesForLLM = recovered;
						const afterRecoveryTokens = estimateMessagesTokens(
							messagesForLLM,
							opts.providerType,
							chatOptions.tools,
							useTextTools,
						);
						// 첨부 복구 후 예산을 다시 초과하면 1회 재프루닝 수행
						if (afterRecoveryTokens > inputTokenBudget) {
							const rePruned = pruneMessagesToTokenBudget(
								messagesForLLM,
								initialMessageCount,
								inputTokenBudget,
								opts.providerType,
								chatOptions.tools,
								useTextTools,
							);
							if (rePruned.pruned) {
								messagesForLLM = rePruned.messages;
								initialMessageCount = rePruned.loopStartIdx;
							}
						}
					}
				}
			}
			debugLogger.logMcp(
				'Context Prune',
				`✂️ 에이전트 루프 컨텍스트 예산(${inputTokenBudget} tokens) 초과로 오래된 툴 결과를 압축/정리했습니다.`,
			);
		}

		// 모든 프루닝 이후에도 모델 물리 한도를 초과하면 현재 턴 첨부/컨텍스트를 하드 절단
		const currentEstimatedTokens = estimateMessagesTokens(
			messagesForLLM,
			opts.providerType,
			chatOptions.tools,
			useTextTools,
		);
		if (currentEstimatedTokens > hardInputLimit) {
			const initialUserIdx = findInitialUserIdx(messagesForLLM, initialMessageCount);
			const cut = truncateOversizedCurrentContext({
				messages: messagesForLLM,
				hardLimitTokens: hardInputLimit,
				providerType: opts.providerType,
				tools: chatOptions.tools,
				useTextTools,
				targetUserIdx: initialUserIdx !== -1 ? initialUserIdx : undefined,
			});
			if (cut.truncated) {
				messagesForLLM = cut.messages;
				debugLogger.logWarn(
					'chat-context',
					`에이전트 루프 컨텍스트가 모델 물리 한도(${hardInputLimit} tokens)를 초과해 첨부 본문을 절단했습니다 (${currentEstimatedTokens} → ${cut.estimatedTokens} tokens).`,
				);
				if (!hasNotifiedHardTruncate) {
					hasNotifiedHardTruncate = true;
					new Notice(t('uiMessages.contextTruncatedForModel', { model: modelLabel }));
				}
			}
		}

		const requestId = logAgentRoundRequest(
			opts,
			messagesForLLM,
			toolRound,
			modelLabel,
			maxTokensForLog,
		);

		// ── LLM 호출 ──────────────────────────────────────────────────────────
		let rawResponse: ChatResponse;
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

		// ── 텍스트 기반 tool call 파싱 및 디버그 응답 로그 ────────────────────
		const { resolvedToolCalls, currentRoundText } = resolveRoundToolCalls(rawResponse, useTextTools);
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
		if (rawResponse.thoughtSignature) {
			lastThoughtSignature = rawResponse.thoughtSignature;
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
			flushFinalAssistantContent(assistantId, fullResponse, Boolean(chatSettings.streaming));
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
			flushFinalAssistantContent(assistantId, fullResponse, Boolean(chatSettings.streaming));
			return {
				fullResponse,
				tokenUsage,
				hasTokenLimitBeenHit,
				...(lastThoughtSignature ? { thoughtSignature: lastThoughtSignature } : {}),
			};
		}

		// ── streaming 시 UI 정리 (툴 호출 코드 제거) ─────────────────────────
		if (chatSettings.streaming) {
			syncMessageContent(assistantId, accumulatedText);
		}

		// ── 중복 호출 감지 ────────────────────────────────────────────────────
		const repeatPattern = detectRepeatedToolCallPattern(lastToolCallKeys, resolvedToolCalls);
		if (repeatPattern !== 'none') {
			debugLogger.logMcp(
				'Loop Error',
				repeatPattern === 'consecutive-3'
					? '⚠️ 동일한 툴 호출 3회 연속 감지, 루프 강제 종료'
					: '⚠️ 동일한 툴 호출 패턴(A-B-A-B) 반복 감지, 루프 강제 종료',
			);
			const repeatNotice = t('uiMessages.agentRepeatedToolCalls');
			// 이전 라운드 <think>만 누적된 경우에도 중단 안내 문구가 생략되지 않도록 결합
			const fullResponse = accumulatedText ? `${accumulatedText}\n\n${repeatNotice}` : repeatNotice;
			flushFinalAssistantContent(assistantId, fullResponse, Boolean(chatSettings.streaming));
			return { fullResponse, tokenUsage, hasTokenLimitBeenHit };
		}

		// ── assistant tool call 메시지 추가 ──────────────────────────────────
		messagesForLLM.push(
			buildAssistantToolMessage(
				resolvedToolCalls,
				currentRoundText,
				useTextTools,
				rawResponse.thinkingBlocks,
				rawResponse.reasoningContent,
			),
		);

		// ── 각 tool call 실행 후 결과 메시지 추가 ───────────────────────────
		const toolBatch = await executeAgentToolCalls({
			assistantId,
			resolvedToolCalls,
			mcpManager,
			toolServerMap,
			deferredToolsMap: opts.deferredToolsMap,
			useTextTools,
			webSearchSettings: opts.webSearchSettings,
			signal,
			skillManager: opts.skillManager,
			memoryManager: opts.memoryManager,
			memoryWriteMode: opts.memoryWriteMode,
			activeProjectId: opts.activeProjectId,
			activeProjectName: opts.activeProjectName,
		});
		messagesForLLM.push(...toolBatch.toolResultMessages);

		if (toolBatch.aborted) {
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
	flushFinalAssistantContent(assistantId, fullResponse, Boolean(chatSettings.streaming));
	return { fullResponse, tokenUsage, hasTokenLimitBeenHit };
}

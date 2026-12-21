import { createProvider } from '../../../core/llm-providers/index';
import { formatReasoningForDebugLog } from '../../../core/llm-providers/reasoning-config';
import { isCliProvider, type LLMProviderConfig } from '../../../shared/types/settings.types';
import type { ChatOptions, TokenUsage } from '../../../shared/types/llm.types';
import { runAgentLoop, isTokenLimitReached } from '../agentLoop';
import { debugLogger, formatMessagesForDebugLog } from '../../../shared/debugLogger';
import { appendChunk, getChatCacheSessionKey } from '../../../core/store/chatStore';
import { getActiveProject } from '../../../core/store/projectStore';
import { resolveMemoryPreferences } from '../../../core/memory/memorySettings';
import { ensureDedupedAttachmentsPresent } from '../promptBuilder';
import {
	calculateLoopInputTokenBudget,
	estimateMessagesTokens,
	pruneNonToolMessagesToTokenBudget,
} from './agentContextPruner';
import type { ResolvedContext } from './contextBuilder';
import type LuminaPlugin from '../../../main';
import { getVaultBasePath, toVaultRelativePath } from './cliFileBackupHelper';
import { executeCliAgentCall } from './cliAgentExecutor';

export { getVaultBasePath, toVaultRelativePath, executeCliAgentCall };

/**
 * 프로바이더 설정에서 유효한 모델 ID를 결정한다.
 * fallback: modelId → availableModels[0] → ''
 */
export function resolveModelId(
	providerConfig: LLMProviderConfig | undefined,
	modelId: string,
): string {
	if (!providerConfig?.isVerified) return '';
	return modelId || providerConfig.availableModels[0] || '';
}

/**
 * LLM 호출을 실행한다.
 * CLI 프로바이더 / streaming / non-streaming / agent-loop 분기를 처리한다.
 */
export async function executeLlmCall(
	plugin: LuminaPlugin,
	ctx: ResolvedContext,
	providerConfig: LLMProviderConfig,
	resolvedModelId: string,
	chatSettings: LuminaPlugin['settings']['chat'],
	signal: AbortSignal | undefined,
	assistantId: string,
	pendingApprovals?: Map<string, (approved: boolean) => void>,
): Promise<{
	fullResponse: string;
	tokenUsage: TokenUsage | undefined;
	hasTokenLimitBeenHit: boolean;
	thoughtSignature?: string;
}> {
	// ── CLI 에이전트 분기 ────────────────
	const isCli = isCliProvider(providerConfig.type);
	if (isCli) {
		return executeCliAgentCall(
			plugin,
			ctx,
			providerConfig,
			resolvedModelId,
			chatSettings,
			signal,
			assistantId,
			pendingApprovals,
		);
	}

	const { llmMessages, useTextTools, mcpTools, toolServerMap } = ctx;

	const provider = createProvider(providerConfig);

	const enablePromptCaching = chatSettings.enablePromptCaching !== false;
	const reasoningEffort = chatSettings.reasoningEffort ?? 'auto';
	const reasoningBudgetTokens = chatSettings.reasoningBudgetTokens ?? 0;
	const chatOptions: ChatOptions = {
		model: resolvedModelId,
		temperature: chatSettings.temperature,
		maxOutputTokens: chatSettings.maxOutputTokens,
		signal,
		tools: (!useTextTools && mcpTools.length > 0) ? mcpTools : undefined,
		stop: (useTextTools && mcpTools.length > 0) ? [] : undefined,
		ttftTimeoutMs: chatSettings.ttftTimeoutMs,
		interTokenTimeoutMs: chatSettings.interTokenTimeoutMs,
		cwd: getVaultBasePath(plugin),
		...(enablePromptCaching
			? {
				promptCaching: {
					enabled: true,
					cacheKey: getChatCacheSessionKey(),
					geminiExplicit: Boolean(chatSettings.geminiExplicitCaching),
					geminiTtlSeconds: 300,
				},
			}
			: {}),
		...(reasoningEffort !== 'auto'
			? {
				reasoning: {
					effort: reasoningEffort,
					...(reasoningBudgetTokens > 0 ? { budgetTokens: reasoningBudgetTokens } : {}),
				},
			}
			: {}),
	};

	const hasTools = mcpTools.length > 0;
	let fullResponse = '';
	let tokenUsage: TokenUsage | undefined;
	let hasTokenLimitBeenHit = false;
	let thoughtSignature: string | undefined;

	if (hasTools) {
		debugLogger.logMcp('Loop Start', `MCP 툴 루프 시작`, {
			hasTools,
			streaming: chatSettings.streaming,
			toolsCount: mcpTools.length,
			useTextTools,
			method: useTextTools ? '텍스트' : 'bindTools',
		});

		// ── Tool calling 루프 (라운드별 LLM 요청/응답은 runAgentLoop 내부에서 기록) ──
		const activeProject = getActiveProject();
		const memoryPrefs = resolveMemoryPreferences(plugin.settings.memory);
		const result = await runAgentLoop({
			assistantId,
			messagesForLLM: [...llmMessages],
			chatOptions,
			provider,
			providerType: providerConfig.type,
			chatSettings,
			mcpManager: plugin.mcpManager ?? null,
			toolServerMap,
			useTextTools,
			signal,
			webSearchSettings: plugin.settings.webSearch,
			ragChunksForLog: ctx.ragChunksForLog,
			skillManager: plugin.skillManager ?? null,
			memoryManager: plugin.memoryManager ?? null,
			memoryWriteMode: memoryPrefs.writeMode,
			activeProjectId: activeProject?.id,
			activeProjectName: activeProject?.name,
			dedupedCurrentAttachmentFallbacks: ctx.dedupedCurrentAttachmentFallbacks,
		});
		fullResponse = result.fullResponse;
		tokenUsage = result.tokenUsage;
		hasTokenLimitBeenHit = result.hasTokenLimitBeenHit;
		thoughtSignature = result.thoughtSignature;
	} else {
		const reqStart = Date.now();
		const inputTokenBudget = calculateLoopInputTokenBudget(
			resolvedModelId,
			providerConfig.type,
			chatSettings.maxOutputTokens,
		);
		const pruneResult = pruneNonToolMessagesToTokenBudget(
			llmMessages,
			inputTokenBudget,
			providerConfig.type,
		);
		let effectiveMessages = pruneResult.messages;
		let estimatedInputTokens = pruneResult.estimatedTokens;
		if (pruneResult.pruned && ctx.dedupedCurrentAttachmentFallbacks?.length) {
			const recovered = ensureDedupedAttachmentsPresent(
				effectiveMessages,
				ctx.dedupedCurrentAttachmentFallbacks,
			);
			if (recovered !== effectiveMessages) {
				effectiveMessages = recovered;
				estimatedInputTokens = estimateMessagesTokens(effectiveMessages, providerConfig.type);
			}
		}
		if (pruneResult.pruned) {
			debugLogger.logWarn(
				'chat-context',
				`일반 채팅 컨텍스트 예산(${inputTokenBudget} tokens) 초과로 오래된 대화 턴을 제거했습니다.`,
			);
		}
		if (pruneResult.stillOverBudget) {
			debugLogger.logWarn(
				'chat-context',
				`일반 채팅 컨텍스트가 권장 예산(${inputTokenBudget} tokens)을 초과합니다: 약 ${pruneResult.estimatedTokens} tokens`,
			);
		}

		const systemMessage = effectiveMessages.find((m) => m.role === 'system');
		const systemPromptText =
			typeof systemMessage?.content === 'string'
				? systemMessage.content
				: systemMessage?.content
					? JSON.stringify(systemMessage.content)
					: '';

		const reasoningLog = formatReasoningForDebugLog(
			providerConfig.type,
			resolvedModelId,
			chatOptions.reasoning,
			chatSettings.maxOutputTokens,
		);
		const requestId = debugLogger.logRequest({
			provider: providerConfig.type,
			model: resolvedModelId,
			temperature: chatSettings.temperature,
			maxTokens: chatSettings.maxOutputTokens,
			stream: chatSettings.streaming,
			systemPrompt: systemPromptText,
			messages: formatMessagesForDebugLog(effectiveMessages),
			estimatedInputTokens,
			...(ctx.ragChunksForLog ? { ragChunks: ctx.ragChunksForLog } : {}),
			...(reasoningLog ? { reasoning: reasoningLog } : {}),
		});

		try {
			let finishReason: string | undefined;
			if (chatSettings.streaming) {
				// ── Streaming (no tools) ──────────────────────────────────────
				const streamRes = await provider.stream(effectiveMessages, chatOptions, (chunk) => {
					fullResponse += chunk;
					appendChunk(assistantId, chunk);
				});
				tokenUsage = streamRes?.usage;
				finishReason = streamRes?.finishReason;
				thoughtSignature = streamRes?.thoughtSignature;
				hasTokenLimitBeenHit = isTokenLimitReached(finishReason);
			} else {
				// ── Non-streaming (no tools) ──────────────────────────────────
				const response = await provider.chat(effectiveMessages, chatOptions);
				fullResponse = response.content;
				tokenUsage = response?.usage;
				finishReason = response.finishReason;
				thoughtSignature = response.thoughtSignature;
				appendChunk(assistantId, fullResponse);
				hasTokenLimitBeenHit = isTokenLimitReached(finishReason);
			}

			debugLogger.logResponse(requestId, {
				model: resolvedModelId,
				content: fullResponse,
				durationMs: Date.now() - reqStart,
				usage: tokenUsage,
				...(finishReason ? { stopReason: finishReason } : {}),
			});
		} catch (err: unknown) {
			const isAborted = (err instanceof Error && err.name === 'AbortError') || Boolean(signal?.aborted);
			debugLogger.logResponse(requestId, {
				model: resolvedModelId,
				content: fullResponse || `❌ [Error] ${err instanceof Error ? err.message : String(err)}`,
				durationMs: Date.now() - reqStart,
				usage: tokenUsage,
				stopReason: isAborted ? 'aborted' : 'error',
			});
			throw err;
		}
	}

	return {
		fullResponse,
		tokenUsage,
		hasTokenLimitBeenHit,
		...(thoughtSignature ? { thoughtSignature } : {}),
	};
}

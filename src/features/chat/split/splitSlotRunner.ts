/**
 * splitSlotRunner — Split/Arena 단일 슬롯 스트리밍 실행 러너
 */

import { get } from 'svelte/store';
import type LuminaPlugin from '../../../main';
import { buildLongTermMemoryPrompt } from '../../../core/memory/memoryPromptBuilder';
import { memorySessionPaused } from '../../../core/store/chatStore';
import { canUseProFeature } from '../../../core/store/entitlementStore';
import { getActiveProject } from '../../../core/store/projectStore';
import {
	appendSplitSlotChunk,
	getSplitChatState,
	updateSplitSlotResponse,
} from '../../../core/store/splitChatStore';
import { debugLogger } from '../../../shared/debugLogger';
import type {
	SplitContextMode,
	SplitSlotConfig,
	SplitTurn,
} from '../../../shared/types/splitChat.types';
import { normalizeError } from '../../../shared/utils/errorUtils';
import { formatLlmError } from '../../../shared/utils/llmErrorFormatter';
import type { SharedTurnContext } from '../utils/contextBuilder';
import { resolveModelId } from '../utils/llmExecutor';
import { executeSplitSlotCall } from './splitLlmExecutor';
import { buildSlotHistory } from './splitTurnProjection';

/** 단일 슬롯 실행 옵션 */
export interface RunSplitSlotOptions {
	plugin: LuminaPlugin;
	turnId: string;
	slot: SplitSlotConfig;
	userText: string;
	priorTurns: readonly SplitTurn[];
	sharedContext: SharedTurnContext;
	abortKey: string;
	slotAbortControllers: Map<string, AbortController>;
}

/** 장기메모리 설정이 활성화된 경우 읽기 전용 메모리 프롬프트 블록을 조립합니다. */
async function resolveSplitMemoryPromptBlock(
	plugin: LuminaPlugin,
): Promise<string | undefined> {
	if (!plugin.settings.memory?.enabled || get(memorySessionPaused)) {
		return undefined;
	}
	const memoryManager = await plugin.ensureMemoryManager?.();
	if (!memoryManager) {
		return undefined;
	}
	const activeProject = getActiveProject();
	const snapshot = await memoryManager.getSnapshot(
		activeProject?.id,
		activeProject?.name,
	);
	const block = buildLongTermMemoryPrompt(snapshot, { canWrite: false });
	return block || undefined;
}

/**
 * 단일 Split 슬롯의 상태를 초기화한 뒤 스트리밍 LLM 호출을 실행하고 결과를 스토어에 반영합니다.
 */
export async function runSplitSlotExecution(opts: RunSplitSlotOptions): Promise<void> {
	const {
		plugin,
		turnId,
		slot,
		userText,
		priorTurns,
		sharedContext,
		abortKey,
		slotAbortControllers,
	} = opts;

	const ac = new AbortController();
	slotAbortControllers.set(abortKey, ac);

	const state = getSplitChatState();
	const { chat, connections } = plugin.settings;
	const providerConfig = connections.providers.find((p) => p.id === slot.providerId);
	const startedAt = Date.now();

	updateSplitSlotResponse(turnId, slot.slotId, {
		providerId: slot.providerId,
		modelId: resolveModelId(providerConfig, slot.modelId) || slot.modelId,
		status: 'waiting',
		content: '',
		thinking: undefined,
		errorMessage: undefined,
		tokenUsage: undefined,
		hasTokenLimitBeenHit: false,
		metrics: {
			startedAt,
			firstTokenAt: undefined,
			finishedAt: undefined,
			durationMs: undefined,
			ttftMs: undefined,
			tokensPerSecond: undefined,
		},
	});

	const effectiveContextMode: SplitContextMode = canUseProFeature('split-chat')
		? state.contextMode
		: 'independent';
	const slotHistory = buildSlotHistory(priorTurns, slot.slotId, effectiveContextMode);

	try {
		const memoryPromptBlock = await resolveSplitMemoryPromptBlock(plugin);

		const result = await executeSplitSlotCall({
			slot,
			providerConfig,
			userText,
			history: slotHistory,
			sharedContext,
			chatSettings: chat,
			...(memoryPromptBlock ? { memoryPromptBlock } : {}),
			signal: ac.signal,
			onFirstToken: (firstTokenAt, ttftMs) => {
				updateSplitSlotResponse(turnId, slot.slotId, {
					status: 'streaming',
					metrics: { firstTokenAt, ttftMs },
				});
			},
			onChunkFlush: (delta) => {
				appendSplitSlotChunk(turnId, slot.slotId, delta);
			},
		});

		// readStreamLines가 signal.aborted 시 예외 없이 정상 종료될 수 있으므로 중단 상태를 명시적으로 반영
		updateSplitSlotResponse(turnId, slot.slotId, {
			status: ac.signal.aborted ? 'aborted' : 'done',
			content: result.content,
			thinking: result.thinking,
			tokenUsage: result.tokenUsage,
			hasTokenLimitBeenHit: result.hasTokenLimitBeenHit,
			metrics: result.metrics,
		});
	} catch (err: unknown) {
		const finishedAt = Date.now();
		const durationMs = Math.max(1, finishedAt - startedAt);
		const isAborted =
			(err instanceof Error && err.name === 'AbortError') || ac.signal.aborted;

		if (isAborted) {
			updateSplitSlotResponse(turnId, slot.slotId, {
				status: 'aborted',
				metrics: { finishedAt, durationMs },
			});
		} else {
			updateSplitSlotResponse(turnId, slot.slotId, {
				status: 'error',
				errorMessage: formatLlmError(err),
				metrics: { finishedAt, durationMs },
			});
			debugLogger.logError('split-llm', normalizeError(err));
		}
	} finally {
		slotAbortControllers.delete(abortKey);
	}
}

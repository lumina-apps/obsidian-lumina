import { Notice, type App } from 'obsidian';
import type LuminaPlugin from '../../../main';
import {
	canUseFeature,
	canUseProFeature,
	FREE_MAX_SPLIT_SLOTS,
} from '../../../core/store/entitlementStore';
import { requestProUpgrade } from '../../../shared/utils/proUpgradeModal';
import {
	addMessage,
	resetChat,
	sessionModelId,
	sessionProviderId,
} from '../../../core/store/chatStore';
import {
	addSplitTurn,
	getSplitChatState,
	setSplitTurnRagSources,
	setSplitTurnRagStep,
	truncateSplitTurnsFrom,
	updateSplitSlotResponse,
} from '../../../core/store/splitChatStore';
import { activateView } from '../../../core/views/viewHelper';
import { CHAT_VIEW_TYPE } from '../../../shared/constants/viewTypes';
import { debugLogger } from '../../../shared/debugLogger';
import { t } from '../../../shared/locales/helpers';
import type { ContextAttachment } from '../../../shared/types/chat.types';
import type {
	SplitContextMode,
	SplitSessionSummary,
	SplitSlotConfig,
	SplitSlotResponse,
	SplitTurn,
} from '../../../shared/types/splitChat.types';
import { normalizeError } from '../../../shared/utils/errorUtils';
import { formatLlmError } from '../../../shared/utils/llmErrorFormatter';
import { sanitizeDisplayContent } from '../../../shared/utils/llmTextSanitizer';
import {
	prepareSharedTurnContext,
	resolveAttachmentsWithActiveNote,
	type SharedTurnContext,
} from '../utils/contextBuilder';
import { resolveModelId } from '../utils/llmExecutor';
import { filterAttachmentsForResend } from '../utils/fileAttachmentUtils';
import { SplitHistoryService } from './splitHistoryService';
import { runSplitSlotExecution } from './splitSlotRunner';
import { buildSlotHistory, shuffleSlotIds } from './splitTurnProjection';

/**
 * Split / Arena 비교 채팅 오케스트레이터 컨트롤러.
 * 공유 컨텍스트(첨부·RAG) 1회 준비, 다중 모델 병렬 실행, 개별/전체 중단,
 * 재시도, 히스토리 저장/복원, 단일 채팅 승격을 담당합니다.
 */
import { generateUUID } from '../../../shared/utils/uuid';
/** 턴별 공유 컨텍스트 인메모리 LRU 캐시 최대 보관 턴 수 */
const MAX_TURN_SHARED_CONTEXT_CACHE = 8;

export class SplitChatController {
	private app: App;
	private plugin: LuminaPlugin;
	private slotAbortControllers = new Map<string, AbortController>();
	private ragAbortController: AbortController | null = null;
	private turnSharedContextCache = new Map<string, SharedTurnContext>();
	private attachmentCacheKey = generateUUID();
	private historyService: SplitHistoryService;

	constructor(plugin: LuminaPlugin) {
		this.app = plugin.app;
		this.plugin = plugin;
		this.historyService = new SplitHistoryService(plugin, () => {
			this.abortAll();
			this.turnSharedContextCache.clear();
			this.attachmentCacheKey = generateUUID();
		});
	}

	private getAbortKey(turnId: string, slotId: string): string {
		return `${turnId}:${slotId}`;
	}

	private getAttachmentCacheSessionKey(sessionId: string | null): string {
		return sessionId ? `split:${sessionId}` : `split:${this.attachmentCacheKey}`;
	}

	/** 공유 컨텍스트 캐시를 LRU 순서로 조회합니다. */
	private getTurnSharedContext(turnId: string): SharedTurnContext | undefined {
		const cached = this.turnSharedContextCache.get(turnId);
		if (!cached) return undefined;
		// 최근 접근 턴을 뒤로 이동시켜 단순 LRU 순서 유지
		this.turnSharedContextCache.delete(turnId);
		this.turnSharedContextCache.set(turnId, cached);
		return cached;
	}

	/** 공유 컨텍스트 캐시에 저장하고 상한 초과 시 가장 오래된 턴을 퇴거합니다. */
	private setTurnSharedContext(turnId: string, ctx: SharedTurnContext): void {
		this.turnSharedContextCache.delete(turnId);
		this.turnSharedContextCache.set(turnId, ctx);
		if (this.turnSharedContextCache.size > MAX_TURN_SHARED_CONTEXT_CACHE) {
			const oldestTurnId = this.turnSharedContextCache.keys().next().value;
			if (oldestTurnId !== undefined) {
				this.turnSharedContextCache.delete(oldestTurnId);
			}
		}
	}

	/** 턴당 1회 공유 컨텍스트(첨부·RAG)를 준비하고 턴 캐시에 저장합니다. */
	private async prepareTurnContext(params: {
		turnId: string;
		userText: string;
		updatedAttachments: ContextAttachment[];
		priorTurns: readonly SplitTurn[];
		sessionId: string | null;
		currentUserMessageId: string;
		useRagContext?: boolean;
		signal?: AbortSignal;
	}): Promise<SharedTurnContext> {
		const { chat, rag, connections } = this.plugin.settings;
		// Split 모드는 자동 요약을 실행하지 않으므로 auto_summary 설정 시 contextWindowTurns 폴백 적용
		const windowedPriorTurns =
			(chat.memoryMethod === 'turns' || chat.memoryMethod === 'auto_summary') &&
			chat.contextWindowTurns > 0
				? params.priorTurns.slice(-chat.contextWindowTurns)
				: params.priorTurns;
		const attachmentHistory = windowedPriorTurns.map((tItem) => tItem.userMessage);
		const sharedContext = await prepareSharedTurnContext({
			plugin: this.plugin,
			userText: params.userText,
			updatedAttachments: params.updatedAttachments,
			history: attachmentHistory,
			ragSettings: rag,
			ragEnabled: connections.ragEnabled,
			useRagContext: params.useRagContext,
			summaryUpToMessageId: undefined,
			onRagStepChange: (step) => setSplitTurnRagStep(params.turnId, step),
			onRagSourcesFound: (sources) => setSplitTurnRagSources(params.turnId, sources),
			...(params.signal ? { signal: params.signal } : {}),
			cacheSessionKey: this.getAttachmentCacheSessionKey(params.sessionId),
			currentUserMessageId: params.currentUserMessageId,
		});
		this.setTurnSharedContext(params.turnId, sharedContext);
		return sharedContext;
	}

	/** 현재 슬롯·모드·RAG 선호 설정을 settings.chat.splitChat에 저장 (권한 활성 시에만 기록) */
	async persistPreferences(overrides?: { useRagContext?: boolean }): Promise<void> {
		if (!canUseFeature('split-chat')) return;
		const state = getSplitChatState();
		const nextUseRagContext =
			overrides?.useRagContext ?? this.plugin.settings.chat.splitChat?.useRagContext;
		this.plugin.settings.chat.splitChat = {
			lastSlots: state.slots.map((s) => ({
				providerId: s.providerId,
				modelId: s.modelId,
				...(s.temperatureOverride !== undefined
					? { temperatureOverride: s.temperatureOverride }
					: {}),
			})),
			mode: state.mode,
			contextMode: state.contextMode,
			...(nextUseRagContext !== undefined ? { useRagContext: nextUseRagContext } : {}),
		};
		await this.plugin.saveSettings();
	}

	/** 자동 저장 디바운스 예약 (승자 투표·공개 등의 UI 변경 반영용) */
	scheduleAutoSave(): void {
		this.historyService.scheduleAutoSave();
	}

	/**
	 * 모든 슬롯에 동일한 프롬프트를 전송해 병렬로 응답을 생성합니다.
	 */
	async sendPrompt(
		userText: string,
		attachments: ContextAttachment[],
		options?: { useRagContext?: boolean; includeActiveNote?: boolean },
	): Promise<void> {
		if (!canUseFeature('split-chat')) return;

		const state = getSplitChatState();
		if (state.slots.length === 0) return;

		const { rag, connections } = this.plugin.settings;
		const isProSplit = canUseProFeature('split-chat');
		const updatedAttachments = await resolveAttachmentsWithActiveNote(
			this.app,
			attachments,
			options?.includeActiveNote ?? rag.includeActiveNote,
			this.plugin.settings.chat.historyPath,
		);

		const turnId = generateUUID();
		const now = Date.now();
		const priorTurns = [...state.turns];

		const initialResponses: Record<string, SplitSlotResponse> = {};
		const activeSlots = isProSplit ? state.slots : state.slots.slice(0, FREE_MAX_SPLIT_SLOTS);
		const slotsSnapshot: SplitSlotConfig[] = activeSlots.map((s) => ({ ...s }));

		for (const slot of slotsSnapshot) {
			const providerCfg = connections.providers.find((p) => p.id === slot.providerId);
			const resolvedModelId = resolveModelId(providerCfg, slot.modelId) || slot.modelId;
			initialResponses[slot.slotId] = {
				slotId: slot.slotId,
				providerId: slot.providerId,
				modelId: resolvedModelId,
				status: 'waiting',
				content: '',
				metrics: { startedAt: now },
			};
		}

		const isBlind = isProSplit && state.mode === 'blind';
		const newTurn: SplitTurn = {
			id: turnId,
			userMessage: {
				id: generateUUID(),
				role: 'user',
				content: userText,
				attachments: updatedAttachments,
				isStreaming: false,
				timestamp: now,
			},
			ragStep: null,
			responses: initialResponses,
			isRevealed: !isBlind,
			...(isBlind ? { blindOrder: shuffleSlotIds(slotsSnapshot.map((s) => s.slotId)) } : {}),
		};

		addSplitTurn(newTurn);

		// 1. 공유 컨텍스트(첨부 + RAG) 턴당 1회 준비
		const ragAc = new AbortController();
		this.ragAbortController = ragAc;

		let sharedContext: SharedTurnContext;
		try {
			sharedContext = await this.prepareTurnContext({
				turnId,
				userText,
				updatedAttachments,
				priorTurns,
				sessionId: state.sessionId,
				currentUserMessageId: newTurn.userMessage.id,
				useRagContext: options?.useRagContext,
				signal: ragAc.signal,
			});
		} catch (err: unknown) {
			const isAborted =
				(err instanceof Error && err.name === 'AbortError') || ragAc.signal.aborted;
			setSplitTurnRagStep(turnId, null);
			for (const slot of slotsSnapshot) {
				updateSplitSlotResponse(turnId, slot.slotId, {
					status: isAborted ? 'aborted' : 'error',
					...(isAborted ? {} : { errorMessage: formatLlmError(err) }),
					metrics: { finishedAt: Date.now(), durationMs: Math.max(1, Date.now() - now) },
				});
			}
			if (!isAborted) {
				debugLogger.logError('split-chat', normalizeError(err));
			}
			return;
		} finally {
			if (this.ragAbortController === ragAc) {
				this.ragAbortController = null;
			}
			setSplitTurnRagStep(turnId, null);
		}

		// 2. 각 모델 슬롯 병렬 실행 (부분 실패 격리)
		await Promise.allSettled(
			slotsSnapshot.map((slot) =>
				runSplitSlotExecution({
					plugin: this.plugin,
					turnId,
					slot,
					userText,
					priorTurns,
					sharedContext,
					abortKey: this.getAbortKey(turnId, slot.slotId),
					slotAbortControllers: this.slotAbortControllers,
				}),
			),
		);

		// 3. 자동 저장
		await this.historyService.saveCurrentHistory().catch((e: unknown) => {
			debugLogger.logError('split-history', normalizeError(e));
		});
	}

	/**
	 * 특정 라운드의 단일 슬롯만 재시도합니다.
	 */
	async retrySlot(
		turnId: string,
		slotId: string,
		options?: { useRagContext?: boolean },
	): Promise<void> {
		if (!canUseFeature('split-chat')) return;

		const key = this.getAbortKey(turnId, slotId);
		if (this.slotAbortControllers.has(key)) return;

		const state = getSplitChatState();
		const turnIndex = state.turns.findIndex((turn) => turn.id === turnId);
		if (turnIndex === -1) return;

		const turn = state.turns[turnIndex];
		const isProSplit = canUseProFeature('split-chat');
		const allowedSlots = isProSplit ? state.slots : state.slots.slice(0, FREE_MAX_SPLIT_SLOTS);
		const activeSlot = allowedSlots.find((s) => s.slotId === slotId);
		const existingResp = turn.responses[slotId];
		let targetSlot: SplitSlotConfig;
		if (activeSlot) {
			targetSlot = { ...activeSlot };
		} else if (isProSplit && existingResp) {
			targetSlot = {
				slotId,
				label: slotId,
				providerId: existingResp.providerId,
				modelId: existingResp.modelId,
			};
		} else if (!isProSplit && existingResp) {
			requestProUpgrade(this.app, {
				focusFeature: 'split-chat',
				reasonMessage: t('splitChat.proMaxSlotsNotice'),
			});
			return;
		} else {
			return;
		}

		const priorTurns = state.turns.slice(0, turnIndex);
		let sharedContext = this.getTurnSharedContext(turnId);

		if (!sharedContext) {
			sharedContext = await this.prepareTurnContext({
				turnId,
				userText: turn.userMessage.content,
				updatedAttachments: turn.userMessage.attachments ?? [],
				priorTurns,
				sessionId: state.sessionId,
				currentUserMessageId: turn.userMessage.id,
				useRagContext: options?.useRagContext,
			});
			setSplitTurnRagStep(turnId, null);
		}

		await runSplitSlotExecution({
			plugin: this.plugin,
			turnId,
			slot: targetSlot,
			userText: turn.userMessage.content,
			priorTurns,
			sharedContext,
			abortKey: key,
			slotAbortControllers: this.slotAbortControllers,
		});

		await this.historyService.saveCurrentHistory().catch((e: unknown) => {
			debugLogger.logError('split-history', normalizeError(e));
		});
	}

	/**
	 * 특정 라운드의 질문을 수정하고 그 이후 라운드를 제거한 뒤 재전송합니다.
	 */
	async editTurnAndResend(
		turnId: string,
		newContent: string,
		options?: { useRagContext?: boolean; includeActiveNote?: boolean },
	): Promise<void> {
		if (!canUseFeature('split-chat')) return;

		const state = getSplitChatState();
		const targetIndex = state.turns.findIndex((turn) => turn.id === turnId);
		if (targetIndex === -1) return;

		const targetTurn = state.turns[targetIndex];
		const { attachments, skippedNames: skipped } = filterAttachmentsForResend(
			targetTurn.userMessage.attachments,
		);

		if (skipped.length > 0) {
			new Notice(t('uiMessages.attachmentsSkipped', { files: skipped.join(', ') }));
		}

		this.abortAll();
		for (let i = targetIndex; i < state.turns.length; i++) {
			this.turnSharedContextCache.delete(state.turns[i].id);
		}
		truncateSplitTurnsFrom(turnId);

		await this.sendPrompt(newContent, attachments, options);
	}

	/** 특정 라운드의 단일 슬롯 스트리밍만 중단 */
	abortSlot(turnId: string, slotId: string): void {
		const ac = this.slotAbortControllers.get(this.getAbortKey(turnId, slotId));
		ac?.abort();
	}

	/** 진행 중인 모든 RAG 검색 및 슬롯 스트리밍 중단 */
	abortAll(): void {
		this.ragAbortController?.abort();
		this.ragAbortController = null;
		for (const ac of this.slotAbortControllers.values()) {
			ac.abort();
		}
		this.slotAbortControllers.clear();
	}

	/**
	 * 특정 슬롯의 대화 맥락을 일반 사이드바 채팅(ChatView)으로 이어갑니다.
	 */
	async promoteToSingleChat(slotId: string): Promise<boolean> {
		if (!canUseFeature('split-chat')) return false;

		const state = getSplitChatState();
		if (state.turns.length === 0) return false;

		const targetSlot = state.slots.find((s) => s.slotId === slotId);
		const lastTurn = state.turns[state.turns.length - 1];
		const lastResp = lastTurn?.responses[slotId];

		const providerId = targetSlot?.providerId ?? lastResp?.providerId ?? '';
		const modelId = lastResp?.modelId ?? targetSlot?.modelId ?? '';
		if (!providerId || !modelId) return false;

		const effectiveContextMode: SplitContextMode = canUseProFeature('split-chat')
			? state.contextMode
			: 'independent';
		const projectedMessages = buildSlotHistory(
			state.turns,
			slotId,
			effectiveContextMode,
			true,
		).map((m) => ({
			...m,
			content: m.role === 'assistant' ? sanitizeDisplayContent(m.content) : m.content,
		}));

		resetChat();
		for (const msg of projectedMessages) {
			addMessage(msg);
		}
		sessionProviderId.set(providerId);
		sessionModelId.set(modelId);

		await activateView(this.app.workspace, CHAT_VIEW_TYPE, true);
		new Notice(t('splitChat.promotedToChat', { model: modelId }));
		return true;
	}

	// ─── 히스토리 영속화 & 내보내기 (SplitHistoryService 위임) ───────────────────

	/** 현재 Split 세션을 볼트에 저장 */
	async saveCurrentHistory(): Promise<void> {
		await this.historyService.saveCurrentHistory();
	}

	/** 저장된 Split 세션 요약 목록 조회 */
	async fetchHistorySessions(): Promise<SplitSessionSummary[]> {
		return this.historyService.fetchHistorySessions();
	}

	/** 지정 ID의 Split 세션을 로드해 복원 */
	async restoreHistorySession(sessionId: string): Promise<boolean> {
		return this.historyService.restoreHistorySession(sessionId);
	}

	/** 저장된 Split 세션 제목 변경 */
	async renameHistorySession(sessionId: string, newTitle: string): Promise<boolean> {
		return this.historyService.renameHistorySession(sessionId, newTitle);
	}

	/** 지정 ID의 Split 세션 삭제 */
	async deleteHistorySession(sessionId: string): Promise<boolean> {
		return this.historyService.deleteHistorySession(sessionId);
	}

	/** 현재 Split 비교 대화를 마크다운 노트로 내보내기 */
	async exportCurrentComparison(): Promise<boolean> {
		return this.historyService.exportCurrentComparison();
	}

	/** 저장된 Split 히스토리 세션을 마크다운 노트로 내보내기 */
	async exportHistorySession(sessionId: string): Promise<boolean> {
		return this.historyService.exportHistorySession(sessionId);
	}

	/** 컨트롤러 및 진행 중인 요청/타이머 정리 */
	destroy(): void {
		this.abortAll();
		this.turnSharedContextCache.clear();
		this.attachmentCacheKey = generateUUID();
		this.historyService.destroy();
	}
}

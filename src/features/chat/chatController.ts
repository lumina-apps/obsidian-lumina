/**
 * Chat 도메인 메인 컨트롤러.
 * UI → controller → chatStore 액션으로 상태를 직접 관리하며,
 * ChatPanel은 $messages/$isLoading 구독으로 반응형 렌더링한다.
 */

import { Notice, type App } from 'obsidian';
import { t } from '../../shared/locales/helpers';
import type LuminaPlugin from '../../main';
import { formatLlmError } from '../../shared/utils/llmErrorFormatter';
import {
	addMessage,
	setMessageStreaming,
	setMessageError,
	setMessageTokenUsage,
	setMessageRagStep,
	isLoading,
	getMessages,
	messages,
	sessionProviderId,
	sessionModelId,
	sessionSummary,
	summaryUpToMessageId,
} from '../../core/store/chatStore';
import { get } from 'svelte/store';
import type { UIChatMessage, ChatSession, ChatUsedSkill, ContextAttachment } from '../../shared/types/chat.types';
import { debugLogger } from '../../shared/debugLogger';
import { normalizeError } from '../../shared/utils/errorUtils';
import { triggerAutoSummarization } from './utils/summarizationHelper';
import { ChatHistoryController } from './chatHistoryController';
import { resolveAttachmentsWithActiveNote, buildLlmContext } from './utils/contextBuilder';
import { resolveModelId, executeLlmCall } from './utils/llmExecutor';
import { filterAttachmentsForResend } from './utils/fileAttachmentUtils';
import { handleLlmResponse } from './utils/responseFormatter';

import { generateUUID } from '../../shared/utils/uuid';
export class ChatController {
	private app: App;
	private plugin: LuminaPlugin;
	public history: ChatHistoryController;
	private autoSaveTimeout: number | null = null;
	private lastProviderId: string = '';
	private lastModelId: string = '';
	private _unsubMessages: (() => void) | null = null;
	private _isSaving = false;
	private _pendingSave: { providerId: string; modelId: string } | null = null;
	private pendingApprovals = new Map<string, (approved: boolean) => void>();

	constructor(plugin: LuminaPlugin) {
		this.app = plugin.app;
		this.plugin = plugin;
		this.history = new ChatHistoryController(plugin);

		this._unsubMessages = messages.subscribe(() => {
			const effectivePid = this.lastProviderId || get(sessionProviderId);
			const effectiveMid = this.lastModelId || get(sessionModelId);
			if (effectivePid && effectiveMid) {
				// 스트리밍 중일 때는 저장을 지연시킴
				const msgs = get(messages);
				if (msgs.some(m => m.isStreaming)) return;
				// user + assistant 메시지가 모두 있어야 저장 (최소 2개)
				if (msgs.length < 2) return;

				if (this.autoSaveTimeout) {
					window.clearTimeout(this.autoSaveTimeout);
				}
				this.autoSaveTimeout = window.setTimeout(() => {
					this.autoSaveTimeout = null;
					this.saveHistory(effectivePid, effectiveMid).catch((e: unknown) => {
						debugLogger.logError('history', normalizeError(e));
					});
				}, 3000);
			}
		});
	}

	/**
	 * 사용자 메시지를 전송하고 스트리밍으로 응답을 받습니다.
	 * 메시지 추가 / 스트리밍 업데이트 / 완료 처리를 모두 chatStore에 직접 반영.
	 */
	async sendMessage(
		userText: string,
		attachments: ContextAttachment[],
		providerId: string,
		modelId: string,
		options?: { useRagContext?: boolean; includeActiveNote?: boolean; explicitSkillNames?: string[] },
		signal?: AbortSignal,
	): Promise<void> {
		this.lastProviderId = providerId;
		this.lastModelId = modelId;
		const { rag, connections } = this.plugin.settings;
		const providerConfig = connections.providers.find(p => p.id === providerId);

		// ── 1. 사용자 메시지를 store에 추가 ──────────────────────────────────
		const updatedAttachments = await resolveAttachmentsWithActiveNote(
			this.app,
			attachments,
			options?.includeActiveNote ?? rag.includeActiveNote,
			this.plugin.settings.chat.historyPath,
		);

		let explicitUsedSkills: ChatUsedSkill[] | undefined;
		if (options?.explicitSkillNames && options.explicitSkillNames.length > 0) {
			const activeSkills = this.plugin.skillManager
				? await this.plugin.skillManager.getActiveSkills()
				: [];
			const byName = new Map(activeSkills.map(s => [s.name, s]));
			explicitUsedSkills = options.explicitSkillNames.map(name => {
				const matched = byName.get(name);
				return matched
					? { name, path: matched.skillFilePath }
					: { name };
			});
		}

		const userMsg: UIChatMessage = {
			id: generateUUID(),
			role: 'user',
			content: userText,
			attachments: updatedAttachments,
			...(explicitUsedSkills ? { usedSkills: explicitUsedSkills } : {}),
			isStreaming: false,
			timestamp: Date.now(),
		};
		addMessage(userMsg);

		// ── 2. 모델 검증 & 어시스턴트 placeholder 추가 ─────────────────────
		const resolvedModelId = resolveModelId(providerConfig, modelId);
		const assistantId = generateUUID();
		addMessage({
			id: assistantId,
			role: 'assistant',
			content: '',
			isStreaming: true,
			timestamp: Date.now(),
			model: resolvedModelId,
		});

		// ── 3. isLoading 시작 ──────────────────────────────────────────────
		isLoading.set(true);

		try {
			await this.processLlmRequest(
				userText,
				updatedAttachments,
				providerId,
				resolvedModelId,
				assistantId,
				options,
				signal,
			);
		} catch (err: unknown) {
			const isAborted =
				(err instanceof Error && err.name === 'AbortError') || Boolean(signal?.aborted);
			if (isAborted) {
				setMessageStreaming(assistantId, false);
				setMessageRagStep(assistantId, null);
			} else {
				const friendlyMsg = formatLlmError(err);
				setMessageError(assistantId, friendlyMsg);
				debugLogger.logError('llm', normalizeError(err));
			}
		} finally {
			isLoading.set(false);
			// 안전망: 예기치 못한 종료 시 스트리밍 상태 확실히 해제
			setMessageStreaming(assistantId, false);
		}
	}

	private async processLlmRequest(
		userText: string,
		updatedAttachments: ContextAttachment[],
		providerId: string,
		resolvedModelId: string | undefined,
		assistantId: string,
		options?: { useRagContext?: boolean; includeActiveNote?: boolean; explicitSkillNames?: string[] },
		signal?: AbortSignal,
	): Promise<void> {
		const { chat, rag, connections } = this.plugin.settings;
		const providerConfig = connections.providers.find(p => p.id === providerId);

		// ── 4. 프로바이더 검증 ────────────────────────────────────────────────
		if (!providerConfig || !providerConfig.isVerified) {
			throw new Error(t('settings.translation.noValidModel'));
		}
		if (!resolvedModelId) {
			throw new Error(t('settings.translation.noValidModel'));
		}

		// 현재 store의 메시지 중 방금 추가한 user/assistant를 id로 제외
		const allMessages = getMessages();
		// 마지막 2개 메시지(user, assistant)를 제외한 히스토리 계산
		const chatHistory = allMessages.slice(0, -2);
		const currentUserMessageId =
			allMessages.length >= 2 && allMessages[allMessages.length - 2].role === 'user'
				? allMessages[allMessages.length - 2].id
				: undefined;

		// ── 5. 컨텍스트 & LLM 메시지 구성 ─────────────────────────────────
		const ctx = await buildLlmContext(
			this.plugin,
			userText,
			updatedAttachments,
			chatHistory,
			providerConfig,
			resolvedModelId,
			chat,
			rag,
			connections.ragEnabled,
			options?.useRagContext,
			assistantId,
			signal,
			options?.explicitSkillNames,
			currentUserMessageId,
		);

		// 컨텍스트 구성 중 취소된 경우 LLM 호출 및 후처리를 진행하지 않음
		if (signal?.aborted) {
			setMessageStreaming(assistantId, false);
			setMessageRagStep(assistantId, null);
			return;
		}

		// ── 6. LLM 호출 (요청/응답 디버그 로그는 executeLlmCall 및 runAgentLoop 내부에서 즉시 기록) ──
		const { fullResponse, tokenUsage, hasTokenLimitBeenHit, thoughtSignature, reasoningContent } =
			await executeLlmCall(
				this.plugin,
				ctx,
				providerConfig,
				resolvedModelId,
				chat,
				signal,
				assistantId,
				this.pendingApprovals,
			);

		// 취소로 정상 반환된 경우 빈 응답 폴백 덮어쓰기 및 백그라운드 자동 요약 호출을 차단
		if (signal?.aborted) {
			if (tokenUsage) {
				setMessageTokenUsage(assistantId, tokenUsage);
			}
			setMessageStreaming(assistantId, false);
			setMessageRagStep(assistantId, null);
			return;
		}

		// ── 7. 응답 후처리 ──────────────────────────────────────────────────
		handleLlmResponse(assistantId, fullResponse, tokenUsage, hasTokenLimitBeenHit, thoughtSignature, reasoningContent);

		// ── 7.5. 자동 요약 (백그라운드) ───────────────────────────────────────────
		if (chat.memoryMethod === 'auto_summary') {
			triggerAutoSummarization(this.plugin, providerConfig, resolvedModelId, chat.contextWindowTurns).catch((e: unknown) => {
				debugLogger.logError('auto_summary', normalizeError(e));
			});
		}
	}

	/**
	 * 특정 사용자의 메시지를 수정하고, 그 이후의 대화 기록을 잘라낸 뒤 다시 전송합니다.
	 */
	async editMessageAndResend(
		messageId: string,
		newContent: string,
		providerId: string,
		modelId: string,
		options: { useRagContext?: boolean; includeActiveNote?: boolean } | undefined,
		signal?: AbortSignal,
	): Promise<void> {
		const msgs = getMessages();
		const targetIndex = msgs.findIndex((m) => m.id === messageId);
		if (targetIndex === -1) return;

		const targetMsg = msgs[targetIndex];
		// 이전 메시지에 자동 포함되었던 active_note는 제거하여, 현재의 활성 노트 및 옵션에 따라 올바르게 재반영되도록 함
		// 또한 저장 후 복원되어 본문(content)이 없는 과거 external_file 및 selection은 에디터 상태 오염 방지를 위해 제외
		const { attachments, skippedNames: skipped } = filterAttachmentsForResend(targetMsg.attachments);

		// 빈 본문 및 첨부파일 없음 상태에서는 기존 대화를 절단하기 전에 중단
		if (!newContent.trim() && attachments.length === 0) return;

		if (skipped.length > 0) {
			new Notice(t('uiMessages.attachmentsSkipped', { files: skipped.join(', ') }));
		}

		const remainingMsgs = msgs.slice(0, targetIndex);
		const currentUpToId = get(summaryUpToMessageId);
		if (currentUpToId && !remainingMsgs.some((m) => m.id === currentUpToId)) {
			sessionSummary.set(undefined);
			summaryUpToMessageId.set(undefined);
		}
		messages.set(remainingMsgs);

		const preservedSkillNames = targetMsg.usedSkills?.map(s => s.name).filter(Boolean);
		const resendOptions = preservedSkillNames && preservedSkillNames.length > 0
			? { ...options, explicitSkillNames: preservedSkillNames }
			: options;

		await this.sendMessage(newContent, attachments, providerId, modelId, resendOptions, signal);
	}

	// ─── History Methods (Delegated to ChatHistoryController) ─────────────

	async saveHistory(providerId: string, modelId: string): Promise<void> {
		if (this._isSaving) {
			this._pendingSave = { providerId, modelId };
			return;
		}
		this._isSaving = true;
		try {
			await this.history.saveHistory(providerId, modelId);
		} finally {
			this._isSaving = false;
			if (this._pendingSave) {
				const next = this._pendingSave;
				this._pendingSave = null;
				void this.saveHistory(next.providerId, next.modelId);
			}
		}
	}

	async fetchSessions(): Promise<ChatSession[]> {
		return this.history.fetchSessions();
	}

	async renameSession(sessionId: string, newTitle: string): Promise<boolean> {
		return this.history.renameSession(sessionId, newTitle);
	}

	async restoreSession(sessionId: string): Promise<boolean> {
		const success = await this.history.restoreSession(sessionId);
		if (success) {
			const sPid = get(sessionProviderId);
			const sMid = get(sessionModelId);
			if (sPid && sMid) {
				this.lastProviderId = sPid;
				this.lastModelId = sMid;
			}
		}
		return success;
	}

	async removeSession(sessionId: string): Promise<boolean> {
		return this.history.removeSession(sessionId);
	}

	/** 대기 중인 CLI 도구 실행에 대한 승인/거부 결정 전달 */
	public respondToolApproval(toolCallId: string, approved: boolean): void {
		const resolver = this.pendingApprovals.get(toolCallId);
		if (resolver) {
			resolver(approved);
			this.pendingApprovals.delete(toolCallId);
		}
	}

	/** 수동 컨텍스트 압축 (모든 메모리 모드에서 동작). */
	async compressContext(
		providerId: string,
		modelId: string,
		signal?: AbortSignal,
	): Promise<import('./utils/summarizationHelper').SummarizeResult> {
		const providerConfig = this.plugin.settings.connections.providers.find(p => p.id === providerId);
		if (!providerConfig) return { status: 'error' };
		const { summarizeConversation } = await import('./utils/summarizationHelper');
		return summarizeConversation(this.plugin, providerConfig, modelId, signal);
	}

	/** 구독 해제 및 타이머 정리. ChatView가 unload될 때 호출할 것. */
	destroy(): void {
		for (const resolver of this.pendingApprovals.values()) {
			resolver(false);
		}
		this.pendingApprovals.clear();
		this._unsubMessages?.();
		this._unsubMessages = null;
		if (this.autoSaveTimeout) {
			window.clearTimeout(this.autoSaveTimeout);
			this.autoSaveTimeout = null;

			// 뷰 닫힘 시 대기 중이던 저장을 즉시 flush
			const effectivePid = this.lastProviderId || get(sessionProviderId);
			const effectiveMid = this.lastModelId || get(sessionModelId);
			if (effectivePid && effectiveMid) {
				void this.history.saveHistory(effectivePid, effectiveMid).catch((e: unknown) => {
					debugLogger.logError('history', normalizeError(e));
				});
			}
		}
	}
}
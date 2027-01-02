/**
 * splitHistoryService — Split/Arena 세션 히스토리 영속화·자동저장·내보내기 서비스
 */

import { Notice, type App } from 'obsidian';
import type LuminaPlugin from '../../../main';
import { canUseFeature, canUseProFeature } from '../../../core/store/entitlementStore';
import { getActiveProject } from '../../../core/store/projectStore';
import {
	getSplitChatState,
	resetSplitChat,
	setSplitSession,
	setSplitSessionMeta,
} from '../../../core/store/splitChatStore';
import { debugLogger } from '../../../shared/debugLogger';
import { t } from '../../../shared/locales/helpers';
import type { UIChatMessage } from '../../../shared/types/chat.types';
import type {
	SplitChatSession,
	SplitSessionSummary,
	SplitSlotConfig,
	SplitTurn,
} from '../../../shared/types/splitChat.types';
import { normalizeError } from '../../../shared/utils/errorUtils';
import { findSupportedProvider } from '../../../shared/utils/modelUtils';
import { requestProUpgrade } from '../../../shared/utils/proUpgradeModal';
import { generateTitle, generateTitleWithLLM } from '../history';
import { resolveHistoryLocation, type ResolvedHistoryLocation } from '../utils/historyLocation';
import { resolveModelId } from '../utils/llmExecutor';
import {
	deleteSplitSession,
	exportSplitSessionToMarkdown,
	loadSplitSession,
	loadSplitSessionsList,
	renameSplitSession,
	saveSplitSession,
} from './splitHistory';

import { generateUUID } from '../../../shared/utils/uuid';
const AUTO_SAVE_DEBOUNCE_MS = 800;

/**
 * Split 채팅의 히스토리 저장, 자동저장 디바운스, 제목 생성, 세션 CRUD, 마크다운 내보내기를 전담하는 서비스
 */
export class SplitHistoryService {
	private readonly app: App;
	private readonly plugin: LuminaPlugin;
	private readonly onResetActiveSession: () => void;
	private _isSaving = false;
	private _pendingSave = false;
	private autoSaveTimer: number | null = null;

	constructor(plugin: LuminaPlugin, onResetActiveSession: () => void) {
		this.app = plugin.app;
		this.plugin = plugin;
		this.onResetActiveSession = onResetActiveSession;
	}

	/** 현재 설정·프로젝트에 맞는 히스토리 저장 위치를 계산합니다. */
	private resolveLocation(): ResolvedHistoryLocation {
		const { chat, projects } = this.plugin.settings;
		return resolveHistoryLocation(chat, projects?.list ?? [], getActiveProject());
	}

	/** Task 모델 → 슬롯 모델 → 로컬 제목 순으로 세션 제목을 생성합니다. */
	private async resolveSessionTitle(
		turns: readonly SplitTurn[],
		slots: readonly SplitSlotConfig[],
	): Promise<string> {
		const firstMsg = turns[0]?.userMessage;
		if (!firstMsg) return t('splitChat.newComparison');

		const { taskProviderId, taskModelId, providers } = this.plugin.settings.connections;
		const msgsForTitle: UIChatMessage[] = [firstMsg];

		if (taskProviderId && taskModelId) {
			const candidateTask = findSupportedProvider(providers, taskProviderId);
			const taskProvider = candidateTask?.isVerified ? candidateTask : undefined;
			if (taskProvider) {
				try {
					return await generateTitleWithLLM(
						msgsForTitle,
						taskProvider,
						taskModelId,
						this.plugin.settings,
					);
				} catch {
					// 폴백
				}
			}
		}

		for (const slot of slots) {
			const candidateSlot = findSupportedProvider(providers, slot.providerId);
			const providerCfg = candidateSlot?.isVerified ? candidateSlot : undefined;
			if (providerCfg) {
				const model = resolveModelId(providerCfg, slot.modelId);
				if (model) {
					try {
						return await generateTitleWithLLM(
							msgsForTitle,
							providerCfg,
							model,
							this.plugin.settings,
						);
					} catch {
						// 다음 폴백
					}
				}
			}
		}

		return generateTitle(msgsForTitle);
	}

	/** 자동 저장 디바운스 예약 (승자 투표·공개 등의 UI 변경 반영용) */
	scheduleAutoSave(): void {
		if (!canUseFeature('split-chat')) return;
		if (!this.plugin.settings.chat.autoSaveHistory) return;
		const state = getSplitChatState();
		if (state.turns.length === 0) return;

		if (this.autoSaveTimer !== null) {
			window.clearTimeout(this.autoSaveTimer);
		}
		this.autoSaveTimer = window.setTimeout(() => {
			this.autoSaveTimer = null;
			void this.saveCurrentHistory().catch((e: unknown) => {
				debugLogger.logError('split-history', normalizeError(e));
			});
		}, AUTO_SAVE_DEBOUNCE_MS);
	}

	/** 현재 Split 세션을 볼트에 저장합니다 (동시 저장 요청은 _pendingSave로 직렬화). */
	async saveCurrentHistory(): Promise<void> {
		if (!canUseFeature('split-chat')) return;
		if (!this.plugin.settings.chat.autoSaveHistory) return;

		const state = getSplitChatState();
		if (state.turns.length === 0) return;

		if (this._isSaving) {
			this._pendingSave = true;
			return;
		}
		this._isSaving = true;

		try {
			const sessionId = state.sessionId || generateUUID();
			if (!state.sessionId) {
				setSplitSessionMeta(sessionId, state.sessionTitle);
			}

			let title = state.sessionTitle;
			if (!title) {
				title = await this.resolveSessionTitle(state.turns, state.slots);
				if (getSplitChatState().sessionId === sessionId) {
					setSplitSessionMeta(sessionId, title);
				}
			}

			const latest = getSplitChatState();
			if (latest.sessionId !== sessionId || latest.turns.length === 0) {
				return;
			}

			const session: SplitChatSession = {
				id: sessionId,
				sessionType: 'split',
				title: title || t('splitChat.newComparison'),
				slots: latest.slots.map((s) => ({ ...s })),
				turns: latest.turns,
				mode: latest.mode,
				contextMode: latest.contextMode,
				createdAt: latest.turns[0].userMessage.timestamp,
				updatedAt: Date.now(),
			};

			const { basePath, options } = this.resolveLocation();
			await saveSplitSession(this.app, session, basePath, options);
		} catch (e: unknown) {
			const err = normalizeError(e);
			debugLogger.logError('split-history', err);
			new Notice(t('splitChat.historySaveFail', { error: err.message }));
		} finally {
			this._isSaving = false;
			if (this._pendingSave) {
				this._pendingSave = false;
				void this.saveCurrentHistory();
			}
		}
	}

	/** 저장된 Split 세션 요약 목록을 조회합니다. */
	async fetchHistorySessions(): Promise<SplitSessionSummary[]> {
		if (!canUseFeature('split-chat')) return [];
		const { basePath, options } = this.resolveLocation();
		return loadSplitSessionsList(this.app, basePath, options);
	}

	/** 지정 ID의 Split 세션을 로드해 활성 세션으로 복원합니다. */
	async restoreHistorySession(sessionId: string): Promise<boolean> {
		if (!canUseFeature('split-chat')) return false;
		const { basePath, options } = this.resolveLocation();
		const session = await loadSplitSession(this.app, sessionId, basePath, options);
		if (!session) {
			new Notice(t('splitChat.historyLoadFail'));
			return false;
		}
		this.onResetActiveSession();
		setSplitSession(session);
		return true;
	}

	/** 저장된 Split 세션의 제목을 변경합니다. */
	async renameHistorySession(sessionId: string, newTitle: string): Promise<boolean> {
		if (!canUseFeature('split-chat')) return false;
		const trimmed = newTitle.trim();
		if (!trimmed) return false;

		try {
			const { basePath, options } = this.resolveLocation();
			const updated = await renameSplitSession(this.app, sessionId, trimmed, basePath, options);
			if (updated) {
				if (getSplitChatState().sessionId === sessionId) {
					setSplitSessionMeta(sessionId, trimmed);
				}
				new Notice(t('splitChat.historyRenameSuccess'));
				return true;
			}
			new Notice(t('splitChat.historyRenameFail'));
			return false;
		} catch (e: unknown) {
			debugLogger.logError('split-history', normalizeError(e));
			new Notice(t('splitChat.historyRenameFail'));
			return false;
		}
	}

	/** 지정 ID의 Split 세션을 삭제하고, 현재 활성 세션이면 상태와 자동저장 타이머를 초기화합니다. */
	async deleteHistorySession(sessionId: string): Promise<boolean> {
		if (!canUseFeature('split-chat')) return false;
		try {
			const { basePath, options } = this.resolveLocation();
			const success = await deleteSplitSession(this.app, sessionId, basePath, options);
			if (success) {
				if (getSplitChatState().sessionId === sessionId) {
					this.onResetActiveSession();
					if (this.autoSaveTimer !== null) {
						window.clearTimeout(this.autoSaveTimer);
						this.autoSaveTimer = null;
					}
					resetSplitChat(true);
				}
				new Notice(t('splitChat.historyDeleteSuccess'));
			} else {
				new Notice(t('splitChat.historyDeleteFail'));
			}
			return success;
		} catch (e: unknown) {
			debugLogger.logError('split-history', normalizeError(e));
			new Notice(t('splitChat.historyDeleteFail'));
			return false;
		}
	}

	/** 현재 Split 비교 대화를 마크다운 노트로 내보냅니다. */
	async exportCurrentComparison(): Promise<boolean> {
		if (!canUseFeature('split-chat')) return false;
		if (!canUseProFeature('split-chat')) {
			requestProUpgrade(this.app, {
				focusFeature: 'split-chat',
				reasonMessage: t('splitChat.proExportNotice'),
			});
			return false;
		}
		const state = getSplitChatState();
		if (state.turns.length === 0) {
			new Notice(t('splitChat.noTurnsToExport'));
			return false;
		}

		const title =
			state.sessionTitle || generateTitle([state.turns[0].userMessage]);
		const session: SplitChatSession = {
			id: state.sessionId || generateUUID(),
			sessionType: 'split',
			title,
			slots: state.slots,
			turns: state.turns,
			mode: state.mode,
			contextMode: state.contextMode,
			createdAt: state.turns[0].userMessage.timestamp,
			updatedAt: Date.now(),
		};

		try {
			await exportSplitSessionToMarkdown(this.app, session);
			new Notice(t('splitChat.exportSuccess'));
			return true;
		} catch (e: unknown) {
			debugLogger.logError('split-export', normalizeError(e));
			new Notice(t('splitChat.exportFail'));
			return false;
		}
	}

	/** 저장된 Split 히스토리 세션을 마크다운 노트로 내보냅니다. */
	async exportHistorySession(sessionId: string): Promise<boolean> {
		if (!canUseFeature('split-chat')) return false;
		if (!canUseProFeature('split-chat')) {
			requestProUpgrade(this.app, {
				focusFeature: 'split-chat',
				reasonMessage: t('splitChat.proExportNotice'),
			});
			return false;
		}
		try {
			const { basePath, options } = this.resolveLocation();
			const session = await loadSplitSession(this.app, sessionId, basePath, options);
			if (!session) {
				new Notice(t('splitChat.historyLoadFail'));
				return false;
			}
			await exportSplitSessionToMarkdown(this.app, session);
			new Notice(t('splitChat.exportSuccess'));
			return true;
		} catch (e: unknown) {
			debugLogger.logError('split-export', normalizeError(e));
			new Notice(t('splitChat.exportFail'));
			return false;
		}
	}

	/** 대기 중인 자동저장 타이머를 취소하고, 예약된 저장이 있었으면 즉시 flush합니다. */
	destroy(): void {
		if (this.autoSaveTimer !== null) {
			window.clearTimeout(this.autoSaveTimer);
			this.autoSaveTimer = null;
			if (canUseFeature('split-chat')) {
				void this.saveCurrentHistory().catch((e: unknown) => {
					debugLogger.logError('split-history', normalizeError(e));
				});
			}
		}
	}
}

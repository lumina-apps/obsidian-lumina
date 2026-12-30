/**
 * researchSaveService.ts
 *
 * 딥리서치 보고서의 볼트 저장(신규/업데이트), MOC 역링크 반영,
 * 채팅 첨부 열기 및 직전 저장 되돌리기(Undo)를 담당하는 서비스.
 */

import { Notice, TFile, type App } from 'obsidian';
import type LuminaPlugin from '../../main';
import { activeSidebarTab, addPendingAttachment } from '../../core/store/chatStore';
import { canUseProFeature } from '../../core/store/entitlementStore';
import { getResearchState, patchResearchState } from '../../core/store/researchStore';
import {
	applyMocBacklinksWithApproval,
	type VaultBacklinkTarget,
} from '../../core/vault/backlinkAppender';
import { activateView } from '../../core/views/viewHelper';
import { CHAT_VIEW_TYPE } from '../../shared/constants/viewTypes';
import { debugLogger } from '../../shared/debugLogger';
import { t } from '../../shared/locales/helpers';
import { normalizeError } from '../../shared/utils/errorUtils';
import { requestProUpgrade } from '../../shared/utils/proUpgradeModal';
import { loadCustomResearchTemplate } from './templates/researchTemplates';
import { confirmResearchOverwrite } from './ui/ResearchOverwriteConfirmModal';
import { extractLegacyReferencesMarkdown } from './writer/researchHeadingLabels';
import {
	assembleResearchNoteMarkdown,
	canUpdateResearchSavedRecord,
	checkResearchNoteUnmodified,
	checkResearchNoteUnmodifiedByHash,
	computeResearchContentHash,
	restoreResearchNoteContent,
	saveResearchNote,
	undoSavedResearchNote,
	updateExistingResearchNote,
} from './writer/researchNoteWriter';

/** 직전 저장 되돌리기 동작 구분 */
export type LastSaveUndoAction =
	| { sessionId: string; type: 'trash'; filePath: string; writtenContent: string }
	| {
			sessionId: string;
			type: 'restore';
			filePath: string;
			previousContent: string;
			writtenContent: string;
	  };

/** ResearchSaveService 의존성 콜백 (`activeRunId` 소유권은 ResearchController에 유지) */
export interface ResearchSaveServiceDeps {
	plugin: LuminaPlugin;
	app: App;
	isDestroyed: () => boolean;
	getRunId: () => number;
	nextRunId: () => number;
	clearDraftPersistTimer: () => void;
	persistCurrentSession: (expectedRunId?: number) => Promise<void>;
}

/** 딥리서치 보고서 저장·MOC 역링크·Undo 서비스 */
export class ResearchSaveService {
	private readonly deps: ResearchSaveServiceDeps;
	/** 직전 저장 되돌리기 동작 구분 (새 파일 생성 = 휴지통 이동, 기존 업데이트 = 이전 본문 복원) */
	private lastSaveUndoAction: LastSaveUndoAction | null = null;

	constructor(deps: ResearchSaveServiceDeps) {
		this.deps = deps;
	}

	/** 런타임 전용 Undo 액션과 스토어의 `lastSaveUndoKind`를 함께 동기화합니다. */
	public setLastSaveUndoAction(action: LastSaveUndoAction | null, syncStore: boolean = true): void {
		this.lastSaveUndoAction = action;
		if (syncStore && !this.deps.isDestroyed()) {
			patchResearchState({ lastSaveUndoKind: action?.type ?? null });
		}
	}

	/** 현재 세션이 직전 저장 노트를 그대로 업데이트(덮어쓰기)할 수 있는지 판정합니다. */
	public canUpdateSavedNote(): boolean {
		const state = getResearchState();
		if (!state.draft || !state.lastSaved) return false;
		return canUpdateResearchSavedRecord(
			this.deps.app,
			state.lastSaved,
			state.targetFolder,
			state.draft.title,
		);
	}

	/** 볼트에 마크다운 보고서 저장 (`auto`: 동일 경로면 업데이트, `copy`: 항상 새 사본 생성) */
	public async saveReport(mode: 'auto' | 'copy' = 'auto'): Promise<void> {
		const state = getResearchState();
		if (!state.draft || state.phase === 'saving') return;
		this.deps.clearDraftPersistTimer();
		const runId = this.deps.nextRunId();
		let shouldUpdateExisting = mode === 'auto' && this.canUpdateSavedNote();
		patchResearchState({ phase: 'saving' });
		try {
			// 기존 노트 업데이트 직전 기준 해시가 있는 경우에만 외부 수정 여부를 검사합니다.
			// (레거시 세션 등 해시 미보유 레코드는 기존과 동일하게 즉시 업데이트 진행)
			if (shouldUpdateExisting && state.lastSaved) {
				const undoMatch =
					this.lastSaveUndoAction &&
					this.lastSaveUndoAction.sessionId === state.sessionId &&
					this.lastSaveUndoAction.filePath === state.lastSaved.filePath
						? this.lastSaveUndoAction
						: null;
				const expectedHash =
					state.lastSaved.contentHash ??
					(undoMatch ? computeResearchContentHash(undoMatch.writtenContent) : undefined);

				if (expectedHash) {
					const modStatus = await checkResearchNoteUnmodifiedByHash(
						this.deps.app,
						state.lastSaved.filePath,
						expectedHash,
					);
					if (this.deps.isDestroyed() || runId !== this.deps.getRunId()) return;
					if (modStatus === 'modified') {
						const action = await confirmResearchOverwrite(
							this.deps.app,
							state.lastSaved.filePath,
						);
						if (this.deps.isDestroyed() || runId !== this.deps.getRunId()) return;
						if (action === 'cancel') {
							patchResearchState({ phase: 'review' });
							return;
						}
						if (action === 'save-copy') {
							shouldUpdateExisting = false;
						}
					} else if (modStatus === 'missing') {
						shouldUpdateExisting = false;
					}
				}
			}

			const usedVaultCount = state.draft.usedEvidenceIds.filter((id) =>
				state.evidence.some((e) => e.id === id && e.sourceType === 'vault'),
			).length;
			const usedWebCount = state.draft.usedEvidenceIds.filter((id) =>
				state.evidence.some((e) => e.id === id && e.sourceType === 'web'),
			).length;
			const referencesMarkdown =
				state.draft.referencesMarkdown ?? extractLegacyReferencesMarkdown(state.draft.fullMarkdown);

			let customTemplateContent: string | undefined;
			if (state.templateId === 'custom' && state.customTemplatePath) {
				try {
					const loaded = await loadCustomResearchTemplate(this.deps.app, state.customTemplatePath);
					if (!loaded.error && loaded.content) {
						customTemplateContent = loaded.content;
					}
				} catch {
					// 저장 단계에서는 템플릿 파일 재읽기 실패 시에도 이미 생성된 본문 저장을 진행
				}
			}
			if (this.deps.isDestroyed() || runId !== this.deps.getRunId()) return;

			const fullMarkdown = assembleResearchNoteMarkdown({
				title: state.draft.title,
				topic: state.topic,
				scope: state.scope,
				depth: state.depth,
				templateId: state.templateId,
				bodyMarkdown: state.draft.bodyMarkdown,
				conflicts: state.draft.conflicts,
				knowledgeGaps: state.draft.knowledgeGaps,
				referencesMarkdown,
				usedVaultCount,
				usedWebCount,
				createdAt: state.draft.createdAt,
				responseLanguage: this.deps.plugin.settings.chat.responseLanguage,
				customTemplateContent,
			});

			if (shouldUpdateExisting && state.lastSaved) {
				// 업데이트 시에는 Obsidian vault.modify가 이미 열린 탭을 자동 갱신하므로 Studio 포커스를 유지
				const updated = await updateExistingResearchNote(this.deps.app, {
					filePath: state.lastSaved.filePath,
					fullMarkdown,
					openAfterSave: false,
					savedFolder: state.targetFolder,
					savedTitle: state.draft.title,
				});
				if (this.deps.isDestroyed() || runId !== this.deps.getRunId()) return;
				if (updated) {
					this.setLastSaveUndoAction(
						{
							sessionId: state.sessionId,
							type: 'restore',
							filePath: updated.record.filePath,
							previousContent: updated.previousContent,
							writtenContent: fullMarkdown,
						},
						false,
					);
					patchResearchState({
						phase: 'review',
						draft: { ...state.draft, fullMarkdown },
						lastSaved: updated.record,
						lastSaveUndoKind: 'restore',
						isDraftDirty: false,
					});
					new Notice(t('deepResearch.save.updatedNotice', { path: updated.record.filePath }));
					await this.deps.persistCurrentSession(runId);
					return;
				}
			}

			const saved = await saveResearchNote(this.deps.app, {
				title: state.draft.title,
				fullMarkdown,
				targetFolder: state.targetFolder,
			});
			if (this.deps.isDestroyed() || runId !== this.deps.getRunId()) return;
			this.setLastSaveUndoAction(
				{
					sessionId: state.sessionId,
					type: 'trash',
					filePath: saved.filePath,
					writtenContent: fullMarkdown,
				},
				false,
			);
			patchResearchState({
				phase: 'review',
				draft: { ...state.draft, fullMarkdown },
				lastSaved: saved,
				lastSaveUndoKind: 'trash',
				isDraftDirty: false,
			});
			new Notice(t('deepResearch.save.savedNotice', { path: saved.filePath }));
			await this.deps.persistCurrentSession(runId);
		} catch (err) {
			if (this.deps.isDestroyed() || runId !== this.deps.getRunId()) return;
			const msg = normalizeError(err).message;
			debugLogger.logError('research', normalizeError(err));
			patchResearchState({ phase: 'review', errorMessage: msg });
			new Notice(msg);
		}
	}

	/** 저장된 보고서에 대한 MOC 역링크 대상 추가 (Pro 전용) */
	public addMocTarget(target: VaultBacklinkTarget): void {
		if (!canUseProFeature('deep-research')) {
			requestProUpgrade(this.deps.app, {
				focusFeature: 'deep-research',
				reasonMessage: t('deepResearch.pro.mocLocked'),
			});
			return;
		}
		const prev = getResearchState().mocTargets;
		if (prev.some((tItem) => tItem.path === target.path)) return;
		patchResearchState({ mocTargets: [...prev, target], mocApplyStatus: null });
	}

	public removeMocTarget(path: string): void {
		patchResearchState({
			mocTargets: getResearchState().mocTargets.filter((item) => item.path !== path),
		});
	}

	/** MOC 역링크 일괄 반영 (승인 모달 포함, Pro 전용) */
	public async applyMocBacklinks(): Promise<void> {
		if (!canUseProFeature('deep-research')) {
			requestProUpgrade(this.deps.app, {
				focusFeature: 'deep-research',
				reasonMessage: t('deepResearch.pro.mocLocked'),
			});
			return;
		}
		const state = getResearchState();
		if (!state.lastSaved || state.mocTargets.length === 0 || state.isApplyingMoc) return;
		const runId = this.deps.getRunId();
		const sessionId = state.sessionId;
		patchResearchState({ isApplyingMoc: true, mocApplyStatus: null });
		try {
			const result = await applyMocBacklinksWithApproval(
				this.deps.app,
				state.mocTargets,
				state.lastSaved.basename,
			);
			if (
				this.deps.isDestroyed() ||
				runId !== this.deps.getRunId() ||
				getResearchState().sessionId !== sessionId
			) {
				return;
			}
			patchResearchState({
				isApplyingMoc: false,
				mocApplyStatus: t('deepResearch.save.mocApplyStatus', {
					applied: result.applied.length,
					skipped: result.skipped.length,
					rejected: result.rejected.length,
				}),
			});
		} catch (err) {
			if (
				this.deps.isDestroyed() ||
				runId !== this.deps.getRunId() ||
				getResearchState().sessionId !== sessionId
			) {
				return;
			}
			patchResearchState({ isApplyingMoc: false, mocApplyStatus: normalizeError(err).message });
		}
	}

	/** 저장된 노트를 첨부해 채팅 패널을 엽니다. */
	public async askReportInChat(): Promise<void> {
		const saved = getResearchState().lastSaved;
		if (!saved) return;
		const file = this.deps.app.vault.getAbstractFileByPath(saved.filePath);
		if (!(file instanceof TFile)) {
			new Notice(t('deepResearch.errors.savedFileMissing', { path: saved.filePath }));
			return;
		}
		activeSidebarTab.set('chat');
		addPendingAttachment({ type: 'file', path: file.path, name: file.name });
		await activateView(this.deps.app.workspace, CHAT_VIEW_TYPE);
	}

	/** 직전 저장 되돌리기 (업데이트인 경우 이전 본문 복원, 새 저장인 경우 휴지통 이동) */
	public async undoLastSave(): Promise<void> {
		const state = getResearchState();
		const saved = state.lastSaved;
		if (!saved || state.phase === 'saving' || state.isUndoingSave) return;

		const undoAction = this.lastSaveUndoAction;
		if (
			!undoAction ||
			undoAction.sessionId !== state.sessionId ||
			undoAction.filePath !== saved.filePath
		) {
			this.setLastSaveUndoAction(null);
			return;
		}

		const runId = this.deps.getRunId();
		const sessionId = state.sessionId;
		patchResearchState({ isUndoingSave: true });

		try {
			const checkStatus = await checkResearchNoteUnmodified(
				this.deps.app,
				saved.filePath,
				undoAction.writtenContent,
			);
			if (
				this.deps.isDestroyed() ||
				runId !== this.deps.getRunId() ||
				getResearchState().sessionId !== sessionId
			) {
				return;
			}
			if (checkStatus === 'missing') {
				this.setLastSaveUndoAction(null);
				new Notice(t('deepResearch.errors.savedFileMissing', { path: saved.filePath }));
				return;
			}
			if (checkStatus === 'modified') {
				this.setLastSaveUndoAction(null);
				new Notice(t('deepResearch.save.undoBlockedModifiedNotice'));
				return;
			}

			if (undoAction.type === 'restore') {
				const restored = await restoreResearchNoteContent(
					this.deps.app,
					saved.filePath,
					undoAction.previousContent,
				);
				if (
					this.deps.isDestroyed() ||
					runId !== this.deps.getRunId() ||
					getResearchState().sessionId !== sessionId
				) {
					return;
				}
				this.setLastSaveUndoAction(null);
				if (restored) {
					// 복원 직후 재업데이트 시 거짓 외부 수정 경고가 뜨지 않도록 복원된 본문의 해시로 갱신
					patchResearchState({
						lastSaved: {
							...saved,
							contentHash: computeResearchContentHash(undoAction.previousContent),
						},
						isDraftDirty: true,
						mocApplyStatus: null,
					});
					new Notice(t('deepResearch.save.restoredPrevNotice'));
					await this.deps.persistCurrentSession(runId);
				} else {
					new Notice(t('deepResearch.errors.savedFileMissing', { path: saved.filePath }));
				}
				return;
			}

			if (undoAction.type === 'trash') {
				const ok = await undoSavedResearchNote(this.deps.app, saved);
				if (
					this.deps.isDestroyed() ||
					runId !== this.deps.getRunId() ||
					getResearchState().sessionId !== sessionId
				) {
					return;
				}
				this.setLastSaveUndoAction(null);
				if (ok) {
					patchResearchState({ lastSaved: null, mocApplyStatus: null });
					new Notice(t('deepResearch.save.undoneNotice'));
					await this.deps.persistCurrentSession(runId);
				} else {
					new Notice(t('deepResearch.errors.savedFileMissing', { path: saved.filePath }));
				}
			}
		} catch (err) {
			if (
				this.deps.isDestroyed() ||
				runId !== this.deps.getRunId() ||
				getResearchState().sessionId !== sessionId
			) {
				return;
			}
			const errObj = normalizeError(err);
			debugLogger.logError('research', errObj);
			new Notice(errObj.message);
		} finally {
			if (
				!this.deps.isDestroyed() &&
				runId === this.deps.getRunId() &&
				getResearchState().sessionId === sessionId
			) {
				patchResearchState({ isUndoingSave: false });
			}
		}
	}
}

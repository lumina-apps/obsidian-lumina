/**
 * voiceStudioDraftService.ts
 *
 * Voice Studio 초안(draft) 저장·폐기, 덮어쓰기 확인 및 대상 경로/제목 해석 서비스.
 */

import { Notice, TFile } from 'obsidian';
import type LuminaPlugin from '../../main';
import { canUseFeature } from '../../core/store/entitlementStore';
import { getVoiceState, patchVoiceState } from '../../core/store/voiceStore';
import { debugLogger } from '../../shared/debugLogger';
import { t } from '../../shared/locales/helpers';
import type { VoiceStudioDraft } from '../../shared/types/voice.types';
import { normalizeError } from '../../shared/utils/errorUtils';
import { confirmWithModal } from '../../shared/utils/modal';
import {
	openOrFocusMarkdownFile,
	revealLeafOnMobile,
} from '../../shared/utils/workspaceNavUtils';
import { clearBackupSession } from './audio/audioRecoveryStore';
import {
	buildVoiceDraftPreviewMarkdown,
	formatDateStampForFile,
	saveAudioToVault,
	writeVoiceResultToNote,
} from './voiceNoteWriter';
import {
	getVoicePreferences,
	isVoiceCustomTemplatePath,
	resolveVoiceStudioDraftTitle,
	resolveVoiceStudioExistingTargetPath,
} from './voicePreferences';

/** VoiceStudioDraftService 의존성 콜백 */
export interface VoiceStudioDraftServiceDeps {
	isDestroyed: () => boolean;
	resetSessionToIdle: (options?: {
		clearDraft?: boolean;
		clearReview?: boolean;
		clearStudioMemo?: boolean;
		clearStudioNoteTitle?: boolean;
		clearRecoverable?: boolean;
		clearHints?: boolean;
		clearError?: boolean;
	}) => void;
}

/** 스튜디오 초안 수명주기 및 저장 서비스 */
export class VoiceStudioDraftService {
	private readonly plugin: LuminaPlugin;
	private readonly deps: VoiceStudioDraftServiceDeps;
	private isSavingDraft = false;

	constructor(plugin: LuminaPlugin, deps: VoiceStudioDraftServiceDeps) {
		this.plugin = plugin;
		this.deps = deps;
	}

	/**
	 * 주어진 마크다운 파일 경로가 현재 설정된 커스텀 음성 템플릿 파일과 동일한지 판별합니다.
	 */
	isCustomTemplateFilePath(path: string | null | undefined): boolean {
		return isVoiceCustomTemplatePath(
			path,
			getVoicePreferences(this.plugin.settings).customTemplatePath,
		);
	}

	/**
	 * 스튜디오에 아직 저장하지 않은 초안이 존재하는지 반환합니다 (오류 복귀 전 상태 포함).
	 */
	hasUnsavedStudioDraft(): boolean {
		return getVoiceState().draft !== null;
	}

	/**
	 * 스튜디오 existing-note 저장 모드에서 사용할 대상 노트 경로를 조회합니다 (커스텀 템플릿 자동 폴백 제외).
	 */
	resolveStudioExistingTargetPath(): string | null {
		return resolveVoiceStudioExistingTargetPath(
			getVoiceState(),
			getVoicePreferences(this.plugin.settings).customTemplatePath,
		);
	}

	/**
	 * 스튜디오 existing-note 저장 모드에서 유효한 대상 마크다운 파일이 선택되어 있는지 반환합니다.
	 */
	hasValidStudioExistingTarget(): boolean {
		const candidatePath = this.resolveStudioExistingTargetPath();
		if (!candidatePath) return false;
		return this.plugin.app.vault.getAbstractFileByPath(candidatePath) instanceof TFile;
	}

	/**
	 * 미저장 초안을 덮어쓸지 확인 모달을 띄우고, 기본값에서는 승인 시 기존 백업을 정리합니다.
	 */
	async confirmOverwriteUnsavedDraft(options?: { clearBackup?: boolean }): Promise<boolean> {
		const confirmed = await confirmWithModal(
			this.plugin.app,
			t('voiceNote.studio.overwriteDraftTitle'),
			t('voiceNote.studio.overwriteDraftMessage'),
		);
		if (!confirmed || this.deps.isDestroyed()) return false;
		if (options?.clearBackup !== false) {
			await clearBackupSession();
		}
		return true;
	}

	/**
	 * 스튜디오 초안 모드의 저장 대상 설정에서 템플릿 `{{title}}` 및 문맥 제목을 계산합니다.
	 */
	resolveStudioDraftTitle(): string | undefined {
		return resolveVoiceStudioDraftTitle(
			this.plugin.app,
			getVoiceState(),
			getVoicePreferences(this.plugin.settings).customTemplatePath,
		);
	}

	/**
	 * 스튜디오 초안(`voiceStore.draft`)을 사용자가 선택한 저장 대상에 실제 기록합니다.
	 * 저장 시점에만 지연된 오디오 Blob을 볼트에 쓰고, 완료 시 IndexedDB 복구 백업을 정리합니다.
	 */
	async saveStudioDraft(): Promise<boolean> {
		if (this.isSavingDraft || !canUseFeature('voice-note') || this.deps.isDestroyed()) {
			return false;
		}
		const state = getVoiceState();
		const draft = state.draft;
		if (!draft) return false;

		const prefs = getVoicePreferences(this.plugin.settings);
		let targetFile: TFile | null = null;
		if (state.studioSaveMode === 'existing-note') {
			const candidatePath = this.resolveStudioExistingTargetPath();
			const abs = candidatePath
				? this.plugin.app.vault.getAbstractFileByPath(candidatePath)
				: null;
			if (!(abs instanceof TFile)) {
				new Notice(t('voiceNote.studio.selectExistingNoteNotice'));
				return false;
			}
			targetFile = abs;
		}

		this.isSavingDraft = true;
		try {
			let audioVaultPath = draft.existingAudioVaultPath;
			if (
				!audioVaultPath &&
				draft.pendingAudioBlob &&
				prefs.audioStorageMode === 'vault' &&
				draft.pendingAudioBlob.size > 0
			) {
				const fallbackName =
					draft.pendingAudioFilename || `recording_${formatDateStampForFile(new Date())}.webm`;
				audioVaultPath = await saveAudioToVault(
					this.plugin.app,
					draft.pendingAudioBlob,
					fallbackName,
					prefs.audioFolder,
				);
				// 후속 노트 쓰기가 실패해도 오디오 중복 저장을 막기 위해 초안에 즉시 반영
				patchVoiceState({
					draft: {
						...draft,
						existingAudioVaultPath: audioVaultPath,
						pendingAudioBlob: null,
						pendingAudioFilename: null,
					},
				});
			}

			// 초안 검토 중 사용자가 새 노트 제목을 수정한 경우 프론트매터 title을 저장 직전 동기화
			const trimmedNoteTitle = state.studioNoteTitle.trim();
			const draftForSave: VoiceStudioDraft =
				state.studioSaveMode === 'new-note' &&
				trimmedNoteTitle &&
				draft.frontmatter &&
				typeof draft.frontmatter.title === 'string'
					? {
							...draft,
							frontmatter: {
								...draft.frontmatter,
								title: trimmedNoteTitle,
							},
						}
					: draft;

			const finalMarkdown = buildVoiceDraftPreviewMarkdown(
				draftForSave,
				state.studioSaveMode,
				prefs.includeRawTranscript,
				audioVaultPath,
			);

			const writeResult = await writeVoiceResultToNote({
				app: this.plugin.app,
				markdown: finalMarkdown,
				targetEditor: null,
				targetFile: state.studioSaveMode === 'existing-note' ? targetFile : null,
				liveInsertStart: null,
				liveInsertEnd: null,
				outputTarget: state.studioSaveMode === 'daily-note' ? 'daily-note' : 'auto',
				dailyNoteHeading: prefs.dailyNoteHeading,
				noteFolder: state.studioSaveMode === 'new-note' || !targetFile ? prefs.noteFolder : undefined,
				noteTitle: state.studioSaveMode === 'new-note' ? state.studioNoteTitle : undefined,
				openInNewTab: true,
			});

			// 기존 노트/데일리노트에 저장한 경우 이미 열린 탭이 있으면 재사용하고, 없으면 새 탭으로 열기
			if (state.studioSaveMode !== 'new-note' && writeResult.targetFilePath) {
				new Notice(
					t('voiceNote.studio.appendedNoteBanner', { path: writeResult.targetFilePath }),
				);
				const savedFile = this.plugin.app.vault.getAbstractFileByPath(writeResult.targetFilePath);
				if (savedFile instanceof TFile) {
					const openedLeaf = await openOrFocusMarkdownFile(this.plugin.app, savedFile, {
						openInNewTab: true,
						skipMobileReveal: true,
					});
					await revealLeafOnMobile(this.plugin.app.workspace, openedLeaf);
				}
			}

			await clearBackupSession();
			this.deps.resetSessionToIdle({
				clearDraft: true,
				clearReview: true,
				clearStudioMemo: true,
				clearStudioNoteTitle: true,
				clearRecoverable: true,
				clearHints: true,
				clearError: true,
			});
			if (writeResult.targetFilePath) {
				patchVoiceState({
					lastSavedNote: {
						filePath: writeResult.targetFilePath,
						saveMode: state.studioSaveMode,
						savedAt: Date.now(),
					},
				});
			}
			return true;
		} catch (err: unknown) {
			const normalized = normalizeError(err, String(err));
			debugLogger.logError('voice', normalized);
			new Notice(t('voiceNote.notices.transcribeFailed', { error: normalized.message }), 6000);
			return false;
		} finally {
			this.isSavingDraft = false;
		}
	}

	/**
	 * 스튜디오 초안을 폐기하고 복구 백업을 정리합니다.
	 * 이미 볼트에 존재하는 오디오 파일(`existingAudioVaultPath`)은 삭제하지 않습니다.
	 */
	async discardStudioDraft(): Promise<void> {
		await clearBackupSession();
		this.deps.resetSessionToIdle({
			clearDraft: true,
			clearReview: true,
			clearStudioMemo: true,
			clearStudioNoteTitle: true,
			clearRecoverable: true,
			clearHints: true,
			clearError: true,
		});
	}

	/**
	 * 내부 상태 플래그 초기화.
	 */
	reset(): void {
		this.isSavingDraft = false;
	}
}

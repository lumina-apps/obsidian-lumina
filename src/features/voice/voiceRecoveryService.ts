/**
 * voiceRecoveryService — 비정상 종료로 남은 미완료 녹음 백업 복구·대기 저장·폐기 서비스
 */

import { Editor, MarkdownView, Notice, TFile } from 'obsidian';
import type LuminaPlugin from '../../main';
import { canUseFeature, canUseProFeature } from '../../core/store/entitlementStore';
import { getVoiceState, patchVoiceState } from '../../core/store/voiceStore';
import { debugLogger } from '../../shared/debugLogger';
import { t } from '../../shared/locales/helpers';
import type {
	TranscriptSegment,
	VoiceSessionMode,
	VoiceTemplateId,
} from '../../shared/types/voice.types';
import { normalizeError } from '../../shared/utils/errorUtils';
import { clearBackupSession, loadBackupSession } from './audio/audioRecoveryStore';
import { extensionForMimeType } from './audio/audioRecorder';
import { patchWebmDuration } from './audio/webmDurationFix';
import { formatDateStampForFile } from './voiceNoteWriter';
import { getVoicePreferences, resolveEffectiveVoiceTemplate } from './voicePreferences';

/** 미완료 녹음 복구 작업에 필요한 컨텍스트 */
export interface VoiceRecoveryContext {
	plugin: LuminaPlugin;
	isDestroyed: () => boolean;
	setTargetContext: (file: TFile | null, editor: Editor | null) => void;
	ensureOverlayMounted: () => void;
	unmountOverlayIfIdle: () => void;
	setAbortController: (ac: AbortController) => void;
	checkFreeAudioDurationAllowed: (blob: Blob, knownDurationSec?: number) => Promise<boolean>;
	runTranscriptionAndFormattingPipeline: (params: {
		blob: Blob;
		filename: string;
		templateId: VoiceTemplateId;
		userMemoDiff: string;
		precomputedSegments: TranscriptSegment[];
		existingAudioVaultPath: string | null;
		sessionMode?: VoiceSessionMode;
	}) => Promise<boolean>;
	saveDeferredVoiceNote: (
		blob: Blob,
		filename: string,
		templateId: VoiceTemplateId,
		audioFolder: string,
		sessionMode?: VoiceSessionMode,
	) => Promise<void>;
	/** 매니저 내부 활성 세션 모드를 quick-insert로 초기화하는 선택적 콜백 */
	resetSessionMode?: () => void;
	/** 미저장 스튜디오 초안을 덮어쓸지 사용자에게 확인하는 선택적 콜백 (백업은 유지해야 함) */
	confirmOverwriteUnsavedDraft?: () => Promise<boolean>;
	/** 스튜디오 existing-note 저장 모드에서 유효한 대상 노트가 선택되어 있는지 검사하는 선택적 콜백 */
	hasValidStudioExistingTarget?: () => boolean;
}

/** 백업에 기록된 노트 경로를 조회해 대상 파일과 활성 에디터를 복원합니다. */
function resolveBackupTarget(
	plugin: LuminaPlugin,
	targetFilePath: string | null,
): { targetFile: TFile | null; targetEditor: Editor | null } {
	let targetFile: TFile | null = null;
	if (targetFilePath) {
		const abs = plugin.app.vault.getAbstractFileByPath(targetFilePath);
		targetFile = abs instanceof TFile ? abs : null;
	}
	const view = plugin.app.workspace.getActiveViewOfType(MarkdownView);
	const targetEditor =
		view && targetFile && view.file?.path === targetFile.path ? view.editor : null;
	return { targetFile, targetEditor };
}

/**
 * 비정상 종료로 남은 미완료 녹음 백업을 복구해 노트로 변환합니다.
 */
export async function recoverUnfinishedVoiceSession(
	ctx: VoiceRecoveryContext,
	options?: { sessionMode?: VoiceSessionMode },
): Promise<void> {
	if (!canUseFeature('voice-note') || ctx.isDestroyed()) return;
	const { status } = getVoiceState();
	if (
		status === 'recording' ||
		status === 'paused' ||
		status === 'transcribing' ||
		status === 'processing'
	) {
		return;
	}
	const backup = await loadBackupSession();
	if (!backup) {
		patchVoiceState({ hasRecoverableSession: false });
		ctx.unmountOverlayIfIdle();
		return;
	}

	if (getVoiceState().draft !== null && ctx.confirmOverwriteUnsavedDraft) {
		const confirmed = await ctx.confirmOverwriteUnsavedDraft();
		if (!confirmed || ctx.isDestroyed()) return;
		patchVoiceState({ draft: null, reviewResult: null });
	}

	const sessionMode: VoiceSessionMode = options?.sessionMode ?? 'quick-insert';
	const rawBlob = new Blob(backup.chunks, { type: backup.mimeType });
	const fullBlob =
		backup.elapsedSec > 0 ? await patchWebmDuration(rawBlob, backup.elapsedSec * 1000) : rawBlob;
	const allowed = await ctx.checkFreeAudioDurationAllowed(fullBlob, backup.elapsedSec);
	if (!allowed) return;

	const ext = extensionForMimeType(backup.mimeType);
	const filename = `recovered_${formatDateStampForFile(new Date(backup.updatedAt))}.${ext}`;

	if (sessionMode === 'studio-draft') {
		ctx.setTargetContext(null, null);
		patchVoiceState({
			quickInsertTargetPath: null,
			quickInsertOutputTarget: 'auto',
		});
	} else {
		const { targetFile, targetEditor } = resolveBackupTarget(ctx.plugin, backup.targetFilePath);
		ctx.setTargetContext(targetFile, targetEditor);
		patchVoiceState({
			quickInsertTargetPath: targetFile?.path ?? null,
			quickInsertOutputTarget: 'auto',
		});
	}

	ctx.ensureOverlayMounted();
	ctx.setAbortController(new AbortController());

	const succeeded = await ctx.runTranscriptionAndFormattingPipeline({
		blob: fullBlob,
		filename,
		templateId: resolveEffectiveVoiceTemplate(backup.templateId, canUseProFeature('voice-note')),
		userMemoDiff: '',
		precomputedSegments: [],
		existingAudioVaultPath: null,
		sessionMode,
	});

	if (succeeded) {
		if (sessionMode === 'studio-draft') {
			// 스튜디오 초안 모드에서는 사용자가 최종 저장/폐기를 확정할 때까지 복구 백업 유지
			new Notice(t('voiceNote.notices.recoveredSuccess'));
			return;
		}
		await clearBackupSession();
		patchVoiceState({ hasRecoverableSession: false });
		new Notice(t('voiceNote.notices.recoveredSuccess'));
	}
}

/**
 * 미완료 녹음 백업을 STT API 호출 없이 원본 오디오 + 대기 마커 노트로 볼트에 저장합니다.
 * (429 한도 초과·네트워크 오류 시 녹음 손실 없이 보관 후 나중에 변환할 수 있도록 지원)
 */
export async function saveUnfinishedVoiceSessionOnly(
	ctx: VoiceRecoveryContext,
	options?: { sessionMode?: VoiceSessionMode },
): Promise<void> {
	if (!canUseFeature('voice-note') || ctx.isDestroyed()) return;
	const { status } = getVoiceState();
	if (
		status === 'recording' ||
		status === 'paused' ||
		status === 'transcribing' ||
		status === 'processing'
	) {
		return;
	}
	const backup = await loadBackupSession();
	if (!backup) {
		patchVoiceState({ hasRecoverableSession: false });
		ctx.unmountOverlayIfIdle();
		return;
	}

	const sessionMode: VoiceSessionMode = options?.sessionMode ?? 'quick-insert';
	if (
		sessionMode === 'studio-draft' &&
		getVoiceState().studioSaveMode === 'existing-note' &&
		ctx.hasValidStudioExistingTarget &&
		!ctx.hasValidStudioExistingTarget()
	) {
		new Notice(t('voiceNote.studio.selectExistingNoteNotice'));
		return;
	}

	if (getVoiceState().draft !== null && ctx.confirmOverwriteUnsavedDraft) {
		const confirmed = await ctx.confirmOverwriteUnsavedDraft();
		if (!confirmed || ctx.isDestroyed()) return;
	}

	try {
		const rawBlob = new Blob(backup.chunks, { type: backup.mimeType });
		const fullBlob =
			backup.elapsedSec > 0
				? await patchWebmDuration(rawBlob, backup.elapsedSec * 1000)
				: rawBlob;
		const ext = extensionForMimeType(backup.mimeType);
		const filename = `recovered_${formatDateStampForFile(new Date(backup.updatedAt))}.${ext}`;
		const prefs = getVoicePreferences(ctx.plugin.settings);

		if (sessionMode === 'studio-draft') {
			ctx.setTargetContext(null, null);
		} else {
			const { targetFile, targetEditor } = resolveBackupTarget(ctx.plugin, backup.targetFilePath);
			ctx.setTargetContext(targetFile, targetEditor);
		}

		const templateId = resolveEffectiveVoiceTemplate(
			backup.templateId,
			canUseProFeature('voice-note'),
		);
		await ctx.saveDeferredVoiceNote(
			fullBlob,
			filename,
			templateId,
			prefs.audioFolder,
			sessionMode,
		);
		await clearBackupSession();
		ctx.resetSessionMode?.();
		patchVoiceState({
			status: 'idle',
			sessionMode: 'quick-insert',
			draft: null,
			reviewResult: null,
			studioMemo: '',
			...(sessionMode === 'studio-draft' ? { studioNoteTitle: '' } : {}),
			quickInsertTargetPath: null,
			quickInsertOutputTarget: 'auto',
			hasRecoverableSession: false,
			stoppedByFreeLimit: false,
			wikiLinkHintDismissed: false,
			errorMessage: null,
		});
		ctx.unmountOverlayIfIdle();
	} catch (err: unknown) {
		const normalized = normalizeError(err);
		debugLogger.logError('voice', normalized);
		new Notice(t('voiceNote.notices.transcribeFailed', { error: normalized.message }));
	}
}

/**
 * 미완료 백업 세션을 폐기하고 UI 상태를 정리합니다.
 */
export async function discardUnfinishedVoiceSession(
	unmountOverlayIfIdle: () => void,
): Promise<void> {
	await clearBackupSession();
	patchVoiceState({ hasRecoverableSession: false });
	unmountOverlayIfIdle();
}

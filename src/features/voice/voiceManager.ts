/**
 * voiceManager.ts
 *
 * AI Voice-to-Note 도메인 전체 오케스트레이터 매니저.
 * - 권한(canUseFeature('voice-note')) 활성 시에만 main.ts에서 지연 로드됨
 * - 실시간 녹음(플로팅 위젯), 파일 업로드 변환, 대용량 분할, LLM 정리,
 *   원클릭 재정리/되돌리기, 타임스탬프 오디오 싱크 재생, 미완료 녹음 복구 담당
 */

import { Editor, MarkdownView, Notice, Platform, TFile } from 'obsidian';
import type LuminaPlugin from '../../main';
import {
	canUseFeature,
	canUseProFeature,
	FREE_MAX_VOICE_DURATION_SEC,
} from '../../core/store/entitlementStore';
import {
	notifyProFeatureLocked,
	openProUpgradeModal,
	requestProUpgrade,
} from '../../shared/utils/proUpgradeModal';
import {
	appendLiveSegment,
	getVoiceState,
	patchVoiceState,
	resetVoiceStore,
} from '../../core/store/voiceStore';
import { debugLogger } from '../../shared/debugLogger';
import { t } from '../../shared/locales/helpers';
import type {
	PendingVoiceItem,
	TranscriptSegment,
	VoiceEditorPosition,
	VoiceReviewResult,
	VoiceTemplateId,
} from '../../shared/types/voice.types';
import { normalizeError } from '../../shared/utils/errorUtils';
import {
	clearBackupSession,
	hasBackupSession,
	loadBackupSession,
	saveBackupSession,
} from './audio/audioRecoveryStore';
import { extensionForMimeType, VoiceAudioRecorder } from './audio/audioRecorder';
import {
	processAllPendingVoiceItems,
	processPendingVoiceItem,
	saveDeferredVoiceNote,
	type PendingVoiceProcessorContext,
} from './deferred/pendingVoiceProcessor';
import { PendingVoiceScanner } from './deferred/pendingVoiceScanner';
import { assembleVoiceNoteMarkdown, extractUserMemoDiff } from './llm/voicePrompts';
import { processTranscriptToNote } from './llm/voiceNoteProcessor';
import { resolveSttEngine } from './stt/sttResolver';
import type { ISttEngine } from './stt/sttTypes';
import {
	formatDateStampForFile,
	mimeFromAudioExtension,
	replaceInsertedVoiceOutput,
	replaceMarkdownBlockPreservingEol,
	undoVoiceReviewOutput,
	writeVoiceResultToNote,
} from './voiceNoteWriter';
import { VoiceOverlayController } from './voiceOverlayController';
import {
	checkFreeAudioDurationAllowed,
	shouldUseDeferredCapture,
	transcribeAndFormatAudio,
} from './voicePipelineService';
import { getVoicePreferences } from './voicePreferences';

export { replaceMarkdownBlockPreservingEol };

/**
 * Voice-to-Note 전체 세션 및 UI 라이프사이클 매니저
 */
export class VoiceNoteManager {
	private plugin: LuminaPlugin;
	private recorder: VoiceAudioRecorder | null = null;
	private activeSttEngine: ISttEngine | null = null;
	private abortController: AbortController | null = null;
	private liveQueuePromise: Promise<void> = Promise.resolve();

	// 녹음 세션 컨텍스트 스냅샷
	private targetFile: TFile | null = null;
	private targetEditor: Editor | null = null;
	private initialNoteContent = '';
	private liveInsertStart: VoiceEditorPosition | null = null;
	private liveInsertEnd: VoiceEditorPosition | null = null;

	// 오버레이 및 DOM 컨트롤러
	private overlayController: VoiceOverlayController;

	private isDestroyed = false;
	private autoStoppingOnLimit = false;
	private captionsEnabled = false;
	private isDeferredCaptureSession = false;
	private pendingScanner: PendingVoiceScanner | null = null;
	private isProcessingPending = false;

	constructor(plugin: LuminaPlugin) {
		this.plugin = plugin;
		this.overlayController = new VoiceOverlayController(
			plugin.app,
			this,
			() => this.isDestroyed,
		);
	}

	/**
	 * 매니저 초기화: 타임스탬프 싱크 리스너 등록, 마크다운 뷰 헤더 버튼 주입 및 미완료 녹음 백업 확인
	 */
	async init(): Promise<void> {
		if (this.isDestroyed || !canUseFeature('voice-note')) return;

		this.overlayController.init();

		const recoverable = await hasBackupSession();
		if (this.isDestroyed || !canUseFeature('voice-note')) return;

		if (recoverable) {
			patchVoiceState({ hasRecoverableSession: true });
			this.ensureOverlayMounted();
		}

		// 데스크톱 환경에서는 모바일에서 동기화된 대기 음성 노트를 자동 감지
		if (!Platform.isMobile && !this.pendingScanner) {
			this.pendingScanner = new PendingVoiceScanner(this.plugin.app, (items) => {
				if (this.isDestroyed) return;
				patchVoiceState({ pendingItems: items });
				const state = getVoiceState();
				if (items.length > 0 && !state.pendingBannerDismissed) {
					this.ensureOverlayMounted();
				} else if (items.length === 0) {
					this.unmountOverlayIfIdle();
				}
			});
			void this.pendingScanner.start();
		}
	}

	/**
	 * 열린 모든 마크다운 노트의 우측 상단 헤더 액션 바에 마이크 버튼을 중복 없이 주입합니다.
	 */
	syncMarkdownViewActions(): void {
		this.overlayController.syncMarkdownViewActions();
	}

	/**
	 * 녹음 상태를 토글합니다 (대기/오류/검토 중이면 시작, 녹음/일시정지 중이면 완료 및 정리).
	 */
	async toggleRecording(): Promise<void> {
		if (!canUseFeature('voice-note')) return;
		const { status } = getVoiceState();
		if (status === 'recording' || status === 'paused') {
			await this.stopAndProcess();
			return;
		}
		if (status === 'transcribing' || status === 'processing') {
			return;
		}
		await this.startRecording();
	}

	/**
	 * 실시간 마이크 녹음을 시작합니다.
	 */
	async startRecording(): Promise<void> {
		if (!canUseFeature('voice-note') || this.isDestroyed) return;
		const current = getVoiceState().status;
		if (current === 'recording' || current === 'paused' || current === 'transcribing' || current === 'processing') {
			return;
		}

		const prefs = getVoicePreferences(this.plugin.settings);
		const deferred = this.shouldUseDeferredCapture(prefs);

		const view = this.plugin.app.workspace.getActiveViewOfType(MarkdownView);
		this.targetFile = view?.file ?? this.plugin.app.workspace.getActiveFile() ?? null;
		this.targetEditor = view?.editor ?? null;
		this.initialNoteContent = this.targetEditor
			? this.targetEditor.getValue()
			: this.targetFile
				? await this.plugin.app.vault.read(this.targetFile)
				: '';

		const isProVoice = canUseProFeature('voice-note');
		this.autoStoppingOnLimit = false;
		this.captionsEnabled = false;
		this.isDeferredCaptureSession = deferred;
		this.liveInsertStart = this.targetEditor ? this.targetEditor.getCursor() : null;
		this.liveInsertEnd = this.liveInsertStart ? { ...this.liveInsertStart } : null;
		this.liveQueuePromise = Promise.resolve();

		patchVoiceState({
			status: 'recording',
			elapsedSec: 0,
			audioLevel: 0,
			templateId: isProVoice ? prefs.defaultTemplate : 'verbatim',
			recordMode: prefs.recordMode,
			liveSegments: [],
			progressStep: 0,
			progressDetail: '',
			errorMessage: null,
			reviewResult: null,
			isDeferredCapture: deferred,
			stoppedByFreeLimit: false,
		});

		this.ensureOverlayMounted();
		this.abortController = new AbortController();

		const recorder = new VoiceAudioRecorder({
			onLevel: (audioLevel) => {
				patchVoiceState({ audioLevel });
			},
			onElapsed: (elapsedSec) => {
				patchVoiceState({ elapsedSec });
				if (
					!canUseProFeature('voice-note') &&
					elapsedSec >= FREE_MAX_VOICE_DURATION_SEC &&
					!this.autoStoppingOnLimit
				) {
					this.autoStoppingOnLimit = true;
					patchVoiceState({ stoppedByFreeLimit: true });
					notifyProFeatureLocked(
						this.plugin.app,
						'voice-note',
						t('voiceNote.proMaxDurationReachedNotice'),
						{
							durationMs: 8000,
							emphasized: true,
							reasonMessage: t('voiceNote.proLimitReviewHint'),
						},
					);
					void this.stopAndProcess();
				}
			},
			onBackupTick: (chunks, mimeType, elapsedSec) => {
				void saveBackupSession({
					chunks,
					mimeType,
					elapsedSec,
					targetFilePath: this.targetFile?.path ?? null,
					templateId: getVoiceState().templateId,
				});
			},
			onSpeechChunk: (chunk) => {
				// 지연 저장 모드이거나 모바일 기본 post-process 모드에서 자막이 꺼져 있으면 불필요한 클라우드 업로드 생략
				if (this.isDeferredCaptureSession) {
					return;
				}
				if (Platform.isMobile && prefs.recordMode === 'post-process' && !this.captionsEnabled) {
					return;
				}
				this.enqueueLiveChunkTranscription(chunk.wavBlob, chunk.offsetSec);
			},
			onInterrupted: () => {
				if (getVoiceState().status === 'recording') {
					patchVoiceState({ status: 'paused', audioLevel: 0 });
				}
			},
		});

		this.recorder = recorder;

		try {
			await recorder.start();
		} catch (err: unknown) {
			debugLogger.logError('voice', normalizeError(err, `Microphone start failed: ${err}`));
			this.recorder = null;
			const msg = t('voiceNote.notices.micPermissionDenied');
			new Notice(msg);
			patchVoiceState({
				status: 'error',
				errorMessage: msg,
				audioLevel: 0,
			});
		}
	}

	/** 녹음 일시정지 */
	pauseRecording(): void {
		if (!this.recorder || getVoiceState().status !== 'recording') return;
		this.recorder.pause();
		patchVoiceState({ status: 'paused', audioLevel: 0 });
	}

	/** 일시정지된 녹음 재개 */
	resumeRecording(): void {
		if (!this.recorder || getVoiceState().status !== 'paused') return;
		this.recorder.resume();
		patchVoiceState({ status: 'recording' });
	}

	/** 실시간 자막 패널 표시 여부를 기록해 모바일 이중 업로드를 제어합니다. */
	setCaptionsEnabled(enabled: boolean): void {
		this.captionsEnabled = enabled;
	}

	/** 녹음 중 출력 템플릿 변경 */
	setTemplateId(templateId: VoiceTemplateId): void {
		if (!canUseProFeature('voice-note') && templateId !== 'verbatim') {
			notifyProFeatureLocked(this.plugin.app, 'voice-note', t('voiceNote.proTemplateNotice'));
			return;
		}
		patchVoiceState({ templateId });
	}

	/**
	 * 녹음을 취소하고 마이크/임시 데이터를 즉시 정리합니다.
	 */
	cancelRecording(): void {
		this.autoStoppingOnLimit = false;
		this.captionsEnabled = false;
		this.isDeferredCaptureSession = false;
		this.abortController?.abort();
		this.abortController = null;
		this.recorder?.cancel();
		this.recorder = null;
		void clearBackupSession();
		patchVoiceState({
			status: 'idle',
			elapsedSec: 0,
			audioLevel: 0,
			liveSegments: [],
			errorMessage: null,
			hasRecoverableSession: false,
			isDeferredCapture: false,
			stoppedByFreeLimit: false,
		});
		this.unmountOverlayIfIdle();
	}

	/**
	 * 진행 중인 녹음을 완료하고 STT + LLM 정리 및 노트 반영을 수행합니다.
	 * 모바일 지연 캡처 세션인 경우에는 오디오를 볼트에 저장하고 대기 마커만 삽입합니다.
	 */
	async stopAndProcess(): Promise<void> {
		if (!this.recorder || !canUseFeature('voice-note')) return;

		const prefs = getVoicePreferences(this.plugin.settings);
		const templateId = canUseProFeature('voice-note') ? getVoiceState().templateId : 'verbatim';
		const isDeferred = this.isDeferredCaptureSession;
		this.isDeferredCaptureSession = false;
		const recorder = this.recorder;
		this.recorder = null;
		this.autoStoppingOnLimit = false;

		const recorded = await recorder.stop();
		await this.liveQueuePromise;

		const filename = `recording_${formatDateStampForFile(new Date())}.${recorded.extension}`;

		if (isDeferred) {
			this.liveInsertStart = null;
			this.liveInsertEnd = null;
			try {
				if (recorded.fullBlob.size === 0) {
					new Notice(t('voiceNote.notices.noAudioRecorded'));
					await clearBackupSession();
					patchVoiceState({
						status: 'idle',
						elapsedSec: 0,
						audioLevel: 0,
						isDeferredCapture: false,
						hasRecoverableSession: false,
					});
					this.unmountOverlayIfIdle();
					return;
				}

				await this.saveDeferredVoiceNote(recorded.fullBlob, filename, templateId, prefs.audioFolder);
				await clearBackupSession();
				patchVoiceState({
					status: 'idle',
					elapsedSec: 0,
					audioLevel: 0,
					isDeferredCapture: false,
					hasRecoverableSession: false,
				});
				this.unmountOverlayIfIdle();
			} catch (err: unknown) {
				patchVoiceState({ isDeferredCapture: false });
				this.handlePipelineError(err);
				if (await hasBackupSession()) {
					patchVoiceState({ hasRecoverableSession: true });
				}
			}
			return;
		}

		const currentNoteContent = this.targetEditor
			? this.targetEditor.getValue()
			: this.targetFile
				? await this.plugin.app.vault.read(this.targetFile).catch(() => '')
				: '';
		const userMemoDiff =
			prefs.recordMode === 'post-process'
				? extractUserMemoDiff(this.initialNoteContent, currentNoteContent)
				: '';

		const precomputedSegments =
			prefs.recordMode === 'live-insert' ? getVoiceState().liveSegments : [];

		const succeeded = await this.runTranscriptionAndFormattingPipeline({
			blob: recorded.fullBlob,
			filename,
			templateId,
			userMemoDiff,
			precomputedSegments,
			existingAudioVaultPath: null,
		});

		if (succeeded) {
			await clearBackupSession();
			patchVoiceState({ hasRecoverableSession: false });
		} else if (await hasBackupSession()) {
			patchVoiceState({ hasRecoverableSession: true });
		}
	}

	/**
	 * 볼트에 이미 존재하는 오디오 파일을 스마트 노트로 변환합니다.
	 */
	async transcribeVaultFile(file: TFile): Promise<void> {
		if (!canUseFeature('voice-note') || this.isDestroyed) return;
		const prefs = getVoicePreferences(this.plugin.settings);

		// 현재 열려있는 마크다운 노트가 있으면 그곳에 삽입, 없으면 새 노트 생성
		const view = this.plugin.app.workspace.getActiveViewOfType(MarkdownView);
		this.targetFile = view?.file && view.file.extension === 'md' ? view.file : null;
		this.targetEditor = view?.editor ?? null;
		this.liveInsertStart = null;
		this.liveInsertEnd = null;

		this.ensureOverlayMounted();
		this.abortController = new AbortController();

		try {
			const binary = await this.plugin.app.vault.readBinary(file);
			const blob = new Blob([binary], { type: mimeFromAudioExtension(file.extension) });
			const allowed = await this.checkFreeAudioDurationAllowed(blob);
			if (!allowed) return;

			await this.runTranscriptionAndFormattingPipeline({
				blob,
				filename: file.name,
				templateId: canUseProFeature('voice-note') ? prefs.defaultTemplate : 'verbatim',
				userMemoDiff: '',
				precomputedSegments: [],
				existingAudioVaultPath: file.path,
			});
		} catch (err: unknown) {
			this.handlePipelineError(err);
		}
	}

	/**
	 * 모바일 환경에서 즉시 STT 대신 볼트 저장 전용(데스크톱 지연 변환) 모드를 사용할지 판별합니다.
	 * - 데스크톱은 항상 false
	 * - 모바일에서 'defer-to-desktop' 설정 시 true
	 * - 모바일에서 사용 가능한 클라우드 STT 엔진이 없거나 local-whisper 선택 시 true
	 */
	private shouldUseDeferredCapture(prefs: ReturnType<typeof getVoicePreferences>): boolean {
		return shouldUseDeferredCapture(
			this.plugin.app,
			this.plugin.settings.connections.providers,
			prefs,
		);
	}

	/**
	 * 시스템 파일 선택기를 열어 로컬 오디오 파일을 업로드·변환하거나(또는 모바일 지연 저장),
	 * 볼트에 저장하고 대기 마커를 삽입합니다.
	 */
	openAudioFilePicker(): void {
		this.overlayController.openAudioFilePicker((file) => {
			void (async () => {
				const allowed = await this.checkFreeAudioDurationAllowed(file);
				if (!allowed) return;

				const latestPrefs = getVoicePreferences(this.plugin.settings);
				const view = this.plugin.app.workspace.getActiveViewOfType(MarkdownView);
				this.targetFile = view?.file && view.file.extension === 'md' ? view.file : null;
				this.targetEditor = view?.editor ?? null;
				this.liveInsertStart = null;
				this.liveInsertEnd = null;

				const templateId = canUseProFeature('voice-note') ? latestPrefs.defaultTemplate : 'verbatim';
				const uploadFilename = file.name || `upload_${formatDateStampForFile(new Date())}.m4a`;

				if (this.shouldUseDeferredCapture(latestPrefs)) {
					try {
						await this.saveDeferredVoiceNote(
							file,
							uploadFilename,
							templateId,
							latestPrefs.audioFolder,
						);
					} catch (err: unknown) {
						this.handlePipelineError(err);
					}
					return;
				}

				this.ensureOverlayMounted();
				this.abortController = new AbortController();

				await this.runTranscriptionAndFormattingPipeline({
					blob: file,
					filename: uploadFilename,
					templateId,
					userMemoDiff: '',
					precomputedSegments: [],
					existingAudioVaultPath: null,
				});
			})();
		});
	}

	/**
	 * 비정상 종료로 남은 미완료 녹음 백업을 복구해 노트로 변환합니다.
	 */
	async recoverUnfinishedSession(): Promise<void> {
		if (!canUseFeature('voice-note') || this.isDestroyed) return;
		const backup = await loadBackupSession();
		if (!backup) {
			patchVoiceState({ hasRecoverableSession: false });
			this.unmountOverlayIfIdle();
			return;
		}

		const fullBlob = new Blob(backup.chunks, { type: backup.mimeType });
		const allowed = await this.checkFreeAudioDurationAllowed(fullBlob, backup.elapsedSec);
		if (!allowed) return;

		const ext = extensionForMimeType(backup.mimeType);
		const filename = `recovered_${formatDateStampForFile(new Date(backup.updatedAt))}.${ext}`;

		if (backup.targetFilePath) {
			const abs = this.plugin.app.vault.getAbstractFileByPath(backup.targetFilePath);
			this.targetFile = abs instanceof TFile ? abs : null;
		} else {
			this.targetFile = null;
		}
		const view = this.plugin.app.workspace.getActiveViewOfType(MarkdownView);
		this.targetEditor =
			view && this.targetFile && view.file?.path === this.targetFile.path ? view.editor : null;
		this.liveInsertStart = null;
		this.liveInsertEnd = null;

		this.ensureOverlayMounted();
		this.abortController = new AbortController();

		const succeeded = await this.runTranscriptionAndFormattingPipeline({
			blob: fullBlob,
			filename,
			templateId: canUseProFeature('voice-note') ? backup.templateId : 'verbatim',
			userMemoDiff: '',
			precomputedSegments: [],
			existingAudioVaultPath: null,
		});

		if (succeeded) {
			await clearBackupSession();
			patchVoiceState({ hasRecoverableSession: false });
			new Notice(t('voiceNote.notices.recoveredSuccess'));
		}
	}

	/**
	 * 미완료 녹음 백업을 STT API 호출 없이 원본 오디오 + 대기 마커 노트로 볼트에 저장합니다.
	 * (429 한도 초과·네트워크 오류 시 녹음 손실 없이 보관 후 나중에 변환할 수 있도록 지원)
	 */
	async saveUnfinishedSessionOnly(): Promise<void> {
		if (!canUseFeature('voice-note') || this.isDestroyed) return;
		const backup = await loadBackupSession();
		if (!backup) {
			patchVoiceState({ hasRecoverableSession: false });
			this.unmountOverlayIfIdle();
			return;
		}

		try {
			const fullBlob = new Blob(backup.chunks, { type: backup.mimeType });
			const ext = extensionForMimeType(backup.mimeType);
			const filename = `recovered_${formatDateStampForFile(new Date(backup.updatedAt))}.${ext}`;
			const prefs = getVoicePreferences(this.plugin.settings);

			if (backup.targetFilePath) {
				const abs = this.plugin.app.vault.getAbstractFileByPath(backup.targetFilePath);
				this.targetFile = abs instanceof TFile ? abs : null;
			} else {
				this.targetFile = null;
			}
			const view = this.plugin.app.workspace.getActiveViewOfType(MarkdownView);
			this.targetEditor =
				view && this.targetFile && view.file?.path === this.targetFile.path ? view.editor : null;
			this.liveInsertStart = null;
			this.liveInsertEnd = null;

			const templateId = canUseProFeature('voice-note') ? backup.templateId : 'verbatim';
			await this.saveDeferredVoiceNote(fullBlob, filename, templateId, prefs.audioFolder);
			await clearBackupSession();
			patchVoiceState({
				status: 'idle',
				hasRecoverableSession: false,
				errorMessage: null,
			});
			this.unmountOverlayIfIdle();
		} catch (err: unknown) {
			const normalized = normalizeError(err);
			debugLogger.logError('voice', normalized);
			new Notice(t('voiceNote.notices.transcribeFailed', { error: normalized.message }));
		}
	}

	/** 미완료 백업 세션 폐기 */
	async discardUnfinishedSession(): Promise<void> {
		await clearBackupSession();
		patchVoiceState({ hasRecoverableSession: false });
		this.unmountOverlayIfIdle();
	}

	/**
	 * 생성 직후 검토 바에서 다른 템플릿으로 즉시 재정리합니다 (오디오 재전송 없음).
	 */
	async reprocessWithTemplate(templateId: VoiceTemplateId): Promise<void> {
		const review = getVoiceState().reviewResult;
		if (!review || !canUseFeature('voice-note')) return;
		if (!canUseProFeature('voice-note')) {
			if (templateId !== 'verbatim') {
				requestProUpgrade(this.plugin.app, {
					focusFeature: 'voice-note',
					reasonMessage: t('voiceNote.proTemplateNotice'),
				});
				return;
			}
			await this.replaceWithRawTranscriptOnly();
			return;
		}

		const prefs = getVoicePreferences(this.plugin.settings);
		this.abortController = new AbortController();

		patchVoiceState({
			status: 'processing',
			templateId,
			progressStep: 2,
			progressDetail: t('voiceNote.progress.stepFormatting'),
		});

		try {
			const targetFile = review.targetFilePath
				? this.plugin.app.vault.getAbstractFileByPath(review.targetFilePath)
				: null;
			const resolvedFile = targetFile instanceof TFile ? targetFile : null;

			const output = await processTranscriptToNote({
				plugin: this.plugin,
				prefs,
				templateId,
				rawTranscript: review.rawTranscript,
				segments: review.segments,
				targetFile: resolvedFile,
				userMemoDiff: review.userMemoSnapshot,
				signal: this.abortController.signal,
				onStage: (step) => {
					patchVoiceState({
						progressStep: step,
						progressDetail:
							step === 2
								? t('voiceNote.progress.stepLinking')
								: t('voiceNote.progress.stepFormatting'),
					});
				},
			});

			const nextMarkdown = assembleVoiceNoteMarkdown({
				formattedBody: output.formattedBody,
				segments: review.segments,
				rawTranscript: review.rawTranscript,
				audioVaultPath: review.audioVaultPath,
				includeRawTranscript: prefs.includeRawTranscript,
			});

			const nextRange = await this.replaceInsertedOutput(review, nextMarkdown);
			patchVoiceState({
				status: 'review',
				templateId,
				reviewResult: {
					...review,
					templateId,
					formattedMarkdown: nextMarkdown,
					insertedRange: nextRange ?? review.insertedRange,
				},
			});
			new Notice(t('voiceNote.review.reformattedNotice'));
		} catch (err: unknown) {
			this.handlePipelineError(err);
		}
	}

	/**
	 * 무료 5분 녹음 제한 인라인 힌트에서 Lumina Pro 안내 모달을 엽니다.
	 */
	openProUpgradeForFreeLimit(): void {
		openProUpgradeModal(this.plugin.app, {
			focusFeature: 'voice-note',
			reasonMessage: t('voiceNote.proLimitReviewHint'),
			forceModal: true,
		});
	}

	/**
	 * 검토 바의 무료 녹음 제한 인라인 힌트를 닫습니다.
	 */
	dismissFreeLimitHint(): void {
		patchVoiceState({ stoppedByFreeLimit: false });
	}

	/**
	 * 현재 검토 결과를 최종 확정하고 후처리 바를 닫습니다.
	 */
	applyReview(): void {
		patchVoiceState({ status: 'idle', reviewResult: null, stoppedByFreeLimit: false });
		new Notice(t('voiceNote.review.appliedNotice'));
		this.unmountOverlayIfIdle();
	}

	/**
	 * AI 요약 없이 원본 전사 텍스트만 남기도록 교체합니다.
	 */
	async replaceWithRawTranscriptOnly(): Promise<void> {
		const review = getVoiceState().reviewResult;
		if (!review) return;
		const rawMarkdown = assembleVoiceNoteMarkdown({
			formattedBody: review.rawTranscript,
			segments: review.segments,
			rawTranscript: review.rawTranscript,
			audioVaultPath: review.audioVaultPath,
			includeRawTranscript: false,
		});

		const nextRange = await this.replaceInsertedOutput(review, rawMarkdown);
		patchVoiceState({
			status: 'review',
			templateId: 'verbatim',
			reviewResult: {
				...review,
				templateId: 'verbatim',
				formattedMarkdown: rawMarkdown,
				insertedRange: nextRange ?? review.insertedRange,
			},
		});
	}

	/**
	 * 방금 삽입·생성한 음성 노트 결과를 완전히 되돌립니다.
	 */
	async undoReview(): Promise<void> {
		const review = getVoiceState().reviewResult;
		if (!review) return;

		await undoVoiceReviewOutput(this.plugin.app, this.targetEditor, review);

		patchVoiceState({ status: 'idle', reviewResult: null, stoppedByFreeLimit: false });
		new Notice(t('voiceNote.review.undoneNotice'));
		this.unmountOverlayIfIdle();
	}

	/** 오류 배너 닫기 */
	dismissError(): void {
		patchVoiceState({ status: 'idle', errorMessage: null });
		this.unmountOverlayIfIdle();
	}

	/** 데스크톱 동기화 대기 음성 배너 닫기 */
	dismissPendingBanner(): void {
		patchVoiceState({ pendingBannerDismissed: true });
		this.unmountOverlayIfIdle();
	}

	/**
	 * 데스크톱에서 동기화된 모든 준비 완료 대기 음성 노트를 순차 변환합니다.
	 */
	async processAllPendingItems(): Promise<void> {
		await processAllPendingVoiceItems(this.createPendingContext());
	}

	/**
	 * 단일 대기 음성 항목을 변환해 해당 마크다운 노트의 마커 위치에 제자리 반영합니다.
	 */
	async processPendingItem(
		item: PendingVoiceItem,
		options: { showReviewBar?: boolean; manageLifecycle?: boolean } = {},
	): Promise<boolean> {
		return processPendingVoiceItem(this.createPendingContext(), item, options);
	}

	/**
	 * 매니저의 모든 리소스(마이크, 네트워크 요청, 워커, DOM, 리스너)를 즉시 해제합니다.
	 */
	destroy(): void {
		this.isDestroyed = true;
		this.autoStoppingOnLimit = false;
		this.isDeferredCaptureSession = false;
		this.isProcessingPending = false;
		this.pendingScanner?.destroy();
		this.pendingScanner = null;
		this.abortController?.abort();
		this.abortController = null;
		this.recorder?.cancel();
		this.recorder = null;
		this.activeSttEngine?.destroy?.();
		this.activeSttEngine = null;

		this.overlayController.destroy();
		resetVoiceStore();
	}

	// ─── Internal Helpers ──────────────────────────────────────────────────────

	private enqueueLiveChunkTranscription(wavBlob: Blob, offsetSec: number): void {
		const prefs = getVoicePreferences(this.plugin.settings);
		const signal = this.abortController?.signal;

		this.liveQueuePromise = this.liveQueuePromise
			.then(async () => {
				if (this.isDestroyed || signal?.aborted) return;
				const engine = this.getOrCreateSttEngine(prefs);
				const vocab = canUseProFeature('voice-note') ? prefs.customVocabulary : [];
				const promptHint = [this.targetFile?.basename, ...vocab]
					.filter(Boolean)
					.join(', ');
				const res = await engine.transcribe(wavBlob, `live_${Math.floor(offsetSec)}.wav`, {
					language: prefs.language,
					promptHint,
					offsetSec,
					signal,
				});
				if (!res.text.trim() || this.isDestroyed || signal?.aborted) return;

				if (res.segments.length > 0) {
					for (const seg of res.segments) {
						appendLiveSegment(seg);
					}
				} else {
					appendLiveSegment({
						startSec: offsetSec,
						endSec: offsetSec,
						text: res.text.trim(),
					});
				}

				if (prefs.recordMode === 'live-insert' && this.targetEditor && this.liveInsertEnd) {
					const prefix =
						this.liveInsertStart &&
						(this.liveInsertEnd.line !== this.liveInsertStart.line ||
							this.liveInsertEnd.ch !== this.liveInsertStart.ch)
							? ' '
							: '';
					const insertChunk = `${prefix}${res.text.trim()}`;
					const fromPos = { ...this.liveInsertEnd };
					this.targetEditor.replaceRange(insertChunk, fromPos);
					const lines = insertChunk.split('\n');
					if (lines.length === 1) {
						this.liveInsertEnd = {
							line: fromPos.line,
							ch: fromPos.ch + lines[0].length,
						};
					} else {
						this.liveInsertEnd = {
							line: fromPos.line + lines.length - 1,
							ch: lines[lines.length - 1].length,
						};
					}
					this.targetEditor.setCursor(this.liveInsertEnd);
				}
			})
			.catch((err: unknown) => {
				if ((err as { name?: string })?.name === 'AbortError') return;
				debugLogger.logWarn('voice', `Live chunk STT skipped: ${normalizeError(err).message}`);
			});
	}

	private getOrCreateSttEngine(prefs: ReturnType<typeof getVoicePreferences>): ISttEngine {
		const resolved = resolveSttEngine(this.plugin.app, this.plugin.settings.connections.providers, prefs);
		if (
			this.activeSttEngine &&
			this.activeSttEngine.id === resolved.id &&
			this.activeSttEngine.label === resolved.label
		) {
			return this.activeSttEngine;
		}
		this.activeSttEngine?.destroy?.();
		this.activeSttEngine = resolved;
		return resolved;
	}

	private createPendingContext(): PendingVoiceProcessorContext {
		return {
			plugin: this.plugin,
			isDestroyed: () => this.isDestroyed,
			ensureOverlayMounted: () => this.ensureOverlayMounted(),
			unmountOverlayIfIdle: () => this.unmountOverlayIfIdle(),
			getPendingScanner: () => this.pendingScanner,
			getAbortController: () => this.abortController,
			setAbortController: (ac) => {
				this.abortController = ac;
			},
			getIsProcessingPending: () => this.isProcessingPending,
			setIsProcessingPending: (value) => {
				this.isProcessingPending = value;
			},
			getOrCreateSttEngine: (prefs) => this.getOrCreateSttEngine(prefs),
			setReviewTarget: (file) => {
				this.targetFile = file;
				this.targetEditor = null;
			},
			handlePipelineError: (err) => this.handlePipelineError(err),
			writeDeferredBlock: async (block) => {
				await this.writeResultToNote(block);
			},
		};
	}

	private async saveDeferredVoiceNote(
		blob: Blob,
		filename: string,
		templateId: VoiceTemplateId,
		audioFolder: string,
	): Promise<void> {
		await saveDeferredVoiceNote(this.createPendingContext(), {
			blob,
			filename,
			templateId,
			audioFolder,
		});
	}

	private async runTranscriptionAndFormattingPipeline(params: {
		blob: Blob;
		filename: string;
		templateId: VoiceTemplateId;
		userMemoDiff: string;
		precomputedSegments: TranscriptSegment[];
		existingAudioVaultPath: string | null;
	}): Promise<boolean> {
		const prefs = getVoicePreferences(this.plugin.settings);
		const signal = this.abortController?.signal;

		patchVoiceState({
			status: 'transcribing',
			audioLevel: 0,
			progressStep: 1,
			progressDetail: t('voiceNote.progress.stepTranscribing'),
		});

		try {
			const output = await transcribeAndFormatAudio({
				plugin: this.plugin,
				...params,
				targetFile: this.targetFile,
				prefs,
				signal,
				isDestroyed: () => this.isDestroyed,
				getOrCreateSttEngine: (p) => this.getOrCreateSttEngine(p),
			});

			if (!output) {
				if (signal?.aborted || this.isDestroyed) return false;
				patchVoiceState({ status: 'idle' });
				new Notice(t('voiceNote.notices.noAudioRecorded'));
				this.unmountOverlayIfIdle();
				return true;
			}

			const writeResult = await this.writeResultToNote(output.finalMarkdown);

			const reviewResult: VoiceReviewResult = {
				targetFilePath: writeResult.targetFilePath,
				rawTranscript: output.rawTranscript,
				segments: output.segments,
				formattedMarkdown: output.finalMarkdown,
				audioVaultPath: output.audioVaultPath,
				templateId: output.effectiveTemplateId,
				userMemoSnapshot: params.userMemoDiff,
				insertedRange: writeResult.insertedRange,
				createdNewFile: writeResult.createdNewFile,
			};

			patchVoiceState({
				status: 'review',
				reviewResult,
				progressStep: 0,
				progressDetail: '',
			});
			return true;
		} catch (err: unknown) {
			this.handlePipelineError(err);
			return false;
		}
	}

	private async checkFreeAudioDurationAllowed(
		blob: Blob,
		knownDurationSec?: number,
	): Promise<boolean> {
		return checkFreeAudioDurationAllowed(
			this.plugin.app,
			blob,
			() => this.unmountOverlayIfIdle(),
			knownDurationSec,
		);
	}

	private async writeResultToNote(markdown: string): Promise<{
		targetFilePath: string | null;
		insertedRange?: VoiceReviewResult['insertedRange'];
		createdNewFile: boolean;
	}> {
		const res = await writeVoiceResultToNote({
			app: this.plugin.app,
			markdown,
			targetEditor: this.targetEditor,
			targetFile: this.targetFile,
			liveInsertStart: this.liveInsertStart,
			liveInsertEnd: this.liveInsertEnd,
		});
		if (res.nextLiveInsertEnd) {
			this.liveInsertEnd = res.nextLiveInsertEnd;
		}
		return {
			targetFilePath: res.targetFilePath,
			insertedRange: res.insertedRange,
			createdNewFile: res.createdNewFile,
		};
	}

	private async replaceInsertedOutput(
		review: VoiceReviewResult,
		nextMarkdown: string,
	): Promise<VoiceReviewResult['insertedRange'] | undefined> {
		return replaceInsertedVoiceOutput(
			this.plugin.app,
			this.targetEditor,
			review,
			nextMarkdown,
		);
	}

	private handlePipelineError(err: unknown): void {
		if ((err as { name?: string })?.name === 'AbortError') {
			patchVoiceState({ status: 'idle', progressStep: 0, progressDetail: '' });
			this.unmountOverlayIfIdle();
			return;
		}
		const normalized = normalizeError(err, String(err));
		debugLogger.logError('voice', normalized);
		const msg = t('voiceNote.notices.transcribeFailed', { error: normalized.message });
		new Notice(msg, 6000);
		patchVoiceState({
			status: 'error',
			errorMessage: normalized.message,
			progressStep: 0,
			progressDetail: '',
		});
	}

	private ensureOverlayMounted(): void {
		this.overlayController.ensureOverlayMounted();
	}

	private unmountOverlayIfIdle(): void {
		this.overlayController.unmountOverlayIfIdle();
	}
}

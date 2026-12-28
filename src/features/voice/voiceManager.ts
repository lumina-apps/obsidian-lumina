/**
 * voiceManager.ts
 *
 * AI Voice-to-Note 도메인 전체 오케스트레이터 매니저.
 * - 권한(canUseFeature('voice-note')) 활성 시에만 main.ts에서 지연 로드됨
 * - 실시간 녹음(플로팅 위젯), 파일 업로드 변환, 대용량 분할, LLM 정리,
 *   원클릭 재정리/되돌리기, 타임스탬프 오디오 싱크 재생, 미완료 녹음 복구 담당
 */

import { Editor, MarkdownView, Notice, Platform, TFile, normalizePath } from 'obsidian';
import type LuminaPlugin from '../../main';
import {
	canUseFeature,
	canUseProFeature,
	FREE_MAX_VOICE_DURATION_SEC,
} from '../../core/store/entitlementStore';
import {
	notifyProFeatureLocked,
	openProUpgradeModal,
} from '../../shared/utils/proUpgradeModal';
import {
	getVoiceState,
	patchVoiceState,
	resetVoiceStore,
} from '../../core/store/voiceStore';
import { activateMainView } from '../../core/views/viewHelper';
import { VOICE_STUDIO_VIEW_TYPE } from '../../shared/constants/viewTypes';
import { debugLogger } from '../../shared/debugLogger';
import { t } from '../../shared/locales/helpers';
import type {
	PendingVoiceItem,
	TranscriptSegment,
	VoiceEditorPosition,
	VoiceOutputTarget,
	VoiceReviewResult,
	VoiceSessionMode,
	VoiceStudioDraft,
	VoiceTemplateId,
} from '../../shared/types/voice.types';
import { normalizeError } from '../../shared/utils/errorUtils';
import { confirmWithModal } from '../../shared/utils/modal';
import {
	extractMarkdownFileFromLeaf,
	openLinkTextSafely,
	revealLeafOnMobile,
} from '../../shared/utils/workspaceNavUtils';
import {
	clearBackupSession,
	hasBackupSession,
	saveBackupSession,
} from './audio/audioRecoveryStore';
import { trimAudioBlobToMaxDuration } from './audio/audioChunker';
import { VoiceAudioRecorder } from './audio/audioRecorder';
import {
	processAllPendingVoiceItems,
	processPendingVoiceItem,
	saveDeferredVoiceNote,
	type PendingVoiceProcessorContext,
} from './deferred/pendingVoiceProcessor';
import { PendingVoiceScanner } from './deferred/pendingVoiceScanner';
import { extractUserMemoDiff } from './llm/voicePrompts';
import { resolveSttEngine } from './stt/sttResolver';
import type { ISttEngine } from './stt/sttTypes';
import { VoiceLiveTranscriber } from './voiceLiveTranscriber';
import {
	buildVoiceDraftPreviewMarkdown,
	formatDateStampForFile,
	mimeFromAudioExtension,
	replaceMarkdownBlockPreservingEol,
	saveAudioToVault,
	writeVoiceResultToNote,
} from './voiceNoteWriter';
import { VoiceOverlayController } from './voiceOverlayController';
import {
	checkFreeAudioDurationAllowed,
	FREE_VOICE_DURATION_TOLERANCE_SEC,
	shouldUseDeferredCapture,
	transcribeAndFormatAudio,
} from './voicePipelineService';
import {
	getVoicePreferences,
	isFreeVoiceTemplate,
	resolveEffectiveVoiceTemplate,
} from './voicePreferences';
import {
	discardUnfinishedVoiceSession,
	recoverUnfinishedVoiceSession,
	saveUnfinishedVoiceSessionOnly,
	type VoiceRecoveryContext,
} from './voiceRecoveryService';
import {
	applyVoiceReview,
	replaceVoiceReviewWithRawTranscript,
	reprocessVoiceReviewWithTemplate,
	undoVoiceReview,
	type VoiceReviewContext,
} from './voiceReviewService';

export { replaceMarkdownBlockPreservingEol };

/** 무료 녹음 제한 도달 30초 전 사전 경고 시점 오프셋 (초) */
const FREE_VOICE_WARNING_BEFORE_SEC = 30;

/**
 * Voice-to-Note 전체 세션 및 UI 라이프사이클 매니저
 */
export class VoiceNoteManager {
	private plugin: LuminaPlugin;
	private recorder: VoiceAudioRecorder | null = null;
	private activeSttEngine: ISttEngine | null = null;
	private abortController: AbortController | null = null;
	private liveTranscriber = new VoiceLiveTranscriber();

	// 녹음 세션 컨텍스트 스냅샷
	private targetFile: TFile | null = null;
	private targetView: MarkdownView | null = null;
	private targetEditor: Editor | null = null;
	private initialNoteContent = '';
	private liveInsertStart: VoiceEditorPosition | null = null;
	private liveInsertEnd: VoiceEditorPosition | null = null;
	private liveInsertedText = '';

	// 오버레이 및 DOM 컨트롤러
	private overlayController: VoiceOverlayController;

	private isDestroyed = false;
	private freeLimitWarningShown = false;
	private freeLimitExceededNotified = false;
	private captionsEnabled = false;
	private isDeferredCaptureSession = false;
	private activeOutputTarget: VoiceOutputTarget = 'auto';
	private activeSessionMode: VoiceSessionMode = 'quick-insert';
	private isPreparingSession = false;
	private isSavingDraft = false;
	private pendingScanner: PendingVoiceScanner | null = null;
	private isProcessingPending = false;
	private hasInitializedStudioPreferences = false;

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
	 * Voice Studio 탭의 화면 표시 여부를 동기화합니다.
	 */
	syncStudioVisibility(): void {
		this.overlayController.syncStudioVisibility();
	}

	/**
	 * 주어진 마크다운 파일 경로가 현재 설정된 커스텀 음성 템플릿 파일과 동일한지 판별합니다.
	 */
	isCustomTemplateFilePath(path: string | null | undefined): boolean {
		const trimmed = path?.trim();
		if (!trimmed) return false;
		const configured = getVoicePreferences(this.plugin.settings).customTemplatePath.trim();
		if (!configured) return false;
		return normalizePath(trimmed) === normalizePath(configured);
	}

	/**
	 * 유휴·미저장 초안 부재 상태에서 최초 1회만 스튜디오의 초기 템플릿·저장 방식·대상 노트를 사용자 설정과 동기화합니다.
	 * 이후 재진입 시에는 사용자가 스튜디오에서 변경한 선택값을 유지하고 대상 노트 경로가 비어 있을 때만 보강합니다.
	 */
	syncInitialStudioPreferences(): void {
		const state = getVoiceState();
		if (state.status !== 'idle' || state.draft) return;
		const prefs = getVoicePreferences(this.plugin.settings);
		const isProVoice = canUseProFeature('voice-note');
		const candidates = [
			state.studioTargetNotePath,
			state.lastActiveMarkdownPath,
			this.plugin.app.workspace.getActiveFile?.()?.path ?? null,
		];
		const mdTargetPath =
			candidates.find(
				(p): p is string =>
					typeof p === 'string' &&
					p.toLowerCase().endsWith('.md') &&
					!this.isCustomTemplateFilePath(p),
			) ?? null;
		if (this.hasInitializedStudioPreferences) {
			if (
				(!state.studioTargetNotePath || this.isCustomTemplateFilePath(state.studioTargetNotePath)) &&
				state.studioTargetNotePath !== mdTargetPath
			) {
				patchVoiceState({ studioTargetNotePath: mdTargetPath });
			}
			return;
		}
		this.hasInitializedStudioPreferences = true;
		patchVoiceState({
			templateId: resolveEffectiveVoiceTemplate(prefs.defaultTemplate, isProVoice),
			studioSaveMode: prefs.outputTarget === 'daily-note' ? 'daily-note' : 'new-note',
			studioTargetNotePath: mdTargetPath,
		});
	}

	/**
	 * 전용 Voice Studio 메인 탭을 엽니다.
	 * 볼트 오디오 파일이 전달되면 스튜디오 초안 모드로 즉시 변환을 시작합니다.
	 */
	async openStudioView(options?: { vaultAudioFile?: TFile }): Promise<void> {
		if (!canUseFeature('voice-note') || this.isDestroyed) return;

		this.syncInitialStudioPreferences();

		await activateMainView(this.plugin.app.workspace, VOICE_STUDIO_VIEW_TYPE);
		this.syncStudioVisibility();

		if (options?.vaultAudioFile) {
			await this.transcribeVaultFile(options.vaultAudioFile, { sessionMode: 'studio-draft' });
		}
	}

	/**
	 * 녹음 상태를 토글합니다 (대기/오류/검토 중이면 시작, 녹음/일시정지 중이면 완료 및 정리).
	 */
	async toggleRecording(options?: {
		sessionMode?: VoiceSessionMode;
		targetView?: MarkdownView;
	}): Promise<void> {
		if (!canUseFeature('voice-note')) return;
		const { status } = getVoiceState();
		if (status === 'recording' || status === 'paused') {
			await this.stopAndProcess();
			return;
		}
		if (status === 'transcribing' || status === 'processing') {
			return;
		}
		await this.startRecording(options);
	}

	/**
	 * 오늘 데일리노트에 Daily Journal 템플릿으로 음성 저널 녹음을 시작합니다.
	 */
	async startDailyJournalRecording(): Promise<void> {
		await this.startRecording({
			outputTargetOverride: 'daily-note',
			templateOverride: 'daily-journal',
		});
	}

	/**
	 * 실시간 마이크 녹음을 시작합니다.
	 */
	async startRecording(options?: {
		outputTargetOverride?: VoiceOutputTarget;
		templateOverride?: VoiceTemplateId;
		sessionMode?: VoiceSessionMode;
		targetView?: MarkdownView;
	}): Promise<void> {
		if (!canUseFeature('voice-note') || this.isDestroyed || this.isSessionBusy()) return;

		this.isPreparingSession = true;
		let recorder: VoiceAudioRecorder | null = null;
		try {
			const prefs = getVoicePreferences(this.plugin.settings);
			const deferred = this.shouldUseDeferredCapture(prefs);
			const sessionMode: VoiceSessionMode = options?.sessionMode ?? 'quick-insert';

			// 모바일 지연 모드에서 existing-note 대상이 없으면 초안을 덮어쓰거나 녹음을 시작하기 전에 차단
			if (
				sessionMode === 'studio-draft' &&
				deferred &&
				getVoiceState().studioSaveMode === 'existing-note' &&
				!this.hasValidStudioExistingTarget()
			) {
				new Notice(t('voiceNote.studio.selectExistingNoteNotice'));
				return;
			}

			if (this.hasUnsavedStudioDraft()) {
				const confirmed = await this.confirmOverwriteUnsavedDraft();
				if (!confirmed || this.isDestroyed) return;
			}

			this.activeSessionMode = sessionMode;
			const outputTarget: VoiceOutputTarget = options?.outputTargetOverride ?? prefs.outputTarget;
			this.activeOutputTarget = outputTarget;

			if (sessionMode === 'studio-draft' || outputTarget === 'daily-note') {
				this.targetFile = null;
				this.targetView = null;
				this.targetEditor = null;
				this.initialNoteContent = '';
			} else {
				const view =
					options?.targetView ?? this.plugin.app.workspace.getActiveViewOfType(MarkdownView);
				const candidateFile = view?.file ?? this.plugin.app.workspace.getActiveFile() ?? null;
				this.targetFile =
					candidateFile &&
					(candidateFile.extension === 'md' ||
						candidateFile.path.toLowerCase().endsWith('.md'))
						? candidateFile
						: null;
				this.targetView =
					this.targetFile && view?.file?.path === this.targetFile.path ? view : null;
				this.targetEditor = this.targetView?.editor ?? null;
				this.initialNoteContent = this.targetEditor
					? this.targetEditor.getValue()
					: this.targetFile
						? await this.plugin.app.vault.read(this.targetFile)
						: '';
			}
			if (this.isDestroyed) return;

			const isProVoice = canUseProFeature('voice-note');
			const requestedTemplate =
				options?.templateOverride ??
				(sessionMode === 'studio-draft' ? getVoiceState().templateId : prefs.defaultTemplate);
			this.freeLimitWarningShown = false;
			this.freeLimitExceededNotified = false;
			this.captionsEnabled =
				sessionMode === 'studio-draft' ? getVoiceState().captionsEnabled : false;
			this.isDeferredCaptureSession = deferred;
			this.liveInsertStart = this.targetEditor ? this.targetEditor.getCursor() : null;
			this.liveInsertEnd = this.liveInsertStart ? { ...this.liveInsertStart } : null;
			this.liveInsertedText = '';
			this.liveTranscriber.reset();

			const effectiveRecordMode =
				sessionMode === 'studio-draft' || outputTarget === 'daily-note'
					? 'post-process'
					: prefs.recordMode;

			patchVoiceState({
				status: 'recording',
				sessionMode,
				quickInsertTargetPath:
					sessionMode === 'quick-insert' ? (this.targetFile?.path ?? null) : null,
				quickInsertOutputTarget: sessionMode === 'quick-insert' ? outputTarget : 'auto',
				elapsedSec: 0,
				audioLevel: 0,
				templateId: resolveEffectiveVoiceTemplate(requestedTemplate, isProVoice),
				recordMode: effectiveRecordMode,
				liveSegments: [],
				liveSttError: null,
				progressStep: 0,
				progressDetail: '',
				errorMessage: null,
				reviewResult: null,
				draft: null,
				captionsEnabled: this.captionsEnabled,
				...(sessionMode === 'studio-draft' ? { studioMemo: '' } : {}),
				isDeferredCapture: deferred,
				freeLimitExceeded: false,
				stoppedByFreeLimit: false,
				wikiLinkHintDismissed: false,
			});

			this.ensureOverlayMounted();
			this.abortController = new AbortController();

			recorder = new VoiceAudioRecorder({
				onLevel: (audioLevel) => {
					if (this.recorder !== recorder) return;
					patchVoiceState({ audioLevel });
				},
				onElapsed: (elapsedSec) => {
					if (this.recorder !== recorder) return;
					patchVoiceState({ elapsedSec });
					if (!canUseProFeature('voice-note') && !this.isDeferredCaptureSession) {
						if (
							elapsedSec >= FREE_MAX_VOICE_DURATION_SEC - FREE_VOICE_WARNING_BEFORE_SEC &&
							elapsedSec < FREE_MAX_VOICE_DURATION_SEC &&
							!this.freeLimitWarningShown
						) {
							this.freeLimitWarningShown = true;
							new Notice(t('voiceNote.freeLimitWarning30sNotice'), 5000);
						}
						if (
							elapsedSec >= FREE_MAX_VOICE_DURATION_SEC &&
							!this.freeLimitExceededNotified
						) {
							// 녹음을 강제 절단하지 않고 원본 안전 연장 녹음 모드로 전환
							this.freeLimitExceededNotified = true;
							patchVoiceState({ freeLimitExceeded: true });
							new Notice(t('voiceNote.freeLimitExtendedNotice'), 7000);
						}
					}
				},
				onBackupTick: (chunks, mimeType, elapsedSec) => {
					if (this.recorder !== recorder) return;
					void saveBackupSession({
						chunks,
						mimeType,
						elapsedSec,
						targetFilePath: this.targetFile?.path ?? null,
						templateId: getVoiceState().templateId,
					});
				},
				onSpeechChunk: (chunk) => {
					// 지연 저장 모드이거나 무료 5분 제한 초과 이후에는 실시간 STT 생략
					if (this.isDeferredCaptureSession || this.freeLimitExceededNotified) {
						return;
					}
					// post-process 모드에서는 자막이 꺼져 있거나 종료 처리 중일 때 불필요한 실시간 STT 호출 생략
					if (
						effectiveRecordMode === 'post-process' &&
						(!getVoiceState().captionsEnabled || this.recorder !== recorder)
					) {
						return;
					}
					this.enqueueLiveChunkTranscription(chunk.wavBlob, chunk.offsetSec);
				},
				onInterrupted: () => {
					if (this.recorder !== recorder) return;
					if (getVoiceState().status === 'recording') {
						patchVoiceState({ status: 'paused', audioLevel: 0 });
					}
				},
			});

			this.recorder = recorder;
			await recorder.start();
		} catch (err: unknown) {
			if (recorder && this.recorder === recorder) {
				debugLogger.logError('voice', normalizeError(err, `Microphone start failed: ${err}`));
				this.recorder = null;
				this.activeSessionMode = 'quick-insert';
				this.activeOutputTarget = 'auto';
				const msg = t('voiceNote.notices.micPermissionDenied');
				new Notice(msg);
				patchVoiceState({
					status: 'error',
					errorMessage: msg,
					audioLevel: 0,
				});
			} else {
				this.activeSessionMode = 'quick-insert';
				this.activeOutputTarget = 'auto';
				this.handlePipelineError(err);
			}
		} finally {
			this.isPreparingSession = false;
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

	/** 실시간 자막 패널 표시 여부를 기록해 모바일 이중 업로드를 제어하고 스튜디오·플로팅 필 상태를 동기화합니다. */
	setCaptionsEnabled(enabled: boolean): void {
		this.captionsEnabled = enabled;
		patchVoiceState({ captionsEnabled: enabled });
	}

	/** 스튜디오 녹음 중 키워드 메모 변경 반영 */
	setStudioMemo(text: string): void {
		patchVoiceState({ studioMemo: text });
	}

	/** 녹음 중 출력 템플릿 변경 */
	setTemplateId(templateId: VoiceTemplateId): void {
		if (!canUseProFeature('voice-note') && !isFreeVoiceTemplate(templateId)) {
			notifyProFeatureLocked(this.plugin.app, 'voice-note', t('voiceNote.proTemplateNotice'));
			return;
		}
		patchVoiceState({ templateId });
	}

	/**
	 * 녹음을 취소하고 마이크/임시 데이터를 즉시 정리합니다.
	 */
	cancelRecording(): void {
		const state = getVoiceState();
		// 초안/검토 상태에서 템플릿 재정리(LLM processing)만 취소하는 경우 초안과 백업을 보존하고 review로 복귀
		if (
			state.status === 'processing' &&
			!this.recorder &&
			(state.draft !== null || state.reviewResult !== null)
		) {
			this.abortController?.abort();
			this.abortController = null;
			patchVoiceState({
				status: 'review',
				templateId:
					state.draft?.templateId ?? state.reviewResult?.templateId ?? state.templateId,
				progressStep: 0,
				progressDetail: '',
				errorMessage: null,
			});
			return;
		}

		this.freeLimitWarningShown = false;
		this.freeLimitExceededNotified = false;
		this.captionsEnabled = false;
		this.isDeferredCaptureSession = false;
		this.activeSessionMode = 'quick-insert';
		this.activeOutputTarget = 'auto';
		this.abortController?.abort();
		this.abortController = null;
		this.recorder?.cancel();
		this.recorder = null;
		this.targetFile = null;
		this.targetView = null;
		this.targetEditor = null;
		this.initialNoteContent = '';
		this.liveInsertStart = null;
		this.liveInsertEnd = null;
		this.liveInsertedText = '';
		void clearBackupSession();
		patchVoiceState({
			status: 'idle',
			sessionMode: 'quick-insert',
			quickInsertTargetPath: null,
			quickInsertOutputTarget: 'auto',
			elapsedSec: 0,
			audioLevel: 0,
			liveSegments: [],
			liveSttError: null,
			progressStep: 0,
			progressDetail: '',
			errorMessage: null,
			draft: null,
			studioMemo: '',
			hasRecoverableSession: false,
			isDeferredCapture: false,
			freeLimitExceeded: false,
			stoppedByFreeLimit: false,
			wikiLinkHintDismissed: false,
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
		const templateId = resolveEffectiveVoiceTemplate(
			getVoiceState().templateId,
			canUseProFeature('voice-note'),
		);
		const isDeferred = this.isDeferredCaptureSession;
		const wasFreeLimitExceeded = this.freeLimitExceededNotified;
		const sessionMode = this.activeSessionMode;
		const isStudioDraft = sessionMode === 'studio-draft';
		const recorder = this.recorder;
		this.recorder = null;
		const stopSignal = this.abortController?.signal;

		// 완료 버튼 클릭 직후 녹음 UI가 멈춰 보이지 않도록 즉시 처리 중 상태로 전환
		patchVoiceState({
			status: isDeferred ? 'processing' : 'transcribing',
			sessionMode,
			audioLevel: 0,
			liveSttError: null,
			progressStep: 1,
			progressDetail: isDeferred
				? t('voiceNote.progress.stepSavingAudio')
				: t('voiceNote.progress.stepStopping'),
		});

		// recorder.stop() 도중 예외가 발생하더라도 수집된 청크를 먼저 백업 시도
		recorder.flushBackupNow();

		let recorded: Awaited<ReturnType<VoiceAudioRecorder['stop']>>;
		try {
			recorded = await recorder.stop();
		} catch (err: unknown) {
			this.handlePipelineError(err);
			if (await hasBackupSession()) {
				patchVoiceState({ hasRecoverableSession: true });
			}
			return;
		} finally {
			// recorder.stop() 내부 flushSpeechBufferIfReady가 onSpeechChunk를 동기 방출하므로 정지 완료 후 플래그를 초기화
			this.isDeferredCaptureSession = false;
			this.freeLimitWarningShown = false;
			this.freeLimitExceededNotified = false;
			patchVoiceState({ freeLimitExceeded: false });
		}
		await this.liveTranscriber.waitForIdle();

		if (stopSignal?.aborted || this.isDestroyed) {
			return;
		}

		// 15초 미만 녹음이나 마지막 백업 이후 끝부분도 STT/저장 실패 시 절대 유실되지 않도록 완성본을 즉시 백업
		if (recorded.fullBlob.size > 0) {
			await saveBackupSession({
				chunks: [recorded.fullBlob],
				mimeType: recorded.mimeType,
				elapsedSec: Math.max(1, Math.round(recorded.durationSec)),
				targetFilePath: this.targetFile?.path ?? null,
				templateId,
			});
		}

		const filename = `recording_${formatDateStampForFile(new Date())}.${recorded.extension}`;

		if (isDeferred) {
			this.liveInsertStart = null;
			this.liveInsertEnd = null;
			this.liveInsertedText = '';
			try {
				if (recorded.fullBlob.size === 0) {
					new Notice(t('voiceNote.notices.noAudioRecorded'));
					await clearBackupSession();
					this.activeSessionMode = 'quick-insert';
					this.activeOutputTarget = 'auto';
					patchVoiceState({
						status: 'idle',
						sessionMode: 'quick-insert',
						quickInsertTargetPath: null,
						quickInsertOutputTarget: 'auto',
						elapsedSec: 0,
						audioLevel: 0,
						isDeferredCapture: false,
						hasRecoverableSession: false,
					});
					this.unmountOverlayIfIdle();
					return;
				}

				await this.saveDeferredVoiceNote(
					recorded.fullBlob,
					filename,
					templateId,
					prefs.audioFolder,
					sessionMode,
				);
				await clearBackupSession();
				this.activeSessionMode = 'quick-insert';
				this.activeOutputTarget = 'auto';
				patchVoiceState({
					status: 'idle',
					sessionMode: 'quick-insert',
					quickInsertTargetPath: null,
					quickInsertOutputTarget: 'auto',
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

		// 같은 탭에서 다른 노트로 전환된 경우 targetEditor가 다른 노트를 가리키므로
		// 반드시 원래 targetFile과 일치하는 에디터/파일에서만 현재 본문을 읽어 메모 diff 오염을 방지합니다.
		const currentNoteContent = isStudioDraft
			? ''
			: await this.readCurrentTargetNoteContent();
		const userMemoDiff = isStudioDraft
			? getVoiceState().studioMemo.trim()
			: prefs.recordMode === 'post-process'
				? extractUserMemoDiff(this.initialNoteContent, currentNoteContent)
				: '';

		const precomputedSegments =
			!isStudioDraft && prefs.recordMode === 'live-insert' ? getVoiceState().liveSegments : [];

		const isFreeOverLimit =
			!canUseProFeature('voice-note') &&
			(wasFreeLimitExceeded ||
				recorded.durationSec > FREE_MAX_VOICE_DURATION_SEC + FREE_VOICE_DURATION_TOLERANCE_SEC);

		if (isFreeOverLimit) {
			if (recorded.fullBlob.size === 0) {
				new Notice(t('voiceNote.notices.noAudioRecorded'));
				await clearBackupSession();
				this.activeSessionMode = 'quick-insert';
				this.activeOutputTarget = 'auto';
				patchVoiceState({
					status: 'idle',
					sessionMode: 'quick-insert',
					quickInsertTargetPath: null,
					quickInsertOutputTarget: 'auto',
					elapsedSec: 0,
					audioLevel: 0,
					freeLimitExceeded: false,
					stoppedByFreeLimit: false,
					hasRecoverableSession: false,
				});
				this.unmountOverlayIfIdle();
				return;
			}

			let savedFullAudioPath: string;
			try {
				// 무료 5분 초과 시 발언 유실을 막기 위해 원본 전체 오디오를 볼트에 우선 보존
				savedFullAudioPath = await saveAudioToVault(
					this.plugin.app,
					recorded.fullBlob,
					filename,
					prefs.audioFolder,
				);
			} catch (err: unknown) {
				this.handlePipelineError(err);
				if (await hasBackupSession()) {
					patchVoiceState({ hasRecoverableSession: true });
				}
				return;
			}

			const trimmed =
				precomputedSegments.length === 0
					? await trimAudioBlobToMaxDuration(
							recorded.fullBlob,
							filename,
							FREE_MAX_VOICE_DURATION_SEC,
						)
					: null;

			if (precomputedSegments.length > 0 || trimmed !== null) {
				patchVoiceState({ stoppedByFreeLimit: true });
				const succeeded = await this.runTranscriptionAndFormattingPipeline({
					blob: trimmed ? trimmed.blob : recorded.fullBlob,
					filename: trimmed ? trimmed.filename : filename,
					templateId,
					userMemoDiff,
					precomputedSegments,
					existingAudioVaultPath: savedFullAudioPath,
					sessionMode,
				});

				if (succeeded) {
					if (!isStudioDraft) {
						await clearBackupSession();
						patchVoiceState({ hasRecoverableSession: false });
					}
				} else if (await hasBackupSession()) {
					patchVoiceState({ hasRecoverableSession: true });
				}
				return;
			}

			// 모바일 >25MB 등 안전 트림 불가 시 원본 오디오 임베드 + 안내 콜아웃만 노트에 안전 기록
			try {
				const fallbackBlock = [
					`![[${savedFullAudioPath}]]`,
					`> [!info] ${t('voiceNote.freeLimitDeferredCallout')}`,
				].join('\n');
				if (isStudioDraft) {
					await this.writeResultToStudioTarget(fallbackBlock);
				} else {
					await this.writeResultToNote(fallbackBlock);
				}
				await clearBackupSession();
				this.activeSessionMode = 'quick-insert';
				this.activeOutputTarget = 'auto';
				patchVoiceState({
					status: 'idle',
					sessionMode: 'quick-insert',
					quickInsertTargetPath: null,
					quickInsertOutputTarget: 'auto',
					elapsedSec: 0,
					audioLevel: 0,
					freeLimitExceeded: false,
					stoppedByFreeLimit: false,
					hasRecoverableSession: false,
				});
				this.unmountOverlayIfIdle();
				notifyProFeatureLocked(
					this.plugin.app,
					'voice-note',
					t('voiceNote.freeLimitSavedAudioOnlyNotice'),
					{
						durationMs: 8000,
						emphasized: true,
						reasonMessage: t('voiceNote.proLimitReviewHint'),
					},
				);
			} catch (err: unknown) {
				this.handlePipelineError(err);
				if (await hasBackupSession()) {
					patchVoiceState({ hasRecoverableSession: true });
				}
			}
			return;
		}

		const succeeded = await this.runTranscriptionAndFormattingPipeline({
			blob: recorded.fullBlob,
			filename,
			templateId,
			userMemoDiff,
			precomputedSegments,
			existingAudioVaultPath: null,
			sessionMode,
		});

		if (succeeded) {
			if (!isStudioDraft) {
				await clearBackupSession();
				patchVoiceState({ hasRecoverableSession: false });
			}
		} else if (await hasBackupSession()) {
			patchVoiceState({ hasRecoverableSession: true });
		}
	}

	/**
	 * 볼트에 이미 존재하는 오디오 파일을 스마트 노트로 변환합니다.
	 */
	async transcribeVaultFile(
		file: TFile,
		options?: { sessionMode?: VoiceSessionMode },
	): Promise<void> {
		if (!canUseFeature('voice-note') || this.isDestroyed) return;
		if (this.isSessionBusy()) {
			new Notice(t('voiceNote.notices.sessionAlreadyActive'));
			return;
		}

		this.isPreparingSession = true;
		try {
			const prefs = getVoicePreferences(this.plugin.settings);
			const sessionMode: VoiceSessionMode = options?.sessionMode ?? 'quick-insert';
			const isDeferred = this.shouldUseDeferredCapture(prefs);

			if (isDeferred) {
				// 모바일 지연 모드에서 existing-note 대상이 없으면 초안을 덮어쓰거나 대기 마커를 기록하기 전에 차단
				if (
					sessionMode === 'studio-draft' &&
					getVoiceState().studioSaveMode === 'existing-note' &&
					!this.hasValidStudioExistingTarget()
				) {
					new Notice(t('voiceNote.studio.selectExistingNoteNotice'));
					return;
				}

				if (this.hasUnsavedStudioDraft()) {
					const confirmed = await this.confirmOverwriteUnsavedDraft();
					if (!confirmed || this.isDestroyed) return;
					patchVoiceState({ draft: null, reviewResult: null });
				}

				this.activeSessionMode = sessionMode;
				const outputTarget: VoiceOutputTarget =
					sessionMode === 'studio-draft' ? 'auto' : prefs.outputTarget;
				this.activeOutputTarget = outputTarget;
				if (sessionMode === 'studio-draft' || outputTarget === 'daily-note') {
					this.targetFile = null;
					this.targetView = null;
					this.targetEditor = null;
					this.liveInsertStart = null;
					this.liveInsertEnd = null;
					this.liveInsertedText = '';
				} else {
					this.captureActiveMarkdownTarget();
				}

				const requestedTemplate =
					sessionMode === 'studio-draft' ? getVoiceState().templateId : prefs.defaultTemplate;
				const templateId = resolveEffectiveVoiceTemplate(
					requestedTemplate,
					canUseProFeature('voice-note'),
				);

				// 모바일 OOM 방지를 위해 지연 모드에서는 바이너리 로드를 생략하고 기존 볼트 경로를 그대로 참조
				await saveDeferredVoiceNote(this.createPendingContext(), {
					existingAudioVaultPath: file.path,
					templateId,
					sessionMode,
				});
				this.activeSessionMode = 'quick-insert';
				this.activeOutputTarget = 'auto';
				const currentStatus = getVoiceState().status;
				if (
					currentStatus === 'review' ||
					currentStatus === 'error' ||
					getVoiceState().sessionMode !== 'quick-insert'
				) {
					patchVoiceState({
						status: 'idle',
						sessionMode: 'quick-insert',
						quickInsertTargetPath: null,
						quickInsertOutputTarget: 'auto',
						errorMessage: null,
					});
					this.unmountOverlayIfIdle();
				}
				return;
			}

			const binary = await this.plugin.app.vault.readBinary(file);
			const blob = new Blob([binary], { type: mimeFromAudioExtension(file.extension) });
			const allowed = await this.checkFreeAudioDurationAllowed(blob);
			if (!allowed || this.isDestroyed) return;

			if (this.hasUnsavedStudioDraft()) {
				const confirmed = await this.confirmOverwriteUnsavedDraft();
				if (!confirmed || this.isDestroyed) return;
				patchVoiceState({ draft: null, reviewResult: null });
			}

			this.activeSessionMode = sessionMode;
			const outputTarget: VoiceOutputTarget =
				sessionMode === 'studio-draft' ? 'auto' : prefs.outputTarget;
			this.activeOutputTarget = outputTarget;

			if (sessionMode === 'studio-draft' || outputTarget === 'daily-note') {
				this.targetFile = null;
				this.targetView = null;
				this.targetEditor = null;
				this.liveInsertStart = null;
				this.liveInsertEnd = null;
				this.liveInsertedText = '';
			} else {
				// 현재 열려있는 마크다운 노트가 있으면 그곳에 삽입, 없으면 새 노트 생성
				this.captureActiveMarkdownTarget();
			}

			patchVoiceState({
				quickInsertTargetPath:
					sessionMode === 'quick-insert' ? (this.targetFile?.path ?? null) : null,
				quickInsertOutputTarget:
					sessionMode === 'quick-insert' ? this.activeOutputTarget : 'auto',
			});

			this.ensureOverlayMounted();
			this.abortController = new AbortController();

			const requestedTemplate =
				sessionMode === 'studio-draft' ? getVoiceState().templateId : prefs.defaultTemplate;
			await this.runTranscriptionAndFormattingPipeline({
				blob,
				filename: file.name,
				templateId: resolveEffectiveVoiceTemplate(
					requestedTemplate,
					canUseProFeature('voice-note'),
				),
				userMemoDiff: '',
				precomputedSegments: [],
				existingAudioVaultPath: file.path,
				sessionMode,
			});
		} catch (err: unknown) {
			this.handlePipelineError(err);
		} finally {
			this.isPreparingSession = false;
		}
	}

	/**
	 * 로컬에서 업로드 또는 드롭된 오디오 파일을 변환하거나 모바일 지연 저장합니다.
	 */
	async transcribeUploadedFile(
		file: File,
		options?: { sessionMode?: VoiceSessionMode },
	): Promise<void> {
		if (!canUseFeature('voice-note') || this.isDestroyed) return;
		if (this.isSessionBusy()) {
			new Notice(t('voiceNote.notices.sessionAlreadyActive'));
			return;
		}

		this.isPreparingSession = true;
		try {
			const latestPrefs = getVoicePreferences(this.plugin.settings);
			const sessionMode: VoiceSessionMode = options?.sessionMode ?? 'quick-insert';
			const isDeferred = this.shouldUseDeferredCapture(latestPrefs);
			const outputTarget: VoiceOutputTarget =
				sessionMode === 'studio-draft' ? 'auto' : latestPrefs.outputTarget;
			const uploadFilename = file.name || `upload_${formatDateStampForFile(new Date())}.m4a`;

			if (isDeferred) {
				// 모바일 지연 모드에서는 무료 5분 길이 검사·디코딩을 건너뛰고 대상 유효성만 확인
				if (
					sessionMode === 'studio-draft' &&
					getVoiceState().studioSaveMode === 'existing-note' &&
					!this.hasValidStudioExistingTarget()
				) {
					new Notice(t('voiceNote.studio.selectExistingNoteNotice'));
					return;
				}

				if (this.hasUnsavedStudioDraft()) {
					const confirmed = await this.confirmOverwriteUnsavedDraft();
					if (!confirmed || this.isDestroyed) return;
					patchVoiceState({ draft: null, reviewResult: null });
				}

				this.activeSessionMode = sessionMode;
				this.activeOutputTarget = outputTarget;
				if (sessionMode === 'studio-draft' || outputTarget === 'daily-note') {
					this.targetFile = null;
					this.targetView = null;
					this.targetEditor = null;
					this.liveInsertStart = null;
					this.liveInsertEnd = null;
					this.liveInsertedText = '';
				} else {
					this.captureActiveMarkdownTarget();
				}

				const requestedTemplate =
					sessionMode === 'studio-draft'
						? getVoiceState().templateId
						: latestPrefs.defaultTemplate;
				const templateId = resolveEffectiveVoiceTemplate(
					requestedTemplate,
					canUseProFeature('voice-note'),
				);

				await this.saveDeferredVoiceNote(
					file,
					uploadFilename,
					templateId,
					latestPrefs.audioFolder,
					sessionMode,
				);
				this.activeSessionMode = 'quick-insert';
				this.activeOutputTarget = 'auto';
				const currentStatus = getVoiceState().status;
				if (
					currentStatus === 'review' ||
					currentStatus === 'error' ||
					getVoiceState().sessionMode !== 'quick-insert'
				) {
					patchVoiceState({
						status: 'idle',
						sessionMode: 'quick-insert',
						quickInsertTargetPath: null,
						quickInsertOutputTarget: 'auto',
						errorMessage: null,
					});
					this.unmountOverlayIfIdle();
				}
				return;
			}

			const allowed = await this.checkFreeAudioDurationAllowed(file);
			if (!allowed || this.isDestroyed) return;

			if (this.hasUnsavedStudioDraft()) {
				const confirmed = await this.confirmOverwriteUnsavedDraft();
				if (!confirmed || this.isDestroyed) return;
				patchVoiceState({ draft: null, reviewResult: null });
			}

			this.activeSessionMode = sessionMode;
			this.activeOutputTarget = outputTarget;

			if (sessionMode === 'studio-draft' || outputTarget === 'daily-note') {
				this.targetFile = null;
				this.targetView = null;
				this.targetEditor = null;
				this.liveInsertStart = null;
				this.liveInsertEnd = null;
				this.liveInsertedText = '';
			} else {
				this.captureActiveMarkdownTarget();
			}

			const requestedTemplate =
				sessionMode === 'studio-draft' ? getVoiceState().templateId : latestPrefs.defaultTemplate;
			const templateId = resolveEffectiveVoiceTemplate(
				requestedTemplate,
				canUseProFeature('voice-note'),
			);

			patchVoiceState({
				quickInsertTargetPath:
					sessionMode === 'quick-insert' ? (this.targetFile?.path ?? null) : null,
				quickInsertOutputTarget:
					sessionMode === 'quick-insert' ? this.activeOutputTarget : 'auto',
			});

			this.ensureOverlayMounted();
			this.abortController = new AbortController();

			await this.runTranscriptionAndFormattingPipeline({
				blob: file,
				filename: uploadFilename,
				templateId,
				userMemoDiff: '',
				precomputedSegments: [],
				existingAudioVaultPath: null,
				sessionMode,
			});
		} catch (err: unknown) {
			this.handlePipelineError(err);
		} finally {
			this.isPreparingSession = false;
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
	openAudioFilePicker(options?: { sessionMode?: VoiceSessionMode }): void {
		this.overlayController.openAudioFilePicker((file) => {
			void this.transcribeUploadedFile(file, options);
		});
	}

	/**
	 * 비정상 종료로 남은 미완료 녹음 백업을 복구해 노트로 변환합니다.
	 */
	async recoverUnfinishedSession(options?: { sessionMode?: VoiceSessionMode }): Promise<void> {
		await recoverUnfinishedVoiceSession(this.createRecoveryContext(), options);
	}

	/**
	 * 스튜디오 초안(`voiceStore.draft`)을 사용자가 선택한 저장 대상에 실제 기록합니다.
	 * 저장 시점에만 지연된 오디오 Blob을 볼트에 쓰고, 완료 시 IndexedDB 복구 백업을 정리합니다.
	 */
	async saveStudioDraft(): Promise<boolean> {
		if (this.isSavingDraft || !canUseFeature('voice-note') || this.isDestroyed) return false;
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

			// 기존 노트/데일리노트에 저장한 경우 스튜디오 탭을 덮어쓰지 않고 새 탭으로 열기
			if (state.studioSaveMode !== 'new-note' && writeResult.targetFilePath) {
				const savedFile = this.plugin.app.vault.getAbstractFileByPath(writeResult.targetFilePath);
				if (savedFile instanceof TFile) {
					const leaf = this.plugin.app.workspace.getLeaf('tab');
					await leaf?.openFile?.(savedFile);
					await revealLeafOnMobile(this.plugin.app.workspace, leaf);
				}
			}

			await clearBackupSession();
			this.activeSessionMode = 'quick-insert';
			this.activeOutputTarget = 'auto';
			patchVoiceState({
				status: 'idle',
				sessionMode: 'quick-insert',
				quickInsertTargetPath: null,
				quickInsertOutputTarget: 'auto',
				draft: null,
				reviewResult: null,
				studioMemo: '',
				studioNoteTitle: '',
				hasRecoverableSession: false,
				stoppedByFreeLimit: false,
				wikiLinkHintDismissed: false,
				errorMessage: null,
			});
			this.unmountOverlayIfIdle();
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
		this.activeSessionMode = 'quick-insert';
		this.activeOutputTarget = 'auto';
		patchVoiceState({
			status: 'idle',
			sessionMode: 'quick-insert',
			quickInsertTargetPath: null,
			quickInsertOutputTarget: 'auto',
			draft: null,
			reviewResult: null,
			studioMemo: '',
			studioNoteTitle: '',
			hasRecoverableSession: false,
			stoppedByFreeLimit: false,
			wikiLinkHintDismissed: false,
			errorMessage: null,
		});
		this.unmountOverlayIfIdle();
	}

	/**
	 * 미완료 녹음 백업을 STT API 호출 없이 원본 오디오 + 대기 마커 노트로 볼트에 저장합니다.
	 * (429 한도 초과·네트워크 오류 시 녹음 손실 없이 보관 후 나중에 변환할 수 있도록 지원)
	 */
	async saveUnfinishedSessionOnly(options?: { sessionMode?: VoiceSessionMode }): Promise<void> {
		await saveUnfinishedVoiceSessionOnly(this.createRecoveryContext(), options);
	}

	/** 미완료 백업 세션 폐기 */
	async discardUnfinishedSession(): Promise<void> {
		await discardUnfinishedVoiceSession(() => this.unmountOverlayIfIdle());
	}

	/**
	 * 생성 직후 검토 바에서 다른 템플릿으로 즉시 재정리합니다 (오디오 재전송 없음).
	 */
	async reprocessWithTemplate(templateId: VoiceTemplateId): Promise<void> {
		await reprocessVoiceReviewWithTemplate(this.createReviewContext(), templateId);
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
	 * 무료 티어 위키링크 힌트 배지에서 Lumina Pro 안내 모달을 엽니다.
	 */
	openProUpgradeForWikiLinkHint(count: number): void {
		openProUpgradeModal(this.plugin.app, {
			focusFeature: 'voice-note',
			reasonMessage: t('proUpgrade.contextVoiceWikiLinkHint', { count }),
			forceModal: true,
		});
	}

	/**
	 * 검토 바의 무료 위키링크 힌트 배지를 닫습니다.
	 */
	dismissWikiLinkHint(): void {
		patchVoiceState({ wikiLinkHintDismissed: true });
	}

	/**
	 * 현재 검토 중인 음성 노트의 대상 마크다운 파일을 열거나 해당 탭으로 포커스를 이동합니다.
	 */
	async openReviewTargetNote(): Promise<void> {
		if (this.isDestroyed) return;
		const targetPath = getVoiceState().reviewResult?.targetFilePath;
		if (!targetPath) return;

		const abstractFile = this.plugin.app.vault.getAbstractFileByPath(targetPath);
		if (!(abstractFile instanceof TFile)) {
			new Notice(t('voiceNote.review.targetNoteNotFound'));
			return;
		}

		const leaves = this.plugin.app.workspace.getLeavesOfType?.('markdown') ?? [];
		const existingLeaf = leaves.find(
			(leaf) => extractMarkdownFileFromLeaf(leaf, this.plugin.app.vault)?.path === abstractFile.path,
		);
		if (existingLeaf) {
			this.plugin.app.workspace.setActiveLeaf(existingLeaf, { focus: true });
			await revealLeafOnMobile(this.plugin.app.workspace, existingLeaf);
		} else {
			await openLinkTextSafely(this.plugin.app, abstractFile.path, '', false);
		}
		this.overlayController.syncReviewTargetVisibility();
	}

	/**
	 * 현재 검토 결과를 최종 확정하고 후처리 바를 닫습니다.
	 */
	applyReview(): void {
		applyVoiceReview(() => this.unmountOverlayIfIdle());
	}

	/**
	 * AI 요약 없이 원본 전사 텍스트만 남기도록 교체합니다.
	 */
	async replaceWithRawTranscriptOnly(): Promise<void> {
		await replaceVoiceReviewWithRawTranscript(this.createReviewContext());
	}

	/**
	 * 방금 삽입·생성한 음성 노트 결과를 완전히 되돌립니다.
	 */
	async undoReview(): Promise<void> {
		await undoVoiceReview(this.createReviewContext());
	}

	/** 오류 배너 닫기 (기존 초안/검토 결과가 남아 있으면 review 상태로 복귀) */
	dismissError(): void {
		const state = getVoiceState();
		if (state.draft !== null || state.reviewResult !== null) {
			patchVoiceState({
				status: 'review',
				templateId:
					state.draft?.templateId ?? state.reviewResult?.templateId ?? state.templateId,
				errorMessage: null,
				liveSttError: null,
			});
			return;
		}
		patchVoiceState({ status: 'idle', errorMessage: null, liveSttError: null });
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
		this.freeLimitWarningShown = false;
		this.freeLimitExceededNotified = false;
		this.isDeferredCaptureSession = false;
		this.activeSessionMode = 'quick-insert';
		this.activeOutputTarget = 'auto';
		this.isPreparingSession = false;
		this.isSavingDraft = false;
		this.isProcessingPending = false;
		this.hasInitializedStudioPreferences = false;
		this.pendingScanner?.destroy();
		this.pendingScanner = null;
		this.abortController?.abort();
		this.abortController = null;
		this.recorder?.cancel();
		this.recorder = null;
		this.targetFile = null;
		this.targetView = null;
		this.targetEditor = null;
		this.initialNoteContent = '';
		this.liveInsertStart = null;
		this.liveInsertEnd = null;
		this.liveInsertedText = '';
		this.activeSttEngine?.destroy?.();
		this.activeSttEngine = null;

		this.overlayController.destroy();
		resetVoiceStore();
	}

	// ─── Internal Helpers ──────────────────────────────────────────────────────

	/** 현재 세션이 준비·녹음·변환·정리 중인지 반환합니다. */
	private isSessionBusy(): boolean {
		if (this.isPreparingSession) return true;
		const { status } = getVoiceState();
		return (
			status === 'recording' ||
			status === 'paused' ||
			status === 'transcribing' ||
			status === 'processing'
		);
	}

	/** 스튜디오에 아직 저장하지 않은 초안이 존재하는지 반환합니다 (오류 복귀 전 상태 포함). */
	private hasUnsavedStudioDraft(): boolean {
		return getVoiceState().draft !== null;
	}

	/** 스튜디오 existing-note 저장 모드에서 사용할 대상 노트 경로를 조회합니다 (커스텀 템플릿 자동 폴백 제외). */
	private resolveStudioExistingTargetPath(): string | null {
		const state = getVoiceState();
		if (state.studioTargetNotePath) {
			return state.studioTargetNotePath;
		}
		if (
			state.lastActiveMarkdownPath &&
			!this.isCustomTemplateFilePath(state.lastActiveMarkdownPath)
		) {
			return state.lastActiveMarkdownPath;
		}
		return null;
	}

	/** 스튜디오 existing-note 저장 모드에서 유효한 대상 마크다운 파일이 선택되어 있는지 반환합니다. */
	private hasValidStudioExistingTarget(): boolean {
		const candidatePath = this.resolveStudioExistingTargetPath();
		if (!candidatePath) return false;
		return this.plugin.app.vault.getAbstractFileByPath(candidatePath) instanceof TFile;
	}

	/** 미저장 초안을 덮어쓸지 확인 모달을 띄우고, 기본값에서는 승인 시 기존 백업을 정리합니다. */
	private async confirmOverwriteUnsavedDraft(options?: {
		clearBackup?: boolean;
	}): Promise<boolean> {
		const confirmed = await confirmWithModal(
			this.plugin.app,
			t('voiceNote.studio.overwriteDraftTitle'),
			t('voiceNote.studio.overwriteDraftMessage'),
		);
		if (!confirmed || this.isDestroyed) return false;
		if (options?.clearBackup !== false) {
			await clearBackupSession();
		}
		return true;
	}

	/** 스튜디오 초안 모드의 저장 대상 설정에서 템플릿 `{{title}}` 및 문맥 제목을 계산합니다. */
	private resolveStudioDraftTitle(): string | undefined {
		const state = getVoiceState();
		if (state.studioSaveMode === 'new-note') {
			return state.studioNoteTitle.trim() || undefined;
		}
		if (state.studioSaveMode === 'existing-note') {
			const candidatePath = this.resolveStudioExistingTargetPath();
			const abs = candidatePath
				? this.plugin.app.vault.getAbstractFileByPath(candidatePath)
				: null;
			if (abs instanceof TFile) {
				return abs.basename;
			}
		}
		return undefined;
	}

	/** 현재 활성 마크다운 뷰의 파일과 에디터를 타겟 컨텍스트로 캡처합니다. */
	private captureActiveMarkdownTarget(): void {
		const view = this.plugin.app.workspace.getActiveViewOfType(MarkdownView);
		this.targetFile = view?.file && view.file.extension === 'md' ? view.file : null;
		this.targetView = this.targetFile ? (view ?? null) : null;
		this.targetEditor = this.targetView?.editor ?? null;
		this.liveInsertStart = null;
		this.liveInsertEnd = null;
		this.liveInsertedText = '';
	}

	private enqueueLiveChunkTranscription(wavBlob: Blob, offsetSec: number): void {
		const prefs = getVoicePreferences(this.plugin.settings);
		this.liveTranscriber.enqueue(wavBlob, offsetSec, prefs, {
			plugin: this.plugin,
			isDestroyed: () => this.isDestroyed,
			getAbortSignal: () => this.abortController?.signal,
			getOrCreateSttEngine: (p) => this.getOrCreateSttEngine(p),
			getTargetFile: () => this.targetFile,
			getTargetEditor: () => this.resolveSafeTargetEditor(this.targetFile?.path ?? null),
			getLiveInsertStart: () => this.liveInsertStart,
			getLiveInsertEnd: () => this.liveInsertEnd,
			setLiveInsertEnd: (pos) => {
				this.liveInsertEnd = pos;
			},
			onLiveChunkInserted: (insertedText) => {
				this.liveInsertedText += insertedText;
			},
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

	private createRecoveryContext(): VoiceRecoveryContext {
		return {
			plugin: this.plugin,
			isDestroyed: () => this.isDestroyed,
			setTargetContext: (file, editor) => {
				// 복구/보관 전용 경로는 모든 가드 통과 후 이전 출력 대상 누수 없이 백업 대상 노트에 기록
				this.activeOutputTarget = 'auto';
				this.targetFile = file;
				const activeView = this.plugin.app.workspace.getActiveViewOfType?.(MarkdownView) ?? null;
				this.targetView = editor && activeView?.editor === editor ? activeView : null;
				this.targetEditor = editor;
				this.liveInsertStart = null;
				this.liveInsertEnd = null;
				this.liveInsertedText = '';
			},
			ensureOverlayMounted: () => this.ensureOverlayMounted(),
			unmountOverlayIfIdle: () => this.unmountOverlayIfIdle(),
			setAbortController: (ac) => {
				this.abortController = ac;
			},
			checkFreeAudioDurationAllowed: (blob, knownDurationSec) =>
				this.checkFreeAudioDurationAllowed(blob, knownDurationSec),
			runTranscriptionAndFormattingPipeline: (params) =>
				this.runTranscriptionAndFormattingPipeline(params),
			saveDeferredVoiceNote: (blob, filename, templateId, audioFolder, sessionMode) =>
				this.saveDeferredVoiceNote(blob, filename, templateId, audioFolder, sessionMode),
			resetSessionMode: () => {
				this.activeSessionMode = 'quick-insert';
				this.activeOutputTarget = 'auto';
			},
			confirmOverwriteUnsavedDraft: () =>
				this.confirmOverwriteUnsavedDraft({ clearBackup: false }),
			hasValidStudioExistingTarget: () => this.hasValidStudioExistingTarget(),
		};
	}

	/**
	 * 기대 대상 파일 경로(`expectedPath`)를 여전히 표시 중인 에디터 인스턴스만 안전하게 반환합니다.
	 * Obsidian은 같은 탭에서 다른 노트를 열 때 동일한 MarkdownView/Editor 인스턴스를 재사용하므로,
	 * 파일이 바뀌었거나 탭이 닫힌 경우 null을 반환해 다른 노트 오염을 원천 차단합니다.
	 */
	private resolveSafeTargetEditor(expectedPath?: string | null): Editor | null {
		if (!this.targetEditor) return null;
		const targetPath = expectedPath ?? this.targetFile?.path ?? null;

		if (this.targetView) {
			if (targetPath && this.targetView.file?.path !== targetPath) {
				return null;
			}
			const viewEl = (this.targetView as unknown as { containerEl?: HTMLElement }).containerEl;
			if (viewEl && viewEl.isConnected === false) {
				return null;
			}
		}

		if (!targetPath) return this.targetEditor;

		const getLeavesOfType = this.plugin.app.workspace.getLeavesOfType;
		if (typeof getLeavesOfType === 'function') {
			const leaves = getLeavesOfType.call(this.plugin.app.workspace, 'markdown') ?? [];
			for (const leaf of leaves) {
				const view = leaf?.view as { editor?: Editor; file?: TFile | null } | null | undefined;
				if (view?.editor === this.targetEditor) {
					return view.file?.path === targetPath ? this.targetEditor : null;
				}
			}
			const activeView = this.plugin.app.workspace.getActiveViewOfType?.(MarkdownView);
			if (activeView && activeView.editor === this.targetEditor) {
				return activeView.file?.path === targetPath ? this.targetEditor : null;
			}
			return null;
		}

		const activeView = this.plugin.app.workspace.getActiveViewOfType?.(MarkdownView);
		if (activeView && activeView.editor === this.targetEditor && activeView.file?.path !== targetPath) {
			return null;
		}

		return this.targetEditor;
	}

	/**
	 * 녹음 대상 노트(`this.targetFile`)의 최신 본문을 다른 노트 오염 없이 안전하게 읽습니다.
	 */
	private async readCurrentTargetNoteContent(): Promise<string> {
		const safeEditor = this.resolveSafeTargetEditor(this.targetFile?.path ?? null);
		if (safeEditor) {
			return safeEditor.getValue();
		}
		if (!this.targetFile) {
			return '';
		}
		const leaves = this.plugin.app.workspace.getLeavesOfType?.('markdown') ?? [];
		for (const leaf of leaves) {
			const view = leaf?.view as { editor?: Editor; file?: TFile | null } | null | undefined;
			if (view?.file?.path === this.targetFile.path && view.editor) {
				return view.editor.getValue();
			}
		}
		return this.plugin.app.vault.read(this.targetFile).catch(() => '');
	}

	/**
	 * 검토 대상 파일과 여전히 일치하는 에디터 인스턴스만 반환합니다.
	 * 같은 탭에서 다른 노트로 전환된 경우 오탐 편집을 막기 위해 null을 반환하여 파일 경로 기반 폴백을 유도합니다.
	 */
	private resolveSafeReviewTargetEditor(): Editor | null {
		return this.resolveSafeTargetEditor(getVoiceState().reviewResult?.targetFilePath ?? null);
	}

	private createReviewContext(): VoiceReviewContext {
		return {
			plugin: this.plugin,
			getTargetEditor: () => this.resolveSafeReviewTargetEditor(),
			setAbortController: (ac) => {
				this.abortController = ac;
			},
			handlePipelineError: (err) => this.handlePipelineError(err),
			unmountOverlayIfIdle: () => this.unmountOverlayIfIdle(),
		};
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
				this.targetView = null;
				this.targetEditor = null;
				this.liveInsertStart = null;
				this.liveInsertEnd = null;
				this.liveInsertedText = '';
			},
			handlePipelineError: (err) => this.handlePipelineError(err),
			writeDeferredBlock: async (block, sessionModeOverride) => {
				const effectiveMode = sessionModeOverride ?? this.activeSessionMode;
				if (effectiveMode === 'studio-draft') {
					await this.writeResultToStudioTarget(block);
					return;
				}
				await this.writeResultToNote(block);
			},
			confirmOverwriteUnsavedDraft: () => this.confirmOverwriteUnsavedDraft(),
			resetSessionMode: () => {
				this.activeSessionMode = 'quick-insert';
				this.activeOutputTarget = 'auto';
			},
		};
	}

	private async saveDeferredVoiceNote(
		blob: Blob,
		filename: string,
		templateId: VoiceTemplateId,
		audioFolder: string,
		sessionMode?: VoiceSessionMode,
	): Promise<void> {
		await saveDeferredVoiceNote(this.createPendingContext(), {
			blob,
			filename,
			templateId,
			audioFolder,
			sessionMode,
		});
	}

	private async runTranscriptionAndFormattingPipeline(params: {
		blob: Blob;
		filename: string;
		templateId: VoiceTemplateId;
		userMemoDiff: string;
		precomputedSegments: TranscriptSegment[];
		existingAudioVaultPath: string | null;
		sessionMode?: VoiceSessionMode;
	}): Promise<boolean> {
		const prefs = getVoicePreferences(this.plugin.settings);
		const signal = this.abortController?.signal;
		const sessionMode = params.sessionMode ?? this.activeSessionMode;
		const isStudioDraft = sessionMode === 'studio-draft';

		patchVoiceState({
			status: 'transcribing',
			sessionMode,
			audioLevel: 0,
			progressStep: 1,
			progressDetail: t('voiceNote.progress.stepTranscribing'),
		});

		try {
			const output = await transcribeAndFormatAudio({
				plugin: this.plugin,
				...params,
				targetFile: isStudioDraft ? null : this.targetFile,
				prefs,
				signal,
				deferAudioSave: isStudioDraft && !params.existingAudioVaultPath,
				allowFrontmatterOverride: isStudioDraft ? true : undefined,
				titleOverride: isStudioDraft ? this.resolveStudioDraftTitle() : undefined,
				isDestroyed: () => this.isDestroyed,
				getOrCreateSttEngine: (p) => this.getOrCreateSttEngine(p),
			});

			if (!output) {
				if (signal?.aborted || this.isDestroyed) return false;
				this.activeSessionMode = 'quick-insert';
				this.activeOutputTarget = 'auto';
				patchVoiceState({
					status: 'idle',
					sessionMode: 'quick-insert',
					quickInsertTargetPath: null,
					quickInsertOutputTarget: 'auto',
				});
				new Notice(t('voiceNote.notices.noAudioRecorded'));
				this.unmountOverlayIfIdle();
				return true;
			}

			if (isStudioDraft) {
				const draft: VoiceStudioDraft = {
					rawTranscript: output.rawTranscript,
					segments: output.segments,
					formattedBody: output.formattedBody,
					frontmatter: output.frontmatter,
					suppressAudioEmbed: output.suppressAudioEmbed,
					suppressRawTranscript: output.suppressRawTranscript,
					templateId: output.effectiveTemplateId,
					userMemoSnapshot: params.userMemoDiff,
					pendingAudioBlob: params.existingAudioVaultPath ? null : params.blob,
					pendingAudioFilename: params.existingAudioVaultPath ? null : params.filename,
					existingAudioVaultPath: output.audioVaultPath,
					potentialWikiLinkCount: output.potentialWikiLinkCount ?? 0,
				};
				patchVoiceState({
					status: 'review',
					sessionMode: 'studio-draft',
					templateId: output.effectiveTemplateId,
					draft,
					reviewResult: null,
					wikiLinkHintDismissed: false,
					progressStep: 0,
					progressDetail: '',
				});
				return true;
			}

			const writeResult = await this.writeResultToNote(output.finalMarkdown);
			this.activeOutputTarget = 'auto';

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
				potentialWikiLinkCount: output.potentialWikiLinkCount ?? 0,
			};

			patchVoiceState({
				status: 'review',
				templateId: output.effectiveTemplateId,
				reviewResult,
				wikiLinkHintDismissed: false,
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

	/**
	 * 스튜디오에서 지연 저장 또는 무료 5분 초과 폴백 블록을 기록할 때 현재 선택된 스튜디오 저장 대상을 존중합니다.
	 */
	private async writeResultToStudioTarget(markdown: string): Promise<void> {
		const state = getVoiceState();
		const prefs = getVoicePreferences(this.plugin.settings);
		let targetFile: TFile | null = null;
		if (state.studioSaveMode === 'existing-note') {
			const candidatePath = this.resolveStudioExistingTargetPath();
			const abs = candidatePath
				? this.plugin.app.vault.getAbstractFileByPath(candidatePath)
				: null;
			targetFile = abs instanceof TFile ? abs : null;
		}
		await writeVoiceResultToNote({
			app: this.plugin.app,
			markdown,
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
		patchVoiceState({ studioNoteTitle: '' });
	}

	private async writeResultToNote(markdown: string): Promise<{
		targetFilePath: string | null;
		insertedRange?: VoiceReviewResult['insertedRange'];
		createdNewFile: boolean;
	}> {
		const prefs = getVoicePreferences(this.plugin.settings);
		const safeEditor = this.resolveSafeTargetEditor(this.targetFile?.path ?? null);
		const res = await writeVoiceResultToNote({
			app: this.plugin.app,
			markdown,
			targetEditor: safeEditor,
			targetFile: this.targetFile,
			liveInsertStart: safeEditor ? this.liveInsertStart : null,
			liveInsertEnd: safeEditor ? this.liveInsertEnd : null,
			fallbackReplaceRange:
				!safeEditor && this.liveInsertedText && this.liveInsertStart && this.liveInsertEnd
					? {
							from: this.liveInsertStart,
							to: this.liveInsertEnd,
							expectedText: this.liveInsertedText,
						}
					: undefined,
			outputTarget: this.activeOutputTarget,
			dailyNoteHeading: prefs.dailyNoteHeading,
		});
		if (res.nextLiveInsertEnd) {
			this.liveInsertEnd = res.nextLiveInsertEnd;
		}
		this.liveInsertedText = '';
		return {
			targetFilePath: res.targetFilePath,
			insertedRange: res.insertedRange,
			createdNewFile: res.createdNewFile,
		};
	}

	private handlePipelineError(err: unknown): void {
		const state = getVoiceState();
		const hasReviewContext = state.draft !== null || state.reviewResult !== null;
		const restoredTemplateId =
			state.draft?.templateId ?? state.reviewResult?.templateId ?? state.templateId;

		if ((err as { name?: string })?.name === 'AbortError') {
			if (hasReviewContext) {
				patchVoiceState({
					status: 'review',
					templateId: restoredTemplateId,
					progressStep: 0,
					progressDetail: '',
				});
				return;
			}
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
			templateId: restoredTemplateId,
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

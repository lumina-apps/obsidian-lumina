/**
 * voiceRecordingController.ts
 *
 * Voice-to-Note 실시간 녹음 세션 상태 머신 컨트롤러.
 * - 마이크 녹음 시작/일시정지/재개/취소/완료 및 무료 5분 경고·연장 녹음 제어
 * - 실시간 청크 전사 큐(VoiceLiveTranscriber) 및 STT 엔진 수명주기 관리
 */

import { MarkdownView, Notice } from 'obsidian';
import type LuminaPlugin from '../../main';
import {
	canUseFeature,
	canUseProFeature,
	FREE_MAX_VOICE_DURATION_SEC,
} from '../../core/store/entitlementStore';
import { getVoiceState, patchVoiceState } from '../../core/store/voiceStore';
import { debugLogger } from '../../shared/debugLogger';
import { t } from '../../shared/locales/helpers';
import type {
	TranscriptSegment,
	VoiceOutputTarget,
	VoiceSessionMode,
	VoiceTemplateId,
} from '../../shared/types/voice.types';
import { normalizeError } from '../../shared/utils/errorUtils';
import { notifyProFeatureLocked } from '../../shared/utils/proUpgradeModal';
import { trimAudioBlobToMaxDuration } from './audio/audioChunker';
import {
	clearBackupSession,
	hasBackupSession,
	saveBackupSession,
} from './audio/audioRecoveryStore';
import { VoiceAudioRecorder } from './audio/audioRecorder';
import { extractUserMemoDiff } from './llm/voicePrompts';
import { resolveSttEngine } from './stt/sttResolver';
import type { ISttEngine } from './stt/sttTypes';
import { VoiceLiveTranscriber } from './voiceLiveTranscriber';
import { formatDateStampForFile, saveAudioToVault } from './voiceNoteWriter';
import {
	FREE_VOICE_DURATION_TOLERANCE_SEC,
	shouldUseDeferredCapture,
} from './voicePipelineService';
import { getVoicePreferences, resolveEffectiveVoiceTemplate } from './voicePreferences';
import type { VoiceStudioDraftService } from './voiceStudioDraftService';
import type { VoiceTargetNoteBridge } from './voiceTargetNoteBridge';

/** 무료 녹음 제한 도달 30초 전 사전 경고 시점 오프셋 (초) */
const FREE_VOICE_WARNING_BEFORE_SEC = 30;

/** VoiceRecordingController 의존성 콜백 */
export interface VoiceRecordingControllerDeps {
	plugin: LuminaPlugin;
	targetBridge: VoiceTargetNoteBridge;
	draftService: VoiceStudioDraftService;
	isDestroyed: () => boolean;
	ensureOverlayMounted: () => void;
	resetSessionToIdle: (options?: {
		clearTargetContext?: boolean;
		clearLiveCaptions?: boolean;
		clearDraft?: boolean;
		clearReview?: boolean;
		clearStudioMemo?: boolean;
		clearStudioNoteTitle?: boolean;
		clearRecoverable?: boolean;
		clearHints?: boolean;
		clearError?: boolean;
	}) => void;
	handlePipelineError: (err: unknown) => void;
	saveDeferredVoiceNote: (
		blob: Blob,
		filename: string,
		templateId: VoiceTemplateId,
		audioFolder: string,
		sessionMode?: VoiceSessionMode,
	) => Promise<void>;
	runTranscriptionAndFormattingPipeline: (params: {
		blob: Blob;
		filename: string;
		templateId: VoiceTemplateId;
		userMemoDiff: string;
		precomputedSegments: TranscriptSegment[];
		existingAudioVaultPath: string | null;
		sessionMode?: VoiceSessionMode;
	}) => Promise<boolean>;
}

/** 실시간 녹음·STT 엔진·세션 실행 상태 컨트롤러 */
export class VoiceRecordingController {
	private readonly deps: VoiceRecordingControllerDeps;
	private recorder: VoiceAudioRecorder | null = null;
	private activeSttEngine: ISttEngine | null = null;
	private abortController: AbortController | null = null;
	private readonly liveTranscriber = new VoiceLiveTranscriber();

	private freeLimitWarningShown = false;
	private freeLimitExceededNotified = false;
	private isDeferredCaptureSession = false;
	private activeOutputTarget: VoiceOutputTarget = 'auto';
	private activeSessionMode: VoiceSessionMode = 'quick-insert';
	private isPreparingSession = false;

	constructor(deps: VoiceRecordingControllerDeps) {
		this.deps = deps;
	}

	getAbortController(): AbortController | null {
		return this.abortController;
	}

	setAbortController(ac: AbortController | null): void {
		this.abortController = ac;
	}

	getActiveSessionMode(): VoiceSessionMode {
		return this.activeSessionMode;
	}

	getActiveOutputTarget(): VoiceOutputTarget {
		return this.activeOutputTarget;
	}

	setSessionContext(sessionMode: VoiceSessionMode, outputTarget: VoiceOutputTarget): void {
		this.activeSessionMode = sessionMode;
		this.activeOutputTarget = outputTarget;
	}

	resetSessionMode(): void {
		this.activeSessionMode = 'quick-insert';
		this.activeOutputTarget = 'auto';
	}

	resetOutputTarget(): void {
		this.activeOutputTarget = 'auto';
	}

	resetFlags(): void {
		this.activeSessionMode = 'quick-insert';
		this.activeOutputTarget = 'auto';
		this.freeLimitWarningShown = false;
		this.freeLimitExceededNotified = false;
		this.isDeferredCaptureSession = false;
	}

	setPreparingSession(value: boolean): void {
		this.isPreparingSession = value;
	}

	/** 현재 세션이 준비·녹음·변환·정리 중인지 반환합니다. */
	isSessionBusy(): boolean {
		if (this.isPreparingSession) return true;
		const { status } = getVoiceState();
		return (
			status === 'recording' ||
			status === 'paused' ||
			status === 'transcribing' ||
			status === 'processing'
		);
	}

	/** STT 엔진 인스턴스를 설정과 비교해 재사용하거나 교체합니다. */
	getOrCreateSttEngine(prefs: ReturnType<typeof getVoicePreferences>): ISttEngine {
		const resolved = resolveSttEngine(
			this.deps.plugin.app,
			this.deps.plugin.settings.connections.providers,
			prefs,
		);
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

	/**
	 * 실시간 마이크 녹음을 시작합니다.
	 */
	async startRecording(options?: {
		outputTargetOverride?: VoiceOutputTarget;
		templateOverride?: VoiceTemplateId;
		sessionMode?: VoiceSessionMode;
		targetView?: MarkdownView;
	}): Promise<void> {
		if (!canUseFeature('voice-note') || this.deps.isDestroyed() || this.isSessionBusy()) return;

		this.isPreparingSession = true;
		let recorder: VoiceAudioRecorder | null = null;
		try {
			const prefs = getVoicePreferences(this.deps.plugin.settings);
			const deferred = shouldUseDeferredCapture(
				this.deps.plugin.app,
				this.deps.plugin.settings.connections.providers,
				prefs,
			);
			const sessionMode: VoiceSessionMode = options?.sessionMode ?? 'quick-insert';

			// 모바일 지연 모드에서 existing-note 대상이 없으면 초안을 덮어쓰거나 녹음을 시작하기 전에 차단
			if (
				sessionMode === 'studio-draft' &&
				deferred &&
				getVoiceState().studioSaveMode === 'existing-note' &&
				!this.deps.draftService.hasValidStudioExistingTarget()
			) {
				new Notice(t('voiceNote.studio.selectExistingNoteNotice'));
				return;
			}

			if (this.deps.draftService.hasUnsavedStudioDraft()) {
				const confirmed = await this.deps.draftService.confirmOverwriteUnsavedDraft();
				if (!confirmed || this.deps.isDestroyed()) return;
			}

			this.activeSessionMode = sessionMode;
			const outputTarget: VoiceOutputTarget = options?.outputTargetOverride ?? prefs.outputTarget;
			this.activeOutputTarget = outputTarget;

			await this.deps.targetBridge.captureRecordingTarget(
				sessionMode,
				outputTarget,
				options?.targetView,
			);
			if (this.deps.isDestroyed()) return;

			const isProVoice = canUseProFeature('voice-note');
			const requestedTemplate =
				options?.templateOverride ??
				(sessionMode === 'studio-draft' ? getVoiceState().templateId : prefs.defaultTemplate);
			this.freeLimitWarningShown = false;
			this.freeLimitExceededNotified = false;
			const nextCaptionsEnabled =
				sessionMode === 'studio-draft' ? getVoiceState().captionsEnabled : false;
			this.isDeferredCaptureSession = deferred;
			this.deps.targetBridge.initLiveInsertRangeFromCursor();
			this.liveTranscriber.reset();

			const effectiveRecordMode =
				sessionMode === 'studio-draft' || outputTarget === 'daily-note'
					? 'post-process'
					: prefs.recordMode;

			patchVoiceState({
				status: 'recording',
				sessionMode,
				quickInsertTargetPath:
					sessionMode === 'quick-insert'
						? (this.deps.targetBridge.getTargetFile()?.path ?? null)
						: null,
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
				lastSavedNote: null,
				captionsEnabled: nextCaptionsEnabled,
				...(sessionMode === 'studio-draft' ? { studioMemo: '' } : {}),
				isDeferredCapture: deferred,
				freeLimitExceeded: false,
				recordingInterrupted: false,
				stoppedByFreeLimit: false,
				wikiLinkHintDismissed: false,
			});

			this.deps.ensureOverlayMounted();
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
						targetFilePath: this.deps.targetBridge.getTargetFile()?.path ?? null,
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
					const currentStatus = getVoiceState().status;
					if (currentStatus === 'recording' || currentStatus === 'paused') {
						patchVoiceState({
							status: 'paused',
							audioLevel: 0,
							recordingInterrupted: true,
						});
						new Notice(t('voiceNote.notices.recordingInterrupted'), 6000);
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
				this.deps.handlePipelineError(err);
			}
		} finally {
			this.isPreparingSession = false;
		}
	}

	/** 녹음 일시정지 */
	pauseRecording(): void {
		if (!this.recorder || getVoiceState().status !== 'recording') return;
		const paused = this.recorder.pause();
		if (!paused) {
			new Notice(t('voiceNote.notices.pauseUnsupported'));
			return;
		}
		if (getVoiceState().status === 'recording') {
			patchVoiceState({ status: 'paused', audioLevel: 0 });
		}
	}

	/** 일시정지된 녹음 재개 */
	resumeRecording(): void {
		if (!this.recorder || getVoiceState().status !== 'paused') return;
		const resumed = this.recorder.resume();
		if (!resumed) {
			patchVoiceState({
				status: 'paused',
				audioLevel: 0,
				recordingInterrupted: true,
			});
			new Notice(t('voiceNote.notices.recordingInterrupted'), 6000);
			return;
		}
		patchVoiceState({ status: 'recording', recordingInterrupted: false });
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

		this.abortController?.abort();
		this.abortController = null;
		this.recorder?.cancel();
		this.recorder = null;
		void clearBackupSession();
		this.deps.resetSessionToIdle({
			clearTargetContext: true,
			clearLiveCaptions: true,
			clearDraft: true,
			clearStudioMemo: true,
			clearRecoverable: true,
			clearHints: true,
			clearError: true,
		});
	}

	/**
	 * 진행 중인 녹음을 완료하고 STT + LLM 정리 및 노트 반영을 수행합니다.
	 */
	async stopAndProcess(): Promise<void> {
		if (!this.recorder || !canUseFeature('voice-note')) return;

		const prefs = getVoicePreferences(this.deps.plugin.settings);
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
			recordingInterrupted: false,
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
			this.deps.handlePipelineError(err);
			if (await hasBackupSession()) {
				patchVoiceState({ hasRecoverableSession: true });
			}
			return;
		} finally {
			// recorder.stop() 내부 flushSpeechBufferIfReady가 onSpeechChunk를 동기 방출하므로 정지 완료 후 플래그를 초기화
			this.isDeferredCaptureSession = false;
			this.freeLimitWarningShown = false;
			this.freeLimitExceededNotified = false;
			patchVoiceState({ freeLimitExceeded: false, recordingInterrupted: false });
		}
		await this.liveTranscriber.waitForIdle();

		if (stopSignal?.aborted || this.deps.isDestroyed()) {
			return;
		}

		// 15초 미만 녹음이나 마지막 백업 이후 끝부분도 STT/저장 실패 시 절대 유실되지 않도록 완성본을 즉시 백업
		if (recorded.fullBlob.size > 0) {
			await saveBackupSession({
				chunks: [recorded.fullBlob],
				mimeType: recorded.mimeType,
				elapsedSec: Math.max(1, Math.round(recorded.durationSec)),
				targetFilePath: this.deps.targetBridge.getTargetFile()?.path ?? null,
				templateId,
			});
		}

		const filename = `recording_${formatDateStampForFile(new Date())}.${recorded.extension}`;

		if (isDeferred) {
			this.deps.targetBridge.setLiveInsertEnd(null);
			try {
				if (recorded.fullBlob.size === 0) {
					new Notice(t('voiceNote.notices.noAudioRecorded'));
					await clearBackupSession();
					this.deps.resetSessionToIdle({ clearRecoverable: true, clearStudioMemo: true });
					return;
				}

				await this.deps.saveDeferredVoiceNote(
					recorded.fullBlob,
					filename,
					templateId,
					prefs.audioFolder,
					sessionMode,
				);
				await clearBackupSession();
				this.deps.resetSessionToIdle({ clearRecoverable: true, clearStudioMemo: true });
			} catch (err: unknown) {
				patchVoiceState({ isDeferredCapture: false });
				this.deps.handlePipelineError(err);
				if (await hasBackupSession()) {
					patchVoiceState({ hasRecoverableSession: true });
				}
			}
			return;
		}

		const currentNoteContent = isStudioDraft
			? ''
			: await this.deps.targetBridge.readCurrentTargetNoteContent();
		const userMemoDiff = isStudioDraft
			? getVoiceState().studioMemo.trim()
			: prefs.recordMode === 'post-process'
				? extractUserMemoDiff(this.deps.targetBridge.getInitialNoteContent(), currentNoteContent)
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
				this.deps.resetSessionToIdle({
					clearRecoverable: true,
					clearHints: true,
					clearStudioMemo: true,
				});
				return;
			}

			let savedFullAudioPath: string;
			try {
				savedFullAudioPath = await saveAudioToVault(
					this.deps.plugin.app,
					recorded.fullBlob,
					filename,
					prefs.audioFolder,
				);
			} catch (err: unknown) {
				this.deps.handlePipelineError(err);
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
				const succeeded = await this.deps.runTranscriptionAndFormattingPipeline({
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
					await this.deps.targetBridge.writeResultToStudioTarget(fallbackBlock, () =>
						this.deps.draftService.resolveStudioExistingTargetPath(),
					);
				} else {
					await this.deps.targetBridge.writeResultToNote(
						fallbackBlock,
						this.activeOutputTarget,
					);
				}
				await clearBackupSession();
				this.deps.resetSessionToIdle({
					clearRecoverable: true,
					clearHints: true,
					clearStudioMemo: true,
				});
				notifyProFeatureLocked(
					this.deps.plugin.app,
					'voice-note',
					t('voiceNote.freeLimitSavedAudioOnlyNotice'),
					{
						durationMs: 8000,
						emphasized: true,
						reasonMessage: t('voiceNote.proLimitReviewHint'),
					},
				);
			} catch (err: unknown) {
				this.deps.handlePipelineError(err);
				if (await hasBackupSession()) {
					patchVoiceState({ hasRecoverableSession: true });
				}
			}
			return;
		}

		const succeeded = await this.deps.runTranscriptionAndFormattingPipeline({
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
	 * 리소스 해제 (마이크 중단, 네트워크 취소, STT 엔진 파괴).
	 */
	destroy(): void {
		this.freeLimitWarningShown = false;
		this.freeLimitExceededNotified = false;
		this.isDeferredCaptureSession = false;
		this.activeSessionMode = 'quick-insert';
		this.activeOutputTarget = 'auto';
		this.isPreparingSession = false;
		this.abortController?.abort();
		this.abortController = null;
		this.recorder?.cancel();
		this.recorder = null;
		this.activeSttEngine?.destroy?.();
		this.activeSttEngine = null;
	}

	enqueueLiveChunkTranscription(wavBlob: Blob, offsetSec: number): void {
		const prefs = getVoicePreferences(this.deps.plugin.settings);
		this.liveTranscriber.enqueue(wavBlob, offsetSec, prefs, {
			plugin: this.deps.plugin,
			isDestroyed: () => this.deps.isDestroyed(),
			getAbortSignal: () => this.abortController?.signal,
			getOrCreateSttEngine: (p) => this.getOrCreateSttEngine(p),
			getTargetFile: () => this.deps.targetBridge.getTargetFile(),
			getTargetEditor: () =>
				this.deps.targetBridge.resolveSafeTargetEditor(
					this.deps.targetBridge.getTargetFile()?.path ?? null,
				),
			getLiveInsertStart: () => this.deps.targetBridge.getLiveInsertStart(),
			getLiveInsertEnd: () => this.deps.targetBridge.getLiveInsertEnd(),
			setLiveInsertEnd: (pos) => {
				this.deps.targetBridge.setLiveInsertEnd(pos);
			},
			onLiveChunkInserted: (insertedText) => {
				this.deps.targetBridge.appendLiveInsertedText(insertedText);
			},
		});
	}
}

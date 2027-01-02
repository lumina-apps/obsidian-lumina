/**
 * voiceManager.ts
 *
 * AI Voice-to-Note 도메인 전체 오케스트레이터 Facade 매니저.
 * - 권한(canUseFeature('voice-note')) 활성 시에만 main.ts에서 지연 로드됨
 * - 녹음 제어(VoiceRecordingController), 타깃 노트 브릿지(VoiceTargetNoteBridge),
 *   초안 저장(VoiceStudioDraftService), 오버레이/복구/검토/대기 서비스를 조율
 */

import { MarkdownView, Notice, Platform, TFile } from 'obsidian';
import type LuminaPlugin from '../../main';
import { canUseFeature, canUseProFeature } from '../../core/store/entitlementStore';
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
	VoiceOutputTarget,
	VoiceReviewResult,
	VoiceSessionMode,
	VoiceStudioDraft,
	VoiceTemplateId,
} from '../../shared/types/voice.types';
import { normalizeError } from '../../shared/utils/errorUtils';
import {
	notifyProFeatureLocked,
	openProUpgradeModal,
} from '../../shared/utils/proUpgradeModal';
import {
	DEFAULT_MAX_API_AUDIO_BYTES,
	exceedsMobileAudioSplitLimit,
	MobileAudioSplitLimitError,
} from './audio/audioChunker';
import { hasBackupSession } from './audio/audioRecoveryStore';
import type { VoiceAudioRecorder } from './audio/audioRecorder';
import {
	processAllPendingVoiceItems,
	processPendingVoiceItem,
	saveDeferredVoiceNote,
	type PendingVoiceProcessorContext,
} from './deferred/pendingVoiceProcessor';
import { PendingVoiceScanner } from './deferred/pendingVoiceScanner';
import { resolveSttEngine } from './stt/sttResolver';
import {
	formatDateStampForFile,
	mimeFromAudioExtension,
	replaceMarkdownBlockPreservingEol,
} from './voiceNoteWriter';
import { VoiceOverlayController } from './voiceOverlayController';
import {
	checkFreeAudioDurationAllowed,
	shouldUseDeferredCapture,
	transcribeAndFormatAudio,
} from './voicePipelineService';
import {
	getVoicePreferences,
	isFreeVoiceTemplate,
	resolveEffectiveVoiceTemplate,
} from './voicePreferences';
import { VoiceRecordingController } from './voiceRecordingController';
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
import { VoiceStudioDraftService } from './voiceStudioDraftService';
import { VoiceTargetNoteBridge } from './voiceTargetNoteBridge';

export { replaceMarkdownBlockPreservingEol };

/**
 * Voice-to-Note 전체 세션 및 UI 라이프사이클 Facade 매니저
 */
export class VoiceNoteManager {
	private readonly plugin: LuminaPlugin;
	private readonly targetBridge: VoiceTargetNoteBridge;
	private readonly draftService: VoiceStudioDraftService;
	private readonly recordingController: VoiceRecordingController;
	private readonly overlayController: VoiceOverlayController;

	private isDestroyed = false;
	private pendingScanner: PendingVoiceScanner | null = null;
	private isProcessingPending = false;
	private hasInitializedStudioPreferences = false;

	/** 기존 테스트 호환용 내부 접근자 */
	private get recorder(): VoiceAudioRecorder | null {
		return this.recordingController.getRecorder();
	}

	private get activeSessionMode(): VoiceSessionMode {
		return this.recordingController.getActiveSessionMode();
	}

	private get liveTranscriber() {
		return this.recordingController.getLiveTranscriber();
	}

	private enqueueLiveChunkTranscription(wavBlob: Blob, offsetSec: number): void {
		this.recordingController.enqueueLiveChunkTranscription(wavBlob, offsetSec);
	}

	constructor(plugin: LuminaPlugin) {
		this.plugin = plugin;
		this.targetBridge = new VoiceTargetNoteBridge(plugin);
		this.draftService = new VoiceStudioDraftService(plugin, {
			isDestroyed: () => this.isDestroyed,
			resetSessionToIdle: (opts) => this.resetSessionToIdle(opts),
		});
		this.recordingController = new VoiceRecordingController({
			plugin,
			targetBridge: this.targetBridge,
			draftService: this.draftService,
			isDestroyed: () => this.isDestroyed,
			ensureOverlayMounted: () => this.ensureOverlayMounted(),
			resetSessionToIdle: (opts) => this.resetSessionToIdle(opts),
			handlePipelineError: (err) => this.handlePipelineError(err),
			saveDeferredVoiceNote: (blob, filename, templateId, audioFolder, sessionMode) =>
				this.saveDeferredVoiceNote(blob, filename, templateId, audioFolder, sessionMode),
			runTranscriptionAndFormattingPipeline: (params) =>
				this.runTranscriptionAndFormattingPipeline(params),
		});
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

	/** 열린 모든 마크다운 노트의 우측 상단 헤더 액션 바에 마이크 버튼을 중복 없이 주입합니다. */
	syncMarkdownViewActions(): void {
		this.overlayController.syncMarkdownViewActions();
	}

	/** Voice Studio 탭의 화면 표시 여부를 동기화합니다. */
	syncStudioVisibility(): void {
		this.overlayController.syncStudioVisibility();
	}

	/** 주어진 마크다운 파일 경로가 현재 설정된 커스텀 음성 템플릿 파일과 동일한지 판별합니다. */
	isCustomTemplateFilePath(path: string | null | undefined): boolean {
		return this.draftService.isCustomTemplateFilePath(path);
	}

	/**
	 * 유휴·미저장 초안 부재 상태에서 최초 1회만 스튜디오의 초기 템플릿·저장 방식·대상 노트를 사용자 설정과 동기화합니다.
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

	/** 전용 Voice Studio 메인 탭을 엽니다. */
	async openStudioView(options?: { vaultAudioFile?: TFile }): Promise<void> {
		if (!canUseFeature('voice-note') || this.isDestroyed) return;

		this.syncInitialStudioPreferences();

		await activateMainView(this.plugin.app.workspace, VOICE_STUDIO_VIEW_TYPE);
		this.syncStudioVisibility();

		if (options?.vaultAudioFile) {
			await this.transcribeVaultFile(options.vaultAudioFile, { sessionMode: 'studio-draft' });
		}
	}

	/** 녹음 상태를 토글합니다. */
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

	/** 오늘 데일리노트에 Daily Journal 템플릿으로 음성 저널 녹음을 시작합니다. */
	async startDailyJournalRecording(): Promise<void> {
		await this.startRecording({
			outputTargetOverride: 'daily-note',
			templateOverride: 'daily-journal',
		});
	}

	/** 실시간 마이크 녹음을 시작합니다. */
	async startRecording(options?: {
		outputTargetOverride?: VoiceOutputTarget;
		templateOverride?: VoiceTemplateId;
		sessionMode?: VoiceSessionMode;
		targetView?: MarkdownView;
	}): Promise<void> {
		await this.recordingController.startRecording(options);
	}

	/** 녹음 일시정지 */
	pauseRecording(): void {
		this.recordingController.pauseRecording();
	}

	/** 일시정지된 녹음 재개 */
	resumeRecording(): void {
		this.recordingController.resumeRecording();
	}

	/** 실시간 자막 패널 표시 여부를 기록합니다. */
	setCaptionsEnabled(enabled: boolean): void {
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

	/** 녹음을 취소하고 마이크/임시 데이터를 즉시 정리합니다. */
	cancelRecording(): void {
		this.recordingController.cancelRecording();
	}

	/** 진행 중인 녹음을 완료하고 STT + LLM 정리 및 노트 반영을 수행합니다. */
	async stopAndProcess(): Promise<void> {
		await this.recordingController.stopAndProcess();
	}

	/** 볼트에 이미 존재하는 오디오 파일을 스마트 노트로 변환합니다. */
	async transcribeVaultFile(
		file: TFile,
		options?: { sessionMode?: VoiceSessionMode },
	): Promise<void> {
		const mimeType = mimeFromAudioExtension(file.extension);
		await this.transcribeAudioSource({
			sessionMode: options?.sessionMode,
			shouldForceDeferred: (prefs) => {
				if (!Platform.isMobile || file.stat.size <= DEFAULT_MAX_API_AUDIO_BYTES) {
					return false;
				}
				let maxApiBytes = DEFAULT_MAX_API_AUDIO_BYTES;
				try {
					const engine = resolveSttEngine(
						this.plugin.app,
						this.plugin.settings.connections.providers,
						prefs,
					);
					maxApiBytes = engine.maxDirectAudioBytes ?? DEFAULT_MAX_API_AUDIO_BYTES;
				} catch {
					// 엔진 해석 실패 시 기본 상한으로 보수적 판별
				}
				return exceedsMobileAudioSplitLimit(
					file.stat.size,
					mimeType,
					file.name,
					maxApiBytes,
				);
			},
			saveDeferred: ({ templateId, sessionMode, forcedByMobileLimit }) =>
				saveDeferredVoiceNote(this.createPendingContext(), {
					existingAudioVaultPath: file.path,
					templateId,
					sessionMode,
					noticeMessage: forcedByMobileLimit
						? t('voiceNote.notices.mobileLargeAudioDeferred')
						: undefined,
				}),
			loadImmediateAudio: async () => {
				const binary = await this.plugin.app.vault.readBinary(file);
				const blob = new Blob([binary], { type: mimeType });
				return { blob, filename: file.name, existingAudioVaultPath: file.path };
			},
		});
	}

	/** 로컬에서 업로드 또는 드롭된 오디오 파일을 변환하거나 모바일 지연 저장합니다. */
	async transcribeUploadedFile(
		file: File,
		options?: { sessionMode?: VoiceSessionMode },
	): Promise<void> {
		const uploadFilename = file.name || `upload_${formatDateStampForFile(new Date())}.m4a`;
		await this.transcribeAudioSource({
			sessionMode: options?.sessionMode,
			saveDeferred: ({ templateId, audioFolder, sessionMode }) =>
				this.saveDeferredVoiceNote(file, uploadFilename, templateId, audioFolder, sessionMode),
			loadImmediateAudio: async () => ({
				blob: file,
				filename: uploadFilename,
				existingAudioVaultPath: null,
			}),
		});
	}

	/** 시스템 파일 선택기를 열어 로컬 오디오 파일을 업로드·변환합니다. */
	openAudioFilePicker(options?: { sessionMode?: VoiceSessionMode }): void {
		this.overlayController.openAudioFilePicker((file) => {
			void this.transcribeUploadedFile(file, options);
		});
	}

	/** 비정상 종료로 남은 미완료 녹음 백업을 복구해 노트로 변환합니다. */
	async recoverUnfinishedSession(options?: { sessionMode?: VoiceSessionMode }): Promise<void> {
		await recoverUnfinishedVoiceSession(this.createRecoveryContext(), options);
	}

	/** 스튜디오 초안(`voiceStore.draft`)을 사용자가 선택한 저장 대상에 실제 기록합니다. */
	async saveStudioDraft(): Promise<boolean> {
		return this.draftService.saveStudioDraft();
	}

	/** 스튜디오 초안을 폐기하고 복구 백업을 정리합니다. */
	async discardStudioDraft(): Promise<void> {
		await this.draftService.discardStudioDraft();
	}

	/** 미완료 녹음 백업을 STT API 호출 없이 원본 오디오 + 대기 마커 노트로 볼트에 저장합니다. */
	async saveUnfinishedSessionOnly(options?: { sessionMode?: VoiceSessionMode }): Promise<void> {
		await saveUnfinishedVoiceSessionOnly(this.createRecoveryContext(), options);
	}

	/** 미완료 백업 세션 폐기 */
	async discardUnfinishedSession(): Promise<void> {
		await discardUnfinishedVoiceSession(() => this.unmountOverlayIfIdle());
	}

	/** 생성 직후 검토 바에서 다른 템플릿으로 즉시 재정리합니다. */
	async reprocessWithTemplate(templateId: VoiceTemplateId): Promise<void> {
		await reprocessVoiceReviewWithTemplate(this.createReviewContext(), templateId);
	}

	/** 무료 5분 녹음 제한 인라인 힌트에서 Lumina Pro 안내 모달을 엽니다. */
	openProUpgradeForFreeLimit(): void {
		openProUpgradeModal(this.plugin.app, {
			focusFeature: 'voice-note',
			reasonMessage: t('voiceNote.proLimitReviewHint'),
			forceModal: true,
		});
	}

	/** 검토 바의 무료 녹음 제한 인라인 힌트를 닫습니다. */
	dismissFreeLimitHint(): void {
		patchVoiceState({ stoppedByFreeLimit: false });
	}

	/** 무료 티어 위키링크 힌트 배지에서 Lumina Pro 안내 모달을 엽니다. */
	openProUpgradeForWikiLinkHint(count: number): void {
		openProUpgradeModal(this.plugin.app, {
			focusFeature: 'voice-note',
			reasonMessage: t('proUpgrade.contextVoiceWikiLinkHint', { count }),
			forceModal: true,
		});
	}

	/** 검토 바의 무료 위키링크 힌트 배지를 닫습니다. */
	dismissWikiLinkHint(): void {
		patchVoiceState({ wikiLinkHintDismissed: true });
	}

	/** 현재 검토 중인 음성 노트의 대상 마크다운 파일을 엽니다. */
	async openReviewTargetNote(): Promise<void> {
		await this.targetBridge.openReviewTargetNote(
			() => this.isDestroyed,
			() => this.overlayController.syncReviewTargetVisibility(),
		);
	}

	/** 현재 검토 결과를 최종 확정하고 후처리 바를 닫습니다. */
	applyReview(): void {
		applyVoiceReview(() => this.unmountOverlayIfIdle());
	}

	/** AI 요약 없이 원본 전사 텍스트만 남기도록 교체합니다. */
	async replaceWithRawTranscriptOnly(): Promise<void> {
		await replaceVoiceReviewWithRawTranscript(this.createReviewContext());
	}

	/** 방금 삽입·생성한 음성 노트 결과를 완전히 되돌립니다. */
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
		this.resetSessionToIdle({ clearError: true });
	}

	/** 데스크톱 동기화 대기 음성 배너 닫기 */
	dismissPendingBanner(): void {
		patchVoiceState({ pendingBannerDismissed: true });
		this.unmountOverlayIfIdle();
	}

	/** 데스크톱에서 동기화된 모든 준비 완료 대기 음성 노트를 순차 변환합니다. */
	async processAllPendingItems(): Promise<void> {
		await processAllPendingVoiceItems(this.createPendingContext());
	}

	/** 단일 대기 음성 항목을 변환해 해당 마크다운 노트의 마커 위치에 제자리 반영합니다. */
	async processPendingItem(
		item: PendingVoiceItem,
		options: { showReviewBar?: boolean; manageLifecycle?: boolean } = {},
	): Promise<boolean> {
		return processPendingVoiceItem(this.createPendingContext(), item, options);
	}

	/** 매니저의 모든 리소스를 즉시 해제합니다. */
	destroy(): void {
		this.isDestroyed = true;
		this.draftService.reset();
		this.isProcessingPending = false;
		this.hasInitializedStudioPreferences = false;
		this.pendingScanner?.destroy();
		this.pendingScanner = null;
		this.recordingController.destroy();
		this.targetBridge.clearTargetSnapshot(true);
		this.overlayController.destroy();
		resetVoiceStore();
	}

	// ─── Internal Helpers ──────────────────────────────────────────────────────

	private async transcribeAudioSource(params: {
		sessionMode?: VoiceSessionMode;
		shouldForceDeferred?: (prefs: ReturnType<typeof getVoicePreferences>) => boolean;
		saveDeferred: (args: {
			templateId: VoiceTemplateId;
			audioFolder: string;
			sessionMode: VoiceSessionMode;
			forcedByMobileLimit?: boolean;
		}) => Promise<void>;
		loadImmediateAudio: () => Promise<{
			blob: Blob;
			filename: string;
			existingAudioVaultPath: string | null;
		}>;
	}): Promise<void> {
		if (!canUseFeature('voice-note') || this.isDestroyed) return;
		if (this.recordingController.isSessionBusy()) {
			new Notice(t('voiceNote.notices.sessionAlreadyActive'));
			return;
		}

		this.recordingController.setPreparingSession(true);
		try {
			const prefs = getVoicePreferences(this.plugin.settings);
			const sessionMode: VoiceSessionMode = params.sessionMode ?? 'quick-insert';
			const baseDeferred = shouldUseDeferredCapture(
				this.plugin.app,
				this.plugin.settings.connections.providers,
				prefs,
			);
			const forcedByMobileLimit = !baseDeferred && Boolean(params.shouldForceDeferred?.(prefs));
			const isDeferred = baseDeferred || forcedByMobileLimit;
			const outputTarget: VoiceOutputTarget =
				sessionMode === 'studio-draft' ? 'auto' : prefs.outputTarget;

			const resolveTemplateId = (): VoiceTemplateId => {
				const requestedTemplate =
					sessionMode === 'studio-draft' ? getVoiceState().templateId : prefs.defaultTemplate;
				return resolveEffectiveVoiceTemplate(requestedTemplate, canUseProFeature('voice-note'));
			};

			if (isDeferred) {
				if (
					sessionMode === 'studio-draft' &&
					getVoiceState().studioSaveMode === 'existing-note' &&
					!this.draftService.hasValidStudioExistingTarget()
				) {
					new Notice(t('voiceNote.studio.selectExistingNoteNotice'));
					return;
				}

				if (this.draftService.hasUnsavedStudioDraft()) {
					const confirmed = await this.draftService.confirmOverwriteUnsavedDraft();
					if (!confirmed || this.isDestroyed) return;
					patchVoiceState({ draft: null, reviewResult: null });
				}

				this.recordingController.setSessionContext(sessionMode, outputTarget);
				this.targetBridge.prepareAudioSourceTarget(sessionMode, outputTarget);

				await params.saveDeferred({
					templateId: resolveTemplateId(),
					audioFolder: prefs.audioFolder,
					sessionMode,
					forcedByMobileLimit,
				});
				this.recordingController.resetSessionMode();
				const currentStatus = getVoiceState().status;
				if (
					currentStatus === 'review' ||
					currentStatus === 'error' ||
					getVoiceState().sessionMode !== 'quick-insert'
				) {
					this.resetSessionToIdle({ clearError: true });
				}
				return;
			}

			const { blob, filename, existingAudioVaultPath } = await params.loadImmediateAudio();
			const allowed = await this.checkFreeAudioDurationAllowed(blob);
			if (!allowed || this.isDestroyed) return;

			if (this.draftService.hasUnsavedStudioDraft()) {
				const confirmed = await this.draftService.confirmOverwriteUnsavedDraft();
				if (!confirmed || this.isDestroyed) return;
				patchVoiceState({ draft: null, reviewResult: null });
			}

			this.recordingController.setSessionContext(sessionMode, outputTarget);
			this.targetBridge.prepareAudioSourceTarget(sessionMode, outputTarget);

			patchVoiceState({
				quickInsertTargetPath:
					sessionMode === 'quick-insert'
						? (this.targetBridge.getTargetFile()?.path ?? null)
						: null,
				quickInsertOutputTarget:
					sessionMode === 'quick-insert' ? this.recordingController.getActiveOutputTarget() : 'auto',
			});

			this.ensureOverlayMounted();
			this.recordingController.setAbortController(new AbortController());

			await this.runTranscriptionAndFormattingPipeline({
				blob,
				filename,
				templateId: resolveTemplateId(),
				userMemoDiff: '',
				precomputedSegments: [],
				existingAudioVaultPath,
				sessionMode,
			});
		} catch (err: unknown) {
			this.handlePipelineError(err);
		} finally {
			this.recordingController.setPreparingSession(false);
		}
	}

	private resetSessionToIdle(options?: {
		clearTargetContext?: boolean;
		clearLiveCaptions?: boolean;
		clearDraft?: boolean;
		clearReview?: boolean;
		clearStudioMemo?: boolean;
		clearStudioNoteTitle?: boolean;
		clearRecoverable?: boolean;
		clearHints?: boolean;
		clearError?: boolean;
	}): void {
		this.recordingController.resetFlags();
		if (options?.clearTargetContext) {
			this.targetBridge.clearTargetSnapshot(true);
		}

		patchVoiceState({
			status: 'idle',
			sessionMode: 'quick-insert',
			quickInsertTargetPath: null,
			quickInsertOutputTarget: 'auto',
			elapsedSec: 0,
			audioLevel: 0,
			progressStep: 0,
			progressDetail: '',
			isDeferredCapture: false,
			freeLimitExceeded: false,
			recordingInterrupted: false,
			...(options?.clearLiveCaptions ? { liveSegments: [], liveSttError: null } : {}),
			...(options?.clearDraft ? { draft: null } : {}),
			...(options?.clearReview ? { reviewResult: null } : {}),
			...(options?.clearStudioMemo ? { studioMemo: '' } : {}),
			...(options?.clearStudioNoteTitle ? { studioNoteTitle: '' } : {}),
			...(options?.clearRecoverable ? { hasRecoverableSession: false } : {}),
			...(options?.clearHints
				? { stoppedByFreeLimit: false, wikiLinkHintDismissed: false }
				: {}),
			...(options?.clearError ? { errorMessage: null, liveSttError: null } : {}),
		});
		this.unmountOverlayIfIdle();
	}

	private createCommonLifecycleCallbacks() {
		return {
			plugin: this.plugin,
			isDestroyed: () => this.isDestroyed,
			ensureOverlayMounted: () => this.ensureOverlayMounted(),
			unmountOverlayIfIdle: () => this.unmountOverlayIfIdle(),
			setAbortController: (ac: AbortController | null) =>
				this.recordingController.setAbortController(ac),
			resetSessionMode: () => this.recordingController.resetSessionMode(),
			confirmOverwriteUnsavedDraft: (opts?: { clearBackup?: boolean }) =>
				this.draftService.confirmOverwriteUnsavedDraft(opts),
		};
	}

	private createRecoveryContext(): VoiceRecoveryContext {
		const common = this.createCommonLifecycleCallbacks();
		return {
			plugin: common.plugin,
			isDestroyed: common.isDestroyed,
			setTargetContext: (file, editor) => {
				this.recordingController.resetOutputTarget();
				this.targetBridge.setTargetContext(file, editor);
			},
			ensureOverlayMounted: common.ensureOverlayMounted,
			unmountOverlayIfIdle: common.unmountOverlayIfIdle,
			setAbortController: common.setAbortController,
			checkFreeAudioDurationAllowed: (blob, knownDurationSec) =>
				this.checkFreeAudioDurationAllowed(blob, knownDurationSec),
			runTranscriptionAndFormattingPipeline: (params) =>
				this.runTranscriptionAndFormattingPipeline(params),
			saveDeferredVoiceNote: (blob, filename, templateId, audioFolder, sessionMode) =>
				this.saveDeferredVoiceNote(blob, filename, templateId, audioFolder, sessionMode),
			resetSessionMode: common.resetSessionMode,
			confirmOverwriteUnsavedDraft: () =>
				common.confirmOverwriteUnsavedDraft({ clearBackup: false }),
			hasValidStudioExistingTarget: () => this.draftService.hasValidStudioExistingTarget(),
		};
	}

	private createReviewContext(): VoiceReviewContext {
		return {
			plugin: this.plugin,
			getTargetEditor: () => this.targetBridge.resolveSafeReviewTargetEditor(),
			setAbortController: (ac) => this.recordingController.setAbortController(ac),
			handlePipelineError: (err) => this.handlePipelineError(err),
			unmountOverlayIfIdle: () => this.unmountOverlayIfIdle(),
		};
	}

	private createPendingContext(): PendingVoiceProcessorContext {
		const common = this.createCommonLifecycleCallbacks();
		return {
			plugin: common.plugin,
			isDestroyed: common.isDestroyed,
			ensureOverlayMounted: common.ensureOverlayMounted,
			unmountOverlayIfIdle: common.unmountOverlayIfIdle,
			getPendingScanner: () => this.pendingScanner,
			getAbortController: () => this.recordingController.getAbortController(),
			setAbortController: common.setAbortController,
			getIsProcessingPending: () => this.isProcessingPending,
			setIsProcessingPending: (value) => {
				this.isProcessingPending = value;
			},
			getOrCreateSttEngine: (prefs) => this.recordingController.getOrCreateSttEngine(prefs),
			setReviewTarget: (file) => this.targetBridge.setReviewTarget(file),
			handlePipelineError: (err) => this.handlePipelineError(err),
			writeDeferredBlock: async (block, sessionModeOverride) => {
				const effectiveMode =
					sessionModeOverride ?? this.recordingController.getActiveSessionMode();
				if (effectiveMode === 'studio-draft') {
					await this.targetBridge.writeResultToStudioTarget(block, () =>
						this.draftService.resolveStudioExistingTargetPath(),
					);
					return;
				}
				await this.targetBridge.writeResultToNote(
					block,
					this.recordingController.getActiveOutputTarget(),
				);
			},
			confirmOverwriteUnsavedDraft: () => common.confirmOverwriteUnsavedDraft(),
			resetSessionMode: common.resetSessionMode,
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
		const signal = this.recordingController.getAbortController()?.signal;
		const sessionMode = params.sessionMode ?? this.recordingController.getActiveSessionMode();
		const isStudioDraft = sessionMode === 'studio-draft';

		patchVoiceState({
			status: 'transcribing',
			sessionMode,
			audioLevel: 0,
			lastSavedNote: null,
			progressStep: 1,
			progressDetail: t('voiceNote.progress.stepTranscribing'),
		});

		try {
			const output = await transcribeAndFormatAudio({
				plugin: this.plugin,
				...params,
				targetFile: isStudioDraft ? null : this.targetBridge.getTargetFile(),
				prefs,
				signal,
				deferAudioSave: isStudioDraft && !params.existingAudioVaultPath,
				allowFrontmatterOverride: isStudioDraft ? true : undefined,
				titleOverride: isStudioDraft ? this.draftService.resolveStudioDraftTitle() : undefined,
				isDestroyed: () => this.isDestroyed,
				getOrCreateSttEngine: (p) => this.recordingController.getOrCreateSttEngine(p),
			});

			if (!output) {
				if (signal?.aborted || this.isDestroyed) return false;
				this.resetSessionToIdle({ clearHints: true });
				new Notice(t('voiceNote.notices.noAudioRecorded'));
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

			const writeResult = await this.targetBridge.writeResultToNote(
				output.finalMarkdown,
				this.recordingController.getActiveOutputTarget(),
			);
			this.recordingController.resetOutputTarget();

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
			this.resetSessionToIdle();
			return;
		}
		if (err instanceof MobileAudioSplitLimitError) {
			const userMsg = t('voiceNote.notices.mobileAudioTooLargeForSplit');
			debugLogger.logWarn('voice', err.message);
			new Notice(userMsg, 7000);
			patchVoiceState({
				status: 'error',
				templateId: restoredTemplateId,
				errorMessage: userMsg,
				progressStep: 0,
				progressDetail: '',
			});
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

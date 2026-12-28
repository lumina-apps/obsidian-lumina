<script lang="ts">
	import { Platform, normalizePath } from "obsidian";
	import type LuminaPlugin from "../../../main";
	import {
		FREE_MAX_VOICE_DURATION_SEC,
		hasProFeature,
	} from "../../../core/store/entitlementStore";
	import { patchVoiceState, voiceStore } from "../../../core/store/voiceStore";
	import { getDailyNotePath } from "../../../core/vault/dailyNoteService";
	import { tStore } from "../../../shared/locales/index";
	import type {
		ResolvedVoiceSttInfo,
		VoiceNotePreferences,
		VoiceStudioSaveMode,
		VoiceTemplateId,
	} from "../../../shared/types/voice.types";
	import BatchFolderSelect from "../../../shared/ui/BatchFolderSelect.svelte";
	import { icon } from "../../../shared/utils/iconAction";
	import { VaultMarkdownSuggestModal } from "../../../shared/utils/vaultMarkdownSuggestModal";
	import { listVaultFolders } from "../../../shared/utils/vaultQueryUtils";
	import {
		formatVoiceCustomTemplateError,
		validateVoiceCustomTemplatePath,
	} from "../llm/voiceCustomTemplate";
	import { formatTimestamp } from "../llm/voicePrompts";
	import type { VoiceNoteManager } from "../voiceManager";
	import { resolveVoiceNewNotePath } from "../voiceNoteWriter";
	import {
		isFreeVoiceTemplate,
		LOCAL_WHISPER_LANGUAGE_PRESETS,
		normalizeWhisperLanguageCode,
		resolveEffectiveLocalWhisperLanguage,
		resolveEffectiveVoiceTemplate,
		updateVoicePreferences,
	} from "../voicePreferences";
	import { VOICE_AUDIO_EXTENSIONS, VaultAudioSuggestModal } from "./VaultAudioSuggestModal";
	import VoiceCustomTemplateBar from "./VoiceCustomTemplateBar.svelte";
	import { dispatchVoiceDropPayload, isFileOrVaultDrag } from "./voiceDropUtils";

	let {
		plugin,
		manager,
		prefs,
		sttInfo,
		previewTemplateId = null,
		customTemplatePath = "",
		isCreatingStarter = false,
		isPanelDropActive = false,
		onDropHandled,
		onPreviewTemplateChange,
		onCustomTemplatePathInput,
		onCustomTemplatePathCommit,
		onPickCustomTemplate,
		onCreateStarterTemplate,
	}: {
		plugin: LuminaPlugin;
		manager: VoiceNoteManager;
		prefs: Required<VoiceNotePreferences>;
		sttInfo: ResolvedVoiceSttInfo | null;
		previewTemplateId?: VoiceTemplateId | null;
		customTemplatePath?: string;
		isCreatingStarter?: boolean;
		isPanelDropActive?: boolean;
		onDropHandled?: () => void;
		onPreviewTemplateChange?: (id: VoiceTemplateId | null) => void;
		onCustomTemplatePathInput?: (path: string) => void;
		onCustomTemplatePathCommit?: (path: string) => void;
		onPickCustomTemplate?: () => void;
		onCreateStarterTemplate?: () => void | Promise<void>;
	} = $props();

	const state = $derived($voiceStore);
	const isProVoice = hasProFeature("voice-note");
	const isMobile = typeof Platform !== "undefined" && Boolean(Platform?.isMobile);
	const isDeferredModeOnMobile = $derived(
		isMobile && (prefs.mobileCaptureMode === "defer-to-desktop" || sttInfo === null),
	);

	const isRecordingOrPaused = $derived(
		state.status === "recording" || state.status === "paused",
	);
	const isProcessing = $derived(
		state.status === "transcribing" || state.status === "processing",
	);
	// 재정리 오류(status === "error") 중 초안/검토 결과가 남아 있으면 검토 컨텍스트 잠금을 유지
	const isReview = $derived(
		state.status === "review" ||
			(state.status === "error" && (state.draft !== null || state.reviewResult !== null)),
	);
	const isBusy = $derived(isRecordingOrPaused || isProcessing);

	// 상태별 정밀 잠금 정책:
	// - 로컬 음성 언어: 녹음/일시정지/변환/검토(초안 보존 오류 포함) 중 잠금 (실시간 자막 언어 혼선 및 검토 중 무효 변경 방지)
	// - 좌측 템플릿·커스텀 경로: 변환/검토(초안 보존 오류 포함) 중 잠금 (녹음/일시정지 중에는 완료 시 반영되므로 허용, 검토 중에는 우측 재정리 드롭다운 사용)
	// - 저장 방식·폴더·제목: 변환/정리 중, 빠른 삽입 진행 중, 이미 노트에 반영된 검토(보존 오류 포함) 중에는 잠금
	// - 원본 스크립트 포함 토글: 변환/정리 중에만 잠금 (빠른 삽입 완료 및 재정리에도 실제 반영됨)
	const isLocalLangLocked = $derived(isRecordingOrPaused || isProcessing || isReview);
	const isTemplateLocked = $derived(isProcessing || isReview);
	const isQuickInsertActive = $derived(
		(isRecordingOrPaused || isProcessing) && state.sessionMode === "quick-insert",
	);
	const isAppliedQuickReview = $derived(
		isReview && state.draft === null && state.reviewResult !== null,
	);
	const isSaveTargetLocked = $derived(
		isProcessing || isQuickInsertActive || isAppliedQuickReview,
	);
	const isOutputOptionLocked = $derived(isProcessing);

	const freeRemainingSec = $derived(Math.max(0, FREE_MAX_VOICE_DURATION_SEC - state.elapsedSec));
	const isFreeLimitWarning = $derived(
		!$isProVoice &&
			!state.isDeferredCapture &&
			!state.freeLimitExceeded &&
			state.elapsedSec >= FREE_MAX_VOICE_DURATION_SEC - 30 &&
			state.elapsedSec < FREE_MAX_VOICE_DURATION_SEC,
	);
	const isFreeLimitExtended = $derived(
		!$isProVoice && !state.isDeferredCapture && state.freeLimitExceeded,
	);

	const barWeights = [0.4, 0.65, 0.9, 1.0, 0.8, 0.95, 0.7, 0.85, 0.55, 0.45];
	// 드롭 안내 호버 툴팁에 표시할 지원 오디오 확장자 문자열
	const supportedAudioExtensionsLabel = Array.from(VOICE_AUDIO_EXTENSIONS)
		.map((ext) => `.${ext}`)
		.join(", ");

	let isDraggingOver = $state(false);
	let folderDraft = $state("");
	let dailyNotePathPreview = $state("");
	let vaultRevision = $state(0);
	let isCustomLocalLangMode = $state(false);
	let customLocalLangDraft = $state("");

	const localLangPresetSet = new Set(LOCAL_WHISPER_LANGUAGE_PRESETS.map((p) => p.code));
	const effectiveLocalLang = $derived.by(() => {
		void $tStore;
		return resolveEffectiveLocalWhisperLanguage(prefs);
	});
	const isPresetLocalLang = $derived(localLangPresetSet.has(effectiveLocalLang));
	const showCustomLocalLangInput = $derived(isCustomLocalLangMode || !isPresetLocalLang);
	const localLangSelectValue = $derived(showCustomLocalLangInput ? "__custom__" : effectiveLocalLang);

	$effect(() => {
		if (!isPresetLocalLang) {
			customLocalLangDraft = effectiveLocalLang;
		}
	});

	function persistLocalWhisperLanguage(rawCode: string): void {
		const normalized = normalizeWhisperLanguageCode(rawCode);
		const currentSaved = normalizeWhisperLanguageCode(
			plugin.settings.voiceNote?.localWhisperLanguage ?? prefs.localWhisperLanguage,
		);
		if (normalized !== currentSaved) {
			void updateVoicePreferences(plugin, { localWhisperLanguage: normalized });
		}
	}

	function handleLocalLangSelectChange(ev: Event): void {
		const val = (ev.currentTarget as HTMLSelectElement).value;
		if (val === "__custom__") {
			isCustomLocalLangMode = true;
			customLocalLangDraft = isPresetLocalLang ? "" : effectiveLocalLang;
			return;
		}
		isCustomLocalLangMode = false;
		customLocalLangDraft = "";
		persistLocalWhisperLanguage(val);
	}

	function commitCustomLocalLang(): void {
		const normalized = normalizeWhisperLanguageCode(customLocalLangDraft);
		if (!normalized) {
			isCustomLocalLangMode = false;
			customLocalLangDraft = "";
			persistLocalWhisperLanguage("");
			return;
		}
		customLocalLangDraft = normalized;
		if (localLangPresetSet.has(normalized)) {
			isCustomLocalLangMode = false;
		}
		persistLocalWhisperLanguage(normalized);
	}

	// 볼트 내 폴더 생성·삭제·이름변경 시 폴더 선택 목록을 즉시 갱신
	$effect(() => {
		const vault = plugin.app?.vault;
		if (!vault || typeof vault.on !== "function" || typeof vault.offref !== "function") {
			return;
		}
		const bump = () => {
			vaultRevision += 1;
		};
		const refs = [
			vault.on("create", bump),
			vault.on("delete", bump),
			vault.on("rename", bump),
		];
		return () => {
			for (const ref of refs) {
				vault.offref(ref);
			}
		};
	});

	const vaultFolders = $derived.by(() => {
		void vaultRevision;
		return listVaultFolders(plugin.app);
	});

	// 설정 저장 폴더가 외부에서 바뀔 때 입력칸 동기화
	$effect(() => {
		folderDraft = prefs.noteFolder;
	});

	// 오늘 데일리노트 경로를 파일 생성 없이 비동기 조회
	$effect(() => {
		const needsDailyPath =
			state.studioSaveMode === "daily-note" ||
			(isQuickInsertActive && state.quickInsertOutputTarget === "daily-note") ||
			(isAppliedQuickReview &&
				!state.reviewResult?.createdNewFile &&
				Boolean(state.reviewResult?.targetFilePath));
		if (!needsDailyPath) {
			return;
		}
		let cancelled = false;
		void getDailyNotePath(plugin.app)
			.then((path) => {
				if (!cancelled) {
					dailyNotePathPreview = path;
				}
			})
			.catch(() => {
				if (!cancelled) {
					dailyNotePathPreview = "";
				}
			});
		return () => {
			cancelled = true;
		};
	});

	const normalizedCustomTemplatePath = $derived.by(() => {
		const raw = (customTemplatePath || prefs.customTemplatePath || "").trim();
		return raw ? normalizePath(raw) : "";
	});

	const safeLastActiveMarkdownPath = $derived(
		state.lastActiveMarkdownPath &&
			(!normalizedCustomTemplatePath ||
				normalizePath(state.lastActiveMarkdownPath) !== normalizedCustomTemplatePath)
			? state.lastActiveMarkdownPath
			: null,
	);

	const effectiveTargetNotePath = $derived.by(() => {
		if (state.studioTargetNotePath) {
			if (
				normalizedCustomTemplatePath &&
				normalizePath(state.studioTargetNotePath) === normalizedCustomTemplatePath
			) {
				return safeLastActiveMarkdownPath ?? "";
			}
			return state.studioTargetNotePath;
		}
		return safeLastActiveMarkdownPath ?? "";
	});

	// 빠른 삽입 진행·검토 중에는 스튜디오 기본 선택값(studioSaveMode) 대신 실제 반영 대상에 맞는 저장 방식을 표시
	const displayedSaveMode = $derived.by<VoiceStudioSaveMode>(() => {
		if (isAppliedQuickReview) {
			if (state.reviewResult?.createdNewFile) {
				return "new-note";
			}
			if (
				dailyNotePathPreview &&
				state.reviewResult?.targetFilePath &&
				state.reviewResult.targetFilePath === dailyNotePathPreview
			) {
				return "daily-note";
			}
			return "existing-note";
		}
		if (isQuickInsertActive) {
			if (state.quickInsertOutputTarget === "daily-note") {
				return "daily-note";
			}
			return state.quickInsertTargetPath ? "existing-note" : "new-note";
		}
		return state.studioSaveMode;
	});

	const displayedTargetNotePath = $derived.by(() => {
		if (isAppliedQuickReview) {
			return state.reviewResult?.targetFilePath ?? "";
		}
		if (isQuickInsertActive) {
			return state.quickInsertTargetPath ?? "";
		}
		return effectiveTargetNotePath;
	});

	const finalSavePathPreview = $derived.by(() => {
		if (isAppliedQuickReview) {
			return (
				state.reviewResult?.targetFilePath ||
				$tStore("voiceNote.studio.noExistingNoteSelected")
			);
		}
		if (isQuickInsertActive) {
			if (state.quickInsertOutputTarget === "daily-note") {
				const base = dailyNotePathPreview || $tStore("voiceNote.studio.dailyNotePathFallback");
				return prefs.dailyNoteHeading ? `${base} (# ${prefs.dailyNoteHeading})` : base;
			}
			if (state.quickInsertTargetPath) {
				return state.quickInsertTargetPath;
			}
			return resolveVoiceNewNotePath(plugin.app);
		}
		if (state.studioSaveMode === "daily-note") {
			const base = dailyNotePathPreview || $tStore("voiceNote.studio.dailyNotePathFallback");
			return prefs.dailyNoteHeading ? `${base} (# ${prefs.dailyNoteHeading})` : base;
		}
		if (state.studioSaveMode === "existing-note") {
			return effectiveTargetNotePath || $tStore("voiceNote.studio.noExistingNoteSelected");
		}
		return resolveVoiceNewNotePath(plugin.app, folderDraft, state.studioNoteTitle);
	});

	const audioPathPreview = $derived(
		prefs.audioStorageMode === "vault"
			? prefs.audioFolder
			: $tStore("voiceNote.studio.audioDiscardShort"),
	);

	const templateOptions = $derived<Array<{ id: VoiceTemplateId; label: string; locked: boolean }>>([
		{ id: "verbatim", label: $tStore("voiceNote.templates.verbatim"), locked: false },
		{ id: "clean", label: $tStore("voiceNote.templates.clean"), locked: false },
		{ id: "daily-journal", label: $tStore("voiceNote.templates.dailyJournal"), locked: false },
		{
			id: "meeting",
			label: $tStore("voiceNote.templates.meeting"),
			locked: !$isProVoice,
		},
		{
			id: "custom",
			label: $tStore("voiceNote.templates.custom"),
			locked: !$isProVoice,
		},
	]);

	const activeTemplateId = $derived(
		resolveEffectiveVoiceTemplate(state.templateId, $isProVoice),
	);

	const displayedTemplateId = $derived(previewTemplateId ?? activeTemplateId);

	// Pro 커스텀 템플릿 경로 실시간 검증 (볼트 파일 변경 시 자동 재평가)
	const customTemplateError = $derived.by(() => {
		void vaultRevision;
		void $tStore;
		if (!$isProVoice || displayedTemplateId !== "custom") return null;
		const validation = validateVoiceCustomTemplatePath(plugin.app, customTemplatePath);
		if (validation.ok) return null;
		return formatVoiceCustomTemplateError(validation.reason, validation.normalizedPath);
	});

	function handleTemplateClick(templateId: VoiceTemplateId): void {
		if (isTemplateLocked) return;
		if (!$isProVoice && !isFreeVoiceTemplate(templateId)) {
			if (onPreviewTemplateChange && state.status === "idle") {
				onPreviewTemplateChange(templateId);
				return;
			}
			manager.setTemplateId(templateId);
			return;
		}
		onPreviewTemplateChange?.(null);
		if (
			templateId === "custom" &&
			normalizedCustomTemplatePath &&
			state.studioTargetNotePath &&
			normalizePath(state.studioTargetNotePath) === normalizedCustomTemplatePath
		) {
			patchVoiceState({ studioTargetNotePath: safeLastActiveMarkdownPath });
		}
		manager.setTemplateId(templateId);
	}

	function handleSaveModeChange(mode: VoiceStudioSaveMode): void {
		if (isSaveTargetLocked) return;
		const currentTarget =
			state.studioTargetNotePath &&
			(!normalizedCustomTemplatePath ||
				normalizePath(state.studioTargetNotePath) !== normalizedCustomTemplatePath)
				? state.studioTargetNotePath
				: null;
		patchVoiceState({
			studioSaveMode: mode,
			...(mode === "existing-note"
				? { studioTargetNotePath: currentTarget ?? safeLastActiveMarkdownPath }
				: {}),
		});
	}

	function persistNoteFolder(rawFolder: string = folderDraft): void {
		const normalized = rawFolder.trim();
		const currentSaved = plugin.settings.voiceNote?.noteFolder?.trim() ?? prefs.noteFolder;
		if (normalized !== currentSaved) {
			void updateVoicePreferences(plugin, { noteFolder: normalized });
		}
	}

	function openVaultAudioPicker(): void {
		new VaultAudioSuggestModal(plugin.app, (file) => {
			void manager.transcribeVaultFile(file, { sessionMode: "studio-draft" });
		}).open();
	}

	function openExistingNotePicker(): void {
		if (isSaveTargetLocked) return;
		new VaultMarkdownSuggestModal(
			plugin.app,
			$tStore("voiceNote.studio.pickExistingNotePlaceholder"),
			(file) => {
				patchVoiceState({
					studioSaveMode: "existing-note",
					studioTargetNotePath: file.path,
				});
			},
		).open();
	}

	function handleDragOver(ev: DragEvent): void {
		if (isBusy) return;
		if (!isFileOrVaultDrag(plugin.app, ev.dataTransfer)) return;
		ev.preventDefault();
		if (ev.dataTransfer) {
			ev.dataTransfer.dropEffect = "copy";
		}
		isDraggingOver = true;
	}

	function handleDragLeave(ev: DragEvent): void {
		const current = ev.currentTarget as HTMLElement | null;
		const related = ev.relatedTarget as Node | null;
		if (related && current?.contains(related)) {
			return;
		}
		isDraggingOver = false;
	}

	function handleDrop(ev: DragEvent): void {
		isDraggingOver = false;
		onDropHandled?.();
		if (isBusy) return;
		const target = ev.target as HTMLElement | null;
		const isEditableTarget =
			target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement;
		if (isEditableTarget && !isFileOrVaultDrag(plugin.app, ev.dataTransfer)) {
			return;
		}
		if (dispatchVoiceDropPayload(plugin.app, manager, ev.dataTransfer)) {
			ev.preventDefault();
			ev.stopPropagation();
		}
	}
</script>

<aside class="lumina-vs-left">
	<!-- 1. 입력 카드 -->
	<section
		class="lumina-vs-card"
		class:is-drop-active={isDraggingOver || isPanelDropActive}
		aria-label={$tStore("voiceNote.studio.inputCardTitle")}
		ondragover={handleDragOver}
		ondragleave={handleDragLeave}
		ondrop={handleDrop}
	>
		<div class="lumina-vs-card__head">
			<span class="lumina-vs-card__title">{$tStore("voiceNote.studio.inputCardTitle")}</span>
			{#if isDeferredModeOnMobile}
				<span class="lumina-vs-badge">{$tStore("voiceNote.studio.deferredBadge")}</span>
			{/if}
		</div>

		{#if isProcessing}
			<div class="lumina-vs-processing">
				<span class="lumina-vs-spinner" aria-hidden="true"></span>
				<div class="lumina-vs-processing__meta">
					<div class="lumina-vs-processing__text">
						{state.progressDetail || $tStore("voiceNote.progress.stepTranscribing")}
					</div>
					<div class="lumina-vs-steps" aria-hidden="true">
						<span class="lumina-vs-step" class:is-active={state.progressStep >= 1}>1</span>
						<span class="lumina-vs-step-line" class:is-active={state.progressStep >= 2}></span>
						<span class="lumina-vs-step" class:is-active={state.progressStep >= 2}>2</span>
						<span class="lumina-vs-step-line" class:is-active={state.progressStep >= 3}></span>
						<span class="lumina-vs-step" class:is-active={state.progressStep >= 3}>3</span>
					</div>
				</div>
				<button
					type="button"
					class="lumina-vs-btn"
					onclick={() => manager.cancelRecording()}
				>
					{$tStore("common.cancel")}
				</button>
			</div>
		{:else if isRecordingOrPaused}
			<div class="lumina-vs-recorder">
				<div class="lumina-vs-recorder__status">
					<span class="lumina-vs-dot" class:is-paused={state.status === "paused"}></span>
					<div class="lumina-vs-waveform" aria-hidden="true">
						{#each barWeights as weight, i (i)}
							{@const pct =
								state.status === "recording"
									? Math.max(18, Math.min(100, Math.round(18 + state.audioLevel * weight * 82)))
									: 18}
							<span class="lumina-vs-bar" style="height: {pct}%"></span>
						{/each}
					</div>
					<span
						class="lumina-vs-timer"
						class:is-warning={isFreeLimitWarning}
						class:is-over-limit={isFreeLimitExtended}
					>
						{#if isFreeLimitExtended}
							{formatTimestamp(state.elapsedSec)}
						{:else}
							{formatTimestamp(state.elapsedSec)}{#if !$isProVoice && !state.isDeferredCapture} / {formatTimestamp(FREE_MAX_VOICE_DURATION_SEC)}{/if}
						{/if}
					</span>
				</div>

				{#if isFreeLimitWarning}
					<div class="lumina-vs-limit-note is-warning">
						{$tStore("voiceNote.recorder.freeLimitWarningBadge", { sec: freeRemainingSec })}
					</div>
				{:else if isFreeLimitExtended}
					<div class="lumina-vs-limit-note is-over-limit">
						{$tStore("voiceNote.recorder.freeLimitExtendedBadge")}
					</div>
				{/if}

				<div class="lumina-vs-recorder__controls">
					{#if state.status === "recording"}
						<button
							type="button"
							class="lumina-vs-btn"
							onclick={() => manager.pauseRecording()}
						>
							<span class="lumina-vs-btn__icon" use:icon={"pause"} aria-hidden="true"></span>
							<span>{$tStore("common.pause")}</span>
						</button>
					{:else}
						<button
							type="button"
							class="lumina-vs-btn"
							onclick={() => manager.resumeRecording()}
						>
							<span class="lumina-vs-btn__icon" use:icon={"play"} aria-hidden="true"></span>
							<span>{$tStore("common.resume")}</span>
						</button>
					{/if}

					<button
						type="button"
						class="lumina-vs-btn is-primary"
						onclick={() => void manager.stopAndProcess()}
					>
						{state.isDeferredCapture ? $tStore("common.save") : $tStore("common.done")}
					</button>

					<button
						type="button"
						class="lumina-vs-btn"
						onclick={() => manager.cancelRecording()}
						title={$tStore("common.cancel")}
						aria-label={$tStore("common.cancel")}
					>
						<span class="lumina-vs-btn__icon" use:icon={"x"} aria-hidden="true"></span>
					</button>
				</div>
			</div>
		{:else}
			<button
				type="button"
				class="lumina-vs-record-cta"
				onclick={() => void manager.startRecording({ sessionMode: "studio-draft" })}
			>
				<span class="lumina-vs-record-cta__icon" use:icon={"mic"} aria-hidden="true"></span>
				<span>{$tStore("voiceNote.studio.startRecordingBtn")}</span>
			</button>

			<div class="lumina-vs-secondary-actions">
				<button
					type="button"
					class="lumina-vs-btn"
					onclick={() => manager.openAudioFilePicker({ sessionMode: "studio-draft" })}
				>
					<span class="lumina-vs-btn__icon" use:icon={"upload"} aria-hidden="true"></span>
					<span>{$tStore("voiceNote.studio.uploadAudioBtn")}</span>
				</button>
				<button
					type="button"
					class="lumina-vs-btn"
					onclick={openVaultAudioPicker}
				>
					<span class="lumina-vs-btn__icon" use:icon={"file-audio"} aria-hidden="true"></span>
					<span>{$tStore("voiceNote.studio.vaultAudioBtn")}</span>
				</button>
			</div>

			<div
				class="lumina-vs-drop-hint"
				title={`${$tStore("voiceNote.studio.dropHint")} (${supportedAudioExtensionsLabel})`}
			>
				{$tStore("voiceNote.studio.dropHint")}
			</div>
		{/if}

		{#if sttInfo?.isLocal && !isDeferredModeOnMobile}
			<div class="lumina-vs-local-lang">
				<div class="lumina-vs-local-lang__row">
					<label class="lumina-vs-local-lang__label" for="lumina-vs-local-lang-select">
						<span class="lumina-vs-local-lang__icon" use:icon={"languages"} aria-hidden="true"></span>
						<span>{$tStore("voiceNote.studio.localLangLabel")}</span>
					</label>
					<select
						id="lumina-vs-local-lang-select"
						class="dropdown lumina-vs-local-lang__select"
						value={localLangSelectValue}
						disabled={isLocalLangLocked}
						onchange={handleLocalLangSelectChange}
					>
						{#each LOCAL_WHISPER_LANGUAGE_PRESETS as preset (preset.code)}
							<option value={preset.code}>{preset.label}</option>
						{/each}
						<option value="__custom__">{$tStore("voiceNote.studio.localLangCustomOption")}</option>
					</select>
				</div>
				{#if showCustomLocalLangInput}
					<input
						id="lumina-vs-local-lang-custom"
						type="text"
						class="lumina-vs-input lumina-vs-local-lang__custom"
						maxlength="10"
						disabled={isLocalLangLocked}
						placeholder={$tStore("voiceNote.studio.localLangCustomPlaceholder")}
						bind:value={customLocalLangDraft}
						onblur={commitCustomLocalLang}
						onkeydown={(ev) => {
							if (ev.key === "Enter") {
								commitCustomLocalLang();
							}
						}}
					/>
				{/if}
				<div
					class="lumina-vs-local-lang__hint"
					title={$tStore("voiceNote.studio.localLangHint")}
				>
					{$tStore("voiceNote.studio.localLangHint")}
				</div>
			</div>
		{/if}
	</section>

	<!-- 2. 템플릿 & 저장 위치 카드 -->
	<section class="lumina-vs-card" aria-label={$tStore("voiceNote.studio.outputCardTitle")}>
		<div class="lumina-vs-card__head">
			<span class="lumina-vs-card__title">{$tStore("voiceNote.studio.outputCardTitle")}</span>
			{#if isQuickInsertActive || isAppliedQuickReview}
				<span class="lumina-vs-badge">{$tStore("voiceNote.studio.quickInsertModeBadge")}</span>
			{/if}
		</div>

		{#if isQuickInsertActive || isAppliedQuickReview}
			<div class="lumina-vs-quick-insert-hint">
				{$tStore("voiceNote.studio.quickInsertLockedHint")}
			</div>
		{/if}

		<div class="lumina-vs-field">
			<span class="lumina-vs-label">{$tStore("voiceNote.settings.defaultTemplate.name")}</span>
			<div class="lumina-vs-chip-group" role="group">
				{#each templateOptions as opt (opt.id)}
					<button
						type="button"
						class="lumina-vs-tpl-chip"
						class:is-active={displayedTemplateId === opt.id}
						class:is-locked={opt.locked}
						aria-pressed={displayedTemplateId === opt.id}
						disabled={isTemplateLocked}
						onclick={() => handleTemplateClick(opt.id)}
					>
						<span>{opt.label}</span>
						{#if opt.locked && !isFreeVoiceTemplate(opt.id)}
							<span class="lumina-vs-lock" aria-hidden="true">🔒</span>
						{/if}
					</button>
				{/each}
			</div>
			{#if $isProVoice && displayedTemplateId === "custom" && onPickCustomTemplate && onCreateStarterTemplate && onCustomTemplatePathInput && onCustomTemplatePathCommit}
				<VoiceCustomTemplateBar
					{customTemplatePath}
					{customTemplateError}
					disabled={isTemplateLocked}
					{isCreatingStarter}
					onPathInput={onCustomTemplatePathInput}
					onPathCommit={onCustomTemplatePathCommit}
					{onPickCustomTemplate}
					{onCreateStarterTemplate}
					onSwitchToClean={() => handleTemplateClick("clean")}
				/>
			{/if}
		</div>

		<div class="lumina-vs-field">
			<span class="lumina-vs-label">{$tStore("voiceNote.studio.saveModeLabel")}</span>
			<div class="lumina-vs-segment" role="tablist">
				<button
					type="button"
					role="tab"
					class="lumina-vs-segment__btn"
					class:is-active={displayedSaveMode === "new-note"}
					aria-selected={displayedSaveMode === "new-note"}
					disabled={isSaveTargetLocked}
					onclick={() => handleSaveModeChange("new-note")}
				>
					{$tStore("voiceNote.studio.saveModeNew")}
				</button>
				<button
					type="button"
					role="tab"
					class="lumina-vs-segment__btn"
					class:is-active={displayedSaveMode === "daily-note"}
					aria-selected={displayedSaveMode === "daily-note"}
					disabled={isSaveTargetLocked}
					onclick={() => handleSaveModeChange("daily-note")}
				>
					{$tStore("voiceNote.studio.saveModeDaily")}
				</button>
				<button
					type="button"
					role="tab"
					class="lumina-vs-segment__btn"
					class:is-active={displayedSaveMode === "existing-note"}
					aria-selected={displayedSaveMode === "existing-note"}
					disabled={isSaveTargetLocked}
					onclick={() => handleSaveModeChange("existing-note")}
				>
					{$tStore("voiceNote.studio.saveModeExisting")}
				</button>
			</div>
		</div>

		{#if displayedSaveMode === "new-note"}
			<div class="lumina-vs-field">
				<label class="lumina-vs-label" for="lumina-vs-folder">
					{$tStore("voiceNote.settings.noteFolder.name")}
				</label>
				<BatchFolderSelect
					id="lumina-vs-folder"
					folders={vaultFolders}
					value={folderDraft}
					disabled={isSaveTargetLocked}
					placeholder={$tStore("voiceNote.settings.noteFolder.placeholder")}
					onChange={(val) => {
						folderDraft = val;
						if (val === "") {
							persistNoteFolder("");
						}
					}}
					onSelect={(selected) => {
						folderDraft = selected;
						persistNoteFolder(selected);
					}}
					onEnter={() => persistNoteFolder(folderDraft)}
					onBlur={() => persistNoteFolder(folderDraft)}
				/>
			</div>
			<div class="lumina-vs-field">
				<label class="lumina-vs-label" for="lumina-vs-title">
					{$tStore("voiceNote.studio.noteTitleLabel")}
				</label>
				<input
					id="lumina-vs-title"
					type="text"
					class="lumina-vs-input"
					disabled={isSaveTargetLocked}
					placeholder={$tStore("voiceNote.studio.noteTitlePlaceholder")}
					value={state.studioNoteTitle}
					oninput={(ev) =>
						patchVoiceState({
							studioNoteTitle: (ev.currentTarget as HTMLInputElement).value,
						})}
				/>
			</div>
		{:else if displayedSaveMode === "daily-note"}
			<div class="lumina-vs-target-box">
				<span class="lumina-vs-target-box__path">
					{dailyNotePathPreview || $tStore("voiceNote.studio.dailyNotePathFallback")}
				</span>
				{#if prefs.dailyNoteHeading}
					<span class="lumina-vs-target-box__sub">#{prefs.dailyNoteHeading}</span>
				{/if}
			</div>
		{:else}
			<button
				type="button"
				class="lumina-vs-target-picker"
				disabled={isSaveTargetLocked}
				onclick={openExistingNotePicker}
			>
				<span class="lumina-vs-btn__icon" use:icon={"file-text"} aria-hidden="true"></span>
				<span class="lumina-vs-target-picker__text">
					{displayedTargetNotePath || $tStore("voiceNote.studio.pickExistingNotePlaceholder")}
				</span>
			</button>
		{/if}

		<!-- 최종 저장 경로 미리보기 (노트 / 오디오 분리 2행 + 긴 경로 줄바꿈 허용) -->
		<div class="lumina-vs-path-preview">
			<div class="lumina-vs-path-row" title={finalSavePathPreview}>
				<span class="lumina-vs-path-row__label">
					<span class="lumina-vs-path-row__icon" use:icon={"file-text"} aria-hidden="true"></span>
					<span>{$tStore("voiceNote.studio.pathNoteLabel")}</span>
				</span>
				<span class="lumina-vs-path-row__value">{finalSavePathPreview}</span>
			</div>
			<div class="lumina-vs-path-row" title={audioPathPreview}>
				<span class="lumina-vs-path-row__label">
					<span class="lumina-vs-path-row__icon" use:icon={"file-audio"} aria-hidden="true"></span>
					<span>{$tStore("voiceNote.studio.pathAudioLabel")}</span>
				</span>
				<span class="lumina-vs-path-row__value">{audioPathPreview}</span>
			</div>
		</div>

		<!-- 출력 옵션 토글 -->
		<div class="lumina-vs-toggles">
			<label
				class="lumina-vs-toggle"
				class:is-disabled={isOutputOptionLocked}
				title={$tStore("voiceNote.settings.includeRawTranscript.desc")}
			>
				<input
					type="checkbox"
					checked={prefs.includeRawTranscript}
					disabled={isOutputOptionLocked}
					onchange={(ev) => {
						const checked = (ev.currentTarget as HTMLInputElement).checked;
						void updateVoicePreferences(plugin, { includeRawTranscript: checked });
					}}
				/>
				<span>{$tStore("voiceNote.studio.toggleRawTranscript")}</span>
			</label>
		</div>
	</section>
</aside>

<style>
	.lumina-vs-left {
		display: flex;
		flex-direction: column;
		gap: 12px;
		min-width: 0;
	}

	.lumina-vs-card {
		display: flex;
		flex-direction: column;
		gap: 10px;
		padding: 14px;
		border-radius: 10px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-secondary);
		transition: border-color 0.15s ease, background 0.15s ease;
	}

	.lumina-vs-card.is-drop-active {
		border-color: var(--interactive-accent);
		background: color-mix(in srgb, var(--interactive-accent) 8%, var(--background-secondary));
	}

	.lumina-vs-card__head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
	}

	.lumina-vs-card__title {
		font-size: var(--font-ui-small, 12.5px);
		font-weight: 600;
		color: var(--text-normal);
	}

	.lumina-vs-badge {
		padding: 2px 7px;
		border-radius: 999px;
		border: 1px solid color-mix(in srgb, var(--text-warning) 45%, transparent);
		background: color-mix(in srgb, var(--text-warning) 10%, var(--background-primary));
		color: var(--text-warning);
		font-size: 11px;
		font-weight: 500;
	}

	.lumina-vs-quick-insert-hint {
		padding: 6px 9px;
		border-radius: 6px;
		border: 1px solid color-mix(in srgb, var(--interactive-accent) 35%, transparent);
		background: color-mix(in srgb, var(--interactive-accent) 8%, var(--background-primary));
		color: var(--text-muted);
		font-size: 11.5px;
		line-height: 1.35;
	}

	button.lumina-vs-record-cta {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		gap: 8px;
		width: 100%;
		height: 44px;
		border-radius: 8px;
		border: none;
		background: var(--interactive-accent);
		color: var(--text-on-accent);
		font-size: 14px;
		font-weight: 600;
		cursor: pointer;
		box-shadow: none;
	}

	button.lumina-vs-record-cta:hover {
		background: var(--interactive-accent-hover, var(--interactive-accent));
	}

	.lumina-vs-record-cta__icon,
	.lumina-vs-btn__icon {
		display: inline-flex;
		align-items: center;
		flex-shrink: 0;
	}

	.lumina-vs-record-cta__icon :global(svg) {
		width: 17px;
		height: 17px;
	}

	.lumina-vs-btn__icon :global(svg) {
		width: 14px;
		height: 14px;
	}

	.lumina-vs-secondary-actions {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: 8px;
	}

	button.lumina-vs-btn {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		gap: 6px;
		height: 32px;
		padding: 0 10px;
		border-radius: 6px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-primary);
		color: var(--text-normal);
		font-size: 12px;
		cursor: pointer;
		box-shadow: none;
	}

	button.lumina-vs-btn:hover {
		background: var(--background-modifier-hover);
	}

	button.lumina-vs-btn.is-primary {
		background: var(--interactive-accent);
		border-color: var(--interactive-accent);
		color: var(--text-on-accent);
		font-weight: 600;
	}

	.lumina-vs-drop-hint {
		font-size: 11px;
		line-height: 1.35;
		color: var(--text-muted);
		text-align: center;
		padding-top: 2px;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.lumina-vs-local-lang {
		display: flex;
		flex-direction: column;
		gap: 5px;
		padding-top: 8px;
		border-top: 1px solid var(--background-modifier-border);
	}

	.lumina-vs-local-lang__row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
	}

	.lumina-vs-local-lang__label {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		font-size: 11.5px;
		font-weight: 500;
		color: var(--text-muted);
		white-space: nowrap;
		flex-shrink: 0;
	}

	.lumina-vs-local-lang__icon {
		display: inline-flex;
		align-items: center;
	}

	.lumina-vs-local-lang__icon :global(svg) {
		width: 13px;
		height: 13px;
	}

	.lumina-vs-local-lang__select {
		flex: 1 1 auto;
		min-width: 0;
		max-width: 190px;
		height: 28px;
		font-size: 12px;
	}

	.lumina-vs-local-lang__custom {
		font-family: var(--font-monospace);
		font-size: 12px;
	}

	.lumina-vs-local-lang__hint {
		font-size: 11px;
		line-height: 1.35;
		color: var(--text-muted);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.lumina-vs-recorder {
		display: flex;
		flex-direction: column;
		gap: 10px;
	}

	.lumina-vs-recorder__status {
		display: flex;
		align-items: center;
		gap: 10px;
		padding: 10px 12px;
		border-radius: 8px;
		background: var(--background-primary);
		border: 1px solid var(--background-modifier-border);
	}

	.lumina-vs-dot {
		width: 10px;
		height: 10px;
		border-radius: 50%;
		background: var(--text-error, #e05252);
		animation: lumina-vs-pulse 1.3s ease-in-out infinite;
		flex-shrink: 0;
	}

	.lumina-vs-dot.is-paused {
		background: var(--text-muted);
		animation: none;
	}

	.lumina-vs-waveform {
		display: flex;
		align-items: center;
		gap: 3px;
		height: 24px;
		flex: 1;
	}

	.lumina-vs-bar {
		width: 3px;
		border-radius: 2px;
		background: var(--interactive-accent);
		transition: height 75ms linear;
	}

	.lumina-vs-timer {
		font-variant-numeric: tabular-nums;
		font-weight: 600;
		font-size: 13px;
		white-space: nowrap;
	}

	.lumina-vs-timer.is-warning {
		color: var(--text-warning);
	}

	.lumina-vs-timer.is-over-limit {
		color: var(--text-accent);
	}

	.lumina-vs-limit-note {
		font-size: 11.5px;
		padding: 5px 8px;
		border-radius: 6px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-primary);
	}

	.lumina-vs-limit-note.is-warning {
		border-color: var(--text-warning);
		color: var(--text-warning);
	}

	.lumina-vs-limit-note.is-over-limit {
		border-color: var(--interactive-accent);
		color: var(--text-accent);
	}

	.lumina-vs-recorder__controls {
		display: flex;
		align-items: center;
		gap: 6px;
	}

	.lumina-vs-recorder__controls button.is-primary {
		flex: 1;
	}

	.lumina-vs-processing {
		display: flex;
		align-items: center;
		gap: 10px;
		padding: 8px 10px;
		border-radius: 8px;
		background: var(--background-primary);
		border: 1px solid var(--background-modifier-border);
	}

	.lumina-vs-spinner {
		width: 16px;
		height: 16px;
		border-radius: 50%;
		border: 2px solid var(--background-modifier-border);
		border-top-color: var(--interactive-accent);
		animation: lumina-vs-spin 0.8s linear infinite;
		flex-shrink: 0;
	}

	.lumina-vs-processing__meta {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		gap: 4px;
	}

	.lumina-vs-processing__text {
		font-size: 12px;
		line-height: 1.35;
		color: var(--text-normal);
		overflow-wrap: anywhere;
	}

	.lumina-vs-steps {
		display: flex;
		align-items: center;
		gap: 4px;
	}

	.lumina-vs-step {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 16px;
		height: 16px;
		border-radius: 50%;
		background: var(--background-modifier-border);
		color: var(--text-muted);
		font-size: 10px;
		font-weight: 600;
	}

	.lumina-vs-step.is-active {
		background: var(--interactive-accent);
		color: var(--text-on-accent);
	}

	.lumina-vs-step-line {
		width: 16px;
		height: 2px;
		background: var(--background-modifier-border);
	}

	.lumina-vs-step-line.is-active {
		background: var(--interactive-accent);
	}

	.lumina-vs-field {
		display: flex;
		flex-direction: column;
		gap: 5px;
	}

	/* 세로 flex-direction 컬럼에서 BatchFolderSelect의 flex: 1 1 0이 세로축으로 작용하지 않도록 보정 */
	.lumina-vs-field :global(.lumina-folder-select) {
		flex: 0 0 auto;
	}

	.lumina-vs-label {
		font-size: 11.5px;
		font-weight: 500;
		color: var(--text-muted);
	}

	.lumina-vs-chip-group {
		display: flex;
		flex-wrap: wrap;
		gap: 5px;
	}

	button.lumina-vs-tpl-chip {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		height: 28px;
		padding: 0 9px;
		border-radius: 6px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-primary);
		color: var(--text-normal);
		font-size: 12px;
		cursor: pointer;
		box-shadow: none;
	}

	button.lumina-vs-tpl-chip.is-active {
		border-color: var(--interactive-accent);
		background: color-mix(in srgb, var(--interactive-accent) 14%, var(--background-primary));
		color: var(--text-accent);
		font-weight: 600;
	}

	.lumina-vs-lock {
		font-size: 10px;
		opacity: 0.85;
	}

	.lumina-vs-segment {
		display: grid;
		grid-template-columns: repeat(3, 1fr);
		gap: 2px;
		padding: 2px;
		border-radius: 7px;
		background: var(--background-primary);
		border: 1px solid var(--background-modifier-border);
	}

	button.lumina-vs-segment__btn {
		height: 26px;
		padding: 0 6px;
		border: none;
		border-radius: 5px;
		background: transparent;
		color: var(--text-muted);
		font-size: 11.5px;
		cursor: pointer;
		box-shadow: none;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	button.lumina-vs-segment__btn.is-active {
		background: var(--interactive-accent);
		color: var(--text-on-accent);
		font-weight: 600;
	}

	.lumina-vs-input {
		width: 100%;
		height: 30px;
		padding: 0 9px;
		border-radius: 6px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-primary);
		color: var(--text-normal);
		font-size: 12.5px;
		box-sizing: border-box;
	}

	.lumina-vs-target-box,
	button.lumina-vs-target-picker {
		display: flex;
		align-items: center;
		gap: 6px;
		width: 100%;
		min-height: 32px;
		padding: 6px 10px;
		border-radius: 6px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-primary);
		color: var(--text-normal);
		font-size: 12px;
		box-sizing: border-box;
		text-align: left;
		box-shadow: none;
	}

	button.lumina-vs-target-picker {
		cursor: pointer;
	}

	button.lumina-vs-target-picker:hover {
		background: var(--background-modifier-hover);
	}

	.lumina-vs-target-box__path,
	.lumina-vs-target-picker__text {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-family: var(--font-monospace);
		font-size: 11.5px;
	}

	.lumina-vs-target-box__sub {
		font-size: 11px;
		color: var(--text-muted);
		flex-shrink: 0;
	}

	.lumina-vs-path-preview {
		display: flex;
		flex-direction: column;
		gap: 5px;
		padding: 7px 9px;
		border-radius: 6px;
		border: 1px solid var(--background-modifier-border);
		background: color-mix(in srgb, var(--background-primary) 70%, transparent);
	}

	.lumina-vs-path-row {
		display: flex;
		align-items: flex-start;
		gap: 6px;
		min-width: 0;
		font-size: 11px;
		line-height: 1.4;
	}

	.lumina-vs-path-row__label {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		flex-shrink: 0;
		color: var(--text-muted);
		font-weight: 500;
		white-space: nowrap;
	}

	.lumina-vs-path-row__icon {
		display: inline-flex;
		align-items: center;
		flex-shrink: 0;
	}

	.lumina-vs-path-row__icon :global(svg) {
		width: 12px;
		height: 12px;
	}

	.lumina-vs-path-row__value {
		flex: 1;
		min-width: 0;
		color: var(--text-normal);
		font-family: var(--font-monospace);
		overflow-wrap: anywhere;
		word-break: break-word;
	}

	.lumina-vs-toggles {
		display: flex;
		flex-wrap: wrap;
		gap: 12px;
		padding-top: 4px;
		border-top: 1px solid var(--background-modifier-border);
	}

	.lumina-vs-toggle {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		font-size: 12px;
		color: var(--text-normal);
		cursor: pointer;
	}

	button.lumina-vs-tpl-chip:disabled,
	button.lumina-vs-segment__btn:disabled,
	button.lumina-vs-target-picker:disabled,
	.lumina-vs-input:disabled,
	.lumina-vs-local-lang__select:disabled {
		opacity: 0.55;
		cursor: not-allowed;
	}

	.lumina-vs-toggle.is-disabled {
		opacity: 0.55;
		cursor: not-allowed;
	}

	@keyframes lumina-vs-pulse {
		0%, 100% { opacity: 1; transform: scale(1); }
		50% { opacity: 0.45; transform: scale(0.85); }
	}

	@keyframes lumina-vs-spin {
		to { transform: rotate(360deg); }
	}
</style>

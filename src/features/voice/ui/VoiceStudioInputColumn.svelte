<script lang="ts">
	import { Platform } from "obsidian";
	import type LuminaPlugin from "../../../main";
	import { hasProFeature } from "../../../core/store/entitlementStore";
	import { patchVoiceState, voiceStore } from "../../../core/store/voiceStore";
	import { getDailyNotePath } from "../../../core/vault/dailyNoteService";
	import { tStore } from "../../../shared/locales/index";
	import type {
		ResolvedVoiceSttInfo,
		VoiceNotePreferences,
		VoiceStudioSaveMode,
		VoiceTemplateId,
	} from "../../../shared/types/voice.types";
	import { VaultMarkdownSuggestModal } from "../../../shared/utils/vaultMarkdownSuggestModal";
	import { listVaultFolders } from "../../../shared/utils/vaultQueryUtils";
	import {
		formatVoiceCustomTemplateError,
		validateVoiceCustomTemplatePath,
	} from "../llm/voiceCustomTemplate";
	import type { VoiceNoteManager } from "../voiceManager";
	import { resolveVoiceNewNotePath } from "../voiceNoteWriter";
	import {
		getVoiceTemplateOptions,
		isFreeVoiceTemplate,
		isVoiceCustomTemplatePath,
		resolveEffectiveVoiceTemplate,
		resolveVoiceStudioExistingTargetPath,
		updateVoicePreferences,
	} from "../voicePreferences";
	import { VaultAudioSuggestModal } from "./VaultAudioSuggestModal";
	import VoiceStudioCaptureCard from "./VoiceStudioCaptureCard.svelte";
	import VoiceStudioTemplateSaveCard from "./VoiceStudioTemplateSaveCard.svelte";

	let {
		plugin,
		manager,
		prefs,
		sttInfo,
		previewTemplateId = null,
		customTemplatePath = "",
		isCreatingStarter = false,
		isPanelDropActive = false,
		vaultRevision = 0,
		isExistingTargetMissing = false,
		existingTargetAttention = false,
		existingTargetAttentionSeq = 0,
		isShakingTargetAttention = false,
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
		vaultRevision?: number;
		isExistingTargetMissing?: boolean;
		existingTargetAttention?: boolean;
		existingTargetAttentionSeq?: number;
		isShakingTargetAttention?: boolean;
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
	const isReview = $derived(
		state.status === "review" ||
			(state.status === "error" && (state.draft !== null || state.reviewResult !== null)),
	);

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

	let folderDraft = $state("");
	let dailyNotePathPreview = $state("");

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

	const effectiveCustomTemplatePath = $derived(
		customTemplatePath || prefs.customTemplatePath || "",
	);

	const safeLastActiveMarkdownPath = $derived(
		state.lastActiveMarkdownPath &&
			!isVoiceCustomTemplatePath(state.lastActiveMarkdownPath, effectiveCustomTemplatePath)
			? state.lastActiveMarkdownPath
			: null,
	);

	const effectiveTargetNotePath = $derived(
		resolveVoiceStudioExistingTargetPath(state, effectiveCustomTemplatePath, {
			excludeCustomTemplateTarget: true,
		}) ?? "",
	);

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

	const templateOptions = $derived(
		getVoiceTemplateOptions($isProVoice, {
			labelStyle: "short",
			translate: $tStore,
		}),
	);

	const activeTemplateId = $derived(
		resolveEffectiveVoiceTemplate(state.templateId, $isProVoice),
	);

	const displayedTemplateId = $derived(previewTemplateId ?? activeTemplateId);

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
			isVoiceCustomTemplatePath(state.studioTargetNotePath, effectiveCustomTemplatePath)
		) {
			patchVoiceState({ studioTargetNotePath: safeLastActiveMarkdownPath });
		}
		manager.setTemplateId(templateId);
	}

	function handleSaveModeChange(mode: VoiceStudioSaveMode): void {
		if (isSaveTargetLocked) return;
		const currentTarget =
			state.studioTargetNotePath &&
			!isVoiceCustomTemplatePath(state.studioTargetNotePath, effectiveCustomTemplatePath)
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
</script>

<aside class="lumina-vs-left">
	<VoiceStudioCaptureCard
		{plugin}
		{manager}
		{prefs}
		{state}
		{sttInfo}
		isProVoice={$isProVoice}
		{isDeferredModeOnMobile}
		{isRecordingOrPaused}
		{isProcessing}
		{isLocalLangLocked}
		{isPanelDropActive}
		onOpenVaultAudioPicker={openVaultAudioPicker}
	/>

	<VoiceStudioTemplateSaveCard
		{plugin}
		{prefs}
		{state}
		isProVoice={$isProVoice}
		{isQuickInsertActive}
		{isAppliedQuickReview}
		{isTemplateLocked}
		{isSaveTargetLocked}
		{isOutputOptionLocked}
		{templateOptions}
		{displayedTemplateId}
		{customTemplatePath}
		{customTemplateError}
		{isCreatingStarter}
		{displayedSaveMode}
		{displayedTargetNotePath}
		{isExistingTargetMissing}
		{existingTargetAttention}
		{existingTargetAttentionSeq}
		{isShakingTargetAttention}
		{dailyNotePathPreview}
		{finalSavePathPreview}
		{audioPathPreview}
		{vaultFolders}
		bind:folderDraft
		onTemplateClick={handleTemplateClick}
		onSaveModeChange={handleSaveModeChange}
		onPersistNoteFolder={persistNoteFolder}
		onOpenExistingNotePicker={openExistingNotePicker}
		{onCustomTemplatePathInput}
		{onCustomTemplatePathCommit}
		{onPickCustomTemplate}
		{onCreateStarterTemplate}
	/>
</aside>

<style>
	.lumina-vs-left {
		display: flex;
		flex-direction: column;
		gap: 12px;
		min-width: 0;
	}

	.lumina-vs-left :global(.lumina-vs-card) {
		display: flex;
		flex-direction: column;
		gap: 10px;
		padding: 14px;
		border-radius: 10px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-secondary);
		transition: border-color 0.15s ease, background 0.15s ease;
	}

	.lumina-vs-left :global(.lumina-vs-card.is-drop-active) {
		border-color: var(--interactive-accent);
		background: color-mix(in srgb, var(--interactive-accent) 8%, var(--background-secondary));
	}

	.lumina-vs-left :global(.lumina-vs-card__head) {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
	}

	.lumina-vs-left :global(.lumina-vs-card__title) {
		font-size: var(--font-ui-small, 12.5px);
		font-weight: 600;
		color: var(--text-normal);
	}

	.lumina-vs-left :global(.lumina-vs-badge) {
		padding: 2px 7px;
		border-radius: 999px;
		border: 1px solid color-mix(in srgb, var(--text-warning) 45%, transparent);
		background: color-mix(in srgb, var(--text-warning) 10%, var(--background-primary));
		color: var(--text-warning);
		font-size: 11px;
		font-weight: 500;
	}

	.lumina-vs-left :global(.lumina-vs-btn__icon) {
		display: inline-flex;
		align-items: center;
		flex-shrink: 0;
	}

	.lumina-vs-left :global(.lumina-vs-btn__icon svg) {
		width: 14px;
		height: 14px;
	}

	.lumina-vs-left :global(button.lumina-vs-btn) {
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

	.lumina-vs-left :global(button.lumina-vs-btn:hover) {
		background: var(--background-modifier-hover);
	}

	.lumina-vs-left :global(button.lumina-vs-btn.is-primary) {
		background: var(--interactive-accent);
		border-color: var(--interactive-accent);
		color: var(--text-on-accent);
		font-weight: 600;
	}

	.lumina-vs-left :global(.lumina-vs-input) {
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

	.lumina-vs-left :global(.lumina-vs-input:disabled) {
		opacity: 0.55;
		cursor: not-allowed;
	}
</style>

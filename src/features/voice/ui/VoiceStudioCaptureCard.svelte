<script lang="ts">
	import type LuminaPlugin from "../../../main";
	import { FREE_MAX_VOICE_DURATION_SEC } from "../../../core/store/entitlementStore";
	import { tStore } from "../../../shared/locales/index";
	import type {
		ResolvedVoiceSttInfo,
		VoiceNotePreferences,
		VoiceState,
	} from "../../../shared/types/voice.types";
	import { icon } from "../../../shared/utils/iconAction";
	import { formatTimestamp } from "../llm/voicePrompts";
	import type { VoiceNoteManager } from "../voiceManager";
	import {
		LOCAL_WHISPER_LANGUAGE_PRESETS,
		normalizeWhisperLanguageCode,
		resolveEffectiveLocalWhisperLanguage,
		updateVoicePreferences,
	} from "../voicePreferences";
	import { VOICE_AUDIO_EXTENSIONS } from "./VaultAudioSuggestModal";

	let {
		plugin,
		manager,
		prefs,
		state: voiceState,
		sttInfo,
		isProVoice,
		isDeferredModeOnMobile,
		isRecordingOrPaused,
		isProcessing,
		isLocalLangLocked,
		isPanelDropActive,
		onOpenVaultAudioPicker,
	}: {
		plugin: LuminaPlugin;
		manager: VoiceNoteManager;
		prefs: Required<VoiceNotePreferences>;
		state: VoiceState;
		sttInfo: ResolvedVoiceSttInfo | null;
		isProVoice: boolean;
		isDeferredModeOnMobile: boolean;
		isRecordingOrPaused: boolean;
		isProcessing: boolean;
		isLocalLangLocked: boolean;
		isPanelDropActive: boolean;
		onOpenVaultAudioPicker: () => void;
	} = $props();

	const freeRemainingSec = $derived(Math.max(0, FREE_MAX_VOICE_DURATION_SEC - voiceState.elapsedSec));
	const isFreeLimitWarning = $derived(
		!isProVoice &&
			!voiceState.isDeferredCapture &&
			!voiceState.freeLimitExceeded &&
			voiceState.elapsedSec >= FREE_MAX_VOICE_DURATION_SEC - 30 &&
			voiceState.elapsedSec < FREE_MAX_VOICE_DURATION_SEC,
	);
	const isFreeLimitExtended = $derived(
		!isProVoice && !voiceState.isDeferredCapture && voiceState.freeLimitExceeded,
	);

	const barWeights = [0.4, 0.65, 0.9, 1.0, 0.8, 0.95, 0.7, 0.85, 0.55, 0.45];
	const supportedAudioExtensionsLabel = Array.from(VOICE_AUDIO_EXTENSIONS)
		.map((ext) => `.${ext}`)
		.join(", ");

	let isCustomLocalLangMode = $state(false);
	let customLocalLangDraft = $state("");

	const localLangPresetSet = new Set(LOCAL_WHISPER_LANGUAGE_PRESETS.map((p) => p.code));
	const effectiveLocalLang = $derived.by(() => {
		void $tStore;
		return resolveEffectiveLocalWhisperLanguage(prefs);
	});
	const isPresetLocalLang = $derived(localLangPresetSet.has(effectiveLocalLang));
	const showCustomLocalLangInput = $derived(isCustomLocalLangMode || !isPresetLocalLang);
	const localLangSelectValue = $derived(
		showCustomLocalLangInput ? "__custom__" : effectiveLocalLang,
	);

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
</script>

<!-- 1. 입력 카드 (드래그&드롭은 부모 VoiceStudioPanel에서 통합 처리) -->
<section
	class="lumina-vs-card"
	class:is-drop-active={isPanelDropActive}
	aria-label={$tStore("voiceNote.studio.inputCardTitle")}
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
					{voiceState.progressDetail || $tStore("voiceNote.progress.stepTranscribing")}
				</div>
				<div class="lumina-vs-steps" aria-hidden="true">
					<span class="lumina-vs-step" class:is-active={voiceState.progressStep >= 1}>1</span>
					<span class="lumina-vs-step-line" class:is-active={voiceState.progressStep >= 2}></span>
					<span class="lumina-vs-step" class:is-active={voiceState.progressStep >= 2}>2</span>
					<span class="lumina-vs-step-line" class:is-active={voiceState.progressStep >= 3}></span>
					<span class="lumina-vs-step" class:is-active={voiceState.progressStep >= 3}>3</span>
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
				<span class="lumina-vs-dot" class:is-paused={voiceState.status === "paused"}></span>
				<div class="lumina-vs-waveform" aria-hidden="true">
					{#each barWeights as weight, i (i)}
						{@const pct =
							voiceState.status === "recording"
								? Math.max(18, Math.min(100, Math.round(18 + voiceState.audioLevel * weight * 82)))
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
						{formatTimestamp(voiceState.elapsedSec)}
					{:else}
						{formatTimestamp(voiceState.elapsedSec)}{#if !isProVoice && !voiceState.isDeferredCapture} / {formatTimestamp(FREE_MAX_VOICE_DURATION_SEC)}{/if}
					{/if}
				</span>
			</div>

			{#if voiceState.status === "paused" && voiceState.recordingInterrupted}
				<div class="lumina-vs-limit-note is-warning" role="alert">
					{$tStore("voiceNote.recorder.interruptedBanner")}
				</div>
			{/if}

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
				{#if voiceState.status === "recording"}
					<button
						type="button"
						class="lumina-vs-btn"
						onclick={() => manager.pauseRecording()}
					>
						<span class="lumina-vs-btn__icon" use:icon={"pause"} aria-hidden="true"></span>
						<span>{$tStore("common.pause")}</span>
					</button>
				{:else if !voiceState.recordingInterrupted}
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
					{voiceState.isDeferredCapture ? $tStore("common.save") : $tStore("common.done")}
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
				onclick={onOpenVaultAudioPicker}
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

<style>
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

	.lumina-vs-record-cta__icon {
		display: inline-flex;
		align-items: center;
		flex-shrink: 0;
	}

	.lumina-vs-record-cta__icon :global(svg) {
		width: 17px;
		height: 17px;
	}

	.lumina-vs-secondary-actions {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: 8px;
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

	.lumina-vs-local-lang__select:disabled {
		opacity: 0.55;
		cursor: not-allowed;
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

	.lumina-vs-recorder__controls :global(button.is-primary) {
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

	@keyframes lumina-vs-pulse {
		0%, 100% { opacity: 1; transform: scale(1); }
		50% { opacity: 0.45; transform: scale(0.85); }
	}

	@keyframes lumina-vs-spin {
		to { transform: rotate(360deg); }
	}
</style>

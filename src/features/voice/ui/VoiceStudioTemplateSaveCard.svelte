<script lang="ts">
	import type LuminaPlugin from "../../../main";
	import { patchVoiceState } from "../../../core/store/voiceStore";
	import { tStore } from "../../../shared/locales/index";
	import type {
		VoiceNotePreferences,
		VoiceState,
		VoiceStudioSaveMode,
		VoiceTemplateId,
	} from "../../../shared/types/voice.types";
	import BatchFolderSelect from "../../../shared/ui/BatchFolderSelect.svelte";
	import { icon } from "../../../shared/utils/iconAction";
	import {
		isFreeVoiceTemplate,
		updateVoicePreferences,
	} from "../voicePreferences";
	import VoiceCustomTemplateBar from "./VoiceCustomTemplateBar.svelte";

	let {
		plugin,
		prefs,
		state: voiceState,
		isProVoice,
		isQuickInsertActive,
		isAppliedQuickReview,
		isTemplateLocked,
		isSaveTargetLocked,
		isOutputOptionLocked,
		templateOptions,
		displayedTemplateId,
		customTemplatePath,
		customTemplateError,
		isCreatingStarter,
		displayedSaveMode,
		displayedTargetNotePath,
		dailyNotePathPreview,
		finalSavePathPreview,
		audioPathPreview,
		vaultFolders,
		folderDraft = $bindable(""),
		onTemplateClick,
		onSaveModeChange,
		onPersistNoteFolder,
		onOpenExistingNotePicker,
		onCustomTemplatePathInput,
		onCustomTemplatePathCommit,
		onPickCustomTemplate,
		onCreateStarterTemplate,
	}: {
		plugin: LuminaPlugin;
		prefs: Required<VoiceNotePreferences>;
		state: VoiceState;
		isProVoice: boolean;
		isQuickInsertActive: boolean;
		isAppliedQuickReview: boolean;
		isTemplateLocked: boolean;
		isSaveTargetLocked: boolean;
		isOutputOptionLocked: boolean;
		templateOptions: Array<{ id: VoiceTemplateId; label: string; locked: boolean }>;
		displayedTemplateId: VoiceTemplateId;
		customTemplatePath: string;
		customTemplateError: string | null;
		isCreatingStarter: boolean;
		displayedSaveMode: VoiceStudioSaveMode;
		displayedTargetNotePath: string;
		dailyNotePathPreview: string;
		finalSavePathPreview: string;
		audioPathPreview: string;
		vaultFolders: string[];
		folderDraft: string;
		onTemplateClick: (templateId: VoiceTemplateId) => void;
		onSaveModeChange: (mode: VoiceStudioSaveMode) => void;
		onPersistNoteFolder: (rawFolder?: string) => void;
		onOpenExistingNotePicker: () => void;
		onCustomTemplatePathInput?: (path: string) => void;
		onCustomTemplatePathCommit?: (path: string) => void;
		onPickCustomTemplate?: () => void;
		onCreateStarterTemplate?: () => void | Promise<void>;
	} = $props();
</script>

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
					onclick={() => onTemplateClick(opt.id)}
				>
					<span>{opt.label}</span>
					{#if opt.locked && !isFreeVoiceTemplate(opt.id)}
						<span class="lumina-vs-lock" aria-hidden="true">🔒</span>
					{/if}
				</button>
			{/each}
		</div>
		{#if isProVoice && displayedTemplateId === "custom" && onPickCustomTemplate && onCreateStarterTemplate && onCustomTemplatePathInput && onCustomTemplatePathCommit}
			<VoiceCustomTemplateBar
				{customTemplatePath}
				{customTemplateError}
				disabled={isTemplateLocked}
				{isCreatingStarter}
				onPathInput={onCustomTemplatePathInput}
				onPathCommit={onCustomTemplatePathCommit}
				{onPickCustomTemplate}
				{onCreateStarterTemplate}
				onSwitchToClean={() => onTemplateClick("clean")}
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
				onclick={() => onSaveModeChange("new-note")}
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
				onclick={() => onSaveModeChange("daily-note")}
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
				onclick={() => onSaveModeChange("existing-note")}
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
						onPersistNoteFolder("");
					}
				}}
				onSelect={(selected) => {
					folderDraft = selected;
					onPersistNoteFolder(selected);
				}}
				onEnter={() => onPersistNoteFolder(folderDraft)}
				onBlur={() => onPersistNoteFolder(folderDraft)}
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
				value={voiceState.studioNoteTitle}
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
			onclick={onOpenExistingNotePicker}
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

<style>
	.lumina-vs-quick-insert-hint {
		padding: 6px 9px;
		border-radius: 6px;
		border: 1px solid color-mix(in srgb, var(--interactive-accent) 35%, transparent);
		background: color-mix(in srgb, var(--interactive-accent) 8%, var(--background-primary));
		color: var(--text-muted);
		font-size: 11.5px;
		line-height: 1.35;
	}

	.lumina-vs-field {
		display: flex;
		flex-direction: column;
		gap: 5px;
	}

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
	button.lumina-vs-target-picker:disabled {
		opacity: 0.55;
		cursor: not-allowed;
	}

	.lumina-vs-toggle.is-disabled {
		opacity: 0.55;
		cursor: not-allowed;
	}
</style>

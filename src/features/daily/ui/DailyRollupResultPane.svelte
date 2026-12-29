<script lang="ts">
	import type LuminaPlugin from "../../../main";
	import { patchDailyState } from "../../../core/store/dailyStore";
	import { tStore } from "../../../shared/locales/index";
	import BatchFolderSelect from "../../../shared/ui/BatchFolderSelect.svelte";
	import MarkdownPreview from "../../../shared/ui/MarkdownPreview.svelte";
	import { iconAction } from "../../../shared/utils/domUtils";

	let {
		plugin,
		previewSectionEl = $bindable<HTMLElement | null>(null),
		rollupUsedMapReduce,
		rollupTitle,
		rollupMarkdown,
		isRollupRunning,
		isSavingRollup,
		isUpdatingSavedNote,
		hasUnsavedRollupDraft,
		savedRollupPath,
		vaultFolders,
		effectiveOutputFolder,
		previewSavePath,
		previewViewMode = $bindable<"rendered" | "edit">("rendered"),
		onSaveRollup,
		onOpenNote,
	}: {
		plugin: LuminaPlugin;
		previewSectionEl: HTMLElement | null;
		rollupUsedMapReduce: boolean;
		rollupTitle: string;
		rollupMarkdown: string;
		isRollupRunning: boolean;
		isSavingRollup: boolean;
		isUpdatingSavedNote: boolean;
		hasUnsavedRollupDraft: boolean;
		savedRollupPath: string | null;
		vaultFolders: string[];
		effectiveOutputFolder: string;
		previewSavePath: string;
		previewViewMode: "rendered" | "edit";
		onSaveRollup: () => void;
		onOpenNote: (path: string) => void;
	} = $props();
</script>

<div class="lumina-daily-preview" bind:this={previewSectionEl}>
	{#if rollupUsedMapReduce}
		<div class="lumina-daily-hint">{$tStore("dailyNote.rollup.mapReduceBadge")}</div>
	{/if}

	<div class="lumina-daily-field">
		<div class="lumina-daily-save-meta">
			<div class="lumina-daily-field">
				<label class="lumina-daily-field__label" for="lumina-rollup-title">
					{$tStore("dailyNote.rollup.titleLabel")}
				</label>
				<div class="lumina-daily-title-input-wrap">
					<input
						id="lumina-rollup-title"
						type="text"
						class="lumina-daily-title-input"
						value={rollupTitle}
						disabled={isRollupRunning}
						oninput={(e) => {
							if (isRollupRunning) return;
							patchDailyState({ rollupTitle: (e.currentTarget as HTMLInputElement).value });
						}}
						placeholder={$tStore("dailyNote.rollup.titlePlaceholder")}
					/>
					<span class="lumina-daily-title-ext">.md</span>
				</div>
			</div>

			<div class="lumina-daily-field">
				<label class="lumina-daily-field__label" for="lumina-rollup-folder">
					{$tStore("dailyNote.rollup.folderLabel")}
				</label>
				<BatchFolderSelect
					id="lumina-rollup-folder"
					folders={vaultFolders}
					value={effectiveOutputFolder}
					disabled={isRollupRunning}
					placeholder={$tStore("dailyNote.rollup.folderPlaceholder")}
					onChange={(val) => {
						if (isRollupRunning) return;
						patchDailyState({ rollupFolderOverride: val });
					}}
				/>
			</div>
		</div>
		<div class="lumina-daily-save-bar">
			<div class="lumina-daily-save-path">
				{$tStore("dailyNote.rollup.savePathPreview", { path: previewSavePath })}
			</div>
			<div class="lumina-daily-rollup__actions">
				{#if savedRollupPath}
					<button
						type="button"
						class="lumina-daily-saved-label"
						title={$tStore("common.openNote")}
						onclick={() => onOpenNote(savedRollupPath)}
					>
						<span class="lumina-daily-btn-icon" use:iconAction={"file-text"}></span>
						<span>{savedRollupPath}</span>
					</button>
				{/if}
				<button
					type="button"
					class="mod-cta lumina-daily-save-btn"
					disabled={isRollupRunning || isSavingRollup || (isUpdatingSavedNote && !hasUnsavedRollupDraft)}
					onclick={onSaveRollup}
				>
					{isUpdatingSavedNote
						? $tStore("dailyNote.rollup.updateBtn")
						: $tStore("dailyNote.rollup.saveBtn")}
				</button>
			</div>
		</div>
	</div>

	<div class="lumina-daily-field">
		<div class="lumina-daily-field__header">
			<span class="lumina-daily-field__label">
				{$tStore("dailyNote.rollup.contentLabel")}
			</span>
			<div
				class="lumina-daily-view-toggle"
				role="group"
				aria-label={$tStore("dailyNote.rollup.contentLabel")}
			>
				<button
					type="button"
					class="lumina-daily-view-toggle__btn"
					class:is-active={previewViewMode === "rendered"}
					aria-pressed={previewViewMode === "rendered"}
					onclick={() => {
						previewViewMode = "rendered";
					}}
				>
					<span class="lumina-daily-btn-icon" use:iconAction={"eye"}></span>
					<span>{$tStore("common.preview")}</span>
				</button>
				<button
					type="button"
					class="lumina-daily-view-toggle__btn"
					class:is-active={previewViewMode === "edit"}
					aria-pressed={previewViewMode === "edit"}
					onclick={() => {
						previewViewMode = "edit";
					}}
				>
					<span class="lumina-daily-btn-icon" use:iconAction={"pencil"}></span>
					<span>{$tStore("dailyNote.rollup.editModeBtn")}</span>
				</button>
			</div>
		</div>

		{#if previewViewMode === "rendered"}
			<MarkdownPreview
				app={plugin.app}
				markdown={rollupMarkdown}
				sourcePath={effectiveOutputFolder || ""}
				className="lumina-daily-rendered-preview"
			/>
		{:else}
			<textarea
				class="lumina-daily-textarea"
				rows="16"
				aria-label={$tStore("dailyNote.rollup.contentLabel")}
				value={rollupMarkdown}
				disabled={isRollupRunning}
				oninput={(e) => {
					if (isRollupRunning) return;
					patchDailyState({ rollupMarkdown: (e.currentTarget as HTMLTextAreaElement).value });
				}}
			></textarea>
		{/if}
	</div>
</div>

<style>
	.lumina-daily-preview {
		display: flex;
		flex-direction: column;
		margin-top: 4px;
		padding-top: 14px;
		border-top: 1px solid var(--background-modifier-border);
		gap: 12px;
	}

	.lumina-daily-hint {
		font-size: 0.84em;
		color: var(--text-muted);
	}

	.lumina-daily-field__header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
	}

	.lumina-daily-title-input-wrap {
		display: flex;
		align-items: center;
		border: 1px solid var(--background-modifier-border);
		border-radius: 6px;
		background: var(--background-modifier-form-field);
		transition: border-color 0.15s ease, box-shadow 0.15s ease;
	}

	.lumina-daily-title-input-wrap:focus-within {
		border-color: var(--interactive-accent);
		box-shadow: 0 0 0 1px var(--interactive-accent);
	}

	.lumina-daily-title-input-wrap input.lumina-daily-title-input,
	.lumina-daily-title-input-wrap input.lumina-daily-title-input:focus {
		flex: 1;
		width: 100%;
		border: none;
		background: transparent;
		box-shadow: none;
		outline: none;
		font-size: 0.96em;
		font-weight: 600;
		padding: 7px 10px;
	}

	:global(.lumina-daily-rollup.is-mobile) .lumina-daily-title-input-wrap input.lumina-daily-title-input,
	:global(.lumina-daily-rollup.is-mobile) .lumina-daily-title-input-wrap input.lumina-daily-title-input:focus {
		font-size: 16px;
	}

	.lumina-daily-title-ext {
		padding: 0 10px 0 4px;
		font-family: var(--font-monospace);
		font-size: 0.82em;
		color: var(--text-faint);
		user-select: none;
	}

	.lumina-daily-save-meta {
		display: grid;
		grid-template-columns: minmax(0, 1.35fr) minmax(0, 1fr);
		gap: 10px;
		align-items: start;
	}

	:global(.lumina-daily-rollup.is-mobile) .lumina-daily-save-meta {
		grid-template-columns: 1fr;
	}

	@media (max-width: 560px) {
		.lumina-daily-save-meta {
			grid-template-columns: 1fr;
		}
	}

	.lumina-daily-save-bar {
		display: flex;
		align-items: center;
		justify-content: space-between;
		flex-wrap: wrap;
		gap: 8px 12px;
		padding-top: 2px;
		padding-bottom: 10px;
		border-bottom: 1px solid var(--background-modifier-border);
	}

	.lumina-daily-save-path {
		flex: 1 1 200px;
		min-width: 0;
		font-family: var(--font-monospace);
		font-size: 0.78em;
		color: var(--text-muted);
		overflow-wrap: anywhere;
	}

	.lumina-daily-save-bar .lumina-daily-rollup__actions {
		margin-left: auto;
		max-width: 100%;
	}

	button.lumina-daily-save-btn {
		white-space: nowrap;
	}

	.lumina-daily-view-toggle {
		display: inline-flex;
		align-items: center;
		gap: 2px;
		padding: 2px;
		border-radius: 6px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-secondary);
		flex-shrink: 0;
	}

	button.lumina-daily-view-toggle__btn {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		height: auto;
		margin: 0;
		padding: 3px 9px;
		border: none;
		border-radius: 4px;
		background: transparent;
		box-shadow: none;
		color: var(--text-muted);
		font-size: 0.78em;
		font-weight: 500;
		cursor: pointer;
	}

	button.lumina-daily-view-toggle__btn:hover {
		color: var(--text-normal);
		box-shadow: none;
	}

	button.lumina-daily-view-toggle__btn.is-active {
		background: var(--background-primary);
		color: var(--text-normal);
		font-weight: 600;
		box-shadow: 0 1px 2px rgba(0, 0, 0, 0.08);
	}

	:global(.lumina-daily-rendered-preview) {
		min-height: 260px;
		max-height: 55vh;
		overflow-y: auto;
		padding: 16px 18px;
		border-radius: 8px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-primary);
		font-size: 0.92em;
		line-height: 1.65;
		user-select: text;
	}

	:global(.lumina-daily-rendered-preview > :first-child) {
		margin-top: 0;
	}

	:global(.lumina-daily-rendered-preview > :last-child) {
		margin-bottom: 0;
	}

	.lumina-daily-textarea {
		width: 100%;
		min-height: 280px;
		max-height: 60vh;
		padding: 12px 14px;
		font-family: var(--font-monospace);
		font-size: 0.86em;
		line-height: 1.55;
		resize: vertical;
	}

	button.lumina-daily-saved-label {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		height: auto;
		margin: 0;
		padding: 3px 6px;
		border: none;
		border-radius: 4px;
		background: transparent;
		box-shadow: none;
		font-size: 0.82em;
		color: var(--text-accent);
		text-decoration: underline;
		text-underline-offset: 2px;
		overflow-wrap: anywhere;
		cursor: pointer;
	}

	button.lumina-daily-saved-label:hover {
		background: var(--background-modifier-hover);
		box-shadow: none;
	}
</style>

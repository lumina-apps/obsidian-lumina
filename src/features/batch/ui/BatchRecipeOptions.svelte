<script lang="ts">
	import {
		batchStore,
		setBatchRecipeOptions,
	} from "../../../core/store/batchStore";
	import { tStore } from "../../../shared/locales/index";
	import type {
		CustomOutputMode,
		FrontmatterMergeMode,
	} from "../../../shared/types/batch.types";
	import type {
		FolderMoveConfig,
		FolderMoveMode,
		MoveConflictPolicy,
	} from "../../../shared/types/batchWatch.types";
	import { parseProviderModelValue } from "../../../shared/utils/modelUtils";
	import { sanitizeFolderPath } from "../watch/folderMover";
	import BatchFolderSelect from "../../../shared/ui/BatchFolderSelect.svelte";

	let {
		isRunningOrPaused,
		isLocalOnlyRecipe,
		selectedModelValue,
		modelOptions,
		autoModelOptionLabel,
		onOpenConnectionsSettings,
		vaultFolders,
		moveConfig,
	}: {
		isRunningOrPaused: boolean;
		isLocalOnlyRecipe: boolean;
		selectedModelValue: string;
		modelOptions: Array<{ value: string; label: string; providerType: string }>;
		autoModelOptionLabel?: string;
		onOpenConnectionsSettings?: () => void;
		vaultFolders: string[];
		moveConfig: FolderMoveConfig;
	} = $props();

	const state = $derived($batchStore);

	let newMoveTagInput = $state("");
	let newMoveTagFolderInput = $state("");
	let newMoveCandidateInput = $state("");
	let customPromptTextareaEl = $state<HTMLTextAreaElement | null>(null);

	function handleModelSelect(rawVal: string): void {
		if (!rawVal) {
			setBatchRecipeOptions({ providerId: "", modelId: "" });
			return;
		}
		const parsed = parseProviderModelValue(rawVal);
		if (parsed) {
			setBatchRecipeOptions({ providerId: parsed.providerId, modelId: parsed.modelId });
		}
	}

	function insertTemplateVar(variable: string): void {
		const token = `{{${variable}}}`;
		const el = customPromptTextareaEl;
		const current = state.recipeOptions.customPrompt;
		if (el && typeof el.selectionStart === "number") {
			const start = el.selectionStart;
			const end = el.selectionEnd ?? start;
			const next = current.slice(0, start) + token + current.slice(end);
			setBatchRecipeOptions({ customPrompt: next });
			window.setTimeout(() => {
				el.focus();
				el.setSelectionRange(start + token.length, start + token.length);
			}, 0);
		} else {
			setBatchRecipeOptions({ customPrompt: current ? `${current} ${token}` : token });
		}
	}

	function patchMoveConfig(patch: Partial<FolderMoveConfig>): void {
		setBatchRecipeOptions({
			moveConfig: {
				...moveConfig,
				...patch,
			},
		});
	}

	function addManualMoveTagMapping(): void {
		const tag = newMoveTagInput.trim().replace(/^#+/, "");
		const targetFolder = sanitizeFolderPath(newMoveTagFolderInput);
		if (!tag || !targetFolder) return;
		patchMoveConfig({
			tagMappings: [...moveConfig.tagMappings, { tag, targetFolder }],
		});
		newMoveTagInput = "";
		newMoveTagFolderInput = "";
	}

	function removeManualMoveTagMapping(index: number): void {
		if (isRunningOrPaused) return;
		patchMoveConfig({
			tagMappings: moveConfig.tagMappings.filter((_, i) => i !== index),
		});
	}

	function addManualMoveCandidate(): void {
		const folder = sanitizeFolderPath(newMoveCandidateInput);
		if (!folder) return;
		if (!moveConfig.aiCandidateFolders.some((f) => f.toLowerCase() === folder.toLowerCase())) {
			patchMoveConfig({
				aiCandidateFolders: [...moveConfig.aiCandidateFolders, folder],
			});
		}
		newMoveCandidateInput = "";
	}

	function removeManualMoveCandidate(folder: string): void {
		if (isRunningOrPaused) return;
		patchMoveConfig({
			aiCandidateFolders: moveConfig.aiCandidateFolders.filter((f) => f !== folder),
		});
	}
</script>

{#if isLocalOnlyRecipe}
	<div class="lumina-batch-info-banner">
		{state.activeRecipeId === "folder-move"
			? $tStore("batchStudio.options.localOnlyMoveNotice")
			: $tStore("batchStudio.options.localOnlyAutolinkNotice")}
	</div>
{:else}
	<div class="lumina-batch-field-row">
		<label class="lumina-batch-label" for="lumina-batch-model-select">
			{$tStore("batchStudio.options.modelLabel")}
		</label>
		<select
			id="lumina-batch-model-select"
			class="dropdown lumina-batch-select"
			disabled={isRunningOrPaused}
			value={selectedModelValue}
			onchange={(e) =>
				handleModelSelect((e.currentTarget as HTMLSelectElement).value)}
		>
			<option value="">{autoModelOptionLabel ?? $tStore("batchStudio.options.modelAutoTask")}</option>
			{#each modelOptions as opt (opt.value)}
				<option value={opt.value}>{opt.label}</option>
			{/each}
		</select>
	</div>
	{#if modelOptions.length === 0}
		<div class="lumina-batch-no-model-banner" role="alert">
			<span class="lumina-batch-no-model-banner__msg">
				{$tStore("batchStudio.options.noModelConfigured")}
			</span>
			{#if onOpenConnectionsSettings}
				<button
					type="button"
					class="lumina-batch-btn lumina-batch-no-model-banner__btn"
					onclick={onOpenConnectionsSettings}
				>
					{$tStore("common.openSettings")}
				</button>
			{/if}
		</div>
	{/if}
{/if}

{#if state.activeRecipeId === "frontmatter"}
	<div class="lumina-batch-options-group">
		<div class="lumina-batch-checkbox-inline">
			<label class="lumina-batch-checkbox-row" class:is-disabled={isRunningOrPaused}>
				<input
					type="checkbox"
					disabled={isRunningOrPaused}
					checked={state.recipeOptions.generateTags}
					onchange={(e) =>
						setBatchRecipeOptions({
							generateTags: (e.currentTarget as HTMLInputElement).checked,
						})}
				/>
				<span>{$tStore("batchStudio.options.generateTagsLabel")}</span>
			</label>
			<label class="lumina-batch-checkbox-row" class:is-disabled={isRunningOrPaused}>
				<input
					type="checkbox"
					disabled={isRunningOrPaused}
					checked={state.recipeOptions.generateDescription}
					onchange={(e) =>
						setBatchRecipeOptions({
							generateDescription: (e.currentTarget as HTMLInputElement)
								.checked,
						})}
				/>
				<span>{$tStore("batchStudio.options.generateDescriptionLabel")}</span>
			</label>
			<label
				class="lumina-batch-checkbox-row"
				class:is-disabled={isRunningOrPaused || !state.recipeOptions.generateTags}
				title={$tStore("batchStudio.options.strictVaultTagsHint")}
			>
				<input
					type="checkbox"
					disabled={isRunningOrPaused || !state.recipeOptions.generateTags}
					checked={Boolean(state.recipeOptions.strictVaultTags)}
					onchange={(e) =>
						setBatchRecipeOptions({
							strictVaultTags: (e.currentTarget as HTMLInputElement).checked,
						})}
				/>
				<span>{$tStore("batchStudio.options.strictVaultTagsLabel")}</span>
			</label>
		</div>

		<div class="lumina-batch-field-row">
			<label class="lumina-batch-label" for="lumina-batch-fm-mode">
				{$tStore("batchStudio.options.fmMergeModeLabel")}
			</label>
			<select
				id="lumina-batch-fm-mode"
				class="dropdown lumina-batch-select"
				disabled={isRunningOrPaused}
				value={state.recipeOptions.fmMergeMode}
				onchange={(e) =>
					setBatchRecipeOptions({
						fmMergeMode: (e.currentTarget as HTMLSelectElement)
							.value as FrontmatterMergeMode,
					})}
			>
				<option value="empty-only">
					{$tStore("batchStudio.options.fmModeEmptyOnly")}
				</option>
				<option value="merge">
					{$tStore("batchStudio.options.fmModeMerge")}
				</option>
				<option value="overwrite">
					{$tStore("batchStudio.options.fmModeOverwrite")}
				</option>
			</select>
		</div>
	</div>
{:else if state.activeRecipeId === "summary-callout"}
	<div class="lumina-batch-field-row">
		<label class="lumina-batch-label" for="lumina-batch-callout-title">
			{$tStore("batchStudio.options.calloutTitleLabel")}
		</label>
		<input
			id="lumina-batch-callout-title"
			type="text"
			class="lumina-batch-input"
			disabled={isRunningOrPaused}
			placeholder={$tStore("batchStudio.options.calloutTitlePlaceholder")}
			value={state.recipeOptions.calloutTitle}
			oninput={(e) =>
				setBatchRecipeOptions({
					calloutTitle: (e.currentTarget as HTMLInputElement).value,
				})}
		/>
	</div>
{:else if state.activeRecipeId === "custom-prompt"}
	<div class="lumina-batch-options-group">
		<div class="lumina-batch-var-chips">
			<span class="lumina-batch-var-chips__hint">
				{$tStore("batchStudio.options.insertVarHint")}
			</span>
			{#each ["title", "content", "frontmatter", "folder"] as v (v)}
				<button
					type="button"
					class="lumina-batch-chip-btn"
					disabled={isRunningOrPaused}
					onclick={() => insertTemplateVar(v)}
				>
					{`{{${v}}}`}
				</button>
			{/each}
		</div>
		<textarea
			bind:this={customPromptTextareaEl}
			class="lumina-batch-textarea"
			rows="3"
			disabled={isRunningOrPaused}
			placeholder={$tStore("batchStudio.options.customPromptPlaceholder")}
			value={state.recipeOptions.customPrompt}
			oninput={(e) =>
				setBatchRecipeOptions({
					customPrompt: (e.currentTarget as HTMLTextAreaElement).value,
				})}
		></textarea>
		<div class="lumina-batch-field-split">
			<select
				class="dropdown lumina-batch-select"
				disabled={isRunningOrPaused}
				value={state.recipeOptions.customOutputMode}
				onchange={(e) =>
					setBatchRecipeOptions({
						customOutputMode: (e.currentTarget as HTMLSelectElement)
							.value as CustomOutputMode,
					})}
			>
				<option value="frontmatter-key">
					{$tStore("batchStudio.options.outputFmKey")}
				</option>
				<option value="prepend">
					{$tStore("batchStudio.options.outputPrepend")}
				</option>
				<option value="append">
					{$tStore("batchStudio.options.outputAppend")}
				</option>
				<option value="replace">
					{$tStore("batchStudio.options.outputReplace")}
				</option>
			</select>
			{#if state.recipeOptions.customOutputMode === "frontmatter-key"}
				<input
					type="text"
					class="lumina-batch-input"
					disabled={isRunningOrPaused}
					placeholder={$tStore("batchStudio.options.fmKeyPlaceholder")}
					value={state.recipeOptions.customFrontmatterKey}
					oninput={(e) =>
						setBatchRecipeOptions({
							customFrontmatterKey: (
								e.currentTarget as HTMLInputElement
							).value,
						})}
				/>
			{/if}
		</div>
	</div>
{:else if state.activeRecipeId === "folder-move"}
	<div class="lumina-batch-options-group">
		<div class="lumina-batch-field-row">
			<label class="lumina-batch-label" for="lumina-batch-move-mode">
				{$tStore("batchStudio.options.moveModeLabel")}
			</label>
			<select
				id="lumina-batch-move-mode"
				class="dropdown lumina-batch-select"
				disabled={isRunningOrPaused}
				value={moveConfig.mode}
				onchange={(e) =>
					patchMoveConfig({
						mode: (e.currentTarget as HTMLSelectElement).value as FolderMoveMode,
					})}
			>
				<option value="fixed">{$tStore("batchStudio.options.moveModeFixed")}</option>
				<option value="by-tag">{$tStore("batchStudio.options.moveModeByTag")}</option>
				<option value="ai-route">{$tStore("batchStudio.options.moveModeAiRoute")}</option>
			</select>
		</div>

		{#if moveConfig.mode === "fixed"}
			<div class="lumina-batch-field-row">
				<label class="lumina-batch-label" for="lumina-batch-move-target">
					{$tStore("batchStudio.options.moveTargetFolderLabel")}
				</label>
				<BatchFolderSelect
					id="lumina-batch-move-target"
					folders={vaultFolders}
					inputClass="lumina-batch-input"
					disabled={isRunningOrPaused}
					placeholder={$tStore("batchStudio.options.moveTargetFolderPlaceholder")}
					value={moveConfig.fixedTargetFolder}
					onChange={(val) => patchMoveConfig({ fixedTargetFolder: val })}
				/>
			</div>
		{:else if moveConfig.mode === "by-tag"}
			<div class="lumina-batch-field-split is-tag-mapping">
				<input
					type="text"
					class="lumina-batch-input"
					disabled={isRunningOrPaused}
					placeholder={$tStore("batchStudio.options.moveTagPlaceholder")}
					bind:value={newMoveTagInput}
				/>
				<BatchFolderSelect
					folders={vaultFolders}
					inputClass="lumina-batch-input"
					disabled={isRunningOrPaused}
					placeholder={$tStore("batchStudio.options.moveTargetFolderPlaceholder")}
					value={newMoveTagFolderInput}
					onChange={(val) => (newMoveTagFolderInput = val)}
				/>
				<button
					type="button"
					class="lumina-batch-btn"
					disabled={isRunningOrPaused}
					onclick={addManualMoveTagMapping}
				>
					{$tStore("batchStudio.options.moveAddMappingBtn")}
				</button>
			</div>
			{#if moveConfig.tagMappings.length > 0}
				<div class="lumina-batch-tag-list">
					{#each moveConfig.tagMappings as mapping, idx (`${mapping.tag}-${idx}`)}
						<span class="lumina-batch-tag-pill is-editable">
							<span>#{mapping.tag} → {mapping.targetFolder}</span>
							<button
								type="button"
								class="lumina-batch-tag-remove"
								disabled={isRunningOrPaused}
								onclick={() => removeManualMoveTagMapping(idx)}
							>
								×
							</button>
						</span>
					{/each}
				</div>
			{/if}
		{:else if moveConfig.mode === "ai-route"}
			<div class="lumina-batch-field-split">
				<BatchFolderSelect
					folders={vaultFolders}
					inputClass="lumina-batch-input"
					disabled={isRunningOrPaused}
					placeholder={$tStore("batchStudio.options.moveAiCandidatesPlaceholder")}
					value={newMoveCandidateInput}
					onChange={(val) => (newMoveCandidateInput = val)}
					onEnter={addManualMoveCandidate}
				/>
				<button
					type="button"
					class="lumina-batch-btn"
					disabled={isRunningOrPaused}
					onclick={addManualMoveCandidate}
				>
					{$tStore("batchStudio.options.moveAddCandidateBtn")}
				</button>
			</div>
			{#if moveConfig.aiCandidateFolders.length > 0}
				<div class="lumina-batch-tag-list">
					{#each moveConfig.aiCandidateFolders as folder (folder)}
						<span class="lumina-batch-tag-pill is-editable">
							<span>{folder}</span>
							<button
								type="button"
								class="lumina-batch-tag-remove"
								disabled={isRunningOrPaused}
								onclick={() => removeManualMoveCandidate(folder)}
							>
								×
							</button>
						</span>
					{/each}
				</div>
			{/if}
		{/if}

		{#if moveConfig.mode === "by-tag" || moveConfig.mode === "ai-route"}
			<div class="lumina-batch-field-row">
				<label class="lumina-batch-label" for="lumina-batch-move-fallback">
					{$tStore("batchStudio.options.moveFallbackFolderLabel")}
				</label>
				<BatchFolderSelect
					id="lumina-batch-move-fallback"
					folders={vaultFolders}
					inputClass="lumina-batch-input"
					disabled={isRunningOrPaused}
					placeholder={$tStore("batchStudio.options.moveFallbackFolderPlaceholder")}
					value={moveConfig.fallbackFolder}
					onChange={(val) => patchMoveConfig({ fallbackFolder: val })}
				/>
			</div>
		{/if}

		<div class="lumina-batch-field-row">
			<label class="lumina-batch-label" for="lumina-batch-move-conflict">
				{$tStore("batchStudio.options.moveConflictLabel")}
			</label>
			<select
				id="lumina-batch-move-conflict"
				class="dropdown lumina-batch-select"
				disabled={isRunningOrPaused}
				value={moveConfig.conflictPolicy}
				onchange={(e) =>
					patchMoveConfig({
						conflictPolicy: (e.currentTarget as HTMLSelectElement)
							.value as MoveConflictPolicy,
					})}
			>
				<option value="rename-suffix">
					{$tStore("batchStudio.options.moveConflictRename")}
				</option>
				<option value="skip">{$tStore("batchStudio.options.moveConflictSkip")}</option>
			</select>
		</div>
	</div>
{/if}

<style>
	.lumina-batch-info-banner {
		padding: 8px 10px;
		border-radius: 6px;
		background: var(--background-primary);
		border-left: 3px solid var(--interactive-accent);
		font-size: 12px;
		color: var(--text-muted);
	}

	.lumina-batch-no-model-banner {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 8px;
		padding: 6px 10px;
		border-radius: 6px;
		border: 1px solid color-mix(in srgb, var(--text-warning) 45%, transparent);
		background: color-mix(in srgb, var(--text-warning) 10%, var(--background-primary));
		font-size: 12px;
		color: var(--text-normal);
	}

	.lumina-batch-no-model-banner__msg {
		flex: 1 1 180px;
	}

	.lumina-batch-no-model-banner__btn {
		flex-shrink: 0;
	}

	.lumina-batch-field-row {
		display: flex;
		align-items: center;
		gap: 8px;
	}

	.lumina-batch-field-split {
		display: flex;
		align-items: center;
		gap: 8px;
	}

	/* split 행 내 입력칸과 BatchFolderSelect(flex-basis: 0)가 공존할 때 0px 찌그러짐 방지 */
	.lumina-batch-field-split > .lumina-batch-input,
	.lumina-batch-field-split > .lumina-batch-select {
		flex: 1 1 0;
		min-width: 0;
	}

	.lumina-batch-field-split > .lumina-batch-btn {
		flex-shrink: 0;
		white-space: nowrap;
	}

	.lumina-batch-field-split.is-tag-mapping {
		flex-wrap: wrap;
	}

	.lumina-batch-field-split.is-tag-mapping > .lumina-batch-input {
		flex: 1 1 110px;
		min-width: 100px;
	}

	.lumina-batch-field-split.is-tag-mapping > :global(.lumina-folder-select) {
		flex: 1.4 1 150px;
		min-width: 140px;
	}

	.lumina-batch-label {
		font-size: 12px;
		color: var(--text-muted);
		white-space: nowrap;
	}

	.lumina-batch-input,
	.lumina-batch-textarea {
		width: 100%;
		padding: 5px 8px;
		border-radius: 6px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-primary);
		color: var(--text-normal);
		font-size: 12px;
	}

	.lumina-batch-input:disabled,
	.lumina-batch-textarea:disabled {
		opacity: 0.55;
		cursor: not-allowed;
	}

	/* Obsidian 네이티브 select.dropdown의 쉐브론 아이콘(background-image)을 유지하면서 클릭 가능한 드롭다운 외형을 명확히 표시 */
	select.lumina-batch-select {
		box-sizing: border-box;
		width: 100%;
		min-width: 0;
		height: var(--input-height, 30px);
		padding-inline: 8px 28px;
		border-radius: 6px;
		border: 1px solid var(--background-modifier-border);
		background-color: var(--interactive-normal);
		color: var(--text-normal);
		font-size: 12px;
		box-shadow: none;
		text-overflow: ellipsis;
		cursor: pointer;
		transition: border-color 0.15s ease, background-color 0.15s ease;
	}

	select.lumina-batch-select:hover:not(:disabled) {
		border-color: var(--background-modifier-border-hover);
		background-color: var(--interactive-hover);
	}

	select.lumina-batch-select:focus-visible {
		outline: none;
		border-color: var(--interactive-accent);
		box-shadow: 0 0 0 2px color-mix(in srgb, var(--interactive-accent) 20%, transparent);
	}

	select.lumina-batch-select:disabled {
		opacity: 0.55;
		cursor: not-allowed;
	}

	.lumina-batch-checkbox-row {
		display: flex;
		align-items: center;
		gap: 6px;
		font-size: 12px;
		cursor: pointer;
	}

	.lumina-batch-checkbox-row.is-disabled,
	.lumina-batch-checkbox-row:has(input:disabled) {
		opacity: 0.55;
		cursor: not-allowed;
	}

	.lumina-batch-checkbox-row input:disabled {
		cursor: not-allowed;
	}

	.lumina-batch-checkbox-inline {
		display: flex;
		flex-wrap: wrap;
		gap: 12px;
	}

	.lumina-batch-options-group {
		display: flex;
		flex-direction: column;
		gap: 8px;
	}

	.lumina-batch-var-chips {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 5px;
	}

	.lumina-batch-var-chips__hint {
		font-size: 11px;
		color: var(--text-muted);
	}

	.lumina-batch-chip-btn {
		padding: 2px 7px;
		border-radius: 4px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-primary);
		color: var(--interactive-accent);
		font-family: var(--font-monospace);
		font-size: 11px;
		cursor: pointer;
	}

	.lumina-batch-chip-btn:disabled {
		opacity: 0.55;
		cursor: not-allowed;
	}

	.lumina-batch-btn {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		padding: 5px 10px;
		border-radius: 6px;
		font-size: 12px;
		cursor: pointer;
	}

	.lumina-batch-btn:disabled {
		opacity: 0.55;
		cursor: not-allowed;
	}

	.lumina-batch-tag-list {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
	}

	.lumina-batch-tag-pill {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		padding: 2px 8px;
		border-radius: 999px;
		background: rgba(var(--color-accent-rgb, 139, 92, 246), 0.14);
		color: var(--interactive-accent);
		font-size: 12px;
		font-weight: 500;
	}

	.lumina-batch-tag-remove {
		border: none;
		background: transparent;
		color: inherit;
		cursor: pointer;
		padding: 0 2px;
		font-size: 13px;
		line-height: 1;
	}

	.lumina-batch-tag-remove:disabled {
		opacity: 0.45;
		cursor: not-allowed;
	}

	:global(body.is-mobile) button:not(.lumina-folder-select__icon-btn) {
		height: auto;
		min-height: 28px;
		box-shadow: none;
	}

	:global(body.is-mobile) .lumina-batch-btn,
	:global(body.is-mobile) .lumina-batch-chip-btn {
		padding: 4px 10px;
		line-height: 1.2;
	}

	:global(body.is-mobile) input:not([type="checkbox"]):not([type="radio"]):not([type="range"]) {
		height: auto;
		min-height: 28px;
		padding-top: 3px;
		padding-bottom: 3px;
	}

	:global(body.is-mobile) select.lumina-batch-select {
		height: auto;
		min-height: 30px;
		padding-block: 4px;
		padding-inline: 8px 30px;
	}

	@container (max-width: 720px) {
		.lumina-batch-field-row,
		.lumina-batch-field-split {
			flex-wrap: wrap;
		}
	}
</style>

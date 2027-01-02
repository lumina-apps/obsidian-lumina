<script lang="ts">
	import type { TFile } from "obsidian";
	import { setBatchScopeConfig } from "../../../core/store/batchStore";
	import { tStore } from "../../../shared/locales/index";
	import type { BatchRecipeId, BatchScopeConfig } from "../../../shared/types/batch.types";
	import BatchFolderSelect from "../../../shared/ui/BatchFolderSelect.svelte";
	import { icon } from "../../../shared/utils/iconAction";

	const LIST_PAGE_SIZE = 50;
	const MAX_INLINE_IGNORED_ENTRIES = 5;

	let {
		scopeConfig,
		activeRecipeId,
		isRunningOrPaused,
		isLocalOnlyRecipe,
		isSummaryFiltering = false,
		vaultFolders,
		healthIgnoredEntries = [],
		showSkipExistingCheckbox,
		matchedFiles = [],
		matchedCount,
		skippedCount,
		totalScanned,
		resourceEstimate,
		onOpenNote,
	}: {
		scopeConfig: BatchScopeConfig;
		activeRecipeId: BatchRecipeId;
		isRunningOrPaused: boolean;
		isLocalOnlyRecipe: boolean;
		isSummaryFiltering?: boolean;
		vaultFolders: string[];
		healthIgnoredEntries?: string[];
		showSkipExistingCheckbox: boolean;
		matchedFiles?: TFile[];
		matchedCount: number;
		skippedCount: number;
		totalScanned: number;
		resourceEstimate: { estimatedTokens: number; estimatedSeconds: number };
		onOpenNote?: (path: string) => void;
	} = $props();

	let isListExpanded = $state(false);
	let visibleListCount = $state(LIST_PAGE_SIZE);

	const isHealthIgnoreChecked = $derived(Boolean(scopeConfig.applyHealthIgnoreRules));
	const healthIgnoreSummaryText = $derived.by(() => {
		if (healthIgnoredEntries.length === 0) return "";
		const shown = healthIgnoredEntries.slice(0, MAX_INLINE_IGNORED_ENTRIES).join(", ");
		const remaining = healthIgnoredEntries.length - MAX_INLINE_IGNORED_ENTRIES;
		return remaining > 0
			? $tStore("batchStudio.target.healthIgnoreSummaryMore", {
					items: shown,
					more: remaining,
				})
			: $tStore("batchStudio.target.healthIgnoreSummary", {
					items: shown,
				});
	});
	const visibleMatchedFiles = $derived(matchedFiles.slice(0, visibleListCount));

	$effect(() => {
		if (matchedFiles.length === 0) {
			isListExpanded = false;
			visibleListCount = LIST_PAGE_SIZE;
		} else if (visibleListCount > matchedFiles.length && visibleListCount > LIST_PAGE_SIZE) {
			visibleListCount = Math.max(LIST_PAGE_SIZE, matchedFiles.length);
		}
	});

	/** 볼트 상대 경로에서 상위 폴더 경로만 추출합니다. */
	function getFolderLabel(path: string): string {
		const slashIdx = path.lastIndexOf("/");
		return slashIdx >= 0 ? path.slice(0, slashIdx) : "";
	}
</script>

<!-- Step 1: 대상 노트 및 스마트 필터 -->
<div class="lumina-batch-card">
	<div class="lumina-batch-card__header">
		<h3>{$tStore("batchStudio.target.sectionTitle")}</h3>
	</div>

	<div class="lumina-batch-field-row">
		<div
			class="lumina-batch-segmented"
			class:is-disabled={isRunningOrPaused}
			role="radiogroup"
			aria-label={$tStore("batchStudio.target.sectionTitle")}
		>
			<button
				type="button"
				role="radio"
				aria-checked={scopeConfig.scopeMode === "vault"}
				class:is-active={scopeConfig.scopeMode === "vault"}
				disabled={isRunningOrPaused}
				onclick={() => setBatchScopeConfig({ scopeMode: "vault" })}
			>
				{$tStore("batchStudio.target.scopeVault")}
			</button>
			<button
				type="button"
				role="radio"
				aria-checked={scopeConfig.scopeMode === "folder"}
				class:is-active={scopeConfig.scopeMode === "folder"}
				disabled={isRunningOrPaused}
				onclick={() => setBatchScopeConfig({ scopeMode: "folder" })}
			>
				{$tStore("batchStudio.target.scopeFolder")}
			</button>
		</div>
	</div>

	{#if scopeConfig.scopeMode === "folder"}
		<div class="lumina-batch-field">
			<BatchFolderSelect
				folders={vaultFolders}
				inputClass="lumina-batch-input"
				disabled={isRunningOrPaused}
				placeholder={$tStore("batchStudio.target.folderPlaceholder")}
				value={scopeConfig.folderPath}
				onChange={(val) => setBatchScopeConfig({ folderPath: val })}
			/>
			{#if !scopeConfig.folderPath.trim()}
				<div class="lumina-batch-field-hint">
					{$tStore("batchStudio.target.folderRequiredHint")}
				</div>
			{/if}
		</div>
	{/if}

	<div class="lumina-batch-field-split">
		<input
			type="text"
			class="lumina-batch-input"
			disabled={isRunningOrPaused}
			placeholder={$tStore("batchStudio.target.tagFilterPlaceholder")}
			value={scopeConfig.tagFilter}
			oninput={(e) =>
				setBatchScopeConfig({
					tagFilter: (e.currentTarget as HTMLInputElement).value,
				})}
		/>
		<label
			class="lumina-batch-inline-num"
			class:is-disabled={isRunningOrPaused}
			title={$tStore("batchStudio.target.minCharsTooltip")}
		>
			<span>{$tStore("batchStudio.target.minCharsLabel")}</span>
			<input
				type="number"
				min="0"
				step="10"
				class="lumina-batch-input is-short"
				disabled={isRunningOrPaused}
				value={scopeConfig.minContentLength}
				oninput={(e) =>
					setBatchScopeConfig({
						minContentLength: Math.max(
							0,
							Number((e.currentTarget as HTMLInputElement).value) || 0,
						),
					})}
			/>
		</label>
	</div>

	{#if showSkipExistingCheckbox}
		<label
			class="lumina-batch-checkbox-row lumina-batch-skip-existing-row"
			class:is-disabled={isRunningOrPaused}
		>
			<input
				type="checkbox"
				disabled={isRunningOrPaused}
				checked={scopeConfig.skipIfAlreadyHasTarget}
				onchange={(e) =>
					setBatchScopeConfig({
						skipIfAlreadyHasTarget: (e.currentTarget as HTMLInputElement).checked,
					})}
			/>
			<span>
				{activeRecipeId === "summary-callout"
					? $tStore("batchStudio.target.skipExistingCallout")
					: activeRecipeId === "folder-move"
						? $tStore("batchStudio.target.skipExistingFolder")
						: $tStore("batchStudio.target.skipExistingFm")}
			</span>
		</label>
	{/if}

	<div class="lumina-batch-health-ignore-block" class:is-disabled={isRunningOrPaused}>
		<label
			class="lumina-batch-checkbox-row lumina-batch-health-ignore-row"
			class:is-disabled={isRunningOrPaused}
		>
			<input
				type="checkbox"
				disabled={isRunningOrPaused}
				checked={isHealthIgnoreChecked}
				onchange={(e) =>
					setBatchScopeConfig({
						applyHealthIgnoreRules: (e.currentTarget as HTMLInputElement).checked,
					})}
			/>
			<span>{$tStore("batchStudio.target.applyHealthIgnoreRules")}</span>
		</label>
		{#if isHealthIgnoreChecked && healthIgnoreSummaryText}
			<div
				class="lumina-batch-health-ignore-summary"
				title={healthIgnoredEntries.join(", ")}
			>
				{healthIgnoreSummaryText}
			</div>
		{/if}
	</div>

	<div class="lumina-batch-field-row">
		<span class="lumina-batch-row-label">
			{$tStore("batchStudio.target.orphanFilterLabel")}
		</span>
		<div
			class="lumina-batch-segmented"
			class:is-disabled={isRunningOrPaused}
			role="radiogroup"
			aria-label={$tStore("batchStudio.target.orphanFilterLabel")}
		>
			<button
				type="button"
				role="radio"
				aria-checked={(scopeConfig.orphanFilter ?? "all") === "all"}
				class:is-active={(scopeConfig.orphanFilter ?? "all") === "all"}
				disabled={isRunningOrPaused}
				onclick={() => setBatchScopeConfig({ orphanFilter: "all" })}
			>
				{$tStore("batchStudio.target.orphanFilterAll")}
			</button>
			<button
				type="button"
				role="radio"
				aria-checked={scopeConfig.orphanFilter === "isolated"}
				class:is-active={scopeConfig.orphanFilter === "isolated"}
				disabled={isRunningOrPaused}
				title={$tStore("batchStudio.orphans.modeIsolatedTooltip")}
				onclick={() =>
					setBatchScopeConfig({
						orphanFilter: "isolated",
						applyHealthIgnoreRules: true,
					})}
			>
				{$tStore("batchStudio.target.orphanFilterIsolated")}
			</button>
			<button
				type="button"
				role="radio"
				aria-checked={scopeConfig.orphanFilter === "no-backlinks"}
				class:is-active={scopeConfig.orphanFilter === "no-backlinks"}
				disabled={isRunningOrPaused}
				title={$tStore("batchStudio.orphans.modeNoBacklinksTooltip")}
				onclick={() =>
					setBatchScopeConfig({
						orphanFilter: "no-backlinks",
						applyHealthIgnoreRules: true,
					})}
			>
				{$tStore("batchStudio.target.orphanFilterNoBacklinks")}
			</button>
		</div>
	</div>

	<div class="lumina-batch-target-summary">
		<div class="lumina-batch-target-summary__top">
			<div class="lumina-batch-target-summary__text">
				<div class="lumina-batch-target-summary__main">
					{#if isSummaryFiltering}
						{$tStore("batchStudio.target.filteringSummary")}
					{:else}
						{$tStore("batchStudio.target.matchedSummary", {
							matched: matchedCount,
							skipped: skippedCount,
							total: totalScanned,
						})}
					{/if}
				</div>
				<div class="lumina-batch-target-summary__est">
					{#if isSummaryFiltering}
						—
					{:else if isLocalOnlyRecipe}
						{$tStore("batchStudio.execution.estimateLocalOnly", {
							seconds: resourceEstimate.estimatedSeconds,
						})}
					{:else}
						{$tStore("batchStudio.execution.estimateSummary", {
							tokens: resourceEstimate.estimatedTokens.toLocaleString(),
							seconds: resourceEstimate.estimatedSeconds,
						})}
					{/if}
				</div>
			</div>

			{#if !isSummaryFiltering && matchedFiles.length > 0}
				<button
					type="button"
					class="lumina-batch-target-list-toggle"
					aria-expanded={isListExpanded}
					onclick={() => (isListExpanded = !isListExpanded)}
				>
					<span
						class="lumina-batch-target-list-toggle__icon"
						use:icon={isListExpanded ? "chevron-up" : "chevron-down"}
					></span>
					<span>
						{isListExpanded
							? $tStore("batchStudio.target.hideMatchedListBtn")
							: $tStore("batchStudio.target.showMatchedListBtn", {
									count: matchedFiles.length,
								})}
					</span>
				</button>
			{/if}
		</div>

		{#if isListExpanded && !isSummaryFiltering && matchedFiles.length > 0}
			<div class="lumina-batch-target-list">
				{#each visibleMatchedFiles as file (file.path)}
					{@const folder = getFolderLabel(file.path)}
					<div class="lumina-batch-target-list__item">
						<button
							type="button"
							class="lumina-batch-target-list__link"
							title={`${$tStore("common.openNote")}: ${file.path}`}
							onclick={() => onOpenNote?.(file.path)}
						>
							<span class="lumina-batch-target-list__icon" use:icon={"file-text"}></span>
							<span class="lumina-batch-target-list__name">{file.basename}</span>
						</button>
						{#if folder}
							<span class="lumina-batch-target-list__folder" title={folder}>
								{folder}
							</span>
						{/if}
					</div>
				{/each}
				{#if matchedFiles.length > visibleMatchedFiles.length}
					<button
						type="button"
						class="lumina-batch-target-list__more"
						onclick={() => (visibleListCount += LIST_PAGE_SIZE)}
					>
						{$tStore("vaultHealth.showMoreBtn", {
							count: matchedFiles.length - visibleMatchedFiles.length,
						})}
					</button>
				{/if}
			</div>
		{/if}
	</div>
</div>

<style>
	/* 트랙 내부에 선택 알약이 이동하는 세그먼트 토글 UI */
	.lumina-batch-segmented {
		display: inline-flex;
		align-items: center;
		gap: 2px;
		padding: 3px;
		border: 1px solid var(--background-modifier-border);
		border-radius: 8px;
		background: var(--background-primary-alt, var(--background-primary));
	}

	.lumina-batch-segmented.is-disabled {
		opacity: 0.6;
		cursor: not-allowed;
	}

	.lumina-batch-segmented button {
		box-sizing: border-box;
		height: auto;
		min-height: 24px;
		padding: 4px 10px;
		border: none;
		border-radius: 6px;
		background: transparent;
		box-shadow: none;
		color: var(--text-muted);
		font-size: 12px;
		font-weight: 500;
		line-height: 1.25;
		white-space: nowrap;
		cursor: pointer;
		transition: background-color 0.15s ease, color 0.15s ease, box-shadow 0.15s ease;
	}

	.lumina-batch-segmented button:hover:not(:disabled):not(.is-active) {
		background: var(--background-modifier-hover);
		color: var(--text-normal);
	}

	.lumina-batch-segmented button:focus-visible {
		outline: 2px solid var(--interactive-accent);
		outline-offset: 1px;
	}

	.lumina-batch-segmented button:disabled {
		cursor: not-allowed;
	}

	.lumina-batch-segmented button.is-active {
		background: var(--interactive-accent);
		color: var(--text-on-accent);
		font-weight: 600;
		box-shadow: 0 1px 2px rgba(0, 0, 0, 0.16);
	}

	.lumina-batch-field-row {
		display: flex;
		align-items: center;
		gap: 8px;
	}

	.lumina-batch-row-label {
		font-size: 12px;
		color: var(--text-muted);
		white-space: nowrap;
	}

	.lumina-batch-field-split {
		display: flex;
		align-items: center;
		gap: 8px;
	}

	.lumina-batch-field-split > :global(.lumina-batch-input) {
		flex: 1 1 0;
		min-width: 0;
	}

	.lumina-batch-input {
		width: 100%;
		padding: 5px 8px;
		border-radius: 6px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-primary);
		color: var(--text-normal);
		font-size: 12px;
	}

	.lumina-batch-input:disabled {
		opacity: 0.55;
		cursor: not-allowed;
	}

	.lumina-batch-input.is-short {
		width: 72px;
	}

	.lumina-batch-inline-num {
		display: flex;
		align-items: center;
		gap: 6px;
		font-size: 12px;
		color: var(--text-muted);
		white-space: nowrap;
	}

	.lumina-batch-inline-num.is-disabled {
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

	.lumina-batch-health-ignore-block {
		display: flex;
		flex-direction: column;
		gap: 2px;
	}

	.lumina-batch-health-ignore-block.is-disabled {
		opacity: 0.55;
	}

	.lumina-batch-health-ignore-block.is-disabled .lumina-batch-checkbox-row {
		opacity: 1;
	}

	.lumina-batch-health-ignore-summary {
		padding-left: 20px;
		font-size: 11px;
		color: var(--text-muted);
		line-height: 1.35;
		word-break: break-word;
	}

	.lumina-batch-target-summary {
		padding: 8px 10px;
		border-radius: 6px;
		background: var(--background-primary);
		border: 1px solid var(--background-modifier-border);
		font-size: 12px;
	}

	.lumina-batch-target-summary__top {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
	}

	.lumina-batch-target-summary__text {
		min-width: 0;
	}

	.lumina-batch-target-summary__main {
		font-weight: 600;
	}

	.lumina-batch-target-summary__est {
		margin-top: 2px;
		font-size: 11px;
		color: var(--text-muted);
	}

	.lumina-batch-target-list-toggle {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		padding: 3px 8px;
		border-radius: 5px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-secondary);
		color: var(--text-normal);
		font-size: 11.5px;
		cursor: pointer;
		height: auto;
	}

	.lumina-batch-target-list-toggle:hover {
		border-color: var(--interactive-accent);
		color: var(--interactive-accent);
	}

	.lumina-batch-target-list-toggle__icon {
		display: inline-flex;
		align-items: center;
	}

	.lumina-batch-target-list-toggle__icon :global(svg) {
		width: 12px;
		height: 12px;
	}

	.lumina-batch-target-list {
		margin-top: 8px;
		padding-top: 8px;
		border-top: 1px solid var(--background-modifier-border);
		max-height: 220px;
		overflow-y: auto;
		display: flex;
		flex-direction: column;
		gap: 2px;
	}

	.lumina-batch-target-list__item {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 10px;
		width: 100%;
		padding: 3px 6px;
		border-radius: 4px;
		min-height: 26px;
	}

	.lumina-batch-target-list__item:hover {
		background: var(--background-modifier-hover);
	}

	.lumina-batch-target-list__link {
		display: inline-flex;
		align-items: center;
		justify-content: flex-start;
		gap: 5px;
		flex: 0 1 auto;
		min-width: 0;
		max-width: 100%;
		padding: 1px 2px;
		border: none;
		border-radius: 3px;
		background: transparent;
		box-shadow: none;
		color: var(--text-normal);
		text-align: left;
		cursor: pointer;
		height: auto;
	}

	.lumina-batch-target-list__link:hover {
		color: var(--interactive-accent);
	}

	.lumina-batch-target-list__link:hover .lumina-batch-target-list__name {
		color: var(--interactive-accent);
		text-decoration: underline;
	}

	.lumina-batch-target-list__icon {
		display: inline-flex;
		align-items: center;
		flex-shrink: 0;
		color: var(--text-muted);
	}

	.lumina-batch-target-list__link:hover .lumina-batch-target-list__icon {
		color: var(--interactive-accent);
	}

	.lumina-batch-target-list__icon :global(svg) {
		width: 13px;
		height: 13px;
	}

	.lumina-batch-target-list__name {
		font-size: 12px;
		font-weight: 500;
		line-height: 1.3;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.lumina-batch-target-list__folder {
		flex: 0 1 auto;
		max-width: 45%;
		font-size: 11px;
		line-height: 1.25;
		color: var(--text-muted);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
		text-align: right;
	}

	.lumina-batch-target-list__more {
		align-self: center;
		margin-top: 4px;
		padding: 3px 10px;
		border-radius: 5px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-secondary);
		color: var(--text-muted);
		font-size: 11px;
		cursor: pointer;
		height: auto;
	}

	.lumina-batch-target-list__more:hover {
		color: var(--text-normal);
		border-color: var(--interactive-accent);
	}

	.lumina-batch-field-hint {
		margin-top: 4px;
		font-size: 11px;
		color: var(--text-warning);
	}

	:global(body.is-mobile) .lumina-batch-segmented {
		flex-wrap: wrap;
		max-width: 100%;
	}

	:global(body.is-mobile) .lumina-batch-segmented button {
		min-height: 32px;
		padding: 5px 10px;
		line-height: 1.25;
		white-space: normal;
		text-align: center;
	}

	@container (max-width: 720px) {
		.lumina-batch-field-row,
		.lumina-batch-field-split {
			flex-wrap: wrap;
		}
	}
</style>

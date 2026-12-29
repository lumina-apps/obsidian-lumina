<script lang="ts">
	import { setBatchScopeConfig } from "../../../core/store/batchStore";
	import { tStore } from "../../../shared/locales/index";
	import type { BatchRecipeId, BatchScopeConfig } from "../../../shared/types/batch.types";
	import BatchFolderSelect from "../../../shared/ui/BatchFolderSelect.svelte";

	let {
		scopeConfig,
		activeRecipeId,
		isRunningOrPaused,
		isLocalOnlyRecipe,
		isSummaryFiltering = false,
		vaultFolders,
		showSkipExistingCheckbox,
		matchedCount,
		skippedCount,
		totalScanned,
		resourceEstimate,
	}: {
		scopeConfig: BatchScopeConfig;
		activeRecipeId: BatchRecipeId;
		isRunningOrPaused: boolean;
		isLocalOnlyRecipe: boolean;
		isSummaryFiltering?: boolean;
		vaultFolders: string[];
		showSkipExistingCheckbox: boolean;
		matchedCount: number;
		skippedCount: number;
		totalScanned: number;
		resourceEstimate: { estimatedTokens: number; estimatedSeconds: number };
	} = $props();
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
		<label class="lumina-batch-checkbox-row" class:is-disabled={isRunningOrPaused}>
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
				onclick={() => setBatchScopeConfig({ orphanFilter: "isolated" })}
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
				onclick={() => setBatchScopeConfig({ orphanFilter: "no-backlinks" })}
			>
				{$tStore("batchStudio.target.orphanFilterNoBacklinks")}
			</button>
		</div>
	</div>

	<div class="lumina-batch-target-summary">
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

	.lumina-batch-target-summary {
		padding: 8px 10px;
		border-radius: 6px;
		background: var(--background-primary);
		border: 1px solid var(--background-modifier-border);
		font-size: 12px;
	}

	.lumina-batch-target-summary__main {
		font-weight: 600;
	}

	.lumina-batch-target-summary__est {
		margin-top: 2px;
		font-size: 11px;
		color: var(--text-muted);
	}

	.lumina-batch-field-hint {
		margin-top: 4px;
		font-size: 11px;
		color: var(--text-warning);
	}

	:global(body.is-mobile) .lumina-batch-segmented button {
		padding: 3px 10px;
		line-height: 1.2;
	}

	@container (max-width: 720px) {
		.lumina-batch-field-row,
		.lumina-batch-field-split {
			flex-wrap: wrap;
		}
	}
</style>

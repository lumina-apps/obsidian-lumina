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
		<div class="lumina-batch-segmented">
			<button
				type="button"
				class:is-active={scopeConfig.scopeMode === "vault"}
				disabled={isRunningOrPaused}
				onclick={() => setBatchScopeConfig({ scopeMode: "vault" })}
			>
				{$tStore("batchStudio.target.scopeVault")}
			</button>
			<button
				type="button"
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
		<label class="lumina-batch-inline-num">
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
		<label class="lumina-batch-checkbox-row">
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
		<div class="lumina-batch-segmented">
			<button
				type="button"
				class:is-active={(scopeConfig.orphanFilter ?? "all") === "all"}
				disabled={isRunningOrPaused}
				onclick={() => setBatchScopeConfig({ orphanFilter: "all" })}
			>
				{$tStore("batchStudio.target.orphanFilterAll")}
			</button>
			<button
				type="button"
				class:is-active={scopeConfig.orphanFilter === "isolated"}
				disabled={isRunningOrPaused}
				title={$tStore("batchStudio.orphans.modeIsolatedTooltip")}
				onclick={() => setBatchScopeConfig({ orphanFilter: "isolated" })}
			>
				{$tStore("batchStudio.target.orphanFilterIsolated")}
			</button>
			<button
				type="button"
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
			{$tStore("batchStudio.target.matchedSummary", {
				matched: matchedCount,
				skipped: skippedCount,
				total: totalScanned,
			})}
		</div>
		<div class="lumina-batch-target-summary__est">
			{#if isLocalOnlyRecipe}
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
	.lumina-batch-segmented {
		display: inline-flex;
		border: 1px solid var(--background-modifier-border);
		border-radius: 6px;
		overflow: hidden;
	}

	.lumina-batch-segmented button {
		padding: 4px 10px;
		border: none;
		background: var(--background-primary);
		color: var(--text-muted);
		cursor: pointer;
		font-size: 12px;
	}

	.lumina-batch-segmented button.is-active {
		background: var(--interactive-accent);
		color: var(--text-on-accent);
		font-weight: 600;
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

	.lumina-batch-checkbox-row {
		display: flex;
		align-items: center;
		gap: 6px;
		font-size: 12px;
		cursor: pointer;
	}

	.lumina-batch-target-summary {
		margin-top: auto;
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

	:global(body.is-mobile) .lumina-batch-segmented button {
		padding: 3px 10px;
		line-height: 1.2;
	}

	@container (max-width: 720px) {
		:global(body.is-mobile) .lumina-batch-field-row,
		:global(body.is-mobile) .lumina-batch-field-split {
			flex-wrap: wrap;
		}
	}
</style>

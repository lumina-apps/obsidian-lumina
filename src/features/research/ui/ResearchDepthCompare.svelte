<script lang="ts">
	import { tStore } from "../../../shared/locales/index";
	import type { ResearchDepth } from "../../../shared/types/research.types";

	let {
		depthOptions,
		selectedDepth,
		previewDepth,
		isPro,
		disabled = false,
		onSelectDepth,
	}: {
		depthOptions: readonly ResearchDepth[];
		selectedDepth: ResearchDepth;
		previewDepth: ResearchDepth;
		isPro: boolean;
		disabled?: boolean;
		onSelectDepth: (depth: ResearchDepth) => void;
	} = $props();

	// Quick/Standard/Deep 전체 비교 목록 펼침 상태
	let showDepthCompare = $state(false);
</script>

<div class="lumina-depth-hint-row">
	<div class="lumina-depth-hint-text">
		<span class="lumina-depth-hint-name">
			{$tStore(`deepResearch.depth.${previewDepth}`)}
		</span>
		{#if previewDepth !== "quick" && !isPro}
			<span class="lumina-depth-pro-badge">PRO</span>
		{/if}
		<span class="lumina-depth-hint-desc">
			{$tStore(`deepResearch.depthDesc.${previewDepth}`)}
		</span>
	</div>
	<button
		type="button"
		class="lumina-link-btn lumina-depth-compare-toggle"
		aria-expanded={showDepthCompare}
		onclick={() => (showDepthCompare = !showDepthCompare)}
	>
		{$tStore(showDepthCompare ? "deepResearch.depthDesc.hideCompareBtn" : "deepResearch.depthDesc.compareBtn")}
	</button>
</div>

{#if showDepthCompare}
	<div class="lumina-depth-compare-list">
		{#each depthOptions as depthOpt}
			<button
				type="button"
				class="lumina-depth-compare-item"
				class:is-active={selectedDepth === depthOpt}
				disabled={disabled}
				onclick={() => onSelectDepth(depthOpt)}
			>
				<span class="lumina-depth-compare-head">
					<span class="lumina-depth-hint-name">
						{$tStore(`deepResearch.depth.${depthOpt}`)}
					</span>
					{#if depthOpt !== "quick" && !isPro}
						<span class="lumina-depth-pro-badge">🔒 PRO</span>
					{/if}
				</span>
				<span class="lumina-depth-hint-desc">
					{$tStore(`deepResearch.depthDesc.${depthOpt}`)}
				</span>
			</button>
		{/each}
	</div>
{/if}

<style>
	.lumina-depth-hint-row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		padding-top: 6px;
		border-top: 1px solid var(--background-modifier-border);
		font-size: 0.78em;
		color: var(--text-muted);
	}
	.lumina-depth-hint-text {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 6px;
		min-width: 0;
	}
	.lumina-depth-hint-name {
		font-weight: 600;
		color: var(--text-normal);
	}
	.lumina-depth-pro-badge {
		font-size: 0.85em;
		font-weight: 600;
		padding: 1px 5px;
		border-radius: 4px;
		color: var(--text-accent);
		background: color-mix(in srgb, var(--interactive-accent) 14%, transparent);
	}
	.lumina-depth-hint-desc {
		color: var(--text-muted);
	}
	.lumina-depth-compare-toggle {
		flex-shrink: 0;
		font-size: 0.95em;
		text-decoration: underline;
		text-underline-offset: 2px;
	}
	.lumina-depth-compare-list {
		display: flex;
		flex-direction: column;
		gap: 4px;
		padding-top: 2px;
	}
	.lumina-depth-compare-item {
		display: flex;
		align-items: baseline;
		justify-content: flex-start;
		flex-wrap: wrap;
		gap: 6px 10px;
		width: 100%;
		text-align: left;
		padding: 6px 8px;
		border-radius: 6px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-primary);
		box-shadow: none;
		cursor: pointer;
		font-size: 0.78em;
	}
	.lumina-depth-compare-item:hover:not(:disabled) {
		border-color: var(--interactive-accent);
	}
	.lumina-depth-compare-item:disabled {
		opacity: 0.55;
		cursor: not-allowed;
	}
	.lumina-depth-compare-item.is-active {
		border-color: var(--interactive-accent);
		background: color-mix(in srgb, var(--interactive-accent) 8%, var(--background-primary));
	}
	.lumina-depth-compare-head {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		min-width: 90px;
	}
</style>

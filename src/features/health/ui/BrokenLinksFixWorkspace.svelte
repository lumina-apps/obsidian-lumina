<script lang="ts">
	import { tStore } from "../../../shared/locales/index";
	import BatchDiffPreview from "../../../shared/ui/BatchDiffPreview.svelte";
	import { icon } from "../../../shared/utils/iconAction";
	import type { BrokenLinkFilePreview } from "../fixers/brokenLinkFixer";

	let {
		previews,
		selectedLinkCount,
		isAnyBusy,
		isBuildingPreviews,
		showAllPreviews = $bindable(false),
		defaultPreviewLimit = 6,
		onApplyFixes,
	}: {
		previews: BrokenLinkFilePreview[];
		selectedLinkCount: number;
		isAnyBusy: boolean;
		isBuildingPreviews: boolean;
		showAllPreviews: boolean;
		defaultPreviewLimit?: number;
		onApplyFixes: () => void;
	} = $props();

	const displayedPreviews = $derived(
		showAllPreviews ? previews : previews.slice(0, defaultPreviewLimit),
	);
</script>

<section class="lumina-health-fix-panel">
	<div class="lumina-health-fix-panel__head">
		<div class="lumina-health-fix-panel__meta">
			<strong>{$tStore("vaultHealth.previewDiffBtn")} ({previews.length})</strong>
			<span class="lumina-health-more-note">
				{$tStore("vaultHealth.brokenLinkSelectedSummary", {
					links: selectedLinkCount,
					files: previews.length,
				})}
			</span>
		</div>
		<button
			type="button"
			class="mod-cta lumina-health-pro-btn"
			disabled={isAnyBusy || previews.length === 0}
			onclick={onApplyFixes}
		>
			<span class="lumina-health-btn-icon" use:icon={"check"}></span>
			<span>{$tStore("vaultHealth.brokenLinkApplyBtn")}</span>
		</button>
	</div>
	{#if isBuildingPreviews}
		<div class="lumina-health-more-note">{$tStore("common.loading")}</div>
	{:else if previews.length === 0}
		<div class="lumina-health-more-note">
			{$tStore("vaultHealth.brokenLinkNoMatchNotice")}
		</div>
	{:else}
		<div class="lumina-health-diff-stack">
			{#each displayedPreviews as preview (preview.path)}
				<div class="lumina-health-diff-file">
					<div class="lumina-health-diff-file__path">{preview.path}</div>
					<BatchDiffPreview lines={preview.diffLines} onlyChanged maxLines={12} compact />
				</div>
			{/each}
			{#if previews.length > defaultPreviewLimit}
				<div class="lumina-health-preview-toggle">
					<button
						type="button"
						class="lumina-health-btn"
						onclick={() => (showAllPreviews = !showAllPreviews)}
					>
						{showAllPreviews
							? $tStore("vaultHealth.brokenLinkCollapsePreviewsBtn")
							: $tStore("vaultHealth.brokenLinkShowAllPreviewsBtn", {
									count: previews.length,
								})}
					</button>
				</div>
			{/if}
		</div>
	{/if}
</section>

<style>
	.lumina-health-fix-panel {
		max-width: 960px;
		width: 100%;
		margin: 0 auto;
		padding: 12px 14px;
		border-radius: 8px;
		border: 1px solid var(--interactive-accent);
		background: var(--background-secondary);
		display: flex;
		flex-direction: column;
		gap: 10px;
	}

	.lumina-health-fix-panel__head {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
	}

	.lumina-health-fix-panel__meta {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px;
	}

	.lumina-health-preview-toggle {
		display: flex;
		justify-content: flex-start;
		padding-top: 2px;
	}
</style>

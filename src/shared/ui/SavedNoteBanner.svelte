<script lang="ts">
	import type { Snippet } from "svelte";

	let {
		summaryText,
		unsavedBadgeText = null,
		statusMessage = null,
		variant = "inline",
		actions,
		rowClass = "",
		infoClass = "",
		summaryClass = "",
		unsavedBadgeClass = "",
		actionsClass = "",
		statusClass = "",
	}: {
		summaryText: string;
		unsavedBadgeText?: string | null;
		statusMessage?: string | null;
		/** "inline": ResearchSaveBar용 인라인 행, "surface": CaptureSaveBar용 배경 카드 */
		variant?: "inline" | "surface";
		actions: Snippet;
		rowClass?: string;
		infoClass?: string;
		summaryClass?: string;
		unsavedBadgeClass?: string;
		actionsClass?: string;
		statusClass?: string;
	} = $props();
</script>

<div class={`lumina-saved-banner is-${variant} ${rowClass}`.trim()}>
	<div class={`lumina-saved-banner__info ${infoClass}`.trim()}>
		<span class={`lumina-saved-banner__summary ${summaryClass}`.trim()}>
			{summaryText}
		</span>
		{#if unsavedBadgeText}
			<span class={`lumina-saved-banner__unsaved ${unsavedBadgeClass}`.trim()}>
				{unsavedBadgeText}
			</span>
		{/if}
	</div>
	<div class={`lumina-saved-banner__actions ${actionsClass}`.trim()}>
		{@render actions()}
	</div>
</div>
{#if statusMessage}
	<div class={`lumina-saved-banner__status ${statusClass}`.trim()}>
		{statusMessage}
	</div>
{/if}

<style>
	.lumina-saved-banner {
		display: flex;
		align-items: center;
		justify-content: space-between;
		flex-wrap: wrap;
		gap: 8px;
		font-size: 0.82em;
	}

	.lumina-saved-banner.is-surface {
		padding: 6px 10px;
		border-radius: 6px;
		background: var(--background-secondary);
		font-size: 0.83em;
	}

	.lumina-saved-banner__info {
		display: inline-flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 6px;
		min-width: 0;
	}

	.lumina-saved-banner.is-inline .lumina-saved-banner__summary {
		color: var(--text-success, var(--interactive-accent));
		font-weight: 600;
	}

	.lumina-saved-banner__unsaved {
		padding: 1px 6px;
		border-radius: 999px;
		font-size: 0.82em;
		font-weight: 600;
		color: var(--text-warning);
		border: 1px solid color-mix(in srgb, var(--text-warning) 40%, transparent);
		background: color-mix(in srgb, var(--text-warning) 12%, transparent);
	}

	.lumina-saved-banner__actions {
		display: inline-flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 6px;
	}

	.lumina-saved-banner__status {
		font-size: 0.78em;
		color: var(--text-muted);
	}
</style>

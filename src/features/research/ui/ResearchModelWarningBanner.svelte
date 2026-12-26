<script lang="ts">
	import { tStore } from "../../../shared/locales/index";
	import { icon } from "../../../shared/utils/iconAction";

	let {
		onOpenConnectionsSettings,
	}: {
		onOpenConnectionsSettings: () => void;
	} = $props();
</script>

<div class="lumina-research-model-warning" role="alert">
	<span
		class="lumina-research-model-warning__icon"
		use:icon={"alert-triangle"}
		aria-hidden="true"
	></span>
	<span class="lumina-research-model-warning__msg">
		{$tStore("deepResearch.errors.noLlmProvider")}
	</span>
	<button
		type="button"
		class="lumina-research-model-warning__btn"
		onclick={onOpenConnectionsSettings}
	>
		{$tStore("common.openSettings")}
	</button>
</div>

<style>
	.lumina-research-model-warning {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 8px;
		padding: 8px 12px;
		border-radius: 8px;
		border: 1px solid color-mix(in srgb, var(--text-warning) 45%, transparent);
		background: color-mix(in srgb, var(--text-warning) 10%, var(--background-secondary));
		font-size: 0.83em;
		flex-shrink: 0;
	}
	.lumina-research-model-warning__icon {
		display: inline-flex;
		align-items: center;
		flex-shrink: 0;
		color: var(--text-warning);
	}
	.lumina-research-model-warning__icon :global(svg) {
		width: 15px;
		height: 15px;
	}
	.lumina-research-model-warning__msg {
		flex: 1 1 200px;
		color: var(--text-normal);
	}
	button.lumina-research-model-warning__btn {
		flex-shrink: 0;
		cursor: pointer;
	}
</style>

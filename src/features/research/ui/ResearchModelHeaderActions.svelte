<script lang="ts">
	import { tStore } from "../../../shared/locales/index";
	import { icon } from "../../../shared/utils/iconAction";
	import type { ResolvedResearchLlmInfo } from "../researchPreferences";

	let {
		resolvedLlmInfo,
		onOpenSettings,
	}: {
		resolvedLlmInfo: ResolvedResearchLlmInfo | null;
		onOpenSettings: () => void;
	} = $props();
</script>

<div class="lumina-research-llm-actions">
	{#if resolvedLlmInfo}
		<span
			class="lumina-research-model-chip"
			title={`${$tStore("common.model")}: ${resolvedLlmInfo.providerName} · ${resolvedLlmInfo.modelId}`}
		>
			<span
				class="lumina-research-model-chip__icon"
				use:icon={"sparkles"}
				aria-hidden="true"
			></span>
			<span class="lumina-research-model-chip__text">{resolvedLlmInfo.modelId}</span>
		</span>
	{/if}
	<button
		type="button"
		class="lumina-research-settings-btn"
		title={$tStore("common.openSettings")}
		aria-label={$tStore("common.openSettings")}
		onclick={onOpenSettings}
	>
		<span
			class="lumina-research-settings-btn__icon"
			use:icon={"settings"}
			aria-hidden="true"
		></span>
	</button>
</div>

<style>
	.lumina-research-llm-actions {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		max-width: 100%;
		flex-shrink: 0;
	}
	.lumina-research-model-chip {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		max-width: 220px;
		padding: 3px 8px;
		border-radius: 999px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-secondary);
		color: var(--text-muted);
		font-size: 0.78em;
		font-family: var(--font-monospace);
	}
	.lumina-research-model-chip__icon,
	.lumina-research-settings-btn__icon {
		display: inline-flex;
		align-items: center;
		flex-shrink: 0;
	}
	.lumina-research-model-chip__icon :global(svg) {
		width: 12px;
		height: 12px;
		color: var(--text-accent);
	}
	.lumina-research-model-chip__text {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	button.lumina-research-settings-btn {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 28px;
		height: 28px;
		padding: 0;
		border-radius: 6px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-secondary);
		color: var(--text-muted);
		box-shadow: none;
		cursor: pointer;
	}
	button.lumina-research-settings-btn:hover {
		color: var(--text-normal);
		background: var(--background-modifier-hover);
		box-shadow: none;
	}
	.lumina-research-settings-btn__icon :global(svg) {
		width: 14px;
		height: 14px;
	}
</style>

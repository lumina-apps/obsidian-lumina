<script lang="ts">
	import { tStore } from "../../../shared/locales/index";

	let {
		customTemplatePath,
		customTemplateError,
		isPlanning,
		isCreatingStarter,
		onPathInput,
		onPickCustomTemplate,
		onCreateStarterTemplate,
		onSwitchToBriefing,
	}: {
		customTemplatePath: string;
		customTemplateError: string | null;
		isPlanning: boolean;
		isCreatingStarter: boolean;
		onPathInput: (path: string) => void;
		onPickCustomTemplate?: () => void;
		onCreateStarterTemplate: () => void | Promise<void>;
		onSwitchToBriefing: () => void;
	} = $props();
</script>

<div class="lumina-custom-tpl-bar">
	<div class="lumina-custom-tpl-row">
		<input
			type="text"
			class="lumina-custom-tpl-input"
			class:is-invalid={Boolean(customTemplateError)}
			aria-label={$tStore("deepResearch.templates.customPathLabel")}
			aria-invalid={Boolean(customTemplateError)}
			value={customTemplatePath}
			disabled={isPlanning}
			placeholder={$tStore("deepResearch.templates.customPathPlaceholder")}
			oninput={(e) => onPathInput((e.currentTarget as HTMLInputElement).value)}
		/>
		{#if onPickCustomTemplate}
			<button
				type="button"
				class="lumina-tpl-action-btn"
				disabled={isPlanning}
				onclick={onPickCustomTemplate}
			>
				{$tStore("deepResearch.templates.pickTemplateBtn")}
			</button>
		{/if}
		<button
			type="button"
			class="lumina-tpl-action-btn"
			disabled={isPlanning || isCreatingStarter}
			onclick={() => void onCreateStarterTemplate()}
		>
			{$tStore("deepResearch.templates.createStarterShortBtn")}
		</button>
	</div>
	{#if customTemplateError}
		<div class="lumina-custom-tpl-warn" role="alert">
			<span>{customTemplateError}</span>
			<button
				type="button"
				class="lumina-custom-tpl-switch"
				disabled={isPlanning}
				onclick={onSwitchToBriefing}
			>
				{$tStore("deepResearch.templates.switchToBriefingBtn")}
			</button>
		</div>
	{/if}
</div>

<style>
	.lumina-custom-tpl-bar {
		display: flex;
		flex-direction: column;
		gap: 6px;
		padding-top: 6px;
		border-top: 1px solid var(--background-modifier-border);
	}
	.lumina-custom-tpl-row {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px;
	}
	.lumina-custom-tpl-input {
		flex: 1 1 200px;
		min-width: 0;
		font-size: 0.82em;
	}
	.lumina-custom-tpl-input.is-invalid {
		border-color: var(--text-warning);
	}
	.lumina-tpl-action-btn {
		padding: 4px 10px;
		font-size: 0.8em;
		height: auto;
	}
	.lumina-custom-tpl-warn {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px;
		padding: 5px 8px;
		border-radius: 6px;
		font-size: 0.78em;
		line-height: 1.35;
		color: var(--text-warning);
		border: 1px solid color-mix(in srgb, var(--text-warning) 45%, transparent);
		background: color-mix(in srgb, var(--text-warning) 10%, transparent);
	}
	.lumina-custom-tpl-switch {
		padding: 0;
		border: none;
		background: transparent;
		box-shadow: none;
		color: var(--interactive-accent);
		font-size: inherit;
		font-weight: 600;
		text-decoration: underline;
		cursor: pointer;
	}
</style>

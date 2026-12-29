<script lang="ts">
	import { tStore } from "../../../shared/locales/index";
	import type { DailyTemplateKind } from "../../../shared/types/daily.types";
	import { iconAction } from "../../../shared/utils/domUtils";
	import type { DailyTemplateValidationResult } from "../dailyTemplates";

	let {
		kind,
		validation,
		isPro,
		disabled,
		isCreatingStarter = false,
		onPick,
		onCreateStarter,
		onReset,
		onOpen,
	}: {
		kind: DailyTemplateKind;
		validation: DailyTemplateValidationResult;
		isPro: boolean;
		disabled: boolean;
		isCreatingStarter?: boolean;
		onPick: () => void;
		onCreateStarter?: () => void;
		onReset: () => void;
		onOpen: (path: string) => void;
	} = $props();

	const isDefault = $derived(!isPro || validation.status === "empty");
	const canCreateStarter = $derived(
		isPro && validation.status === "empty" && Boolean(onCreateStarter),
	);
	const isValid = $derived(isPro && validation.status === "valid");
	const isMissing = $derived(
		isPro && (validation.status === "not-found" || validation.status === "invalid-path"),
	);
</script>

<div class="lumina-daily-tpl-bar" data-daily-template-bar={kind}>
	<div class="lumina-daily-tpl-bar__info">
		<span
			class="lumina-daily-tpl-bar__icon"
			use:iconAction={isMissing ? "alert-triangle" : "file-code"}
			aria-hidden="true"
		></span>
		<span class="lumina-daily-tpl-bar__label">{$tStore("dailyNote.templates.label")}:</span>

		{#if isDefault}
			<span class="lumina-daily-tpl-bar__default">{$tStore("dailyNote.templates.defaultLabel")}</span>
		{:else if isValid && validation.status === "valid"}
			<button
				type="button"
				class="lumina-daily-tpl-chip"
				title={validation.normalizedPath}
				onclick={() => onOpen(validation.normalizedPath)}
			>
				{validation.file.basename}
			</button>
		{:else if isMissing}
			<span
				class="lumina-daily-tpl-bar__missing"
				title={validation.normalizedPath}
			>
				{$tStore("dailyNote.templates.missingBadge")}
			</span>
		{/if}
	</div>

	<div class="lumina-daily-tpl-bar__actions">
		{#if isDefault}
			<button
				type="button"
				class="lumina-daily-tpl-btn"
				disabled={disabled || isCreatingStarter}
				onclick={onPick}
			>
				{$tStore("dailyNote.templates.pickBtn")}{!isPro ? " 🔒 PRO" : ""}
			</button>
			{#if canCreateStarter}
				<button
					type="button"
					class="lumina-daily-tpl-btn"
					data-daily-template-action="create-starter"
					title={$tStore("dailyNote.templates.createSampleTooltip")}
					disabled={disabled || isCreatingStarter}
					onclick={() => onCreateStarter?.()}
				>
					{$tStore("dailyNote.templates.createSampleBtn")}
				</button>
			{/if}
		{:else}
			<button
				type="button"
				class="lumina-daily-tpl-btn"
				{disabled}
				onclick={onPick}
			>
				{$tStore("dailyNote.templates.changeBtn")}
			</button>
			<button
				type="button"
				class="lumina-daily-tpl-btn"
				{disabled}
				onclick={onReset}
			>
				{$tStore("dailyNote.templates.resetToDefaultBtn")}
			</button>
		{/if}
	</div>
</div>

<style>
	.lumina-daily-tpl-bar {
		display: flex;
		align-items: center;
		justify-content: space-between;
		flex-wrap: wrap;
		gap: 6px 10px;
		min-width: 0;
		box-sizing: border-box;
		padding: 6px 9px;
		border: 1px solid var(--background-modifier-border);
		border-radius: 6px;
		background: var(--background-secondary);
		font-size: 0.78em;
		line-height: 1.3;
	}

	.lumina-daily-tpl-bar__info {
		display: flex;
		align-items: center;
		flex: 1 1 160px;
		gap: 5px;
		min-width: 0;
	}

	.lumina-daily-tpl-bar__icon {
		display: inline-flex;
		align-items: center;
		color: var(--text-muted);
		flex-shrink: 0;
	}

	.lumina-daily-tpl-bar__icon :global(svg) {
		width: 13px;
		height: 13px;
	}

	.lumina-daily-tpl-bar__label {
		color: var(--text-muted);
		font-weight: 500;
		flex-shrink: 0;
	}

	.lumina-daily-tpl-bar__default {
		color: var(--text-normal);
		font-weight: 500;
	}

	.lumina-daily-tpl-bar__missing {
		color: var(--text-warning);
		font-weight: 600;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.lumina-daily-tpl-chip {
		padding: 1px 6px;
		height: auto;
		min-height: 0;
		min-width: 0;
		flex: 0 1 auto;
		max-width: 100%;
		border: 1px solid color-mix(in srgb, var(--interactive-accent) 35%, transparent);
		border-radius: 4px;
		background: color-mix(in srgb, var(--interactive-accent) 10%, transparent);
		box-shadow: none;
		color: var(--text-accent);
		font-size: inherit;
		font-weight: 500;
		cursor: pointer;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.lumina-daily-tpl-chip:hover {
		background: color-mix(in srgb, var(--interactive-accent) 18%, transparent);
	}

	.lumina-daily-tpl-bar__actions {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		flex-shrink: 0;
	}

	.lumina-daily-tpl-btn {
		padding: 2px 7px;
		height: auto;
		min-height: 0;
		font-size: 0.95em;
		font-weight: 500;
		cursor: pointer;
	}

	:global(body.is-mobile) .lumina-daily-tpl-btn {
		min-height: 30px;
		padding: 4px 10px;
	}

	.lumina-daily-tpl-btn:disabled {
		cursor: not-allowed;
		opacity: 0.6;
	}
</style>

<script lang="ts">
	import { tStore } from "../../../shared/locales/index";
	import type { ResearchScope } from "../../../shared/types/research.types";

	let {
		scope,
		isWebConfigured,
		isWebOnlyBlocked,
		activeWebProviderLabel,
		onSwitchToVault,
		onOpenWebSettings,
	}: {
		scope: ResearchScope;
		isWebConfigured: boolean;
		isWebOnlyBlocked: boolean;
		activeWebProviderLabel: string;
		onSwitchToVault: () => void;
		onOpenWebSettings: () => void;
	} = $props();
</script>

{#if scope !== "vault"}
	{#if !isWebConfigured}
		<div
			class="lumina-web-status-bar"
			class:is-blocked={isWebOnlyBlocked}
			class:is-warning={!isWebOnlyBlocked}
			role={isWebOnlyBlocked ? "alert" : "status"}
		>
			<span class="lumina-web-status-text">
				{isWebOnlyBlocked
					? $tStore("deepResearch.webStatus.webOnlyBlocked")
					: $tStore("deepResearch.webStatus.vaultWebFallback")}
			</span>
			<div class="lumina-web-status-actions">
				{#if isWebOnlyBlocked}
					<button type="button" class="lumina-pill-btn" onclick={onSwitchToVault}>
						{$tStore("deepResearch.webStatus.switchToVaultBtn")}
					</button>
				{/if}
				<button type="button" class="mod-cta" onclick={onOpenWebSettings}>
					{$tStore("deepResearch.webStatus.openWebSettingsBtn")}
				</button>
			</div>
		</div>
	{:else if activeWebProviderLabel}
		<div class="lumina-web-connected-row">
			<span>{$tStore("deepResearch.webStatus.connectedBadge", { provider: activeWebProviderLabel })}</span>
			<button type="button" class="lumina-link-btn" onclick={onOpenWebSettings}>
				{$tStore("deepResearch.webStatus.openWebSettingsBtn")}
			</button>
		</div>
	{/if}
{/if}

<style>
	.lumina-web-status-bar {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 10px;
		flex-wrap: wrap;
		padding: 10px 12px;
		border-radius: 10px;
		font-size: 0.84em;
		background: var(--background-secondary);
		border: 1px solid var(--background-modifier-border);
	}
	.lumina-web-status-bar.is-blocked {
		border-color: color-mix(in srgb, var(--text-error) 45%, transparent);
		background: color-mix(in srgb, var(--text-error) 10%, transparent);
	}
	.lumina-web-status-bar.is-blocked .lumina-web-status-text {
		color: var(--text-error);
	}
	.lumina-web-status-bar.is-warning {
		border-color: color-mix(in srgb, var(--text-warning) 50%, transparent);
		background: color-mix(in srgb, var(--text-warning) 10%, transparent);
	}
	.lumina-web-status-bar.is-warning .lumina-web-status-text {
		color: var(--text-warning);
	}
	.lumina-web-status-text {
		color: var(--text-normal);
		flex: 1;
		min-width: 200px;
	}
	.lumina-web-status-actions {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		flex-wrap: wrap;
	}
	.lumina-web-connected-row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		font-size: 0.8em;
		color: var(--text-muted);
		padding: 0 4px;
	}
</style>

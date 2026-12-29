<script lang="ts">
	import { patchResearchState, researchStore } from "../../../core/store/researchStore";
	import { tStore } from "../../../shared/locales/index";
	import { icon } from "../../../shared/utils/iconAction";
	import type { ResearchController } from "../researchController";

	let {
		controller,
		onOpenWebSettings,
	}: {
		controller: ResearchController;
		onOpenWebSettings?: () => void;
	} = $props();

	const state = $derived($researchStore);
	const hasEvidence = $derived(state.evidence.length > 0);
	const vaultEvidenceCount = $derived(state.evidence.filter((e) => e.sourceType === "vault").length);
	const webEvidenceCount = $derived(state.evidence.filter((e) => e.sourceType === "web").length);
	const selectedCount = $derived(state.evidence.filter((e) => e.selected).length);
</script>

<div class="lumina-error-recovery-wrap">
	<div class="lumina-error-recovery-card" role="alert">
		<div class="lumina-error-recovery-head">
			<span class="lumina-error-recovery-icon" use:icon={"alert-triangle"}></span>
			<h3 class="lumina-error-recovery-title">{$tStore("deepResearch.error.heading")}</h3>
		</div>

		<p class="lumina-error-recovery-msg">
			{state.errorMessage || $tStore("deepResearch.error.fallbackMessage")}
		</p>

		{#if hasEvidence}
			<div class="lumina-error-recovery-hint">
				<span>{$tStore("deepResearch.error.collectedHint", { count: state.evidence.length })}</span>
				<span class="lumina-evidence-breakdown">
					<span class="lumina-evidence-breakdown-chip">
						{$tStore("deepResearch.evidence.tabVault", { count: vaultEvidenceCount })}
					</span>
					<span
						class="lumina-evidence-breakdown-chip"
						class:is-zero-web={state.scope !== "vault" && webEvidenceCount === 0}
					>
						{$tStore("deepResearch.evidence.tabWeb", { count: webEvidenceCount })}
					</span>
				</span>
			</div>
		{/if}

		<div class="lumina-error-recovery-actions">
			{#if hasEvidence}
				<button
					type="button"
					class="mod-cta"
					disabled={selectedCount === 0}
					onclick={() => void controller.resynthesizeSelected()}
				>
					{$tStore("deepResearch.error.synthesizeNowBtn", { count: selectedCount })}
				</button>
			{/if}
			{#if state.scope !== "vault" && onOpenWebSettings}
				<button type="button" onclick={onOpenWebSettings}>
					{$tStore("deepResearch.webStatus.openWebSettingsBtn")}
				</button>
			{/if}
			{#if state.plan}
				<button
					type="button"
					class:mod-cta={!hasEvidence}
					onclick={() => void controller.startExecution()}
				>
					{$tStore("deepResearch.error.retryBtn")}
				</button>
				<button
					type="button"
					onclick={() => patchResearchState({ phase: "plan-review", errorMessage: null })}
				>
					{$tStore("deepResearch.error.backToPlanBtn")}
				</button>
			{/if}
			<button type="button" onclick={() => controller.resetSession()}>
				{$tStore("deepResearch.newResearchBtn")}
			</button>
		</div>
	</div>
</div>

<style>
	.lumina-error-recovery-wrap {
		display: flex;
		align-items: center;
		justify-content: center;
		flex: 1;
		min-height: 0;
		padding: 20px;
		overflow-y: auto;
	}
	.lumina-error-recovery-card {
		max-width: 520px;
		width: 100%;
		border: 1px solid color-mix(in srgb, var(--text-error) 35%, var(--background-modifier-border));
		border-radius: 12px;
		padding: 18px 20px;
		background: var(--background-secondary);
		display: flex;
		flex-direction: column;
		gap: 12px;
	}
	.lumina-error-recovery-head {
		display: flex;
		align-items: center;
		gap: 8px;
		color: var(--text-error);
	}
	.lumina-error-recovery-icon {
		display: inline-flex;
		align-items: center;
		width: 18px;
		height: 18px;
		flex-shrink: 0;
	}
	.lumina-error-recovery-icon :global(svg) {
		width: 18px;
		height: 18px;
	}
	.lumina-error-recovery-title {
		margin: 0;
		font-size: 1.02em;
		font-weight: 600;
		color: var(--text-normal);
	}
	.lumina-error-recovery-msg {
		margin: 0;
		font-size: 0.88em;
		line-height: 1.5;
		color: var(--text-error);
		word-break: break-word;
	}
	.lumina-error-recovery-hint {
		display: flex;
		flex-direction: column;
		gap: 6px;
		padding: 8px 10px;
		border-radius: 8px;
		background: var(--background-primary);
		border: 1px solid var(--background-modifier-border);
		font-size: 0.84em;
		line-height: 1.45;
		color: var(--text-muted);
	}
	.lumina-evidence-breakdown {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		flex-wrap: wrap;
	}
	.lumina-evidence-breakdown-chip {
		font-size: 0.86em;
		padding: 1px 6px;
		border-radius: 999px;
		background: var(--background-secondary);
		border: 1px solid var(--background-modifier-border);
		color: var(--text-muted);
		white-space: nowrap;
	}
	.lumina-evidence-breakdown-chip.is-zero-web {
		color: var(--text-warning);
		border-color: color-mix(in srgb, var(--text-warning) 50%, transparent);
		background: color-mix(in srgb, var(--text-warning) 12%, transparent);
		font-weight: 600;
	}
	.lumina-error-recovery-actions {
		display: flex;
		flex-wrap: wrap;
		gap: 8px;
		padding-top: 4px;
	}
</style>

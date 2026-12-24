<script lang="ts">
	import { researchStore } from "../../../core/store/researchStore";
	import { tStore } from "../../../shared/locales/index";
	import { icon } from "../../../shared/utils/iconAction";
	import type { ResearchController } from "../researchController";

	let {
		controller,
		onBack,
	}: {
		controller: ResearchController;
		onBack: () => void;
	} = $props();

	const state = $derived($researchStore);
	const plan = $derived(state.plan);
	const enabledCount = $derived(plan ? plan.subQuestions.filter((q) => q.enabled).length : 0);
	const isLowVaultEvidence = $derived(
		Boolean(plan && state.scope !== "web" && plan.totalPreflightVaultHits < 3),
	);

	function hitClass(hits: number | undefined): string {
		if (hits === undefined) return "";
		if (hits >= 3) return "is-good";
		if (hits >= 1) return "is-mid";
		return "is-low";
	}
</script>

{#if plan}
	<div class="lumina-plan-pane">
		<div class="lumina-plan-header">
			<div>
				<h3>{$tStore("deepResearch.plan.heading")}</h3>
				<div class="lumina-plan-topic">{plan.topic}</div>
			</div>
			<div class="lumina-plan-estimate">
				<span>{$tStore("deepResearch.plan.estLlm", { count: plan.estimatedLlmCalls })}</span>
				<span>·</span>
				<span>{$tStore("deepResearch.plan.estWeb", { count: plan.estimatedWebCalls })}</span>
			</div>
		</div>

		{#if isLowVaultEvidence}
			<div class="lumina-low-evidence-banner">
				<span>
					{$tStore("deepResearch.plan.lowVaultWarning", { count: plan.totalPreflightVaultHits })}
				</span>
				{#if state.scope === "vault"}
					<button
						type="button"
						class="lumina-pill-btn"
						onclick={() => controller.setScope("vault-web")}
					>
						{$tStore("deepResearch.plan.enableWebHintBtn")}
					</button>
				{/if}
			</div>
		{/if}

		<div class="lumina-plan-list">
			{#each plan.subQuestions as q, idx (q.id)}
				<div class="lumina-plan-card" class:is-disabled={!q.enabled}>
					<div class="lumina-plan-card-top">
						<input
							type="checkbox"
							checked={q.enabled}
							onchange={() => controller.updateSubQuestion(q.id, { enabled: !q.enabled })}
						/>
						<input
							type="text"
							class="lumina-plan-q-input"
							value={q.question}
							oninput={(e) =>
								controller.updateSubQuestion(q.id, {
									question: (e.currentTarget as HTMLInputElement).value,
								})}
						/>
						{#if state.scope !== "web" && q.preflightVaultHits !== undefined}
							<span class={`lumina-hit-badge ${hitClass(q.preflightVaultHits)}`}>
								{$tStore("deepResearch.plan.vaultHits", { count: q.preflightVaultHits })}
							</span>
						{/if}
						<div class="lumina-plan-card-actions">
							<button
								type="button"
								class="lumina-icon-btn"
								disabled={idx === 0}
								onclick={() => controller.reorderSubQuestion(q.id, "up")}
								aria-label="Move up"
							>
								<span use:icon={"arrow-up"}></span>
							</button>
							<button
								type="button"
								class="lumina-icon-btn"
								disabled={idx === plan.subQuestions.length - 1}
								onclick={() => controller.reorderSubQuestion(q.id, "down")}
								aria-label="Move down"
							>
								<span use:icon={"arrow-down"}></span>
							</button>
							<button
								type="button"
								class="lumina-icon-btn"
								disabled={plan.subQuestions.length <= 1}
								onclick={() => controller.removeSubQuestion(q.id)}
								aria-label={$tStore("common.delete")}
							>
								<span use:icon={"trash-2"}></span>
							</button>
						</div>
					</div>
					<details class="lumina-plan-queries">
						<summary>{$tStore("deepResearch.plan.editQueries")}</summary>
						<div class="lumina-query-grid">
							<label>
								<span>{$tStore("deepResearch.plan.vaultQueryLabel")}</span>
								<input
									type="text"
									value={q.vaultQuery}
									oninput={(e) =>
										controller.updateSubQuestion(q.id, {
											vaultQuery: (e.currentTarget as HTMLInputElement).value,
										})}
								/>
							</label>
							<label>
								<span>{$tStore("deepResearch.plan.webQueryLabel")}</span>
								<input
									type="text"
									value={q.webQuery}
									oninput={(e) =>
										controller.updateSubQuestion(q.id, {
											webQuery: (e.currentTarget as HTMLInputElement).value,
										})}
								/>
							</label>
						</div>
					</details>
				</div>
			{/each}
		</div>

		<div class="lumina-plan-footer">
			<button type="button" class="lumina-pill-btn" onclick={() => controller.addSubQuestion("")}>
				+ {$tStore("deepResearch.plan.addQuestionBtn")}
			</button>
			<div class="lumina-plan-cta-group">
				<button type="button" onclick={onBack}>{$tStore("deepResearch.plan.backBtn")}</button>
				<button
					type="button"
					class="mod-cta"
					disabled={enabledCount === 0}
					onclick={() => void controller.startExecution()}
				>
					{$tStore("deepResearch.plan.startRunBtn")}
				</button>
			</div>
		</div>
	</div>
{/if}

<style>
	.lumina-plan-pane {
		max-width: 920px;
		box-sizing: border-box;
		margin: 12px auto;
		padding: 0 16px 20px;
		display: flex;
		flex-direction: column;
		gap: 12px;
		width: 100%;
	}
	.lumina-plan-header {
		display: flex;
		align-items: flex-start;
		justify-content: space-between;
		gap: 12px;
		flex-wrap: wrap;
	}
	.lumina-plan-header h3 {
		margin: 0 0 2px;
	}
	.lumina-plan-topic {
		color: var(--text-muted);
		font-size: 0.88em;
	}
	.lumina-plan-estimate {
		font-size: 0.78em;
		padding: 4px 10px;
		border-radius: 999px;
		background: var(--background-secondary);
		border: 1px solid var(--background-modifier-border);
		display: inline-flex;
		gap: 6px;
		color: var(--text-muted);
	}
	.lumina-low-evidence-banner {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 10px;
		padding: 8px 12px;
		border-radius: 8px;
		font-size: 0.84em;
		color: var(--text-warning);
		border: 1px solid color-mix(in srgb, var(--text-warning) 45%, transparent);
		background: color-mix(in srgb, var(--text-warning) 10%, transparent);
		flex-wrap: wrap;
	}
	.lumina-plan-list {
		display: flex;
		flex-direction: column;
		gap: 8px;
	}
	.lumina-plan-card {
		border: 1px solid var(--background-modifier-border);
		border-radius: 10px;
		padding: 10px 12px;
		background: var(--background-secondary);
		display: flex;
		flex-direction: column;
		gap: 6px;
	}
	.lumina-plan-card.is-disabled {
		opacity: 0.55;
	}
	.lumina-plan-card-top {
		display: flex;
		align-items: center;
		gap: 8px;
	}
	.lumina-plan-q-input {
		flex: 1;
		min-width: 0;
	}
	.lumina-hit-badge {
		font-size: 0.74em;
		padding: 2px 7px;
		border-radius: 999px;
		white-space: nowrap;
		font-weight: 600;
	}
	.lumina-hit-badge.is-good {
		background: color-mix(in srgb, var(--color-green, #2ea043) 18%, transparent);
		color: var(--color-green, #2ea043);
	}
	.lumina-hit-badge.is-mid {
		background: color-mix(in srgb, var(--color-orange, #d29922) 18%, transparent);
		color: var(--color-orange, #d29922);
	}
	.lumina-hit-badge.is-low {
		background: color-mix(in srgb, var(--text-error) 16%, transparent);
		color: var(--text-error);
	}
	.lumina-plan-card-actions {
		display: inline-flex;
		gap: 2px;
	}
	.lumina-icon-btn {
		background: transparent;
		border: none;
		box-shadow: none;
		cursor: pointer;
		color: var(--text-muted);
		padding: 3px;
	}
	.lumina-plan-queries {
		font-size: 0.8em;
		color: var(--text-muted);
	}
	.lumina-query-grid {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
		gap: 8px;
		margin-top: 6px;
	}
	.lumina-query-grid label {
		display: flex;
		flex-direction: column;
		gap: 4px;
	}
	.lumina-plan-footer {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 10px;
		flex-wrap: wrap;
		padding-top: 4px;
	}
	.lumina-plan-cta-group {
		display: inline-flex;
		gap: 8px;
	}
</style>

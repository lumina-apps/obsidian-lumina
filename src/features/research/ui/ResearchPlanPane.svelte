<script lang="ts">
	import type LuminaPlugin from "../../../main";
	import { hasProFeature } from "../../../core/store/entitlementStore";
	import { researchStore } from "../../../core/store/researchStore";
	import { settingsStore } from "../../../core/store/settingsStore";
	import { tStore } from "../../../shared/locales/index";
	import { icon } from "../../../shared/utils/iconAction";
	import { isWebSearchProviderConfigured } from "../../../shared/utils/webSearchConfig";
	import type { ResearchController } from "../researchController";
	import { getEffectiveResearchLimits } from "../researchProGuard";

	let {
		plugin,
		controller,
		onBack,
		onOpenWebSettings,
	}: {
		plugin: LuminaPlugin;
		controller: ResearchController;
		onBack: () => void;
		onOpenWebSettings: () => void;
	} = $props();

	const state = $derived($researchStore);
	const plan = $derived(state.plan);
	const isPro = hasProFeature("deep-research");
	const maxSubQuestions = $derived(getEffectiveResearchLimits(state.depth, $isPro).maxSubQuestions);
	const enabledSubQuestionCount = $derived(
		plan ? plan.subQuestions.filter((q) => q.enabled).length : 0,
	);
	const isAtSubQuestionLimit = $derived(
		Boolean(plan && enabledSubQuestionCount >= maxSubQuestions),
	);
	let expandedHitQuestionIds = $state<Record<string, boolean>>({});
	const webSearchConfig = $derived($settingsStore?.webSearch ?? plugin.settings.webSearch);
	const activeWebProvider = $derived(
		webSearchConfig?.enabled
			? webSearchConfig.providers.find((p) => p.type === webSearchConfig.activeProviderId)
			: undefined,
	);
	const isWebConfigured = $derived(
		Boolean(webSearchConfig?.enabled && isWebSearchProviderConfigured(activeWebProvider)),
	);
	const showVaultQuery = $derived(state.scope !== "web");
	const showWebQuery = $derived(state.scope !== "vault" && isWebConfigured);
	const showWebEstimate = $derived(showWebQuery);
	const isVaultWebFallback = $derived(state.scope === "vault-web" && !isWebConfigured);
	const validEnabledCount = $derived(
		plan ? plan.subQuestions.filter((q) => q.enabled && q.question.trim().length > 0).length : 0,
	);
	const isLowVaultEvidence = $derived(
		Boolean(plan && state.scope !== "web" && plan.totalPreflightVaultHits < 3),
	);

	// 플랜 검토 중 웹 검색 설정 연결 상태가 변경되면 예상 호출 수를 즉시 재계산
	let prevWebConfigured: boolean | undefined;
	$effect(() => {
		const current = isWebConfigured;
		if (prevWebConfigured !== undefined && prevWebConfigured !== current) {
			controller.syncPlanEstimates();
		}
		prevWebConfigured = current;
	});

	function hitClass(hits: number | undefined): string {
		if (hits === undefined) return "";
		if (hits >= 3) return "is-good";
		if (hits >= 1) return "is-mid";
		return "is-low";
	}

	function togglePreflightNotes(id: string): void {
		expandedHitQuestionIds = {
			...expandedHitQuestionIds,
			[id]: !expandedHitQuestionIds[id],
		};
	}

	function formatNoteBasename(path: string): string {
		const normalized = path.replace(/\\/g, "/");
		const fileName = normalized.split("/").pop() ?? normalized;
		return fileName.replace(/\.md$/i, "");
	}

	function openVaultNote(path: string): void {
		if (!path) return;
		void plugin.app.workspace.openLinkText(path, "", true);
	}

	function handleToggleSubQuestion(
		id: string,
		currentlyEnabled: boolean,
		inputEl: HTMLInputElement,
	): void {
		controller.updateSubQuestion(id, { enabled: !currentlyEnabled });
		// 한도 초과로 컨트롤러가 재활성화를 차단한 경우 네이티브 체크박스 DOM 상태를 실제 스토어 값으로 복원
		const actual =
			$researchStore.plan?.subQuestions.find((item) => item.id === id)?.enabled ?? currentlyEnabled;
		if (inputEl.checked !== actual) {
			inputEl.checked = actual;
		}
	}
</script>

{#if plan}
	<div class="lumina-plan-pane">
		<div class="lumina-plan-header">
			<div>
				<h3>{$tStore("deepResearch.plan.heading")}</h3>
				<div class="lumina-plan-topic">{plan.topic}</div>
				{#if state.customInstructions.trim()}
					<div class="lumina-plan-instructions">
						<span class="lumina-plan-instructions-label">{$tStore("deepResearch.start.customInstructionsLabel")}:</span>
						<span>{state.customInstructions.trim()}</span>
					</div>
				{/if}
			</div>
			<div class="lumina-plan-estimate">
				<span>{$tStore("deepResearch.plan.estLlm", { count: plan.estimatedLlmCalls })}</span>
				{#if showWebEstimate}
					<span>·</span>
					<span>{$tStore("deepResearch.plan.estWeb", { count: plan.estimatedWebCalls })}</span>
				{/if}
			</div>
		</div>

		{#if isVaultWebFallback}
			<div class="lumina-web-fallback-banner">
				<span>{$tStore("deepResearch.webStatus.vaultWebFallback")}</span>
				<button type="button" class="lumina-pill-btn" onclick={onOpenWebSettings}>
					{$tStore("deepResearch.webStatus.openWebSettingsBtn")}
				</button>
			</div>
		{/if}

		{#if isLowVaultEvidence}
			<div class="lumina-low-evidence-banner">
				<span>
					{$tStore("deepResearch.plan.lowVaultWarning", { count: plan.totalPreflightVaultHits })}
				</span>
				{#if state.scope === "vault"}
					{#if isWebConfigured}
						<button
							type="button"
							class="lumina-pill-btn"
							onclick={() => controller.setScope("vault-web")}
						>
							{$tStore("deepResearch.plan.enableWebHintBtn")}
						</button>
					{:else}
						<button type="button" class="lumina-pill-btn" onclick={onOpenWebSettings}>
							{$tStore("deepResearch.webStatus.openWebSettingsBtn")}
						</button>
					{/if}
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
							title={!q.enabled && isAtSubQuestionLimit
								? $tStore("deepResearch.plan.subQuestionsLimitReached", {
										depth: $tStore(`deepResearch.depth.${state.depth}`),
										max: maxSubQuestions,
									})
								: undefined}
							onchange={(e) =>
								handleToggleSubQuestion(q.id, q.enabled, e.currentTarget as HTMLInputElement)}
						/>
						<input
							type="text"
							class="lumina-plan-q-input"
							value={q.question}
							placeholder={$tStore("deepResearch.plan.questionPlaceholder")}
							oninput={(e) =>
								controller.updateSubQuestion(q.id, {
									question: (e.currentTarget as HTMLInputElement).value,
								})}
						/>
						{#if state.scope !== "web" && q.preflightVaultHits !== undefined}
							{@const hitPaths = q.preflightVaultPaths ?? []}
							{#if hitPaths.length > 0}
								<button
									type="button"
									class={`lumina-hit-badge is-clickable ${hitClass(q.preflightVaultHits)}`}
									class:is-expanded={Boolean(expandedHitQuestionIds[q.id])}
									aria-expanded={Boolean(expandedHitQuestionIds[q.id])}
									title={$tStore("deepResearch.plan.preflightNotesHint")}
									onclick={() => togglePreflightNotes(q.id)}
								>
									<span>{$tStore("deepResearch.plan.vaultHits", { count: q.preflightVaultHits })}</span>
									<span
										class="lumina-hit-chevron"
										use:icon={expandedHitQuestionIds[q.id] ? "chevron-up" : "chevron-down"}
									></span>
								</button>
							{:else}
								<span class={`lumina-hit-badge ${hitClass(q.preflightVaultHits)}`}>
									{$tStore("deepResearch.plan.vaultHits", { count: q.preflightVaultHits })}
								</span>
							{/if}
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
					{#if state.scope !== "web" && expandedHitQuestionIds[q.id] && q.preflightVaultPaths && q.preflightVaultPaths.length > 0}
						<div class="lumina-preflight-notes">
							<div class="lumina-preflight-notes-hint">
								{$tStore("deepResearch.plan.preflightNotesHint")}
							</div>
							<div class="lumina-preflight-notes-list">
								{#each q.preflightVaultPaths as notePath (notePath)}
									<button
										type="button"
										class="lumina-preflight-note-btn"
										title={notePath}
										onclick={() => openVaultNote(notePath)}
									>
										<span class="lumina-preflight-note-icon" use:icon={"file-text"}></span>
										<span class="lumina-preflight-note-name">{formatNoteBasename(notePath)}</span>
									</button>
								{/each}
							</div>
						</div>
					{/if}
					<details class="lumina-plan-queries">
						<summary>{$tStore("deepResearch.plan.editQueries")}</summary>
						<div class="lumina-query-grid">
							{#if showVaultQuery}
								<label>
									<span>{$tStore("deepResearch.plan.vaultQueryLabel")}</span>
									<input
										type="text"
										value={q.vaultQuery}
										placeholder={q.question}
										oninput={(e) =>
											controller.updateSubQuestion(q.id, {
												vaultQuery: (e.currentTarget as HTMLInputElement).value,
											})}
									/>
								</label>
							{/if}
							{#if showWebQuery}
								<label>
									<span>{$tStore("deepResearch.plan.webQueryLabel")}</span>
									<input
										type="text"
										value={q.webQuery}
										placeholder={q.question}
										oninput={(e) =>
											controller.updateSubQuestion(q.id, {
												webQuery: (e.currentTarget as HTMLInputElement).value,
											})}
									/>
								</label>
							{/if}
						</div>
					</details>
				</div>
			{/each}
		</div>

		<div class="lumina-plan-footer">
			<button
				type="button"
				class="lumina-pill-btn"
				class:is-at-limit={$isPro && isAtSubQuestionLimit}
				title={$isPro && isAtSubQuestionLimit
					? $tStore("deepResearch.plan.subQuestionsLimitReached", {
							depth: $tStore(`deepResearch.depth.${state.depth}`),
							max: maxSubQuestions,
						})
					: undefined}
				onclick={() => controller.addSubQuestion("")}
			>
				+ {$tStore("deepResearch.plan.addQuestionBtn")} ({enabledSubQuestionCount}/{maxSubQuestions})
			</button>
			<div class="lumina-plan-cta-group">
				<button type="button" onclick={onBack}>{$tStore("deepResearch.plan.backBtn")}</button>
				<button
					type="button"
					class="mod-cta"
					disabled={validEnabledCount === 0}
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
		max-width: 980px;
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
	.lumina-plan-instructions {
		margin-top: 4px;
		font-size: 0.78em;
		color: var(--text-muted);
		display: inline-flex;
		flex-wrap: wrap;
		gap: 4px;
		padding: 2px 8px;
		border-radius: 6px;
		background: var(--background-secondary);
		border: 1px solid var(--background-modifier-border);
	}
	.lumina-plan-instructions-label {
		font-weight: 600;
		color: var(--text-normal);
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
	.lumina-web-fallback-banner {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 10px;
		padding: 8px 12px;
		border-radius: 8px;
		font-size: 0.84em;
		color: var(--text-normal);
		border: 1px solid var(--background-modifier-border);
		background: var(--background-secondary);
		flex-wrap: wrap;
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
	.lumina-hit-badge.is-clickable {
		display: inline-flex;
		align-items: center;
		gap: 3px;
		border: 1px solid transparent;
		box-shadow: none;
		cursor: pointer;
		line-height: 1.3;
	}
	.lumina-hit-badge.is-clickable:hover,
	.lumina-hit-badge.is-clickable.is-expanded {
		border-color: currentColor;
	}
	.lumina-hit-chevron {
		display: inline-flex;
		align-items: center;
		width: 12px;
		height: 12px;
	}
	.lumina-hit-chevron :global(svg) {
		width: 12px;
		height: 12px;
	}
	.lumina-preflight-notes {
		display: flex;
		flex-direction: column;
		gap: 5px;
		padding: 6px 8px;
		border-radius: 6px;
		background: var(--background-primary);
		border: 1px solid var(--background-modifier-border);
	}
	.lumina-preflight-notes-hint {
		font-size: 0.74em;
		color: var(--text-muted);
	}
	.lumina-preflight-notes-list {
		display: flex;
		flex-wrap: wrap;
		gap: 4px;
	}
	.lumina-preflight-note-btn {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		max-width: 100%;
		padding: 2px 7px;
		border-radius: 5px;
		font-size: 0.78em;
		line-height: 1.35;
		color: var(--text-normal);
		background: var(--background-secondary);
		border: 1px solid var(--background-modifier-border);
		box-shadow: none;
		cursor: pointer;
	}
	.lumina-preflight-note-btn:hover {
		color: var(--interactive-accent);
		border-color: var(--interactive-accent);
	}
	.lumina-preflight-note-icon {
		display: inline-flex;
		align-items: center;
		width: 12px;
		height: 12px;
		flex-shrink: 0;
		color: var(--text-muted);
	}
	.lumina-preflight-note-icon :global(svg) {
		width: 12px;
		height: 12px;
	}
	.lumina-preflight-note-name {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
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
	.lumina-plan-footer .is-at-limit {
		opacity: 0.6;
	}
	.lumina-plan-cta-group {
		display: inline-flex;
		gap: 8px;
	}
</style>

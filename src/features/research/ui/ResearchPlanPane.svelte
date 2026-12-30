<script lang="ts">
	import { tick } from "svelte";
	import type LuminaPlugin from "../../../main";
	import { sessionModelId, sessionProviderId } from "../../../core/store/chatStore";
	import { hasProFeature } from "../../../core/store/entitlementStore";
	import { indexingState } from "../../../core/store/ragStore";
	import { researchStore } from "../../../core/store/researchStore";
	import { settingsStore } from "../../../core/store/settingsStore";
	import { tStore } from "../../../shared/locales/index";
	import { icon } from "../../../shared/utils/iconAction";
	import { findSupportedProvider } from "../../../shared/utils/modelUtils";
	import { openSettingsTab } from "../../../shared/utils/openSettingsTab";
	import { isWebSearchProviderConfigured } from "../../../shared/utils/webSearchConfig";
	import { openLinkTextSafely } from "../../../shared/utils/workspaceNavUtils";
	import { useConfirmState } from "../../../shared/utils/useConfirmState.svelte.ts";
	import type { ResearchController } from "../researchController";
	import {
		getResolvedResearchLlmInfo,
		resolveDeepResearchPreferences,
		type ResolvedResearchLlmInfo,
	} from "../researchPreferences";
	import { getEffectiveResearchLimits } from "../researchProGuard";
	import ResearchModelHeaderActions from "./ResearchModelHeaderActions.svelte";
	import ResearchModelWarningBanner from "./ResearchModelWarningBanner.svelte";
	import { confirmVaultWebFallback } from "./VaultWebFallbackModal";

	let {
		plugin,
		controller,
		resolvedLlmInfo,
		onBack,
		onOpenWebSettings,
		onOpenRagSettings,
		onOpenResearchSettings,
		onOpenConnectionsSettings,
	}: {
		plugin: LuminaPlugin;
		controller: ResearchController;
		resolvedLlmInfo?: ResolvedResearchLlmInfo | null;
		onBack: () => void;
		onOpenWebSettings: () => void;
		onOpenRagSettings?: () => void;
		onOpenResearchSettings?: () => void;
		onOpenConnectionsSettings?: () => void;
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
	let expandedQueryIds = $state<Record<string, boolean>>({});
	let planListEl = $state<HTMLDivElement | null>(null);
	let hasEditedPlan = $state(false);
	const backConfirm = useConfirmState();
	const liveSettings = $derived($settingsStore ?? plugin.settings);
	const researchPrefs = $derived(resolveDeepResearchPreferences(liveSettings));
	const effectiveLlmInfo = $derived.by(() => {
		if (resolvedLlmInfo !== undefined) return resolvedLlmInfo;
		const activeSettings = liveSettings;
		void $sessionProviderId;
		void $sessionModelId;
		return getResolvedResearchLlmInfo(
			{ ...plugin, settings: activeSettings } as LuminaPlugin,
			researchPrefs,
		);
	});
	const hasConfiguredModel = $derived(effectiveLlmInfo !== null);
	const webSearchConfig = $derived(liveSettings.webSearch);
	const connectionsConfig = $derived(liveSettings.connections);

	/** 딥리서치 워크플로우 설정 아코디언으로 이동합니다. */
	function handleOpenResearchSettings(): void {
		if (onOpenResearchSettings) {
			onOpenResearchSettings();
			return;
		}
		plugin.settingTab?.navigateTo?.("workflows", ".lumina-research-accordion");
		openSettingsTab(plugin.app, plugin.manifest?.id ?? "lumina");
	}

	/** LLM 연결 설정 탭으로 이동합니다. */
	function handleOpenConnectionsSettings(): void {
		if (onOpenConnectionsSettings) {
			onOpenConnectionsSettings();
			return;
		}
		plugin.settingTab?.navigateTo?.("connections");
		openSettingsTab(plugin.app, plugin.manifest?.id ?? "lumina");
	}
	const activeRerankerModel = $derived.by(() => {
		if (state.scope === "web") return null;
		if (!connectionsConfig?.rerankerProviderId || !connectionsConfig?.rerankerModelId) return null;
		const supported = findSupportedProvider(
			connectionsConfig.providers,
			connectionsConfig.rerankerProviderId,
		);
		return supported ? connectionsConfig.rerankerModelId : null;
	});
	const activeWebProvider = $derived(
		webSearchConfig?.enabled
			? webSearchConfig.providers.find((p) => p.type === webSearchConfig.activeProviderId)
			: undefined,
	);
	const isWebConfigured = $derived(
		Boolean(webSearchConfig?.enabled && isWebSearchProviderConfigured(activeWebProvider)),
	);
	const showWebEstimate = $derived(state.scope !== "vault" && isWebConfigured);
	const showVaultQuery = $derived(state.scope !== "web");
	const showWebQuery = $derived(state.scope !== "vault" && isWebConfigured);
	const isVaultWebFallback = $derived(state.scope === "vault-web" && !isWebConfigured);
	const isWebOnlyBlocked = $derived(state.scope === "web" && !isWebConfigured);
	const ragIndexing = $derived($indexingState);
	const vaultIndexStatus = $derived.by<"ok" | "disabled" | "indexing" | "empty">(() => {
		if (state.scope === "web") return "ok";
		if (liveSettings.connections?.ragEnabled === false) return "disabled";
		if (ragIndexing.status === "loading-model" || ragIndexing.status === "indexing") {
			return "indexing";
		}
		if ("indexer" in plugin) {
			const hasChunks = Boolean(
				plugin.indexer &&
					plugin.indexer.oramaDb &&
					plugin.indexer.indexedParentChunks.length > 0,
			);
			if (!hasChunks) return "empty";
		}
		return "ok";
	});
	// 플랜 검토 중 볼트 전용 또는 웹 미연결 볼트+웹에서 RAG가 꺼진/빈 상태인 경우 실행 차단
	const isVaultOnlyBlocked = $derived(
		(state.scope === "vault" || (state.scope === "vault-web" && !isWebConfigured)) &&
			(vaultIndexStatus === "disabled" || vaultIndexStatus === "empty"),
	);
	let isConfirmingWebFallback = $state(false);
	const savedEvidenceCount = $derived(!state.draft ? state.evidence.length : 0);
	const savedVaultCount = $derived(
		!state.draft ? state.evidence.filter((e) => e.sourceType === "vault").length : 0,
	);
	const savedWebCount = $derived(
		!state.draft ? state.evidence.filter((e) => e.sourceType === "web").length : 0,
	);
	const selectedSavedCount = $derived(
		!state.draft ? state.evidence.filter((e) => e.selected).length : 0,
	);
	const validEnabledCount = $derived(
		plan ? plan.subQuestions.filter((q) => q.enabled && q.question.trim().length > 0).length : 0,
	);
	const isLowVaultEvidence = $derived(
		Boolean(
			plan &&
				state.scope !== "web" &&
				plan.preflightChecked !== false &&
				plan.totalPreflightVaultHits < 3,
		),
	);
	const needsBackConfirm = $derived(hasEditedPlan || savedEvidenceCount > 0);
	const showDraftTitle = $derived(
		Boolean(plan?.title?.trim() && plan.title.trim() !== plan.topic.trim()),
	);

	// 세션이 바뀌면 플랜 편집 여부 및 뒤로 가기 확인 상태를 초기화
	let lastSessionId = "";
	$effect(() => {
		const sid = state.sessionId;
		if (lastSessionId && lastSessionId !== sid) {
			hasEditedPlan = false;
			backConfirm.reset();
		}
		lastSessionId = sid;
	});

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

	/** 하위 질문 카드의 검색 쿼리 편집 영역 펼침 상태를 토글합니다. */
	function toggleQueryEditor(id: string): void {
		expandedQueryIds = {
			...expandedQueryIds,
			[id]: !expandedQueryIds[id],
		};
	}

	function formatNoteBasename(path: string): string {
		const normalized = path.replace(/\\/g, "/");
		const fileName = normalized.split("/").pop() ?? normalized;
		return fileName.replace(/\.md$/i, "");
	}

	function openVaultNote(path: string): void {
		if (!path) return;
		void openLinkTextSafely(plugin.app, path, "", true);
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
		} else if (actual !== currentlyEnabled) {
			hasEditedPlan = true;
		}
	}

	/** 하위 질문 추가 후 실제로 항목이 늘어났으면 새로 생성된 입력창에 포커스합니다. */
	async function handleAddSubQuestion(): Promise<void> {
		const prevLen = plan?.subQuestions.length ?? 0;
		controller.addSubQuestion("");
		if (($researchStore.plan?.subQuestions.length ?? 0) > prevLen) {
			hasEditedPlan = true;
			await tick();
			const inputs = planListEl?.querySelectorAll<HTMLInputElement>("input.lumina-plan-q-input");
			inputs?.[inputs.length - 1]?.focus();
		}
	}
	async function handleStartExecution(): Promise<void> {
		if (isConfirmingWebFallback) return;
		if (isVaultWebFallback) {
			isConfirmingWebFallback = true;
			try {
				const action = await confirmVaultWebFallback(plugin.app);
				if (action === "open-web-settings") {
					onOpenWebSettings();
					return;
				}
				if (action !== "continue-vault") {
					return;
				}
				controller.setScope("vault");
			} finally {
				isConfirmingWebFallback = false;
			}
		}
		void controller.startExecution();
	}
</script>

{#if plan}
	<div class="lumina-plan-pane">
		<div class="lumina-plan-header">
			<div>
				<h3>{$tStore("deepResearch.plan.heading")}</h3>
				<div class="lumina-plan-topic">{plan.topic}</div>
				{#if showDraftTitle}
					<div class="lumina-plan-draft-title">
						<span class="lumina-plan-instructions-label">{$tStore("deepResearch.plan.draftTitleLabel")}:</span>
						<span>{plan.title?.trim()}</span>
					</div>
				{/if}
				{#if plan.rationale.trim()}
					<div class="lumina-plan-rationale">{plan.rationale.trim()}</div>
				{/if}
				{#if state.customInstructions.trim()}
					<div class="lumina-plan-instructions">
						<span class="lumina-plan-instructions-label">{$tStore("deepResearch.start.customInstructionsLabel")}:</span>
						<span>{state.customInstructions.trim()}</span>
					</div>
				{/if}
			</div>
			<div class="lumina-plan-header-meta">
				<div class="lumina-plan-estimate">
					<span>{$tStore("deepResearch.plan.estLlm", { count: plan.estimatedLlmCalls })}</span>
					{#if showWebEstimate}
						<span>·</span>
						<span>{$tStore("deepResearch.plan.estWeb", { count: plan.estimatedWebCalls })}</span>
					{/if}
					{#if activeRerankerModel}
						<span>·</span>
						<span class="lumina-plan-reranker-badge">
							{$tStore("deepResearch.plan.rerankerBadge", { model: activeRerankerModel })}
						</span>
					{/if}
				</div>
				<ResearchModelHeaderActions
					resolvedLlmInfo={effectiveLlmInfo}
					onOpenSettings={handleOpenResearchSettings}
				/>
			</div>
		</div>

		{#if !hasConfiguredModel}
			<ResearchModelWarningBanner onOpenConnectionsSettings={handleOpenConnectionsSettings} />
		{/if}

		{#if plan.usedFallback}
			<div class="lumina-plan-fallback-banner" role="status">
				<span>{$tStore("deepResearch.plan.fallbackNotice")}</span>
			</div>
		{/if}

		{#if isVaultOnlyBlocked}
			<div class="lumina-web-blocked-banner" role="alert">
				<span>
					{#if vaultIndexStatus === "disabled"}
						{$tStore("deepResearch.vaultStatus.disabled")}
					{:else}
						{$tStore("deepResearch.vaultStatus.empty")}
					{/if}
				</span>
				{#if onOpenRagSettings}
					<button type="button" class="lumina-pill-btn" onclick={onOpenRagSettings}>
						{$tStore("deepResearch.vaultStatus.openRagSettingsBtn")}
					</button>
				{/if}
			</div>
		{/if}

		{#if isWebOnlyBlocked}
			<div class="lumina-web-blocked-banner" role="alert">
				<span>{$tStore("deepResearch.webStatus.webOnlyBlocked")}</span>
				<div class="lumina-banner-actions">
					<button
						type="button"
						class="lumina-pill-btn"
						onclick={() => controller.setScope("vault")}
					>
						{$tStore("deepResearch.webStatus.switchToVaultBtn")}
					</button>
					<button type="button" class="lumina-pill-btn" onclick={onOpenWebSettings}>
						{$tStore("deepResearch.webStatus.openWebSettingsBtn")}
					</button>
				</div>
			</div>
		{/if}

		{#if isVaultWebFallback}
			<div class="lumina-web-fallback-banner" role="status">
				<span>{$tStore("deepResearch.webStatus.vaultWebFallback")}</span>
				<button type="button" class="lumina-pill-btn" onclick={onOpenWebSettings}>
					{$tStore("deepResearch.webStatus.openWebSettingsBtn")}
				</button>
			</div>
		{/if}

		{#if savedEvidenceCount > 0}
			<div class="lumina-saved-evidence-banner">
				<div class="lumina-saved-evidence-info">
					<span>
						{$tStore("deepResearch.plan.savedEvidenceBanner", { count: savedEvidenceCount })}
					</span>
					<span class="lumina-evidence-breakdown">
						<span class="lumina-evidence-breakdown-chip">
							{$tStore("deepResearch.evidence.tabVault", { count: savedVaultCount })}
						</span>
						<span
							class="lumina-evidence-breakdown-chip"
							class:is-zero-web={state.scope !== "vault" && savedWebCount === 0}
						>
							{$tStore("deepResearch.evidence.tabWeb", { count: savedWebCount })}
						</span>
					</span>
				</div>
				<button
					type="button"
					class="lumina-pill-btn"
					disabled={selectedSavedCount === 0 || !hasConfiguredModel}
					onclick={() => void controller.resynthesizeSelected()}
				>
					{$tStore("deepResearch.plan.synthesizeSavedBtn", { count: selectedSavedCount })}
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

		<div class="lumina-plan-list" bind:this={planListEl}>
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
							oninput={(e) => {
								hasEditedPlan = true;
								controller.updateSubQuestion(q.id, {
									question: (e.currentTarget as HTMLInputElement).value,
								});
							}}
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
							{#if showVaultQuery || showWebQuery}
								<button
									type="button"
									class="lumina-icon-btn"
									class:is-expanded={Boolean(expandedQueryIds[q.id])}
									aria-expanded={Boolean(expandedQueryIds[q.id])}
									aria-label={$tStore("deepResearch.plan.searchQueriesToggle")}
									title={$tStore("deepResearch.plan.searchQueriesToggle")}
									onclick={() => toggleQueryEditor(q.id)}
								>
									<span use:icon={"search"}></span>
								</button>
							{/if}
							<button
								type="button"
								class="lumina-icon-btn"
								disabled={idx === 0}
								onclick={() => {
									hasEditedPlan = true;
									controller.reorderSubQuestion(q.id, "up");
								}}
								aria-label="Move up"
							>
								<span use:icon={"arrow-up"}></span>
							</button>
							<button
								type="button"
								class="lumina-icon-btn"
								disabled={idx === plan.subQuestions.length - 1}
								onclick={() => {
									hasEditedPlan = true;
									controller.reorderSubQuestion(q.id, "down");
								}}
								aria-label="Move down"
							>
								<span use:icon={"arrow-down"}></span>
							</button>
							<button
								type="button"
								class="lumina-icon-btn"
								disabled={plan.subQuestions.length <= 1}
								onclick={() => {
									hasEditedPlan = true;
									controller.removeSubQuestion(q.id);
								}}
								aria-label={$tStore("common.delete")}
							>
								<span use:icon={"trash-2"}></span>
							</button>
						</div>
					</div>
					{#if (showVaultQuery || showWebQuery) && expandedQueryIds[q.id]}
						<div class="lumina-plan-queries">
							{#if showVaultQuery}
								<label class="lumina-plan-query-row">
									<span class="lumina-plan-query-label">
										{$tStore("deepResearch.plan.vaultQueryLabel")}
									</span>
									<input
										type="text"
										class="lumina-plan-query-input"
										data-query-type="vault"
										value={q.vaultQuery}
										placeholder={$tStore("deepResearch.plan.queryFallbackPlaceholder")}
										oninput={(e) => {
											hasEditedPlan = true;
											controller.updateSubQuestion(q.id, {
												vaultQuery: (e.currentTarget as HTMLInputElement).value,
											});
										}}
									/>
								</label>
							{/if}
							{#if showWebQuery}
								<label class="lumina-plan-query-row">
									<span class="lumina-plan-query-label">
										{$tStore("deepResearch.plan.webQueryLabel")}
									</span>
									<input
										type="text"
										class="lumina-plan-query-input"
										data-query-type="web"
										value={q.webQuery}
										placeholder={$tStore("deepResearch.plan.queryFallbackPlaceholder")}
										oninput={(e) => {
											hasEditedPlan = true;
											controller.updateSubQuestion(q.id, {
												webQuery: (e.currentTarget as HTMLInputElement).value,
											});
										}}
									/>
								</label>
							{/if}
						</div>
					{/if}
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
				onclick={() => void handleAddSubQuestion()}
			>
				+ {$tStore("deepResearch.plan.addQuestionBtn")} ({enabledSubQuestionCount}/{maxSubQuestions})
			</button>
			<div class="lumina-plan-cta-group">
				<button
					type="button"
					class:is-confirming={backConfirm.confirming}
					onclick={() => backConfirm.confirmOrArm(onBack, needsBackConfirm)}
				>
					{backConfirm.confirming
						? $tStore("deepResearch.plan.confirmBackBtn")
						: $tStore("common.back")}
				</button>
				<button
					type="button"
					class="mod-cta"
					disabled={validEnabledCount === 0 || isWebOnlyBlocked || isVaultOnlyBlocked || !hasConfiguredModel}
					onclick={() => void handleStartExecution()}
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
	.lumina-plan-draft-title {
		margin-top: 4px;
		font-size: 0.82em;
		color: var(--text-normal);
		display: inline-flex;
		flex-wrap: wrap;
		gap: 4px;
	}
	.lumina-plan-rationale {
		margin-top: 4px;
		font-size: 0.8em;
		line-height: 1.45;
		color: var(--text-muted);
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
	.lumina-plan-header-meta {
		display: flex;
		align-items: center;
		gap: 6px;
		flex-wrap: wrap;
		max-width: 100%;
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
	.lumina-plan-fallback-banner {
		display: flex;
		align-items: center;
		gap: 10px;
		padding: 8px 12px;
		border-radius: 8px;
		font-size: 0.84em;
		color: var(--text-warning);
		border: 1px solid color-mix(in srgb, var(--text-warning) 45%, transparent);
		background: color-mix(in srgb, var(--text-warning) 10%, transparent);
	}
	.lumina-web-blocked-banner {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 10px;
		padding: 8px 12px;
		border-radius: 8px;
		font-size: 0.84em;
		color: var(--text-error);
		border: 1px solid color-mix(in srgb, var(--text-error) 40%, transparent);
		background: color-mix(in srgb, var(--text-error) 10%, transparent);
		flex-wrap: wrap;
	}
	.lumina-banner-actions {
		display: inline-flex;
		flex-wrap: wrap;
		gap: 6px;
	}
	.lumina-saved-evidence-banner {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 10px;
		padding: 8px 12px;
		border-radius: 8px;
		font-size: 0.84em;
		color: var(--text-normal);
		border: 1px solid color-mix(in srgb, var(--interactive-accent) 40%, transparent);
		background: color-mix(in srgb, var(--interactive-accent) 10%, transparent);
		flex-wrap: wrap;
	}
	.lumina-saved-evidence-info {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 6px;
		flex: 1 1 240px;
		min-width: 0;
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
		background: var(--background-primary);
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
	.lumina-web-fallback-banner {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 10px;
		padding: 8px 12px;
		border-radius: 8px;
		font-size: 0.84em;
		color: var(--text-warning);
		border: 1px solid color-mix(in srgb, var(--text-warning) 50%, transparent);
		background: color-mix(in srgb, var(--text-warning) 10%, transparent);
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
		container-type: inline-size;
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
		display: inline-flex;
		align-items: center;
		justify-content: center;
		min-width: 32px;
		min-height: 32px;
		background: transparent;
		border: none;
		box-shadow: none;
		cursor: pointer;
		color: var(--text-muted);
		padding: 3px;
	}
	.lumina-icon-btn.is-expanded {
		color: var(--interactive-accent);
	}
	.lumina-plan-queries {
		display: flex;
		flex-direction: column;
		gap: 6px;
		padding: 8px;
		border-radius: 6px;
		background: var(--background-primary);
		border: 1px solid var(--background-modifier-border);
	}
	.lumina-plan-query-row {
		display: flex;
		align-items: center;
		gap: 8px;
	}
	.lumina-plan-query-label {
		font-size: 0.78em;
		color: var(--text-muted);
		white-space: nowrap;
		min-width: 80px;
	}
	.lumina-plan-query-input {
		flex: 1;
		min-width: 0;
		font-size: 0.85em;
	}
	@container (max-width: 520px) {
		.lumina-plan-card-top {
			flex-wrap: wrap;
		}
		.lumina-plan-q-input {
			flex: 1 1 calc(100% - 32px);
		}
		.lumina-plan-card-actions {
			margin-left: auto;
		}
		.lumina-plan-query-row {
			flex-direction: column;
			align-items: stretch;
			gap: 4px;
		}
		.lumina-plan-query-label {
			min-width: 0;
		}
	}
	:global(body.is-mobile) .lumina-plan-card-top {
		flex-wrap: wrap;
	}
	:global(body.is-mobile) .lumina-plan-q-input {
		flex: 1 1 calc(100% - 32px);
	}
	:global(body.is-mobile) .lumina-plan-card-actions {
		margin-left: auto;
	}
	:global(body.is-mobile) .lumina-plan-query-row {
		flex-direction: column;
		align-items: stretch;
		gap: 4px;
	}
	:global(body.is-mobile) .lumina-plan-query-label {
		min-width: 0;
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
	.lumina-plan-cta-group button.is-confirming {
		color: var(--text-error);
		border-color: color-mix(in srgb, var(--text-error) 50%, transparent);
		background: color-mix(in srgb, var(--text-error) 10%, var(--background-primary));
		font-weight: 600;
	}
</style>

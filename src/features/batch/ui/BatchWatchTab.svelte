<script lang="ts">
	import { Notice, Platform } from "obsidian";
	import { untrack } from "svelte";
	import type LuminaPlugin from "../../../main";
	import {
		batchStore,
		createDefaultFolderMoveConfig,
		patchBatchState,
	} from "../../../core/store/batchStore";
	import { batchWatchStore } from "../../../core/store/batchWatchStore";
	import { hasProFeature } from "../../../core/store/entitlementStore";
	import { activeProject } from "../../../core/store/projectStore";
	import {
		settingsStore,
		syncSettingsStore,
		verifiedProviders,
	} from "../../../core/store/settingsStore";
	import { tStore } from "../../../shared/locales/index";
	import type {
		FolderWatchRule,
		WatchContentRecipeId,
	} from "../../../shared/types/batchWatch.types";
	import { icon } from "../../../shared/utils/iconAction";
	import { toProviderModelValue } from "../../../shared/utils/modelUtils";
	import {
		notifyProFeatureLocked,
		openProUpgradeModal,
		requestProUpgrade,
	} from "../../../shared/utils/proUpgradeModal";
	import { listVaultFolders } from "../batchTargetResolver";
	import {
		getBatchEligibleProviders,
		getResolvedBatchAutoLlmInfo,
	} from "../recipes/batchRecipes";
	import BatchWatchRuleEditor from "./BatchWatchRuleEditor.svelte";
	import BatchWatchStagedList from "./BatchWatchStagedList.svelte";

	let { plugin }: { plugin: LuminaPlugin } = $props();

	const isProBatch = hasProFeature("batch-studio");
	const isMobile = typeof Platform !== "undefined" && Boolean(Platform?.isMobile);

	const watchState = $derived($batchWatchStore);
	const settingsState = $derived($settingsStore);
	const rules = $derived(settingsState?.batchWatch?.rules ?? []);
	const dailyCap = $derived(settingsState?.batchWatch?.dailyMaxItems ?? 30);
	const burstLimit = $derived(settingsState?.batchWatch?.burstLimit ?? 8);
	const vaultFolders = $derived(listVaultFolders(plugin.app));
	const excludedPaths = $derived($activeProject?.ragExcludedPaths ?? []);

	const eligibleProviders = $derived(getBatchEligibleProviders($verifiedProviders));
	const autoResolvedLlmInfo = $derived.by(() => {
		const activeSettings = settingsState ?? plugin.settings;
		void $verifiedProviders;
		return getResolvedBatchAutoLlmInfo({ ...plugin, settings: activeSettings } as LuminaPlugin);
	});
	const autoModelOptionLabel = $derived(
		autoResolvedLlmInfo
			? `${$tStore("batchStudio.options.modelAutoTask")} · [${autoResolvedLlmInfo.providerName}] ${autoResolvedLlmInfo.modelId}`
			: $tStore("batchStudio.options.modelAutoTask"),
	);
	const modelOptions = $derived.by(() => {
		const opts: Array<{ value: string; label: string }> = [];
		for (const p of eligibleProviders) {
			for (const m of p.availableModels) {
				opts.push({
					value: toProviderModelValue(p.id, m),
					label: `${p.type} · ${m}`,
				});
			}
		}
		return opts;
	});

	// ── 규칙 편집기 폼 상태 ───────────────────────────────────────────────────
	let editorOpen = $state(false);
	let editingRuleId = $state<string | null>(null);
	let editorInitialRule = $state<FolderWatchRule>(createBlankRule());
	let editorKey = $state(0);
	let confirmDeleteRuleId = $state<string | null>(null);
	let approvingIds = $state<string[]>([]);
	let approvingAll = $state(false);

	function createBlankRule(): FolderWatchRule {
		return {
			id: crypto.randomUUID(),
			name: "",
			enabled: true,
			sourceFolder: "",
			includeSubfolders: false,
			tagFilter: "",
			minContentLength: 50,
			skipIfAlreadyHasTarget: true,
			triggerMode: "on-create",
			debounceSec: 15,
			intervalMin: 15,
			recipes: ["frontmatter"],
			recipeOptions: {
				fmMergeMode: "empty-only",
				generateTags: true,
				generateDescription: true,
				calloutTitle: "Summary",
				customPrompt: "",
				customOutputMode: "frontmatter-key",
				customFrontmatterKey: "ai_summary",
				providerId: "",
				modelId: "",
			},
			moveAction: createDefaultFolderMoveConfig("none"),
			executionMode: "auto-stage",
		};
	}

	// 작업 공간에서 "자동감시 규칙으로 저장"으로 넘어온 초안이 있으면 편집기를 즉시 엽니다.
	$effect(() => {
		const incoming = $batchStore.draftWatchRule;
		if (!incoming) return;
		untrack(() => {
			const base = createBlankRule();
			editorInitialRule = {
				...base,
				...incoming,
				id: crypto.randomUUID(),
				recipes: incoming.recipes ? [...incoming.recipes] : base.recipes,
				recipeOptions: {
					...base.recipeOptions,
					...(incoming.recipeOptions ?? {}),
				},
				moveAction: {
					...base.moveAction,
					...(incoming.moveAction ?? {}),
					tagMappings: (incoming.moveAction?.tagMappings ?? []).map((m) => ({ ...m })),
					aiCandidateFolders: [...(incoming.moveAction?.aiCandidateFolders ?? [])],
				},
			};
			editingRuleId = null;
			editorKey++;
			editorOpen = true;
			patchBatchState({ draftWatchRule: null });
		});
	});

	// ── 설정 저장 및 매니저 동기화 ─────────────────────────────────────────────
	async function persistWatchSettings(
		nextRules: FolderWatchRule[],
		extra?: { dailyMaxItems?: number; burstLimit?: number },
	): Promise<void> {
		const prev = plugin.settings.batchWatch ?? {
			rules: [],
			dailyMaxItems: 30,
			burstLimit: 8,
			showStatusBar: true,
		};
		plugin.settings.batchWatch = {
			...prev,
			...extra,
			rules: nextRules,
		};
		await plugin.saveSettings();
		syncSettingsStore(plugin.settings);
		const manager = await plugin.ensureFolderWatchManager();
		manager?.syncWatchers();
	}

	async function handleDeviceToggle(checked: boolean): Promise<void> {
		if (!$isProBatch) {
			requestProUpgrade(plugin.app, {
				focusFeature: "batch-studio",
				reasonMessage: $tStore("batchStudio.watch.proNotice"),
			});
			return;
		}
		const manager = await plugin.ensureFolderWatchManager();
		manager?.setDeviceEnabled(checked);
	}

	function openNewRuleEditor(): void {
		if (!$isProBatch) {
			requestProUpgrade(plugin.app, {
				focusFeature: "batch-studio",
				reasonMessage: $tStore("batchStudio.watch.proNotice"),
			});
			return;
		}
		editingRuleId = null;
		editorInitialRule = createBlankRule();
		editorKey++;
		editorOpen = true;
	}

	function openEditRuleEditor(rule: FolderWatchRule): void {
		if (!$isProBatch) {
			notifyProFeatureLocked(plugin.app, "batch-studio", $tStore("batchStudio.watch.proNotice"));
			return;
		}
		editingRuleId = rule.id;
		editorInitialRule = rule;
		editorKey++;
		editorOpen = true;
	}

	async function handleSaveRule(normalizedRule: FolderWatchRule): Promise<void> {
		if (!$isProBatch) {
			notifyProFeatureLocked(plugin.app, "batch-studio", $tStore("batchStudio.watch.proNotice"));
			return;
		}
		const nextRules = editingRuleId
			? rules.map((r) => (r.id === editingRuleId ? normalizedRule : r))
			: [...rules, normalizedRule];

		await persistWatchSettings(nextRules);
		editorOpen = false;
		editingRuleId = null;
	}

	async function toggleRuleEnabled(ruleId: string, enabled: boolean): Promise<void> {
		if (!$isProBatch) {
			notifyProFeatureLocked(plugin.app, "batch-studio", $tStore("batchStudio.watch.proNotice"));
			return;
		}
		const next = rules.map((r) => (r.id === ruleId ? { ...r, enabled } : r));
		await persistWatchSettings(next);
	}

	async function deleteRule(ruleId: string): Promise<void> {
		const next = rules.filter((r) => r.id !== ruleId);
		await persistWatchSettings(next);
		if (editingRuleId === ruleId) {
			editorOpen = false;
			editingRuleId = null;
		}
	}

	async function handleRunRuleNow(rule: FolderWatchRule): Promise<void> {
		if (!$isProBatch) {
			notifyProFeatureLocked(plugin.app, "batch-studio", $tStore("batchStudio.watch.proNotice"));
			return;
		}
		const manager = await plugin.ensureFolderWatchManager();
		if (!manager) return;
		const count = await manager.runRuleNow(rule.id);
		new Notice($tStore("batchStudio.watch.runNowNotice", { count, name: rule.name }));
	}

	async function handleApproveStaged(stagedId: string): Promise<void> {
		if (approvingAll || approvingIds.includes(stagedId)) return;
		approvingIds = [...approvingIds, stagedId];
		try {
			const manager = await plugin.ensureFolderWatchManager();
			await manager?.approveStagedItem(stagedId);
		} finally {
			approvingIds = approvingIds.filter((id) => id !== stagedId);
		}
	}

	async function handleApproveAll(): Promise<void> {
		if (approvingAll) return;
		approvingAll = true;
		try {
			const manager = await plugin.ensureFolderWatchManager();
			await manager?.approveAllStaged();
		} finally {
			approvingAll = false;
		}
	}

	function handleRejectStaged(stagedId: string): void {
		if (approvingAll || approvingIds.includes(stagedId)) return;
		plugin.folderWatchManager?.rejectStagedItem(stagedId);
	}

	function getRecipeShortLabel(recipeId: WatchContentRecipeId): string {
		switch (recipeId) {
			case "frontmatter":
				return $tStore("batchStudio.recipes.frontmatter");
			case "autolink":
				return $tStore("batchStudio.recipes.autolink");
			case "summary-callout":
				return $tStore("batchStudio.recipes.summaryCallout");
			case "custom-prompt":
				return $tStore("batchStudio.recipes.customPrompt");
		}
	}

	function getMoveSummary(rule: FolderWatchRule): string {
		switch (rule.moveAction.mode) {
			case "none":
				return $tStore("batchStudio.watch.moveModeNone");
			case "fixed":
				return `→ ${rule.moveAction.fixedTargetFolder}`;
			case "by-tag":
				return `${$tStore("batchStudio.options.moveModeByTag")} (${rule.moveAction.tagMappings.length})`;
			case "ai-route":
				return `${$tStore("batchStudio.options.moveModeAiRoute")} (${rule.moveAction.aiCandidateFolders.length})`;
		}
	}

	function getLogStatusLabel(status: string): string {
		switch (status) {
			case "staged":
				return $tStore("batchStudio.watch.statusStaged");
			case "applied":
				return $tStore("batchStudio.watch.statusApplied");
			case "moved":
				return $tStore("batchStudio.watch.statusMoved");
			case "skipped":
				return $tStore("batchStudio.watch.statusSkipped");
			case "failed":
				return $tStore("batchStudio.watch.statusFailed");
			case "burst-paused":
				return $tStore("batchStudio.watch.statusBurstPaused");
			case "daily-cap":
				return $tStore("batchStudio.watch.statusDailyCap");
			default:
				return status;
		}
	}
</script>

<section class="lumina-watch-pane">
	<!-- 상단 기기 제어 바 -->
	<div class="lumina-watch-topbar">
		<div class="lumina-watch-topbar__left">
			<label class="lumina-watch-switch-row">
				<input
					type="checkbox"
					checked={watchState.deviceWatchEnabled}
					disabled={!$isProBatch}
					onchange={(e) =>
						void handleDeviceToggle((e.currentTarget as HTMLInputElement).checked)}
				/>
				<span class="lumina-watch-switch-title">
					{$tStore("batchStudio.watch.deviceToggleLabel")}
				</span>
			</label>
			<div class="lumina-watch-subtext">
				{$tStore("batchStudio.watch.deviceToggleDesc")}
				{#if isMobile}
					· {$tStore("batchStudio.watch.mobileHint")}
				{/if}
			</div>
		</div>

		<div class="lumina-watch-topbar__right">
			<span class="lumina-watch-pill">
				{$tStore("batchStudio.watch.dailyUsage", {
					count: watchState.dailyProcessedCount,
					limit: dailyCap,
				})}
			</span>
			{#if $isProBatch}
				<label class="lumina-watch-mini-num">
					<span>{$tStore("batchStudio.watch.dailyCapLabel")}</span>
					<input
						type="number"
						min="1"
						max="500"
						value={dailyCap}
						onchange={(e) =>
							void persistWatchSettings(rules, {
								dailyMaxItems: Math.max(
									1,
									Number((e.currentTarget as HTMLInputElement).value) || 30,
								),
								burstLimit,
							})}
					/>
				</label>
				<label
					class="lumina-watch-mini-num"
					title={$tStore("batchStudio.watch.burstLimitTooltip")}
				>
					<span>{$tStore("batchStudio.watch.burstLimitLabel")}</span>
					<input
						type="number"
						min="2"
						max="100"
						value={burstLimit}
						onchange={(e) =>
							void persistWatchSettings(rules, {
								dailyMaxItems: dailyCap,
								burstLimit: Math.max(
									2,
									Number((e.currentTarget as HTMLInputElement).value) || 8,
								),
							})}
					/>
				</label>
			{/if}
			<button type="button" class="mod-cta" onclick={openNewRuleEditor}>
				<span class="lumina-watch-icon" use:icon={"plus"}></span>
				<span>{$tStore("batchStudio.watch.addRuleBtn")}</span>
			</button>
		</div>
	</div>

	{#if !$isProBatch}
		<!-- 무료 사용자용 Pro 안내 배너 -->
		<div class="lumina-watch-pro-card">
			<div class="lumina-watch-pro-card__icon" use:icon={"folder-sync"}></div>
			<h3>{$tStore("batchStudio.watch.proCardTitle")}</h3>
			<p>{$tStore("batchStudio.watch.proCardDesc")}</p>
			<button
				type="button"
				class="mod-cta"
				onclick={() =>
					openProUpgradeModal(plugin.app, {
						focusFeature: "batch-studio",
						reasonMessage: $tStore("batchStudio.watch.proNotice"),
						forceModal: true,
					})}
			>
				{$tStore("batchStudio.watch.proCardCta")}
			</button>
		</div>
	{:else}
		{#if editorOpen}
			{#key editorKey}
				<BatchWatchRuleEditor
					initialRule={editorInitialRule}
					{editingRuleId}
					{vaultFolders}
					{modelOptions}
					{autoModelOptionLabel}
					{excludedPaths}
					configDir={plugin.app.vault?.configDir}
					{getRecipeShortLabel}
					onSave={handleSaveRule}
					onCancel={() => (editorOpen = false)}
				/>
			{/key}
		{/if}

		<!-- 본문 2열 영역: 좌측 규칙 + 우측 검토 대기열 / 활동 로그 -->
		<div class="lumina-watch-body">
			<div class="lumina-watch-col">
				<div class="lumina-watch-section-title">
					<span>{$tStore("batchStudio.watch.rulesSectionTitle")} ({rules.length})</span>
				</div>
				{#if rules.length === 0}
					<div class="lumina-watch-empty">{$tStore("batchStudio.watch.emptyRules")}</div>
				{:else}
					<div class="lumina-watch-list">
						{#each rules as rule (rule.id)}
							<div class="lumina-watch-card" class:is-disabled={!rule.enabled}>
								<div class="lumina-watch-card__top">
									<label class="lumina-watch-checkbox">
										<input
											type="checkbox"
											checked={rule.enabled}
											onchange={(e) =>
												void toggleRuleEnabled(
													rule.id,
													(e.currentTarget as HTMLInputElement).checked,
												)}
										/>
										<strong>{rule.name}</strong>
									</label>
									<span class="lumina-watch-badge">
										{rule.executionMode === "auto-apply"
											? $tStore("batchStudio.watch.badgeAutoApply")
											: $tStore("batchStudio.watch.badgeAutoStage")}
									</span>
								</div>
								<div class="lumina-watch-card__meta">
									<span>📁 {rule.sourceFolder}{rule.includeSubfolders ? "/**" : ""}</span>
									<span>· {getMoveSummary(rule)}</span>
								</div>
								<div class="lumina-watch-chip-list">
									{#each rule.recipes as rId (rId)}
										<span class="lumina-watch-chip is-soft">{getRecipeShortLabel(rId)}</span>
									{/each}
								</div>
								<div class="lumina-watch-card__actions">
									{#if confirmDeleteRuleId === rule.id}
										<div class="lumina-watch-confirm-inline">
											<span class="lumina-watch-confirm-inline__text">
												{$tStore("batchStudio.watch.deleteRuleConfirm")}
											</span>
											<button
												type="button"
												class="mod-warning"
												onclick={() => {
													confirmDeleteRuleId = null;
													void deleteRule(rule.id);
												}}
											>
												{$tStore("common.delete")}
											</button>
											<button
												type="button"
												onclick={() => (confirmDeleteRuleId = null)}
											>
												{$tStore("common.cancel")}
											</button>
										</div>
									{:else}
										<button type="button" onclick={() => void handleRunRuleNow(rule)}>
											{$tStore("batchStudio.watch.runNowBtn")}
										</button>
										<button type="button" onclick={() => openEditRuleEditor(rule)}>
											{$tStore("batchStudio.watch.editBtn")}
										</button>
										<button
											type="button"
											class="mod-warning"
											onclick={() => (confirmDeleteRuleId = rule.id)}
										>
											{$tStore("common.delete")}
										</button>
									{/if}
								</div>
							</div>
						{/each}
					</div>
				{/if}
			</div>

			<BatchWatchStagedList
				stagedItems={watchState.stagedItems}
				activityLogs={watchState.activityLog}
				{approvingIds}
				{approvingAll}
				{getRecipeShortLabel}
				{getLogStatusLabel}
				onApproveStaged={handleApproveStaged}
				onApproveAll={handleApproveAll}
				onRejectStaged={handleRejectStaged}
			/>
		</div>
	{/if}
</section>

<style>
	.lumina-watch-pane {
		display: flex;
		flex-direction: column;
		flex: 1;
		min-height: 0;
		overflow-y: auto;
		padding: 14px 16px;
		gap: 14px;
	}

	.lumina-watch-topbar {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		padding: 12px 14px;
		border: 1px solid var(--background-modifier-border);
		border-radius: 8px;
		background: var(--background-secondary);
	}

	.lumina-watch-topbar__right {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px;
	}

	.lumina-watch-switch-row {
		display: inline-flex;
		align-items: center;
		gap: 8px;
		font-weight: 600;
		cursor: pointer;
	}

	.lumina-watch-subtext {
		font-size: 11px;
		color: var(--text-muted);
	}

	.lumina-watch-pill {
		padding: 3px 8px;
		border-radius: 999px;
		font-size: 11px;
		font-weight: 600;
		background: var(--background-primary);
		border: 1px solid var(--background-modifier-border);
	}

	.lumina-watch-mini-num {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		font-size: 11px;
		color: var(--text-muted);
	}

	.lumina-watch-mini-num input {
		width: 56px;
	}

	.lumina-watch-icon {
		display: inline-flex;
		width: 14px;
		height: 14px;
	}

	.lumina-watch-pro-card {
		display: flex;
		flex-direction: column;
		align-items: center;
		text-align: center;
		gap: 10px;
		padding: 36px 24px;
		border-radius: 10px;
		border: 1px dashed var(--background-modifier-border);
		background: var(--background-secondary);
		max-width: 560px;
		margin: 20px auto;
	}

	.lumina-watch-pro-card h3,
	.lumina-watch-pro-card p {
		margin: 0;
	}

	.lumina-watch-pro-card p {
		color: var(--text-muted);
		line-height: 1.5;
	}

	.lumina-watch-checkbox {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		cursor: pointer;
		font-size: 12px;
	}

	.lumina-watch-chip-list {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
	}

	.lumina-watch-chip {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		padding: 2px 8px;
		border-radius: 999px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-primary);
		font-size: 11px;
	}

	.lumina-watch-body {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(min(320px, 100%), 1fr));
		gap: 14px;
	}

	.lumina-watch-col {
		display: flex;
		flex-direction: column;
		gap: 8px;
	}

	.lumina-watch-section-title {
		display: flex;
		align-items: center;
		justify-content: space-between;
		font-weight: 600;
		font-size: 13px;
	}

	.lumina-watch-list {
		display: flex;
		flex-direction: column;
		gap: 8px;
	}

	.lumina-watch-card {
		padding: 10px 12px;
		border: 1px solid var(--background-modifier-border);
		border-radius: 8px;
		background: var(--background-secondary);
		display: flex;
		flex-direction: column;
		gap: 6px;
	}

	.lumina-watch-card.is-disabled {
		opacity: 0.65;
	}

	.lumina-watch-card__top {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
	}

	.lumina-watch-card__meta {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
		font-size: 11px;
		color: var(--text-muted);
	}

	.lumina-watch-card__actions {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
	}

	.lumina-watch-confirm-inline {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px;
		font-size: 12px;
	}

	.lumina-watch-confirm-inline__text {
		color: var(--text-warning);
	}

	.lumina-watch-badge {
		padding: 2px 7px;
		border-radius: 999px;
		font-size: 10px;
		font-weight: 600;
		background: var(--background-primary);
		border: 1px solid var(--background-modifier-border);
	}

	.lumina-watch-empty {
		padding: 18px;
		text-align: center;
		color: var(--text-muted);
		border: 1px dashed var(--background-modifier-border);
		border-radius: 8px;
		font-size: 12px;
	}
</style>

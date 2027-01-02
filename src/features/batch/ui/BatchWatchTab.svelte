<script lang="ts">
	import { Notice, Platform } from "obsidian";
	import { untrack } from "svelte";
	import type LuminaPlugin from "../../../main";
	import {
		batchStore,
		createDefaultFolderMoveConfig,
		patchBatchState,
	} from "../../../core/store/batchStore";
	import {
		batchWatchStore,
		removeWatchStagedItem,
	} from "../../../core/store/batchWatchStore";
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
import { generateUUID } from '../../../shared/utils/uuid';

	let {
		plugin,
		vaultFolders: propVaultFolders,
	}: {
		plugin: LuminaPlugin;
		vaultFolders?: string[];
	} = $props();

	const isProBatch = hasProFeature("batch-studio");
	const isMobile = typeof Platform !== "undefined" && Boolean(Platform?.isMobile);

	const watchState = $derived($batchWatchStore);
	const settingsState = $derived($settingsStore);
	const rules = $derived(settingsState?.batchWatch?.rules ?? []);
	const dailyCap = $derived(settingsState?.batchWatch?.dailyMaxItems ?? 30);
	const burstLimit = $derived(settingsState?.batchWatch?.burstLimit ?? 8);
	const vaultFolders = $derived(propVaultFolders ?? listVaultFolders(plugin.app));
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
	let savingRule = $state(false);
	let approvingIds = $state<string[]>([]);
	let approvingAll = $state(false);
	let restagingIds = $state<string[]>([]);

	function createBlankRule(): FolderWatchRule {
		return {
			id: generateUUID(),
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
				strictVaultTags: false,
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
				id: generateUUID(),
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
		if (savingRule) return;
		savingRule = true;
		try {
			// 편집 ID뿐 아니라 동일 ID 중복 저장도 교체(upsert)로 방어합니다.
			const existingIdx = editingRuleId
				? rules.findIndex((r) => r.id === editingRuleId)
				: rules.findIndex((r) => r.id === normalizedRule.id);
			const nextRules =
				existingIdx !== -1
					? rules.map((r, idx) => (idx === existingIdx ? normalizedRule : r))
					: [...rules, normalizedRule];

			await persistWatchSettings(nextRules);
			editorOpen = false;
			editingRuleId = null;
		} finally {
			savingRule = false;
		}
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
		if (count === 0) {
			new Notice($tStore("batchStudio.watch.runNowEmptyNotice", { name: rule.name }));
			return;
		}
		new Notice($tStore("batchStudio.watch.runNowNotice", { count, name: rule.name }));
	}

	async function handleApproveStaged(stagedId: string): Promise<void> {
		if (approvingAll || approvingIds.includes(stagedId)) return;
		const targetItem = watchState.stagedItems.find((s) => s.id === stagedId);
		approvingIds = [...approvingIds, stagedId];
		try {
			const manager = await plugin.ensureFolderWatchManager();
			if (!manager) return;
			if (typeof manager.approveStagedItemDetailed === "function") {
				const res = await manager.approveStagedItemDetailed(stagedId);
				if (res.status === "applied") {
					new Notice(
						$tStore("batchStudio.watch.approveSuccessNotice", {
							name: res.basename ?? targetItem?.basename ?? stagedId,
						}),
					);
				} else if (res.status === "error" || res.status === "not-found") {
					new Notice(
						$tStore("batchStudio.watch.approveFailedNotice", {
							name: res.basename ?? targetItem?.basename ?? stagedId,
						}),
					);
				}
			} else {
				const ok = await manager.approveStagedItem(stagedId);
				if (ok) {
					new Notice(
						$tStore("batchStudio.watch.approveSuccessNotice", {
							name: targetItem?.basename ?? stagedId,
						}),
					);
				}
			}
		} finally {
			approvingIds = approvingIds.filter((id) => id !== stagedId);
		}
	}

	async function handleApproveAll(): Promise<void> {
		if (approvingAll) return;
		approvingAll = true;
		try {
			const manager = await plugin.ensureFolderWatchManager();
			if (!manager) return;
			if (typeof manager.approveAllStagedDetailed === "function") {
				const summary = await manager.approveAllStagedDetailed();
				if (summary.conflict === 0 && summary.failed === 0) {
					new Notice(
						$tStore("batchStudio.watch.approveAllSummaryNotice", {
							applied: summary.applied,
						}),
					);
				} else {
					new Notice(
						$tStore("batchStudio.watch.approveAllSummaryWithIssuesNotice", {
							applied: summary.applied,
							conflict: summary.conflict,
							failed: summary.failed,
						}),
						6000,
					);
				}
			} else {
				const applied = await manager.approveAllStaged();
				new Notice(
					$tStore("batchStudio.watch.approveAllSummaryNotice", { applied }),
				);
			}
		} finally {
			approvingAll = false;
		}
	}

	function handleRejectStaged(stagedId: string): void {
		if (approvingAll || approvingIds.includes(stagedId)) return;
		if (plugin.folderWatchManager) {
			plugin.folderWatchManager.rejectStagedItem(stagedId);
		} else {
			// 영속 복원 직후 매니저가 lazy-load 되기 전에도 즉시 제거가 동작하도록 보장합니다.
			removeWatchStagedItem(stagedId);
		}
	}

	async function handleRestageStaged(stagedId: string): Promise<void> {
		if (!$isProBatch) {
			notifyProFeatureLocked(plugin.app, "batch-studio", $tStore("batchStudio.watch.proNotice"));
			return;
		}
		if (restagingIds.includes(stagedId)) return;
		const targetItem = watchState.stagedItems.find((s) => s.id === stagedId);
		restagingIds = [...restagingIds, stagedId];
		try {
			const manager = await plugin.ensureFolderWatchManager();
			if (!manager || typeof manager.restageStagedItem !== "function") return;
			const status = await manager.restageStagedItem(stagedId);
			if (status === "queued") {
				new Notice(
					$tStore("batchStudio.watch.restageStartedNotice", {
						name: targetItem?.basename ?? stagedId,
					}),
				);
			} else if (status === "rule-missing") {
				new Notice(
					$tStore("batchStudio.watch.restageRuleMissingNotice", {
						name: targetItem?.basename ?? stagedId,
					}),
					6000,
				);
			} else {
				new Notice(
					$tStore("batchStudio.watch.approveFailedNotice", {
						name: targetItem?.basename ?? stagedId,
					}),
				);
			}
		} finally {
			restagingIds = restagingIds.filter((id) => id !== stagedId);
		}
	}

	function handleStopProcessing(): void {
		const cleared = plugin.folderWatchManager?.stopProcessing() ?? 0;
		new Notice($tStore("batchStudio.watch.stopProcessingNotice", { count: cleared }));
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
		<div class="lumina-watch-topbar__main">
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
				<span
					class="lumina-watch-pill"
					title={$tStore("batchStudio.watch.dailyCapTooltip")}
				>
					{$tStore("batchStudio.watch.dailyUsage", {
						count: watchState.dailyProcessedCount,
						limit: dailyCap,
					})}
				</span>
				<button type="button" class="mod-cta" onclick={openNewRuleEditor}>
					<span class="lumina-watch-icon" use:icon={"plus"}></span>
					<span>{$tStore("batchStudio.watch.addRuleBtn")}</span>
				</button>
			</div>
		</div>

		{#if $isProBatch}
			<!-- 비용·폭주 방지 안전장치 안내 및 설정 -->
			<div class="lumina-watch-safeguards">
				<div class="lumina-watch-safeguards__header">
					<span class="lumina-watch-icon" use:icon={"shield"}></span>
					<span>{$tStore("batchStudio.watch.safeguardsTitle")}</span>
				</div>
				<div class="lumina-watch-safeguards__grid">
					<div class="lumina-watch-safeguard-card">
						<label
							class="lumina-watch-safeguard-card__head"
							for="lumina-watch-daily-cap"
							title={$tStore("batchStudio.watch.dailyCapTooltip")}
						>
							<span class="lumina-watch-safeguard-card__title">
								{$tStore("batchStudio.watch.dailyCapLabel")}
							</span>
							<span class="lumina-watch-safeguard-card__control">
								<input
									id="lumina-watch-daily-cap"
									type="number"
									min="1"
									max="500"
									value={dailyCap}
									onchange={(e) =>
										void persistWatchSettings(rules, {
											dailyMaxItems: Math.min(
												500,
												Math.max(
													1,
													Number((e.currentTarget as HTMLInputElement).value) || 30,
												),
											),
											burstLimit,
										})}
								/>
								<span class="lumina-watch-safeguard-card__unit">
									{$tStore("batchStudio.watch.dailyCapUnit")}
								</span>
							</span>
						</label>
						<p class="lumina-watch-safeguard-card__desc">
							{$tStore("batchStudio.watch.dailyCapDesc")}
						</p>
					</div>

					<div class="lumina-watch-safeguard-card">
						<label
							class="lumina-watch-safeguard-card__head"
							for="lumina-watch-burst-limit"
							title={$tStore("batchStudio.watch.burstLimitTooltip")}
						>
							<span class="lumina-watch-safeguard-card__title">
								{$tStore("batchStudio.watch.burstLimitLabel")}
							</span>
							<span class="lumina-watch-safeguard-card__control">
								<input
									id="lumina-watch-burst-limit"
									type="number"
									min="2"
									max="100"
									value={burstLimit}
									onchange={(e) =>
										void persistWatchSettings(rules, {
											dailyMaxItems: dailyCap,
											burstLimit: Math.min(
												100,
												Math.max(
													2,
													Number((e.currentTarget as HTMLInputElement).value) || 8,
												),
											),
										})}
								/>
								<span class="lumina-watch-safeguard-card__unit">
									{$tStore("batchStudio.watch.burstLimitUnit")}
								</span>
							</span>
						</label>
						<p class="lumina-watch-safeguard-card__desc">
							{$tStore("batchStudio.watch.burstLimitDesc")}
						</p>
					</div>
				</div>
			</div>
		{/if}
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
		{#if watchState.isProcessing || watchState.queuedCount > 0}
			<div class="lumina-watch-progress-banner">
				<div class="lumina-watch-progress-banner__info">
					<strong>
						{$tStore("batchStudio.watch.processingBanner", {
							path: watchState.activeJobPath ?? "...",
						})}
					</strong>
					{#if watchState.queuedCount > 0}
						<span class="lumina-watch-pill">
							{$tStore("batchStudio.watch.processingQueuedCount", {
								count: watchState.queuedCount,
							})}
						</span>
					{/if}
				</div>
				<button type="button" class="mod-warning" onclick={handleStopProcessing}>
					{$tStore("batchStudio.watch.stopProcessingBtn")}
				</button>
			</div>
		{/if}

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
				existingRuleIds={rules.map((r) => r.id)}
				{approvingIds}
				{approvingAll}
				{restagingIds}
				{getRecipeShortLabel}
				{getLogStatusLabel}
				onApproveStaged={handleApproveStaged}
				onApproveAll={handleApproveAll}
				onRejectStaged={handleRejectStaged}
				onRestageStaged={handleRestageStaged}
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

	.lumina-watch-pane :global(button:not(:disabled)) {
		cursor: pointer;
	}

	.lumina-watch-pane :global(button:disabled) {
		cursor: not-allowed;
	}

	.lumina-watch-topbar {
		display: flex;
		flex-direction: column;
		gap: 10px;
		padding: 12px 14px;
		border: 1px solid var(--background-modifier-border);
		border-radius: 8px;
		background: var(--background-secondary);
	}

	.lumina-watch-topbar__main {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
	}

	.lumina-watch-topbar__right {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px;
	}

	.lumina-watch-safeguards {
		display: flex;
		flex-direction: column;
		gap: 8px;
		padding-top: 10px;
		border-top: 1px solid var(--background-modifier-border);
	}

	.lumina-watch-safeguards__header {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		font-size: 11px;
		font-weight: 600;
		color: var(--text-muted);
	}

	.lumina-watch-safeguards__grid {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(min(260px, 100%), 1fr));
		gap: 8px;
	}

	.lumina-watch-safeguard-card {
		display: flex;
		flex-direction: column;
		gap: 4px;
		padding: 8px 10px;
		border: 1px solid var(--background-modifier-border);
		border-radius: 6px;
		background: var(--background-primary);
	}

	.lumina-watch-safeguard-card__head {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		cursor: pointer;
	}

	.lumina-watch-safeguard-card__title {
		font-size: 12px;
		font-weight: 600;
		color: var(--text-normal);
	}

	.lumina-watch-safeguard-card__control {
		display: inline-flex;
		align-items: center;
		gap: 5px;
	}

	.lumina-watch-safeguard-card__control input {
		width: 60px;
		text-align: right;
	}

	.lumina-watch-safeguard-card__unit {
		font-size: 11px;
		color: var(--text-muted);
		white-space: nowrap;
	}

	.lumina-watch-safeguard-card__desc {
		margin: 0;
		font-size: 11px;
		line-height: 1.45;
		color: var(--text-muted);
	}

	.lumina-watch-switch-row {
		display: inline-flex;
		align-items: center;
		gap: 8px;
		font-weight: 600;
		cursor: pointer;
	}

	.lumina-watch-switch-row:has(input:disabled) {
		opacity: 0.55;
		cursor: not-allowed;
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

	.lumina-watch-progress-banner {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		padding: 10px 12px;
		border: 1px solid var(--interactive-accent);
		border-radius: 8px;
		background: color-mix(in srgb, var(--interactive-accent) 10%, var(--background-secondary));
		font-size: 12px;
	}

	.lumina-watch-progress-banner__info {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px;
		min-width: 0;
		word-break: break-word;
	}
</style>

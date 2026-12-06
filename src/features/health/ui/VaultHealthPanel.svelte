<script lang="ts">
	import { Platform } from "obsidian";
	import { onMount } from "svelte";
	import type LuminaPlugin from "../../../main";
	import { batchStore } from "../../../core/store/batchStore";
	import { hasFeatureAccess } from "../../../core/store/entitlementStore";
	import {
		beginHealthScan,
		finishHealthScan,
		getHealthState,
		healthStore,
		isCurrentHealthScan,
		setHealthActiveTab,
		setHealthError,
		setHealthReport,
		updateHealthScanProgress,
	} from "../../../core/store/healthStore";
	import { activeProjectId } from "../../../core/store/projectStore";
	import { indexingState } from "../../../core/store/ragStore";
	import { settingsStore } from "../../../core/store/settingsStore";
	import { rollbackHistoryEntryById } from "../../../core/vault/snapshotRollback";
	import { activateMainView } from "../../../core/views/viewHelper";
	import { BATCH_STUDIO_VIEW_TYPE } from "../../../shared/constants/viewTypes";
	import { debugLogger } from "../../../shared/debugLogger";
	import { tStore } from "../../../shared/locales/index";
	import type { BatchRecipeId } from "../../../shared/types/batch.types";
	import { resolveVaultHealthPreferences } from "../../../shared/types/health.types";
	import BatchHistoryPane from "../../../shared/ui/BatchHistoryPane.svelte";
	import { normalizeError } from "../../../shared/utils/errorUtils";
	import { icon } from "../../../shared/utils/iconAction";
	import {
		hydrateHealthReportFromDisk,
		resolveHealthCacheProjectId,
		saveHealthReportCache,
	} from "../healthReportPersistence";
	import { runVaultHealthScan } from "../scanners/healthScanner";
	import BatchOrphanTab from "./BatchOrphanTab.svelte";
	import HealthBrokenLinksPane from "./HealthBrokenLinksPane.svelte";
	import HealthDuplicatesPane from "./HealthDuplicatesPane.svelte";
	import HealthOverviewPane from "./HealthOverviewPane.svelte";
	import HealthStaleTasksPane from "./HealthStaleTasksPane.svelte";
	import HealthTagHygienePane from "./HealthTagHygienePane.svelte";

	let { plugin }: { plugin: LuminaPlugin } = $props();

	const state = $derived($healthStore);
	const batchState = $derived($batchStore);
	const report = $derived(state.report);
	const healthHistory = $derived(
		batchState.history.filter((h) => h.source === "orphan" || h.source === "health"),
	);
	const canOpenBatchStudio = hasFeatureAccess("batch-studio");
	const staleTaskDays = $derived.by(() => {
		void $settingsStore?.vaultHealth?.staleTaskDays;
		return resolveVaultHealthPreferences(
			plugin.settings?.vaultHealth ?? $settingsStore?.vaultHealth,
		).staleTaskDays;
	});

	let scanAbortController: AbortController | null = null;
	let activeLocalScanId: number | null = null;
	let autoRescannedAfterRagReady = false;
	let lastPanelProjectId: string | null = null;

	async function runScan(): Promise<void> {
		scanAbortController?.abort();
		const controller = new AbortController();
		scanAbortController = controller;
		const scanId = beginHealthScan({ phase: "init", percent: 5 });
		activeLocalScanId = scanId;
		const scanProjectId = resolveHealthCacheProjectId(plugin);

		try {
			const nextReport = await runVaultHealthScan(plugin, {
				signal: controller.signal,
				onProgress: (phase, percent) => {
					if (isCurrentHealthScan(scanId) && !controller.signal.aborted) {
						updateHealthScanProgress(scanId, { phase, percent });
					}
				},
			});
			if (
				isCurrentHealthScan(scanId) &&
				!controller.signal.aborted &&
				resolveHealthCacheProjectId(plugin) === scanProjectId
			) {
				setHealthReport(nextReport, scanProjectId);
				void saveHealthReportCache(
					plugin.app,
					nextReport,
					getHealthState().brokenLinkRagCandidates,
					scanProjectId,
				);
			}
		} catch (err) {
			const isAbort =
				(err instanceof DOMException || err instanceof Error) && err.name === "AbortError";
			if (isAbort) {
				return;
			}
			const msg = normalizeError(err, `Vault health scan failed: ${err}`);
			debugLogger.logError("health", msg);
			if (isCurrentHealthScan(scanId)) {
				setHealthError(msg);
			}
		} finally {
			finishHealthScan(scanId);
			if (activeLocalScanId === scanId) {
				activeLocalScanId = null;
			}
			if (scanAbortController === controller) {
				scanAbortController = null;
			}
		}
	}

	/** 활성 프로젝트가 전환되면 이전 프로젝트 캐시를 비우고 새 프로젝트 캐시 복원 또는 재스캔을 수행합니다. */
	$effect(() => {
		const nextPid = ($activeProjectId ?? "").trim().replace(/[^a-zA-Z0-9_-]/g, "_");
		if (lastPanelProjectId === null) {
			lastPanelProjectId = nextPid;
			return;
		}
		if (nextPid === lastPanelProjectId) return;

		lastPanelProjectId = nextPid;
		autoRescannedAfterRagReady = false;
		scanAbortController?.abort();

		const currentState = getHealthState();
		if (currentState.report && currentState.reportProjectId !== nextPid) {
			setHealthReport(null);
		}

		void (async () => {
			const hydrated = await hydrateHealthReportFromDisk(plugin);
			if (!hydrated && lastPanelProjectId === nextPid && !getHealthState().isScanning) {
				void runScan();
			}
		})();
	});

	/** 최초 캐시 미존재 시 RAG 초기화가 뒤늦게 완료되면 1회 자동 재스캔해 중복 노트를 보완합니다. */
	$effect(() => {
		const ragStatus = $indexingState.status;
		const currentReport = state.report;
		if (
			!autoRescannedAfterRagReady &&
			ragStatus === "ready" &&
			currentReport &&
			!currentReport.ragAvailable &&
			!state.isScanning &&
			(plugin.indexer?.indexedChildChunks?.length ?? 0) > 0
		) {
			autoRescannedAfterRagReady = true;
			void runScan();
		}
	});

	onMount(() => {
		let cancelled = false;
		const hasValidProjectReport = () => {
			const hs = getHealthState();
			const pid = resolveHealthCacheProjectId(plugin);
			return Boolean(hs.report && (hs.reportProjectId === null || hs.reportProjectId === pid));
		};
		const runInitialScanWhenReady = () => {
			if (cancelled || hasValidProjectReport() || getHealthState().isScanning) return;
			void runScan();
		};

		void (async () => {
			if (hasValidProjectReport() || getHealthState().isScanning) return;
			const hydrated = await hydrateHealthReportFromDisk(plugin);
			if (cancelled || hydrated) return;
			if (typeof plugin.app.workspace?.onLayoutReady === "function") {
				plugin.app.workspace.onLayoutReady(runInitialScanWhenReady);
			} else {
				runInitialScanWhenReady();
			}
		})();

		return () => {
			cancelled = true;
			scanAbortController?.abort();
			scanAbortController = null;
			if (activeLocalScanId !== null) {
				finishHealthScan(activeLocalScanId);
				activeLocalScanId = null;
			}
		};
	});

	function getRecipeLabel(recipeId: BatchRecipeId): string {
		switch (recipeId) {
			case "frontmatter":
				return $tStore("batchStudio.recipes.frontmatter");
			case "autolink":
				return $tStore("batchStudio.recipes.autolink");
			case "summary-callout":
				return $tStore("batchStudio.recipes.summaryCallout");
			case "custom-prompt":
				return $tStore("batchStudio.recipes.customPrompt");
			case "folder-move":
				return $tStore("batchStudio.recipes.folderMove");
		}
	}

	function formatTimestamp(ts: number): string {
		return new Date(ts).toLocaleString();
	}

	function openBatchStudio(): void {
		void activateMainView(plugin.app.workspace, BATCH_STUDIO_VIEW_TYPE);
	}
</script>

<div
	class="lumina-vault-health"
	data-mobile={typeof Platform !== "undefined" && Platform?.isMobile ? "true" : "false"}
	role="region"
	aria-label={$tStore("vaultHealth.title")}
>
	<header class="lumina-health-header">
		<div class="lumina-health-brand">
			<span class="lumina-health-brand__icon" use:icon={"lumina-vault-health"}></span>
			<h2 class="lumina-health-brand__title">{$tStore("vaultHealth.title")}</h2>
		</div>

		<div class="lumina-health-tabs">
			<button
				type="button"
				class="lumina-health-tab"
				data-tab="overview"
				class:is-active={state.activeTab === "overview"}
				onclick={() => setHealthActiveTab("overview")}
			>
				<span class="lumina-health-tab-icon" use:icon={"activity"}></span>
				<span>{$tStore("vaultHealth.overviewTab")}</span>
			</button>
			<button
				type="button"
				class="lumina-health-tab"
				data-tab="duplicates"
				class:is-active={state.activeTab === "duplicates"}
				onclick={() => setHealthActiveTab("duplicates")}
			>
				<span class="lumina-health-tab-icon" use:icon={"copy"}></span>
				<span>
					{$tStore("vaultHealth.duplicatesTab")}
					{#if report && report.duplicates.length > 0}
						({report.duplicates.length})
					{/if}
				</span>
			</button>
			<button
				type="button"
				class="lumina-health-tab"
				data-tab="orphans"
				class:is-active={state.activeTab === "orphans"}
				onclick={() => setHealthActiveTab("orphans")}
			>
				<span class="lumina-health-tab-icon" use:icon={"unlink"}></span>
				<span>
					{$tStore("vaultHealth.orphansTab")}
					{#if report && report.orphans.length > 0}
						({report.orphans.length})
					{/if}
				</span>
			</button>
			<button
				type="button"
				class="lumina-health-tab"
				data-tab="broken-links"
				class:is-active={state.activeTab === "broken-links"}
				onclick={() => setHealthActiveTab("broken-links")}
			>
				<span class="lumina-health-tab-icon" use:icon={"alert-triangle"}></span>
				<span>
					{$tStore("vaultHealth.brokenLinksTab")}
					{#if report && report.brokenLinks.length > 0}
						({report.brokenLinks.length})
					{/if}
				</span>
			</button>
			<button
				type="button"
				class="lumina-health-tab"
				data-tab="tags"
				class:is-active={state.activeTab === "tags"}
				onclick={() => setHealthActiveTab("tags")}
			>
				<span class="lumina-health-tab-icon" use:icon={"tags"}></span>
				<span>
					{$tStore("vaultHealth.tagsTab")}
					{#if report && report.tagFragments.length + report.missingFrontmatter.length > 0}
						({report.tagFragments.length + report.missingFrontmatter.length})
					{/if}
				</span>
			</button>
			<button
				type="button"
				class="lumina-health-tab"
				data-tab="stale-tasks"
				class:is-active={state.activeTab === "stale-tasks"}
				onclick={() => setHealthActiveTab("stale-tasks")}
			>
				<span class="lumina-health-tab-icon" use:icon={"check-square"}></span>
				<span>
					{$tStore("vaultHealth.staleTasksTab")}
					{#if report && report.staleTasks.length > 0}
						({report.staleTasks.length})
					{/if}
				</span>
			</button>
			<button
				type="button"
				class="lumina-health-tab"
				data-tab="history"
				class:is-active={state.activeTab === "history"}
				onclick={() => setHealthActiveTab("history")}
			>
				<span class="lumina-health-tab-icon" use:icon={"history"}></span>
				<span>{$tStore("vaultHealth.historyTab")} ({healthHistory.length})</span>
			</button>

			{#if $canOpenBatchStudio}
				<button
					type="button"
					class="lumina-health-shortcut"
					onclick={openBatchStudio}
				>
					<span class="lumina-health-tab-icon" use:icon={"lumina-batch-studio"}></span>
					<span>{$tStore("vaultHealth.openBatchStudioBtn")} →</span>
				</button>
			{/if}
		</div>
	</header>

	{#if state.activeTab === "duplicates"}
		<HealthDuplicatesPane
			{plugin}
			ragAvailable={report?.ragAvailable ?? false}
			pairs={report?.duplicates ?? []}
			focusedPath={state.focusedDuplicatePath}
			onRescan={() => void runScan()}
		/>
	{:else if state.activeTab === "orphans"}
		<BatchOrphanTab {plugin} onRescan={() => void runScan()} />
	{:else if state.activeTab === "broken-links"}
		<HealthBrokenLinksPane
			{plugin}
			issues={report?.brokenLinks ?? []}
			onRescan={() => void runScan()}
		/>
	{:else if state.activeTab === "tags"}
		<HealthTagHygienePane
			{plugin}
			tagFragments={report?.tagFragments ?? []}
			tagFragmentSuggestions={Array.isArray(report?.tagFragmentSuggestions)
				? report.tagFragmentSuggestions
				: []}
			missingFrontmatter={report?.missingFrontmatter ?? []}
			onRescan={() => void runScan()}
		/>
	{:else if state.activeTab === "stale-tasks"}
		<HealthStaleTasksPane
			{plugin}
			{report}
			items={report?.staleTasks ?? []}
			onRescan={() => void runScan()}
		/>
	{:else if state.activeTab === "history"}
		<BatchHistoryPane
			history={healthHistory}
			{getRecipeLabel}
			{formatTimestamp}
			onRollback={async (historyId) => {
				const restored = await rollbackHistoryEntryById(plugin.app, historyId);
				if (restored > 0) {
					void runScan();
				}
				return restored;
			}}
		/>
	{:else}
		<HealthOverviewPane
			{report}
			{staleTaskDays}
			isScanning={state.isScanning}
			scanProgress={state.scanProgress}
			lastError={state.lastError}
			onRescan={() => void runScan()}
			onSelectTab={(tab) => setHealthActiveTab(tab)}
		/>
	{/if}
</div>

<style>
	.lumina-vault-health {
		display: flex;
		flex-direction: column;
		height: 100%;
		overflow: hidden;
		background: var(--background-primary);
		color: var(--text-normal);
		font-size: 13px;
	}

	.lumina-health-header {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 10px;
		padding: 10px 16px;
		border-bottom: 1px solid var(--background-modifier-border);
		background: var(--background-secondary);
		flex-shrink: 0;
	}

	.lumina-health-brand {
		display: flex;
		align-items: center;
		gap: 8px;
	}

	.lumina-health-brand__icon {
		display: inline-flex;
		color: var(--interactive-accent);
	}

	.lumina-health-brand__title {
		margin: 0;
		font-size: 15px;
		font-weight: 600;
	}

	.lumina-health-tabs {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px;
	}

	.lumina-health-tab,
	.lumina-health-shortcut {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		padding: 5px 10px;
		border-radius: 6px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-primary);
		color: var(--text-muted);
		font-size: 12px;
		cursor: pointer;
	}

	.lumina-health-tab.is-active {
		border-color: var(--interactive-accent);
		background: var(--interactive-accent);
		color: var(--text-on-accent);
		font-weight: 600;
	}

	.lumina-health-shortcut:hover {
		color: var(--text-normal);
		background: var(--background-modifier-hover);
	}

	.lumina-health-tab-icon {
		display: inline-flex;
		align-items: center;
		width: 14px;
		height: 14px;
	}

	.lumina-health-tab-icon :global(svg) {
		width: 14px;
		height: 14px;
	}

	/* 모바일(폰+태블릿) 컨테이너 쿼리 기준 및 버튼 컴팩트 높이 */
	:global(body.is-mobile) .lumina-vault-health {
		container-type: inline-size;
	}

	:global(body.is-mobile) .lumina-vault-health button:not(.lumina-folder-select__icon-btn) {
		height: auto;
		min-height: 28px;
		box-shadow: none;
	}

	:global(body.is-mobile) .lumina-health-tab,
	:global(body.is-mobile) .lumina-health-shortcut {
		padding: 4px 10px;
		line-height: 1.2;
	}

	@media (max-width: 720px) {
		.lumina-vault-health {
			overflow-y: auto;
		}

		:global(body.is-mobile) .lumina-vault-health {
			overflow-y: auto;
		}
	}

	@container (max-width: 720px) {
		:global(body.is-mobile) .lumina-vault-health {
			overflow-y: auto;
		}
	}
</style>

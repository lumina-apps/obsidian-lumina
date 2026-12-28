<script lang="ts">
	import { Platform, type EventRef } from "obsidian";
	import { onMount } from "svelte";
	import type LuminaPlugin from "../../../main";
	import { batchStore } from "../../../core/store/batchStore";
	import {
		beginHealthScan,
		finishHealthScan,
		getHealthState,
		healthStore,
		isCurrentHealthScan,
		setHealthActiveTab,
		setHealthError,
		setHealthReport,
		syncHealthReportOrphans,
		updateHealthScanProgress,
	} from "../../../core/store/healthStore";
	import { activeProjectId } from "../../../core/store/projectStore";
	import { indexingState } from "../../../core/store/ragStore";
	import { settingsStore } from "../../../core/store/settingsStore";
	import { rollbackHistoryEntryById } from "../../../core/vault/snapshotRollback";
	import { debugLogger } from "../../../shared/debugLogger";
	import { tStore } from "../../../shared/locales/index";
	import type { BatchRecipeId } from "../../../shared/types/batch.types";
	import { resolveVaultHealthPreferences } from "../../../shared/types/health.types";
	import BatchHistoryPane from "../../../shared/ui/BatchHistoryPane.svelte";
	import { normalizeError } from "../../../shared/utils/errorUtils";
	import { icon } from "../../../shared/utils/iconAction";
	import {
		computeHealthSettingsSignature,
		hydrateHealthReportFromDisk,
		resolveHealthCacheProjectId,
		saveHealthReportCache,
	} from "../healthReportPersistence";
	import { isMetadataCacheReady, runVaultHealthScan } from "../scanners/healthScanner";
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
	let pendingRescanAfterMetadataResolved = false;
	let isWaitingMetadataReady = $state(false);
	let autoOpenGardenerReport = $state(false);
	let orphanRescanTimer: number | null = null;
	let panelMounted = false;
	let metadataResolvedRef: EventRef | null = null;
	let metadataReadyFallbackTimer: number | null = null;

	const METADATA_CACHE_READY_TIMEOUT_MS = 15_000;
	const ORPHAN_FULL_RESCAN_DEBOUNCE_MS = 2_500;

	function clearDebouncedRescan(): void {
		if (orphanRescanTimer !== null) {
			window.clearTimeout(orphanRescanTimer);
			orphanRescanTimer = null;
		}
	}

	/** 고아 탭 단건 정리/규칙 변경 시 O(N^2) 전체 재스캔이 연속 실행되지 않도록 디바운스 예약합니다. */
	function scheduleDebouncedRescan(): void {
		clearDebouncedRescan();
		orphanRescanTimer = window.setTimeout(() => {
			orphanRescanTimer = null;
			if (!panelMounted) return;
			void runScan();
		}, ORPHAN_FULL_RESCAN_DEBOUNCE_MS);
	}

	function cleanupMetadataCacheWait(): void {
		isWaitingMetadataReady = false;
		if (metadataReadyFallbackTimer !== null) {
			window.clearTimeout(metadataReadyFallbackTimer);
			metadataReadyFallbackTimer = null;
		}
		if (metadataResolvedRef) {
			plugin.app.metadataCache?.offref?.(metadataResolvedRef);
			metadataResolvedRef = null;
		}
	}

	function hasValidProjectReport(): boolean {
		const hs = getHealthState();
		const pid = resolveHealthCacheProjectId(plugin);
		const sig = computeHealthSettingsSignature(plugin);
		if (!hs.report) return false;
		if (hs.reportProjectId !== null && hs.reportProjectId !== pid) return false;
		if (hs.reportSettingsSignature !== null && hs.reportSettingsSignature !== sig) return false;
		return true;
	}

	/** metadataCache 초기 링크 해석 완료(`resolved`) 시 1회 자동 스캔/재보정을 예약합니다. */
	function scheduleScanOnMetadataResolved(withFallbackTimeout: boolean): void {
		if (!panelMounted || typeof plugin.app.metadataCache?.on !== "function") return;
		isWaitingMetadataReady = true;
		if (!metadataResolvedRef) {
			metadataResolvedRef = plugin.app.metadataCache.on("resolved", () => {
				cleanupMetadataCacheWait();
				if (!panelMounted) return;
				const needsCorrection = pendingRescanAfterMetadataResolved;
				pendingRescanAfterMetadataResolved = false;
				if (!needsCorrection && hasValidProjectReport()) return;
				if (getHealthState().isScanning && !needsCorrection) return;
				void runScan();
			});
		}
		if (withFallbackTimeout && metadataReadyFallbackTimer === null) {
			metadataReadyFallbackTimer = window.setTimeout(() => {
				metadataReadyFallbackTimer = null;
				if (!panelMounted || hasValidProjectReport() || getHealthState().isScanning) return;
				pendingRescanAfterMetadataResolved = true;
				void runScan();
			}, METADATA_CACHE_READY_TIMEOUT_MS);
		}
	}

	async function runScan(): Promise<void> {
		clearDebouncedRescan();
		isWaitingMetadataReady = false;
		scanAbortController?.abort();
		const controller = new AbortController();
		scanAbortController = controller;
		const scanId = beginHealthScan({ phase: "init", percent: 5 });
		activeLocalScanId = scanId;
		const scanProjectId = resolveHealthCacheProjectId(plugin);
		const scanSettingsSignature = computeHealthSettingsSignature(plugin);
		const metadataReadyAtStart = isMetadataCacheReady(plugin.app);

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
				setHealthReport(nextReport, scanProjectId, scanSettingsSignature);
				// metadataCache 초기 링크 해석이 미완료인 상태의 결과는 디스크 캐시에 영속화하지 않고
				// 'resolved' 이벤트 수신 시 1회 자동 재보정
				if (metadataReadyAtStart && isMetadataCacheReady(plugin.app)) {
					pendingRescanAfterMetadataResolved = false;
					void saveHealthReportCache(
						plugin.app,
						nextReport,
						getHealthState().brokenLinkRagCandidates,
						scanProjectId,
						scanSettingsSignature,
					);
				} else {
					pendingRescanAfterMetadataResolved = true;
					scheduleScanOnMetadataResolved(false);
				}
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
		clearDebouncedRescan();
		scanAbortController?.abort();

		const currentState = getHealthState();
		if (currentState.report && currentState.reportProjectId !== nextPid) {
			setHealthReport(null);
		}

		void (async () => {
			const hydrated = await hydrateHealthReportFromDisk(plugin);
			if (!hydrated && lastPanelProjectId === nextPid && !getHealthState().isScanning) {
				if (
					!isMetadataCacheReady(plugin.app) &&
					typeof plugin.app.metadataCache?.on === "function"
				) {
					scheduleScanOnMetadataResolved(true);
				} else {
					void runScan();
				}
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
		panelMounted = true;
		const runInitialScanWhenReady = () => {
			if (cancelled || hasValidProjectReport() || getHealthState().isScanning) return;
			// Obsidian 시작 직후 metadataCache 초기 링크 해석이 끝나지 않았다면
			// 'resolved' 이벤트를 기다렸다가 스캔해 정상 링크가 깨진 링크로 오탐되는 것을 방지
			if (
				!isMetadataCacheReady(plugin.app) &&
				typeof plugin.app.metadataCache?.on === "function"
			) {
				scheduleScanOnMetadataResolved(true);
				return;
			}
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
			panelMounted = false;
			clearDebouncedRescan();
			cleanupMetadataCacheWait();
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
				<span>{$tStore("common.history")} ({healthHistory.length})</span>
			</button>
		</div>
	</header>

	{#if state.activeTab !== "overview" && (state.isScanning || isWaitingMetadataReady || state.lastError)}
		<div
			class="lumina-health-status-banner"
			class:is-error={Boolean(state.lastError && !state.isScanning)}
		>
			{#if state.lastError && !state.isScanning}
				<span class="lumina-health-status-banner__text">{state.lastError}</span>
				<button
					type="button"
					class="lumina-health-status-banner__btn"
					onclick={() => void runScan()}
				>
					{$tStore("common.retry")}
				</button>
			{:else if state.isScanning}
				<span class="lumina-health-status-banner__text">
					{$tStore("vaultHealth.scanning")}
					{#if state.scanProgress}
						({state.scanProgress.percent}%)
					{/if}
				</span>
			{:else}
				<span class="lumina-health-status-banner__text">
					{$tStore("vaultHealth.waitingMetadataCache")}
				</span>
			{/if}
		</div>
	{/if}

	{#snippet renderPendingOrErrorState()}
		<div class="lumina-health-pane-state">
			{#if state.lastError && !state.isScanning}
				<span class="lumina-health-pane-state__icon is-error" use:icon={"alert-triangle"}></span>
				<p>{state.lastError}</p>
				<button
					type="button"
					class="mod-cta lumina-health-status-banner__btn"
					onclick={() => void runScan()}
				>
					{$tStore("common.retry")}
				</button>
			{:else if state.isScanning}
				<span class="lumina-health-pane-state__icon" use:icon={"refresh-cw"}></span>
				<p>
					{$tStore("vaultHealth.scanning")}
					{#if state.scanProgress}
						({state.scanProgress.percent}%)
					{/if}
				</p>
			{:else}
				<span class="lumina-health-pane-state__icon" use:icon={"refresh-cw"}></span>
				<p>{$tStore("vaultHealth.waitingMetadataCache")}</p>
			{/if}
		</div>
	{/snippet}

	{#if state.activeTab === "duplicates"}
		{#if !report && (state.isScanning || isWaitingMetadataReady || state.lastError)}
			{@render renderPendingOrErrorState()}
		{:else}
			<HealthDuplicatesPane
				{plugin}
				ragAvailable={report?.ragAvailable ?? false}
				pairs={report?.duplicates ?? []}
				focusedPath={state.focusedDuplicatePath}
				onRescan={() => void runScan()}
			/>
		{/if}
	{:else if state.activeTab === "orphans"}
		<BatchOrphanTab
			{plugin}
			onOrphansSynced={({ items, totalMarkdown }) =>
				syncHealthReportOrphans(items, totalMarkdown)}
			onRescan={scheduleDebouncedRescan}
		/>
	{:else if state.activeTab === "broken-links"}
		{#if !report && (state.isScanning || isWaitingMetadataReady || state.lastError)}
			{@render renderPendingOrErrorState()}
		{:else}
			<HealthBrokenLinksPane
				{plugin}
				issues={report?.brokenLinks ?? []}
				onRescan={() => void runScan()}
			/>
		{/if}
	{:else if state.activeTab === "tags"}
		{#if !report && (state.isScanning || isWaitingMetadataReady || state.lastError)}
			{@render renderPendingOrErrorState()}
		{:else}
			<HealthTagHygienePane
				{plugin}
				tagFragments={report?.tagFragments ?? []}
				tagFragmentSuggestions={Array.isArray(report?.tagFragmentSuggestions)
					? report.tagFragmentSuggestions
					: []}
				missingFrontmatter={report?.missingFrontmatter ?? []}
				onRescan={() => void runScan()}
			/>
		{/if}
	{:else if state.activeTab === "stale-tasks"}
		{#if !report && (state.isScanning || isWaitingMetadataReady || state.lastError)}
			{@render renderPendingOrErrorState()}
		{:else}
			<HealthStaleTasksPane
				{plugin}
				{report}
				items={report?.staleTasks ?? []}
				initialOpenReport={autoOpenGardenerReport}
				onConsumedInitialOpenReport={() => (autoOpenGardenerReport = false)}
				onRescan={() => void runScan()}
			/>
		{/if}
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
			onOpenWeeklyReport={() => {
				autoOpenGardenerReport = true;
				setHealthActiveTab("stale-tasks");
			}}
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

	.lumina-health-tab {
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

	.lumina-health-status-banner {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		padding: 7px 16px;
		border-bottom: 1px solid var(--background-modifier-border);
		background: color-mix(in srgb, var(--interactive-accent) 10%, var(--background-secondary));
		font-size: 12px;
		color: var(--text-normal);
		flex-shrink: 0;
	}

	.lumina-health-status-banner.is-error {
		background: color-mix(in srgb, var(--color-red) 12%, var(--background-secondary));
		color: var(--text-error);
	}

	.lumina-health-status-banner__text {
		min-width: 0;
		flex: 1;
	}

	.lumina-health-status-banner__btn {
		padding: 3px 10px;
		border-radius: 6px;
		font-size: 12px;
		cursor: pointer;
	}

	.lumina-health-pane-state {
		flex: 1;
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: 10px;
		padding: 48px 20px;
		text-align: center;
		color: var(--text-muted);
	}

	.lumina-health-pane-state__icon {
		display: inline-flex;
		opacity: 0.7;
	}

	.lumina-health-pane-state__icon.is-error {
		color: var(--text-error);
		opacity: 1;
	}

	.lumina-health-pane-state__icon :global(svg) {
		width: 28px;
		height: 28px;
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

	:global(body.is-mobile) .lumina-health-tab {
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

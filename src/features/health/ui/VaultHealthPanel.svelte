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
		patchGardenerReportSession,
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
	import {
		getTotalDuplicatesCount,
		resolveVaultHealthPreferences,
		type VaultHealthTab,
	} from "../../../shared/types/health.types";
	import BatchHistoryPane from "../../../shared/ui/BatchHistoryPane.svelte";
	import StudioTabHeader, {
		type StudioTabItem,
	} from "../../../shared/ui/StudioTabHeader.svelte";
	import { normalizeError } from "../../../shared/utils/errorUtils";
	import { icon } from "../../../shared/utils/iconAction";
	import {
		computeHealthSettingsSignature,
		hydrateHealthReportFromDisk,
		resolveHealthCacheProjectId,
		saveHealthReportCache,
	} from "../healthReportPersistence";
	import { cancelGardenerReportGeneration } from "../fixers/gardenerReportController";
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
	const totalDuplicates = $derived(report ? getTotalDuplicatesCount(report) : 0);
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
	let orphanRescanTimer: number | null = null;
	let panelMounted = false;
	let metadataResolvedRef: EventRef | null = null;
	let metadataReadyFallbackTimer: number | null = null;
	let postMutationResolvedRef: EventRef | null = null;
	let postMutationChangedRef: EventRef | null = null;
	let postMutationFallbackTimer: number | null = null;
	let postMutationSettleTimer: number | null = null;

	const METADATA_CACHE_READY_TIMEOUT_MS = 15_000;
	const ORPHAN_FULL_RESCAN_DEBOUNCE_MS = 2_500;
	const POST_MUTATION_RESCAN_FALLBACK_MS = 800;
	const POST_MUTATION_CHANGED_SETTLE_MS = 250;
	const SCAN_INDICATOR_DELAY_MS = 350;

	let showScanIndicator = $state(false);
	const hasErrorBanner = $derived(
		state.activeTab !== "overview" && Boolean(state.lastError && !state.isScanning),
	);
	const isScanOrWaitActive = $derived(state.isScanning || isWaitingMetadataReady);
	const isPaneShowingPendingState = $derived(
		!report &&
			(state.activeTab === "duplicates" ||
				state.activeTab === "broken-links" ||
				state.activeTab === "tags" ||
				state.activeTab === "stale-tasks"),
	);
	const shouldShowScanOverlay = $derived(
		state.activeTab !== "overview" &&
			showScanIndicator &&
			isScanOrWaitActive &&
			!isPaneShowingPendingState,
	);

	// 빠른 재스캔에서 진행 인디케이터가 순간 깜빡이지 않도록 일정 시간 이상 지속될 때만 노출합니다.
	$effect(() => {
		if (!isScanOrWaitActive) {
			showScanIndicator = false;
			return;
		}
		const timer = window.setTimeout(() => {
			showScanIndicator = true;
		}, SCAN_INDICATOR_DELAY_MS);
		return () => {
			window.clearTimeout(timer);
		};
	});

	function clearPostMutationRescan(): void {
		if (postMutationFallbackTimer !== null) {
			window.clearTimeout(postMutationFallbackTimer);
			postMutationFallbackTimer = null;
		}
		if (postMutationSettleTimer !== null) {
			window.clearTimeout(postMutationSettleTimer);
			postMutationSettleTimer = null;
		}
		if (postMutationResolvedRef) {
			plugin.app.metadataCache?.offref?.(postMutationResolvedRef);
			postMutationResolvedRef = null;
		}
		if (postMutationChangedRef) {
			plugin.app.metadataCache?.offref?.(postMutationChangedRef);
			postMutationChangedRef = null;
		}
	}

	/**
	 * 파일 수정·이동·롤백 직후 Obsidian `metadataCache`가 갱신된 뒤 재스캔하도록 예약합니다.
	 * `resolved` 즉시 또는 `changed` 안정화(250ms), 이벤트 누락 시 폴백(800ms) 후 1회 실행합니다.
	 */
	function schedulePostMutationRescan(): void {
		clearPostMutationRescan();
		clearDebouncedRescan();
		if (!panelMounted) return;
		if (typeof plugin.app.metadataCache?.on !== "function") {
			void runScan();
			return;
		}

		const triggerScan = () => {
			clearPostMutationRescan();
			if (!panelMounted) return;
			void runScan();
		};

		postMutationResolvedRef = plugin.app.metadataCache.on("resolved", triggerScan);
		postMutationChangedRef = plugin.app.metadataCache.on("changed", () => {
			if (postMutationSettleTimer !== null) {
				window.clearTimeout(postMutationSettleTimer);
			}
			postMutationSettleTimer = window.setTimeout(
				triggerScan,
				POST_MUTATION_CHANGED_SETTLE_MS,
			);
		});
		postMutationFallbackTimer = window.setTimeout(
			triggerScan,
			POST_MUTATION_RESCAN_FALLBACK_MS,
		);
	}

	function handlePaneRescan(opts?: { waitForMetadata?: boolean }): void {
		if (opts?.waitForMetadata) {
			schedulePostMutationRescan();
			return;
		}
		void runScan();
	}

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
		clearPostMutationRescan();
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
		clearPostMutationRescan();
		scanAbortController?.abort();
		cancelGardenerReportGeneration(true);
		patchGardenerReportSession({ proposal: null });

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
			clearPostMutationRescan();
			cleanupMetadataCacheWait();
			scanAbortController?.abort();
			scanAbortController = null;
			cancelGardenerReportGeneration(true);
			if (activeLocalScanId !== null) {
				finishHealthScan(activeLocalScanId);
				activeLocalScanId = null;
			}
		};
	});

	const healthTabs = $derived<StudioTabItem<VaultHealthTab>[]>([
		{
			id: "overview",
			icon: "activity",
			label: $tStore("vaultHealth.overviewTab"),
		},
		{
			id: "duplicates",
			icon: "copy",
			label: $tStore("vaultHealth.duplicatesTab"),
			suffix: totalDuplicates > 0 ? `(${totalDuplicates})` : undefined,
		},
		{
			id: "orphans",
			icon: "unlink",
			label: $tStore("vaultHealth.orphansTab"),
			suffix: report && report.orphans.length > 0 ? `(${report.orphans.length})` : undefined,
		},
		{
			id: "broken-links",
			icon: "alert-triangle",
			label: $tStore("vaultHealth.brokenLinksTab"),
			suffix:
				report && report.brokenLinks.length > 0 ? `(${report.brokenLinks.length})` : undefined,
		},
		{
			id: "tags",
			icon: "tags",
			label: $tStore("vaultHealth.tagsTab"),
			suffix:
				report && report.tagFragments.length + report.missingFrontmatter.length > 0
					? `(${report.tagFragments.length + report.missingFrontmatter.length})`
					: undefined,
		},
		{
			id: "stale-tasks",
			icon: "check-square",
			label: $tStore("vaultHealth.staleTasksTab"),
			suffix: report && report.staleTasks.length > 0 ? `(${report.staleTasks.length})` : undefined,
		},
		{
			id: "history",
			icon: "history",
			label: $tStore("common.history"),
			suffix: `(${healthHistory.length})`,
		},
	]);
</script>

<div
	class="lumina-vault-health"
	data-mobile={typeof Platform !== "undefined" && Platform?.isMobile ? "true" : "false"}
	role="region"
	aria-label={$tStore("vaultHealth.title")}
>
	<div class="lumina-health-header-wrap">
		<StudioTabHeader
			brandIcon="lumina-vault-health"
			brandTitle={$tStore("vaultHealth.title")}
			tabs={healthTabs}
			activeTabId={state.activeTab}
			onSelectTab={(id) => setHealthActiveTab(id as VaultHealthTab)}
			headerClass="lumina-health-header"
			brandClass="lumina-health-brand"
			brandIconClass="lumina-health-brand__icon"
			brandTitleClass="lumina-health-brand__title"
			tabsClass="lumina-health-tabs"
			tabClass="lumina-health-tab"
			tabIconClass="lumina-health-tab-icon"
		/>

		{#if shouldShowScanOverlay}
			<div class="lumina-health-scan-progress" aria-hidden="true">
				<div
					class="lumina-health-scan-progress__bar"
					class:is-indeterminate={!state.isScanning || !state.scanProgress}
					style:width={state.isScanning && state.scanProgress
						? `${Math.max(5, Math.min(100, state.scanProgress.percent))}%`
						: undefined}
				></div>
			</div>
			<div class="lumina-health-scan-chip" role="status" aria-live="polite">
				<span class="lumina-health-scan-chip__icon" use:icon={"refresh-cw"}></span>
				<span class="lumina-health-scan-chip__text">
					{#if state.isScanning}
						{$tStore("vaultHealth.scanning")}
						{#if state.scanProgress}
							({state.scanProgress.percent}%)
						{/if}
					{:else}
						{$tStore("vaultHealth.waitingMetadataCache")}
					{/if}
				</span>
			</div>
		{/if}
	</div>

	{#if hasErrorBanner}
		<div class="lumina-health-status-banner is-error">
			<span class="lumina-health-status-banner__text">{state.lastError}</span>
			<button
				type="button"
				class="lumina-health-status-banner__btn"
				onclick={() => void runScan()}
			>
				{$tStore("common.retry")}
			</button>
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
				totalCount={totalDuplicates}
				focusedPath={state.focusedDuplicatePath}
				focusedSourcePath={state.focusedDuplicateSourcePath}
				focusedSimilarity={state.focusedDuplicateSimilarity}
				focusRequestSeq={state.focusedDuplicateSeq}
				onRescan={handlePaneRescan}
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
				onRescan={handlePaneRescan}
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
				onRescan={handlePaneRescan}
			/>
		{/if}
	{:else if state.activeTab === "stale-tasks"}
		{#if !report && (state.isScanning || isWaitingMetadataReady || state.lastError)}
			{@render renderPendingOrErrorState()}
		{:else}
			<HealthStaleTasksPane
				{plugin}
				items={report?.staleTasks ?? []}
				onRescan={handlePaneRescan}
			/>
		{/if}
	{:else if state.activeTab === "history"}
		<BatchHistoryPane
			history={healthHistory}
			onRollback={async (historyId) => {
				const restored = await rollbackHistoryEntryById(plugin.app, historyId);
				if (restored > 0) {
					schedulePostMutationRescan();
				}
				return restored;
			}}
		/>
	{:else}
		<HealthOverviewPane
			{plugin}
			{report}
			{staleTaskDays}
			isScanning={state.isScanning}
			{isWaitingMetadataReady}
			scanProgress={state.scanProgress}
			lastError={state.lastError}
			onRescan={() => void runScan()}
			onSelectTab={(tab) => setHealthActiveTab(tab)}
		/>
	{/if}
</div>

<style>
	.lumina-vault-health {
		position: relative;
		display: flex;
		flex-direction: column;
		height: 100%;
		overflow: hidden;
		background: var(--background-primary);
		color: var(--text-normal);
		font-size: 13px;
	}

	.lumina-health-header-wrap {
		position: relative;
		flex-shrink: 0;
		z-index: 5;
	}

	.lumina-health-scan-progress {
		position: absolute;
		left: 0;
		right: 0;
		bottom: 0;
		height: 2px;
		overflow: hidden;
		pointer-events: none;
	}

	.lumina-health-scan-progress__bar {
		height: 100%;
		background: var(--interactive-accent);
		transition: width 180ms ease-out;
	}

	.lumina-health-scan-progress__bar.is-indeterminate {
		width: 35%;
		animation: lumina-health-progress-slide 1.2s ease-in-out infinite;
	}

	.lumina-health-scan-chip {
		position: absolute;
		top: calc(100% + 8px);
		right: 16px;
		display: inline-flex;
		align-items: center;
		gap: 6px;
		max-width: calc(100% - 32px);
		padding: 4px 10px;
		border-radius: 999px;
		border: 1px solid
			color-mix(in srgb, var(--interactive-accent) 35%, var(--background-modifier-border));
		background: color-mix(in srgb, var(--background-primary) 92%, var(--interactive-accent));
		box-shadow: var(--shadow-s, 0 2px 8px rgba(0, 0, 0, 0.14));
		font-size: 11.5px;
		line-height: 1.3;
		color: var(--text-normal);
		pointer-events: none;
	}

	.lumina-health-scan-chip__icon {
		display: inline-flex;
		flex-shrink: 0;
		color: var(--interactive-accent);
		animation: lumina-health-spin 1.1s linear infinite;
	}

	.lumina-health-scan-chip__icon :global(svg) {
		width: 12px;
		height: 12px;
	}

	.lumina-health-scan-chip__text {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	@keyframes lumina-health-spin {
		from {
			transform: rotate(0deg);
		}
		to {
			transform: rotate(360deg);
		}
	}

	@keyframes lumina-health-progress-slide {
		0% {
			transform: translateX(-100%);
		}
		100% {
			transform: translateX(300%);
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.lumina-health-scan-chip__icon,
		.lumina-health-scan-progress__bar.is-indeterminate {
			animation: none;
		}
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

	.lumina-vault-health :global(button:disabled) {
		cursor: not-allowed;
	}

	/* 모바일(폰+태블릿) 컨테이너 쿼리 기준 및 버튼 컴팩트 높이 */
	:global(body.is-mobile) .lumina-vault-health {
		container-type: inline-size;
	}

	:global(body.is-mobile) .lumina-vault-health :global(button:not(.lumina-folder-select__icon-btn)) {
		height: auto;
		min-height: 28px;
		box-shadow: none;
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

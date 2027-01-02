<script lang="ts">
	import type LuminaPlugin from "../../../main";
	import { hasProFeature } from "../../../core/store/entitlementStore";
	import {
		healthStore,
		patchGardenerReportSession,
	} from "../../../core/store/healthStore";
	import {
		DEFAULT_VAULT_HEALTH_PREFERENCES,
		getTotalDuplicatesCount,
		type HealthScanReport,
		type VaultHealthTab,
	} from "../../../shared/types/health.types";
	import { tStore } from "../../../shared/locales/index";
	import { icon } from "../../../shared/utils/iconAction";
	import { requestProUpgrade } from "../../../shared/utils/proUpgradeModal";
	import { listVaultFolders } from "../../../shared/utils/vaultQueryUtils";
	import { closeGardenerReportPanel } from "../fixers/gardenerReportController";
	import HealthGardenerReportSection from "./HealthGardenerReportSection.svelte";

	let {
		plugin,
		report,
		staleTaskDays = DEFAULT_VAULT_HEALTH_PREFERENCES.staleTaskDays,
		isScanning,
		isWaitingMetadataReady = false,
		scanProgress,
		lastError,
		onRescan,
		onSelectTab,
	}: {
		plugin: LuminaPlugin;
		report: HealthScanReport | null;
		staleTaskDays?: number;
		isScanning: boolean;
		isWaitingMetadataReady?: boolean;
		scanProgress: { phase: string; percent: number } | null;
		lastError: string | null;
		onRescan: () => void;
		onSelectTab: (tab: VaultHealthTab) => void;
	} = $props();

	const isProHealth = hasProFeature("vault-health");
	const gardenerSession = $derived($healthStore.gardenerReportSession);
	const vaultFolders = $derived.by(() => {
		void report;
		return listVaultFolders(plugin.app);
	});

	$effect(() => {
		if (!$isProHealth && (gardenerSession.isOpen || gardenerSession.isGenerating || gardenerSession.proposal)) {
			closeGardenerReportPanel({ discardProposal: true, cancelGeneration: true });
		}
	});

	function handleToggleWeeklyReport(): void {
		if (!$isProHealth) {
			requestProUpgrade(plugin.app, {
				focusFeature: "vault-health",
				reasonMessage: $tStore("vaultHealth.proLockedReason"),
			});
			return;
		}
		if (gardenerSession.isOpen) {
			closeGardenerReportPanel();
		} else {
			patchGardenerReportSession({ isOpen: true });
		}
	}

	const scoreLevel = $derived.by(() => {
		if (!report) return "neutral";
		if (report.score >= 85) return "good";
		if (report.score >= 60) return "warn";
		return "bad";
	});

	const formattedTime = $derived.by(() => {
		if (!report) {
			return isWaitingMetadataReady ? "" : $tStore("vaultHealth.notScannedYet");
		}
		const scannedDate = new Date(report.scannedAt);
		const now = new Date();
		const isSameDay =
			scannedDate.getFullYear() === now.getFullYear() &&
			scannedDate.getMonth() === now.getMonth() &&
			scannedDate.getDate() === now.getDate();
		return $tStore("vaultHealth.lastScanned", {
			time: isSameDay ? scannedDate.toLocaleTimeString() : scannedDate.toLocaleString(),
		});
	});

	const duplicateCount = $derived(report ? getTotalDuplicatesCount(report) : 0);
	const tagHygieneCount = $derived(
		report ? report.tagFragments.length + report.missingFrontmatter.length : 0,
	);
</script>

<div class="lumina-health-overview">
	<!-- 상단 건강 점수 히어로 카드 -->
	<section class="lumina-health-hero">
		<div class="lumina-health-hero__left">
			<div class="lumina-health-score-ring is-{scoreLevel}">
				<span class="lumina-health-score-ring__num">{report ? report.score : "–"}</span>
			</div>
			<div class="lumina-health-hero__meta">
				<div class="lumina-health-hero__title">{$tStore("vaultHealth.scoreLabel")}</div>
				<div class="lumina-health-hero__sub">
					{#if isScanning}
						{$tStore("vaultHealth.scanning")}
						{#if scanProgress}
							({scanProgress.percent}%)
						{/if}
					{:else if isWaitingMetadataReady}
						{$tStore("vaultHealth.waitingMetadataCache")}
					{:else if report}
						{report.totalIssues > 0
							? $tStore("vaultHealth.issuesCount", { count: report.totalIssues })
							: $tStore("vaultHealth.allClean")}
						· {$tStore("vaultHealth.totalNotesLabel", { count: report.totalMarkdown })}
					{:else}
						{$tStore("vaultHealth.notScannedYet")}
					{/if}
				</div>
				{#if formattedTime}
					<div class="lumina-health-hero__time">{formattedTime}</div>
				{/if}
				{#if lastError}
					<div class="lumina-health-hero__error">{lastError}</div>
				{/if}
			</div>
		</div>

		<div class="lumina-health-hero__actions">
			<button
				type="button"
				class="lumina-health-report-btn"
				class:is-active={(gardenerSession.isOpen || gardenerSession.isGenerating) && $isProHealth}
				onclick={handleToggleWeeklyReport}
			>
				<span
					class="lumina-health-btn-icon"
					class:is-spinning={gardenerSession.isGenerating && $isProHealth}
					use:icon={gardenerSession.isGenerating && $isProHealth ? "refresh-cw" : "sparkles"}
				></span>
				<span>
					{gardenerSession.isGenerating && $isProHealth
						? $tStore("vaultHealth.gardenerGenerating")
						: $tStore("vaultHealth.proWeeklyReportBtn")}
				</span>
				{#if $isProHealth && !gardenerSession.isOpen && !gardenerSession.isGenerating && gardenerSession.proposal}
					<span class="lumina-health-report-btn__dot" aria-hidden="true"></span>
				{/if}
				{#if !$isProHealth}
					<span>🔒</span>
				{/if}
			</button>
			<button
				type="button"
				class="mod-cta lumina-health-rescan-btn"
				disabled={isScanning || isWaitingMetadataReady}
				onclick={onRescan}
			>
				<span class="lumina-health-btn-icon" use:icon={"refresh-cw"}></span>
				<span>{isScanning ? $tStore("vaultHealth.scanning") : $tStore("common.rescan")}</span>
			</button>
		</div>
	</section>

	{#if gardenerSession.isOpen && $isProHealth}
		<HealthGardenerReportSection
			{plugin}
			{report}
			isProHealth={$isProHealth}
			{vaultFolders}
		/>
	{/if}

	<!-- 중단 5개 건강 지표 카드 그리드 -->
	<section class="lumina-health-cards">
		<button
			type="button"
			class="lumina-health-card"
			data-category="duplicates"
			onclick={() => onSelectTab("duplicates")}
		>
			<div class="lumina-health-card__head">
				<span class="lumina-health-card__icon" use:icon={"copy"}></span>
				<span class="lumina-health-card__title">{$tStore("vaultHealth.cardDuplicatesTitle")}</span>
				{#if report && !report.ragAvailable}
					<span class="lumina-health-pill is-muted">RAG</span>
				{:else}
					<span
						class="lumina-health-pill"
						class:is-alert={Boolean(report && duplicateCount > 0)}
					>
						{report ? duplicateCount : "–"}
					</span>
				{/if}
			</div>
			<p class="lumina-health-card__desc">
				{report && !report.ragAvailable
					? $tStore("vaultHealth.ragDisabledHint")
					: $tStore("vaultHealth.cardDuplicatesDesc")}
			</p>
		</button>

		<button
			type="button"
			class="lumina-health-card"
			data-category="orphans"
			onclick={() => onSelectTab("orphans")}
		>
			<div class="lumina-health-card__head">
				<span class="lumina-health-card__icon" use:icon={"unlink"}></span>
				<span class="lumina-health-card__title">{$tStore("vaultHealth.cardOrphansTitle")}</span>
				<span
					class="lumina-health-pill"
					class:is-alert={Boolean(report && report.orphans.length > 0)}
				>
					{report ? report.orphans.length : "–"}
				</span>
			</div>
			<p class="lumina-health-card__desc">{$tStore("vaultHealth.cardOrphansDesc")}</p>
		</button>

		<button
			type="button"
			class="lumina-health-card"
			data-category="broken-links"
			onclick={() => onSelectTab("broken-links")}
		>
			<div class="lumina-health-card__head">
				<span class="lumina-health-card__icon" use:icon={"alert-triangle"}></span>
				<span class="lumina-health-card__title">{$tStore("vaultHealth.cardBrokenLinksTitle")}</span>
				<span
					class="lumina-health-pill"
					class:is-alert={Boolean(report && report.brokenLinks.length > 0)}
				>
					{report ? report.brokenLinks.length : "–"}
				</span>
			</div>
			<p class="lumina-health-card__desc">{$tStore("vaultHealth.cardBrokenLinksDesc")}</p>
		</button>

		<button
			type="button"
			class="lumina-health-card"
			data-category="tags"
			onclick={() => onSelectTab("tags")}
		>
			<div class="lumina-health-card__head">
				<span class="lumina-health-card__icon" use:icon={"tags"}></span>
				<span class="lumina-health-card__title">{$tStore("vaultHealth.cardTagsTitle")}</span>
				<span
					class="lumina-health-pill"
					class:is-alert={tagHygieneCount > 0}
				>
					{report ? tagHygieneCount : "–"}
				</span>
			</div>
			<p class="lumina-health-card__desc">{$tStore("vaultHealth.cardTagsDesc")}</p>
		</button>

		<button
			type="button"
			class="lumina-health-card"
			data-category="stale-tasks"
			onclick={() => onSelectTab("stale-tasks")}
		>
			<div class="lumina-health-card__head">
				<span class="lumina-health-card__icon" use:icon={"check-square"}></span>
				<span class="lumina-health-card__title">{$tStore("vaultHealth.cardStaleTasksTitle")}</span>
				<span
					class="lumina-health-pill"
					class:is-alert={Boolean(report && report.staleTasks.length > 0)}
				>
					{report ? report.staleTasks.length : "–"}
				</span>
			</div>
			<p class="lumina-health-card__desc">
				{$tStore("vaultHealth.cardStaleTasksDesc", { days: staleTaskDays })}
			</p>
		</button>
	</section>
</div>

<style>
	.lumina-health-overview {
		flex: 1;
		overflow-y: auto;
		padding: 18px;
		display: flex;
		flex-direction: column;
		gap: 18px;
	}

	.lumina-health-hero {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 14px;
		padding: 16px 18px;
		border-radius: 10px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-secondary);
	}

	.lumina-health-hero__left {
		display: flex;
		align-items: center;
		gap: 14px;
		min-width: 0;
	}

	.lumina-health-score-ring {
		width: 60px;
		height: 60px;
		border-radius: 999px;
		display: flex;
		align-items: center;
		justify-content: center;
		font-size: 22px;
		font-weight: 700;
		flex-shrink: 0;
		border: 3px solid var(--background-modifier-border);
		background: var(--background-primary);
	}

	.lumina-health-score-ring.is-good {
		border-color: var(--color-green);
		color: var(--color-green);
	}

	.lumina-health-score-ring.is-warn {
		border-color: var(--color-orange);
		color: var(--color-orange);
	}

	.lumina-health-score-ring.is-bad {
		border-color: var(--color-red);
		color: var(--color-red);
	}

	.lumina-health-hero__meta {
		display: flex;
		flex-direction: column;
		gap: 3px;
		min-width: 0;
	}

	.lumina-health-hero__title {
		font-size: 15px;
		font-weight: 700;
	}

	.lumina-health-hero__sub {
		font-size: 13px;
		color: var(--text-normal);
	}

	.lumina-health-hero__time {
		font-size: 11.5px;
		color: var(--text-muted);
	}

	.lumina-health-hero__error {
		font-size: 12px;
		color: var(--text-error);
	}

	.lumina-health-hero__actions {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px;
	}

	.lumina-health-report-btn {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		padding: 6px 12px;
		border-radius: 6px;
		cursor: pointer;
	}

	.lumina-health-report-btn.is-active {
		border-color: var(--interactive-accent);
		color: var(--text-normal);
		background: color-mix(in srgb, var(--interactive-accent) 12%, transparent);
	}

	.lumina-health-report-btn__dot {
		width: 7px;
		height: 7px;
		border-radius: 999px;
		background: var(--interactive-accent);
		flex-shrink: 0;
	}

	.lumina-health-btn-icon.is-spinning {
		animation: lumina-health-overview-spin 1.1s linear infinite;
	}

	@keyframes lumina-health-overview-spin {
		from {
			transform: rotate(0deg);
		}
		to {
			transform: rotate(360deg);
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.lumina-health-btn-icon.is-spinning {
			animation: none;
		}
	}

	.lumina-health-rescan-btn {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		padding: 6px 14px;
		border-radius: 6px;
		cursor: pointer;
	}

	.lumina-health-rescan-btn:disabled {
		opacity: 0.55;
		cursor: not-allowed;
	}

	.lumina-health-btn-icon,
	.lumina-health-card__icon {
		display: inline-flex;
		align-items: center;
		width: 15px;
		height: 15px;
	}

	.lumina-health-btn-icon :global(svg),
	.lumina-health-card__icon :global(svg) {
		width: 15px;
		height: 15px;
	}

	.lumina-health-cards {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(240px, 1fr));
		gap: 12px;
	}

	.lumina-health-card {
		display: flex;
		flex-direction: column;
		align-items: flex-start;
		gap: 8px;
		width: 100%;
		min-width: 0;
		box-sizing: border-box;
		padding: 14px;
		border-radius: 8px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-secondary);
		text-align: left;
		white-space: normal;
		cursor: pointer;
		color: var(--text-normal);
		height: auto;
	}

	.lumina-health-card:hover {
		border-color: var(--interactive-accent);
		background: var(--background-modifier-hover);
	}

	.lumina-health-card__head {
		display: flex;
		align-items: center;
		gap: 8px;
		width: 100%;
		min-width: 0;
	}

	.lumina-health-card__icon {
		color: var(--interactive-accent);
		flex-shrink: 0;
	}

	.lumina-health-card__title {
		font-weight: 600;
		font-size: 13px;
		flex: 1;
		min-width: 0;
		overflow-wrap: break-word;
	}

	.lumina-health-pill {
		flex-shrink: 0;
		padding: 2px 8px;
		border-radius: 999px;
		font-size: 11px;
		font-weight: 700;
		background: var(--background-primary);
		color: var(--text-muted);
		border: 1px solid var(--background-modifier-border);
	}

	.lumina-health-pill.is-alert {
		background: color-mix(in srgb, var(--color-orange) 16%, transparent);
		border-color: color-mix(in srgb, var(--color-orange) 40%, transparent);
		color: var(--color-orange);
	}

	.lumina-health-pill.is-muted {
		opacity: 0.7;
	}

	.lumina-health-card__desc {
		margin: 0;
		width: 100%;
		font-size: 12px;
		line-height: 1.45;
		color: var(--text-muted);
		white-space: normal;
		overflow-wrap: break-word;
		word-break: keep-all;
	}
</style>

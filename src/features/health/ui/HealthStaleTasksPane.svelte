<script lang="ts">
	import { TFile } from "obsidian";
	import { untrack } from "svelte";
	import type LuminaPlugin from "../../../main";
	import { hasProFeature } from "../../../core/store/entitlementStore";
	import { activeProjectId } from "../../../core/store/projectStore";
	import { tStore } from "../../../shared/locales/index";
	import type {
		HealthScanReport,
		StaleTaskFileItem,
	} from "../../../shared/types/health.types";
	import { icon } from "../../../shared/utils/iconAction";
	import { requestProUpgrade } from "../../../shared/utils/proUpgradeModal";
	import { listVaultFolders } from "../../../shared/utils/vaultQueryUtils";
	import { openLinkTextSafely } from "../../../shared/utils/workspaceNavUtils";
	import {
		DEFAULT_GARDENER_REPORT_FOLDER,
		DEFAULT_INBOX_ARCHIVE_FOLDER,
	} from "../fixers/gardenerReportService";
	import {
		loadStaleTaskLines,
		type LoadedStaleTaskLine,
	} from "../scanners/staleTaskScanner";
	import { pruneSelectedInboxPaths } from "../staleTasksHelper";
	import HealthGardenerReportSection from "./HealthGardenerReportSection.svelte";
	import HealthInboxMoveSection from "./HealthInboxMoveSection.svelte";
	import HealthStaleSettingsSection from "./HealthStaleSettingsSection.svelte";

	let {
		plugin,
		report,
		items,
		onRescan,
		initialOpenReport = false,
		onConsumedInitialOpenReport,
	}: {
		plugin: LuminaPlugin;
		report: HealthScanReport | null;
		items: StaleTaskFileItem[];
		onRescan?: (opts?: { waitForMetadata?: boolean }) => void;
		initialOpenReport?: boolean;
		onConsumedInitialOpenReport?: () => void;
	} = $props();

	const isProHealth = hasProFeature("vault-health");
	const PAGE_SIZE = 50;

	let expandedTasks = $state<Record<string, LoadedStaleTaskLine[]>>({});
	let visibleCount = $state(PAGE_SIZE);
	const visibleItems = $derived(items.slice(0, visibleCount));

	$effect(() => {
		void items;
		visibleCount = PAGE_SIZE;
	});

	let showReportPanel = $state(false);
	let reportFolder = $state(DEFAULT_GARDENER_REPORT_FOLDER);
	let showSettings = $state(false);

	$effect(() => {
		if (!initialOpenReport) return;
		untrack(() => {
			onConsumedInitialOpenReport?.();
			if (!$isProHealth) {
				requestProUpgrade(plugin.app, {
					focusFeature: "vault-health",
					reasonMessage: $tStore("vaultHealth.proLockedReason"),
				});
				return;
			}
			showReportPanel = true;
		});
	});

	$effect(() => {
		if (!$isProHealth && showReportPanel) {
			showReportPanel = false;
		}
	});

	let selectedInboxPaths = $state<Set<string>>(new Set());
	let inboxTargetFolder = $state(DEFAULT_INBOX_ARCHIVE_FOLDER);

	const inboxItems = $derived(items.filter((item) => item.isInboxNote));
	const vaultFolders = $derived.by(() => {
		void items;
		return listVaultFolders(plugin.app);
	});

	// 재스캔 등으로 목록에서 사라진 인박스 경로를 선택 집합에서 정리
	$effect(() => {
		const validPaths = new Set(inboxItems.map((item) => item.path));
		const currentSelected = untrack(() => selectedInboxPaths);
		const pruned = pruneSelectedInboxPaths(currentSelected, validPaths);
		if (pruned) {
			selectedInboxPaths = pruned;
		}
	});

	// 프로젝트 전환 시 선택·펼침·페이지네이션 상태 초기화
	let lastProjectId: string | null = null;
	$effect(() => {
		const nextPid = $activeProjectId ?? "";
		if (lastProjectId === null) {
			lastProjectId = nextPid;
			return;
		}
		if (nextPid === lastProjectId) return;
		lastProjectId = nextPid;
		selectedInboxPaths = new Set();
		expandedTasks = {};
		visibleCount = PAGE_SIZE;
	});

	function openNote(path: string): void {
		void openLinkTextSafely(plugin.app, path, "", false);
	}

	async function toggleTaskDetails(item: StaleTaskFileItem): Promise<void> {
		if (expandedTasks[item.path]) {
			const next = { ...expandedTasks };
			delete next[item.path];
			expandedTasks = next;
			return;
		}
		const abstractFile = plugin.app.vault.getAbstractFileByPath(item.path);
		if (!(abstractFile instanceof TFile)) return;
		const lines = await loadStaleTaskLines(plugin.app, abstractFile, item.taskLines);
		expandedTasks = { ...expandedTasks, [item.path]: lines };
	}

	function handleWeeklyReportToggle(): void {
		if (!$isProHealth) {
			requestProUpgrade(plugin.app, {
				focusFeature: "vault-health",
				reasonMessage: $tStore("vaultHealth.proLockedReason"),
			});
			return;
		}
		showReportPanel = !showReportPanel;
	}

	function toggleInboxSelection(path: string): void {
		const next = new Set(selectedInboxPaths);
		if (next.has(path)) {
			next.delete(path);
		} else {
			next.add(path);
		}
		selectedInboxPaths = next;
	}

	function toggleSelectAllInbox(): void {
		const allSelected =
			inboxItems.length > 0 && inboxItems.every((item) => selectedInboxPaths.has(item.path));
		if (allSelected) {
			selectedInboxPaths = new Set();
		} else {
			selectedInboxPaths = new Set(inboxItems.map((item) => item.path));
		}
	}
</script>

<div class="lumina-health-pane">
	<div class="lumina-health-toolbar">
		<span class="lumina-health-toolbar__count">
			{$tStore("vaultHealth.issuesCount", { count: items.length })}
		</span>
		<div class="lumina-health-toolbar__actions">
			<button
				type="button"
				class="lumina-health-btn"
				class:is-active={showSettings}
				onclick={() => (showSettings = !showSettings)}
			>
				<span class="lumina-health-btn-icon" use:icon={"settings"}></span>
				<span>{$tStore("vaultHealth.settingsToggleBtn")}</span>
			</button>
			<button
				type="button"
				class="mod-cta lumina-health-pro-btn"
				onclick={handleWeeklyReportToggle}
			>
				<span class="lumina-health-btn-icon" use:icon={"sparkles"}></span>
				<span>{$tStore("vaultHealth.proWeeklyReportBtn")}</span>
				{#if !$isProHealth}
					<span>🔒</span>
				{/if}
			</button>
		</div>
	</div>

	{#if showSettings}
		<HealthStaleSettingsSection {plugin} {vaultFolders} {onRescan} />
	{/if}

	{#if showReportPanel && $isProHealth}
		<HealthGardenerReportSection
			{plugin}
			{report}
			isProHealth={$isProHealth}
			{vaultFolders}
			bind:reportFolder
			onClose={() => (showReportPanel = false)}
		/>
	{/if}

	{#if items.length === 0}
		<div class="lumina-health-empty">
			<span class="lumina-health-empty__icon" use:icon={"check-circle"}></span>
			<p>{$tStore("vaultHealth.emptyCategory")}</p>
		</div>
	{:else}
		{#if inboxItems.length > 0}
			<HealthInboxMoveSection
				{plugin}
				isProHealth={$isProHealth}
				{vaultFolders}
				{inboxItems}
				{selectedInboxPaths}
				bind:inboxTargetFolder
				onToggleSelectAll={toggleSelectAllInbox}
				onClearSelection={() => (selectedInboxPaths = new Set())}
				{onRescan}
			/>
		{/if}

		<div class="lumina-health-list">
			{#each visibleItems as item (item.path)}
				{@const loadedLines = expandedTasks[item.path]}
				<article class="lumina-health-item">
					<div class="lumina-health-item__top">
						<div class="lumina-health-item__title-wrap">
							{#if item.isInboxNote}
								<input
									type="checkbox"
									class="lumina-health-checkbox"
									checked={selectedInboxPaths.has(item.path)}
									onchange={() => toggleInboxSelection(item.path)}
								/>
							{/if}
							<button
								type="button"
								class="lumina-health-title-btn"
								onclick={() => openNote(item.path)}
							>
								<strong>{item.basename}</strong>
								<span class="lumina-health-muted">{item.path}</span>
							</button>
						</div>

						<div class="lumina-health-badges">
							{#if item.isInboxNote}
								<span class="lumina-health-pill is-inbox">
									{$tStore("vaultHealth.inboxBadge")}
								</span>
							{/if}
							{#if item.pendingTaskCount > 0}
								<span class="lumina-health-pill">
									{$tStore("vaultHealth.tasksCountLabel", { count: item.pendingTaskCount })}
								</span>
							{/if}
							<span
								class="lumina-health-pill is-stale"
								title={$tStore("vaultHealth.staleDaysTooltip", { days: item.ageDays })}
							>
								{$tStore("vaultHealth.staleDaysLabel", { days: item.ageDays })}
							</span>
						</div>
					</div>

					{#if item.pendingTaskCount > 0}
						<div class="lumina-health-task-actions">
							<button
								type="button"
								class="lumina-health-btn"
								onclick={() => void toggleTaskDetails(item)}
							>
								<span class="lumina-health-btn-icon" use:icon={loadedLines ? "chevron-up" : "chevron-down"}></span>
								<span>{$tStore("vaultHealth.loadTasksBtn")}</span>
							</button>
						</div>

						{#if loadedLines && loadedLines.length > 0}
							<ul class="lumina-health-task-list">
								{#each loadedLines as taskLine (taskLine.line)}
									<li>
										<span class="lumina-health-task-line-num">L{taskLine.line}</span>
										<span>{taskLine.text}</span>
									</li>
								{/each}
							</ul>
						{/if}
					{/if}
				</article>
			{/each}
			{#if items.length > visibleItems.length}
				<div class="lumina-health-more-row">
					<button
						type="button"
						class="lumina-health-btn"
						onclick={() => (visibleCount += PAGE_SIZE)}
					>
						{$tStore("vaultHealth.showMoreBtn", {
							count: items.length - visibleItems.length,
						})}
					</button>
				</div>
			{/if}
		</div>
	{/if}
</div>

<style>
	.lumina-health-pane {
		flex: 1;
		overflow-y: auto;
		padding: 16px;
		display: flex;
		flex-direction: column;
		gap: 12px;
	}

	.lumina-health-toolbar {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		max-width: 960px;
		width: 100%;
		margin: 0 auto;
	}

	.lumina-health-toolbar__count {
		font-size: 12.5px;
		color: var(--text-muted);
		font-weight: 600;
	}

	.lumina-health-toolbar__actions {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px;
	}

	.lumina-health-btn.is-active {
		border-color: var(--interactive-accent);
		color: var(--text-normal);
		background: color-mix(in srgb, var(--interactive-accent) 12%, transparent);
	}

	.lumina-health-pro-btn {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		padding: 6px 12px;
		border-radius: 6px;
		font-size: 12px;
		cursor: pointer;
	}

	.lumina-health-list {
		display: flex;
		flex-direction: column;
		gap: 10px;
		max-width: 960px;
		width: 100%;
		margin: 0 auto;
	}

	.lumina-health-item {
		display: flex;
		flex-direction: column;
		gap: 8px;
		padding: 12px 14px;
		border-radius: 8px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-secondary);
	}

	.lumina-health-item__top {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
	}

	.lumina-health-item__title-wrap {
		display: flex;
		align-items: center;
		gap: 8px;
	}

	.lumina-health-checkbox {
		margin: 0;
		cursor: pointer;
	}

	.lumina-health-title-btn {
		display: flex;
		flex-direction: column;
		align-items: flex-start;
		gap: 2px;
		padding: 0;
		border: none;
		background: transparent;
		box-shadow: none;
		text-align: left;
		cursor: pointer;
		height: auto;
	}

	.lumina-health-title-btn:hover strong {
		color: var(--text-accent);
	}

	.lumina-health-muted {
		font-size: 11.5px;
		color: var(--text-muted);
	}

	.lumina-health-badges {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
	}

	.lumina-health-pill {
		padding: 2px 8px;
		border-radius: 999px;
		font-size: 11px;
		background: var(--background-primary);
		border: 1px solid var(--background-modifier-border);
		color: var(--text-muted);
	}

	.lumina-health-pill.is-inbox {
		color: var(--interactive-accent);
		font-weight: 700;
	}

	.lumina-health-pill.is-stale {
		color: var(--color-orange);
	}

	.lumina-health-task-actions {
		display: flex;
	}

	.lumina-health-btn {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		padding: 4px 10px;
		border-radius: 6px;
		font-size: 12px;
		cursor: pointer;
	}

	.lumina-health-btn-icon {
		display: inline-flex;
		align-items: center;
		width: 13px;
		height: 13px;
	}

	.lumina-health-btn-icon :global(svg) {
		width: 13px;
		height: 13px;
	}

	.lumina-health-task-list {
		margin: 0;
		padding-left: 16px;
		display: flex;
		flex-direction: column;
		gap: 4px;
		font-size: 12px;
	}

	.lumina-health-task-line-num {
		font-family: var(--font-monospace);
		font-size: 11px;
		color: var(--text-muted);
		margin-right: 6px;
	}

	.lumina-health-empty {
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: 8px;
		padding: 48px 20px;
		text-align: center;
		color: var(--text-muted);
	}

	.lumina-health-empty__icon {
		display: inline-flex;
		opacity: 0.6;
	}

	.lumina-health-empty__icon :global(svg) {
		width: 28px;
		height: 28px;
	}

	.lumina-health-more-row {
		display: flex;
		justify-content: center;
		padding-top: 4px;
	}
</style>

<script lang="ts">
	import { TFile } from "obsidian";
	import { untrack } from "svelte";
	import type LuminaPlugin from "../../../main";
	import { hasProFeature } from "../../../core/store/entitlementStore";
	import { activeProjectId } from "../../../core/store/projectStore";
	import { settingsStore } from "../../../core/store/settingsStore";
	import { tStore } from "../../../shared/locales/index";
	import {
		resolveVaultHealthPreferences,
		type StaleTaskFileItem,
	} from "../../../shared/types/health.types";
	import { icon } from "../../../shared/utils/iconAction";
	import { listVaultFolders } from "../../../shared/utils/vaultQueryUtils";
	import { openLinkTextSafely } from "../../../shared/utils/workspaceNavUtils";
	import { DEFAULT_INBOX_ARCHIVE_FOLDER } from "../fixers/gardenerReportService";
	import {
		loadStaleTaskLines,
		type LoadedStaleTaskLine,
	} from "../scanners/staleTaskScanner";
	import {
		clampStaleTaskDays,
		persistVaultHealthPreferences,
		pruneSelectedInboxPaths,
	} from "../staleTasksHelper";
	import HealthInboxMoveSection from "./HealthInboxMoveSection.svelte";
	import HealthStaleSettingsSection from "./HealthStaleSettingsSection.svelte";

	let {
		plugin,
		items,
		onRescan,
	}: {
		plugin: LuminaPlugin;
		items: StaleTaskFileItem[];
		onRescan?: (opts?: { waitForMetadata?: boolean }) => void;
	} = $props();

	const isProHealth = hasProFeature("vault-health");
	const PAGE_SIZE = 50;

	let subTab = $state<"tasks" | "inbox">("tasks");
	let expandedTasks = $state<Record<string, LoadedStaleTaskLine[]>>({});
	let visibleCount = $state(PAGE_SIZE);

	const taskItems = $derived(items.filter((item) => item.pendingTaskCount > 0));
	const inboxItems = $derived(items.filter((item) => item.isInboxNote));
	const activeItems = $derived(subTab === "tasks" ? taskItems : inboxItems);
	const visibleItems = $derived(activeItems.slice(0, visibleCount));

	$effect(() => {
		void items;
		void subTab;
		visibleCount = PAGE_SIZE;
	});

	let showInboxFolderSettings = $state(false);
	let localPrefsTick = $state(0);

	const healthPrefs = $derived.by(() => {
		void localPrefsTick;
		void $settingsStore?.vaultHealth;
		return resolveVaultHealthPreferences(
			plugin.settings?.vaultHealth ?? $settingsStore?.vaultHealth,
		);
	});
	let staleDaysDraft = $state<number>(
		untrack(() =>
			resolveVaultHealthPreferences(plugin.settings?.vaultHealth ?? $settingsStore?.vaultHealth)
				.staleTaskDays,
		),
	);

	// 외부 또는 타 뷰에서 staleTaskDays가 변경되면 툴바 입력 드래프트를 동기화합니다.
	$effect(() => {
		staleDaysDraft = healthPrefs.staleTaskDays;
	});

	/** 방치 기준 일수 변경을 저장하고 즉시 재스캔을 트리거합니다. */
	async function handleStaleDaysCommit(): Promise<void> {
		const nextDays = clampStaleTaskDays(staleDaysDraft, healthPrefs.staleTaskDays);
		if (nextDays === healthPrefs.staleTaskDays) {
			staleDaysDraft = nextDays;
			return;
		}
		const resolved = await persistVaultHealthPreferences(plugin, { staleTaskDays: nextDays });
		localPrefsTick++;
		staleDaysDraft = resolved.staleTaskDays;
		onRescan?.();
	}

	let selectedInboxPaths = $state<Set<string>>(new Set());
	let inboxTargetFolder = $state(DEFAULT_INBOX_ARCHIVE_FOLDER);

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
	<div class="lumina-health-subtabs">
		<button
			type="button"
			class="lumina-health-subtab"
			class:is-active={subTab === "tasks"}
			data-subtab="tasks"
			onclick={() => (subTab = "tasks")}
		>
			{$tStore("vaultHealth.staleSubTabTasks")} ({taskItems.length})
		</button>
		<button
			type="button"
			class="lumina-health-subtab"
			class:is-active={subTab === "inbox"}
			data-subtab="inbox"
			onclick={() => (subTab = "inbox")}
		>
			{$tStore("vaultHealth.staleSubTabInbox")} ({inboxItems.length})
		</button>
	</div>

	<div class="lumina-health-toolbar">
		<span class="lumina-health-toolbar__count">
			{$tStore("vaultHealth.issuesCount", { count: activeItems.length })}
		</span>
		<div class="lumina-health-toolbar__actions">
			<label
				class="lumina-health-inline-setting"
				title={$tStore("vaultHealth.staleDaysBaseHint")}
			>
				<span>{$tStore("vaultHealth.staleDaysSettingLabel")}</span>
				<input
					type="number"
					class="lumina-health-number-input"
					min={1}
					max={3650}
					bind:value={staleDaysDraft}
					onchange={() => void handleStaleDaysCommit()}
				/>
				<span>{$tStore("vaultHealth.staleDaysUnit")}</span>
			</label>

			{#if subTab === "inbox"}
				<button
					type="button"
					class="lumina-health-btn lumina-health-inbox-folders-toggle"
					class:is-active={showInboxFolderSettings}
					aria-expanded={showInboxFolderSettings}
					onclick={() => (showInboxFolderSettings = !showInboxFolderSettings)}
				>
					<span class="lumina-health-btn-icon" use:icon={"folder"}></span>
					<span>{$tStore("vaultHealth.inboxFoldersSettingLabel")}</span>
					{#if healthPrefs.inboxFolders.length > 0}
						<span class="lumina-health-count-badge">{healthPrefs.inboxFolders.length}</span>
					{/if}
				</button>
			{/if}
		</div>
	</div>

	{#if subTab === "inbox" && showInboxFolderSettings}
		<HealthStaleSettingsSection
			{plugin}
			{vaultFolders}
			onPrefsChanged={() => {
				localPrefsTick++;
			}}
			{onRescan}
		/>
	{/if}

	{#if activeItems.length === 0}
		<div class="lumina-health-empty">
			<span class="lumina-health-empty__icon" use:icon={"check-circle"}></span>
			<p>{$tStore("vaultHealth.emptyCategory")}</p>
		</div>
	{:else}
		{#if subTab === "inbox" && inboxItems.length > 0}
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
							{#if subTab === "inbox"}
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
							{#if subTab === "tasks" && item.isInboxNote}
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
			{#if activeItems.length > visibleItems.length}
				<div class="lumina-health-more-row">
					<button
						type="button"
						class="lumina-health-btn"
						onclick={() => (visibleCount += PAGE_SIZE)}
					>
						{$tStore("vaultHealth.showMoreBtn", {
							count: activeItems.length - visibleItems.length,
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

	.lumina-health-subtabs {
		display: flex;
		gap: 6px;
		max-width: 960px;
		width: 100%;
		margin: 0 auto;
	}

	.lumina-health-subtab {
		padding: 5px 12px;
		border-radius: 6px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-secondary);
		color: var(--text-muted);
		font-size: 12px;
		cursor: pointer;
	}

	.lumina-health-subtab.is-active {
		border-color: var(--interactive-accent);
		background: color-mix(in srgb, var(--interactive-accent) 16%, transparent);
		color: var(--text-normal);
		font-weight: 600;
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

	.lumina-health-inline-setting {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		font-size: 12px;
		color: var(--text-muted);
	}

	.lumina-health-number-input {
		width: 60px;
		padding: 3px 6px;
		font-size: 12px;
		border: 1px solid var(--background-modifier-border);
		border-radius: 4px;
		background: var(--background-primary);
		color: var(--text-normal);
	}

	.lumina-health-count-badge {
		font-size: 10px;
		padding: 1px 6px;
		border-radius: 999px;
		background: var(--interactive-accent);
		color: var(--text-on-accent);
		font-weight: 600;
		line-height: 1.3;
	}

	.lumina-health-btn.is-active {
		border-color: var(--interactive-accent);
		color: var(--text-normal);
		background: color-mix(in srgb, var(--interactive-accent) 12%, transparent);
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

	:global(body.is-mobile) .lumina-health-number-input {
		height: auto;
		min-height: 28px;
		padding-top: 3px;
		padding-bottom: 3px;
	}
</style>

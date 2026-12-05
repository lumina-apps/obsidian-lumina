<script lang="ts">
	import { Notice, TFile } from "obsidian";
	import type LuminaPlugin from "../../../main";
	import {
		createDefaultFolderMoveConfig,
		patchBatchState,
	} from "../../../core/store/batchStore";
	import { hasProFeature } from "../../../core/store/entitlementStore";
	import { activeProject } from "../../../core/store/projectStore";
	import { getParentFolder, sanitizeFolderPath } from "../../../core/vault/safeFileMover";
	import { activateMainView } from "../../../core/views/viewHelper";
	import { BATCH_STUDIO_VIEW_TYPE } from "../../../shared/constants/viewTypes";
	import { debugLogger } from "../../../shared/debugLogger";
	import { tStore } from "../../../shared/locales/index";
	import type { HealthScanReport, StaleTaskFileItem } from "../../../shared/types/health.types";
	import BatchDiffPreview from "../../../shared/ui/BatchDiffPreview.svelte";
	import BatchFolderSelect from "../../../shared/ui/BatchFolderSelect.svelte";
	import { normalizeError } from "../../../shared/utils/errorUtils";
	import { icon } from "../../../shared/utils/iconAction";
	import { formatLlmError } from "../../../shared/utils/llmErrorFormatter";
	import { requestProUpgrade } from "../../../shared/utils/proUpgradeModal";
	import { listVaultFolders } from "../../../shared/utils/vaultQueryUtils";
	import { openLinkTextSafely } from "../../../shared/utils/workspaceNavUtils";
	import {
		DEFAULT_GARDENER_REPORT_FOLDER,
		DEFAULT_INBOX_ARCHIVE_FOLDER,
		moveStaleInboxNotes,
		proposeWeeklyGardenerReport,
		saveWeeklyGardenerReport,
		type GardenerReportProposal,
	} from "../fixers/gardenerReportService";
	import {
		loadStaleTaskLines,
		type LoadedStaleTaskLine,
	} from "../scanners/staleTaskScanner";

	let {
		plugin,
		report,
		items,
		onRescan,
	}: {
		plugin: LuminaPlugin;
		report: HealthScanReport | null;
		items: StaleTaskFileItem[];
		onRescan?: () => void;
	} = $props();

	const isProHealth = hasProFeature("vault-health");

	let expandedTasks = $state<Record<string, LoadedStaleTaskLine[]>>({});

	// AI 주간 정원사 리포트 상태
	let showReportPanel = $state(false);
	let reportFolder = $state(DEFAULT_GARDENER_REPORT_FOLDER);
	let isGeneratingReport = $state(false);
	let isSavingReport = $state(false);
	let reportProposal = $state<GardenerReportProposal | null>(null);

	// 방치 인박스 일괄 이관 / 자동감시 규칙 상태
	let selectedInboxPaths = $state<Set<string>>(new Set());
	let inboxTargetFolder = $state(DEFAULT_INBOX_ARCHIVE_FOLDER);
	let isMovingInbox = $state(false);

	const inboxItems = $derived(items.filter((item) => item.isInboxNote));
	const vaultFolders = $derived.by(() => {
		void items;
		return listVaultFolders(plugin.app);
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

	async function handleGenerateReport(): Promise<void> {
		if (!$isProHealth || isGeneratingReport || isSavingReport) return;
		isGeneratingReport = true;
		reportProposal = null;
		try {
			reportProposal = await proposeWeeklyGardenerReport(plugin.app, plugin, {
				report,
				reportFolder,
				excludedPaths: $activeProject?.ragExcludedPaths ?? [],
			});
		} catch (err) {
			const msg = formatLlmError(err);
			debugLogger.logError("health", normalizeError(err, `Weekly gardener report failed: ${msg}`));
			new Notice(msg);
		} finally {
			isGeneratingReport = false;
		}
	}

	async function handleSaveReport(): Promise<void> {
		if (!reportProposal || isSavingReport) return;
		isSavingReport = true;
		try {
			const saved = await saveWeeklyGardenerReport(plugin.app, reportProposal, {
				excludedPaths: $activeProject?.ragExcludedPaths ?? [],
				actionLabel: $tStore("vaultHealth.historyGardenerReportAction", {
					path: reportProposal.targetPath,
				}),
			});
			new Notice(
				$tStore("vaultHealth.gardenerSavedNotice", {
					path: saved.savedPath,
				}),
			);
			showReportPanel = false;
			reportProposal = null;
			void openLinkTextSafely(plugin.app, saved.savedPath, "", false);
		} catch (err) {
			const msg = formatLlmError(err);
			debugLogger.logError("health", normalizeError(err, `Save gardener report failed: ${msg}`));
			new Notice(msg);
		} finally {
			isSavingReport = false;
		}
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

	async function handleMoveInboxNotes(): Promise<void> {
		if (!$isProHealth) {
			requestProUpgrade(plugin.app, {
				focusFeature: "vault-health",
				reasonMessage: $tStore("vaultHealth.proLockedReason"),
			});
			return;
		}
		if (selectedInboxPaths.size === 0 || isMovingInbox) return;
		isMovingInbox = true;
		try {
			const target = sanitizeFolderPath(inboxTargetFolder) || DEFAULT_INBOX_ARCHIVE_FOLDER;
			const res = await moveStaleInboxNotes(
				plugin.app,
				Array.from(selectedInboxPaths),
				target,
				{
					excludedPaths: $activeProject?.ragExcludedPaths ?? [],
					actionLabel: $tStore("vaultHealth.historyInboxMoveAction", {
						count: selectedInboxPaths.size,
						folder: target,
					}),
				},
			);
			if (res.movedCount > 0) {
				new Notice(
					$tStore("vaultHealth.inboxMovedNotice", {
						count: res.movedCount,
						folder: target,
					}),
				);
				selectedInboxPaths = new Set();
				onRescan?.();
			}
		} catch (err) {
			const msg = formatLlmError(err);
			debugLogger.logError("health", normalizeError(err, `Move stale inbox failed: ${msg}`));
			new Notice(msg);
		} finally {
			isMovingInbox = false;
		}
	}

	function handleCreateWatchRule(): void {
		if (!$isProHealth) {
			requestProUpgrade(plugin.app, {
				focusFeature: "vault-health",
				reasonMessage: $tStore("vaultHealth.proLockedReason"),
			});
			return;
		}
		const firstPath =
			Array.from(selectedInboxPaths)[0] ?? inboxItems[0]?.path ?? "";
		const sourceFolder = getParentFolder(firstPath) || "Inbox";
		const target = sanitizeFolderPath(inboxTargetFolder) || DEFAULT_INBOX_ARCHIVE_FOLDER;
		const moveAction = {
			...createDefaultFolderMoveConfig("fixed"),
			fixedTargetFolder: target,
		};

		patchBatchState({
			draftWatchRule: {
				name: `${sourceFolder} -> ${target}`,
				sourceFolder,
				tagFilter: "",
				minContentLength: 0,
				skipIfAlreadyHasTarget: false,
				recipes: [],
				moveAction,
			},
			activeMainTab: "watch",
		});
		void activateMainView(plugin.app.workspace, BATCH_STUDIO_VIEW_TYPE);
	}
</script>

<div class="lumina-health-pane">
	{#if items.length === 0}
		<div class="lumina-health-empty">
			<span class="lumina-health-empty__icon" use:icon={"check-circle"}></span>
			<p>{$tStore("vaultHealth.emptyCategory")}</p>
		</div>
	{:else}
		<div class="lumina-health-toolbar">
			<span class="lumina-health-toolbar__count">
				{$tStore("vaultHealth.issuesCount", { count: items.length })}
			</span>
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

		{#if showReportPanel && $isProHealth}
			<section class="lumina-health-action-box">
				<div class="lumina-health-action-controls">
					<div class="lumina-health-field">
						<span>{$tStore("vaultHealth.gardenerFolderLabel")}</span>
						<BatchFolderSelect
							folders={vaultFolders}
							value={reportFolder}
							placeholder={DEFAULT_GARDENER_REPORT_FOLDER}
							onChange={(val) => {
								reportFolder = val;
								if (reportProposal) {
									reportProposal = null;
								}
							}}
						/>
					</div>

					<button
						type="button"
						class="mod-cta lumina-health-btn"
						disabled={isGeneratingReport || isSavingReport}
						onclick={() => void handleGenerateReport()}
					>
						<span class="lumina-health-btn-icon" use:icon={"sparkles"}></span>
						<span>
							{isGeneratingReport
								? $tStore("vaultHealth.gardenerGenerating")
								: $tStore("vaultHealth.gardenerDraftBtn")}
						</span>
					</button>
				</div>

				{#if reportProposal}
					<div class="lumina-health-preview-wrap">
						<div class="lumina-health-muted">{reportProposal.targetPath}</div>
						<BatchDiffPreview lines={reportProposal.diffLines} maxLines={50} compact />
						<div class="lumina-health-action-footer">
							<button
								type="button"
								class="mod-cta lumina-health-btn"
								disabled={isSavingReport}
								onclick={() => void handleSaveReport()}
							>
								<span class="lumina-health-btn-icon" use:icon={"check"}></span>
								<span>{$tStore("vaultHealth.gardenerSaveBtn")}</span>
							</button>
							<button
								type="button"
								class="lumina-health-btn"
								disabled={isSavingReport}
								onclick={() => {
									reportProposal = null;
									showReportPanel = false;
								}}
							>
								<span>{$tStore("common.cancel")}</span>
							</button>
						</div>
					</div>
				{/if}
			</section>
		{/if}

		{#if inboxItems.length > 0}
			<section class="lumina-health-action-box">
				<div class="lumina-health-muted">{$tStore("vaultHealth.inboxSelectHint")}</div>
				<div class="lumina-health-action-controls">
					<div class="lumina-health-field">
						<span>{$tStore("vaultHealth.inboxMoveFolderLabel")}</span>
						<BatchFolderSelect
							folders={vaultFolders}
							value={inboxTargetFolder}
							placeholder={DEFAULT_INBOX_ARCHIVE_FOLDER}
							onChange={(val) => (inboxTargetFolder = val)}
						/>
					</div>

					<button
						type="button"
						class="mod-cta lumina-health-btn"
						disabled={isMovingInbox || ($isProHealth && selectedInboxPaths.size === 0)}
						onclick={() => void handleMoveInboxNotes()}
					>
						<span class="lumina-health-btn-icon" use:icon={"folder-input"}></span>
						<span>
							{$tStore("vaultHealth.inboxMoveBtn", { count: selectedInboxPaths.size })}
						</span>
						{#if !$isProHealth}
							<span>🔒</span>
						{/if}
					</button>

					<button
						type="button"
						class="lumina-health-btn"
						onclick={handleCreateWatchRule}
					>
						<span class="lumina-health-btn-icon" use:icon={"eye"}></span>
						<span>{$tStore("vaultHealth.inboxWatchRuleBtn")}</span>
						{#if !$isProHealth}
							<span>🔒</span>
						{/if}
					</button>
				</div>
			</section>
		{/if}

		<div class="lumina-health-list">
			{#each items as item (item.path)}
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
							<span class="lumina-health-pill is-stale">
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

	.lumina-health-pro-btn {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		padding: 6px 12px;
		border-radius: 6px;
		font-size: 12px;
		cursor: pointer;
	}

	.lumina-health-action-box {
		max-width: 960px;
		width: 100%;
		margin: 0 auto;
		padding: 12px 14px;
		border-radius: 8px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-secondary);
		display: flex;
		flex-direction: column;
		gap: 10px;
	}

	.lumina-health-action-controls {
		display: flex;
		flex-wrap: wrap;
		align-items: flex-end;
		gap: 10px;
	}

	.lumina-health-field {
		flex: 1 1 220px;
		display: flex;
		flex-direction: column;
		gap: 4px;
		font-size: 11.5px;
		color: var(--text-muted);
	}

	.lumina-health-preview-wrap {
		display: flex;
		flex-direction: column;
		gap: 8px;
	}

	.lumina-health-action-footer {
		display: flex;
		align-items: center;
		gap: 8px;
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
</style>

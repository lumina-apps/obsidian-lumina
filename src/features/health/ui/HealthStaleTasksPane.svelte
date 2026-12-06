<script lang="ts">
	import { Notice, TFile, normalizePath } from "obsidian";
	import { onDestroy, untrack } from "svelte";
	import type LuminaPlugin from "../../../main";
	import {
		createDefaultFolderMoveConfig,
		patchBatchState,
	} from "../../../core/store/batchStore";
	import { hasProFeature } from "../../../core/store/entitlementStore";
	import { activeProject, activeProjectId } from "../../../core/store/projectStore";
	import { syncSettingsStore } from "../../../core/store/settingsStore";
	import { getParentFolder, sanitizeFolderPath } from "../../../core/vault/safeFileMover";
	import { activateMainView } from "../../../core/views/viewHelper";
	import { BATCH_STUDIO_VIEW_TYPE } from "../../../shared/constants/viewTypes";
	import { debugLogger } from "../../../shared/debugLogger";
	import { tStore } from "../../../shared/locales/index";
	import {
		resolveVaultHealthPreferences,
		type HealthScanReport,
		type StaleTaskFileItem,
		type VaultHealthPreferences,
	} from "../../../shared/types/health.types";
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
	const PAGE_SIZE = 50;

	let expandedTasks = $state<Record<string, LoadedStaleTaskLine[]>>({});
	let visibleCount = $state(PAGE_SIZE);
	const visibleItems = $derived(items.slice(0, visibleCount));

	$effect(() => {
		void items;
		visibleCount = PAGE_SIZE;
	});

	// AI 주간 정원사 리포트 상태
	let showReportPanel = $state(false);
	let reportFolder = $state(DEFAULT_GARDENER_REPORT_FOLDER);
	let isGeneratingReport = $state(false);
	let isSavingReport = $state(false);
	let reportProposal = $state<GardenerReportProposal | null>(null);
	let reportAbortController: AbortController | null = null;
	let isDestroyed = false;
	let silentReportAbort = false;

	function cancelReportGeneration(silent = false): void {
		silentReportAbort = silent;
		reportAbortController?.abort();
	}

	onDestroy(() => {
		isDestroyed = true;
		cancelReportGeneration(true);
	});

	$effect(() => {
		if (!$isProHealth && (showReportPanel || reportProposal !== null)) {
			cancelReportGeneration(true);
			showReportPanel = false;
			reportProposal = null;
		}
	});

	// 방치 인박스 일괄 이관 / 자동감시 규칙 상태
	let selectedInboxPaths = $state<Set<string>>(new Set());
	let inboxTargetFolder = $state(DEFAULT_INBOX_ARCHIVE_FOLDER);
	let isMovingInbox = $state(false);

	// 볼트 건강검진(방치 일수·추가 인박스 폴더) 인라인 설정 상태
	let healthPrefs = $state<VaultHealthPreferences>(
		untrack(() => resolveVaultHealthPreferences(plugin.settings?.vaultHealth)),
	);
	let showSettings = $state(false);
	let staleDaysDraft = $state<number>(
		untrack(() => resolveVaultHealthPreferences(plugin.settings?.vaultHealth).staleTaskDays),
	);
	let inboxFolderInput = $state("");

	const inboxItems = $derived(items.filter((item) => item.isInboxNote));
	const vaultFolders = $derived.by(() => {
		void items;
		return listVaultFolders(plugin.app);
	});
	const availableInboxFolders = $derived.by(() => {
		const configured = new Set(healthPrefs.inboxFolders);
		return vaultFolders.filter((f) => !configured.has(f));
	});

	// 재스캔 등으로 목록에서 사라진 인박스 경로를 선택 집합에서 정리
	$effect(() => {
		const validPaths = new Set(inboxItems.map((item) => item.path));
		const currentSelected = untrack(() => selectedInboxPaths);
		if (currentSelected.size === 0) return;

		let changed = false;
		const next = new Set<string>();
		for (const p of currentSelected) {
			if (validPaths.has(p)) {
				next.add(p);
			} else {
				changed = true;
			}
		}
		if (changed) {
			selectedInboxPaths = next;
		}
	});

	// 프로젝트 전환 시 선택·펼침·리포트 상태 및 진행 중 요청 초기화
	let lastProjectId: string | null = null;
	$effect(() => {
		const nextPid = $activeProjectId ?? "";
		if (lastProjectId === null) {
			lastProjectId = nextPid;
			return;
		}
		if (nextPid === lastProjectId) return;
		lastProjectId = nextPid;
		cancelReportGeneration(true);
		selectedInboxPaths = new Set();
		expandedTasks = {};
		reportProposal = null;
		visibleCount = PAGE_SIZE;
	});

	/** 볼트 건강검진 설정을 저장하고 스토어 동기화 후 재스캔을 트리거합니다. */
	async function persistHealthPrefs(next: VaultHealthPreferences): Promise<void> {
		const resolved = resolveVaultHealthPreferences(next);
		healthPrefs = resolved;
		staleDaysDraft = resolved.staleTaskDays;
		if (plugin.settings) {
			plugin.settings.vaultHealth = { ...resolved };
			if (typeof plugin.saveSettings === "function") {
				try {
					await plugin.saveSettings();
					syncSettingsStore(plugin.settings);
				} catch (err) {
					debugLogger.logError(
						"health",
						normalizeError(err, "Vault health settings save failed"),
					);
				}
			}
		}
		onRescan?.();
	}

	function handleStaleDaysCommit(): void {
		const nextDays = Number.isFinite(staleDaysDraft)
			? Math.max(1, Math.min(3650, Math.floor(staleDaysDraft)))
			: healthPrefs.staleTaskDays;
		if (nextDays === healthPrefs.staleTaskDays) {
			staleDaysDraft = nextDays;
			return;
		}
		void persistHealthPrefs({ ...healthPrefs, staleTaskDays: nextDays });
	}

	function handleAddInboxFolder(raw?: string): void {
		const trimmed = (raw ?? inboxFolderInput)
			.trim()
			.replace(/\\/g, "/")
			.replace(/^\/+|\/+$/g, "");
		inboxFolderInput = "";
		if (!trimmed) return;
		const norm = normalizePath(trimmed);
		if (healthPrefs.inboxFolders.includes(norm)) return;
		void persistHealthPrefs({
			...healthPrefs,
			inboxFolders: [...healthPrefs.inboxFolders, norm],
		});
	}

	function handleRemoveInboxFolder(folder: string): void {
		void persistHealthPrefs({
			...healthPrefs,
			inboxFolders: healthPrefs.inboxFolders.filter((f) => f !== folder),
		});
	}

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
		if (showReportPanel) {
			cancelReportGeneration(true);
		}
		showReportPanel = !showReportPanel;
	}

	async function handleGenerateReport(): Promise<void> {
		if (!$isProHealth || isGeneratingReport || isSavingReport) return;

		cancelReportGeneration(true);
		const controller = new AbortController();
		reportAbortController = controller;
		silentReportAbort = false;
		isGeneratingReport = true;
		reportProposal = null;
		try {
			const nextProposal = await proposeWeeklyGardenerReport(plugin.app, plugin, {
				report,
				reportFolder,
				excludedPaths: $activeProject?.ragExcludedPaths ?? [],
				signal: controller.signal,
			});
			if (controller.signal.aborted || isDestroyed || !showReportPanel) {
				return;
			}
			reportProposal = nextProposal;
		} catch (err) {
			const isAbort =
				controller.signal.aborted ||
				((err instanceof DOMException || err instanceof Error) && err.name === "AbortError");
			if (isAbort) {
				if (!isDestroyed && !silentReportAbort) {
					new Notice($tStore("vaultHealth.llmRequestCancelled"));
				}
				return;
			}
			const msg = formatLlmError(err);
			debugLogger.logError("health", normalizeError(err, `Weekly gardener report failed: ${msg}`));
			new Notice(msg);
		} finally {
			if (reportAbortController === controller) {
				isGeneratingReport = false;
				reportAbortController = null;
			}
		}
	}

	async function handleSaveReport(): Promise<void> {
		if (!$isProHealth) {
			requestProUpgrade(plugin.app, {
				focusFeature: "vault-health",
				reasonMessage: $tStore("vaultHealth.proLockedReason"),
			});
			return;
		}
		if (!reportProposal || isSavingReport) return;
		isSavingReport = true;
		try {
			const saved = await saveWeeklyGardenerReport(plugin.app, reportProposal, {
				excludedPaths: $activeProject?.ragExcludedPaths ?? [],
				actionLabel: (savedPath) =>
					$tStore("vaultHealth.historyGardenerReportAction", {
						path: savedPath,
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
					actionLabel: (movedCount, folder) =>
						$tStore("vaultHealth.historyInboxMoveAction", {
							count: movedCount,
							folder,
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
			} else {
				new Notice(
					$tStore("vaultHealth.inboxAlreadyInFolderNotice", {
						folder: target,
					}),
				);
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
			{#if items.length > 0}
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
			{/if}
		</div>
	</div>

	{#if showSettings}
		<section class="lumina-health-action-box lumina-health-settings-box">
			<div class="lumina-health-settings-row">
				<label class="lumina-health-settings-field" title={$tStore("vaultHealth.staleDaysBaseHint")}>
					<span>{$tStore("vaultHealth.staleDaysSettingLabel")}</span>
					<div class="lumina-health-days-input-wrap">
						<input
							type="number"
							class="lumina-health-number-input"
							min={1}
							max={3650}
							bind:value={staleDaysDraft}
							onchange={handleStaleDaysCommit}
						/>
						<span class="lumina-health-muted">{$tStore("vaultHealth.staleDaysUnit")}</span>
						<span class="lumina-health-muted">· {$tStore("vaultHealth.staleDaysBaseHint")}</span>
					</div>
				</label>

				<div class="lumina-health-field">
					<span>{$tStore("vaultHealth.inboxFoldersSettingLabel")}</span>
					<div class="lumina-health-inline-add">
						<BatchFolderSelect
							folders={availableInboxFolders}
							value={inboxFolderInput}
							placeholder="Inbox"
							onChange={(val) => (inboxFolderInput = val)}
							onSelect={(selected) => handleAddInboxFolder(selected)}
							onEnter={() => handleAddInboxFolder()}
						/>
						{#if inboxFolderInput.trim()}
							<button
								type="button"
								class="lumina-health-btn"
								onclick={() => handleAddInboxFolder()}
							>
								{$tStore("vaultHealth.addFolderBtn")}
							</button>
						{/if}
					</div>
				</div>
			</div>

			{#if healthPrefs.inboxFolders.length > 0}
				<div class="lumina-health-chip-list">
					{#each healthPrefs.inboxFolders as folder (folder)}
						<span class="lumina-health-chip">
							<span>{folder}</span>
							<button
								type="button"
								class="lumina-health-chip__remove"
								onclick={() => handleRemoveInboxFolder(folder)}
								aria-label="Remove folder"
							>
								×
							</button>
						</span>
					{/each}
				</div>
			{/if}
			<div class="lumina-health-muted">{$tStore("vaultHealth.inboxFoldersAutoHint")}</div>
		</section>
	{/if}

	{#if items.length === 0}
		<div class="lumina-health-empty">
			<span class="lumina-health-empty__icon" use:icon={"check-circle"}></span>
			<p>{$tStore("vaultHealth.emptyCategory")}</p>
		</div>
	{:else}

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
								cancelReportGeneration(true);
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
					{#if isGeneratingReport}
						<button
							type="button"
							class="lumina-health-btn"
							onclick={() => cancelReportGeneration(false)}
						>
							{$tStore("common.cancel")}
						</button>
					{/if}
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

	.lumina-health-settings-row {
		display: flex;
		flex-wrap: wrap;
		align-items: flex-end;
		gap: 12px;
	}

	.lumina-health-settings-field {
		display: flex;
		flex-direction: column;
		gap: 4px;
		font-size: 11.5px;
		color: var(--text-muted);
	}

	.lumina-health-days-input-wrap {
		display: flex;
		align-items: center;
		gap: 6px;
	}

	.lumina-health-number-input {
		width: 78px;
		font-size: 12px;
	}

	.lumina-health-inline-add {
		display: flex;
		align-items: center;
		gap: 6px;
	}

	.lumina-health-inline-add :global(.lumina-folder-select) {
		flex: 1;
		min-width: 0;
	}

	.lumina-health-chip-list {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
	}

	.lumina-health-chip {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		padding: 2px 8px;
		border-radius: 999px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-primary);
		font-size: 11.5px;
	}

	.lumina-health-chip__remove {
		padding: 0 2px;
		border: none;
		background: transparent;
		color: var(--text-muted);
		cursor: pointer;
		font-size: 13px;
		line-height: 1;
		height: auto;
		box-shadow: none;
	}

	.lumina-health-chip__remove:hover {
		color: var(--text-normal);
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

	.lumina-health-more-row {
		display: flex;
		justify-content: center;
		padding-top: 4px;
	}
</style>

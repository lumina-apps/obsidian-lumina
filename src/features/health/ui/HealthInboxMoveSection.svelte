<script lang="ts">
	import { Notice } from "obsidian";
	import type LuminaPlugin from "../../../main";
	import { patchBatchState } from "../../../core/store/batchStore";
	import { activeProject } from "../../../core/store/projectStore";
	import { activateMainView } from "../../../core/views/viewHelper";
	import { sanitizeFolderPath } from "../../../core/vault/safeFileMover";
	import { BATCH_STUDIO_VIEW_TYPE } from "../../../shared/constants/viewTypes";
	import { debugLogger } from "../../../shared/debugLogger";
	import { tStore } from "../../../shared/locales/index";
	import type { StaleTaskFileItem } from "../../../shared/types/health.types";
	import BatchFolderSelect from "../../../shared/ui/BatchFolderSelect.svelte";
	import { normalizeError } from "../../../shared/utils/errorUtils";
	import { icon } from "../../../shared/utils/iconAction";
	import { formatLlmError } from "../../../shared/utils/llmErrorFormatter";
	import { requestProUpgrade } from "../../../shared/utils/proUpgradeModal";
	import {
		DEFAULT_INBOX_ARCHIVE_FOLDER,
		moveStaleInboxNotes,
	} from "../fixers/gardenerReportService";
	import { buildInboxWatchRuleDraft } from "../staleTasksHelper";

	let {
		plugin,
		isProHealth,
		vaultFolders,
		inboxItems,
		selectedInboxPaths,
		inboxTargetFolder = $bindable(),
		onToggleSelectAll,
		onClearSelection,
		onRescan,
	}: {
		plugin: LuminaPlugin;
		isProHealth: boolean;
		vaultFolders: string[];
		inboxItems: StaleTaskFileItem[];
		selectedInboxPaths: Set<string>;
		inboxTargetFolder: string;
		onToggleSelectAll?: () => void;
		onClearSelection: () => void;
		onRescan?: (opts?: { waitForMetadata?: boolean }) => void;
	} = $props();

	let isMovingInbox = $state(false);
	const allInboxSelected = $derived(
		inboxItems.length > 0 && inboxItems.every((item) => selectedInboxPaths.has(item.path)),
	);
	const someInboxSelected = $derived(
		selectedInboxPaths.size > 0 && !allInboxSelected,
	);

	async function handleMoveInboxNotes(): Promise<void> {
		if (!isProHealth) {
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
				onClearSelection();
				onRescan?.({ waitForMetadata: true });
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
		if (!isProHealth) {
			requestProUpgrade(plugin.app, {
				focusFeature: "vault-health",
				reasonMessage: $tStore("vaultHealth.proLockedReason"),
			});
			return;
		}
		patchBatchState({
			draftWatchRule: buildInboxWatchRuleDraft(
				selectedInboxPaths,
				inboxItems,
				inboxTargetFolder,
			),
			activeMainTab: "watch",
		});
		void activateMainView(plugin.app.workspace, BATCH_STUDIO_VIEW_TYPE);
	}
</script>

<section class="lumina-health-action-box">
	<div class="lumina-health-action-head">
		<div class="lumina-health-muted">{$tStore("vaultHealth.inboxSelectHint")}</div>
		{#if onToggleSelectAll && inboxItems.length > 0}
			<label class="lumina-health-select-all">
				<input
					type="checkbox"
					checked={allInboxSelected}
					indeterminate={someInboxSelected}
					onchange={() => onToggleSelectAll?.()}
				/>
				<span>
					{$tStore("vaultHealth.inboxSelectAllLabel", {
						selected: selectedInboxPaths.size,
						total: inboxItems.length,
					})}
				</span>
			</label>
		{/if}
	</div>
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
			disabled={isMovingInbox || (isProHealth && selectedInboxPaths.size === 0)}
			onclick={() => void handleMoveInboxNotes()}
		>
			<span class="lumina-health-btn-icon" use:icon={"folder-input"}></span>
			<span>
				{$tStore("vaultHealth.inboxMoveBtn", { count: selectedInboxPaths.size })}
			</span>
			{#if !isProHealth}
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
			{#if !isProHealth}
				<span>🔒</span>
			{/if}
		</button>
	</div>
</section>

<style>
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

	.lumina-health-action-head {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
	}

	.lumina-health-select-all {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		font-size: 12px;
		color: var(--text-normal);
		cursor: pointer;
	}

	.lumina-health-muted {
		font-size: 11.5px;
		color: var(--text-muted);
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

	.lumina-health-btn {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		padding: 4px 10px;
		border-radius: 6px;
		font-size: 12px;
		cursor: pointer;
	}

	.lumina-health-btn:disabled {
		opacity: 0.55;
		cursor: not-allowed;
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
</style>

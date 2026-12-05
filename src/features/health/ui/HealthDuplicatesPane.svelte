<script lang="ts">
	import { Notice, Platform } from "obsidian";
	import type LuminaPlugin from "../../../main";
	import { hasProFeature } from "../../../core/store/entitlementStore";
	import { activeProject } from "../../../core/store/projectStore";
	import { debugLogger } from "../../../shared/debugLogger";
	import { tStore } from "../../../shared/locales/index";
	import type { DuplicateNotePair } from "../../../shared/types/health.types";
	import BatchDiffPreview from "../../../shared/ui/BatchDiffPreview.svelte";
	import BatchFolderSelect from "../../../shared/ui/BatchFolderSelect.svelte";
	import { normalizeError } from "../../../shared/utils/errorUtils";
	import { icon } from "../../../shared/utils/iconAction";
	import { formatLlmError } from "../../../shared/utils/llmErrorFormatter";
	import { requestProUpgrade } from "../../../shared/utils/proUpgradeModal";
	import { listVaultFolders } from "../../../shared/utils/vaultQueryUtils";
	import { openLinkTextSafely } from "../../../shared/utils/workspaceNavUtils";
	import {
		DEFAULT_DUPLICATE_ARCHIVE_FOLDER,
		applyDuplicateMerge,
		proposeDuplicateMerge,
		type DuplicateMergeProposal,
	} from "../fixers/duplicateMergeFixer";

	let {
		plugin,
		ragAvailable,
		pairs,
		focusedPath = null,
		onRescan,
	}: {
		plugin: LuminaPlugin;
		ragAvailable: boolean;
		pairs: DuplicateNotePair[];
		focusedPath?: string | null;
		onRescan?: () => void;
	} = $props();

	const isProHealth = hasProFeature("vault-health");

	let activeMergePairId = $state<string | null>(null);
	let keepSide = $state<"A" | "B">("A");
	let archiveFolder = $state(DEFAULT_DUPLICATE_ARCHIVE_FOLDER);
	let isGenerating = $state(false);
	let isApplying = $state(false);
	let proposal = $state<DuplicateMergeProposal | null>(null);

	const vaultFolders = $derived.by(() => {
		void pairs;
		return listVaultFolders(plugin.app);
	});

	function openNote(path: string): void {
		void openLinkTextSafely(plugin.app, path, "", false);
	}

	async function openSideBySide(pair: DuplicateNotePair): Promise<void> {
		await openLinkTextSafely(plugin.app, pair.pathA, "", "tab");
		const splitTarget = Platform.isMobile && !Platform.isTablet ? "tab" : "split";
		await openLinkTextSafely(plugin.app, pair.pathB, "", splitTarget);
	}

	function handleOpenMergePanel(pair: DuplicateNotePair): void {
		if (!$isProHealth) {
			requestProUpgrade(plugin.app, {
				focusFeature: "vault-health",
				reasonMessage: $tStore("vaultHealth.proLockedReason"),
			});
			return;
		}
		if (activeMergePairId === pair.id) {
			activeMergePairId = null;
			proposal = null;
			return;
		}
		activeMergePairId = pair.id;
		keepSide = pair.sizeA >= pair.sizeB ? "A" : "B";
		proposal = null;
	}

	async function handleGenerateDraft(pair: DuplicateNotePair): Promise<void> {
		if (isGenerating || isApplying) return;
		isGenerating = true;
		proposal = null;
		try {
			proposal = await proposeDuplicateMerge(plugin.app, plugin, pair, {
				keepSide,
				archiveFolder,
			});
		} catch (err) {
			const msg = formatLlmError(err);
			debugLogger.logError("health", normalizeError(err, `Duplicate merge draft failed: ${msg}`));
			new Notice(msg);
		} finally {
			isGenerating = false;
		}
	}

	async function handleApplyMerge(pair: DuplicateNotePair): Promise<void> {
		if (!proposal || proposal.pairId !== pair.id || isApplying) return;
		isApplying = true;
		try {
			const keepName = keepSide === "A" ? pair.basenameA : pair.basenameB;
			const archiveName = keepSide === "A" ? pair.basenameB : pair.basenameA;
			const res = await applyDuplicateMerge(plugin.app, proposal, {
				excludedPaths: $activeProject?.ragExcludedPaths ?? [],
				actionLabel: $tStore("vaultHealth.historyMergeAction", {
					keep: keepName,
					archive: archiveName,
				}),
			});
			new Notice(
				$tStore("vaultHealth.mergeAppliedNotice", {
					path: res.keepPath,
					backlinks: res.migratedBacklinks,
				}),
			);
			activeMergePairId = null;
			proposal = null;
			onRescan?.();
		} catch (err) {
			const msg = formatLlmError(err);
			debugLogger.logError("health", normalizeError(err, `Apply duplicate merge failed: ${msg}`));
			new Notice(msg);
		} finally {
			isApplying = false;
		}
	}
</script>

<div class="lumina-health-pane">
	{#if !ragAvailable}
		<div class="lumina-health-empty">
			<span class="lumina-health-empty__icon" use:icon={"sparkles"}></span>
			<p>{$tStore("vaultHealth.ragDisabledHint")}</p>
		</div>
	{:else if pairs.length === 0}
		<div class="lumina-health-empty">
			<span class="lumina-health-empty__icon" use:icon={"check-circle"}></span>
			<p>{$tStore("vaultHealth.emptyCategory")}</p>
		</div>
	{:else}
		<div class="lumina-health-list">
			{#each pairs as pair (pair.id)}
				{@const isFocused = focusedPath !== null && (pair.pathA === focusedPath || pair.pathB === focusedPath)}
				{@const isMergeOpen = activeMergePairId === pair.id}
				<article class="lumina-health-item" class:is-focused={isFocused}>
					<div class="lumina-health-item__top">
						<span class="lumina-health-sim-badge">
							{$tStore("vaultHealth.similarityLabel", {
								pct: Math.round(pair.similarity * 100),
							})}
						</span>
						<div class="lumina-health-item__actions">
							<button
								type="button"
								class="lumina-health-btn"
								onclick={() => void openSideBySide(pair)}
							>
								<span class="lumina-health-btn-icon" use:icon={"columns-2"}></span>
								<span>{$tStore("vaultHealth.openSideBySideBtn")}</span>
							</button>
							<button
								type="button"
								class="lumina-health-btn is-pro-action"
								onclick={() => handleOpenMergePanel(pair)}
							>
								<span class="lumina-health-btn-icon" use:icon={"git-merge"}></span>
								<span>{$tStore("vaultHealth.proMergeBtn")}</span>
								{#if !$isProHealth}
									<span>🔒</span>
								{/if}
							</button>
						</div>
					</div>

					<div class="lumina-health-dup-pair">
						<button
							type="button"
							class="lumina-health-note-link"
							onclick={() => openNote(pair.pathA)}
						>
							<strong>{pair.basenameA}</strong>
							<span class="lumina-health-note-path">{pair.pathA}</span>
						</button>
						<span class="lumina-health-dup-vs">↔</span>
						<button
							type="button"
							class="lumina-health-note-link"
							onclick={() => openNote(pair.pathB)}
						>
							<strong>{pair.basenameB}</strong>
							<span class="lumina-health-note-path">{pair.pathB}</span>
						</button>
					</div>

					{#if isMergeOpen}
						<div class="lumina-health-merge-box">
							<div class="lumina-health-merge-controls">
								<label class="lumina-health-merge-field">
									<span>{$tStore("vaultHealth.mergeKeepLabel")}</span>
									<select
										class="lumina-health-select"
										bind:value={keepSide}
										onchange={() => (proposal = null)}
									>
										<option value="A">{pair.basenameA} ({pair.pathA})</option>
										<option value="B">{pair.basenameB} ({pair.pathB})</option>
									</select>
								</label>

								<div class="lumina-health-merge-field">
									<span>{$tStore("vaultHealth.mergeArchiveFolderLabel")}</span>
									<BatchFolderSelect
										folders={vaultFolders}
										value={archiveFolder}
										placeholder={DEFAULT_DUPLICATE_ARCHIVE_FOLDER}
										onChange={(val) => {
											archiveFolder = val;
											if (proposal) {
												proposal = { ...proposal, archiveFolder: val };
											}
										}}
									/>
								</div>

								<button
									type="button"
									class="mod-cta lumina-health-btn"
									disabled={isGenerating || isApplying}
									onclick={() => void handleGenerateDraft(pair)}
								>
									<span class="lumina-health-btn-icon" use:icon={"sparkles"}></span>
									<span>
										{isGenerating
											? $tStore("vaultHealth.mergeGenerating")
											: $tStore("vaultHealth.mergeDraftBtn")}
									</span>
								</button>
							</div>

							{#if proposal && proposal.pairId === pair.id}
								<div class="lumina-health-merge-preview">
									{#if proposal.backlinkPaths.length > 0}
										<div class="lumina-health-backlink-hint">
											{$tStore("vaultHealth.mergeBacklinksNotice", {
												count: proposal.backlinkPaths.length,
											})}
										</div>
									{/if}
									<BatchDiffPreview lines={proposal.diffLines} onlyChanged maxLines={40} compact />
									<div class="lumina-health-merge-footer">
										<button
											type="button"
											class="mod-cta lumina-health-btn"
											disabled={isApplying}
											onclick={() => void handleApplyMerge(pair)}
										>
											<span class="lumina-health-btn-icon" use:icon={"check"}></span>
											<span>{$tStore("vaultHealth.mergeApplyBtn")}</span>
										</button>
										<button
											type="button"
											class="lumina-health-btn"
											disabled={isApplying}
											onclick={() => {
												activeMergePairId = null;
												proposal = null;
											}}
										>
											{$tStore("common.cancel")}
										</button>
									</div>
								</div>
							{/if}
						</div>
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
	}

	.lumina-health-list {
		display: flex;
		flex-direction: column;
		gap: 10px;
		max-width: 960px;
		margin: 0 auto;
	}

	.lumina-health-item {
		display: flex;
		flex-direction: column;
		gap: 10px;
		padding: 12px 14px;
		border-radius: 8px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-secondary);
	}

	.lumina-health-item.is-focused {
		border-color: var(--interactive-accent);
		box-shadow: 0 0 0 1px var(--interactive-accent);
	}

	.lumina-health-item__top {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
	}

	.lumina-health-sim-badge {
		padding: 2px 8px;
		border-radius: 999px;
		font-size: 11px;
		font-weight: 700;
		background: color-mix(in srgb, var(--color-orange) 16%, transparent);
		color: var(--color-orange);
	}

	.lumina-health-item__actions {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
	}

	.lumina-health-btn {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		padding: 5px 10px;
		border-radius: 6px;
		font-size: 12px;
		cursor: pointer;
	}

	.lumina-health-btn.is-pro-action {
		border-color: color-mix(in srgb, var(--interactive-accent) 45%, transparent);
		color: var(--interactive-accent);
	}

	.lumina-health-btn-icon {
		display: inline-flex;
		align-items: center;
		width: 14px;
		height: 14px;
	}

	.lumina-health-btn-icon :global(svg) {
		width: 14px;
		height: 14px;
	}

	.lumina-health-dup-pair {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px;
	}

	.lumina-health-note-link {
		flex: 1 1 220px;
		display: flex;
		flex-direction: column;
		align-items: flex-start;
		gap: 2px;
		padding: 8px 10px;
		border-radius: 6px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-primary);
		text-align: left;
		cursor: pointer;
		height: auto;
	}

	.lumina-health-note-link:hover {
		border-color: var(--interactive-accent);
	}

	.lumina-health-note-path {
		font-size: 11px;
		color: var(--text-muted);
		word-break: break-all;
	}

	.lumina-health-dup-vs {
		color: var(--text-muted);
		font-weight: 700;
	}

	.lumina-health-merge-box {
		border-top: 1px solid var(--background-modifier-border);
		padding-top: 10px;
		display: flex;
		flex-direction: column;
		gap: 10px;
	}

	.lumina-health-merge-controls {
		display: flex;
		flex-wrap: wrap;
		align-items: flex-end;
		gap: 10px;
	}

	.lumina-health-merge-field {
		flex: 1 1 200px;
		display: flex;
		flex-direction: column;
		gap: 4px;
		font-size: 11.5px;
		color: var(--text-muted);
	}

	.lumina-health-select {
		width: 100%;
		font-size: 12px;
	}

	.lumina-health-merge-preview {
		display: flex;
		flex-direction: column;
		gap: 8px;
	}

	.lumina-health-backlink-hint {
		font-size: 12px;
		color: var(--text-accent);
	}

	.lumina-health-merge-footer {
		display: flex;
		gap: 8px;
		align-items: center;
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

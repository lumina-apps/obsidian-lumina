<script lang="ts">
	import { Notice, Platform } from "obsidian";
	import { onDestroy, tick } from "svelte";
	import type LuminaPlugin from "../../../main";
	import { hasProFeature } from "../../../core/store/entitlementStore";
	import { patchHealthState } from "../../../core/store/healthStore";
	import { activeProject, activeProjectId } from "../../../core/store/projectStore";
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
		recommendKeepSide,
		type DuplicateCleanupMode,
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
	let cleanupMode = $state<DuplicateCleanupMode>("archive");
	let preserveContextAlias = $state(false);
	let showFullDiff = $state(false);
	let isGenerating = $state(false);
	let isApplying = $state(false);
	let proposal = $state<DuplicateMergeProposal | null>(null);
	let paneEl = $state<HTMLDivElement | null>(null);
	let lastScrolledFocusKey = "";
	let draftAbortController: AbortController | null = null;
	let isDestroyed = false;
	let silentAbort = false;

	function cancelDraftGeneration(silent = false): void {
		silentAbort = silent;
		draftAbortController?.abort();
	}

	onDestroy(() => {
		isDestroyed = true;
		cancelDraftGeneration(true);
	});

	let lastProjectId: string | null = null;

	function resetMergeState(): void {
		cancelDraftGeneration(true);
		activeMergePairId = null;
		proposal = null;
		showFullDiff = false;
	}

	$effect(() => {
		const nextPid = $activeProjectId ?? "";
		if (lastProjectId === null) {
			lastProjectId = nextPid;
			return;
		}
		if (nextPid === lastProjectId) return;
		lastProjectId = nextPid;
		resetMergeState();
	});

	$effect(() => {
		const pairIds = new Set(pairs.map((p) => p.id));
		if (activeMergePairId !== null && !pairIds.has(activeMergePairId)) {
			resetMergeState();
		}
	});

	$effect(() => {
		if (!$isProHealth && (activeMergePairId !== null || proposal !== null)) {
			resetMergeState();
		}
	});

	$effect(() => {
		if (!focusedPath || pairs.length === 0) {
			lastScrolledFocusKey = "";
			return;
		}
		const matchedPair = pairs.find(
			(p) => p.pathA === focusedPath || p.pathB === focusedPath,
		);
		if (!matchedPair) return;
		const focusKey = `${focusedPath}::${matchedPair.id}`;
		if (focusKey === lastScrolledFocusKey) return;
		lastScrolledFocusKey = focusKey;
		void tick().then(() => {
			const targetEl = paneEl?.querySelector<HTMLElement>('[data-focused="true"]');
			if (targetEl && typeof targetEl.scrollIntoView === "function") {
				targetEl.scrollIntoView({ behavior: "smooth", block: "center" });
			}
		});
	});

	const vaultFolders = $derived.by(() => {
		void pairs;
		return listVaultFolders(plugin.app);
	});

	const recommendationsByPairId = $derived.by(() => {
		const map = new Map<string, ReturnType<typeof recommendKeepSide>>();
		for (const p of pairs) {
			map.set(p.id, recommendKeepSide(plugin.app, p));
		}
		return map;
	});

	/** 비정상(NaN/Infinity) 유사도가 전달되더라도 UI에 NaN%가 노출되지 않도록 0~100 정수로 정규화합니다. */
	function formatSimilarityPct(similarity: number): number {
		if (typeof similarity !== "number" || !Number.isFinite(similarity)) return 0;
		return Math.round(Math.min(1, Math.max(0, similarity)) * 100);
	}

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
		if (isApplying) return;
		if (activeMergePairId === pair.id) {
			resetMergeState();
			return;
		}
		cancelDraftGeneration(true);
		activeMergePairId = pair.id;
		const rec = recommendationsByPairId.get(pair.id) ?? recommendKeepSide(plugin.app, pair);
		keepSide = rec.recommendedSide;
		cleanupMode = "archive";
		preserveContextAlias = false;
		showFullDiff = false;
		proposal = null;
	}

	function handleSwapKeepSide(): void {
		cancelDraftGeneration(true);
		keepSide = keepSide === "A" ? "B" : "A";
		proposal = null;
		showFullDiff = false;
	}

	async function handleGenerateDraft(pair: DuplicateNotePair): Promise<void> {
		if (!$isProHealth) {
			requestProUpgrade(plugin.app, {
				focusFeature: "vault-health",
				reasonMessage: $tStore("vaultHealth.proLockedReason"),
			});
			return;
		}
		if (isGenerating || isApplying) return;

		cancelDraftGeneration(true);
		const controller = new AbortController();
		draftAbortController = controller;
		silentAbort = false;
		isGenerating = true;
		proposal = null;
		showFullDiff = false;
		try {
			const nextProposal = await proposeDuplicateMerge(plugin.app, plugin, pair, {
				keepSide,
				archiveFolder,
				cleanupMode,
				preserveContextAlias,
				signal: controller.signal,
			});
			if (controller.signal.aborted || isDestroyed || activeMergePairId !== pair.id) {
				return;
			}
			proposal = nextProposal;
		} catch (err) {
			const isAbort =
				controller.signal.aborted ||
				((err instanceof DOMException || err instanceof Error) && err.name === "AbortError");
			if (isAbort) {
				if (!isDestroyed && !silentAbort) {
					new Notice($tStore("vaultHealth.llmRequestCancelled"));
				}
				return;
			}
			const msg = formatLlmError(err);
			debugLogger.logError("health", normalizeError(err, `Duplicate merge draft failed: ${msg}`));
			new Notice(msg);
		} finally {
			if (draftAbortController === controller) {
				isGenerating = false;
				draftAbortController = null;
			}
		}
	}

	async function handleApplyMerge(pair: DuplicateNotePair): Promise<void> {
		if (!$isProHealth) {
			requestProUpgrade(plugin.app, {
				focusFeature: "vault-health",
				reasonMessage: $tStore("vaultHealth.proLockedReason"),
			});
			return;
		}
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
					backlinks: proposal.backlinkPaths.length,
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
			showFullDiff = false;
			if (focusedPath !== null) {
				patchHealthState({ focusedDuplicatePath: null });
			}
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

<div class="lumina-health-pane" bind:this={paneEl}>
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
				{@const rec = recommendationsByPairId.get(pair.id)}
				<article
					class="lumina-health-item"
					class:is-focused={isFocused}
					data-focused={isFocused ? "true" : undefined}
				>
					<div class="lumina-health-item__top">
						<span class="lumina-health-sim-badge">
							{$tStore("vaultHealth.similarityLabel", {
								pct: formatSimilarityPct(pair.similarity),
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
								disabled={isApplying}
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
							<span class="lumina-health-note-head">
								<strong>{pair.basenameA}</strong>
								{#if isMergeOpen && $isProHealth}
									<span
										class="lumina-health-role-badge"
										class:is-keep={keepSide === "A"}
										class:is-absorb={keepSide !== "A"}
										data-merge-role={keepSide === "A" ? "keep" : "absorb"}
									>
										{keepSide === "A"
											? $tStore("vaultHealth.mergeKeepBadge")
											: $tStore("vaultHealth.mergeAbsorbBadge")}
									</span>
								{/if}
								{#if rec?.recommendedSide === "A"}
									<span class="lumina-health-rec-badge">{$tStore("vaultHealth.mergeRecommendedBadge")}</span>
								{/if}
							</span>
							<span class="lumina-health-note-path">{pair.pathA}</span>
							{#if rec}
								<span class="lumina-health-note-meta">
									{$tStore("vaultHealth.mergeBacklinkCount", { count: rec.metricsA.backlinks })} · {Math.max(1, Math.round(pair.sizeA / 100) / 10)} KB
								</span>
							{/if}
						</button>
						<span class="lumina-health-dup-vs">↔</span>
						<button
							type="button"
							class="lumina-health-note-link"
							onclick={() => openNote(pair.pathB)}
						>
							<span class="lumina-health-note-head">
								<strong>{pair.basenameB}</strong>
								{#if isMergeOpen && $isProHealth}
									<span
										class="lumina-health-role-badge"
										class:is-keep={keepSide === "B"}
										class:is-absorb={keepSide !== "B"}
										data-merge-role={keepSide === "B" ? "keep" : "absorb"}
									>
										{keepSide === "B"
											? $tStore("vaultHealth.mergeKeepBadge")
											: $tStore("vaultHealth.mergeAbsorbBadge")}
									</span>
								{/if}
								{#if rec?.recommendedSide === "B"}
									<span class="lumina-health-rec-badge">{$tStore("vaultHealth.mergeRecommendedBadge")}</span>
								{/if}
							</span>
							<span class="lumina-health-note-path">{pair.pathB}</span>
							{#if rec}
								<span class="lumina-health-note-meta">
									{$tStore("vaultHealth.mergeBacklinkCount", { count: rec.metricsB.backlinks })} · {Math.max(1, Math.round(pair.sizeB / 100) / 10)} KB
								</span>
							{/if}
						</button>
					</div>

					{#if isMergeOpen && $isProHealth}
						<div class="lumina-health-merge-box">
							<div class="lumina-health-merge-controls">
								<label class="lumina-health-merge-field">
									<span>{$tStore("vaultHealth.mergeKeepLabel")}</span>
									<div class="lumina-health-keep-row">
										<select
											class="lumina-health-select"
											disabled={isGenerating || isApplying}
											bind:value={keepSide}
											onchange={() => {
												cancelDraftGeneration(true);
												proposal = null;
												showFullDiff = false;
											}}
										>
											<option value="A">{pair.basenameA} ({pair.pathA})</option>
											<option value="B">{pair.basenameB} ({pair.pathB})</option>
										</select>
										<button
											type="button"
											class="lumina-health-btn"
											disabled={isGenerating || isApplying}
											onclick={handleSwapKeepSide}
											title={$tStore("vaultHealth.mergeSwapBtn")}
										>
											<span class="lumina-health-btn-icon" use:icon={"arrow-left-right"}></span>
											<span>{$tStore("vaultHealth.mergeSwapBtn")}</span>
										</button>
									</div>
								</label>

								<label class="lumina-health-merge-field">
									<span>{$tStore("vaultHealth.mergeCleanupModeLabel")}</span>
									<select
										class="lumina-health-select"
										disabled={isGenerating || isApplying}
										bind:value={cleanupMode}
										onchange={() => {
											if (proposal) {
												proposal = { ...proposal, cleanupMode };
											}
										}}
									>
										<option value="archive">{$tStore("vaultHealth.mergeCleanupArchive")}</option>
										<option value="trash">{$tStore("vaultHealth.mergeCleanupTrash")}</option>
									</select>
								</label>

								{#if cleanupMode === "archive"}
									<div class="lumina-health-merge-field">
										<span>{$tStore("vaultHealth.mergeArchiveFolderLabel")}</span>
										<BatchFolderSelect
											folders={vaultFolders}
											value={archiveFolder}
											disabled={isGenerating || isApplying}
											placeholder={DEFAULT_DUPLICATE_ARCHIVE_FOLDER}
											onChange={(val) => {
												archiveFolder = val;
												if (proposal) {
													proposal = { ...proposal, archiveFolder: val };
												}
											}}
										/>
									</div>
								{/if}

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
								{#if isGenerating}
									<button
										type="button"
										class="lumina-health-btn"
										onclick={() => cancelDraftGeneration(false)}
									>
										{$tStore("common.cancel")}
									</button>
								{/if}
							</div>

							<div class="lumina-health-merge-options">
								<label class="lumina-health-checkbox-label">
									<input
										type="checkbox"
										disabled={isGenerating || isApplying}
										bind:checked={preserveContextAlias}
										onchange={() => {
											cancelDraftGeneration(true);
											proposal = null;
											showFullDiff = false;
										}}
									/>
									<span>{$tStore("vaultHealth.mergePreserveAliasLabel")}</span>
								</label>
								{#if cleanupMode === "trash"}
									<div class="lumina-health-trash-warning">
										{$tStore("vaultHealth.mergeTrashWarning")}
									</div>
								{/if}
							</div>

							{#if proposal && proposal.pairId === pair.id}
								{@const changedLineCount = proposal.diffLines.filter((l) => l.type !== "same").length}
								<div class="lumina-health-merge-preview">
									{#if proposal.backlinkPaths.length > 0}
										<div class="lumina-health-backlink-hint">
											{$tStore("vaultHealth.mergeBacklinksNotice", {
												count: proposal.backlinkPaths.length,
											})}
										</div>
									{/if}
									{#if proposal.affectedBacklinks && proposal.affectedBacklinks.length > 0}
										<div class="lumina-health-affected-list">
											<div class="lumina-health-affected-title">
												{$tStore("vaultHealth.mergeAffectedFilesTitle", {
													count: proposal.affectedBacklinks.length,
												})}
											</div>
											{#each proposal.affectedBacklinks as item (item.path)}
												<div class="lumina-health-affected-item">
													<span class="lumina-health-affected-path">
														{item.path}
														{#if item.isCanvas}
															<span class="lumina-health-mini-tag">canvas</span>
														{/if}
														({item.replacedCount})
													</span>
													{#if item.hasEmbed}
														<span class="lumina-health-warn-badge">
															{$tStore("vaultHealth.mergeEmbedWarningBadge")}
														</span>
													{/if}
													{#if item.lostSubpaths.length > 0}
														<span class="lumina-health-warn-badge">
															{$tStore("vaultHealth.mergeLostSubpathWarningBadge", {
																subpaths: item.lostSubpaths.join(", "),
															})}
														</span>
													{/if}
													{#if item.staleCacheSkipped}
														<span class="lumina-health-warn-badge">
															{$tStore("vaultHealth.mergeStaleCacheWarningBadge")}
														</span>
													{/if}
												</div>
											{/each}
										</div>
									{/if}
									<BatchDiffPreview
										lines={proposal.diffLines}
										onlyChanged
										maxLines={showFullDiff ? undefined : 40}
										compact
									/>
									{#if changedLineCount > 40}
										<div>
											<button
												type="button"
												class="lumina-health-btn"
												onclick={() => (showFullDiff = !showFullDiff)}
											>
												{showFullDiff
													? $tStore("vaultHealth.mergeCollapseDiffBtn")
													: $tStore("vaultHealth.mergeShowAllDiffBtn", { count: changedLineCount })}
											</button>
										</div>
									{/if}
									<div class="lumina-health-merge-footer">
										<button
											type="button"
											class="mod-cta lumina-health-btn"
											disabled={isApplying}
											onclick={() => void handleApplyMerge(pair)}
										>
											<span class="lumina-health-btn-icon" use:icon={"check"}></span>
											<span>
												{cleanupMode === "trash"
													? $tStore("vaultHealth.mergeApplyTrashBtn")
													: $tStore("vaultHealth.mergeApplyBtn")}
											</span>
										</button>
										<button
											type="button"
											class="lumina-health-btn"
											disabled={isApplying}
											onclick={() => {
												activeMergePairId = null;
												proposal = null;
												showFullDiff = false;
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

	.lumina-health-note-head {
		display: flex;
		align-items: center;
		gap: 6px;
		flex-wrap: wrap;
	}

	.lumina-health-rec-badge {
		padding: 1px 6px;
		border-radius: 999px;
		font-size: 10px;
		font-weight: 700;
		background: color-mix(in srgb, var(--color-green) 16%, transparent);
		color: var(--color-green);
	}

	.lumina-health-role-badge {
		padding: 1px 6px;
		border-radius: 999px;
		font-size: 10px;
		font-weight: 700;
	}

	.lumina-health-role-badge.is-keep {
		background: color-mix(in srgb, var(--interactive-accent) 18%, transparent);
		color: var(--interactive-accent);
	}

	.lumina-health-role-badge.is-absorb {
		background: color-mix(in srgb, var(--color-orange) 16%, transparent);
		color: var(--color-orange);
	}

	.lumina-health-note-meta {
		font-size: 11px;
		color: var(--text-muted);
	}

	.lumina-health-keep-row {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
		align-items: center;
	}

	.lumina-health-keep-row .lumina-health-select {
		flex: 1 1 160px;
		width: auto;
	}

	.lumina-health-merge-options {
		display: flex;
		flex-direction: column;
		gap: 6px;
	}

	.lumina-health-checkbox-label {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		font-size: 12px;
		color: var(--text-normal);
		cursor: pointer;
	}

	.lumina-health-trash-warning {
		font-size: 11.5px;
		color: var(--text-warning);
		padding: 6px 8px;
		border-radius: 6px;
		background: color-mix(in srgb, var(--color-orange) 12%, transparent);
	}

	.lumina-health-affected-list {
		display: flex;
		flex-direction: column;
		gap: 4px;
		padding: 8px 10px;
		border-radius: 6px;
		background: var(--background-primary);
		border: 1px solid var(--background-modifier-border);
	}

	.lumina-health-affected-title {
		font-size: 11.5px;
		font-weight: 600;
		color: var(--text-muted);
	}

	.lumina-health-affected-item {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px;
		font-size: 11.5px;
	}

	.lumina-health-affected-path {
		word-break: break-all;
	}

	.lumina-health-mini-tag {
		padding: 0 5px;
		border-radius: 4px;
		font-size: 10px;
		background: var(--background-modifier-hover);
		color: var(--text-muted);
	}

	.lumina-health-warn-badge {
		padding: 1px 6px;
		border-radius: 4px;
		font-size: 10.5px;
		background: color-mix(in srgb, var(--color-orange) 16%, transparent);
		color: var(--color-orange);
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

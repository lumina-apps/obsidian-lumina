<script lang="ts">
	import { Notice, type TFile } from "obsidian";
	import type LuminaPlugin from "../../../main";
	import {
		batchQueueCounts,
		batchStore,
		createDefaultFolderMoveConfig,
		patchBatchState,
		setBatchScopeConfig,
	} from "../../../core/store/batchStore";
	import {
		FREE_MAX_BATCH_FILES,
		hasProFeature,
	} from "../../../core/store/entitlementStore";
	import { tStore } from "../../../shared/locales/index";
	import type {
		BatchDiffLine,
		BatchRecipeId,
	} from "../../../shared/types/batch.types";
	import type {
		FolderMoveConfig,
		WatchContentRecipeId,
	} from "../../../shared/types/batchWatch.types";
	import { icon } from "../../../shared/utils/iconAction";
	import { requestProUpgrade } from "../../../shared/utils/proUpgradeModal";
	import type { BatchStudioController } from "../batchController";
	import { sanitizeFolderPath } from "../watch/folderMover";
	import BatchDiffPreview from "../../../shared/ui/BatchDiffPreview.svelte";
	import BatchFolderSelect from "../../../shared/ui/BatchFolderSelect.svelte";
	import BatchRecipeOptions from "./BatchRecipeOptions.svelte";

	interface RecipeDef {
		id: BatchRecipeId;
		iconName: string;
		label: string;
		desc: string;
	}

	let {
		plugin,
		controller,
		isRunningOrPaused,
		isLocalOnlyRecipe,
		selectedModelValue,
		modelOptions,
		autoModelOptionLabel,
		onOpenConnectionsSettings,
		vaultFolders,
		moveConfig,
		resolvedMatchedFiles,
		resolvedSkippedCount,
		totalScanned,
		effectiveMatchedCount,
		lockedPreviewCount,
		resourceEstimate,
		recipeDefs,
		activeRecipeDef,
		sampleLineDiff,
	}: {
		plugin: LuminaPlugin;
		controller: BatchStudioController;
		isRunningOrPaused: boolean;
		isLocalOnlyRecipe: boolean;
		selectedModelValue: string;
		modelOptions: Array<{ value: string; label: string; providerType: string }>;
		autoModelOptionLabel?: string;
		onOpenConnectionsSettings?: () => void;
		vaultFolders: string[];
		moveConfig: FolderMoveConfig;
		resolvedMatchedFiles: TFile[];
		resolvedSkippedCount: number;
		totalScanned: number;
		effectiveMatchedCount: number;
		lockedPreviewCount: number;
		resourceEstimate: { estimatedTokens: number; estimatedSeconds: number };
		recipeDefs: RecipeDef[];
		activeRecipeDef: RecipeDef;
		sampleLineDiff: BatchDiffLine[];
	} = $props();

	const state = $derived($batchStore);
	const counts = $derived($batchQueueCounts);
	const isProBatch = hasProFeature("batch-studio");
	let confirmOverwriteStaged = $state(false);

	$effect(() => {
		if (counts.staged === 0 || isRunningOrPaused) {
			confirmOverwriteStaged = false;
		}
	});

	function requestStartBatch(): void {
		if (counts.staged > 0 && !confirmOverwriteStaged) {
			confirmOverwriteStaged = true;
			return;
		}
		confirmOverwriteStaged = false;
		void controller.startBatch();
	}

	const showSkipExistingCheckbox = $derived(
		(state.activeRecipeId === "frontmatter" && state.recipeOptions.fmMergeMode === "empty-only") ||
			state.activeRecipeId === "summary-callout" ||
			(state.activeRecipeId === "custom-prompt" &&
				state.recipeOptions.customOutputMode === "frontmatter-key") ||
			(state.activeRecipeId === "folder-move" && moveConfig.mode === "fixed"),
	);

	function handleRecipeChange(recipeId: BatchRecipeId): void {
		if (isRunningOrPaused) return;
		if (recipeId === "custom-prompt" && !$isProBatch) {
			requestProUpgrade(plugin.app, {
				focusFeature: "batch-studio",
				reasonMessage: $tStore("batchStudio.proCustomPromptNotice"),
			});
			return;
		}
		patchBatchState({
			activeRecipeId: recipeId,
			isConfigCollapsed: false,
			sampleResult: null,
			sampleNoChanges: false,
			sampleError: null,
		});
	}

	function saveCurrentAsWatchRule(): void {
		if (!$isProBatch) {
			requestProUpgrade(plugin.app, {
				focusFeature: "batch-studio",
				reasonMessage: $tStore("batchStudio.watch.proNotice"),
			});
			return;
		}
		if (state.scopeConfig.scopeMode !== "folder" || !state.scopeConfig.folderPath.trim()) {
			new Notice($tStore("batchStudio.watch.saveAsRuleNeedFolderNotice"));
			return;
		}
		const sourceFolder = sanitizeFolderPath(state.scopeConfig.folderPath);
		if (!sourceFolder) {
			new Notice($tStore("batchStudio.watch.saveAsRuleNeedFolderNotice"));
			return;
		}
		const isMoveOnly = state.activeRecipeId === "folder-move";
		patchBatchState({
			draftWatchRule: {
				name: sourceFolder,
				sourceFolder,
				tagFilter: state.scopeConfig.tagFilter,
				minContentLength: state.scopeConfig.minContentLength,
				skipIfAlreadyHasTarget: state.scopeConfig.skipIfAlreadyHasTarget,
				recipes: isMoveOnly ? [] : [state.activeRecipeId as WatchContentRecipeId],
				recipeOptions: { ...state.recipeOptions },
				moveAction: isMoveOnly
					? {
							...moveConfig,
							tagMappings: moveConfig.tagMappings.map((m) => ({ ...m })),
							aiCandidateFolders: [...moveConfig.aiCandidateFolders],
						}
					: createDefaultFolderMoveConfig("none"),
			},
			activeMainTab: "watch",
		});
	}
</script>

<div class="lumina-batch-recipes-bar">
	<div class="lumina-batch-recipes" role="tablist">
		{#each recipeDefs as recipe (recipe.id)}
			{@const isRecipeLocked = recipe.id === "custom-prompt" && !$isProBatch}
			<button
				type="button"
				class="lumina-batch-recipe-tab"
				class:is-active={state.activeRecipeId === recipe.id}
				class:is-locked={isRecipeLocked}
				disabled={isRunningOrPaused}
				title={isRecipeLocked ? `${recipe.desc} (PRO)` : recipe.desc}
				onclick={() => handleRecipeChange(recipe.id)}
			>
				<span class="lumina-batch-tab-icon" use:icon={recipe.iconName}></span>
				<span>{recipe.label}</span>
				{#if isRecipeLocked}
					<span class="lumina-batch-lock-tag" aria-hidden="true">🔒</span>
				{/if}
			</button>
		{/each}
	</div>

	{#if state.queue.length > 0}
		<button
			type="button"
			class="lumina-batch-btn-ghost lumina-batch-config-toggle"
			onclick={() => patchBatchState({ isConfigCollapsed: !state.isConfigCollapsed })}
		>
			<span>
				{state.isConfigCollapsed
					? $tStore("batchStudio.target.expandConfig")
					: $tStore("batchStudio.target.collapseConfig")}
			</span>
			<span
				class="lumina-batch-tab-icon"
				use:icon={state.isConfigCollapsed ? "chevron-down" : "chevron-up"}
			></span>
		</button>
	{/if}
</div>

<section class="lumina-batch-config-section">
	{#if state.isConfigCollapsed}
		<div class="lumina-batch-collapsed-bar">
			<button
				type="button"
				class="lumina-batch-collapsed-bar__summary"
				onclick={() => patchBatchState({ isConfigCollapsed: false })}
			>
				<span class="lumina-batch-tab-icon" use:icon={"folder"}></span>
				<span>
					{$tStore("batchStudio.target.collapsedSummary", {
						scope:
							state.scopeConfig.scopeMode === "folder" && state.scopeConfig.folderPath
								? state.scopeConfig.folderPath
								: $tStore("batchStudio.target.scopeVault"),
						recipe: activeRecipeDef.label,
						count: counts.total > 0 ? counts.total : effectiveMatchedCount,
					})}
				</span>
			</button>
			<div class="lumina-batch-collapsed-bar__actions">
				{#if !isRunningOrPaused && counts.cancelled === 0}
					{#if confirmOverwriteStaged}
						<div class="lumina-batch-confirm-inline">
							<span class="lumina-batch-confirm-inline__text">
								{$tStore("batchStudio.execution.confirmOverwriteStaged", {
									count: counts.staged,
								})}
							</span>
							<button
								type="button"
								class="mod-warning"
								onclick={() => {
									confirmOverwriteStaged = false;
									void controller.startBatch();
								}}
							>
								{$tStore("batchStudio.execution.startBtn", {
									count: resolvedMatchedFiles.length,
								})}
							</button>
							<button
								type="button"
								onclick={() => (confirmOverwriteStaged = false)}
							>
								{$tStore("common.cancel")}
							</button>
						</div>
					{:else}
						<button
							type="button"
							class="mod-cta lumina-batch-start-btn"
							disabled={resolvedMatchedFiles.length === 0}
							onclick={requestStartBatch}
						>
							<span class="lumina-batch-tab-icon" use:icon={"zap"}></span>
							<span>
								{#if lockedPreviewCount > 0}
									{$tStore("batchStudio.execution.startBtnFreeLimited", {
										free: FREE_MAX_BATCH_FILES,
										locked: lockedPreviewCount,
									})}
								{:else}
									{$tStore("batchStudio.execution.startBtn", {
										count: resolvedMatchedFiles.length,
									})}
								{/if}
							</span>
						</button>
					{/if}
				{/if}
			</div>
		</div>
	{:else}
		<div class="lumina-batch-setup-grid">
			<!-- Step 1: 대상 노트 및 스마트 필터 -->
			<div class="lumina-batch-card">
				<div class="lumina-batch-card__header">
					<h3>{$tStore("batchStudio.target.sectionTitle")}</h3>
				</div>

				<div class="lumina-batch-field-row">
					<div class="lumina-batch-segmented">
						<button
							type="button"
							class:is-active={state.scopeConfig.scopeMode === "vault"}
							disabled={isRunningOrPaused}
							onclick={() => setBatchScopeConfig({ scopeMode: "vault" })}
						>
							{$tStore("batchStudio.target.scopeVault")}
						</button>
						<button
							type="button"
							class:is-active={state.scopeConfig.scopeMode === "folder"}
							disabled={isRunningOrPaused}
							onclick={() => setBatchScopeConfig({ scopeMode: "folder" })}
						>
							{$tStore("batchStudio.target.scopeFolder")}
						</button>
					</div>
				</div>

				{#if state.scopeConfig.scopeMode === "folder"}
					<div class="lumina-batch-field">
						<BatchFolderSelect
							folders={vaultFolders}
							inputClass="lumina-batch-input"
							disabled={isRunningOrPaused}
							placeholder={$tStore("batchStudio.target.folderPlaceholder")}
							value={state.scopeConfig.folderPath}
							onChange={(val) => setBatchScopeConfig({ folderPath: val })}
						/>
					</div>
				{/if}

				<div class="lumina-batch-field-split">
					<input
						type="text"
						class="lumina-batch-input"
						disabled={isRunningOrPaused}
						placeholder={$tStore("batchStudio.target.tagFilterPlaceholder")}
						value={state.scopeConfig.tagFilter}
						oninput={(e) =>
							setBatchScopeConfig({
								tagFilter: (e.currentTarget as HTMLInputElement).value,
							})}
					/>
					<label class="lumina-batch-inline-num">
						<span>{$tStore("batchStudio.target.minCharsLabel")}</span>
						<input
							type="number"
							min="0"
							step="10"
							class="lumina-batch-input is-short"
							disabled={isRunningOrPaused}
							value={state.scopeConfig.minContentLength}
							oninput={(e) =>
								setBatchScopeConfig({
									minContentLength: Math.max(
										0,
										Number((e.currentTarget as HTMLInputElement).value) || 0,
									),
								})}
						/>
					</label>
				</div>

				{#if showSkipExistingCheckbox}
					<label class="lumina-batch-checkbox-row">
						<input
							type="checkbox"
							disabled={isRunningOrPaused}
							checked={state.scopeConfig.skipIfAlreadyHasTarget}
							onchange={(e) =>
								setBatchScopeConfig({
									skipIfAlreadyHasTarget: (e.currentTarget as HTMLInputElement).checked,
								})}
						/>
						<span>
							{state.activeRecipeId === "summary-callout"
								? $tStore("batchStudio.target.skipExistingCallout")
								: state.activeRecipeId === "folder-move"
									? $tStore("batchStudio.target.skipExistingFolder")
									: $tStore("batchStudio.target.skipExistingFm")}
						</span>
					</label>
				{/if}

				<div class="lumina-batch-field-row">
					<span class="lumina-batch-row-label">
						{$tStore("batchStudio.target.orphanFilterLabel")}
					</span>
					<div class="lumina-batch-segmented">
						<button
							type="button"
							class:is-active={(state.scopeConfig.orphanFilter ?? "all") === "all"}
							disabled={isRunningOrPaused}
							onclick={() => setBatchScopeConfig({ orphanFilter: "all" })}
						>
							{$tStore("batchStudio.target.orphanFilterAll")}
						</button>
						<button
							type="button"
							class:is-active={state.scopeConfig.orphanFilter === "isolated"}
							disabled={isRunningOrPaused}
							title={$tStore("batchStudio.orphans.modeIsolatedTooltip")}
							onclick={() => setBatchScopeConfig({ orphanFilter: "isolated" })}
						>
							{$tStore("batchStudio.target.orphanFilterIsolated")}
						</button>
						<button
							type="button"
							class:is-active={state.scopeConfig.orphanFilter === "no-backlinks"}
							disabled={isRunningOrPaused}
							title={$tStore("batchStudio.orphans.modeNoBacklinksTooltip")}
							onclick={() => setBatchScopeConfig({ orphanFilter: "no-backlinks" })}
						>
							{$tStore("batchStudio.target.orphanFilterNoBacklinks")}
						</button>
					</div>
				</div>

				<div class="lumina-batch-target-summary">
					<div class="lumina-batch-target-summary__main">
						{$tStore("batchStudio.target.matchedSummary", {
							matched: resolvedMatchedFiles.length,
							skipped: resolvedSkippedCount,
							total: totalScanned,
						})}
					</div>
					<div class="lumina-batch-target-summary__est">
						{#if isLocalOnlyRecipe}
							{$tStore("batchStudio.execution.estimateLocalOnly", {
								seconds: resourceEstimate.estimatedSeconds,
							})}
						{:else}
							{$tStore("batchStudio.execution.estimateSummary", {
								tokens: resourceEstimate.estimatedTokens.toLocaleString(),
								seconds: resourceEstimate.estimatedSeconds,
							})}
						{/if}
					</div>
				</div>
			</div>

			<!-- Step 2: 레시피 옵션 & 1개 샘플 테스트 -->
			<div class="lumina-batch-card">
				<div class="lumina-batch-card__header">
					<h3>{$tStore("batchStudio.options.sectionTitle")}</h3>
					<span class="lumina-batch-recipe-desc">{activeRecipeDef.desc}</span>
				</div>

				<BatchRecipeOptions
					{isRunningOrPaused}
					{isLocalOnlyRecipe}
					{selectedModelValue}
					{modelOptions}
					{autoModelOptionLabel}
					{onOpenConnectionsSettings}
					{vaultFolders}
					{moveConfig}
				/>

				<!-- 1개 샘플 테스트 영역 -->
				<div class="lumina-batch-sample-box">
					<div class="lumina-batch-sample-box__controls">
						<select
							class="dropdown lumina-batch-select"
							disabled={resolvedMatchedFiles.length === 0 || state.sampleRunning}
							value={state.sampleFilePath || resolvedMatchedFiles[0]?.path || ""}
							onchange={(e) =>
								patchBatchState({
									sampleFilePath: (e.currentTarget as HTMLSelectElement).value,
									sampleResult: null,
									sampleNoChanges: false,
									sampleError: null,
								})}
						>
							{#if resolvedMatchedFiles.length === 0}
								<option value="">{$tStore("batchStudio.sample.noTargetNotes")}</option>
							{:else}
								{#each resolvedMatchedFiles.slice(0, 100) as f (f.path)}
									<option value={f.path}>{f.path}</option>
								{/each}
							{/if}
						</select>

						<button
							type="button"
							class="lumina-batch-btn"
							title={$tStore("batchStudio.sample.previewOnlyHint")}
							disabled={
								resolvedMatchedFiles.length === 0 ||
								state.sampleRunning ||
								isRunningOrPaused
							}
							onclick={() => void controller.runSampleTest()}
						>
							<span class="lumina-batch-tab-icon" use:icon={"play"}></span>
							<span>
								{state.sampleRunning
									? $tStore("batchStudio.sample.runningSample")
									: $tStore("batchStudio.sample.runSampleBtn")}
							</span>
						</button>
					</div>
					<div class="lumina-batch-sample-hint">
						{$tStore("batchStudio.sample.previewOnlyHint")}
					</div>

					{#if state.sampleError}
						<div class="lumina-batch-sample-msg is-error">
							{$tStore("batchStudio.sample.sampleError", { error: state.sampleError })}
						</div>
					{:else if state.sampleNoChanges}
						<div class="lumina-batch-sample-msg">
							{$tStore("batchStudio.sample.sampleNoChanges")}
						</div>
					{:else if state.sampleResult}
						<div class="lumina-batch-sample-preview">
							{#if state.sampleResult.kind === "frontmatter"}
								{#if state.sampleResult.customFmKey}
									<div>
										<strong>{state.sampleResult.customFmKey}:</strong>
										<span>{state.sampleResult.afterCustomFmVal}</span>
									</div>
								{:else}
									{#if state.sampleResult.afterTags}
										<div class="lumina-batch-sample-row">
											<span class="lumina-batch-sample-key">tags:</span>
											<div class="lumina-batch-tag-list">
												{#each state.sampleResult.afterTags as tag, idx (`${tag}-${idx}`)}
													<span class="lumina-batch-tag-pill">#{tag}</span>
												{/each}
											</div>
										</div>
									{/if}
									{#if state.sampleResult.afterDescription}
										<div class="lumina-batch-sample-row">
											<span class="lumina-batch-sample-key">description:</span>
											<span>{state.sampleResult.afterDescription}</span>
										</div>
									{/if}
								{/if}
							{:else if state.sampleResult.kind === "move"}
								<div class="lumina-batch-sample-row">
									<span class="lumina-batch-sample-key">→</span>
									<span>
										{state.sampleResult.moveFromPath} → <strong>{state.sampleResult.moveToPath}</strong>
										{#if state.sampleResult.moveReason}
											({state.sampleResult.moveReason})
										{/if}
									</span>
								</div>
							{:else}
								<BatchDiffPreview
									lines={sampleLineDiff}
									onlyChanged
									maxLines={10}
									compact
									variant="batch"
								/>
							{/if}
						</div>
					{/if}
				</div>
			</div>
		</div>

		<!-- 실행 시작 푸터 -->
		<div class="lumina-batch-setup-footer">
			<div class="lumina-batch-safety-note">
				<span class="lumina-batch-tab-icon" use:icon={"shield-check"}></span>
				<span>{$tStore("batchStudio.execution.snapshotNotice")}</span>
			</div>
			<div class="lumina-batch-progress-actions">
				{#if state.scopeConfig.scopeMode === "folder" && state.scopeConfig.folderPath.trim()}
					<button
						type="button"
						class="lumina-batch-btn"
						class:is-locked={!$isProBatch}
						onclick={saveCurrentAsWatchRule}
					>
						<span class="lumina-batch-tab-icon" use:icon={"folder-sync"}></span>
						<span>
							{$tStore("batchStudio.watch.saveAsRuleBtn")}
							{#if !$isProBatch} 🔒{/if}
						</span>
					</button>
				{/if}
				{#if confirmOverwriteStaged}
					<div class="lumina-batch-confirm-inline">
						<span class="lumina-batch-confirm-inline__text">
							{$tStore("batchStudio.execution.confirmOverwriteStaged", {
								count: counts.staged,
							})}
						</span>
						<button
							type="button"
							class="mod-warning"
							onclick={() => {
								confirmOverwriteStaged = false;
								void controller.startBatch();
							}}
						>
							{$tStore("batchStudio.execution.startBtn", {
								count: resolvedMatchedFiles.length,
							})}
						</button>
						<button
							type="button"
							onclick={() => (confirmOverwriteStaged = false)}
						>
							{$tStore("common.cancel")}
						</button>
					</div>
				{:else}
					<button
						type="button"
						class="mod-cta lumina-batch-start-btn"
						disabled={resolvedMatchedFiles.length === 0 || isRunningOrPaused}
						onclick={requestStartBatch}
					>
						<span class="lumina-batch-tab-icon" use:icon={"zap"}></span>
						<span>
							{#if lockedPreviewCount > 0}
								{$tStore("batchStudio.execution.startBtnFreeLimited", {
									free: FREE_MAX_BATCH_FILES,
									locked: lockedPreviewCount,
								})}
							{:else}
								{$tStore("batchStudio.execution.startBtn", {
									count: resolvedMatchedFiles.length,
								})}
							{/if}
						</span>
					</button>
				{/if}
			</div>
		</div>
	{/if}
</section>

<style>
	.lumina-batch-recipes-bar {
		display: flex;
		align-items: center;
		justify-content: space-between;
		flex-wrap: wrap;
		gap: 8px;
		padding: 8px 16px;
		border-bottom: 1px solid var(--background-modifier-border);
		background: var(--background-primary);
		flex-shrink: 0;
	}

	.lumina-batch-config-toggle {
		flex-shrink: 0;
	}

	.lumina-batch-recipes {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px;
	}

	.lumina-batch-recipe-tab {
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

	.lumina-batch-recipe-tab.is-active {
		border-color: var(--interactive-accent);
		background: var(--interactive-accent);
		color: var(--text-on-accent);
		font-weight: 600;
	}

	.lumina-batch-recipe-tab.is-locked {
		opacity: 0.78;
	}

	.lumina-batch-lock-tag {
		font-size: 11px;
		line-height: 1;
	}

	.lumina-batch-tab-icon {
		display: inline-flex;
		align-items: center;
		width: 14px;
		height: 14px;
	}

	.lumina-batch-tab-icon :global(svg) {
		width: 14px;
		height: 14px;
	}

	.lumina-batch-config-section {
		border-bottom: 1px solid var(--background-modifier-border);
		background: var(--background-primary);
		flex-shrink: 0;
	}

	.lumina-batch-collapsed-bar {
		display: flex;
		align-items: center;
		justify-content: space-between;
		flex-wrap: wrap;
		gap: 8px;
		padding: 8px 16px;
		background: var(--background-secondary-alt);
	}

	.lumina-batch-collapsed-bar__summary {
		display: inline-flex;
		align-items: center;
		gap: 8px;
		padding: 2px 4px;
		border: none;
		background: transparent;
		box-shadow: none;
		font-size: 12px;
		color: var(--text-muted);
		cursor: pointer;
	}

	.lumina-batch-collapsed-bar__summary:hover {
		color: var(--text-normal);
	}

	.lumina-batch-collapsed-bar__actions {
		display: flex;
		align-items: center;
		gap: 8px;
	}

	.lumina-batch-setup-grid {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(min(320px, 100%), 1fr));
		gap: 12px;
		padding: 12px 16px 8px;
		max-height: 430px;
		overflow-y: auto;
	}

	.lumina-batch-card {
		display: flex;
		flex-direction: column;
		gap: 10px;
		padding: 12px;
		border: 1px solid var(--background-modifier-border);
		border-radius: 8px;
		background: var(--background-secondary);
	}

	.lumina-batch-card__header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
	}

	.lumina-batch-card__header h3 {
		margin: 0;
		font-size: 13px;
		font-weight: 600;
	}

	.lumina-batch-recipe-desc {
		font-size: 11px;
		color: var(--text-muted);
	}

	.lumina-batch-segmented {
		display: inline-flex;
		border: 1px solid var(--background-modifier-border);
		border-radius: 6px;
		overflow: hidden;
	}

	.lumina-batch-segmented button {
		padding: 4px 10px;
		border: none;
		background: var(--background-primary);
		color: var(--text-muted);
		cursor: pointer;
		font-size: 12px;
	}

	.lumina-batch-segmented button.is-active {
		background: var(--interactive-accent);
		color: var(--text-on-accent);
		font-weight: 600;
	}

	.lumina-batch-field-row {
		display: flex;
		align-items: center;
		gap: 8px;
	}

	.lumina-batch-row-label {
		font-size: 12px;
		color: var(--text-muted);
		white-space: nowrap;
	}

	.lumina-batch-field-split {
		display: flex;
		align-items: center;
		gap: 8px;
	}

	.lumina-batch-field-split > .lumina-batch-input {
		flex: 1 1 0;
		min-width: 0;
	}

	.lumina-batch-input {
		width: 100%;
		padding: 5px 8px;
		border-radius: 6px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-primary);
		color: var(--text-normal);
		font-size: 12px;
	}

	/* Obsidian 네이티브 select.dropdown의 쉐브론 아이콘(background-image)을 유지하면서 클릭 가능한 드롭다운 외형을 명확히 표시 */
	select.lumina-batch-select {
		box-sizing: border-box;
		width: 100%;
		min-width: 0;
		height: var(--input-height, 30px);
		padding-inline: 8px 28px;
		border-radius: 6px;
		border: 1px solid var(--background-modifier-border);
		background-color: var(--interactive-normal);
		color: var(--text-normal);
		font-size: 12px;
		box-shadow: none;
		text-overflow: ellipsis;
		cursor: pointer;
		transition: border-color 0.15s ease, background-color 0.15s ease;
	}

	select.lumina-batch-select:hover:not(:disabled) {
		border-color: var(--background-modifier-border-hover);
		background-color: var(--interactive-hover);
	}

	select.lumina-batch-select:focus-visible {
		outline: none;
		border-color: var(--interactive-accent);
		box-shadow: 0 0 0 2px color-mix(in srgb, var(--interactive-accent) 20%, transparent);
	}

	select.lumina-batch-select:disabled {
		opacity: 0.55;
		cursor: not-allowed;
	}

	.lumina-batch-input.is-short {
		width: 72px;
	}

	.lumina-batch-inline-num {
		display: flex;
		align-items: center;
		gap: 6px;
		font-size: 12px;
		color: var(--text-muted);
		white-space: nowrap;
	}

	.lumina-batch-checkbox-row {
		display: flex;
		align-items: center;
		gap: 6px;
		font-size: 12px;
		cursor: pointer;
	}

	.lumina-batch-target-summary {
		margin-top: auto;
		padding: 8px 10px;
		border-radius: 6px;
		background: var(--background-primary);
		border: 1px solid var(--background-modifier-border);
		font-size: 12px;
	}

	.lumina-batch-target-summary__main {
		font-weight: 600;
	}

	.lumina-batch-target-summary__est {
		margin-top: 2px;
		font-size: 11px;
		color: var(--text-muted);
	}

	.lumina-batch-sample-box {
		display: flex;
		flex-direction: column;
		gap: 8px;
		padding-top: 8px;
		border-top: 1px dashed var(--background-modifier-border);
	}

	.lumina-batch-sample-box__controls {
		display: flex;
		gap: 8px;
	}

	.lumina-batch-sample-hint {
		font-size: 11px;
		color: var(--text-muted);
	}

	.lumina-batch-sample-preview {
		padding: 8px;
		border-radius: 6px;
		background: var(--background-primary);
		border: 1px solid var(--background-modifier-border);
		font-size: 12px;
		max-height: 120px;
		overflow-y: auto;
	}

	.lumina-batch-sample-row {
		display: flex;
		align-items: flex-start;
		gap: 6px;
		margin-bottom: 4px;
	}

	.lumina-batch-sample-key {
		font-family: var(--font-monospace);
		font-size: 11px;
		color: var(--text-muted);
	}

	.lumina-batch-sample-msg {
		font-size: 12px;
		color: var(--text-muted);
	}

	.lumina-batch-sample-msg.is-error {
		color: var(--text-error);
	}

	.lumina-batch-tag-list {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
	}

	.lumina-batch-tag-pill {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		padding: 2px 8px;
		border-radius: 999px;
		background: rgba(var(--color-accent-rgb, 139, 92, 246), 0.14);
		color: var(--interactive-accent);
		font-size: 12px;
		font-weight: 500;
	}

	.lumina-batch-setup-footer {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		padding: 8px 16px 12px;
	}

	.lumina-batch-safety-note {
		display: flex;
		align-items: center;
		gap: 6px;
		font-size: 11px;
		color: var(--text-muted);
	}

	.lumina-batch-progress-actions {
		display: flex;
		align-items: center;
		gap: 8px;
	}

	.lumina-batch-btn,
	.lumina-batch-btn-ghost {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		padding: 5px 10px;
		border-radius: 6px;
		font-size: 12px;
		cursor: pointer;
	}

	.lumina-batch-btn-ghost {
		border: none;
		background: transparent;
		color: var(--text-muted);
	}

	.lumina-batch-btn-ghost:hover {
		color: var(--text-normal);
		background: var(--background-modifier-hover);
	}

	.lumina-batch-start-btn {
		display: inline-flex;
		align-items: center;
		gap: 6px;
	}

	.lumina-batch-confirm-inline {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px;
		font-size: 12px;
	}

	.lumina-batch-confirm-inline__text {
		color: var(--text-warning);
	}

	@media (max-width: 720px) {
		.lumina-batch-setup-grid {
			max-height: 220px;
		}
	}

	:global(body.is-mobile) .lumina-batch-start-btn {
		flex-wrap: wrap;
		max-width: 100%;
		min-height: 30px;
		height: auto;
	}

	:global(body.is-mobile) button:not(.lumina-folder-select__icon-btn) {
		height: auto;
		min-height: 28px;
		box-shadow: none;
	}

	:global(body.is-mobile) .lumina-batch-recipe-tab,
	:global(body.is-mobile) .lumina-batch-btn,
	:global(body.is-mobile) .lumina-batch-btn-ghost {
		padding: 4px 10px;
		line-height: 1.2;
	}

	:global(body.is-mobile) .lumina-batch-segmented button {
		padding: 3px 10px;
		line-height: 1.2;
	}

	:global(body.is-mobile) input:not([type="checkbox"]):not([type="radio"]):not([type="range"]) {
		height: auto;
		min-height: 28px;
		padding-top: 3px;
		padding-bottom: 3px;
	}

	:global(body.is-mobile) select.lumina-batch-select {
		height: auto;
		min-height: 30px;
		padding-block: 4px;
		padding-inline: 8px 30px;
	}

	@container (max-width: 720px) {
		:global(body.is-mobile) .lumina-batch-setup-grid {
			max-height: 220px;
		}

		:global(body.is-mobile) .lumina-batch-field-row,
		:global(body.is-mobile) .lumina-batch-field-split,
		:global(body.is-mobile) .lumina-batch-setup-footer {
			flex-wrap: wrap;
		}
	}
</style>

<script lang="ts">
	import { Notice, type TFile } from "obsidian";
	import type LuminaPlugin from "../../../main";
	import {
		batchQueueCounts,
		batchStore,
		createDefaultFolderMoveConfig,
		patchBatchState,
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
	import { useConfirmState } from "../../../shared/utils/useConfirmState.svelte.ts";
	import { openLinkTextSafely } from "../../../shared/utils/workspaceNavUtils";
	import type { BatchStudioController } from "../batchController";
	import { sanitizeFolderPath } from "../watch/folderMover";
	import BatchRecipeOptions from "./BatchRecipeOptions.svelte";
	import BatchSampleTestSection from "./BatchSampleTestSection.svelte";
	import BatchTargetFilterStep from "./BatchTargetFilterStep.svelte";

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
		isSummaryFiltering = false,
		selectedModelValue,
		modelOptions,
		autoModelOptionLabel,
		onOpenConnectionsSettings,
		vaultFolders,
		healthIgnoredEntries = [],
		moveConfig,
		resolvedMatchedFiles,
		resolvedSkippedCount,
		totalScanned,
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
		isSummaryFiltering?: boolean;
		selectedModelValue: string;
		modelOptions: Array<{ value: string; label: string; providerType: string }>;
		autoModelOptionLabel?: string;
		onOpenConnectionsSettings?: () => void;
		vaultFolders: string[];
		healthIgnoredEntries?: string[];
		moveConfig: FolderMoveConfig;
		resolvedMatchedFiles: TFile[];
		resolvedSkippedCount: number;
		totalScanned: number;
		lockedPreviewCount: number;
		resourceEstimate: { estimatedTokens: number; estimatedSeconds: number };
		recipeDefs: RecipeDef[];
		activeRecipeDef: RecipeDef;
		sampleLineDiff: BatchDiffLine[];
	} = $props();

	const state = $derived($batchStore);
	const counts = $derived($batchQueueCounts);
	const isProBatch = hasProFeature("batch-studio");
	const overwriteConfirm = useConfirmState();
	// 1차 시작 버튼과 미검수 제안 덮어쓰기 2차 확인 버튼의 무료 티어 안내 문구를 통일합니다.
	const startBatchLabel = $derived(
		lockedPreviewCount > 0
			? $tStore("batchStudio.execution.startBtnFreeLimited", {
					free: FREE_MAX_BATCH_FILES,
					locked: lockedPreviewCount,
				})
			: $tStore("batchStudio.execution.startBtn", {
					count: resolvedMatchedFiles.length,
				}),
	);

	$effect(() => {
		if (counts.staged === 0 || isRunningOrPaused) {
			overwriteConfirm.reset();
		}
	});

	function requestStartBatch(): void {
		overwriteConfirm.confirmOrArm(() => void controller.startBatch(), counts.staged > 0);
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
	<div
		class="lumina-batch-recipes"
		class:is-disabled={isRunningOrPaused}
		role="radiogroup"
		aria-label={$tStore("batchStudio.execution.recipeGroupAria")}
	>
		{#each recipeDefs as recipe (recipe.id)}
			{@const isRecipeLocked = recipe.id === "custom-prompt" && !$isProBatch}
			<button
				type="button"
				role="radio"
				aria-checked={state.activeRecipeId === recipe.id}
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

<section
	class="lumina-batch-config-section"
	class:is-empty-queue={state.queue.length === 0}
>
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
						count: resolvedMatchedFiles.length,
					})}
				</span>
			</button>
			<div class="lumina-batch-collapsed-bar__actions">
				{#if !isRunningOrPaused && counts.cancelled === 0}
					{#if overwriteConfirm.confirming}
						<div class="lumina-batch-confirm-inline">
							<span class="lumina-batch-confirm-inline__text">
								{$tStore("batchStudio.execution.confirmOverwriteStaged", {
									count: counts.staged,
								})}
							</span>
							<button
								type="button"
								class="mod-warning"
								disabled={resolvedMatchedFiles.length === 0 || isSummaryFiltering}
								onclick={() => {
									overwriteConfirm.reset();
									void controller.startBatch();
								}}
							>
								{startBatchLabel}
							</button>
							<button
								type="button"
								onclick={() => overwriteConfirm.reset()}
							>
								{$tStore("common.cancel")}
							</button>
						</div>
					{:else}
						<button
							type="button"
							class="mod-cta lumina-batch-start-btn"
							disabled={resolvedMatchedFiles.length === 0 || isSummaryFiltering}
							onclick={requestStartBatch}
						>
							<span class="lumina-batch-tab-icon" use:icon={"zap"}></span>
							<span>{startBatchLabel}</span>
						</button>
					{/if}
				{/if}
			</div>
		</div>
	{:else}
		<div class="lumina-batch-setup-grid" class:has-queue={state.queue.length > 0}>
			<BatchTargetFilterStep
				scopeConfig={state.scopeConfig}
				activeRecipeId={state.activeRecipeId}
				{isRunningOrPaused}
				{isLocalOnlyRecipe}
				{isSummaryFiltering}
				{vaultFolders}
				{healthIgnoredEntries}
				{showSkipExistingCheckbox}
				matchedFiles={resolvedMatchedFiles}
				matchedCount={resolvedMatchedFiles.length}
				skippedCount={resolvedSkippedCount}
				{totalScanned}
				{resourceEstimate}
				onOpenNote={(path) => void openLinkTextSafely(plugin.app, path, "", false)}
			/>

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

				<BatchSampleTestSection
					{resolvedMatchedFiles}
					sampleFilePath={state.sampleFilePath}
					sampleRunning={state.sampleRunning}
					sampleError={state.sampleError}
					sampleNoChanges={state.sampleNoChanges}
					sampleResult={state.sampleResult}
					{sampleLineDiff}
					{isRunningOrPaused}
					{isSummaryFiltering}
					onRunSampleTest={() => void controller.runSampleTest()}
				/>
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
				{#if overwriteConfirm.confirming}
					<div class="lumina-batch-confirm-inline">
						<span class="lumina-batch-confirm-inline__text">
							{$tStore("batchStudio.execution.confirmOverwriteStaged", {
								count: counts.staged,
							})}
						</span>
						<button
							type="button"
							class="mod-warning"
							disabled={resolvedMatchedFiles.length === 0 || isRunningOrPaused || isSummaryFiltering}
							onclick={() => {
								overwriteConfirm.reset();
								void controller.startBatch();
							}}
						>
							{startBatchLabel}
						</button>
						<button
							type="button"
							onclick={() => overwriteConfirm.reset()}
						>
							{$tStore("common.cancel")}
						</button>
					</div>
				{:else}
					<button
						type="button"
						class="mod-cta lumina-batch-start-btn"
						disabled={resolvedMatchedFiles.length === 0 || isRunningOrPaused || isSummaryFiltering}
						onclick={requestStartBatch}
					>
						<span class="lumina-batch-tab-icon" use:icon={"zap"}></span>
						<span>{startBatchLabel}</span>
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

	/* 상단 메인 탭과 위계를 분리하는 세그먼트형 레시피 토글 그룹 */
	.lumina-batch-recipes {
		display: inline-flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 2px;
		padding: 3px;
		border: 1px solid var(--background-modifier-border);
		border-radius: 8px;
		background: var(--background-primary-alt, var(--background-primary));
	}

	.lumina-batch-recipes.is-disabled {
		opacity: 0.6;
		cursor: not-allowed;
	}

	.lumina-batch-recipe-tab {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		box-sizing: border-box;
		height: auto;
		min-height: 26px;
		padding: 4px 10px;
		border-radius: 6px;
		border: none;
		background: transparent;
		box-shadow: none;
		color: var(--text-muted);
		font-size: 12px;
		font-weight: 500;
		line-height: 1.25;
		cursor: pointer;
		transition: background-color 0.15s ease, color 0.15s ease, box-shadow 0.15s ease;
	}

	.lumina-batch-recipe-tab:hover:not(:disabled):not(.is-active) {
		background: var(--background-modifier-hover);
		color: var(--text-normal);
	}

	.lumina-batch-recipe-tab:focus-visible {
		outline: 2px solid var(--interactive-accent);
		outline-offset: 1px;
	}

	.lumina-batch-recipe-tab:disabled {
		cursor: not-allowed;
	}

	.lumina-batch-recipe-tab.is-active {
		background: var(--interactive-accent);
		color: var(--text-on-accent);
		font-weight: 600;
		box-shadow: 0 1px 2px rgba(0, 0, 0, 0.16);
	}

	.lumina-batch-recipe-tab.is-locked {
		opacity: 0.78;
	}

	.lumina-batch-lock-tag {
		font-size: 11px;
		line-height: 1;
	}

	.lumina-batch-config-section :global(.lumina-batch-tab-icon),
	.lumina-batch-recipes-bar :global(.lumina-batch-tab-icon) {
		display: inline-flex;
		align-items: center;
		width: 14px;
		height: 14px;
	}

	.lumina-batch-config-section :global(.lumina-batch-tab-icon svg),
	.lumina-batch-recipes-bar :global(.lumina-batch-tab-icon svg) {
		width: 14px;
		height: 14px;
	}

	.lumina-batch-config-section {
		border-bottom: 1px solid var(--background-modifier-border);
		background: var(--background-primary);
		flex-shrink: 0;
	}

	/* 큐가 없을 때 데스크톱에서 남은 높이를 전부 사용해 시작 푸터를 하단에 고정하고 내부만 스크롤합니다. */
	.lumina-batch-config-section.is-empty-queue {
		display: flex;
		flex-direction: column;
		flex: 1;
		min-height: 0;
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
		align-items: start;
		gap: 12px;
		padding: 12px 16px 8px;
		flex: 1;
		min-height: 0;
		overflow-y: auto;
	}

	.lumina-batch-setup-grid.has-queue {
		flex: none;
		max-height: 430px;
	}

	.lumina-batch-config-section :global(.lumina-batch-card) {
		display: flex;
		flex-direction: column;
		gap: 10px;
		padding: 12px;
		border: 1px solid var(--background-modifier-border);
		border-radius: 8px;
		background: var(--background-secondary);
	}

	.lumina-batch-config-section :global(.lumina-batch-card__header) {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
	}

	.lumina-batch-config-section :global(.lumina-batch-card__header h3) {
		margin: 0;
		font-size: 13px;
		font-weight: 600;
	}

	.lumina-batch-recipe-desc {
		font-size: 11px;
		color: var(--text-muted);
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

	.lumina-batch-config-section :global(.lumina-batch-btn),
	.lumina-batch-btn-ghost {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		padding: 5px 10px;
		border-radius: 6px;
		font-size: 12px;
		cursor: pointer;
	}

	.lumina-batch-config-section :global(.lumina-batch-btn:disabled),
	.lumina-batch-btn-ghost:disabled,
	.lumina-batch-start-btn:disabled {
		opacity: 0.55;
		cursor: not-allowed;
	}

	.lumina-batch-btn-ghost {
		border: none;
		background: transparent;
		color: var(--text-muted);
	}

	.lumina-batch-btn-ghost:hover:not(:disabled) {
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
		.lumina-batch-config-section.is-empty-queue {
			flex: none;
			min-height: auto;
		}

		.lumina-batch-setup-grid {
			flex: none;
			max-height: none;
			overflow-y: visible;
		}

		.lumina-batch-setup-grid.has-queue {
			max-height: 220px;
			overflow-y: auto;
		}
	}

	:global(body.is-mobile) .lumina-batch-start-btn {
		flex-wrap: wrap;
		max-width: 100%;
		min-height: 30px;
		height: auto;
	}

	:global(body.is-mobile) .lumina-batch-config-section :global(button:not(.lumina-folder-select__icon-btn)),
	:global(body.is-mobile) .lumina-batch-recipes-bar :global(button) {
		height: auto;
		min-height: 28px;
		box-shadow: none;
	}

	:global(body.is-mobile) .lumina-batch-recipe-tab,
	:global(body.is-mobile) .lumina-batch-config-section :global(.lumina-batch-btn),
	:global(body.is-mobile) .lumina-batch-btn-ghost {
		padding: 4px 10px;
		line-height: 1.2;
	}

	:global(body.is-mobile) .lumina-batch-config-section :global(input:not([type="checkbox"]):not([type="radio"]):not([type="range"])) {
		height: auto;
		min-height: 28px;
		padding-top: 3px;
		padding-bottom: 3px;
	}

	@container (max-width: 720px) {
		.lumina-batch-config-section.is-empty-queue {
			flex: none;
			min-height: auto;
		}

		.lumina-batch-setup-grid {
			flex: none;
			max-height: none;
			overflow-y: visible;
		}

		.lumina-batch-setup-grid.has-queue {
			max-height: 220px;
			overflow-y: auto;
		}

		.lumina-batch-setup-footer {
			flex-wrap: wrap;
		}
	}
</style>

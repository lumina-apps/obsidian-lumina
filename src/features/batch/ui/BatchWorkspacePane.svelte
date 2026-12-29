<script lang="ts">
	import type LuminaPlugin from "../../../main";
	import {
		batchQueueCounts,
		batchStore,
		setBatchSelectedPath,
		updateBatchQueueItem,
	} from "../../../core/store/batchStore";
	import {
		FREE_MAX_BATCH_FILES,
		hasProFeature,
	} from "../../../core/store/entitlementStore";
	import type {
		BatchDiffLine,
		BatchHistoryEntry,
		BatchQueueItem,
	} from "../../../shared/types/batch.types";
	import type { BatchStudioController } from "../batchController";
	import BatchItemInspector from "./BatchItemInspector.svelte";
	import BatchProgressBar from "./BatchProgressBar.svelte";
	import BatchQueueList from "./BatchQueueList.svelte";

	let {
		plugin,
		controller,
		isCompactMobile,
		mobileWorkspacePane = $bindable(),
		effectiveMobileWorkspacePane,
		filteredQueue,
		stagedItems,
		allStagedSelected,
		selectedItem,
		selectedLineDiff,
		progressPercent,
		activeRollbackEntry,
		activeRunRecipeDef,
		isRunRecipeDifferent = false,
		onOpenNote,
	}: {
		plugin: LuminaPlugin;
		controller: BatchStudioController;
		isCompactMobile: boolean;
		mobileWorkspacePane: "list" | "detail";
		effectiveMobileWorkspacePane: "list" | "detail" | null;
		filteredQueue: BatchQueueItem[];
		stagedItems: BatchQueueItem[];
		allStagedSelected: boolean;
		selectedItem: BatchQueueItem | null;
		selectedLineDiff: BatchDiffLine[];
		progressPercent: number;
		activeRollbackEntry: BatchHistoryEntry | null;
		activeRunRecipeDef?: { iconName: string; label: string };
		isRunRecipeDifferent?: boolean;
		onOpenNote: (path: string) => void;
	} = $props();

	const state = $derived($batchStore);
	const counts = $derived($batchQueueCounts);
	const isProBatch = hasProFeature("batch-studio");
	const isBulkApplyLocked = $derived(!$isProBatch && counts.selectedStaged > FREE_MAX_BATCH_FILES);
	const isItemApplying = $derived(
		state.isApplying ||
			(selectedItem ? state.applyingPaths.includes(selectedItem.path) : false),
	);

	let newTagInput = $state("");
	let confirmRollbackId = $state<string | null>(null);
	let lockedBannerDismissed = $state(false);

	$effect(() => {
		// 새 배치 실행이 시작되면 무료 제한 안내 배너 닫힘 상태를 초기화합니다.
		if (state.runState === "running") {
			lockedBannerDismissed = false;
		}
	});

	$effect(() => {
		// 선택 노트가 바뀌면(수동 클릭·수락/거절 자동 이동 포함) 입력 중이던 태그 초안을 초기화합니다.
		void state.selectedPath;
		newTagInput = "";
	});

	/** 큐 항목을 선택하고, 좁은 모바일 화면에서는 상세 검수 패널로 전환합니다. */
	function handleSelectQueueItem(path: string): void {
		setBatchSelectedPath(path);
		if (isCompactMobile) {
			mobileWorkspacePane = "detail";
		}
	}

	function toggleSelectAllStaged(): void {
		const nextVal = !allStagedSelected;
		for (const item of stagedItems) {
			updateBatchQueueItem(item.path, { selected: nextVal });
		}
	}

	function handleRemoveTag(item: BatchQueueItem, tagToRemove: string): void {
		if (!item.proposed?.afterTags) return;
		const nextTags = item.proposed.afterTags.filter((t) => t !== tagToRemove);
		controller.updateProposedFrontmatter(item.path, { afterTags: nextTags });
	}

	function handleAddTag(item: BatchQueueItem): void {
		const cleaned = newTagInput.trim().replace(/^#+/, "").trim();
		if (!cleaned) return;
		const current = item.proposed?.afterTags ?? [];
		if (!current.some((t) => t.toLowerCase() === cleaned.toLowerCase())) {
			controller.updateProposedFrontmatter(item.path, {
				afterTags: [...current, cleaned],
			});
		}
		newTagInput = "";
	}
</script>

{#if state.queue.length > 0}
	<div class="lumina-batch-workspace-shell">
		<BatchProgressBar
			{controller}
			runState={state.runState}
			doneCount={counts.done}
			totalCount={counts.total}
			queuedCount={counts.queued}
			stagedCount={counts.staged}
			cancelledCount={counts.cancelled}
			lockedCount={counts.locked}
			failedCount={counts.failed}
			{progressPercent}
			rateLimitCountdownSec={state.rateLimitCountdownSec}
			isProBatch={$isProBatch}
			isApplying={state.isApplying}
			{activeRollbackEntry}
			runRecipeLabel={activeRunRecipeDef?.label}
			runRecipeIcon={activeRunRecipeDef?.iconName}
			{isRunRecipeDifferent}
			bind:confirmRollbackId
		/>

		<section
			class="lumina-batch-workbench"
			class:is-mobile-list={effectiveMobileWorkspacePane === "list"}
			class:is-mobile-detail={effectiveMobileWorkspacePane === "detail"}
		>
			<BatchQueueList
				{plugin}
				queueFilter={state.queueFilter}
				selectedPath={state.selectedPath}
				runState={state.runState}
				{counts}
				{filteredQueue}
				hasStagedItems={stagedItems.length > 0}
				{allStagedSelected}
				isProBatch={$isProBatch}
				bind:lockedBannerDismissed
				onSelectQueueItem={handleSelectQueueItem}
				onToggleSelectAllStaged={toggleSelectAllStaged}
			/>

			<BatchItemInspector
				{plugin}
				{controller}
				{isCompactMobile}
				{selectedItem}
				{selectedLineDiff}
				isProBatch={$isProBatch}
				lockedCount={counts.locked}
				selectedStagedCount={counts.selectedStaged}
				isApplying={state.isApplying}
				{isItemApplying}
				{isBulkApplyLocked}
				bind:newTagInput
				onBackToList={() => (mobileWorkspacePane = "list")}
				{onOpenNote}
				onRemoveTag={handleRemoveTag}
				onAddTag={handleAddTag}
			/>
		</section>
	</div>
{/if}

<style>
	.lumina-batch-workspace-shell {
		display: flex;
		flex-direction: column;
		flex: 1;
		min-height: 0;
	}

	.lumina-batch-workspace-shell :global(.lumina-batch-tab-icon) {
		display: inline-flex;
		align-items: center;
		width: 14px;
		height: 14px;
	}

	.lumina-batch-workspace-shell :global(.lumina-batch-tab-icon svg) {
		width: 14px;
		height: 14px;
	}

	.lumina-batch-workbench {
		display: grid;
		grid-template-columns: minmax(240px, 320px) 1fr;
		flex: 1;
		min-height: 0;
		overflow: hidden;
	}

	.lumina-batch-workspace-shell :global(.lumina-batch-btn),
	.lumina-batch-workspace-shell :global(.lumina-batch-btn-ghost) {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		padding: 5px 10px;
		border-radius: 6px;
		font-size: 12px;
		cursor: pointer;
	}

	.lumina-batch-workspace-shell :global(.lumina-batch-btn:disabled),
	.lumina-batch-workspace-shell :global(.lumina-batch-btn-ghost:disabled) {
		opacity: 0.55;
		cursor: not-allowed;
	}

	.lumina-batch-workspace-shell :global(.lumina-batch-btn-ghost) {
		border: none;
		background: transparent;
		color: var(--text-muted);
	}

	.lumina-batch-workspace-shell :global(.lumina-batch-btn-ghost:hover:not(:disabled)) {
		color: var(--text-normal);
		background: var(--background-modifier-hover);
	}

	.lumina-batch-workspace-shell :global(.lumina-batch-status-pill) {
		padding: 2px 8px;
		border-radius: 999px;
		font-size: 11px;
		font-weight: 600;
		background: var(--background-primary-alt);
		color: var(--text-muted);
	}

	.lumina-batch-workspace-shell :global(.lumina-batch-status-pill.is-running),
	.lumina-batch-workspace-shell :global(.lumina-batch-status-pill.is-staged) {
		background: rgba(var(--color-accent-rgb, 139, 92, 246), 0.15);
		color: var(--interactive-accent);
	}

	.lumina-batch-workspace-shell :global(.lumina-batch-status-pill.is-applied),
	.lumina-batch-workspace-shell :global(.lumina-batch-status-pill.is-completed) {
		background: rgba(16, 185, 129, 0.15);
		color: var(--color-green);
	}

	.lumina-batch-workspace-shell :global(.lumina-batch-status-pill.is-failed) {
		background: rgba(239, 68, 68, 0.15);
		color: var(--text-error);
	}

	.lumina-batch-workspace-shell :global(.lumina-batch-status-pill.is-locked) {
		background: color-mix(in srgb, var(--interactive-accent) 14%, transparent);
		color: var(--interactive-accent);
	}

	@media (max-width: 720px) {
		.lumina-batch-workbench {
			grid-template-columns: 1fr;
			grid-template-rows: 200px minmax(160px, 1fr);
			min-height: 360px;
			flex-shrink: 0;
		}
	}

	:global(body.is-mobile) .lumina-batch-workspace-shell :global(button) {
		height: auto;
		min-height: 28px;
		box-shadow: none;
	}

	:global(body.is-mobile) .lumina-batch-workspace-shell :global(.lumina-batch-btn),
	:global(body.is-mobile) .lumina-batch-workspace-shell :global(.lumina-batch-btn-ghost) {
		padding: 4px 10px;
		line-height: 1.2;
	}

	@container (max-width: 720px) {
		.lumina-batch-workbench {
			grid-template-columns: 1fr;
			grid-template-rows: 200px minmax(160px, 1fr);
			min-height: 360px;
			flex-shrink: 0;
		}
	}

	/* 좁은 모바일 화면 작업 공간 목록/상세(Master-Detail) 전환 레이아웃 */
	:global(body.is-mobile) .lumina-batch-workbench.is-mobile-list,
	:global(body.is-mobile) .lumina-batch-workbench.is-mobile-detail {
		grid-template-columns: 1fr;
		grid-template-rows: minmax(0, 1fr);
		min-height: 280px;
		flex: 1 1 auto;
	}

	:global(body.is-mobile) .lumina-batch-workbench.is-mobile-list :global(.lumina-batch-inspector-pane),
	:global(body.is-mobile) .lumina-batch-workbench.is-mobile-detail :global(.lumina-batch-queue-pane) {
		display: none;
	}

	:global(body.is-mobile) .lumina-batch-workbench.is-mobile-list :global(.lumina-batch-queue-pane) {
		border-right: none;
		border-bottom: none;
	}
</style>

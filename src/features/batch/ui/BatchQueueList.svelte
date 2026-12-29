<script lang="ts">
	import type LuminaPlugin from "../../../main";
	import {
		patchBatchState,
		updateBatchQueueItem,
	} from "../../../core/store/batchStore";
	import { FREE_MAX_BATCH_FILES } from "../../../core/store/entitlementStore";
	import { tStore } from "../../../shared/locales/index";
	import type {
		BatchQueueFilter,
		BatchQueueItem,
	} from "../../../shared/types/batch.types";
	import { icon } from "../../../shared/utils/iconAction";
	import { openProUpgradeModal } from "../../../shared/utils/proUpgradeModal";

	let {
		plugin,
		queueFilter,
		selectedPath,
		runState,
		counts,
		filteredQueue,
		hasStagedItems,
		allStagedSelected,
		isProBatch,
		lockedBannerDismissed = $bindable(false),
		onSelectQueueItem,
		onToggleSelectAllStaged,
	}: {
		plugin: LuminaPlugin;
		queueFilter: BatchQueueFilter;
		selectedPath: string | null;
		runState: "idle" | "running" | "paused" | "completed";
		counts: {
			total: number;
			staged: number;
			applied: number;
			rejected: number;
			skipped: number;
			failed: number;
			locked: number;
		};
		filteredQueue: BatchQueueItem[];
		hasStagedItems: boolean;
		allStagedSelected: boolean;
		isProBatch: boolean;
		lockedBannerDismissed: boolean;
		onSelectQueueItem: (path: string) => void;
		onToggleSelectAllStaged: () => void;
	} = $props();

	function getStatusIcon(status: BatchQueueItem["status"]): string {
		switch (status) {
			case "queued":
				return "clock";
			case "running":
				return "loader";
			case "staged":
				return "eye";
			case "applied":
				return "check-circle";
			case "rejected":
				return "x-circle";
			case "skipped":
				return "skip-forward";
			case "failed":
				return "alert-triangle";
			case "locked":
				return "lock";
		}
	}

	const filterTabs = $derived.by(() => {
		const tabs: Array<{ id: BatchQueueFilter; label: string; count: number }> = [
			{ id: "all", label: $tStore("batchStudio.queue.tabAll"), count: counts.total + counts.locked },
			{ id: "staged", label: $tStore("batchStudio.queue.tabStaged"), count: counts.staged },
			{ id: "applied", label: $tStore("batchStudio.queue.tabApplied"), count: counts.applied },
		];
		if (counts.rejected > 0 || queueFilter === "rejected") {
			tabs.push({
				id: "rejected",
				label: $tStore("batchStudio.queue.tabRejected"),
				count: counts.rejected,
			});
		}
		tabs.push(
			{ id: "skipped", label: $tStore("batchStudio.queue.tabSkipped"), count: counts.skipped },
			{ id: "failed", label: $tStore("batchStudio.queue.tabFailed"), count: counts.failed },
		);
		return tabs;
	});

	// 거절됨 탭에서 마지막 항목을 거절 취소해 빈 탭이 되면 검토 대기(또는 전체) 탭으로 자동 복귀합니다.
	$effect(() => {
		if (queueFilter === "rejected" && counts.rejected === 0) {
			patchBatchState({ queueFilter: counts.staged > 0 ? "staged" : "all" });
		}
	});
</script>

<aside class="lumina-batch-queue-pane">
	<div class="lumina-batch-queue-filters">
		{#each filterTabs as tab (tab.id)}
			<button
				type="button"
				class="lumina-batch-filter-tab"
				class:is-active={queueFilter === tab.id}
				onclick={() => patchBatchState({ queueFilter: tab.id })}
			>
				<span>{tab.label}</span>
				<span class="lumina-batch-filter-tab__cnt">{tab.count}</span>
			</button>
		{/each}
	</div>

	{#if hasStagedItems}
		<div class="lumina-batch-queue-bulkbar">
			<button
				type="button"
				class="lumina-batch-btn-ghost"
				onclick={onToggleSelectAllStaged}
			>
				{allStagedSelected
					? $tStore("batchStudio.queue.deselectAll")
					: $tStore("batchStudio.queue.selectAll")}
			</button>
		</div>
	{/if}

	{#if !isProBatch && runState === "completed" && counts.locked > 0 && !lockedBannerDismissed}
		<div class="lumina-batch-pro-hint">
			<span class="lumina-batch-pro-hint__text">
				✦ {$tStore("batchStudio.proCompletedBanner", {
					free: FREE_MAX_BATCH_FILES,
					locked: counts.locked,
				})}
			</span>
			<div class="lumina-batch-pro-hint__actions">
				<button
					type="button"
					class="lumina-batch-pro-hint__cta"
					onclick={() =>
						openProUpgradeModal(plugin.app, {
							focusFeature: "batch-studio",
							reasonMessage: $tStore("proUpgrade.contextBatchLocked", {
								count: counts.locked,
							}),
							forceModal: true,
						})}
				>
					{$tStore("batchStudio.proCompletedBannerCta")}
				</button>
				<button
					type="button"
					class="lumina-batch-pro-hint__close"
					aria-label={$tStore("common.close")}
					onclick={() => (lockedBannerDismissed = true)}
				>
					<span use:icon={"x"}></span>
				</button>
			</div>
		</div>
	{/if}

	<div class="lumina-batch-queue-list">
		{#each filteredQueue as item (item.path)}
			<div
				class="lumina-batch-queue-item"
				class:is-selected={selectedPath === item.path}
				class:is-locked={item.status === "locked"}
				role="button"
				tabindex="0"
				onclick={() => onSelectQueueItem(item.path)}
				onkeydown={(e) => {
					if (e.key === "Enter" || e.key === " ") {
						e.preventDefault();
						onSelectQueueItem(item.path);
					}
				}}
			>
				<input
					type="checkbox"
					checked={item.selected}
					disabled={item.status !== "staged"}
					onclick={(e) => e.stopPropagation()}
					onchange={(e) =>
						updateBatchQueueItem(item.path, {
							selected: (e.currentTarget as HTMLInputElement).checked,
						})}
				/>
				<span
					class="lumina-batch-queue-item__icon is-{item.status}"
					use:icon={getStatusIcon(item.status)}
				></span>
				<div class="lumina-batch-queue-item__body">
					<div class="lumina-batch-queue-item__name">{item.basename}</div>
					<div class="lumina-batch-queue-item__path">{item.path}</div>
				</div>
				{#if item.status === "locked"}
					<span class="lumina-batch-queue-item__badge is-pro">PRO</span>
				{:else if item.proposed?.summaryText}
					<span class="lumina-batch-queue-item__badge">
						{item.proposed.summaryText}
					</span>
				{/if}
			</div>
		{/each}
	</div>
</aside>

<style>
	.lumina-batch-queue-pane {
		display: flex;
		flex-direction: column;
		border-right: 1px solid var(--background-modifier-border);
		background: var(--background-secondary);
		min-height: 0;
	}

	.lumina-batch-queue-filters {
		display: flex;
		flex-wrap: wrap;
		gap: 4px;
		padding: 8px;
		border-bottom: 1px solid var(--background-modifier-border);
	}

	.lumina-batch-filter-tab {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		padding: 3px 7px;
		border-radius: 5px;
		border: 1px solid transparent;
		background: transparent;
		color: var(--text-muted);
		font-size: 11px;
		cursor: pointer;
	}

	.lumina-batch-filter-tab.is-active {
		background: var(--background-primary);
		border-color: var(--background-modifier-border);
		color: var(--text-normal);
		font-weight: 600;
	}

	.lumina-batch-filter-tab__cnt {
		opacity: 0.75;
	}

	.lumina-batch-queue-bulkbar {
		padding: 4px 8px;
		border-bottom: 1px solid var(--background-modifier-border);
	}

	.lumina-batch-pro-hint {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		padding: 7px 10px;
		border-bottom: 1px solid color-mix(in srgb, var(--interactive-accent) 30%, transparent);
		background: color-mix(in srgb, var(--interactive-accent) 9%, var(--background-primary));
		font-size: 11px;
		line-height: 1.35;
		color: var(--text-normal);
	}

	.lumina-batch-pro-hint__text {
		flex: 1;
		min-width: 0;
	}

	.lumina-batch-pro-hint__actions {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		flex-shrink: 0;
	}

	.lumina-batch-pro-hint__cta {
		height: 24px;
		padding: 0 8px;
		border-radius: 5px;
		border: 1px solid var(--interactive-accent);
		background: var(--interactive-accent);
		color: var(--text-on-accent);
		font-size: 11px;
		font-weight: 600;
		cursor: pointer;
		white-space: nowrap;
	}

	.lumina-batch-pro-hint__close {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 22px;
		height: 22px;
		padding: 0;
		border: none;
		border-radius: 4px;
		background: transparent;
		color: var(--text-muted);
		cursor: pointer;
	}

	.lumina-batch-pro-hint__close:hover {
		color: var(--text-normal);
		background: var(--background-modifier-hover);
	}

	.lumina-batch-pro-hint__close :global(svg) {
		width: 12px;
		height: 12px;
	}

	.lumina-batch-queue-list {
		flex: 1;
		overflow-y: auto;
		padding: 4px;
	}

	.lumina-batch-queue-item {
		display: flex;
		align-items: center;
		gap: 7px;
		padding: 7px 8px;
		border-radius: 6px;
		cursor: pointer;
	}

	.lumina-batch-queue-item:hover {
		background: var(--background-modifier-hover);
	}

	.lumina-batch-queue-item.is-selected {
		background: var(--background-primary);
		outline: 1px solid var(--interactive-accent);
	}

	.lumina-batch-queue-item.is-locked {
		opacity: 0.65;
	}

	.lumina-batch-queue-item__icon {
		display: inline-flex;
		flex-shrink: 0;
		width: 14px;
		height: 14px;
	}

	.lumina-batch-queue-item__icon :global(svg) {
		width: 14px;
		height: 14px;
	}

	.lumina-batch-queue-item__icon.is-staged {
		color: var(--interactive-accent);
	}
	.lumina-batch-queue-item__icon.is-applied {
		color: var(--color-green);
	}
	.lumina-batch-queue-item__icon.is-failed {
		color: var(--text-error);
	}
	.lumina-batch-queue-item__icon.is-locked {
		color: var(--text-muted);
	}

	.lumina-batch-queue-item__body {
		flex: 1;
		min-width: 0;
	}

	.lumina-batch-queue-item__name {
		font-size: 12px;
		font-weight: 500;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.lumina-batch-queue-item__path {
		font-size: 10px;
		color: var(--text-muted);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.lumina-batch-queue-item__badge {
		padding: 1px 5px;
		border-radius: 4px;
		font-size: 10px;
		background: var(--background-primary-alt);
		color: var(--text-muted);
		white-space: nowrap;
	}

	.lumina-batch-queue-item__badge.is-pro {
		background: color-mix(in srgb, var(--interactive-accent) 16%, transparent);
		color: var(--interactive-accent);
		font-weight: 700;
	}

	@media (max-width: 720px) {
		.lumina-batch-queue-pane {
			border-right: none;
			border-bottom: 1px solid var(--background-modifier-border);
		}
	}

	:global(body.is-mobile) .lumina-batch-filter-tab {
		padding: 4px 10px;
		line-height: 1.2;
	}

	@container (max-width: 720px) {
		.lumina-batch-queue-pane {
			border-right: none;
			border-bottom: 1px solid var(--background-modifier-border);
		}
	}
</style>

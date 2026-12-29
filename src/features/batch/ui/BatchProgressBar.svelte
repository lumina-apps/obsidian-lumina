<script lang="ts">
	import { tStore } from "../../../shared/locales/index";
	import type { BatchHistoryEntry } from "../../../shared/types/batch.types";
	import { icon } from "../../../shared/utils/iconAction";
	import { useConfirmState } from "../../../shared/utils/useConfirmState.svelte.ts";
	import type { BatchStudioController } from "../batchController";

	let {
		controller,
		runState,
		doneCount,
		totalCount,
		queuedCount = 0,
		stagedCount = 0,
		cancelledCount,
		lockedCount,
		failedCount,
		progressPercent,
		rateLimitCountdownSec,
		isProBatch,
		isApplying = false,
		activeRollbackEntry,
		runRecipeLabel,
		runRecipeIcon,
		isRunRecipeDifferent = false,
		confirmRollbackId = $bindable<string | null>(null),
	}: {
		controller: BatchStudioController;
		runState: "idle" | "running" | "paused" | "completed";
		doneCount: number;
		totalCount: number;
		queuedCount?: number;
		stagedCount?: number;
		cancelledCount: number;
		lockedCount: number;
		failedCount: number;
		progressPercent: number;
		rateLimitCountdownSec: number | null;
		isProBatch: boolean;
		isApplying?: boolean;
		activeRollbackEntry: BatchHistoryEntry | null;
		runRecipeLabel?: string;
		runRecipeIcon?: string;
		isRunRecipeDifferent?: boolean;
		confirmRollbackId: string | null;
	} = $props();

	let rollingBackId = $state<string | null>(null);
	const clearConfirm = useConfirmState();
	const pendingClearCount = $derived(stagedCount + cancelledCount);

	$effect(() => {
		if (
			runState === "running" ||
			runState === "paused" ||
			isApplying ||
			confirmRollbackId !== null
		) {
			clearConfirm.reset();
		}
	});

	/** 미완료 항목(검수 대기·중단)이 남아 있으면 인라인 확인 후, 없으면 즉시 하단 작업 결과를 닫습니다. */
	function requestClearResults(): void {
		if (isApplying || rollingBackId !== null) return;
		confirmRollbackId = null;
		clearConfirm.confirmOrArm(() => {
			controller.clearCompletedQueue();
		}, pendingClearCount > 0);
	}

	/** 중복 클릭으로 동일 스냅샷이 동시 복원되지 않도록 잠금 상태로 롤백을 실행합니다. */
	async function handleConfirmRollback(historyId: string): Promise<void> {
		if (rollingBackId !== null) return;
		confirmRollbackId = null;
		rollingBackId = historyId;
		try {
			await controller.rollbackHistoryEntry(historyId);
		} finally {
			if (rollingBackId === historyId) {
				rollingBackId = null;
			}
		}
	}
</script>

<section class="lumina-batch-progress-bar-wrap">
	<div class="lumina-batch-progress-meta">
		<div class="lumina-batch-progress-meta__left">
			{#if runRecipeLabel}
				<span
					class="lumina-batch-run-recipe-badge"
					class:is-different={isRunRecipeDifferent}
				>
					{#if runRecipeIcon}
						<span class="lumina-batch-tab-icon" use:icon={runRecipeIcon}></span>
					{/if}
					<span>{runRecipeLabel}</span>
				</span>
			{/if}
			<span class="lumina-batch-status-pill is-{runState}">
				{#if runState === "running"}
					{$tStore("batchStudio.execution.statusRunning")}
				{:else if runState === "paused"}
					{$tStore("batchStudio.execution.statusPaused")}
				{:else if runState === "completed"}
					{$tStore("batchStudio.execution.statusCompleted")}
				{:else}
					{$tStore("batchStudio.execution.statusIdle")}
				{/if}
			</span>
			<span class="lumina-batch-progress-text">
				{$tStore("batchStudio.execution.progressSummary", {
					done: doneCount,
					total: totalCount,
					percent: progressPercent,
				})}
			</span>
			{#if rateLimitCountdownSec !== null}
				<span class="lumina-batch-rate-limit">
					{$tStore("batchStudio.execution.rateLimitWaiting", {
						seconds: rateLimitCountdownSec,
					})}
				</span>
			{/if}
		</div>

		<div class="lumina-batch-progress-actions">
			{#if runState === "running"}
				<button type="button" class="lumina-batch-btn" onclick={() => controller.pauseBatch()}>
					<span class="lumina-batch-tab-icon" use:icon={"pause"}></span>
					<span>{$tStore("common.pause")}</span>
				</button>
				<button type="button" class="mod-warning" onclick={() => controller.cancelBatch()}>
					<span class="lumina-batch-tab-icon" use:icon={"square"}></span>
					<span>{$tStore("batchStudio.execution.cancelBtn")}</span>
				</button>
			{:else if runState === "paused"}
				<button type="button" class="mod-cta" onclick={() => controller.resumeBatch()}>
					<span class="lumina-batch-tab-icon" use:icon={"play"}></span>
					<span>{$tStore("common.resume")}</span>
				</button>
				<button type="button" class="mod-warning" onclick={() => controller.cancelBatch()}>
					<span class="lumina-batch-tab-icon" use:icon={"square"}></span>
					<span>{$tStore("batchStudio.execution.cancelBtn")}</span>
				</button>
			{:else}
				{#if runState === "idle" && queuedCount > 0}
					<button
						type="button"
						class="mod-cta"
						onclick={() => void controller.runQueuedItems()}
					>
						<span class="lumina-batch-tab-icon" use:icon={"play"}></span>
						<span>
							{$tStore("batchStudio.execution.runQueuedBtn", {
								count: queuedCount,
							})}
						</span>
					</button>
				{/if}
				{#if cancelledCount > 0}
					<button
						type="button"
						class="mod-cta"
						onclick={() => void controller.resumeCancelledItems()}
					>
						<span class="lumina-batch-tab-icon" use:icon={"play"}></span>
						<span>
							{$tStore("batchStudio.execution.resumeCancelledBtn", {
								count: cancelledCount,
							})}
						</span>
					</button>
				{/if}
				{#if isProBatch && lockedCount > 0}
					<button
						type="button"
						class="mod-cta"
						onclick={() => void controller.runLockedItems()}
					>
						<span class="lumina-batch-tab-icon" use:icon={"play"}></span>
						<span>
							{$tStore("batchStudio.execution.runLockedBtn", {
								count: lockedCount,
							})}
						</span>
					</button>
				{/if}
				{#if activeRollbackEntry}
					{#if rollingBackId === activeRollbackEntry.id}
						<button type="button" class="lumina-batch-btn" disabled>
							<span class="lumina-batch-tab-icon" use:icon={"rotate-ccw"}></span>
							<span>{$tStore("batchStudio.history.rollingBackBtn")}</span>
						</button>
					{:else if confirmRollbackId === activeRollbackEntry.id}
						<div class="lumina-batch-confirm-inline">
							<span class="lumina-batch-confirm-inline__text">
								{$tStore("batchStudio.history.rollbackConfirm", {
									count: activeRollbackEntry.snapshots.length,
								})}
							</span>
							<button
								type="button"
								class="mod-warning"
								disabled={rollingBackId !== null}
								onclick={() => void handleConfirmRollback(activeRollbackEntry.id)}
							>
								{$tStore("batchStudio.history.rollbackBtn")}
							</button>
							<button
								type="button"
								disabled={rollingBackId !== null}
								onclick={() => (confirmRollbackId = null)}
							>
								{$tStore("common.cancel")}
							</button>
						</div>
					{:else}
						<button
							type="button"
							class="lumina-batch-btn"
							disabled={rollingBackId !== null}
							onclick={() => {
								clearConfirm.reset();
								confirmRollbackId = activeRollbackEntry.id;
							}}
						>
							<span class="lumina-batch-tab-icon" use:icon={"rotate-ccw"}></span>
							<span>
								{$tStore("batchStudio.history.rollbackBtn")} ({activeRollbackEntry.snapshots.length})
							</span>
						</button>
					{/if}
				{/if}
				{#if failedCount > 0}
					<button
						type="button"
						class="lumina-batch-btn"
						onclick={() => void controller.retryFailedItems()}
					>
						<span class="lumina-batch-tab-icon" use:icon={"refresh-cw"}></span>
						<span>
							{$tStore("batchStudio.execution.retryFailedBtn", {
								count: failedCount,
							})}
						</span>
					</button>
				{/if}
				{#if clearConfirm.confirming}
					<div class="lumina-batch-confirm-inline">
						<span class="lumina-batch-confirm-inline__text">
							{$tStore("batchStudio.execution.confirmClearResults", {
								count: pendingClearCount,
							})}
						</span>
						<button
							type="button"
							class="mod-warning"
							disabled={isApplying || rollingBackId !== null}
							onclick={() => {
								clearConfirm.reset();
								controller.clearCompletedQueue();
							}}
						>
							{$tStore("batchStudio.execution.clearResultsBtn")}
						</button>
						<button
							type="button"
							disabled={isApplying || rollingBackId !== null}
							onclick={() => clearConfirm.reset()}
						>
							{$tStore("common.cancel")}
						</button>
					</div>
				{:else}
					<button
						type="button"
						class="lumina-batch-btn-ghost lumina-batch-clear-results-btn"
						disabled={isApplying || rollingBackId !== null}
						title={$tStore("batchStudio.execution.clearResultsBtn")}
						onclick={requestClearResults}
					>
						<span class="lumina-batch-tab-icon" use:icon={"x"}></span>
						<span>{$tStore("batchStudio.execution.clearResultsBtn")}</span>
					</button>
				{/if}
			{/if}
		</div>
	</div>

	<div class="lumina-batch-progress-track">
		<div class="lumina-batch-progress-fill" style={`width: ${progressPercent}%`}></div>
	</div>
</section>

<style>
	.lumina-batch-progress-bar-wrap {
		padding: 8px 16px;
		border-bottom: 1px solid var(--background-modifier-border);
		background: var(--background-secondary);
		flex-shrink: 0;
	}

	.lumina-batch-progress-meta {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 10px;
		margin-bottom: 6px;
	}

	.lumina-batch-progress-meta__left,
	.lumina-batch-progress-actions {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 8px;
	}

	.lumina-batch-run-recipe-badge {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		padding: 2px 8px;
		border-radius: 6px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-primary);
		color: var(--text-normal);
		font-size: 11px;
		font-weight: 600;
		white-space: nowrap;
	}

	.lumina-batch-run-recipe-badge.is-different {
		border-color: color-mix(in srgb, var(--text-warning) 55%, var(--background-modifier-border));
		background: color-mix(in srgb, var(--text-warning) 12%, var(--background-primary));
		color: var(--text-warning);
	}

	.lumina-batch-progress-text {
		font-size: 12px;
		font-weight: 500;
	}

	.lumina-batch-rate-limit {
		font-size: 11px;
		color: var(--text-warning);
	}

	.lumina-batch-progress-track {
		width: 100%;
		height: 5px;
		border-radius: 999px;
		background: var(--background-modifier-border);
		overflow: hidden;
	}

	.lumina-batch-progress-fill {
		height: 100%;
		background: var(--interactive-accent);
		transition: width 0.2s ease;
	}

	.lumina-batch-confirm-inline {
		display: flex;
		align-items: center;
		gap: 6px;
		font-size: 12px;
	}

	.lumina-batch-confirm-inline__text {
		color: var(--text-warning);
	}

	@container (max-width: 720px) {
		.lumina-batch-progress-meta,
		.lumina-batch-confirm-inline {
			flex-wrap: wrap;
		}
	}
</style>

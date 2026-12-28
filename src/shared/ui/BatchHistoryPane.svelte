<script lang="ts">
	import { tStore } from "../locales/index";
	import type {
		BatchHistoryEntry,
		BatchRecipeId,
	} from "../types/batch.types";
	import { icon } from "../utils/iconAction";
	import { useConfirmKey } from "../utils/useConfirmState.svelte.ts";

	let {
		history,
		getRecipeLabel,
		formatTimestamp,
		onRollback,
	}: {
		history: BatchHistoryEntry[];
		getRecipeLabel?: (recipeId: BatchRecipeId) => string;
		formatTimestamp?: (ts: number) => string;
		onRollback: (historyId: string) => Promise<number>;
	} = $props();

	/** 레시피 ID를 표시용 다국어 라벨로 변환하는 기본 포매터 */
	function defaultGetRecipeLabel(recipeId: BatchRecipeId): string {
		switch (recipeId) {
			case "frontmatter":
				return $tStore("batchStudio.recipes.frontmatter");
			case "autolink":
				return $tStore("batchStudio.recipes.autolink");
			case "summary-callout":
				return $tStore("batchStudio.recipes.summaryCallout");
			case "custom-prompt":
				return $tStore("batchStudio.recipes.customPrompt");
			case "folder-move":
				return $tStore("batchStudio.recipes.folderMove");
		}
	}

	/** 타임스탬프를 로컬 날짜/시간 문자열로 변환하는 기본 포매터 */
	function defaultFormatTimestamp(ts: number): string {
		return new Date(ts).toLocaleString();
	}

	const rollbackConfirm = useConfirmKey<string>();
	let rollingBackId = $state<string | null>(null);

	/** 중복 클릭으로 동일 스냅샷이 동시 복원되지 않도록 잠금 상태로 롤백을 실행합니다. */
	async function handleConfirmRollback(historyId: string): Promise<void> {
		if (rollingBackId !== null) return;
		rollbackConfirm.reset();
		rollingBackId = historyId;
		try {
			await onRollback(historyId);
		} finally {
			if (rollingBackId === historyId) {
				rollingBackId = null;
			}
		}
	}
</script>

<section class="lumina-batch-history-pane">
	{#if history.length === 0}
		<div class="lumina-batch-empty">
			<span class="lumina-batch-empty__icon" use:icon={"history"}></span>
			<p>{$tStore("batchStudio.history.emptyHistory")}</p>
		</div>
	{:else}
		<div class="lumina-batch-history-list">
			{#each history as entry (entry.id)}
				<div class="lumina-batch-history-card">
					<div class="lumina-batch-history-card__top">
						<div>
							<div class="lumina-batch-history-card__title">
								{#if entry.source === "watch"}
									<span class="lumina-batch-queue-item__badge is-pro">
										{$tStore("batchStudio.history.watchBadge")}{entry.ruleName ? ` · ${entry.ruleName}` : ""}
									</span>
								{:else if entry.source === "orphan"}
									<span class="lumina-batch-queue-item__badge is-pro">
										{$tStore("batchStudio.history.orphanBadge")}
									</span>
								{:else if entry.source === "health"}
									<span class="lumina-batch-queue-item__badge is-pro">
										{$tStore("batchStudio.history.healthBadge")}
									</span>
								{/if}
								{(entry.source === "orphan" || entry.source === "health") && entry.actionLabel
									? entry.actionLabel
									: $tStore("batchStudio.history.batchSummary", {
											recipe: (getRecipeLabel ?? defaultGetRecipeLabel)(entry.recipeId),
											count: entry.appliedCount,
										})}
							</div>
							<div class="lumina-batch-history-card__meta">
								{(formatTimestamp ?? defaultFormatTimestamp)(entry.timestamp)}
							</div>
						</div>

						<div>
							{#if entry.rolledBack}
								<span class="lumina-batch-status-pill is-applied">
									{$tStore("batchStudio.history.rolledBackBadge")}
								</span>
							{:else if rollingBackId === entry.id}
								<button
									type="button"
									class="lumina-batch-btn"
									disabled
								>
									<span class="lumina-batch-tab-icon" use:icon={"rotate-ccw"}></span>
									<span>{$tStore("batchStudio.history.rollingBackBtn")}</span>
								</button>
							{:else if rollbackConfirm.isConfirming(entry.id)}
								<div class="lumina-batch-confirm-inline">
									<span class="lumina-batch-confirm-inline__text">
										{$tStore("batchStudio.history.rollbackConfirm", {
											count: entry.snapshots.length,
										})}
									</span>
									<button
										type="button"
										class="mod-warning"
										disabled={rollingBackId !== null}
										onclick={() => void handleConfirmRollback(entry.id)}
									>
										{$tStore("batchStudio.history.rollbackBtn")}
									</button>
									<button
										type="button"
										disabled={rollingBackId !== null}
										onclick={() => rollbackConfirm.reset()}
									>
										{$tStore("common.cancel")}
									</button>
								</div>
							{:else}
								<button
									type="button"
									class="lumina-batch-btn"
									disabled={rollingBackId !== null}
									onclick={() => rollbackConfirm.arm(entry.id)}
								>
									<span class="lumina-batch-tab-icon" use:icon={"rotate-ccw"}></span>
									<span>{$tStore("batchStudio.history.rollbackBtn")}</span>
								</button>
							{/if}
						</div>
					</div>

					<div class="lumina-batch-history-card__files">
						{#each entry.snapshots.slice(0, 12) as snap, idx (`${snap.path}-${idx}`)}
							<span class="lumina-batch-file-chip">
								{#if snap.trashed}
									{snap.path} ({$tStore("batchStudio.history.trashedTag")})
								{:else if snap.movedFromPath && snap.movedToPath}
									{snap.movedFromPath} → {snap.movedToPath}
								{:else}
									{snap.path}
								{/if}
							</span>
						{/each}
						{#if entry.snapshots.length > 12}
							<span class="lumina-batch-file-chip">+{entry.snapshots.length - 12}</span>
						{/if}
					</div>
				</div>
			{/each}
		</div>
	{/if}
</section>

<style>
	.lumina-batch-history-pane {
		flex: 1;
		overflow-y: auto;
		padding: 16px;
	}

	.lumina-batch-history-list {
		display: flex;
		flex-direction: column;
		gap: 12px;
		max-width: 880px;
		margin: 0 auto;
	}

	.lumina-batch-history-card {
		padding: 12px 14px;
		border-radius: 8px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-secondary);
		display: flex;
		flex-direction: column;
		gap: 10px;
	}

	.lumina-batch-history-card__top {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 10px;
	}

	.lumina-batch-history-card__title {
		font-weight: 600;
		font-size: 13px;
	}

	.lumina-batch-history-card__meta {
		font-size: 11px;
		color: var(--text-muted);
		margin-top: 2px;
	}

	.lumina-batch-history-card__files {
		display: flex;
		flex-wrap: wrap;
		gap: 5px;
	}

	.lumina-batch-file-chip {
		padding: 2px 7px;
		border-radius: 4px;
		background: var(--background-primary);
		border: 1px solid var(--background-modifier-border);
		font-size: 11px;
		color: var(--text-muted);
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

	.lumina-batch-status-pill {
		padding: 2px 8px;
		border-radius: 999px;
		font-size: 11px;
		font-weight: 600;
		background: var(--background-primary-alt);
		color: var(--text-muted);
	}

	.lumina-batch-status-pill.is-applied {
		background: rgba(16, 185, 129, 0.15);
		color: var(--color-green);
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

	.lumina-batch-btn {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		padding: 5px 10px;
		border-radius: 6px;
		font-size: 12px;
		cursor: pointer;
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

	.lumina-batch-empty {
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: 8px;
		padding: 40px 20px;
		text-align: center;
		color: var(--text-muted);
		flex: 1;
	}

	.lumina-batch-empty__icon {
		display: inline-flex;
		opacity: 0.5;
	}

	.lumina-batch-empty__icon :global(svg) {
		width: 28px;
		height: 28px;
	}

	:global(body.is-mobile) button {
		height: auto;
		min-height: 28px;
		box-shadow: none;
	}

	:global(body.is-mobile) .lumina-batch-btn {
		padding: 4px 10px;
		line-height: 1.2;
	}

	@container (max-width: 720px) {
		:global(body.is-mobile) .lumina-batch-confirm-inline {
			flex-wrap: wrap;
		}
	}
</style>

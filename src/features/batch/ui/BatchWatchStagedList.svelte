<script lang="ts">
	import { tStore } from "../../../shared/locales/index";
	import type {
		WatchActivityLogEntry,
		WatchContentRecipeId,
		WatchStagedItem,
	} from "../../../shared/types/batchWatch.types";
	import { computeLineDiff } from "../batchTargetResolver";
	import BatchDiffPreview from "../../../shared/ui/BatchDiffPreview.svelte";

	let {
		stagedItems,
		activityLogs,
		approvingIds = [],
		approvingAll = false,
		getRecipeShortLabel,
		getLogStatusLabel,
		onApproveStaged,
		onApproveAll,
		onRejectStaged,
	}: {
		stagedItems: WatchStagedItem[];
		activityLogs: WatchActivityLogEntry[];
		approvingIds?: string[];
		approvingAll?: boolean;
		getRecipeShortLabel: (recipeId: WatchContentRecipeId) => string;
		getLogStatusLabel: (status: string) => string;
		onApproveStaged: (stagedId: string) => Promise<void>;
		onApproveAll: () => Promise<void>;
		onRejectStaged: (stagedId: string) => void;
	} = $props();
</script>

<div class="lumina-watch-col">
	<div class="lumina-watch-section-title">
		<span>
			{$tStore("batchStudio.watch.stagedSectionTitle")} ({stagedItems.length})
		</span>
		{#if stagedItems.length > 0}
			<button
				type="button"
				class="mod-cta"
				disabled={approvingAll}
				onclick={() => void onApproveAll()}
			>
				{$tStore("batchStudio.watch.approveAllBtn", {
					count: stagedItems.length,
				})}
			</button>
		{/if}
	</div>

	{#if stagedItems.length === 0}
		<div class="lumina-watch-empty">{$tStore("batchStudio.watch.stagedEmpty")}</div>
	{:else}
		<div class="lumina-watch-list">
			{#each stagedItems as item (item.id)}
				{@const isItemApproving = approvingAll || approvingIds.includes(item.id)}
				<div class="lumina-watch-card">
					<div class="lumina-watch-card__top">
						<div>
							<strong>{item.basename}</strong>
							<div class="lumina-watch-subtext">{item.path} · {item.ruleName}</div>
						</div>
						<div class="lumina-watch-card__actions">
							<button
								type="button"
								disabled={isItemApproving}
								onclick={() => onRejectStaged(item.id)}
							>
								{$tStore("batchStudio.watch.rejectBtn")}
							</button>
							<button
								type="button"
								class="mod-cta"
								disabled={isItemApproving}
								onclick={() => void onApproveStaged(item.id)}
							>
								{$tStore("batchStudio.watch.approveBtn")}
							</button>
						</div>
					</div>

					{#each item.steps as step, idx (`${item.id}-${step.recipeId}-${idx}`)}
						<div class="lumina-watch-staged-step">
							<span class="lumina-watch-chip is-soft">
								{getRecipeShortLabel(step.recipeId)}
							</span>
							{#if step.proposed.kind === "frontmatter"}
								<span class="lumina-watch-subtext">
									{#if step.proposed.afterTags?.length}
										tags: {step.proposed.afterTags.map((t) => `#${t}`).join(" ")}
									{/if}
									{#if step.proposed.afterDescription}
										· {step.proposed.afterDescription}
									{/if}
									{#if step.proposed.customFmKey}
										{step.proposed.customFmKey}: {step.proposed.afterCustomFmVal}
									{/if}
								</span>
							{:else if step.proposed.beforeContent !== undefined && step.proposed.afterContent !== undefined}
								<BatchDiffPreview
									lines={computeLineDiff(step.proposed.beforeContent, step.proposed.afterContent)}
									onlyChanged
									maxLines={6}
									variant="watch"
								/>
							{/if}
						</div>
					{/each}

					{#if item.moveProposal}
						<div class="lumina-watch-move-preview">
							<span>📁 {item.moveProposal.fromPath} → <strong>{item.moveProposal.toPath}</strong></span>
							{#if item.moveProposal.reason}
								<span class="lumina-watch-subtext">({item.moveProposal.reason})</span>
							{/if}
						</div>
					{/if}
				</div>
			{/each}
		</div>
	{/if}

	<div class="lumina-watch-section-title is-spaced">
		<span>{$tStore("batchStudio.watch.activitySectionTitle")}</span>
	</div>
	{#if activityLogs.length === 0}
		<div class="lumina-watch-empty">{$tStore("batchStudio.watch.activityEmpty")}</div>
	{:else}
		<div class="lumina-watch-log-list">
			{#each activityLogs.slice(0, 30) as entry (entry.id)}
				<div class="lumina-watch-log-row">
					<span class="lumina-watch-badge is-{entry.status}">
						{getLogStatusLabel(entry.status)}
					</span>
					<span class="lumina-watch-log-path">
						{entry.path}{entry.targetPath ? ` → ${entry.targetPath}` : ""}
					</span>
					<span class="lumina-watch-subtext">
						{new Date(entry.timestamp).toLocaleTimeString()}
					</span>
				</div>
			{/each}
		</div>
	{/if}
</div>

<style>
	.lumina-watch-col {
		display: flex;
		flex-direction: column;
		gap: 8px;
	}

	.lumina-watch-section-title {
		display: flex;
		align-items: center;
		justify-content: space-between;
		font-weight: 600;
		font-size: 13px;
	}

	.lumina-watch-section-title.is-spaced {
		margin-top: 8px;
	}

	.lumina-watch-list {
		display: flex;
		flex-direction: column;
		gap: 8px;
	}

	.lumina-watch-card {
		padding: 10px 12px;
		border: 1px solid var(--background-modifier-border);
		border-radius: 8px;
		background: var(--background-secondary);
		display: flex;
		flex-direction: column;
		gap: 6px;
	}

	.lumina-watch-card__top {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
	}

	.lumina-watch-card__actions {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
	}

	.lumina-watch-subtext {
		font-size: 11px;
		color: var(--text-muted);
	}

	.lumina-watch-chip {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		padding: 2px 8px;
		border-radius: 999px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-primary);
		font-size: 11px;
		width: fit-content;
	}

	.lumina-watch-staged-step {
		display: flex;
		flex-direction: column;
		gap: 4px;
		padding-top: 4px;
	}

	.lumina-watch-move-preview {
		padding: 6px 8px;
		border-radius: 6px;
		background: var(--background-primary);
		font-size: 12px;
		display: flex;
		flex-direction: column;
		gap: 2px;
	}

	.lumina-watch-log-list {
		display: flex;
		flex-direction: column;
		gap: 4px;
	}

	.lumina-watch-log-row {
		display: flex;
		align-items: center;
		gap: 8px;
		padding: 5px 8px;
		border-radius: 6px;
		background: var(--background-secondary);
		font-size: 11px;
	}

	.lumina-watch-badge {
		padding: 2px 7px;
		border-radius: 999px;
		font-size: 10px;
		font-weight: 600;
		background: var(--background-primary);
		border: 1px solid var(--background-modifier-border);
	}

	.lumina-watch-badge.is-applied,
	.lumina-watch-badge.is-moved {
		color: var(--color-green);
	}

	.lumina-watch-badge.is-failed,
	.lumina-watch-badge.is-burst-paused {
		color: var(--text-error);
	}

	.lumina-watch-log-path {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.lumina-watch-empty {
		padding: 18px;
		text-align: center;
		color: var(--text-muted);
		border: 1px dashed var(--background-modifier-border);
		border-radius: 8px;
		font-size: 12px;
	}
</style>

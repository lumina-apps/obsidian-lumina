<script lang="ts">
	import { tStore } from "../../../shared/locales/index";
	import type {
		BrokenLinkCandidate,
		BrokenLinkIssue,
	} from "../../../shared/types/health.types";
	import BatchDiffPreview from "../../../shared/ui/BatchDiffPreview.svelte";
	import { icon } from "../../../shared/utils/iconAction";
	import type { BrokenLinkFilePreview } from "../fixers/brokenLinkFixer";

	let {
		issue,
		candidates,
		isProHealth,
		isAnyBusy,
		isChecked,
		selectedTarget,
		isSinglePreviewOpen,
		singlePreviews,
		isApplyingSingle,
		onOpenNote,
		onToggleCheck,
		onTargetChange,
		onSinglePreview,
		onApplySingleFix,
	}: {
		issue: BrokenLinkIssue;
		candidates: BrokenLinkCandidate[];
		isProHealth: boolean;
		isAnyBusy: boolean;
		isChecked: boolean;
		selectedTarget: string;
		isSinglePreviewOpen: boolean;
		singlePreviews: BrokenLinkFilePreview[];
		isApplyingSingle: boolean;
		onOpenNote: (path: string) => void;
		onToggleCheck: () => void;
		onTargetChange: (nextPath: string) => void;
		onSinglePreview: () => void;
		onApplySingleFix: () => void;
	} = $props();
</script>

<article class="lumina-health-item" class:is-selected={isChecked}>
	<div class="lumina-health-item__head">
		<div class="lumina-health-item__title-wrap">
			{#if candidates.length > 0}
				<input
					type="checkbox"
					class="lumina-health-item-checkbox"
					aria-label={$tStore("vaultHealth.brokenLinkSelectItemAria", {
						target: issue.targetLink,
					})}
					checked={isChecked}
					disabled={isAnyBusy}
					onchange={(e) => {
						if (!isProHealth) {
							e.currentTarget.checked = false;
						}
						onToggleCheck();
					}}
				/>
			{/if}
			<code class="lumina-health-broken-target">[[{issue.targetLink}]]</code>
		</div>
		<span class="lumina-health-ref-pill">
			{$tStore("vaultHealth.occurrencesLabel", { count: issue.count })}
		</span>
	</div>

	<div class="lumina-health-chip-row">
		{#each issue.sourcePaths.slice(0, 8) as srcPath (srcPath)}
			<button
				type="button"
				class="lumina-health-chip"
				onclick={() => onOpenNote(srcPath)}
			>
				<span class="lumina-health-btn-icon" use:icon={"file-text"}></span>
				<span>{srcPath}</span>
			</button>
		{/each}
		{#if issue.sourcePaths.length > 8}
			<span class="lumina-health-chip-more">+{issue.sourcePaths.length - 8}</span>
		{/if}
	</div>

	{#if candidates.length > 0}
		<div class="lumina-health-candidates">
			<span class="lumina-health-candidates__label">
				{$tStore("vaultHealth.localCandidatesLabel")}:
			</span>
			{#each candidates as cand (cand.path)}
				<button
					type="button"
					class="lumina-health-candidate-chip"
					title={$tStore("common.openNote")}
					onclick={() => onOpenNote(cand.path)}
				>
					<span class="lumina-health-btn-icon" use:icon={"external-link"}></span>
					<span>[[{cand.basename}]]</span>
					{#if cand.reason === "rag"}
						<span class="lumina-health-rag-badge">
							{$tStore("vaultHealth.brokenLinkRagBadge")}
						</span>
					{/if}
					<span class="lumina-health-candidate-score">
						{Math.round(cand.score * 100)}%
					</span>
				</button>
			{/each}
		</div>

		<div class="lumina-health-single-fix-row">
			<select
				class="dropdown lumina-health-select lumina-health-single-select"
				aria-label={$tStore("vaultHealth.brokenLinkSelectTarget")}
				disabled={isAnyBusy}
				value={selectedTarget}
				onchange={(e) => onTargetChange((e.currentTarget as HTMLSelectElement).value)}
			>
				{#each candidates as cand (cand.path)}
					<option value={cand.path}>
						{cand.path} ({Math.round(cand.score * 100)}%){cand.reason === "rag"
							? ` · ${$tStore("vaultHealth.brokenLinkRagBadge")}`
							: ""}
					</option>
				{/each}
			</select>
			<button
				type="button"
				class="lumina-health-btn lumina-health-single-preview-btn"
				disabled={isAnyBusy || !selectedTarget}
				onclick={onSinglePreview}
			>
				<span class="lumina-health-btn-icon" use:icon={"eye"}></span>
				<span>{$tStore("vaultHealth.previewDiffBtn")}</span>
			</button>
			<button
				type="button"
				class="mod-cta lumina-health-btn lumina-health-single-apply-btn"
				disabled={isAnyBusy || !selectedTarget}
				onclick={onApplySingleFix}
			>
				<span class="lumina-health-btn-icon" use:icon={"check"}></span>
				<span>
					{isApplyingSingle
						? $tStore("vaultHealth.brokenLinkSingleApplyingBtn")
						: $tStore("vaultHealth.brokenLinkSingleApplyBtn")}
				</span>
			</button>
		</div>

		{#if isSinglePreviewOpen && singlePreviews.length > 0}
			<div class="lumina-health-single-preview">
				<div class="lumina-health-diff-stack">
					{#each singlePreviews.slice(0, 5) as preview (preview.path)}
						<div class="lumina-health-single-diff-file">
							<div class="lumina-health-single-diff-file__path">{preview.path}</div>
							<BatchDiffPreview
								lines={preview.diffLines}
								onlyChanged
								maxLines={12}
								compact
							/>
						</div>
					{/each}
					{#if singlePreviews.length > 5}
						<div class="lumina-health-more-note">
							{$tStore("vaultHealth.moreItemsCount", {
								count: singlePreviews.length - 5,
							})}
						</div>
					{/if}
				</div>
			</div>
		{/if}
	{/if}
</article>

<style>
	.lumina-health-item {
		display: flex;
		flex-direction: column;
		gap: 8px;
		padding: 12px 14px;
		border-radius: 8px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-secondary);
		transition: border-color 0.15s ease;
	}

	.lumina-health-item.is-selected {
		border-color: var(--interactive-accent);
	}

	.lumina-health-item__head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
	}

	.lumina-health-item__title-wrap {
		display: inline-flex;
		align-items: center;
		gap: 8px;
		min-width: 0;
	}

	.lumina-health-item-checkbox {
		margin: 0;
		flex-shrink: 0;
		cursor: pointer;
	}

	.lumina-health-ref-pill {
		font-size: 11px;
		color: var(--text-muted);
		flex-shrink: 0;
	}

	.lumina-health-chip-row,
	.lumina-health-candidates {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px;
	}

	.lumina-health-chip,
	.lumina-health-candidate-chip {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		padding: 3px 8px;
		border-radius: 5px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-primary);
		color: var(--text-normal);
		font-size: 11.5px;
		cursor: pointer;
		height: auto;
	}

	.lumina-health-chip:hover,
	.lumina-health-candidate-chip:hover {
		border-color: var(--interactive-accent);
	}

	.lumina-health-candidates__label {
		font-size: 11.5px;
		color: var(--text-muted);
	}

	.lumina-health-rag-badge {
		padding: 1px 4px;
		border-radius: 4px;
		font-size: 10px;
		font-weight: 700;
		background: color-mix(in srgb, var(--interactive-accent) 16%, transparent);
		color: var(--interactive-accent);
	}

	.lumina-health-candidate-score {
		color: var(--text-accent);
		font-weight: 600;
	}

	.lumina-health-single-fix-row {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px;
		padding-top: 6px;
		border-top: 1px dashed var(--background-modifier-border);
	}

	.lumina-health-single-select {
		flex: 1 1 200px;
		min-width: 150px;
		max-width: 380px;
	}

	.lumina-health-single-preview {
		padding: 8px 10px;
		border-radius: 6px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-primary);
	}

	.lumina-health-single-diff-file__path {
		font-size: 11px;
		color: var(--text-muted);
		margin-bottom: 4px;
	}

	.lumina-health-chip-more {
		font-size: 11px;
		color: var(--text-muted);
	}
</style>

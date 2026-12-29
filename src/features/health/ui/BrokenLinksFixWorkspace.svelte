<script lang="ts">
	import { tStore } from "../../../shared/locales/index";
	import type {
		BrokenLinkCandidate,
		BrokenLinkIssue,
	} from "../../../shared/types/health.types";
	import BatchDiffPreview from "../../../shared/ui/BatchDiffPreview.svelte";
	import { icon } from "../../../shared/utils/iconAction";
	import type { BrokenLinkFilePreview } from "../fixers/brokenLinkFixer";

	/** 일괄 수정 검토 화면에 표시할 개별 깨진 링크 매핑 항목 */
	export interface BrokenLinkReviewItem {
		issue: BrokenLinkIssue;
		candidates: BrokenLinkCandidate[];
		isChecked: boolean;
		selectedTarget: string;
	}

	let {
		reviewItems,
		previews,
		selectedLinkCount,
		isAnyBusy,
		isBuildingPreviews,
		onBack,
		onToggleCheck,
		onTargetChange,
		onOpenNote,
		onApplyFixes,
	}: {
		reviewItems: BrokenLinkReviewItem[];
		previews: BrokenLinkFilePreview[];
		selectedLinkCount: number;
		isAnyBusy: boolean;
		isBuildingPreviews: boolean;
		onBack: () => void;
		onToggleCheck: (targetLink: string) => void;
		onTargetChange: (targetLink: string, nextPath: string) => void;
		onOpenNote: (path: string) => void;
		onApplyFixes: () => void;
	} = $props();

	/** 파일별 상세 Diff는 기본 접힘 상태로 두고 사용자가 필요한 파일만 펼쳐 확인합니다. */
	let expandedPaths = $state<Set<string>>(new Set());

	const allExpanded = $derived(
		previews.length > 0 && previews.every((p) => expandedPaths.has(p.path)),
	);

	$effect(() => {
		const validPaths = new Set(previews.map((p) => p.path));
		let changed = false;
		for (const p of expandedPaths) {
			if (!validPaths.has(p)) {
				changed = true;
				break;
			}
		}
		if (changed) {
			expandedPaths = new Set(
				Array.from(expandedPaths).filter((p) => validPaths.has(p)),
			);
		}
	});

	function toggleFileExpanded(path: string): void {
		const next = new Set(expandedPaths);
		if (next.has(path)) {
			next.delete(path);
		} else {
			next.add(path);
		}
		expandedPaths = next;
	}

	function toggleAllExpanded(): void {
		if (allExpanded) {
			expandedPaths = new Set();
		} else {
			expandedPaths = new Set(previews.map((p) => p.path));
		}
	}
</script>

<section class="lumina-health-fix-panel lumina-health-review-screen">
	<div class="lumina-health-review-head">
		<div class="lumina-health-review-head__left">
			<button
				type="button"
				class="lumina-health-btn lumina-health-review-back-btn"
				disabled={isAnyBusy}
				onclick={onBack}
			>
				<span class="lumina-health-btn-icon" use:icon={"arrow-left"}></span>
				<span>{$tStore("vaultHealth.brokenLinkBackToListBtn")}</span>
			</button>
			<div class="lumina-health-review-title-group">
				<strong>{$tStore("vaultHealth.brokenLinkReviewTitle")}</strong>
				<span class="lumina-health-more-note">
					{$tStore("vaultHealth.brokenLinkSelectedSummary", {
						links: selectedLinkCount,
						files: previews.length,
					})}
				</span>
			</div>
		</div>
		<button
			type="button"
			class="mod-cta lumina-health-pro-btn"
			disabled={isAnyBusy || previews.length === 0}
			onclick={onApplyFixes}
		>
			<span class="lumina-health-btn-icon" use:icon={"check"}></span>
			<span>{$tStore("vaultHealth.brokenLinkApplyBtn")}</span>
		</button>
	</div>

	<div class="lumina-health-review-card">
		<div class="lumina-health-review-card__head">
			<h3 class="lumina-health-review-card__title">
				{$tStore("vaultHealth.brokenLinkReviewMappingTitle", {
					selected: selectedLinkCount,
					total: reviewItems.length,
				})}
			</h3>
		</div>

		<div class="lumina-health-review-rows">
			{#each reviewItems as item (item.issue.targetLink)}
				<div class="lumina-health-review-row" class:is-unchecked={!item.isChecked}>
					<input
						type="checkbox"
						class="lumina-health-review-checkbox"
						aria-label={$tStore("vaultHealth.brokenLinkSelectItemAria", {
							target: item.issue.targetLink,
						})}
						checked={item.isChecked}
						disabled={isAnyBusy}
						onchange={() => onToggleCheck(item.issue.targetLink)}
					/>
					<code class="lumina-health-broken-target">[[{item.issue.targetLink}]]</code>
					<span class="lumina-health-review-arrow" aria-hidden="true">→</span>
					<select
						class="dropdown lumina-health-select lumina-health-review-select"
						aria-label={$tStore("vaultHealth.brokenLinkSelectTarget")}
						disabled={isAnyBusy || !item.isChecked}
						value={item.selectedTarget}
						onchange={(e) =>
							onTargetChange(
								item.issue.targetLink,
								(e.currentTarget as HTMLSelectElement).value,
							)}
					>
						{#each item.candidates as cand (cand.path)}
							<option value={cand.path}>
								{cand.path} ({Math.round(cand.score * 100)}%){cand.reason === "rag"
									? ` · ${$tStore("vaultHealth.brokenLinkRagBadge")}`
									: ""}
							</option>
						{/each}
					</select>
					<span class="lumina-health-review-meta">
						{$tStore("vaultHealth.occurrencesLabel", { count: item.issue.count })}
					</span>
				</div>
			{/each}
		</div>

		{#if selectedLinkCount === 0}
			<div class="lumina-health-more-note">
				{$tStore("vaultHealth.brokenLinkReviewEmptyHint")}
			</div>
		{/if}
	</div>

	<div class="lumina-health-review-card">
		<div class="lumina-health-review-card__head">
			<h3 class="lumina-health-review-card__title">
				{$tStore("vaultHealth.brokenLinkReviewDiffTitle", { count: previews.length })}
			</h3>
			{#if previews.length > 0 && !isBuildingPreviews}
				<button
					type="button"
					class="lumina-health-btn lumina-health-review-expand-btn"
					onclick={toggleAllExpanded}
				>
					{allExpanded
						? $tStore("vaultHealth.brokenLinkCollapseAllDiffBtn")
						: $tStore("vaultHealth.brokenLinkExpandAllDiffBtn")}
				</button>
			{/if}
		</div>

		{#if isBuildingPreviews}
			<div class="lumina-health-more-note">{$tStore("common.loading")}</div>
		{:else if selectedLinkCount === 0}
			<div class="lumina-health-more-note">
				{$tStore("vaultHealth.brokenLinkReviewEmptyHint")}
			</div>
		{:else if previews.length === 0}
			<div class="lumina-health-more-note">
				{$tStore("vaultHealth.brokenLinkNoMatchNotice")}
			</div>
		{:else}
			<div class="lumina-health-diff-accordion">
				{#each previews as preview (preview.path)}
					{@const isExpanded = expandedPaths.has(preview.path)}
					<div class="lumina-health-diff-file" class:is-expanded={isExpanded}>
						<div class="lumina-health-diff-file__head">
							<button
								type="button"
								class="lumina-health-diff-file__toggle"
								aria-expanded={isExpanded}
								onclick={() => toggleFileExpanded(preview.path)}
							>
								<span
									class="lumina-health-btn-icon"
									use:icon={isExpanded ? "chevron-down" : "chevron-right"}
								></span>
								<span class="lumina-health-diff-file__path">{preview.path}</span>
								<span class="lumina-health-diff-file__badge">
									{$tStore("vaultHealth.brokenLinkReplacedCount", {
										count: preview.replacedTargets.length,
									})}
								</span>
							</button>
							<button
								type="button"
								class="lumina-health-diff-file__open"
								title={$tStore("common.openNote")}
								aria-label={$tStore("common.openNote")}
								onclick={() => onOpenNote(preview.path)}
							>
								<span class="lumina-health-btn-icon" use:icon={"external-link"}></span>
							</button>
						</div>
						{#if isExpanded}
							<div class="lumina-health-diff-file__body">
								<BatchDiffPreview
									lines={preview.diffLines}
									onlyChanged
									maxLines={24}
									compact
								/>
							</div>
						{/if}
					</div>
				{/each}
			</div>
		{/if}
	</div>
</section>

<style>
	.lumina-health-review-screen {
		max-width: 960px;
		width: 100%;
		margin: 0 auto;
		display: flex;
		flex-direction: column;
		gap: 12px;
	}

	.lumina-health-review-head {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 10px;
		padding: 10px 14px;
		border-radius: 8px;
		border: 1px solid var(--interactive-accent);
		background: var(--background-secondary);
	}

	.lumina-health-review-head__left {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 10px;
		min-width: 0;
	}

	.lumina-health-review-title-group {
		display: flex;
		flex-direction: column;
		gap: 2px;
		min-width: 0;
	}

	.lumina-health-review-card {
		display: flex;
		flex-direction: column;
		gap: 10px;
		padding: 12px 14px;
		border-radius: 8px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-secondary);
	}

	.lumina-health-review-card__head {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
	}

	.lumina-health-review-card__title {
		margin: 0;
		font-size: 13px;
		font-weight: 600;
		color: var(--text-normal);
	}

	.lumina-health-review-rows {
		display: flex;
		flex-direction: column;
		gap: 8px;
	}

	.lumina-health-review-row {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px;
		padding: 8px 10px;
		border-radius: 6px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-primary);
		transition: opacity 0.15s ease;
	}

	.lumina-health-review-row.is-unchecked {
		opacity: 0.55;
	}

	.lumina-health-review-checkbox {
		margin: 0;
		flex-shrink: 0;
		cursor: pointer;
	}

	.lumina-health-review-arrow {
		color: var(--text-muted);
		font-size: 12px;
		flex-shrink: 0;
	}

	.lumina-health-review-select {
		flex: 1 1 220px;
		min-width: 160px;
		max-width: 420px;
	}

	.lumina-health-review-meta {
		margin-left: auto;
		font-size: 11px;
		color: var(--text-muted);
		white-space: nowrap;
	}

	.lumina-health-diff-accordion {
		display: flex;
		flex-direction: column;
		gap: 6px;
	}

	.lumina-health-diff-file {
		border-radius: 6px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-primary);
		overflow: hidden;
	}

	.lumina-health-diff-file__head {
		display: flex;
		align-items: center;
		gap: 4px;
		padding: 2px 6px 2px 2px;
	}

	.lumina-health-diff-file__toggle {
		flex: 1;
		min-width: 0;
		display: flex;
		align-items: center;
		gap: 6px;
		padding: 6px 8px;
		border: none;
		background: transparent;
		box-shadow: none;
		color: var(--text-normal);
		text-align: left;
		cursor: pointer;
		height: auto;
	}

	.lumina-health-diff-file__toggle:hover {
		background: var(--background-modifier-hover);
		border-radius: 4px;
	}

	.lumina-health-diff-file__path {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-family: var(--font-monospace);
		font-size: 11.5px;
	}

	.lumina-health-diff-file__badge {
		flex-shrink: 0;
		padding: 1px 6px;
		border-radius: 999px;
		font-size: 10.5px;
		background: color-mix(in srgb, var(--interactive-accent) 14%, transparent);
		color: var(--interactive-accent);
		font-weight: 600;
	}

	.lumina-health-diff-file__open {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		padding: 4px 6px;
		border: none;
		background: transparent;
		box-shadow: none;
		color: var(--text-muted);
		cursor: pointer;
		height: auto;
	}

	.lumina-health-diff-file__open:hover {
		color: var(--text-normal);
		background: var(--background-modifier-hover);
		border-radius: 4px;
	}

	.lumina-health-diff-file__body {
		padding: 0 8px 8px;
		border-top: 1px solid var(--background-modifier-border);
		padding-top: 8px;
	}
</style>

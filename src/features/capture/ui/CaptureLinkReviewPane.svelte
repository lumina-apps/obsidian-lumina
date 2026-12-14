<script lang="ts">
	import type {
		MocBacklinkTarget,
		SemanticLinkSuggestion,
	} from "../../../shared/types/capture.types";
	import { tStore } from "../../../shared/locales/index";
	import { icon } from "../../../shared/utils/iconAction";

	let {
		isPro,
		isStudioFull = false,
		ragHintCount = 0,
		semanticSuggestions = [],
		mocTargets = [],
		onToggleSuggestion,
		onAddMocNote,
		onRemoveMocTarget,
		onUpdateMocHeading,
		onOpenUpgrade,
	}: {
		isPro: boolean;
		isStudioFull?: boolean;
		ragHintCount?: number;
		semanticSuggestions?: SemanticLinkSuggestion[];
		mocTargets?: MocBacklinkTarget[];
		onToggleSuggestion: (path: string) => void;
		onAddMocNote: () => void;
		onRemoveMocTarget: (path: string) => void;
		onUpdateMocHeading: (path: string, heading: string) => void;
		onOpenUpgrade: () => void;
	} = $props();
</script>

<div class="lumina-capture-link-review" class:is-studio-full={isStudioFull}>
	{#if !isPro}
		<div class="lumina-capture-link-review__locked-box">
			<div class="lumina-capture-link-review__locked-title">
				{$tStore("sourceCapture.linkReview.proHeading")}
			</div>
			<p class="lumina-capture-link-review__locked-desc">
				{#if ragHintCount > 0}
					{$tStore("sourceCapture.review.ragHint", { count: ragHintCount })}
				{:else}
					{$tStore("sourceCapture.linkReview.proDesc")}
				{/if}
			</p>
			<button type="button" class="mod-cta" onclick={onOpenUpgrade}>
				🔒 {$tStore("proUpgrade.toastAction")}
			</button>
		</div>
	{:else}
		<!-- 1. RAG 의미 기반 위키링크 후보 -->
		<div class="lumina-capture-link-review__section">
			<div class="lumina-capture-link-review__heading">
				{$tStore("sourceCapture.linkReview.semanticHeading")}
			</div>

			{#if semanticSuggestions.length === 0}
				<div class="lumina-capture-link-review__empty">
					{$tStore("sourceCapture.linkReview.noSemanticMatches")}
				</div>
			{:else}
				<div class="lumina-capture-link-review__list">
					{#each semanticSuggestions as item (item.path)}
						<label class="lumina-capture-link-card">
							<input
								type="checkbox"
								checked={item.selected}
								onchange={() => onToggleSuggestion(item.path)}
							/>
							<div class="lumina-capture-link-card__body">
								<div class="lumina-capture-link-card__top">
									<span class="lumina-capture-link-card__title">[[{item.basename}]]</span>
									<span class="lumina-capture-link-card__badge">
										{item.source === "rag" ? "RAG" : "META"} · {Math.round(item.score * 100)}%
									</span>
								</div>
								{#if item.snippet}
									<div class="lumina-capture-link-card__snippet">{item.snippet}</div>
								{/if}
							</div>
						</label>
					{/each}
				</div>
			{/if}
		</div>

		<!-- 2. A안 MOC/허브 노트 역링크 대상 선택 (저장 완료 후 별도 승인 실행) -->
		<div class="lumina-capture-link-review__section">
			<div class="lumina-capture-link-review__header-row">
				<div class="lumina-capture-link-review__heading">
					{$tStore("sourceCapture.linkReview.mocHeading")}
				</div>
				<button type="button" class="lumina-capture-btn-sm" onclick={onAddMocNote}>
					+ {$tStore("sourceCapture.linkReview.addMocBtn")}
				</button>
			</div>
			<div class="lumina-capture-link-review__hint">
				{$tStore("sourceCapture.linkReview.mocDesc")}
			</div>

			{#if mocTargets.length > 0}
				<div class="lumina-capture-link-review__list">
					{#each mocTargets as target (target.path)}
						<div class="lumina-capture-moc-row">
							<span class="lumina-capture-moc-row__name" title={target.path}>
								[[{target.basename}]]
							</span>
							<input
								type="text"
								class="lumina-capture-moc-row__section"
								value={target.sectionHeading}
								placeholder={$tStore("sourceCapture.linkReview.mocSectionPlaceholder")}
								oninput={(e) =>
									onUpdateMocHeading(
										target.path,
										(e.currentTarget as HTMLInputElement).value,
									)}
							/>
							<button
								type="button"
								class="lumina-capture-moc-row__remove"
								aria-label={$tStore("common.delete")}
								onclick={() => onRemoveMocTarget(target.path)}
							>
								<span use:icon={"x"}></span>
							</button>
						</div>
					{/each}
				</div>
			{/if}
		</div>
	{/if}
</div>

<style>
	.lumina-capture-link-review {
		display: flex;
		flex-direction: column;
		gap: 12px;
	}

	.lumina-capture-link-review__locked-box {
		padding: 12px;
		border-radius: 8px;
		border: 1px solid color-mix(in srgb, var(--interactive-accent) 40%, transparent);
		background: color-mix(in srgb, var(--interactive-accent) 8%, var(--background-secondary));
		display: flex;
		flex-direction: column;
		gap: 8px;
		align-items: flex-start;
	}

	.lumina-capture-link-review__locked-title {
		font-weight: 700;
		font-size: 0.92em;
	}

	.lumina-capture-link-review__locked-desc {
		margin: 0;
		font-size: 0.85em;
		color: var(--text-muted);
	}

	.lumina-capture-link-review__section {
		display: flex;
		flex-direction: column;
		gap: 6px;
	}

	.lumina-capture-link-review__header-row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
	}

	.lumina-capture-link-review__heading {
		font-size: 0.85em;
		font-weight: 700;
		color: var(--text-normal);
	}

	.lumina-capture-link-review__hint,
	.lumina-capture-link-review__empty {
		font-size: 0.8em;
		color: var(--text-muted);
	}

	.lumina-capture-link-review__list {
		display: flex;
		flex-direction: column;
		gap: 6px;
		max-height: 220px;
		overflow-y: auto;
	}

	.lumina-capture-link-review.is-studio-full .lumina-capture-link-review__list {
		max-height: none;
		overflow-y: visible;
	}

	.lumina-capture-link-card {
		display: flex;
		align-items: flex-start;
		gap: 8px;
		padding: 8px;
		border-radius: 6px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-secondary);
		cursor: pointer;
	}

	.lumina-capture-link-card__body {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		gap: 3px;
	}

	.lumina-capture-link-card__top {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 6px;
	}

	.lumina-capture-link-card__title {
		font-weight: 600;
		font-size: 0.86em;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.lumina-capture-link-card__badge {
		font-size: 11px;
		padding: 1px 6px;
		border-radius: 999px;
		background: var(--background-modifier-hover);
		color: var(--text-muted);
		flex-shrink: 0;
	}

	.lumina-capture-link-card__snippet {
		font-size: 0.78em;
		color: var(--text-muted);
		line-height: 1.35;
	}

	.lumina-capture-moc-row {
		display: flex;
		align-items: center;
		gap: 6px;
		padding: 6px 8px;
		border-radius: 6px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-primary);
	}

	.lumina-capture-moc-row__name {
		font-size: 0.84em;
		font-weight: 600;
		min-width: 90px;
		max-width: 150px;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.lumina-capture-moc-row__section {
		flex: 1;
		min-width: 80px;
		font-size: 0.82em;
	}

	.lumina-capture-moc-row__remove {
		background: transparent;
		border: none;
		padding: 2px;
		cursor: pointer;
		color: var(--text-muted);
		box-shadow: none;
	}
</style>

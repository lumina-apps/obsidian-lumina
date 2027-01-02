<script lang="ts">
	import { tStore } from "../../../shared/locales/index";
	import type { BatchDiffLine } from "../../../shared/types/batch.types";
	import type {
		OrphanAiLinkProposal,
		OrphanLinkDirection,
		OrphanLinkSuggestion,
		OrphanNoteItem,
	} from "../../../shared/types/orphan.types";
	import { icon } from "../../../shared/utils/iconAction";
	import BatchDiffPreview from "../../../shared/ui/BatchDiffPreview.svelte";
	import BatchFolderSelect from "../../../shared/ui/BatchFolderSelect.svelte";

	let {
		isCompactMobile,
		selectedItem,
		vaultFolders,
		archiveFolder,
		isProcessingAction,
		isLoadingDetail,
		suggestions,
		linkDirection = $bindable(),
		isProBatch,
		aiLoadingTargetPath,
		aiProposal = $bindable(),
		aiDiffLines,
		previewText,
		onMobileBack,
		onOpenNote,
		onArchiveFolderChange,
		onArchiveSingle,
		onTrashSingle,
		onToggleIgnore,
		onInsertSingleLink,
		onProposeAiLink,
		onApplyAiProposal,
	}: {
		isCompactMobile: boolean;
		selectedItem: OrphanNoteItem | null;
		vaultFolders: string[];
		archiveFolder: string;
		isProcessingAction: boolean;
		isLoadingDetail: boolean;
		suggestions: OrphanLinkSuggestion[];
		linkDirection: OrphanLinkDirection;
		isProBatch: boolean;
		aiLoadingTargetPath: string | null;
		aiProposal: OrphanAiLinkProposal | null;
		aiDiffLines: BatchDiffLine[];
		previewText: string;
		onMobileBack: () => void;
		onOpenNote: (path: string) => void;
		onArchiveFolderChange: (val: string) => void;
		onArchiveSingle: (item: OrphanNoteItem) => Promise<void>;
		onTrashSingle: (item: OrphanNoteItem) => Promise<void>;
		onToggleIgnore: (item: OrphanNoteItem) => Promise<void>;
		onInsertSingleLink: (suggestion: OrphanLinkSuggestion) => Promise<void>;
		onProposeAiLink: (suggestion: OrphanLinkSuggestion) => Promise<void>;
		onApplyAiProposal: () => Promise<void>;
	} = $props();
</script>

<section class="lumina-orphan-inspector">
	{#if isCompactMobile}
		<button
			type="button"
			class="lumina-orphan-btn lumina-orphan-mobile-back"
			onclick={onMobileBack}
		>
			<span class="lumina-orphan-icon" use:icon={"arrow-left"}></span>
			<span>{$tStore("batchStudio.mobile.backToListBtn")}</span>
		</button>
	{/if}

	{#if !selectedItem}
		<div class="lumina-orphan-empty">
			<span class="lumina-orphan-empty__icon" use:icon={"file-search"}></span>
			<p>{$tStore("batchStudio.orphans.emptySelection")}</p>
		</div>
	{:else}
		<div class="lumina-orphan-inspector__header">
			<div>
				<h3 class="lumina-orphan-inspector__title">{selectedItem.basename}</h3>
				<div class="lumina-orphan-inspector__path">{selectedItem.path}</div>
			</div>
			<button
				type="button"
				class="lumina-orphan-btn"
				onclick={() => onOpenNote(selectedItem.path)}
			>
				<span class="lumina-orphan-icon" use:icon={"external-link"}></span>
				<span>{$tStore("batchStudio.inspector.openNoteBtn")}</span>
			</button>
		</div>

		<!-- 무료 개별 무제한 정리 바 -->
		<div class="lumina-orphan-single-actions">
			<div class="lumina-orphan-archive-group">
				<BatchFolderSelect
					folders={vaultFolders}
					inputClass="lumina-orphan-input"
					placeholder={$tStore("batchStudio.orphans.archiveFolderPlaceholder")}
					value={archiveFolder}
					onChange={onArchiveFolderChange}
				/>
				<button
					type="button"
					class="lumina-orphan-btn"
					disabled={isProcessingAction}
					onclick={() => void onArchiveSingle(selectedItem)}
				>
					<span class="lumina-orphan-icon" use:icon={"archive"}></span>
					<span>{$tStore("batchStudio.orphans.archiveBtn")}</span>
				</button>
			</div>

			<button
				type="button"
				class="lumina-orphan-btn is-danger"
				disabled={isProcessingAction}
				onclick={() => void onTrashSingle(selectedItem)}
			>
				<span class="lumina-orphan-icon" use:icon={"trash-2"}></span>
				<span>{$tStore("batchStudio.orphans.trashBtn")}</span>
			</button>

			<button
				type="button"
				class="lumina-orphan-btn"
				disabled={isProcessingAction}
				onclick={() => void onToggleIgnore(selectedItem)}
			>
				<span class="lumina-orphan-icon" use:icon={"eye-off"}></span>
				<span>
					{selectedItem.isIgnored
						? $tStore("batchStudio.orphans.unignoreBtn")
						: $tStore("batchStudio.orphans.ignoreBtn")}
				</span>
			</button>
		</div>

		<!-- 연결 추천 섹션 -->
		<div class="lumina-orphan-section">
			<div class="lumina-orphan-section__header">
				<h4>{$tStore("batchStudio.orphans.recommendationsTitle")}</h4>
				<div class="lumina-orphan-segmented">
					<button
						type="button"
						class:is-active={linkDirection === "from-orphan"}
						onclick={() => (linkDirection = "from-orphan")}
					>
						{$tStore("batchStudio.orphans.dirFromOrphan")}
					</button>
					<button
						type="button"
						class:is-active={linkDirection === "to-orphan"}
						onclick={() => (linkDirection = "to-orphan")}
					>
						{$tStore("batchStudio.orphans.dirToOrphan")}
					</button>
				</div>
			</div>

			<p class="lumina-orphan-direction-hint">
				{linkDirection === "from-orphan"
					? $tStore("batchStudio.orphans.dirFromOrphanHint", { orphan: selectedItem.basename })
					: $tStore("batchStudio.orphans.dirToOrphanHint", { orphan: selectedItem.basename })}
			</p>

			{#if isLoadingDetail}
				<p class="lumina-orphan-muted">{$tStore("batchStudio.orphans.loadingRecommendations")}</p>
			{:else if suggestions.length === 0}
				<p class="lumina-orphan-muted">{$tStore("batchStudio.orphans.noRecommendations")}</p>
			{:else}
				<div class="lumina-orphan-rec-list">
					{#each suggestions as rec (rec.path)}
						{@const scorePct = Math.round(rec.score * 100)}
						<div class="lumina-orphan-rec-card">
							<div class="lumina-orphan-rec-card__top">
								<button
									type="button"
									class="lumina-orphan-rec-card__link"
									onclick={() => onOpenNote(rec.path)}
								>
									[[{rec.basename}]]
								</button>
								<div class="lumina-orphan-rec-card__badges">
									<span
										class="lumina-orphan-pill is-accent"
										title={rec.reason === "rag"
											? $tStore("batchStudio.orphans.reasonRagTooltip", {
													score: scorePct,
												})
											: $tStore("batchStudio.orphans.reasonKeywordTooltip", {
													score: scorePct,
												})}
									>
										{rec.reason === "rag"
											? $tStore("vaultHealth.similarityLabel", {
													pct: scorePct,
												})
											: `${$tStore("batchStudio.orphans.reasonKeyword")} ${scorePct}%`}
									</span>
									{#if rec.backlinkCount > 0}
										<span
											class="lumina-orphan-pill"
											title={$tStore("batchStudio.orphans.backlinkBadgeTooltip", {
												count: rec.backlinkCount,
											})}
										>
											{$tStore("batchStudio.orphans.backlinkBadge", {
												count: rec.backlinkCount,
											})}
										</span>
									{/if}
								</div>
							</div>

							{#if rec.snippet}
								<div class="lumina-orphan-rec-card__snippet">{rec.snippet}</div>
							{/if}

							<div class="lumina-orphan-rec-card__actions">
								<div class="lumina-orphan-rec-card__action-btns">
									<button
										type="button"
										class="lumina-orphan-btn mod-cta"
										disabled={isProcessingAction}
										onclick={() => void onInsertSingleLink(rec)}
									>
										<span class="lumina-orphan-icon" use:icon={"link"}></span>
										<span>{$tStore("batchStudio.orphans.insertLinkBtn")}</span>
									</button>

									<button
										type="button"
										class="lumina-orphan-btn"
										class:is-locked={!isProBatch}
										disabled={isProcessingAction || aiLoadingTargetPath === rec.path}
										onclick={() => void onProposeAiLink(rec)}
									>
										<span class="lumina-orphan-icon" use:icon={"sparkles"}></span>
										<span>
											{aiLoadingTargetPath === rec.path
												? $tStore("common.generating")
												: $tStore("batchStudio.orphans.aiContextLinkBtn")}
										</span>
										{#if !isProBatch}🔒{/if}
									</button>
								</div>

								<span
									class="lumina-orphan-rec-card__target"
									class:is-target-rec={linkDirection === "to-orphan"}
									title={linkDirection === "from-orphan"
										? $tStore("batchStudio.orphans.insertTargetTooltip", {
												target: selectedItem.basename,
												link: rec.basename,
											})
										: $tStore("batchStudio.orphans.insertTargetTooltip", {
												target: rec.basename,
												link: selectedItem.basename,
											})}
								>
									<span class="lumina-orphan-rec-card__target-icon" use:icon={"arrow-right"}></span>
									<span class="lumina-orphan-rec-card__target-text">
										{$tStore("batchStudio.orphans.insertTargetBadge", {
											target:
												linkDirection === "from-orphan"
													? selectedItem.basename
													: rec.basename,
										})}
									</span>
								</span>
							</div>
						</div>
					{/each}
				</div>
			{/if}
		</div>

		<!-- AI 문맥 삽입 Diff 리뷰 박스 (Pro) -->
		{#if aiProposal && isProBatch && aiProposal.orphanPath === selectedItem.path}
			<div class="lumina-orphan-diff-card">
				<div class="lumina-orphan-diff-card__header">
					<div>
						<strong>{$tStore("batchStudio.orphans.aiProposalTitle")}</strong>
						<div class="lumina-orphan-muted">
							{aiProposal.modifiedFilePath} · {aiProposal.reason}
						</div>
					</div>
					<div class="lumina-orphan-diff-card__btns">
						<button type="button" onclick={() => (aiProposal = null)}>
							{$tStore("common.cancel")}
						</button>
						<button
							type="button"
							class="mod-cta"
							disabled={isProcessingAction}
							onclick={() => void onApplyAiProposal()}
						>
							{$tStore("batchStudio.orphans.applyProposalBtn")}
						</button>
					</div>
				</div>
				<BatchDiffPreview lines={aiDiffLines} onlyChanged variant="orphan" />
			</div>
		{/if}

		<!-- 본문 미리보기 -->
		<div class="lumina-orphan-section">
			<h4>{$tStore("batchStudio.orphans.previewTitle")}</h4>
			<pre class="lumina-orphan-preview">{previewText || $tStore("batchStudio.orphans.emptyBody")}</pre>
		</div>
	{/if}
</section>

<style>
	.lumina-orphan-inspector {
		overflow-y: auto;
		padding: 14px 16px;
		display: flex;
		flex-direction: column;
		gap: 14px;
		min-height: 0;
	}

	.lumina-orphan-inspector__header {
		display: flex;
		align-items: flex-start;
		justify-content: space-between;
		gap: 12px;
	}

	.lumina-orphan-inspector__title {
		margin: 0;
		font-size: 16px;
	}

	.lumina-orphan-inspector__path {
		font-size: 12px;
		color: var(--text-muted);
		word-break: break-all;
	}

	.lumina-orphan-single-actions {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px;
		padding: 10px;
		border: 1px solid var(--background-modifier-border);
		border-radius: 8px;
		background: var(--background-secondary);
	}

	.lumina-orphan-archive-group {
		display: flex;
		align-items: center;
		gap: 6px;
		flex: 1 1 220px;
		min-width: min(220px, 100%);
	}

	.lumina-orphan-archive-group > .lumina-orphan-btn {
		flex-shrink: 0;
		white-space: nowrap;
	}

	.lumina-orphan-btn {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		padding: 5px 10px;
		font-size: 12px;
		border-radius: 6px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-secondary);
		color: var(--text-normal);
		cursor: pointer;
	}

	.lumina-orphan-btn:disabled {
		opacity: 0.55;
		cursor: not-allowed;
	}

	.lumina-orphan-btn.is-locked {
		opacity: 0.78;
	}

	.lumina-orphan-btn.is-danger {
		color: var(--text-error);
	}

	.lumina-orphan-icon {
		display: inline-flex;
		width: 14px;
		height: 14px;
	}

	.lumina-orphan-icon :global(svg) {
		width: 14px;
		height: 14px;
	}

	.lumina-orphan-segmented {
		display: inline-flex;
		border: 1px solid var(--background-modifier-border);
		border-radius: 6px;
		overflow: hidden;
	}

	.lumina-orphan-segmented button {
		border: none;
		border-radius: 0;
		background: var(--background-primary);
		color: var(--text-muted);
		font-size: 12px;
		padding: 4px 10px;
		cursor: pointer;
	}

	.lumina-orphan-segmented button.is-active {
		background: var(--interactive-accent);
		color: var(--text-on-accent);
		font-weight: 600;
	}

	.lumina-orphan-section {
		display: flex;
		flex-direction: column;
		gap: 8px;
	}

	.lumina-orphan-section h4 {
		margin: 0;
		font-size: 13px;
		font-weight: 600;
	}

	.lumina-orphan-section__header {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
	}

	.lumina-orphan-direction-hint {
		margin: 0;
		padding: 6px 10px;
		border-radius: 6px;
		background: var(--background-secondary);
		border: 1px solid var(--background-modifier-border);
		font-size: 11.5px;
		color: var(--text-muted);
		line-height: 1.4;
	}

	.lumina-orphan-rec-list {
		display: flex;
		flex-direction: column;
		gap: 8px;
	}

	.lumina-orphan-rec-card {
		display: flex;
		flex-direction: column;
		gap: 6px;
		padding: 10px 12px;
		border: 1px solid var(--background-modifier-border);
		border-radius: 8px;
		background: var(--background-secondary);
	}

	.lumina-orphan-rec-card__top {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
	}

	.lumina-orphan-rec-card__link {
		border: none;
		background: transparent;
		padding: 0;
		color: var(--text-accent);
		font-weight: 600;
		font-size: 13px;
		cursor: pointer;
		text-align: left;
	}

	.lumina-orphan-rec-card__badges,
	.lumina-orphan-rec-card__action-btns {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px;
	}

	.lumina-orphan-rec-card__actions {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px 8px;
	}

	.lumina-orphan-rec-card__target {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		max-width: 100%;
		min-width: 0;
		padding-left: 2px;
		color: var(--text-muted);
		font-size: 11.5px;
		line-height: 1.3;
	}

	.lumina-orphan-rec-card__target.is-target-rec {
		color: var(--text-accent);
		font-weight: 500;
	}

	.lumina-orphan-rec-card__target-icon {
		display: inline-flex;
		flex-shrink: 0;
		opacity: 0.75;
	}

	.lumina-orphan-rec-card__target.is-target-rec .lumina-orphan-rec-card__target-icon {
		opacity: 1;
	}

	.lumina-orphan-rec-card__target-icon :global(svg) {
		width: 12px;
		height: 12px;
	}

	.lumina-orphan-rec-card__target-text {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.lumina-orphan-rec-card__snippet {
		font-size: 12px;
		color: var(--text-muted);
		line-height: 1.4;
	}

	.lumina-orphan-pill {
		font-size: 10px;
		padding: 1px 6px;
		border-radius: 999px;
		background: var(--background-modifier-border);
		color: var(--text-muted);
	}

	.lumina-orphan-pill.is-accent {
		background: var(--interactive-accent);
		color: var(--text-on-accent);
		font-weight: 600;
	}

	.lumina-orphan-diff-card {
		border: 1px solid var(--interactive-accent);
		border-radius: 8px;
		padding: 10px 12px;
		background: var(--background-secondary);
		display: flex;
		flex-direction: column;
		gap: 8px;
	}

	.lumina-orphan-diff-card__header {
		display: flex;
		flex-wrap: wrap;
		justify-content: space-between;
		align-items: center;
		gap: 8px;
	}

	.lumina-orphan-diff-card__btns {
		display: flex;
		gap: 6px;
	}

	.lumina-orphan-preview {
		margin: 0;
		padding: 10px 12px;
		border-radius: 8px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-secondary);
		font-family: var(--font-monospace);
		font-size: 12px;
		white-space: pre-wrap;
		word-break: break-word;
		max-height: 240px;
		overflow-y: auto;
	}

	.lumina-orphan-muted {
		font-size: 12px;
		color: var(--text-muted);
		margin: 0;
	}

	.lumina-orphan-empty {
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		text-align: center;
		padding: 28px 16px;
		color: var(--text-muted);
		gap: 8px;
	}

	.lumina-orphan-empty__icon {
		width: 24px;
		height: 24px;
	}

	:global(body.is-mobile) .lumina-orphan-btn {
		height: auto;
		min-height: 28px;
		padding: 4px 10px;
		line-height: 1.2;
		box-shadow: none;
	}

	:global(body.is-mobile) .lumina-orphan-archive-group {
		flex: 1 1 min(220px, 100%);
		min-width: min(200px, 100%);
		max-width: 100%;
	}

	.lumina-orphan-mobile-back {
		align-self: flex-start;
		flex-shrink: 0;
	}
</style>

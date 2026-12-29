<script lang="ts">
	import type LuminaPlugin from "../../../main";
	import { FREE_MAX_BATCH_FILES } from "../../../core/store/entitlementStore";
	import { tStore } from "../../../shared/locales/index";
	import type {
		BatchDiffLine,
		BatchQueueItem,
	} from "../../../shared/types/batch.types";
	import BatchDiffPreview from "../../../shared/ui/BatchDiffPreview.svelte";
	import { icon } from "../../../shared/utils/iconAction";
	import { openProUpgradeModal } from "../../../shared/utils/proUpgradeModal";
	import type { BatchStudioController } from "../batchController";

	let {
		plugin,
		controller,
		isCompactMobile,
		selectedItem,
		selectedLineDiff,
		isProBatch,
		lockedCount,
		selectedStagedCount,
		isApplying,
		isItemApplying,
		isBulkApplyLocked,
		newTagInput = $bindable(""),
		onBackToList,
		onOpenNote,
		onRemoveTag,
		onAddTag,
	}: {
		plugin: LuminaPlugin;
		controller: BatchStudioController;
		isCompactMobile: boolean;
		selectedItem: BatchQueueItem | null;
		selectedLineDiff: BatchDiffLine[];
		isProBatch: boolean;
		lockedCount: number;
		selectedStagedCount: number;
		isApplying: boolean;
		isItemApplying: boolean;
		isBulkApplyLocked: boolean;
		newTagInput: string;
		onBackToList: () => void;
		onOpenNote: (path: string) => void;
		onRemoveTag: (item: BatchQueueItem, tag: string) => void;
		onAddTag: (item: BatchQueueItem) => void;
	} = $props();

	function getStatusLabel(status: BatchQueueItem["status"]): string {
		switch (status) {
			case "queued":
				return $tStore("batchStudio.queue.statusQueued");
			case "running":
				return $tStore("common.generating");
			case "staged":
				return $tStore("batchStudio.queue.statusStaged");
			case "applied":
				return $tStore("batchStudio.queue.statusApplied");
			case "rejected":
				return $tStore("batchStudio.queue.statusRejected");
			case "skipped":
				return $tStore("batchStudio.queue.statusSkipped");
			case "failed":
				return $tStore("batchStudio.queue.statusFailed");
			case "locked":
				return $tStore("batchStudio.queue.statusLocked");
		}
	}

	/** 건너뜀(skipped) 상태 항목에 표시할 상세 안내 문구를 반환합니다. */
	function getSkipReasonText(item: BatchQueueItem): string {
		if (item.cancelledByUser) {
			return $tStore("batchStudio.inspector.cancelledHint");
		}
		switch (item.skipReason) {
			case "too-short":
				return $tStore("batchStudio.inspector.skipReasonTooShort");
			case "already-filled":
				return $tStore("batchStudio.inspector.skipReasonAlreadyFilled");
			case "already-has-callout":
				return $tStore("batchStudio.inspector.skipReasonAlreadyHasCallout");
			case "no-links":
				return $tStore("batchStudio.inspector.skipReasonNoLinks");
			case "target-exists":
				return $tStore("batchStudio.inspector.skipReasonTargetExists");
			case "already-in-target":
				return $tStore("batchStudio.inspector.skipReasonAlreadyInTarget");
			case "no-matching-tag":
				return $tStore("batchStudio.inspector.skipReasonNoMatchingTag");
			case "no-matching-folder":
				return $tStore("batchStudio.inspector.skipReasonNoMatchingFolder");
			case "empty-generation":
				return $tStore("batchStudio.inspector.skipReasonEmptyGeneration");
			default:
				return $tStore("batchStudio.inspector.noChanges");
		}
	}
</script>

<div class="lumina-batch-inspector-pane">
	{#if isCompactMobile && selectedItem}
		<div class="lumina-batch-mobile-backbar">
			<button
				type="button"
				class="lumina-batch-btn"
				onclick={onBackToList}
			>
				<span class="lumina-batch-tab-icon" use:icon={"arrow-left"}></span>
				<span>{$tStore("batchStudio.mobile.backToListBtn")}</span>
			</button>
		</div>
	{/if}
	{#if !selectedItem}
		<div class="lumina-batch-empty">
			<span class="lumina-batch-empty__icon" use:icon={"file-search"}></span>
			<p>{$tStore("batchStudio.inspector.emptySelection")}</p>
		</div>
	{:else}
		<div class="lumina-batch-inspector-header">
			<div class="lumina-batch-inspector-header__left">
				<h3 class="lumina-batch-inspector-title">{selectedItem.basename}</h3>
				<span class="lumina-batch-inspector-path">{selectedItem.path}</span>
			</div>
			<div class="lumina-batch-inspector-header__right">
				<span class="lumina-batch-status-pill is-{selectedItem.status}">
					{getStatusLabel(selectedItem.status)}
				</span>
				<button
					type="button"
					class="lumina-batch-btn-ghost"
					onclick={() =>
						onOpenNote(
							selectedItem.proposed?.kind === "move" &&
								selectedItem.status === "applied"
								? (selectedItem.appliedMoveToPath ??
										selectedItem.proposed.moveToPath ??
										selectedItem.path)
								: selectedItem.path,
						)}
				>
					<span class="lumina-batch-tab-icon" use:icon={"external-link"}></span>
					<span>{$tStore("batchStudio.inspector.openNoteBtn")}</span>
				</button>
			</div>
		</div>

		<div class="lumina-batch-inspector-body">
			{#if selectedItem.status === "locked"}
				{#if isProBatch}
					<div class="lumina-batch-locked-card">
						<div class="lumina-batch-locked-card__icon" use:icon={"play"}></div>
						<h4 class="lumina-batch-locked-card__title">
							{$tStore("proUpgrade.alreadyActiveTitle")}
						</h4>
						<button
							type="button"
							class="mod-cta"
							onclick={() => void controller.runLockedItems()}
						>
							{$tStore("batchStudio.execution.runLockedBtn", {
								count: lockedCount,
							})}
						</button>
					</div>
				{:else}
					<div class="lumina-batch-locked-card">
						<div class="lumina-batch-locked-card__icon" use:icon={"lock"}></div>
						<h4 class="lumina-batch-locked-card__title">
							{$tStore("batchStudio.proInspectorTitle")}
						</h4>
						<p class="lumina-batch-locked-card__desc">
							{$tStore("batchStudio.proInspectorDesc", {
								free: FREE_MAX_BATCH_FILES,
								locked: lockedCount,
							})}
						</p>
						<button
							type="button"
							class="mod-cta"
							onclick={() =>
								openProUpgradeModal(plugin.app, {
									focusFeature: "batch-studio",
									reasonMessage: $tStore("proUpgrade.contextBatchLocked", {
										count: lockedCount,
									}),
									forceModal: true,
								})}
						>
							{$tStore("batchStudio.proInspectorCta")}
						</button>
					</div>
				{/if}
			{:else if selectedItem.status === "failed"}
				<div class="lumina-batch-error-box">
					<strong>{$tStore("batchStudio.inspector.errorTitle")}</strong>
					<p>{selectedItem.errorMessage ?? ""}</p>
				</div>
			{:else if selectedItem.status === "queued"}
				<div class="lumina-batch-empty is-compact">
					<span class="lumina-batch-empty__icon" use:icon={"clock"}></span>
					<p>{$tStore("batchStudio.inspector.queuedHint")}</p>
				</div>
			{:else if selectedItem.status === "running"}
				<div class="lumina-batch-empty is-compact">
					<span class="lumina-batch-empty__icon" use:icon={"loader"}></span>
					<p>{$tStore("batchStudio.inspector.runningHint")}</p>
				</div>
			{:else if selectedItem.status === "skipped" || !selectedItem.proposed}
				<div class="lumina-batch-empty is-compact">
					<p>{getSkipReasonText(selectedItem)}</p>
				</div>
			{:else if selectedItem.proposed.kind === "frontmatter"}
				{#if selectedItem.proposed.customFmKey}
					<div class="lumina-batch-fm-block">
						<div class="lumina-batch-fm-block__title">
							{$tStore("batchStudio.inspector.customKeyLabel", {
								key: selectedItem.proposed.customFmKey,
							})}
						</div>
						<div class="lumina-batch-compare-grid">
							<div class="lumina-batch-compare-col">
								<div class="lumina-batch-compare-label">
									{$tStore("batchStudio.inspector.beforeLabel")}
								</div>
								<div class="lumina-batch-compare-readonly">
									{selectedItem.proposed.beforeCustomFmVal || "—"}
								</div>
							</div>
							<div class="lumina-batch-compare-col">
								<div class="lumina-batch-compare-label">
									{$tStore("batchStudio.inspector.afterLabel")}
								</div>
								<textarea
									class="lumina-batch-textarea"
									rows="4"
									disabled={selectedItem.status !== "staged"}
									value={selectedItem.proposed.afterCustomFmVal ?? ""}
									oninput={(e) =>
										controller.updateProposedFrontmatter(selectedItem.path, {
											afterCustomFmVal: (
												e.currentTarget as HTMLTextAreaElement
											).value,
										})}
								></textarea>
							</div>
						</div>
					</div>
				{:else}
					{#if selectedItem.proposed.afterTags !== undefined}
						<div class="lumina-batch-fm-block">
							<div class="lumina-batch-fm-block__title">
								{$tStore("batchStudio.inspector.tagsLabel")}
							</div>
							<div class="lumina-batch-compare-grid">
								<div class="lumina-batch-compare-col">
									<div class="lumina-batch-compare-label">
										{$tStore("batchStudio.inspector.beforeLabel")}
									</div>
									<div class="lumina-batch-tag-list">
										{#if (selectedItem.proposed.beforeTags?.length ?? 0) === 0}
											<span class="lumina-batch-muted">—</span>
										{:else}
											{#each selectedItem.proposed.beforeTags ?? [] as tag, idx (`${tag}-${idx}`)}
												<span class="lumina-batch-tag-pill is-before">
													#{tag}
												</span>
											{/each}
										{/if}
									</div>
								</div>
								<div class="lumina-batch-compare-col">
									<div class="lumina-batch-compare-label">
										{$tStore("batchStudio.inspector.afterLabel")}
									</div>
									<div class="lumina-batch-tag-list">
										{#each selectedItem.proposed.afterTags as tag, idx (`${tag}-${idx}`)}
											<span class="lumina-batch-tag-pill is-editable">
												<span>#{tag}</span>
												{#if selectedItem.status === "staged"}
													<button
														type="button"
														class="lumina-batch-tag-remove"
														aria-label={$tStore(
															"batchStudio.inspector.removeTagAria",
															{ tag },
														)}
														onclick={() => onRemoveTag(selectedItem, tag)}
													>
														×
													</button>
												{/if}
											</span>
										{/each}
									</div>
									{#if selectedItem.status === "staged"}
										<div class="lumina-batch-tag-add">
											<input
												type="text"
												class="lumina-batch-input"
												placeholder={$tStore(
													"batchStudio.inspector.addTagPlaceholder",
												)}
												bind:value={newTagInput}
												onkeydown={(e) => {
													if (e.key === "Enter") {
														e.preventDefault();
														onAddTag(selectedItem);
													}
												}}
											/>
											<button
												type="button"
												class="lumina-batch-btn"
												onclick={() => onAddTag(selectedItem)}
											>
												{$tStore("common.add")}
											</button>
										</div>
									{/if}
								</div>
							</div>
						</div>
					{/if}

					{#if selectedItem.proposed.afterDescription !== undefined}
						<div class="lumina-batch-fm-block">
							<div class="lumina-batch-fm-block__title">
								{$tStore("batchStudio.inspector.descriptionLabel")}
							</div>
							<div class="lumina-batch-compare-grid">
								<div class="lumina-batch-compare-col">
									<div class="lumina-batch-compare-label">
										{$tStore("batchStudio.inspector.beforeLabel")}
									</div>
									<div class="lumina-batch-compare-readonly">
										{selectedItem.proposed.beforeDescription || "—"}
									</div>
								</div>
								<div class="lumina-batch-compare-col">
									<div class="lumina-batch-compare-label">
										{$tStore("batchStudio.inspector.afterLabel")}
									</div>
									<textarea
										class="lumina-batch-textarea"
										rows="3"
										disabled={selectedItem.status !== "staged"}
										value={selectedItem.proposed.afterDescription ?? ""}
										oninput={(e) =>
											controller.updateProposedFrontmatter(
												selectedItem.path,
												{
													afterDescription: (
														e.currentTarget as HTMLTextAreaElement
													).value,
												},
											)}
									></textarea>
								</div>
							</div>
						</div>
					{/if}
				{/if}
			{:else if selectedItem.proposed.kind === "move"}
				<div class="lumina-batch-fm-block">
					<div class="lumina-batch-compare-grid">
						<div class="lumina-batch-compare-col">
							<div class="lumina-batch-compare-label">
								{$tStore("batchStudio.inspector.moveFromLabel")}
							</div>
							<div class="lumina-batch-compare-readonly">
								{selectedItem.proposed.moveFromPath ?? selectedItem.path}
							</div>
						</div>
						<div class="lumina-batch-compare-col">
							<div class="lumina-batch-compare-label">
								{$tStore("batchStudio.inspector.moveToLabel")}
							</div>
							<div class="lumina-batch-compare-readonly">
								{selectedItem.appliedMoveToPath ?? selectedItem.proposed.moveToPath ?? "—"}
							</div>
						</div>
					</div>
					{#if selectedItem.proposed.moveReason}
						<div>
							<div class="lumina-batch-compare-label">
								{$tStore("batchStudio.inspector.moveReasonLabel")}
							</div>
							<div class="lumina-batch-compare-readonly">
								{selectedItem.proposed.moveReason}
							</div>
						</div>
					{/if}
				</div>
			{:else if selectedItem.proposed.kind === "content"}
				<BatchDiffPreview lines={selectedLineDiff} variant="batch" />
			{/if}
		</div>

		<footer class="lumina-batch-inspector-footer">
			<div class="lumina-batch-inspector-footer__single">
				{#if selectedItem.status === "staged"}
					<button
						type="button"
						class="lumina-batch-btn"
						disabled={isItemApplying}
						onclick={() => controller.rejectSingleItem(selectedItem.path)}
					>
						<span class="lumina-batch-tab-icon" use:icon={"x"}></span>
						<span>{$tStore("common.reject")}</span>
					</button>
					<button
						type="button"
						class="mod-cta"
						disabled={isItemApplying}
						onclick={() => void controller.applySingleItem(selectedItem.path)}
					>
						<span class="lumina-batch-tab-icon" use:icon={"check"}></span>
						<span>{$tStore("batchStudio.inspector.acceptSingleBtn")}</span>
					</button>
				{:else if selectedItem.status === "rejected" && selectedItem.proposed}
					<button
						type="button"
						class="lumina-batch-btn"
						onclick={() => controller.restoreRejectedItem(selectedItem.path)}
					>
						<span class="lumina-batch-tab-icon" use:icon={"rotate-ccw"}></span>
						<span>{$tStore("batchStudio.inspector.undoRejectBtn")}</span>
					</button>
				{/if}
			</div>

			<div class="lumina-batch-inspector-footer__bulk">
				{#if selectedStagedCount > 0}
					<button
						type="button"
						class="mod-cta lumina-batch-bulk-apply-btn"
						class:is-locked={isBulkApplyLocked}
						disabled={isApplying}
						title={isBulkApplyLocked ? $tStore("batchStudio.proBulkApplyNotice") : undefined}
						onclick={() => void controller.applyAllSelectedStaged()}
					>
						<span class="lumina-batch-tab-icon" use:icon={"check-check"}></span>
						<span>
							{$tStore("batchStudio.inspector.acceptAllSelectedBtn", {
								count: selectedStagedCount,
							})}
							{#if isBulkApplyLocked} 🔒{/if}
						</span>
					</button>
				{/if}
			</div>
		</footer>
	{/if}
</div>

<style>
	.lumina-batch-bulk-apply-btn.is-locked {
		opacity: 0.78;
	}

	.lumina-batch-locked-card {
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		text-align: center;
		gap: 10px;
		padding: 36px 24px;
		border-radius: 10px;
		border: 1px dashed var(--background-modifier-border);
		background: var(--background-secondary);
		margin: auto 0;
	}

	.lumina-batch-locked-card__icon {
		display: inline-flex;
		color: var(--interactive-accent);
	}

	.lumina-batch-locked-card__icon :global(svg) {
		width: 24px;
		height: 24px;
	}

	.lumina-batch-locked-card__title {
		margin: 0;
		font-size: 14px;
		font-weight: 600;
		color: var(--text-normal);
	}

	.lumina-batch-locked-card__desc {
		margin: 0;
		max-width: 420px;
		font-size: 12.5px;
		line-height: 1.5;
		color: var(--text-muted);
	}

	.lumina-batch-inspector-pane {
		display: flex;
		flex-direction: column;
		min-height: 0;
		background: var(--background-primary);
	}

	.lumina-batch-inspector-header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 10px;
		padding: 10px 16px;
		border-bottom: 1px solid var(--background-modifier-border);
	}

	.lumina-batch-inspector-title {
		margin: 0;
		font-size: 14px;
		font-weight: 600;
	}

	.lumina-batch-inspector-path {
		font-size: 11px;
		color: var(--text-muted);
	}

	.lumina-batch-inspector-header__right {
		display: flex;
		align-items: center;
		gap: 8px;
	}

	.lumina-batch-inspector-body {
		flex: 1;
		overflow-y: auto;
		padding: 14px 16px;
		display: flex;
		flex-direction: column;
		gap: 14px;
	}

	.lumina-batch-fm-block {
		display: flex;
		flex-direction: column;
		gap: 8px;
		padding: 12px;
		border: 1px solid var(--background-modifier-border);
		border-radius: 8px;
		background: var(--background-secondary);
	}

	.lumina-batch-fm-block__title {
		font-size: 12px;
		font-weight: 600;
	}

	.lumina-batch-compare-grid {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: 12px;
	}

	@media (max-width: 900px) {
		.lumina-batch-compare-grid {
			grid-template-columns: 1fr;
		}
	}

	.lumina-batch-compare-col {
		display: flex;
		flex-direction: column;
		gap: 6px;
	}

	.lumina-batch-compare-label {
		font-size: 11px;
		font-weight: 600;
		color: var(--text-muted);
	}

	.lumina-batch-compare-readonly {
		padding: 8px;
		border-radius: 6px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-primary);
		font-size: 12px;
		color: var(--text-muted);
		white-space: pre-wrap;
	}

	.lumina-batch-input,
	.lumina-batch-textarea {
		width: 100%;
		padding: 5px 8px;
		border-radius: 6px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-primary);
		color: var(--text-normal);
		font-size: 12px;
	}

	.lumina-batch-tag-list {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
	}

	.lumina-batch-tag-pill {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		padding: 2px 8px;
		border-radius: 999px;
		background: rgba(var(--color-accent-rgb, 139, 92, 246), 0.14);
		color: var(--interactive-accent);
		font-size: 12px;
		font-weight: 500;
	}

	.lumina-batch-tag-pill.is-before {
		background: var(--background-primary);
		color: var(--text-muted);
		border: 1px solid var(--background-modifier-border);
	}

	.lumina-batch-tag-remove {
		border: none;
		background: transparent;
		color: inherit;
		cursor: pointer;
		padding: 0 2px;
		font-size: 13px;
		line-height: 1;
	}

	.lumina-batch-tag-add {
		display: flex;
		gap: 6px;
		margin-top: 4px;
	}

	.lumina-batch-inspector-footer {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 10px;
		padding: 10px 16px;
		border-top: 1px solid var(--background-modifier-border);
		background: var(--background-secondary);
	}

	.lumina-batch-inspector-footer__single,
	.lumina-batch-inspector-footer__bulk {
		display: flex;
		align-items: center;
		gap: 8px;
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

	.lumina-batch-error-box {
		padding: 12px;
		border-radius: 8px;
		border: 1px solid var(--text-error);
		background: rgba(239, 68, 68, 0.08);
		color: var(--text-error);
	}

	.lumina-batch-muted {
		color: var(--text-muted);
		font-size: 12px;
	}

	:global(body.is-mobile) .lumina-batch-inspector-path {
		word-break: break-all;
	}

	:global(body.is-mobile) .lumina-batch-bulk-apply-btn {
		flex-wrap: wrap;
		max-width: 100%;
		min-height: 30px;
		height: auto;
	}

	:global(body.is-mobile) input:not([type="checkbox"]):not([type="radio"]):not([type="range"]) {
		height: auto;
		min-height: 28px;
		padding-top: 3px;
		padding-bottom: 3px;
	}

	@container (max-width: 900px) {
		.lumina-batch-compare-grid {
			grid-template-columns: 1fr;
		}
	}

	@container (max-width: 720px) {
		.lumina-batch-inspector-header,
		.lumina-batch-inspector-footer {
			flex-wrap: wrap;
		}

		.lumina-batch-locked-card {
			padding: 18px 14px;
		}
	}

	:global(body.is-mobile) .lumina-batch-mobile-backbar {
		display: flex;
		align-items: center;
		padding: 8px 12px;
		border-bottom: 1px solid var(--background-modifier-border);
		background: var(--background-secondary);
		flex-shrink: 0;
	}
</style>

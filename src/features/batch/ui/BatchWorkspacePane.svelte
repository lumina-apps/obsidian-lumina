<script lang="ts">
	import type LuminaPlugin from "../../../main";
	import {
		batchQueueCounts,
		batchStore,
		patchBatchState,
		setBatchSelectedPath,
		updateBatchQueueItem,
	} from "../../../core/store/batchStore";
	import {
		FREE_MAX_BATCH_FILES,
		hasProFeature,
	} from "../../../core/store/entitlementStore";
	import { tStore } from "../../../shared/locales/index";
	import type {
		BatchDiffLine,
		BatchHistoryEntry,
		BatchQueueFilter,
		BatchQueueItem,
	} from "../../../shared/types/batch.types";
	import { icon } from "../../../shared/utils/iconAction";
	import { openProUpgradeModal } from "../../../shared/utils/proUpgradeModal";
	import type { BatchStudioController } from "../batchController";
	import BatchDiffPreview from "../../../shared/ui/BatchDiffPreview.svelte";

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
</script>

{#if state.queue.length > 0}
	<!-- 진행률 바 (배치 시작 이후 표시) -->
	<section class="lumina-batch-progress-bar-wrap">
		<div class="lumina-batch-progress-meta">
			<div class="lumina-batch-progress-meta__left">
				<span class="lumina-batch-status-pill is-{state.runState}">
					{#if state.runState === "running"}
						{$tStore("batchStudio.execution.statusRunning")}
					{:else if state.runState === "paused"}
						{$tStore("batchStudio.execution.statusPaused")}
					{:else if state.runState === "completed"}
						{$tStore("batchStudio.execution.statusCompleted")}
					{:else}
						{$tStore("batchStudio.execution.statusIdle")}
					{/if}
				</span>
				<span class="lumina-batch-progress-text">
					{$tStore("batchStudio.execution.progressSummary", {
						done: counts.done,
						total: counts.total,
						percent: progressPercent,
					})}
				</span>
				{#if state.rateLimitCountdownSec !== null}
					<span class="lumina-batch-rate-limit">
						{$tStore("batchStudio.execution.rateLimitWaiting", {
							seconds: state.rateLimitCountdownSec,
						})}
					</span>
				{/if}
			</div>

			<div class="lumina-batch-progress-actions">
				{#if state.runState === "running"}
					<button type="button" class="lumina-batch-btn" onclick={() => controller.pauseBatch()}>
						<span class="lumina-batch-tab-icon" use:icon={"pause"}></span>
						<span>{$tStore("common.pause")}</span>
					</button>
					<button type="button" class="mod-warning" onclick={() => controller.cancelBatch()}>
						<span class="lumina-batch-tab-icon" use:icon={"square"}></span>
						<span>{$tStore("batchStudio.execution.cancelBtn")}</span>
					</button>
				{:else if state.runState === "paused"}
					<button type="button" class="mod-cta" onclick={() => controller.resumeBatch()}>
						<span class="lumina-batch-tab-icon" use:icon={"play"}></span>
						<span>{$tStore("common.resume")}</span>
					</button>
					<button type="button" class="mod-warning" onclick={() => controller.cancelBatch()}>
						<span class="lumina-batch-tab-icon" use:icon={"square"}></span>
						<span>{$tStore("batchStudio.execution.cancelBtn")}</span>
					</button>
				{:else}
					{#if counts.cancelled > 0}
						<button
							type="button"
							class="mod-cta"
							onclick={() => void controller.resumeCancelledItems()}
						>
							<span class="lumina-batch-tab-icon" use:icon={"play"}></span>
							<span>
								{$tStore("batchStudio.execution.resumeCancelledBtn", {
									count: counts.cancelled,
								})}
							</span>
						</button>
					{/if}
					{#if $isProBatch && counts.locked > 0}
						<button
							type="button"
							class="mod-cta"
							onclick={() => void controller.runLockedItems()}
						>
							<span class="lumina-batch-tab-icon" use:icon={"play"}></span>
							<span>
								{$tStore("batchStudio.execution.runLockedBtn", {
									count: counts.locked,
								})}
							</span>
						</button>
					{/if}
					{#if activeRollbackEntry}
						{#if confirmRollbackId === activeRollbackEntry.id}
							<div class="lumina-batch-confirm-inline">
								<span class="lumina-batch-confirm-inline__text">
									{$tStore("batchStudio.history.rollbackConfirm", {
										count: activeRollbackEntry.snapshots.length,
									})}
								</span>
								<button
									type="button"
									class="mod-warning"
									onclick={() => {
										const targetId = activeRollbackEntry.id;
										confirmRollbackId = null;
										void controller.rollbackHistoryEntry(targetId);
									}}
								>
									{$tStore("batchStudio.history.rollbackBtn")}
								</button>
								<button
									type="button"
									onclick={() => (confirmRollbackId = null)}
								>
									{$tStore("common.cancel")}
								</button>
							</div>
						{:else}
							<button
								type="button"
								class="lumina-batch-btn"
								onclick={() => (confirmRollbackId = activeRollbackEntry.id)}
							>
								<span class="lumina-batch-tab-icon" use:icon={"rotate-ccw"}></span>
								<span>
									{$tStore("batchStudio.history.rollbackBtn")} ({activeRollbackEntry.snapshots.length})
								</span>
							</button>
						{/if}
					{/if}
					{#if counts.failed > 0}
						<button
							type="button"
							class="lumina-batch-btn"
							onclick={() => void controller.retryFailedItems()}
						>
							<span class="lumina-batch-tab-icon" use:icon={"refresh-cw"}></span>
							<span>
								{$tStore("batchStudio.execution.retryFailedBtn", {
									count: counts.failed,
								})}
							</span>
						</button>
					{/if}
				{/if}
			</div>
		</div>

		<div class="lumina-batch-progress-track">
			<div class="lumina-batch-progress-fill" style={`width: ${progressPercent}%`}></div>
		</div>
	</section>

	<!-- 하단 2-Pane 검수 워크벤치 -->
	<section
		class="lumina-batch-workbench"
		class:is-mobile-list={effectiveMobileWorkspacePane === "list"}
		class:is-mobile-detail={effectiveMobileWorkspacePane === "detail"}
	>
		<!-- 좌측 큐 리스트 -->
		<aside class="lumina-batch-queue-pane">
			<div class="lumina-batch-queue-filters">
				{#each [
					{ id: "all", label: $tStore("batchStudio.queue.tabAll"), count: counts.total + counts.locked },
					{ id: "staged", label: $tStore("batchStudio.queue.tabStaged"), count: counts.staged },
					{ id: "applied", label: $tStore("batchStudio.queue.tabApplied"), count: counts.applied },
					{ id: "skipped", label: $tStore("batchStudio.queue.tabSkipped"), count: counts.skipped },
					{ id: "failed", label: $tStore("batchStudio.queue.tabFailed"), count: counts.failed },
				] as tab (tab.id)}
					<button
						type="button"
						class="lumina-batch-filter-tab"
						class:is-active={state.queueFilter === tab.id}
						onclick={() =>
							patchBatchState({ queueFilter: tab.id as BatchQueueFilter })}
					>
						<span>{tab.label}</span>
						<span class="lumina-batch-filter-tab__cnt">{tab.count}</span>
					</button>
				{/each}
			</div>

			{#if stagedItems.length > 0}
				<div class="lumina-batch-queue-bulkbar">
					<button
						type="button"
						class="lumina-batch-btn-ghost"
						onclick={toggleSelectAllStaged}
					>
						{allStagedSelected
							? $tStore("batchStudio.queue.deselectAll")
							: $tStore("batchStudio.queue.selectAll")}
					</button>
				</div>
			{/if}

			{#if !$isProBatch && state.runState === "completed" && counts.locked > 0 && !lockedBannerDismissed}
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
						class:is-selected={state.selectedPath === item.path}
						class:is-locked={item.status === "locked"}
						role="button"
						tabindex="0"
						onclick={() => handleSelectQueueItem(item.path)}
						onkeydown={(e) => {
							if (e.key === "Enter" || e.key === " ") {
								e.preventDefault();
								handleSelectQueueItem(item.path);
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

		<!-- 우측 변경사항 상세 검수 패널 -->
		<div class="lumina-batch-inspector-pane">
			{#if isCompactMobile && selectedItem}
				<div class="lumina-batch-mobile-backbar">
					<button
						type="button"
						class="lumina-batch-btn"
						onclick={() => (mobileWorkspacePane = "list")}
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
						{#if $isProBatch}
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
										count: counts.locked,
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
										locked: counts.locked,
									})}
								</p>
								<button
									type="button"
									class="mod-cta"
									onclick={() =>
										openProUpgradeModal(plugin.app, {
											focusFeature: "batch-studio",
											reasonMessage: $tStore("proUpgrade.contextBatchLocked", {
												count: counts.locked,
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
					{:else if selectedItem.status === "skipped" || !selectedItem.proposed}
						<div class="lumina-batch-empty is-compact">
							<p>{$tStore("batchStudio.inspector.noChanges")}</p>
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
							<!-- 태그 비교 및 인라인 편집 -->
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
																onclick={() => handleRemoveTag(selectedItem, tag)}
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
																handleAddTag(selectedItem);
															}
														}}
													/>
													<button
														type="button"
														class="lumina-batch-btn"
														onclick={() => handleAddTag(selectedItem)}
													>
														{$tStore("common.add")}
													</button>
												</div>
											{/if}
										</div>
									</div>
								</div>
							{/if}

							<!-- 한 줄 요약(description) 비교 및 인라인 편집 -->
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
						<!-- 본문 변경 인라인 Diff 뷰 -->
						<BatchDiffPreview lines={selectedLineDiff} variant="batch" />
					{/if}
				</div>

				<!-- 하단 개별(Auto-advance) + 일괄 하이브리드 액션 바 -->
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
						{#if counts.selectedStaged > 0}
							<button
								type="button"
								class="mod-cta lumina-batch-bulk-apply-btn"
								class:is-locked={isBulkApplyLocked}
								disabled={state.isApplying}
								title={isBulkApplyLocked ? $tStore("batchStudio.proBulkApplyNotice") : undefined}
								onclick={() => void controller.applyAllSelectedStaged()}
							>
								<span class="lumina-batch-tab-icon" use:icon={"check-check"}></span>
								<span>
									{$tStore("batchStudio.inspector.acceptAllSelectedBtn", {
										count: counts.selectedStaged,
									})}
									{#if isBulkApplyLocked} 🔒{/if}
								</span>
							</button>
						{/if}
					</div>
				</footer>
			{/if}
		</div>
	</section>
{/if}

<style>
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

	.lumina-batch-bulk-apply-btn.is-locked {
		opacity: 0.78;
	}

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
		gap: 8px;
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

	.lumina-batch-workbench {
		display: grid;
		grid-template-columns: minmax(240px, 320px) 1fr;
		flex: 1;
		min-height: 0;
		overflow: hidden;
	}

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

	.lumina-batch-btn,
	.lumina-batch-btn-ghost {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		padding: 5px 10px;
		border-radius: 6px;
		font-size: 12px;
		cursor: pointer;
	}

	.lumina-batch-btn-ghost {
		border: none;
		background: transparent;
		color: var(--text-muted);
	}

	.lumina-batch-btn-ghost:hover {
		color: var(--text-normal);
		background: var(--background-modifier-hover);
	}

	.lumina-batch-status-pill {
		padding: 2px 8px;
		border-radius: 999px;
		font-size: 11px;
		font-weight: 600;
		background: var(--background-primary-alt);
		color: var(--text-muted);
	}

	.lumina-batch-status-pill.is-running,
	.lumina-batch-status-pill.is-staged {
		background: rgba(var(--color-accent-rgb, 139, 92, 246), 0.15);
		color: var(--interactive-accent);
	}

	.lumina-batch-status-pill.is-applied,
	.lumina-batch-status-pill.is-completed {
		background: rgba(16, 185, 129, 0.15);
		color: var(--color-green);
	}

	.lumina-batch-status-pill.is-failed {
		background: rgba(239, 68, 68, 0.15);
		color: var(--text-error);
	}

	.lumina-batch-status-pill.is-locked {
		background: color-mix(in srgb, var(--interactive-accent) 14%, transparent);
		color: var(--interactive-accent);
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

	.lumina-batch-confirm-inline {
		display: flex;
		align-items: center;
		gap: 6px;
		font-size: 12px;
	}

	.lumina-batch-confirm-inline__text {
		color: var(--text-warning);
	}

	.lumina-batch-muted {
		color: var(--text-muted);
		font-size: 12px;
	}

	@media (max-width: 720px) {
		.lumina-batch-workbench {
			grid-template-columns: 1fr;
			grid-template-rows: 200px minmax(160px, 1fr);
			min-height: 360px;
			flex-shrink: 0;
		}

		.lumina-batch-queue-pane {
			border-right: none;
			border-bottom: 1px solid var(--background-modifier-border);
		}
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

	:global(body.is-mobile) button {
		height: auto;
		min-height: 28px;
		box-shadow: none;
	}

	:global(body.is-mobile) .lumina-batch-filter-tab,
	:global(body.is-mobile) .lumina-batch-btn,
	:global(body.is-mobile) .lumina-batch-btn-ghost {
		padding: 4px 10px;
		line-height: 1.2;
	}

	:global(body.is-mobile) input:not([type="checkbox"]):not([type="radio"]):not([type="range"]) {
		height: auto;
		min-height: 28px;
		padding-top: 3px;
		padding-bottom: 3px;
	}

	@container (max-width: 720px) {
		:global(body.is-mobile) .lumina-batch-compare-grid {
			grid-template-columns: 1fr;
		}

		:global(body.is-mobile) .lumina-batch-workbench {
			grid-template-columns: 1fr;
			grid-template-rows: 200px minmax(160px, 1fr);
			min-height: 360px;
			flex-shrink: 0;
		}

		:global(body.is-mobile) .lumina-batch-queue-pane {
			border-right: none;
			border-bottom: 1px solid var(--background-modifier-border);
		}

		:global(body.is-mobile) .lumina-batch-progress-meta,
		:global(body.is-mobile) .lumina-batch-inspector-header,
		:global(body.is-mobile) .lumina-batch-inspector-footer,
		:global(body.is-mobile) .lumina-batch-confirm-inline {
			flex-wrap: wrap;
		}

		:global(body.is-mobile) .lumina-batch-locked-card {
			padding: 18px 14px;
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

	:global(body.is-mobile) .lumina-batch-workbench.is-mobile-list .lumina-batch-inspector-pane,
	:global(body.is-mobile) .lumina-batch-workbench.is-mobile-detail .lumina-batch-queue-pane {
		display: none;
	}

	:global(body.is-mobile) .lumina-batch-workbench.is-mobile-list .lumina-batch-queue-pane {
		border-right: none;
		border-bottom: none;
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

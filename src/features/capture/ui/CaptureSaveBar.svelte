<script lang="ts">
	import { captureStore } from "../../../core/store/captureStore";
	import { tStore } from "../../../shared/locales/index";
	import SavedNoteBanner from "../../../shared/ui/SavedNoteBanner.svelte";
	import type { CaptureController } from "../captureController";
	import { isDraftDirtyAfterSave } from "../captureDirtyState";

	let {
		controller,
		isPro,
		isSaving,
		hasFrontmatterError,
		onOpenFrontmatterTab,
	}: {
		controller: CaptureController;
		isPro: boolean;
		isSaving: boolean;
		hasFrontmatterError: boolean;
		onOpenFrontmatterTab?: () => void;
	} = $props();

	const state = $derived($captureStore);

	// 배치 모드에서는 lastSaved의 batchRecords가 아닌 현재 초안 자체의 저장 스냅샷을 기준으로 수정 여부를 판단합니다.
	const isModifiedAfterSave = $derived(
		isDraftDirtyAfterSave(
			state.draft,
			state.batchDrafts.length <= 1 ? state.lastSaved : null,
		),
	);

	const totalSavedBatchCount = $derived(
		state.batchDrafts.filter((d) => Boolean(d.savedRecord)).length,
	);

	const unsavedBatchCount = $derived(state.batchDrafts.filter((d) => !d.savedRecord).length);

	const canUpdateSavedNote = $derived(
		Boolean(
			state.draft?.savedRecord &&
				((state.draft.savedRecord.createdNewFile && state.outputMode !== "daily-note") ||
					(!state.draft.savedRecord.createdNewFile &&
						state.draft.savedRecord.outputMode === "daily-note" &&
						state.outputMode === "daily-note")),
		),
	);
</script>

<!-- 하단 저장 & Undo & A안 MOC 역링크 분리 실행 바 -->
<div class="lumina-capture-save-bar">
	{#if state.lastSaved}
		{@const savedBatchCount = state.lastSaved.batchRecords?.length ?? 1}
		<SavedNoteBanner
			variant="surface"
			summaryText={savedBatchCount > 1
				? $tStore("sourceCapture.notices.batchSaved", { count: savedBatchCount })
				: $tStore("sourceCapture.notices.saved", { path: state.lastSaved.filePath })}
			unsavedBadgeText={isModifiedAfterSave
				? $tStore("sourceCapture.notices.unsavedChangesBadge")
				: null}
			statusMessage={state.mocApplyStatus}
			rowClass="lumina-capture-saved-banner"
			infoClass="lumina-capture-saved-banner__info"
			unsavedBadgeClass="lumina-capture-unsaved-badge"
			actionsClass="lumina-capture-saved-banner__actions"
			statusClass="lumina-capture-moc-status"
		>
			{#snippet actions()}
				{#if state.mocTargets.length > 0 && isPro}
					<button
						type="button"
						class="lumina-capture-btn-sm mod-cta"
						disabled={state.isApplyingMoc}
						onclick={() => {
							void controller.applySelectedMocBacklinks();
						}}
					>
						{$tStore("sourceCapture.applyMocBacklinksBtn", {
							count: state.mocTargets.length,
						})}
					</button>
					{#if savedBatchCount === 1 && totalSavedBatchCount > 1}
						<button
							type="button"
							class="lumina-capture-btn-sm lumina-capture-batch-moc-all-btn"
							disabled={state.isApplyingMoc}
							onclick={() => {
								void controller.applySelectedMocBacklinks("all-batch");
							}}
						>
							{$tStore("sourceCapture.applyMocBacklinksAllBtn", {
								count: state.mocTargets.length,
								notes: totalSavedBatchCount,
							})}
						</button>
					{/if}
				{/if}
				<button
					type="button"
					class="lumina-capture-btn-sm lumina-capture-ask-chat-btn"
					onclick={() => void controller.askSavedNoteInChat()}
				>
					{savedBatchCount > 1
						? $tStore("sourceCapture.askAllInChatBtn", { count: savedBatchCount })
						: $tStore("sourceCapture.askInChatBtn")}
				</button>
				{#if savedBatchCount === 1 && totalSavedBatchCount > 1}
					<button
						type="button"
						class="lumina-capture-btn-sm lumina-capture-ask-all-chat-btn"
						onclick={() => void controller.askSavedNoteInChat("all-batch")}
					>
						{$tStore("sourceCapture.askAllInChatBtn", { count: totalSavedBatchCount })}
					</button>
				{/if}
				<button
					type="button"
					class="lumina-capture-btn-sm lumina-capture-undo-btn"
					disabled={isSaving}
					onclick={() => void controller.undoLastSave()}
				>
					{savedBatchCount > 1
						? $tStore("sourceCapture.undoBatchBtn", { count: savedBatchCount })
						: $tStore("common.undo")}
				</button>
			{/snippet}
		</SavedNoteBanner>
	{/if}

	{#if hasFrontmatterError}
		<div class="lumina-capture-fm-save-warn" role="alert">
			<span>{$tStore("sourceCapture.review.frontmatterSaveBlockedWarn")}</span>
			{#if onOpenFrontmatterTab}
				<button
					type="button"
					class="lumina-capture-btn-sm lumina-capture-fm-jump-btn"
					onclick={onOpenFrontmatterTab}
				>
					{$tStore("sourceCapture.review.goToFrontmatterBtn")}
				</button>
			{/if}
		</div>
	{/if}

	<div class="lumina-capture-save-actions">
		{#if state.batchDrafts.length > 1}
			<button
				type="button"
				class="lumina-capture-btn-sm"
				disabled={isSaving || hasFrontmatterError || unsavedBatchCount === 0}
				onclick={() => void controller.saveAllBatchDrafts()}
			>
				{#if unsavedBatchCount === 0}
					✓ {$tStore("sourceCapture.allSavedLabel")}
				{:else if unsavedBatchCount < state.batchDrafts.length}
					{$tStore("sourceCapture.saveRemainingBtn", { count: unsavedBatchCount })}
				{:else}
					{$tStore("sourceCapture.saveAllBtn", { count: state.batchDrafts.length })}
				{/if}
			</button>
		{/if}
		<button
			type="button"
			class="lumina-capture-save-btn mod-cta"
			disabled={isSaving || hasFrontmatterError}
			onclick={() => void controller.saveCurrentDraft()}
		>
			{canUpdateSavedNote ? $tStore("sourceCapture.updateSavedBtn") : $tStore("sourceCapture.saveBtn")}
		</button>
	</div>
</div>

<style>
	.lumina-capture-save-bar {
		display: flex;
		flex-direction: column;
		gap: 8px;
	}

	.lumina-capture-save-actions {
		display: flex;
		justify-content: flex-end;
		flex-wrap: wrap;
		gap: 8px;
	}

	.lumina-capture-fm-save-warn {
		display: flex;
		align-items: center;
		justify-content: space-between;
		flex-wrap: wrap;
		gap: 8px;
		padding: 6px 10px;
		border-radius: 6px;
		border: 1px solid color-mix(in srgb, var(--text-error) 50%, transparent);
		background: color-mix(in srgb, var(--text-error) 10%, var(--background-secondary));
		color: var(--text-error);
		font-size: 0.82em;
	}
</style>

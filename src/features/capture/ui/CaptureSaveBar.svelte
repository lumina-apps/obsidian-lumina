<script lang="ts">
	import { captureStore } from "../../../core/store/captureStore";
	import { tStore } from "../../../shared/locales/index";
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
		<div class="lumina-capture-saved-banner">
			<div class="lumina-capture-saved-banner__info">
				<span>
					{savedBatchCount > 1
						? $tStore("sourceCapture.notices.batchSaved", { count: savedBatchCount })
						: $tStore("sourceCapture.notices.saved", { path: state.lastSaved.filePath })}
				</span>
				{#if isModifiedAfterSave}
					<span class="lumina-capture-unsaved-badge">
						{$tStore("sourceCapture.notices.unsavedChangesBadge")}
					</span>
				{/if}
			</div>
			<div class="lumina-capture-saved-banner__actions">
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
			</div>
		</div>
		{#if state.mocApplyStatus}
			<div class="lumina-capture-moc-status">{state.mocApplyStatus}</div>
		{/if}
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

	.lumina-capture-saved-banner {
		display: flex;
		align-items: center;
		justify-content: space-between;
		flex-wrap: wrap;
		gap: 8px;
		padding: 6px 10px;
		border-radius: 6px;
		background: var(--background-secondary);
		font-size: 0.83em;
	}

	.lumina-capture-saved-banner__info {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 6px;
	}

	.lumina-capture-unsaved-badge {
		padding: 1px 6px;
		border-radius: 999px;
		font-size: 0.85em;
		font-weight: 600;
		color: var(--text-warning);
		border: 1px solid color-mix(in srgb, var(--text-warning) 45%, transparent);
		background: color-mix(in srgb, var(--text-warning) 12%, transparent);
	}

	.lumina-capture-saved-banner__actions {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 6px;
	}

	.lumina-capture-moc-status {
		font-size: 0.8em;
		color: var(--text-muted);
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

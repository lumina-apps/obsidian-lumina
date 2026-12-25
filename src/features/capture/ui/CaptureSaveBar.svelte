<script lang="ts">
	import { captureStore } from "../../../core/store/captureStore";
	import { tStore } from "../../../shared/locales/index";
	import type { CaptureController } from "../captureController";

	let {
		controller,
		isPro,
		isSaving,
		hasFrontmatterError,
		onClose,
	}: {
		controller: CaptureController;
		isPro: boolean;
		isSaving: boolean;
		hasFrontmatterError: boolean;
		onClose?: () => void;
	} = $props();

	const state = $derived($captureStore);

	const isModifiedAfterSave = $derived(
		Boolean(
			state.lastSaved &&
				state.draft &&
				((state.lastSaved.savedTitle !== undefined &&
					state.draft.title !== state.lastSaved.savedTitle) ||
					(state.lastSaved.savedFullMarkdown !== undefined &&
						state.draft.fullMarkdown !== state.lastSaved.savedFullMarkdown)),
		),
	);

	const unsavedBatchCount = $derived(state.batchDrafts.filter((d) => !d.savedRecord).length);

	const canUpdateSavedNote = $derived(
		Boolean(
			state.draft?.savedRecord &&
				((state.draft.savedRecord.createdNewFile &&
					state.outputMode !== "cursor-insert" &&
					state.outputMode !== "daily-note") ||
					(!state.draft.savedRecord.createdNewFile &&
						state.draft.savedRecord.outputMode === "cursor-insert" &&
						state.outputMode === "cursor-insert") ||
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
							void controller.applySelectedMocBacklinks({
								onApprovalStart: () => onClose?.(),
							});
						}}
					>
						{$tStore("sourceCapture.applyMocBacklinksBtn", {
							count: state.mocTargets.length,
						})}
					</button>
				{/if}
				<button
					type="button"
					class="lumina-capture-btn-sm"
					onclick={() => void controller.askSavedNoteInChat().then(() => onClose?.())}
				>
					{$tStore("sourceCapture.askInChatBtn")}
				</button>
				<button
					type="button"
					class="lumina-capture-btn-sm"
					disabled={isSaving}
					onclick={() => void controller.undoLastSave()}
				>
					{$tStore("common.undo")}
				</button>
			</div>
		</div>
		{#if state.mocApplyStatus}
			<div class="lumina-capture-moc-status">{state.mocApplyStatus}</div>
		{/if}
	{/if}

	<div class="lumina-capture-save-actions">
		{#if onClose}
			<button type="button" class="lumina-capture-btn-sm" onclick={onClose}>
				{$tStore("common.close")}
			</button>
		{/if}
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
</style>

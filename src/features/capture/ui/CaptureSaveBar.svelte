<script lang="ts">
	import { untrack } from "svelte";
	import { Notice, TFile } from "obsidian";
	import type LuminaPlugin from "../../../main";
	import { captureStore } from "../../../core/store/captureStore";
	import { settingsStore } from "../../../core/store/settingsStore";
	import { t, tStore } from "../../../shared/locales/index";
	import type { CaptureSavedRecord } from "../../../shared/types/capture.types";
	import SavedNoteBanner from "../../../shared/ui/SavedNoteBanner.svelte";
	import { openLinkTextSafely } from "../../../shared/utils/workspaceNavUtils";
	import type { CaptureController } from "../captureController";
	import {
		formatBatchSavedSummary,
		isDraftDirtyAfterSave,
		isSavedFileFolderChanged,
		resolveEffectiveCaptureFolder,
	} from "../captureDirtyState";
	import { resolveSourceCapturePreferences } from "../capturePreferences";

	let {
		plugin,
		controller,
		isPro,
		isSaving,
		hasFrontmatterError,
		onOpenFrontmatterTab,
	}: {
		plugin: LuminaPlugin;
		controller: CaptureController;
		isPro: boolean;
		isSaving: boolean;
		hasFrontmatterError: boolean;
		onOpenFrontmatterTab?: () => void;
	} = $props();

	const state = $derived($captureStore);
	const liveSettings = $derived($settingsStore ?? plugin.settings);
	const capturePrefs = $derived(resolveSourceCapturePreferences(liveSettings));
	const isDailyOutput = $derived(state.outputMode === "daily-note");

	/** 외부에서 삭제된 저장 파일 경로를 추적해 저장 버튼을 재활성화합니다. */
	let deletedPaths = $state<Set<string>>(new Set());

	$effect(() => {
		const vault = plugin.app?.vault;
		if (!vault || typeof vault.on !== "function" || typeof vault.offref !== "function") {
			return;
		}
		const handleDelete = (file: { path?: string }) => {
			if (!file?.path) return;
			const next = new Set(deletedPaths);
			next.add(file.path);
			deletedPaths = next;
		};
		const ref = vault.on("delete", handleDelete);
		return () => {
			vault.offref(ref);
		};
	});

	// 새 저장이 완료되어 savedRecord 참조가 바뀔 때만 해당 경로의 삭제 추적 상태를 해제합니다.
	let lastSeenSavedRecord: CaptureSavedRecord | null = null;
	$effect(() => {
		const rec = state.draft?.savedRecord ?? null;
		if (rec === lastSeenSavedRecord) return;
		lastSeenSavedRecord = rec;
		if (!rec) return;
		untrack(() => {
			if (deletedPaths.has(rec.filePath)) {
				const next = new Set(deletedPaths);
				next.delete(rec.filePath);
				deletedPaths = next;
			}
		});
	});

	const effectiveFolder = $derived(
		resolveEffectiveCaptureFolder(state.draft, state.targetFolder, capturePrefs.defaultFolder),
	);

	// 배치 모드에서는 lastSaved의 batchRecords가 아닌 현재 초안 자체의 저장 스냅샷을 기준으로 수정 여부를 판단합니다.
	const isModifiedAfterSave = $derived(
		isDraftDirtyAfterSave(
			state.draft,
			state.batchDrafts.length <= 1 ? state.lastSaved : null,
		),
	);

	const savedRecords = $derived.by(() => {
		if (!state.lastSaved) return [];
		return state.lastSaved.batchRecords && state.lastSaved.batchRecords.length > 0
			? state.lastSaved.batchRecords
			: [state.lastSaved];
	});

	const savedBatchCount = $derived(savedRecords.length);

	const uniqueSavedFileCount = $derived(
		new Set(savedRecords.map((r) => r.filePath)).size,
	);

	const totalSavedBatchCount = $derived(
		state.batchDrafts.filter((d) => Boolean(d.savedRecord)).length,
	);

	const totalUniqueSavedBatchFileCount = $derived(
		new Set(
			state.batchDrafts
				.map((d) => d.savedRecord?.filePath)
				.filter((p): p is string => Boolean(p)),
		).size,
	);

	const unsavedBatchCount = $derived(state.batchDrafts.filter((d) => !d.savedRecord).length);

	const currentSavedRecord = $derived(state.draft?.savedRecord ?? null);

	const isSavedFileDeleted = $derived(
		Boolean(currentSavedRecord && deletedPaths.has(currentSavedRecord.filePath)),
	);

	const canUpdateSavedNote = $derived(
		Boolean(
			currentSavedRecord &&
				!isSavedFileDeleted &&
				((currentSavedRecord.createdNewFile && !isDailyOutput) ||
					(!currentSavedRecord.createdNewFile &&
						currentSavedRecord.outputMode === "daily-note" &&
						isDailyOutput)),
		),
	);

	const isFolderChangedAfterSave = $derived(
		Boolean(
			canUpdateSavedNote &&
				currentSavedRecord?.createdNewFile &&
				isSavedFileFolderChanged(currentSavedRecord, effectiveFolder),
		),
	);

	const hasPendingUpdate = $derived(isModifiedAfterSave || isFolderChangedAfterSave);

	const isUpToDateSaved = $derived(canUpdateSavedNote && !hasPendingUpdate);

	const openTargetPath = $derived(
		currentSavedRecord?.filePath ?? state.lastSaved?.filePath ?? null,
	);

	const savedSummaryText = $derived.by(() => {
		if (!state.lastSaved) return "";
		if (savedBatchCount > 1) {
			return formatBatchSavedSummary(savedRecords, $tStore);
		}
		if (!state.lastSaved.createdNewFile && state.lastSaved.outputMode === "daily-note") {
			return $tStore("sourceCapture.notices.appendedDailyNote", {
				path: state.lastSaved.filePath,
			});
		}
		return $tStore("sourceCapture.notices.saved", { path: state.lastSaved.filePath });
	});

	const primarySaveLabel = $derived.by(() => {
		if (isUpToDateSaved) {
			return `✓ ${
				isDailyOutput
					? $tStore("sourceCapture.appendedLabel")
					: $tStore("sourceCapture.savedLabel")
			}`;
		}
		if (canUpdateSavedNote) {
			return $tStore("sourceCapture.updateSavedBtn");
		}
		return isDailyOutput
			? $tStore("sourceCapture.appendDailyNoteBtn")
			: $tStore("sourceCapture.saveBtn");
	});

	function openSavedNote(): void {
		if (!openTargetPath) return;
		const getByPath = plugin.app?.vault?.getAbstractFileByPath;
		if (typeof getByPath === "function") {
			const existing = getByPath.call(plugin.app.vault, openTargetPath);
			if (!(existing instanceof TFile)) {
				const next = new Set(deletedPaths);
				next.add(openTargetPath);
				deletedPaths = next;
				new Notice(t("sourceCapture.notices.savedFileMissing", { path: openTargetPath }));
				return;
			}
		}
		void openLinkTextSafely(plugin.app, openTargetPath, "", true);
	}
</script>

<!-- 하단 저장 & Undo & A안 MOC 역링크 분리 실행 바 -->
<div class="lumina-capture-save-bar">
	{#if state.lastSaved}
		<SavedNoteBanner
			variant="surface"
			summaryText={savedSummaryText}
			unsavedBadgeText={hasPendingUpdate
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
				{#if openTargetPath}
					<button
						type="button"
						class="lumina-capture-btn-sm lumina-capture-open-note-btn"
						title={openTargetPath}
						onclick={openSavedNote}
					>
						{$tStore("common.openNote")}
					</button>
				{/if}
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
					{uniqueSavedFileCount > 1
						? $tStore("sourceCapture.askAllInChatBtn", { count: uniqueSavedFileCount })
						: $tStore("sourceCapture.askInChatBtn")}
				</button>
				{#if savedBatchCount === 1 && totalUniqueSavedBatchFileCount > 1}
					<button
						type="button"
						class="lumina-capture-btn-sm lumina-capture-ask-all-chat-btn"
						onclick={() => void controller.askSavedNoteInChat("all-batch")}
					>
						{$tStore("sourceCapture.askAllInChatBtn", { count: totalUniqueSavedBatchFileCount })}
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
				class="lumina-capture-btn-sm lumina-capture-save-all-btn"
				disabled={isSaving || hasFrontmatterError || unsavedBatchCount === 0}
				onclick={() => void controller.saveAllBatchDrafts()}
			>
				{#if unsavedBatchCount === 0}
					✓ {isDailyOutput
						? $tStore("sourceCapture.allAppendedLabel")
						: $tStore("sourceCapture.allSavedLabel")}
				{:else if unsavedBatchCount < state.batchDrafts.length}
					{isDailyOutput
						? $tStore("sourceCapture.appendRemainingDailyBtn", { count: unsavedBatchCount })
						: $tStore("sourceCapture.saveRemainingBtn", { count: unsavedBatchCount })}
				{:else}
					{isDailyOutput
						? $tStore("sourceCapture.appendAllDailyBtn", { count: state.batchDrafts.length })
						: $tStore("sourceCapture.saveAllBtn", { count: state.batchDrafts.length })}
				{/if}
			</button>
		{/if}
		<button
			type="button"
			class="lumina-capture-save-btn"
			class:mod-cta={!isUpToDateSaved}
			disabled={isSaving || hasFrontmatterError || isUpToDateSaved}
			onclick={() => void controller.saveCurrentDraft()}
		>
			{primarySaveLabel}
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

	.lumina-capture-save-btn {
		cursor: pointer;
	}

	.lumina-capture-save-btn:disabled {
		cursor: not-allowed;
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

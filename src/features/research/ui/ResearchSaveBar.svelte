<script lang="ts">
	import { Notice, TFile } from "obsidian";
	import type LuminaPlugin from "../../../main";
	import { hasProFeature } from "../../../core/store/entitlementStore";
	import { patchResearchState, researchStore } from "../../../core/store/researchStore";
	import { t, tStore } from "../../../shared/locales/index";
	import BatchFolderSelect from "../../../shared/ui/BatchFolderSelect.svelte";
	import { listVaultFolders } from "../../../shared/utils/vaultQueryUtils";
	import { openLinkTextSafely } from "../../../shared/utils/workspaceNavUtils";
	import type { ResearchController } from "../researchController";
	import { computeResearchNotePath } from "../writer/researchNoteWriter";
	import { subscribeVaultEvents } from "./vaultWatchHelper";

	let {
		plugin,
		controller,
		onPickMocNote,
	}: {
		plugin: LuminaPlugin;
		controller: ResearchController;
		onPickMocNote: () => void;
	} = $props();

	const UNDO_CONFIRM_TIMEOUT_MS = 3000;

	const state = $derived($researchStore);
	const isPro = hasProFeature("deep-research");
	const isSaving = $derived(state.phase === "saving");
	const undoKind = $derived(state.lastSaveUndoKind);
	const savedFilePath = $derived(state.lastSaved?.filePath ?? null);
	const isUndoDisabled = $derived(isSaving || state.isUndoingSave);
	let confirmingUndo = $state(false);

	// 세션·저장 파일·Undo 유형·비활성 상태가 바뀌면 대기 중인 삭제 확인 상태를 즉시 해제
	$effect(() => {
		void undoKind;
		void savedFilePath;
		void state.sessionId;
		void isUndoDisabled;
		confirmingUndo = false;
	});

	// 삭제 확인 대기 상태는 3초 뒤 자동으로 원복
	$effect(() => {
		if (!confirmingUndo) return;
		const timer = window.setTimeout(() => {
			confirmingUndo = false;
		}, UNDO_CONFIRM_TIMEOUT_MS);
		return () => window.clearTimeout(timer);
	});

	function handleUndoClick() {
		if (isUndoDisabled || !undoKind) return;
		if (undoKind === "trash" && !confirmingUndo) {
			confirmingUndo = true;
			return;
		}
		confirmingUndo = false;
		void controller.undoLastSave();
	}

	// 볼트 내 폴더 생성·삭제·이름변경 시 드롭다운 목록을 즉시 갱신
	let vaultRevision = $state(0);
	$effect(() =>
		subscribeVaultEvents(plugin.app, ["create", "delete", "rename"], () => {
			vaultRevision += 1;
		}),
	);

	const vaultFolders = $derived.by(() => {
		void vaultRevision;
		return listVaultFolders(plugin.app);
	});

	const canUpdateExisting = $derived.by(() => {
		void vaultRevision;
		if (!state.draft || !state.lastSaved) return false;
		const getByPath = plugin.app?.vault?.getAbstractFileByPath;
		if (typeof getByPath !== "function") return false;
		const existing = getByPath.call(plugin.app.vault, state.lastSaved.filePath);
		if (!(existing instanceof TFile)) return false;
		try {
			const expectedPath = computeResearchNotePath(plugin.app, state.targetFolder, state.draft.title);
			return expectedPath.toLowerCase() === state.lastSaved.filePath.toLowerCase();
		} catch {
			return false;
		}
	});

	function openSavedNote() {
		if (!state.lastSaved) return;
		const getByPath = plugin.app?.vault?.getAbstractFileByPath;
		if (typeof getByPath === "function") {
			const existing = getByPath.call(plugin.app.vault, state.lastSaved.filePath);
			if (!(existing instanceof TFile)) {
				new Notice(t("deepResearch.errors.savedFileMissing", { path: state.lastSaved.filePath }));
				return;
			}
		}
		void openLinkTextSafely(plugin.app, state.lastSaved.filePath, "", true);
	}
</script>

{#if state.draft}
	<div class="lumina-save-bar">
		<div class="lumina-save-fields">
			<div class="lumina-save-field lumina-save-title-field">
				<label class="lumina-save-label" for="lumina-research-save-title">
					{$tStore("deepResearch.save.titleLabel")}
				</label>
				<div class="lumina-save-title-wrap">
					<input
						id="lumina-research-save-title"
						type="text"
						class="lumina-save-title"
						placeholder={$tStore("deepResearch.save.titlePlaceholder")}
						value={state.draft.title}
						disabled={isSaving}
						oninput={(e) => controller.updateDraft({ title: (e.currentTarget as HTMLInputElement).value })}
					/>
					<span class="lumina-save-ext" aria-hidden="true">.md</span>
				</div>
			</div>
			<div class="lumina-save-field lumina-save-folder">
				<label class="lumina-save-label" for="lumina-research-save-folder">
					{$tStore("deepResearch.save.folderLabel")}
				</label>
				<BatchFolderSelect
					id="lumina-research-save-folder"
					folders={vaultFolders}
					value={state.targetFolder}
					placeholder={$tStore("deepResearch.save.folderPlaceholder")}
					disabled={isSaving}
					onChange={(val) => patchResearchState({ targetFolder: val })}
				/>
			</div>
			<div class="lumina-save-btn-group">
				<button
					type="button"
					class="lumina-pill-btn lumina-save-moc-btn"
					onclick={() => {
						if (!$isPro) {
							controller.addMocTarget({ path: "", basename: "", sectionHeading: "" });
							return;
						}
						onPickMocNote();
					}}
				>
					{$tStore("deepResearch.save.pickMocBtn")}{!$isPro ? " 🔒" : ""}
				</button>
				{#if canUpdateExisting}
					<button
						type="button"
						class="lumina-save-copy-btn"
						disabled={isSaving || !state.draft.title.trim()}
						onclick={() => void controller.saveReport("copy")}
					>
						{$tStore("deepResearch.save.saveCopyBtn")}
					</button>
				{/if}
				<button
					type="button"
					class="mod-cta lumina-save-cta"
					disabled={isSaving || !state.draft.title.trim()}
					onclick={() => void controller.saveReport()}
				>
					{isSaving
						? $tStore("deepResearch.save.savingBtn")
						: canUpdateExisting
							? $tStore("deepResearch.save.updateBtn")
							: $tStore("deepResearch.save.saveBtn")}
				</button>
			</div>
		</div>

		{#if state.mocTargets.length > 0}
			<div class="lumina-moc-chips">
				{#each state.mocTargets as moc (moc.path)}
					<span class="lumina-moc-chip">
						[[{moc.basename}]]
						<button type="button" onclick={() => controller.removeMocTarget(moc.path)}>×</button>
					</span>
				{/each}
			</div>
		{/if}

		{#if state.lastSaved}
			<div class="lumina-saved-row">
				<span class="lumina-saved-path-wrap">
					<span class="lumina-saved-path">✓ {state.lastSaved.filePath}</span>
					{#if state.isDraftDirty}
						<span class="lumina-unsaved-badge">{$tStore("deepResearch.save.unsavedChangesBadge")}</span>
					{/if}
				</span>
				<div class="lumina-saved-actions">
					<button type="button" onclick={openSavedNote}>
						{$tStore("common.openNote")}
					</button>
					<button type="button" class="mod-cta" onclick={() => void controller.askReportInChat()}>
						{$tStore("deepResearch.save.askInChatBtn")}
					</button>
					{#if state.mocTargets.length > 0 && $isPro}
						<button
							type="button"
							disabled={state.isApplyingMoc}
							onclick={() => void controller.applyMocBacklinks()}
						>
							{$tStore("deepResearch.save.applyMocBtn", { count: state.mocTargets.length })}
						</button>
					{/if}
					{#if undoKind}
						<button
							type="button"
							class="lumina-save-undo-btn"
							class:is-confirming={confirmingUndo && undoKind === "trash"}
							disabled={isUndoDisabled}
							title={undoKind === "trash"
								? $tStore("deepResearch.save.undoDeleteTooltip")
								: $tStore("deepResearch.save.undoRestoreTooltip")}
							onclick={handleUndoClick}
						>
							{undoKind === "trash"
								? confirmingUndo
									? $tStore("deepResearch.save.confirmUndoDeleteBtn")
									: $tStore("deepResearch.save.undoDeleteBtn")
								: $tStore("deepResearch.save.undoRestoreBtn")}
						</button>
					{/if}
				</div>
			</div>
		{/if}

		{#if state.mocApplyStatus}
			<div class="lumina-moc-status">{state.mocApplyStatus}</div>
		{/if}
	</div>
{/if}

<style>
	.lumina-save-bar {
		border-top: 1px solid var(--background-modifier-border);
		padding: 10px 14px;
		background: var(--background-secondary);
		display: flex;
		flex-direction: column;
		gap: 8px;
	}
	.lumina-save-fields {
		display: flex;
		flex-wrap: wrap;
		gap: 8px;
		align-items: flex-end;
	}
	.lumina-save-field {
		display: flex;
		flex-direction: column;
		gap: 3px;
		min-width: 0;
	}
	.lumina-save-label {
		font-size: 0.72em;
		font-weight: 500;
		line-height: 1.1;
		color: var(--text-muted);
		white-space: nowrap;
	}
	.lumina-save-title-field {
		flex: 2 1 180px;
	}
	.lumina-save-title-wrap {
		position: relative;
		display: flex;
		align-items: center;
		width: 100%;
	}
	.lumina-save-title {
		box-sizing: border-box;
		width: 100%;
		min-width: 0;
		padding: 5px 34px 5px 8px;
		border: 1px solid var(--background-modifier-border);
		border-radius: 6px;
		background: var(--background-primary);
		color: var(--text-normal);
		font-size: 12px;
	}
	.lumina-save-ext {
		position: absolute;
		right: 8px;
		font-size: 0.76em;
		color: var(--text-faint);
		pointer-events: none;
		user-select: none;
	}
	.lumina-save-folder {
		flex: 1 1 140px;
	}
	/* 세로 flex-direction 컬럼에서 BatchFolderSelect의 flex: 1 1 0이 세로축으로 작용하지 않도록 보정 */
	.lumina-save-folder :global(.lumina-folder-select) {
		flex: 0 0 auto;
	}
	.lumina-save-btn-group {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		flex-shrink: 0;
	}
	.lumina-save-bar .lumina-save-btn-group button.lumina-save-moc-btn {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		gap: 4px;
		height: var(--input-height, 30px);
		padding: var(--size-4-1, 4px) var(--size-4-3, 12px);
		border-radius: var(--button-radius, 6px);
		font-size: var(--font-ui-small, 12px);
		font-weight: var(--font-medium, 500);
		color: var(--text-normal);
		background: var(--interactive-normal);
		border: 1px solid var(--background-modifier-border);
		box-shadow: var(--input-shadow);
		cursor: pointer;
		white-space: nowrap;
		transition: background 0.12s ease, border-color 0.12s ease;
	}
	.lumina-save-bar .lumina-save-btn-group button.lumina-save-moc-btn:hover {
		background: var(--interactive-hover);
		border-color: var(--background-modifier-border-hover);
	}
	.lumina-save-bar .lumina-save-btn-group button.lumina-save-moc-btn:focus-visible {
		outline: 2px solid var(--interactive-accent);
		outline-offset: 1px;
	}
	.lumina-save-copy-btn {
		cursor: pointer;
		white-space: nowrap;
	}
	.lumina-save-copy-btn:disabled {
		cursor: not-allowed;
	}
	.lumina-save-cta {
		cursor: pointer;
	}
	.lumina-save-cta:disabled {
		cursor: not-allowed;
	}
	.lumina-moc-chips {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
	}
	.lumina-moc-chip {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		font-size: 0.78em;
		padding: 2px 8px;
		border-radius: 999px;
		background: var(--background-primary);
		border: 1px solid var(--background-modifier-border);
	}
	.lumina-moc-chip button {
		background: transparent;
		border: none;
		box-shadow: none;
		padding: 0;
		cursor: pointer;
	}
	.lumina-saved-row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		flex-wrap: wrap;
		font-size: 0.82em;
	}
	.lumina-saved-path-wrap {
		display: inline-flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 6px;
		min-width: 0;
	}
	.lumina-saved-path {
		color: var(--text-success, var(--interactive-accent));
		font-weight: 600;
	}
	.lumina-unsaved-badge {
		font-size: 0.82em;
		padding: 1px 6px;
		border-radius: 999px;
		color: var(--text-warning);
		background: color-mix(in srgb, var(--text-warning) 14%, transparent);
		border: 1px solid color-mix(in srgb, var(--text-warning) 35%, transparent);
	}
	.lumina-saved-actions {
		display: inline-flex;
		flex-wrap: wrap;
		gap: 6px;
	}
	.lumina-save-undo-btn {
		cursor: pointer;
		transition: background-color 0.12s ease, border-color 0.12s ease, color 0.12s ease;
	}
	.lumina-save-undo-btn:disabled {
		cursor: not-allowed;
	}
	.lumina-save-undo-btn.is-confirming {
		color: var(--text-error);
		border-color: color-mix(in srgb, var(--text-error) 50%, transparent);
		background: color-mix(in srgb, var(--text-error) 10%, var(--background-primary));
		font-weight: 600;
	}
	.lumina-save-undo-btn.is-confirming:hover:not(:disabled) {
		color: var(--text-error);
		background: color-mix(in srgb, var(--text-error) 16%, var(--background-primary));
	}
	.lumina-moc-status {
		font-size: 0.78em;
		color: var(--text-muted);
	}
</style>

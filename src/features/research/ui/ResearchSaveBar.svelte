<script lang="ts">
	import type LuminaPlugin from "../../../main";
	import { hasProFeature } from "../../../core/store/entitlementStore";
	import { patchResearchState, researchStore } from "../../../core/store/researchStore";
	import { tStore } from "../../../shared/locales/index";
	import type { ResearchController } from "../researchController";

	let {
		plugin,
		controller,
		onPickMocNote,
	}: {
		plugin: LuminaPlugin;
		controller: ResearchController;
		onPickMocNote: () => void;
	} = $props();

	const state = $derived($researchStore);
	const isPro = hasProFeature("deep-research");
	const isSaving = $derived(state.phase === "saving");

	function openSavedNote() {
		if (!state.lastSaved) return;
		void plugin.app.workspace.openLinkText(state.lastSaved.filePath, "", true);
	}
</script>

{#if state.draft}
	<div class="lumina-save-bar">
		<div class="lumina-save-fields">
			<input
				type="text"
				class="lumina-save-title"
				placeholder={$tStore("deepResearch.save.titlePlaceholder")}
				value={state.draft.title}
				oninput={(e) => controller.updateDraft({ title: (e.currentTarget as HTMLInputElement).value })}
			/>
			<input
				type="text"
				class="lumina-save-folder"
				placeholder={$tStore("deepResearch.save.folderPlaceholder")}
				value={state.targetFolder}
				oninput={(e) => patchResearchState({ targetFolder: (e.currentTarget as HTMLInputElement).value })}
			/>
			<button
				type="button"
				class="lumina-pill-btn"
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
			<button
				type="button"
				class="mod-cta"
				disabled={isSaving || !state.draft.title.trim()}
				onclick={() => void controller.saveReport()}
			>
				{isSaving ? $tStore("deepResearch.save.savingBtn") : $tStore("deepResearch.save.saveBtn")}
			</button>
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
				<span class="lumina-saved-path">✓ {state.lastSaved.filePath}</span>
				<div class="lumina-saved-actions">
					<button type="button" onclick={openSavedNote}>
						{$tStore("deepResearch.save.openNoteBtn")}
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
					<button type="button" onclick={() => void controller.undoLastSave()}>
						{$tStore("deepResearch.save.undoBtn")}
					</button>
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
		align-items: center;
	}
	.lumina-save-title {
		flex: 2;
		min-width: 160px;
	}
	.lumina-save-folder {
		flex: 1;
		min-width: 110px;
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
	.lumina-saved-path {
		color: var(--text-success, var(--interactive-accent));
		font-weight: 600;
	}
	.lumina-saved-actions {
		display: inline-flex;
		flex-wrap: wrap;
		gap: 6px;
	}
	.lumina-moc-status {
		font-size: 0.78em;
		color: var(--text-muted);
	}
</style>

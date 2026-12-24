<script lang="ts">
	import { Component, MarkdownRenderer } from "obsidian";
	import type LuminaPlugin from "../../../main";
	import { patchResearchState, researchStore } from "../../../core/store/researchStore";
	import { tStore } from "../../../shared/locales/index";
	import type { ResearchController } from "../researchController";

	let {
		plugin,
		controller,
	}: {
		plugin: LuminaPlugin;
		controller: ResearchController;
	} = $props();

	const state = $derived($researchStore);
	const draft = $derived(state.draft);
	let viewMode = $state<"preview" | "edit">("preview");
	let previewEl = $state<HTMLDivElement | null>(null);

	// Obsidian MarkdownRenderer로 안전하게 렌더링(절대 {@html} 미사용)하고 언마운트 시 Component 정리
	$effect(() => {
		if (viewMode !== "preview" || !previewEl || !draft) return;
		const container = previewEl;
		container.empty();
		const renderComponent = new Component();
		renderComponent.load();
		void MarkdownRenderer.render(
			plugin.app,
			draft.bodyMarkdown,
			container,
			"",
			renderComponent,
		);
		container.addEventListener("click", handlePreviewClick);
		return () => {
			container.removeEventListener("click", handlePreviewClick);
			renderComponent.unload();
		};
	});

	function handlePreviewClick(e: MouseEvent) {
		const target = e.target;
		if (!(target instanceof HTMLElement)) return;
		const link = target.closest("a.internal-link");
		if (link) {
			e.preventDefault();
			const href = link.getAttribute("data-href") || link.textContent?.trim() || "";
			const matched = state.evidence.find(
				(item) =>
					item.sourceType === "vault" &&
					(item.title.toLowerCase() === href.toLowerCase() ||
						item.path?.toLowerCase().endsWith(`/${href.toLowerCase()}.md`)),
			);
			if (matched) {
				patchResearchState({ highlightedEvidenceId: matched.id });
			}
			return;
		}
		// [1], [2] 형태 웹 인용 텍스트 클릭 시 해당 출처 카드 하이라이트
		const text = target.textContent?.trim() ?? "";
		const numMatch = text.match(/^\[(\d+)\]$/);
		if (numMatch && draft?.webCitationNumbers) {
			const num = Number(numMatch[1]);
			const foundEntry = Object.entries(draft.webCitationNumbers).find(([, n]) => n === num);
			if (foundEntry) {
				patchResearchState({ highlightedEvidenceId: foundEntry[0] });
			}
		}
	}
</script>

{#if draft}
	<div class="lumina-report-pane">
		<div class="lumina-report-toolbar">
			<div class="lumina-report-mode-tabs">
				<button
					type="button"
					class="lumina-pill-btn"
					class:is-active={viewMode === "preview"}
					onclick={() => (viewMode = "preview")}
				>
					{$tStore("deepResearch.report.previewTab")}
				</button>
				<button
					type="button"
					class="lumina-pill-btn"
					class:is-active={viewMode === "edit"}
					onclick={() => (viewMode = "edit")}
				>
					{$tStore("deepResearch.report.editTab")}
				</button>
			</div>
			<div class="lumina-report-stats">
				<span>{$tStore("deepResearch.report.usedSources", { count: draft.usedEvidenceIds.length })}</span>
				{#if draft.strippedHallucinatedIds.length > 0}
					<span class="lumina-warn-pill">
						{$tStore("deepResearch.report.strippedCitations", { count: draft.strippedHallucinatedIds.length })}
					</span>
				{/if}
			</div>
		</div>

		{#if draft.conflicts.length > 0 || draft.knowledgeGaps.length > 0}
			<details class="lumina-insights-box">
				<summary>
					{$tStore("deepResearch.report.insightsSummary", {
						conflicts: draft.conflicts.length,
						gaps: draft.knowledgeGaps.length,
					})}
				</summary>
				{#if draft.conflicts.length > 0}
					<div class="lumina-insight-group">
						<div class="lumina-insight-title">{$tStore("deepResearch.report.conflictsHeading")}</div>
						<ul>
							{#each draft.conflicts as c}
								<li><strong>{c.sourceA}</strong> vs <strong>{c.sourceB}</strong>: {c.summary}</li>
							{/each}
						</ul>
					</div>
				{/if}
				{#if draft.knowledgeGaps.length > 0}
					<div class="lumina-insight-group">
						<div class="lumina-insight-title">{$tStore("deepResearch.report.gapsHeading")}</div>
						<ul>
							{#each draft.knowledgeGaps as gap}
								<li>{gap}</li>
							{/each}
						</ul>
					</div>
				{/if}
			</details>
		{/if}

		{#if viewMode === "preview"}
			<div class="lumina-report-preview markdown-rendered" bind:this={previewEl}></div>
		{:else}
			<textarea
				class="lumina-report-editor"
				value={draft.bodyMarkdown}
				oninput={(e) => controller.updateDraft({ bodyMarkdown: (e.currentTarget as HTMLTextAreaElement).value })}
			></textarea>
		{/if}
	</div>
{/if}

<style>
	.lumina-report-pane {
		display: flex;
		flex-direction: column;
		flex: 1;
		min-height: 0;
		padding: 10px 14px;
		gap: 8px;
		overflow: hidden;
	}
	.lumina-report-toolbar {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		flex-wrap: wrap;
	}
	.lumina-report-mode-tabs {
		display: inline-flex;
		gap: 4px;
	}
	.lumina-report-stats {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		font-size: 0.78em;
		color: var(--text-muted);
	}
	.lumina-warn-pill {
		padding: 1px 6px;
		border-radius: 999px;
		color: var(--text-warning);
		background: color-mix(in srgb, var(--text-warning) 14%, transparent);
	}
	.lumina-insights-box {
		border: 1px solid var(--background-modifier-border);
		border-radius: 8px;
		padding: 6px 10px;
		background: var(--background-secondary);
		font-size: 0.82em;
	}
	.lumina-insight-group {
		margin-top: 6px;
	}
	.lumina-insight-title {
		font-weight: 600;
		margin-bottom: 3px;
	}
	.lumina-insights-box ul {
		margin: 0;
		padding-left: 18px;
	}
	.lumina-report-preview {
		flex: 1;
		overflow-y: auto;
		padding: 4px 2px 16px;
		line-height: 1.6;
		user-select: text;
	}
	.lumina-report-editor {
		flex: 1;
		width: 100%;
		resize: none;
		font-family: var(--font-monospace);
		font-size: 0.86em;
		line-height: 1.5;
	}
</style>

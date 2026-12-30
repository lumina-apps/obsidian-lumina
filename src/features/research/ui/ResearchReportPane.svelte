<script lang="ts">
	import type LuminaPlugin from "../../../main";
	import { patchResearchState, researchStore } from "../../../core/store/researchStore";
	import { tStore } from "../../../shared/locales/index";
	import MarkdownPreview from "../../../shared/ui/MarkdownPreview.svelte";
	import { icon } from "../../../shared/utils/iconAction";
	import { openLinkTextSafely } from "../../../shared/utils/workspaceNavUtils";
	import type { ResearchController } from "../researchController";
	import { extractLegacyReferencesMarkdown } from "../writer/researchHeadingLabels";

	let {
		plugin,
		controller,
		isCompact = false,
		onOpenSaveTab,
	}: {
		plugin: LuminaPlugin;
		controller: ResearchController;
		isCompact?: boolean;
		onOpenSaveTab?: () => void;
	} = $props();

	const state = $derived($researchStore);
	const draft = $derived(state.draft);
	const bodyMarkdown = $derived(state.draft?.bodyMarkdown ?? "");
	const webCitationNumbers = $derived(state.draft?.webCitationNumbers);
	const previewReferencesMarkdown = $derived(
		draft
			? (draft.referencesMarkdown ?? extractLegacyReferencesMarkdown(draft.fullMarkdown))
			: "",
	);
	const needsSave = $derived(Boolean(draft && (!state.lastSaved || state.isDraftDirty)));
	let viewMode = $state<"preview" | "edit">("preview");

	function handleReportRendered(el: HTMLElement): void {
		enhanceWebCitationTokens(el, webCitationNumbers);
	}

	/**
	 * 렌더링된 본문 텍스트 노드 내의 [1], [2] 형태 웹 인용 표기를 클릭 가능한 인라인 버튼으로 감쌉니다.
	 * (원본 마크다운 및 편집·저장 내용은 변경하지 않음)
	 */
	function enhanceWebCitationTokens(
		container: HTMLElement,
		webCitationNumbers?: Record<string, number>,
	): void {
		if (!webCitationNumbers || typeof document === "undefined" || typeof NodeFilter === "undefined") {
			return;
		}
		const validNums = new Set<number>(Object.values(webCitationNumbers));
		if (validNums.size === 0) return;

		const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
		const targets: Text[] = [];
		let node = walker.nextNode();
		while (node) {
			if (node.nodeType === Node.TEXT_NODE) {
				const textNode = node as Text;
				const parent = textNode.parentElement;
				const value = textNode.nodeValue ?? "";
				if (
					value.includes("[") &&
					!parent?.closest("a, button, code, pre, script, style")
				) {
					targets.push(textNode);
				}
			}
			node = walker.nextNode();
		}

		for (const textNode of targets) {
			const raw = textNode.nodeValue ?? "";
			const tokenRegex = /\[(\d+)\]/g;
			let match: RegExpExecArray | null;
			let lastIndex = 0;
			let replaced = false;
			const frag = document.createDocumentFragment();

			while ((match = tokenRegex.exec(raw)) !== null) {
				const num = Number(match[1]);
				if (!validNums.has(num)) continue;
				if (match.index > lastIndex) {
					frag.appendChild(document.createTextNode(raw.slice(lastIndex, match.index)));
				}
				const btn = document.createElement("button");
				btn.type = "button";
				btn.className = "lumina-web-citation-ref";
				btn.dataset.webCitationNum = String(num);
				btn.textContent = match[0];
				frag.appendChild(btn);
				lastIndex = match.index + match[0].length;
				replaced = true;
			}

			if (replaced) {
				if (lastIndex < raw.length) {
					frag.appendChild(document.createTextNode(raw.slice(lastIndex)));
				}
				textNode.parentNode?.replaceChild(frag, textNode);
			}
		}
	}

	function highlightWebCitationByNumber(num: number): void {
		if (!draft?.webCitationNumbers) return;
		const foundEntry = Object.entries(draft.webCitationNumbers).find(([, n]) => n === num);
		if (foundEntry) {
			patchResearchState({ highlightedEvidenceId: foundEntry[0] });
		}
	}

	function handlePreviewClick(e: MouseEvent) {
		const target = e.target;
		if (!(target instanceof HTMLElement)) return;
		const webBtn = target.closest("button.lumina-web-citation-ref");
		if (webBtn instanceof HTMLElement) {
			e.preventDefault();
			const num = Number(webBtn.dataset.webCitationNum);
			if (Number.isFinite(num)) {
				highlightWebCitationByNumber(num);
			}
			return;
		}
		const link = target.closest("a.internal-link");
		if (link) {
			e.preventDefault();
			const href = link.getAttribute("data-href") || link.textContent?.trim() || "";
			const lowerHref = href.toLowerCase();
			// 동명 노트가 있을 때 정확한 경로 일치를 제목/접미사 일치보다 우선 적용
			const matched =
				state.evidence.find(
					(item) =>
						item.sourceType === "vault" &&
						(item.path?.toLowerCase() === lowerHref ||
							item.path?.toLowerCase() === `${lowerHref}.md`),
				) ??
				state.evidence.find(
					(item) =>
						item.sourceType === "vault" &&
						(item.title.toLowerCase() === lowerHref ||
							item.path?.toLowerCase().endsWith(`/${lowerHref}.md`)),
				);
			if (matched) {
				patchResearchState({ highlightedEvidenceId: matched.id });
			} else if (href) {
				void openLinkTextSafely(plugin.app, href, "", true);
			}
			return;
		}
		// [1], [2] 형태 웹 인용 텍스트 클릭 시 해당 출처 카드 하이라이트 (레거시 단일 노드 폴백)
		const text = target.textContent?.trim() ?? "";
		const numMatch = text.match(/^\[(\d+)\]$/);
		if (numMatch) {
			highlightWebCitationByNumber(Number(numMatch[1]));
		}
	}
</script>

{#if draft}
	<div class="lumina-report-pane">
		{#if draft.title.trim()}
			<div class="lumina-report-heading" title={draft.title}>{draft.title}</div>
		{/if}
		<div class="lumina-report-toolbar">
			<div class="lumina-report-mode-tabs" role="group">
				<button
					type="button"
					class="lumina-report-mode-btn"
					class:is-active={viewMode === "preview"}
					aria-pressed={viewMode === "preview"}
					onclick={() => (viewMode = "preview")}
				>
					<span class="lumina-report-mode-icon" use:icon={"eye"} aria-hidden="true"></span>
					<span>{$tStore("common.preview")}</span>
				</button>
				<button
					type="button"
					class="lumina-report-mode-btn"
					class:is-active={viewMode === "edit"}
					aria-pressed={viewMode === "edit"}
					onclick={() => (viewMode = "edit")}
				>
					<span class="lumina-report-mode-icon" use:icon={"pencil"} aria-hidden="true"></span>
					<span>{$tStore("deepResearch.report.editTab")}</span>
				</button>
			</div>
			<div class="lumina-report-stats">
				<span>{$tStore("deepResearch.report.usedSources", { count: draft.usedEvidenceIds.length })}</span>
				{#if draft.strippedHallucinatedIds.length > 0}
					<span class="lumina-warn-pill">
						{$tStore("deepResearch.report.strippedCitations", { count: draft.strippedHallucinatedIds.length })}
					</span>
				{/if}
				{#if isCompact && onOpenSaveTab}
					<button
						type="button"
						class="lumina-report-compact-save-btn"
						class:mod-cta={needsSave}
						onclick={onOpenSaveTab}
					>
						{needsSave
							? $tStore("deepResearch.save.openSaveTabBtn")
							: `✓ ${$tStore("common.save")}`}
					</button>
				{/if}
			</div>
		</div>

		{#if draft.truncated}
			<div class="lumina-truncation-banner" role="alert">
				{$tStore("deepResearch.report.truncatedWarning")}
			</div>
		{/if}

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
								<li><strong>{c.sourceA}</strong> vs <strong>{c.sourceB}</strong>: {c.summary || `${c.claimA} ↔ ${c.claimB}`}</li>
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
			<div class="lumina-report-preview-scroll">
				<MarkdownPreview
					app={plugin.app}
					markdown={bodyMarkdown}
					sourcePath=""
					className="lumina-report-preview"
					bindLinks={false}
					renderKey={webCitationNumbers}
					onRendered={handleReportRendered}
					onClick={handlePreviewClick}
				/>
				{#if previewReferencesMarkdown}
					<div
						class="lumina-report-references-section"
						aria-label={$tStore("deepResearch.report.referencesReadonlyHint")}
					>
						<div class="lumina-report-references-caption">
							{$tStore("deepResearch.report.referencesReadonlyHint")}
						</div>
						<MarkdownPreview
							app={plugin.app}
							markdown={previewReferencesMarkdown}
							sourcePath=""
							className="lumina-report-references-preview"
							bindLinks={false}
							onClick={handlePreviewClick}
						/>
					</div>
				{/if}
			</div>
		{:else}
			{#if isCompact}
				<label class="lumina-report-compact-title-field">
					<span class="lumina-report-compact-title-label">
						{$tStore("deepResearch.save.titleLabel")}
					</span>
					<input
						type="text"
						class="lumina-report-compact-title-input"
						value={draft.title}
						placeholder={$tStore("deepResearch.save.titlePlaceholder")}
						oninput={(e) =>
							controller.updateDraft({ title: (e.currentTarget as HTMLInputElement).value })}
					/>
				</label>
			{/if}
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
	.lumina-report-heading {
		font-size: 1.02em;
		font-weight: 600;
		line-height: 1.3;
		color: var(--text-normal);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		flex-shrink: 0;
	}
	.lumina-report-compact-save-btn {
		padding: 3px 9px;
		font-size: 0.92em;
		height: auto;
		white-space: nowrap;
		cursor: pointer;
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
		align-items: center;
		gap: 2px;
		padding: 2px;
		border-radius: 7px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-secondary);
		flex-shrink: 0;
	}
	button.lumina-report-mode-btn {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		height: auto;
		padding: 3px 9px;
		border: none;
		border-radius: 5px;
		background: transparent;
		box-shadow: none;
		color: var(--text-muted);
		font-size: 0.78em;
		font-weight: 500;
		line-height: 1.3;
		white-space: nowrap;
		cursor: pointer;
		transition: background 0.12s ease, color 0.12s ease;
	}
	button.lumina-report-mode-btn:hover {
		color: var(--text-normal);
		box-shadow: none;
	}
	button.lumina-report-mode-btn.is-active {
		background: var(--background-primary);
		color: var(--text-normal);
		font-weight: 600;
		box-shadow: 0 1px 2px rgba(0, 0, 0, 0.1);
	}
	.lumina-report-mode-icon {
		display: inline-flex;
		align-items: center;
		width: 12px;
		height: 12px;
		flex-shrink: 0;
	}
	.lumina-report-mode-icon :global(svg) {
		width: 12px;
		height: 12px;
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
	.lumina-truncation-banner {
		padding: 7px 10px;
		border-radius: 8px;
		border: 1px solid color-mix(in srgb, var(--text-warning) 35%, transparent);
		background: color-mix(in srgb, var(--text-warning) 12%, transparent);
		color: var(--text-warning);
		font-size: 0.8em;
		line-height: 1.45;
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
	.lumina-report-preview-scroll {
		flex: 1;
		min-height: 0;
		overflow-y: auto;
		padding: 4px 2px 16px;
	}
	.lumina-report-pane :global(.lumina-report-preview) {
		line-height: 1.6;
		user-select: text;
	}
	.lumina-report-references-section {
		margin-top: 16px;
		padding-top: 12px;
		border-top: 1px dashed var(--background-modifier-border);
	}
	.lumina-report-references-caption {
		font-size: 0.74em;
		color: var(--text-muted);
		margin-bottom: 6px;
	}
	.lumina-report-pane :global(.lumina-report-references-preview) {
		line-height: 1.55;
		user-select: text;
		opacity: 0.92;
	}
	.lumina-report-pane :global(.lumina-report-preview button.lumina-web-citation-ref) {
		display: inline;
		height: auto;
		min-height: 0;
		padding: 0 3px;
		margin: 0 1px;
		border: none;
		border-radius: 4px;
		background: color-mix(in srgb, var(--interactive-accent) 14%, transparent);
		box-shadow: none;
		color: var(--text-accent);
		font-size: 0.85em;
		font-weight: 600;
		line-height: 1.2;
		vertical-align: baseline;
		cursor: pointer;
	}
	.lumina-report-pane :global(.lumina-report-preview button.lumina-web-citation-ref:hover) {
		background: color-mix(in srgb, var(--interactive-accent) 24%, transparent);
	}
	.lumina-report-editor {
		flex: 1;
		width: 100%;
		resize: none;
		font-family: var(--font-monospace);
		font-size: 0.86em;
		line-height: 1.5;
	}
	.lumina-report-compact-title-field {
		display: flex;
		flex-direction: column;
		gap: 4px;
		flex-shrink: 0;
	}
	.lumina-report-compact-title-label {
		font-size: 0.76em;
		color: var(--text-muted);
		font-weight: 500;
	}
	.lumina-report-compact-title-input {
		width: 100%;
		font-size: 0.9em;
	}
</style>

<script lang="ts">
	import { Component, MarkdownRenderer } from "obsidian";
	import type LuminaPlugin from "../../../main";
	import { patchResearchState, researchStore } from "../../../core/store/researchStore";
	import { tStore } from "../../../shared/locales/index";
	import { openLinkTextSafely } from "../../../shared/utils/workspaceNavUtils";
	import type { ResearchController } from "../researchController";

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
	const bodyMarkdown = $derived(state.draft?.bodyMarkdown ?? null);
	const webCitationNumbers = $derived(state.draft?.webCitationNumbers);
	const needsSave = $derived(Boolean(draft && (!state.lastSaved || state.isDraftDirty)));
	let viewMode = $state<"preview" | "edit">("preview");
	let previewEl = $state<HTMLDivElement | null>(null);

	// Obsidian MarkdownRenderer로 안전하게 렌더링(절대 {@html} 미사용)하고 본문·인용 맵 변경 시에만 재렌더링
	$effect(() => {
		if (viewMode !== "preview" || !previewEl || bodyMarkdown === null) return;
		const container = previewEl;
		const markdown = bodyMarkdown;
		const citationMap = webCitationNumbers;
		let cancelled = false;
		container.empty();
		const renderComponent = new Component();
		renderComponent.load();
		void Promise.resolve(
			MarkdownRenderer.render(
				plugin.app,
				markdown,
				container,
				"",
				renderComponent,
			),
		)
			.then(() => {
				if (cancelled) return;
				enhanceWebCitationTokens(container, citationMap);
			})
			.catch(() => {
				// 비동기 렌더링 취소·실패 시 기존 상태 유지
			});
		container.addEventListener("click", handlePreviewClick);
		return () => {
			cancelled = true;
			container.removeEventListener("click", handlePreviewClick);
			renderComponent.unload();
		};
	});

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
			<div class="lumina-report-mode-tabs">
				<button
					type="button"
					class="lumina-pill-btn"
					class:is-active={viewMode === "preview"}
					onclick={() => (viewMode = "preview")}
				>
					{$tStore("common.preview")}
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
	.lumina-report-preview {
		flex: 1;
		overflow-y: auto;
		padding: 4px 2px 16px;
		line-height: 1.6;
		user-select: text;
	}
	.lumina-report-preview :global(button.lumina-web-citation-ref) {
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
	.lumina-report-preview :global(button.lumina-web-citation-ref:hover) {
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
</style>

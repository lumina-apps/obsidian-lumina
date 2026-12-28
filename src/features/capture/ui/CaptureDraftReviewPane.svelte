<script lang="ts">
	import { Component, MarkdownRenderer } from "obsidian";
	import { onDestroy } from "svelte";
	import type LuminaPlugin from "../../../main";
	import { captureStore } from "../../../core/store/captureStore";
	import { hasProFeature } from "../../../core/store/entitlementStore";
	import { tStore } from "../../../shared/locales/index";
	import type { CaptureRunPhase, CaptureTemplateId } from "../../../shared/types/capture.types";
	import { icon } from "../../../shared/utils/iconAction";
	import { bindContainerLinkEvents } from "../../../shared/utils/markdownRendererHelper";
	import { openProUpgradeModal } from "../../../shared/utils/proUpgradeModal";
	import { useAutoScroll } from "../../../shared/utils/useAutoScroll.svelte.ts";
	import type { CaptureController } from "../captureController";
	import { MAP_REDUCE_MAX_CHUNKS } from "../synthesis/mapReduceSummarizer";
	import { getCaptureTemplateDefinition } from "../templates/captureTemplates";
	import CaptureFrontmatterEditor from "./CaptureFrontmatterEditor.svelte";
	import CaptureLinkReviewPane from "./CaptureLinkReviewPane.svelte";
	import CaptureRefinePanel from "./CaptureRefinePanel.svelte";
	import CaptureSaveBar from "./CaptureSaveBar.svelte";
	import CaptureTemplatePreviewPane from "./CaptureTemplatePreviewPane.svelte";

	let {
		plugin,
		controller,
		isMobile,
		isCompactLayout = undefined,
		isGenerating,
		isSaving,
		resetToken,
		previewTemplateId = null,
		onClearPreviewTemplate,
		onPickCustomTemplate,
		onPickMocNote,
	}: {
		plugin: LuminaPlugin;
		controller: CaptureController;
		isMobile: boolean;
		isCompactLayout?: boolean;
		isGenerating: boolean;
		isSaving: boolean;
		resetToken: number;
		previewTemplateId?: CaptureTemplateId | null;
		onClearPreviewTemplate?: () => void;
		onPickCustomTemplate?: () => void;
		onPickMocNote?: () => void;
	} = $props();

	const state = $derived($captureStore);
	const isPro = hasProFeature("source-capture");
	const useCompactLayout = $derived(isCompactLayout ?? isMobile);

	let activePreviewTab = $state<"preview" | "frontmatter" | "links">("preview");
	let bodyViewMode = $state<"edit" | "rendered">("edit");
	let previewContainerEl = $state<HTMLDivElement | null>(null);
	let reviewSectionEl = $state<HTMLDivElement | null>(null);
	let streamingBoxEl = $state<HTMLDivElement | null>(null);
	let hasFrontmatterError = $state(false);
	let showDraftSwitchPreview = $state(false);

	const isStreamingDraft = $derived(
		state.phase === "generating" && Boolean(state.streamingMarkdown),
	);
	const streamingAutoScroll = useAutoScroll(() => streamingBoxEl);
	let wasStreamingDraft = false;

	const effectiveTemplateId = $derived(previewTemplateId ?? state.templateId);
	const effectiveTemplateDef = $derived(getCaptureTemplateDefinition(effectiveTemplateId));
	const isLockedProPreview = $derived(!$isPro && effectiveTemplateDef.isPro);
	const templateChangedFromDraft = $derived(
		Boolean(state.draft?.templateId && effectiveTemplateId !== state.draft.templateId),
	);

	const isManuallyEdited = $derived(
		Boolean(
			state.draft &&
				state.draft.initialBodyMarkdown !== undefined &&
				state.draft.bodyMarkdown !== state.draft.initialBodyMarkdown,
		),
	);

	// 상위 셸에서 "새 캡처" 리셋이 트리거되면 검수 UI 로컬 상태를 초기화합니다.
	let lastResetToken = $state<number | null>(null);
	$effect(() => {
		if (lastResetToken === null) {
			lastResetToken = resetToken;
			return;
		}
		if (resetToken !== lastResetToken) {
			lastResetToken = resetToken;
			showDraftSwitchPreview = false;
			activePreviewTab = "preview";
			bodyViewMode = "edit";
			hasFrontmatterError = false;
		}
	});

	// 미리보기 모드 활성 시 Obsidian MarkdownRenderer로 실제 렌더링 결과 출력
	$effect(() => {
		if (activePreviewTab !== "preview" || bodyViewMode !== "rendered") return;
		const el = previewContainerEl;
		const body = state.draft?.bodyMarkdown;
		if (!el || body === undefined) return;
		let cancelled = false;
		const comp = new Component();
		comp.load();
		const tempContainer = document.createElement("div");
		// 상대 경로 위키링크 해석을 위해 저장된 파일 경로 또는 대상 폴더 내 가상 노트 경로를 기준으로 삼습니다.
		const sourcePath =
			state.draft?.savedRecord?.filePath ||
			(state.targetFolder ? `${state.targetFolder}/draft.md` : "");
		void Promise.resolve(
			MarkdownRenderer.render(plugin.app, body, tempContainer, sourcePath, comp),
		)
			.then(() => {
				if (cancelled) return;
				el.empty();
				while (tempContainer.firstChild) {
					el.appendChild(tempContainer.firstChild);
				}
				// 렌더링된 [[위키링크]]·태그 클릭 및 페이지 호버 미리보기 바인딩
				bindContainerLinkEvents(el, plugin.app, {
					sourcePath,
					hoverSource: "lumina-source-capture",
				});
			})
			.catch(() => {
				// 비동기 렌더링 중 취소되거나 실패한 경우 기존 프리뷰 상태를 유지
			});
		return () => {
			cancelled = true;
			comp.unload();
		};
	});

	// 스트리밍 생성 중 새 내용이 추가될 때 사용자가 위로 올리지 않았다면 하단으로 자동 스크롤합니다.
	$effect(() => {
		const active = isStreamingDraft;
		const streamingText = state.streamingMarkdown;
		if (active && !wasStreamingDraft) {
			streamingAutoScroll.resetUserScrolledUp();
		}
		wasStreamingDraft = active;
		if (active && streamingText) {
			void streamingAutoScroll.scrollToBottomIfPinned("instant");
		}
	});

	onDestroy(() => {
		streamingAutoScroll.destroy();
	});

	// 생성 완료 후 검수 단계로 처음 진입할 때 모바일 화면에서 검수 영역으로 부드럽게 스크롤
	let prevPhase: CaptureRunPhase = "idle";
	$effect(() => {
		const currentPhase = state.phase;
		const cameFromRun =
			prevPhase === "extracting" ||
			prevPhase === "linking" ||
			prevPhase === "generating";
		prevPhase = currentPhase;
		if (cameFromRun && currentPhase === "review" && useCompactLayout) {
			window.requestAnimationFrame(() => {
				reviewSectionEl?.scrollIntoView?.({ behavior: "smooth", block: "start" });
			});
		}
	});
</script>

{#if isStreamingDraft}
	<div
		class="lumina-capture-streaming-box"
		class:is-studio-full={!useCompactLayout}
		bind:this={streamingBoxEl}
		onscroll={streamingAutoScroll.handleScroll}
	>
		<pre class="lumina-capture-streaming-pre">{state.streamingMarkdown}</pre>
	</div>
{/if}

{#if state.draft && !isGenerating}
	<div
		class="lumina-capture-review"
		class:is-studio-full={!useCompactLayout}
		bind:this={reviewSectionEl}
	>
		{#if templateChangedFromDraft}
			<div class="lumina-capture-tpl-switch-banner">
				<div class="lumina-capture-tpl-switch-banner__row">
					<span class="lumina-capture-tpl-switch-banner__text">
						{$tStore("sourceCapture.preview.draftTemplateChanged", {
							template: $tStore(effectiveTemplateDef.labelKey),
						})}
					</span>
					<div class="lumina-capture-tpl-switch-banner__actions">
						<button
							type="button"
							class="lumina-capture-btn-sm"
							onclick={() => (showDraftSwitchPreview = !showDraftSwitchPreview)}
						>
							{$tStore("sourceCapture.preview.toggleStructureBtn")} {showDraftSwitchPreview ? "▴" : "▾"}
						</button>
						{#if isLockedProPreview}
							<button
								type="button"
								class="lumina-capture-btn-sm mod-cta"
								onclick={() =>
									openProUpgradeModal(plugin.app, {
										focusFeature: "source-capture",
										reasonMessage: $tStore("proUpgrade.contextCaptureTemplate"),
										forceModal: true,
									})}
							>
								{$tStore("common.upgradeToPro")}
							</button>
							<button
								type="button"
								class="lumina-capture-btn-sm"
								onclick={() => {
									showDraftSwitchPreview = false;
									onClearPreviewTemplate?.();
								}}
							>
								{$tStore("sourceCapture.preview.backToFreeBtn")}
							</button>
						{:else}
							<button
								type="button"
								class="lumina-capture-btn-sm mod-cta"
								disabled={isSaving}
								onclick={() => {
									showDraftSwitchPreview = false;
									void controller.regenerateWithInstruction();
								}}
							>
								{$tStore("sourceCapture.preview.regenerateWithTemplateBtn")}
							</button>
						{/if}
					</div>
				</div>
				{#if showDraftSwitchPreview}
					<CaptureTemplatePreviewPane
						{plugin}
						templateId={effectiveTemplateId}
						isPro={$isPro}
						{isLockedProPreview}
						customTemplatePath={state.customTemplatePath}
						sampleSource={state.sources[0]}
						secondarySource={state.sources[1]}
						compact={true}
						onUpgradePro={() =>
							openProUpgradeModal(plugin.app, {
								focusFeature: "source-capture",
								reasonMessage: $tStore("proUpgrade.contextCaptureTemplate"),
								forceModal: true,
							})}
						onSwitchToFreeTemplate={() => {
							showDraftSwitchPreview = false;
							onClearPreviewTemplate?.();
						}}
						onSelectCustomTemplatePath={(path) => controller.setCustomTemplatePath(path)}
						{onPickCustomTemplate}
					/>
				{/if}
			</div>
		{/if}
		{#if state.batchDrafts.length > 1}
			<div class="lumina-capture-batch-tabs">
				{#each state.batchDrafts as bd, idx (idx)}
					<button
						type="button"
						class="lumina-capture-tab-btn"
						class:is-active={idx === state.activeBatchIndex}
						class:is-saved={Boolean(bd.savedRecord)}
						disabled={isSaving}
						onclick={() => controller.setActiveBatchIndex(idx)}
					>
						{bd.savedRecord ? "✓ " : ""}{idx + 1}. {bd.title.slice(0, 20)}
					</button>
				{/each}
			</div>
		{/if}

		<div class="lumina-capture-review__tabs">
			<button
				type="button"
				class="lumina-capture-tab-btn"
				class:is-active={activePreviewTab === "preview"}
				onclick={() => (activePreviewTab = "preview")}
			>
				{$tStore("sourceCapture.review.previewTab")}
			</button>
			<button
				type="button"
				class="lumina-capture-tab-btn"
				class:is-active={activePreviewTab === "frontmatter"}
				class:is-error={hasFrontmatterError}
				title={hasFrontmatterError
					? $tStore("sourceCapture.review.frontmatterSaveBlockedWarn")
					: undefined}
				aria-label={hasFrontmatterError
					? `${$tStore("sourceCapture.review.frontmatterTab")} (${$tStore("sourceCapture.review.frontmatterSaveBlockedWarn")})`
					: undefined}
				onclick={() => (activePreviewTab = "frontmatter")}
			>
				{$tStore("sourceCapture.review.frontmatterTab")}
				{#if hasFrontmatterError}
					<span class="lumina-capture-tab-error-dot" aria-hidden="true"></span>
				{/if}
			</button>
			<button
				type="button"
				class="lumina-capture-tab-btn"
				class:is-active={activePreviewTab === "links"}
				onclick={() => (activePreviewTab = "links")}
			>
				{$tStore("sourceCapture.review.linksTab")}
			</button>
			{#if state.draft.autoLinkedCount > 0}
				<span class="lumina-capture-stat-pill">
					[[{$tStore("sourceCapture.review.linksAdded", { count: state.draft.autoLinkedCount })}]]
				</span>
			{/if}
			{#if activePreviewTab === "preview"}
				<div class="lumina-capture-view-toggle">
					<button
						type="button"
						class="lumina-capture-view-toggle__btn"
						class:is-active={bodyViewMode === "edit"}
						aria-pressed={bodyViewMode === "edit"}
						onclick={() => (bodyViewMode = "edit")}
					>
						<span class="lumina-capture-btn-icon" use:icon={"pencil"}></span>
						<span>{$tStore("sourceCapture.review.editModeBtn")}</span>
					</button>
					<button
						type="button"
						class="lumina-capture-view-toggle__btn"
						class:is-active={bodyViewMode === "rendered"}
						aria-pressed={bodyViewMode === "rendered"}
						onclick={() => (bodyViewMode = "rendered")}
					>
						<span class="lumina-capture-btn-icon" use:icon={"eye"}></span>
						<span>{$tStore("common.preview")}</span>
					</button>
				</div>
			{/if}
		</div>

		{#if state.draft.usedMapReduce}
			<div class="lumina-capture-mapreduce-pill">
				{$tStore("sourceCapture.review.mapReduceBadge", {
					chunks: state.draft.mapReduceChunks ?? 0,
				})}
			</div>
		{/if}

		{#if state.draft.hasTruncatedSource}
			<div class="lumina-capture-truncated-warn">
				{#if (state.draft.omittedMapReduceChunks ?? 0) > 0}
					{$tStore("sourceCapture.review.truncatedMapReduceWarn", {
						processed: state.draft.mapReduceChunks ?? MAP_REDUCE_MAX_CHUNKS,
						omitted: state.draft.omittedMapReduceChunks ?? 0,
					})}
				{:else}
					{$tStore("sourceCapture.review.truncatedSourceWarn")}
				{/if}
			</div>
		{/if}

		{#if !$isPro && state.draft.ragHintCount > 0 && activePreviewTab === "preview"}
			<div class="lumina-capture-rag-hint">
				<span>
					{$tStore("sourceCapture.review.ragHint", { count: state.draft.ragHintCount })}
				</span>
				<button
					type="button"
					class="lumina-capture-btn-sm"
					onclick={() =>
						openProUpgradeModal(plugin.app, {
							focusFeature: "source-capture",
							reasonMessage: $tStore("proUpgrade.contextCaptureRagHint", {
								count: state.draft?.ragHintCount ?? 0,
							}),
							forceModal: true,
						})}
				>
					🔒 PRO
				</button>
			</div>
		{/if}

		{#if activePreviewTab === "preview"}
			<div class="lumina-capture-review__title-row">
				<label for="capture-note-title">{$tStore("sourceCapture.review.noteTitleLabel")}</label>
				<input
					id="capture-note-title"
					type="text"
					value={state.draft.title}
					oninput={(e) =>
						controller.updateDraftTitle((e.currentTarget as HTMLInputElement).value)}
				/>
			</div>
			{#if bodyViewMode === "edit"}
				<textarea
					class="lumina-capture-review__editor"
					rows={16}
					value={state.draft.bodyMarkdown}
					oninput={(e) =>
						controller.updateDraftBody((e.currentTarget as HTMLTextAreaElement).value)}
				></textarea>
			{:else}
				<div
					class="lumina-capture-rendered-preview markdown-rendered"
					bind:this={previewContainerEl}
				></div>
			{/if}
		{/if}

		<CaptureFrontmatterEditor
			visible={activePreviewTab === "frontmatter"}
			frontmatter={state.draft.frontmatter}
			isStudioFull={!useCompactLayout}
			{resetToken}
			onUpdateFrontmatter={(fm) => controller.updateDraftFrontmatter(fm)}
			onErrorChange={(err) => (hasFrontmatterError = err)}
		/>

		{#if activePreviewTab === "links"}
			<div class="lumina-capture-links-scroll">
				<CaptureLinkReviewPane
					isPro={$isPro}
					isStudioFull={!useCompactLayout}
					ragHintCount={state.draft.ragHintCount}
					semanticSuggestions={state.draft.semanticSuggestions ?? []}
					mocTargets={state.mocTargets}
					onToggleSuggestion={(path) => controller.toggleSemanticSuggestion(path)}
					onAddMocNote={() => onPickMocNote?.()}
					onRemoveMocTarget={(path) => controller.removeMocTarget(path)}
					onUpdateMocHeading={(path, heading) =>
						controller.updateMocSectionHeading(path, heading)}
					onOpenUpgrade={() =>
						openProUpgradeModal(plugin.app, {
							focusFeature: "source-capture",
							reasonMessage:
								(state.draft?.ragHintCount ?? 0) > 0
									? $tStore("proUpgrade.contextCaptureRagHint", {
											count: state.draft?.ragHintCount ?? 0,
										})
									: undefined,
							forceModal: true,
						})}
				/>
			</div>
		{/if}

		<!-- AI 본문 재작성 (미리보기/편집 탭 + LLM 생성 초안일 때만 접이식 노출) -->
		{#if activePreviewTab === "preview" && state.draft.usedLlm}
			<CaptureRefinePanel
				{isSaving}
				{isManuallyEdited}
				hasPreviousDraft={Boolean(state.draft.previousDraftSnapshot)}
				{resetToken}
				onRegenerate={(instruction) => void controller.regenerateWithInstruction(instruction)}
				onRestorePrevious={() => controller.restorePreviousDraft()}
			/>
		{/if}

		<CaptureSaveBar
			{controller}
			isPro={$isPro}
			{isSaving}
			{hasFrontmatterError}
			onOpenFrontmatterTab={() => (activePreviewTab = "frontmatter")}
		/>
	</div>
{:else if !isGenerating}
	<CaptureTemplatePreviewPane
		{plugin}
		templateId={effectiveTemplateId}
		isPro={$isPro}
		{isLockedProPreview}
		customTemplatePath={state.customTemplatePath}
		sampleSource={state.sources[0]}
		secondarySource={state.sources[1]}
		isStudioFull={!useCompactLayout}
		showEmptyHint={true}
		onUpgradePro={() =>
			openProUpgradeModal(plugin.app, {
				focusFeature: "source-capture",
				reasonMessage: $tStore("proUpgrade.contextCaptureTemplate"),
				forceModal: true,
			})}
		onSwitchToFreeTemplate={() => onClearPreviewTemplate?.()}
		onSelectCustomTemplatePath={(path) => controller.setCustomTemplatePath(path)}
		{onPickCustomTemplate}
	/>
{/if}

<style>
	.lumina-capture-batch-tabs {
		display: flex;
		gap: 4px;
		flex-wrap: wrap;
	}

	.lumina-capture-streaming-box {
		max-height: 260px;
		overflow-y: auto;
		overflow-anchor: none;
		padding: 10px;
		border-radius: 6px;
		background: var(--background-secondary);
		font-size: 0.82em;
		white-space: pre-wrap;
		margin: 0;
	}

	.lumina-capture-streaming-box.is-studio-full {
		flex: 1;
		min-height: 260px;
		max-height: none;
	}

	.lumina-capture-streaming-pre {
		margin: 0;
		white-space: pre-wrap;
		font-family: var(--font-text);
	}

	.lumina-capture-rendered-preview {
		min-height: 220px;
		max-height: 440px;
		overflow-y: auto;
		padding: 10px 12px;
		border-radius: 6px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-primary);
		font-size: 0.9em;
		line-height: 1.55;
	}

	.lumina-capture-view-toggle {
		display: inline-flex;
		align-items: center;
		gap: 2px;
		margin-left: auto;
		padding: 2px;
		border-radius: 6px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-secondary);
		flex-shrink: 0;
	}

	button.lumina-capture-view-toggle__btn {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		height: auto;
		padding: 3px 8px;
		border: none;
		border-radius: 4px;
		background: transparent;
		box-shadow: none;
		color: var(--text-muted);
		font-size: 0.78em;
		cursor: pointer;
	}

	button.lumina-capture-view-toggle__btn:hover {
		color: var(--text-normal);
		box-shadow: none;
	}

	button.lumina-capture-view-toggle__btn.is-active {
		background: var(--background-primary);
		color: var(--text-normal);
		font-weight: 600;
		box-shadow: 0 1px 2px rgba(0, 0, 0, 0.08);
	}

	.lumina-capture-review {
		display: flex;
		flex-direction: column;
		gap: 8px;
	}

	.lumina-capture-review.is-studio-full {
		flex: 1;
		min-height: 0;
		height: 100%;
	}

	.lumina-capture-review.is-studio-full .lumina-capture-review__editor {
		flex: 1;
		min-height: 260px;
		resize: none;
	}

	.lumina-capture-review.is-studio-full .lumina-capture-rendered-preview {
		flex: 1;
		min-height: 260px;
		max-height: none;
	}

	.lumina-capture-review.is-studio-full .lumina-capture-links-scroll {
		flex: 1;
		min-height: 0;
		overflow-y: auto;
	}

	@container capture-studio (max-width: 720px) {
		.lumina-capture-review.is-studio-full {
			flex: 0 0 auto;
			height: auto;
		}

		.lumina-capture-streaming-box.is-studio-full,
		.lumina-capture-review.is-studio-full .lumina-capture-review__editor,
		.lumina-capture-review.is-studio-full .lumina-capture-rendered-preview {
			flex: 0 0 auto;
			min-height: 260px;
			max-height: 520px;
		}

		.lumina-capture-review.is-studio-full .lumina-capture-links-scroll {
			flex: 0 0 auto;
			overflow-y: visible;
		}
	}

	.lumina-capture-review__tabs {
		display: flex;
		align-items: center;
		gap: 6px;
		flex-wrap: wrap;
	}

	.lumina-capture-stat-pill {
		font-size: 0.78em;
		color: var(--text-muted);
	}

	.lumina-capture-mapreduce-pill {
		font-size: 0.78em;
		color: var(--text-muted);
	}

	.lumina-capture-rag-hint {
		display: flex;
		align-items: center;
		justify-content: space-between;
		flex-wrap: wrap;
		gap: 8px;
		padding: 6px 10px;
		border-radius: 6px;
		background: color-mix(in srgb, var(--interactive-accent) 10%, var(--background-secondary));
		border: 1px solid color-mix(in srgb, var(--interactive-accent) 35%, transparent);
		font-size: 0.83em;
	}

	.lumina-capture-review__title-row {
		display: flex;
		align-items: center;
		gap: 8px;
		font-size: 0.85em;
	}

	.lumina-capture-review__title-row input {
		flex: 1;
	}

	.lumina-capture-review__editor {
		width: 100%;
		resize: vertical;
		font-family: var(--font-monospace);
		font-size: 0.84em;
		line-height: 1.5;
	}

	.lumina-capture-tpl-switch-banner {
		display: flex;
		flex-direction: column;
		gap: 8px;
		padding: 8px 10px;
		border-radius: 6px;
		border: 1px solid color-mix(in srgb, var(--interactive-accent) 35%, transparent);
		background: color-mix(in srgb, var(--interactive-accent) 8%, var(--background-secondary));
		font-size: 0.82em;
	}

	.lumina-capture-tpl-switch-banner__row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		flex-wrap: wrap;
		gap: 8px;
	}

	.lumina-capture-tpl-switch-banner__actions {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 6px;
	}

	.lumina-capture-review__tabs :global(.lumina-capture-tab-btn.is-error) {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		border-color: var(--text-error);
		color: var(--text-error);
	}

	.lumina-capture-review__tabs :global(.lumina-capture-tab-btn.is-error.is-active) {
		background: var(--text-error);
		color: var(--text-on-accent);
	}

	.lumina-capture-tab-error-dot {
		width: 6px;
		height: 6px;
		border-radius: 50%;
		background: currentColor;
		flex-shrink: 0;
	}
</style>

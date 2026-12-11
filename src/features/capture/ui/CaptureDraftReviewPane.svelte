<script lang="ts">
	import { Component, MarkdownRenderer } from "obsidian";
	import type LuminaPlugin from "../../../main";
	import { captureStore } from "../../../core/store/captureStore";
	import { hasProFeature } from "../../../core/store/entitlementStore";
	import { tStore } from "../../../shared/locales/index";
	import type { CaptureRunPhase } from "../../../shared/types/capture.types";
	import { openProUpgradeModal } from "../../../shared/utils/proUpgradeModal";
	import type { CaptureController } from "../captureController";
	import { MAP_REDUCE_MAX_CHUNKS } from "../synthesis/mapReduceSummarizer";
	import { parseFrontmatterYaml, serializeFrontmatter } from "./captureFrontmatterUtils";
	import CaptureLinkReviewPane from "./CaptureLinkReviewPane.svelte";

	let {
		plugin,
		controller,
		mode,
		isMobile,
		isGenerating,
		isSaving,
		resetToken,
		onPickMocNote,
		onClose,
	}: {
		plugin: LuminaPlugin;
		controller: CaptureController;
		mode: "modal" | "studio";
		isMobile: boolean;
		isGenerating: boolean;
		isSaving: boolean;
		resetToken: number;
		onPickMocNote?: () => void;
		onClose?: () => void;
	} = $props();

	const state = $derived($captureStore);
	const isPro = hasProFeature("source-capture");

	let activePreviewTab = $state<"preview" | "frontmatter" | "links">("preview");
	let bodyViewMode = $state<"edit" | "rendered">("edit");
	let previewContainerEl = $state<HTMLDivElement | null>(null);
	let reviewSectionEl = $state<HTMLDivElement | null>(null);
	let frontmatterText = $state("");
	let frontmatterError = $state<string | null>(null);
	let lastSyncedFmSnapshot = $state("");
	let customInstruction = $state("");

	const isManuallyEdited = $derived(
		Boolean(
			state.draft &&
				state.draft.initialBodyMarkdown !== undefined &&
				state.draft.bodyMarkdown !== state.draft.initialBodyMarkdown,
		),
	);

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
				((state.draft.savedRecord.createdNewFile && state.outputMode !== "cursor-insert") ||
					(!state.draft.savedRecord.createdNewFile &&
						state.draft.savedRecord.outputMode === "cursor-insert" &&
						state.outputMode === "cursor-insert")),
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
			customInstruction = "";
			activePreviewTab = "preview";
			bodyViewMode = "edit";
			frontmatterError = null;
			lastSyncedFmSnapshot = "";
		}
	});

	// 초안이 새로 생성되거나 배치 탭이 전환될 때 프론트매터 편집기 텍스트를 동기화
	$effect(() => {
		const fm = state.draft?.frontmatter;
		if (!fm) {
			frontmatterText = "";
			frontmatterError = null;
			lastSyncedFmSnapshot = "";
			return;
		}
		const serialized = serializeFrontmatter(fm);
		if (serialized !== lastSyncedFmSnapshot) {
			lastSyncedFmSnapshot = serialized;
			frontmatterText = serialized;
			frontmatterError = null;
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
		void Promise.resolve(
			MarkdownRenderer.render(plugin.app, body, tempContainer, state.targetFolder || "", comp),
		)
			.then(() => {
				if (cancelled) return;
				el.empty();
				while (tempContainer.firstChild) {
					el.appendChild(tempContainer.firstChild);
				}
			})
			.catch(() => {
				// 비동기 렌더링 중 취소되거나 실패한 경우 기존 프리뷰 상태를 유지
			});
		return () => {
			cancelled = true;
			comp.unload();
		};
	});

	// 생성 완료 후 검수 단계로 처음 진입할 때 모달/모바일 화면에서 검수 영역으로 부드럽게 스크롤
	let prevPhase: CaptureRunPhase = "idle";
	$effect(() => {
		const currentPhase = state.phase;
		const cameFromRun =
			prevPhase === "extracting" ||
			prevPhase === "linking" ||
			prevPhase === "generating";
		prevPhase = currentPhase;
		if (cameFromRun && currentPhase === "review" && (mode === "modal" || isMobile)) {
			window.requestAnimationFrame(() => {
				reviewSectionEl?.scrollIntoView?.({ behavior: "smooth", block: "start" });
			});
		}
	});

	function handleApplyCustomInstruction(): void {
		const text = customInstruction.trim();
		if (!text || isSaving) return;
		customInstruction = "";
		void controller.regenerateWithInstruction(text);
	}

	function handleFrontmatterInput(e: Event): void {
		const val = (e.currentTarget as HTMLTextAreaElement).value;
		frontmatterText = val;
		const parsed = parseFrontmatterYaml(val);
		if (!parsed.ok) {
			frontmatterError = $tStore("sourceCapture.review.frontmatterInvalidYaml");
			return;
		}
		lastSyncedFmSnapshot = parsed.normalizedSnapshot;
		frontmatterError = null;
		controller.updateDraftFrontmatter(parsed.frontmatter);
	}
</script>

{#if state.phase === "generating" && state.streamingMarkdown}
	<div class="lumina-capture-streaming-box">
		<pre class="lumina-capture-streaming-pre">{state.streamingMarkdown}</pre>
	</div>
{/if}

{#if state.draft && !isGenerating}
	<div class="lumina-capture-review" bind:this={reviewSectionEl}>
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
				onclick={() => (activePreviewTab = "frontmatter")}
			>
				{$tStore("sourceCapture.review.frontmatterTab")}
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
				<div class="lumina-capture-view-toggle">
					<button
						type="button"
						class="lumina-capture-tab-btn"
						class:is-active={bodyViewMode === "edit"}
						onclick={() => (bodyViewMode = "edit")}
					>
						{$tStore("sourceCapture.review.editModeBtn")}
					</button>
					<button
						type="button"
						class="lumina-capture-tab-btn"
						class:is-active={bodyViewMode === "rendered"}
						onclick={() => (bodyViewMode = "rendered")}
					>
						{$tStore("sourceCapture.review.renderedModeBtn")}
					</button>
				</div>
			</div>
			{#if bodyViewMode === "edit"}
				<textarea
					class="lumina-capture-review__editor"
					rows={mode === "studio" ? 16 : 10}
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
		{:else if activePreviewTab === "frontmatter"}
			<textarea
				class="lumina-capture-frontmatter-editor"
				rows="10"
				value={frontmatterText}
				oninput={handleFrontmatterInput}
			></textarea>
			{#if frontmatterError}
				<div class="lumina-capture-error-banner">{frontmatterError}</div>
			{/if}
		{:else}
			<CaptureLinkReviewPane
				isPro={$isPro}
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
		{/if}

		<!-- 재정리 퀵 액션 -->
		<div class="lumina-capture-refine-row">
			<button
				type="button"
				class="lumina-capture-btn-sm"
				disabled={isSaving}
				onclick={() =>
					void controller.regenerateWithInstruction(
						"Make the summary noticeably shorter and tighter while keeping key facts.",
					)}
			>
				{$tStore("sourceCapture.refine.shorter")}
			</button>
			<button
				type="button"
				class="lumina-capture-btn-sm"
				disabled={isSaving}
				onclick={() =>
					void controller.regenerateWithInstruction(
						"Expand with more concrete details, examples, and structured subsections.",
					)}
			>
				{$tStore("sourceCapture.refine.detailed")}
			</button>
			<input
				type="text"
				class="lumina-capture-refine-input"
				bind:value={customInstruction}
				disabled={isSaving}
				placeholder={$tStore("sourceCapture.refine.customPlaceholder")}
				onkeydown={(e) => {
					if (e.key === "Enter" && customInstruction.trim()) {
						e.preventDefault();
						handleApplyCustomInstruction();
					}
				}}
			/>
			<button
				type="button"
				class="lumina-capture-btn-sm mod-cta"
				disabled={isSaving || !customInstruction.trim()}
				onclick={handleApplyCustomInstruction}
			>
				{$tStore("sourceCapture.refine.applyBtn")}
			</button>
		</div>

		{#if isManuallyEdited || state.draft.previousDraftSnapshot}
			<div class="lumina-capture-refine-meta">
				{#if isManuallyEdited}
					<span class="lumina-capture-refine-warn">
						{$tStore("sourceCapture.refine.manualEditWarn")}
					</span>
				{/if}
				{#if state.draft.previousDraftSnapshot}
					<button
						type="button"
						class="lumina-capture-btn-sm"
						disabled={isSaving}
						onclick={() => controller.restorePreviousDraft()}
					>
						{$tStore("sourceCapture.refine.restorePrevBtn")}
					</button>
				{/if}
			</div>
		{/if}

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
						{#if state.mocTargets.length > 0 && $isPro}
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
							{$tStore("sourceCapture.undoBtn")}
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
						disabled={isSaving || Boolean(frontmatterError) || unsavedBatchCount === 0}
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
					disabled={isSaving || Boolean(frontmatterError)}
					onclick={() => void controller.saveCurrentDraft()}
				>
					{canUpdateSavedNote ? $tStore("sourceCapture.updateSavedBtn") : $tStore("sourceCapture.saveBtn")}
				</button>
			</div>
		</div>
	</div>
{:else if mode === "studio" && !isGenerating}
	<div class="lumina-capture-empty-preview">
		{$tStore("sourceCapture.emptyPreviewHint")}
	</div>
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
		padding: 10px;
		border-radius: 6px;
		background: var(--background-secondary);
		font-size: 0.82em;
		white-space: pre-wrap;
		margin: 0;
	}

	.lumina-capture-streaming-pre {
		margin: 0;
		white-space: pre-wrap;
		font-family: var(--font-text);
	}

	.lumina-capture-frontmatter-editor {
		width: 100%;
		resize: vertical;
		font-family: var(--font-monospace);
		font-size: 0.82em;
		line-height: 1.45;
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
		gap: 4px;
		flex-shrink: 0;
	}

	.lumina-capture-refine-meta {
		display: flex;
		align-items: center;
		justify-content: space-between;
		flex-wrap: wrap;
		gap: 6px;
	}

	.lumina-capture-refine-warn {
		font-size: 0.78em;
		color: var(--text-warning);
	}

	.lumina-capture-review {
		display: flex;
		flex-direction: column;
		gap: 8px;
	}

	.lumina-capture-review__tabs {
		display: flex;
		align-items: center;
		gap: 6px;
		flex-wrap: wrap;
	}

	.lumina-capture-stat-pill {
		margin-left: auto;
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

	.lumina-capture-refine-row {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
		align-items: center;
	}

	.lumina-capture-refine-input {
		flex: 1;
		min-width: 140px;
		font-size: 0.84em;
	}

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
		gap: 6px;
	}

	.lumina-capture-moc-status {
		font-size: 0.8em;
		color: var(--text-muted);
	}

	.lumina-capture-save-actions {
		display: flex;
		justify-content: flex-end;
		gap: 8px;
	}

	.lumina-capture-empty-preview {
		padding: 28px 16px;
		text-align: center;
		border-radius: 8px;
		border: 1px dashed var(--background-modifier-border);
		color: var(--text-muted);
		font-size: 0.88em;
	}
</style>

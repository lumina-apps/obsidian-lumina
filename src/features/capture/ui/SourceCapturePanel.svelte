<script lang="ts">
	import { Component, MarkdownRenderer, Platform, parseYaml, stringifyYaml } from "obsidian";
	import { onMount } from "svelte";
	import type LuminaPlugin from "../../../main";
	import { captureStore } from "../../../core/store/captureStore";
	import { sessionModelId, sessionProviderId } from "../../../core/store/chatStore";
	import {
		FREE_MAX_CAPTURE_PDF_PAGES,
		FREE_MAX_CAPTURE_SOURCES,
		FREE_MAX_CAPTURE_YOUTUBE_SEC,
		hasProFeature,
	} from "../../../core/store/entitlementStore";
	import { settingsStore } from "../../../core/store/settingsStore";
	import { tStore } from "../../../shared/locales/index";
	import BatchFolderSelect from "../../../shared/ui/BatchFolderSelect.svelte";
	import { icon } from "../../../shared/utils/iconAction";
	import {
		notifyProFeatureLocked,
		openProUpgradeModal,
		requestProUpgrade,
	} from "../../../shared/utils/proUpgradeModal";
	import { listVaultFolders } from "../../../shared/utils/vaultQueryUtils";
	import { openLinkTextSafely } from "../../../shared/utils/workspaceNavUtils";
	import type {
		CaptureBatchMode,
		CaptureOutputMode,
		CaptureRunPhase,
		CaptureSourceItem,
		CaptureTemplateId,
	} from "../../../shared/types/capture.types";
	import { PROVIDER_LABELS } from "../../../shared/types/settings.types";
	import type { CaptureController } from "../captureController";
	import {
		resolveCaptureLlmProviderAndModel,
		resolveSourceCapturePreferences,
	} from "../capturePreferences";
	import { formatCaptionTrackKey, formatTimestampSec } from "../extractors/youtubeExtractor";
	import { CAPTURE_TEMPLATES } from "../templates/captureTemplates";
	import CaptureLinkReviewPane from "./CaptureLinkReviewPane.svelte";

	let {
		plugin,
		controller,
		mode = "modal",
		onOpenVaultPdfPicker,
		onPickCustomTemplate,
		onPickMocNote,
		onExpandToStudio,
		onClose,
	}: {
		plugin: LuminaPlugin;
		controller: CaptureController;
		mode?: "modal" | "studio";
		onOpenVaultPdfPicker: () => void;
		onPickCustomTemplate?: () => void;
		onPickMocNote?: () => void;
		onExpandToStudio?: () => void;
		onClose?: () => void;
	} = $props();

	const state = $derived($captureStore);
	const isPro = hasProFeature("source-capture");
	const isMobile = typeof Platform !== "undefined" && Boolean(Platform?.isMobile);

	let urlInput = $state("");
	let clipboardUrl = $state<string | null>(null);
	let activePreviewTab = $state<"preview" | "frontmatter" | "links">("preview");
	let bodyViewMode = $state<"edit" | "rendered">("edit");
	let previewContainerEl = $state<HTMLDivElement | null>(null);
	let reviewSectionEl = $state<HTMLDivElement | null>(null);
	let frontmatterText = $state("");
	let frontmatterError = $state<string | null>(null);
	let lastSyncedFmSnapshot = $state("");
	let mobileStudioTab = $state<"sources" | "options" | "preview">("sources");
	let isDragOver = $state(false);
	let fileInputEl = $state<HTMLInputElement | null>(null);
	let customInstruction = $state("");

	const folders = $derived.by(() => {
		const list = listVaultFolders(plugin.app);
		return list.includes("") ? list : ["", ...list];
	});

	const isGenerating = $derived(
		state.phase === "extracting" ||
			state.phase === "linking" ||
			state.phase === "generating",
	);

	const isSaving = $derived(state.phase === "saving");

	const isBusy = $derived(isGenerating || isSaving);

	const hasAnyLockedSource = $derived(
		!$isPro && state.sources.some((s) => s.lockedByFreeTier),
	);

	const isPrefetching = $derived(state.sources.some((s) => s.status === "prefetching"));

	const canGenerate = $derived(
		!isBusy &&
			state.sources.length > 0 &&
			!isPrefetching,
	);

	const canGenerateFirstOnly = $derived(
		!isBusy &&
			state.sources.length > 0 &&
			state.sources[0]?.status !== "prefetching" &&
			!state.sources[0]?.lockedByFreeTier,
	);

	const selectedTemplate = $derived(
		CAPTURE_TEMPLATES.find((tpl) => tpl.id === state.templateId) ?? CAPTURE_TEMPLATES[1],
	);

	const activeModelDisplay = $derived.by(() => {
		const liveSettings = $settingsStore ?? plugin.settings;
		void $sessionProviderId;
		void $sessionModelId;
		if (!selectedTemplate.usesLlm) {
			return { status: "none" as const, text: $tStore("sourceCapture.modelNoLlm") };
		}
		const prefs = resolveSourceCapturePreferences(liveSettings);
		const resolved = resolveCaptureLlmProviderAndModel(plugin, prefs);
		if (!resolved) {
			return { status: "missing" as const, text: $tStore("sourceCapture.modelNotConfigured") };
		}
		const provLabel = PROVIDER_LABELS[resolved.providerConfig.type] ?? resolved.providerConfig.type;
		return { status: "ready" as const, text: `[${provLabel}] ${resolved.modelId}` };
	});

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

	const hasActiveSession = $derived(
		state.sources.length > 0 || state.draft !== null || state.lastSaved !== null,
	);

	function handleResetSession(): void {
		controller.resetSession();
		urlInput = "";
		customInstruction = "";
		activePreviewTab = "preview";
		bodyViewMode = "edit";
		frontmatterError = null;
		lastSyncedFmSnapshot = "";
		if (mode === "studio" && isMobile) {
			mobileStudioTab = "sources";
		}
	}

	function handleApplyCustomInstruction(): void {
		const text = customInstruction.trim();
		if (!text || isSaving) return;
		customInstruction = "";
		void controller.regenerateWithInstruction(text);
	}

	function handleFrontmatterInput(e: Event): void {
		const val = (e.currentTarget as HTMLTextAreaElement).value;
		frontmatterText = val;
		if (!val.trim()) {
			frontmatterError = null;
			lastSyncedFmSnapshot = "";
			controller.updateDraftFrontmatter({});
			return;
		}
		try {
			const parsed: unknown = parseYaml(val);
			if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
				frontmatterError = $tStore("sourceCapture.review.frontmatterInvalidYaml");
				return;
			}
			const nextFm = parsed as Record<string, unknown>;
			lastSyncedFmSnapshot = stringifyYaml(nextFm).trimEnd();
			frontmatterError = null;
			controller.updateDraftFrontmatter(nextFm);
		} catch {
			frontmatterError = $tStore("sourceCapture.review.frontmatterInvalidYaml");
		}
	}

	// 초안이 새로 생성되거나 배치 탭이 전환될 때 프론트매터 편집기 텍스트를 동기화
	$effect(() => {
		const fm = state.draft?.frontmatter;
		if (!fm) {
			frontmatterText = "";
			frontmatterError = null;
			lastSyncedFmSnapshot = "";
			return;
		}
		const serialized = stringifyYaml(fm).trimEnd();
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
		const comp = new Component();
		comp.load();
		el.empty();
		void MarkdownRenderer.render(plugin.app, body, el, state.targetFolder || "", comp);
		return () => {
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

	$effect(() => {
		void $isPro;
		controller.refreshFreeLockFlags();
	});

	$effect(() => {
		if (mode === "studio" && state.outputMode === "cursor-insert") {
			captureStore.update((prev) => ({ ...prev, outputMode: "new-note" }));
		}
	});

	onMount(() => {
		void detectClipboardUrl();
	});

	async function detectClipboardUrl(): Promise<void> {
		if (typeof navigator === "undefined" || !navigator.clipboard?.readText) return;
		try {
			const clip = (await navigator.clipboard.readText()).trim();
			if (/^https?:\/\/[^\s]+$/i.test(clip)) {
				const alreadyAdded = state.sources.some((s) => s.input === clip);
				if (!alreadyAdded) {
					clipboardUrl = clip;
				}
			}
		} catch {
			// 클립보드 권한 미허용 환경에서는 조용히 무시
		}
	}

	async function handleAddUrls(): Promise<void> {
		const raw = urlInput.trim();
		if (!raw) return;
		urlInput = "";
		await controller.addUrlInput(raw);
	}

	async function handleUseClipboardUrl(): Promise<void> {
		if (!clipboardUrl) return;
		const url = clipboardUrl;
		clipboardUrl = null;
		await controller.addUrlInput(url);
	}

	function handleUrlKeydown(e: KeyboardEvent): void {
		if (e.key === "Enter" && !e.shiftKey) {
			e.preventDefault();
			void handleAddUrls();
		}
	}

	function handleFileSelected(e: Event): void {
		const target = e.currentTarget as HTMLInputElement;
		const files = target.files;
		if (!files) return;
		for (const file of Array.from(files)) {
			void controller.addExternalFile(file);
		}
		target.value = "";
	}

	function handleDrop(e: DragEvent): void {
		e.preventDefault();
		isDragOver = false;
		const files = e.dataTransfer?.files;
		if (files && files.length > 0) {
			for (const file of Array.from(files)) {
				void controller.addExternalFile(file);
			}
			return;
		}
		const text = e.dataTransfer?.getData("text/plain")?.trim();
		if (text && /^https?:\/\//i.test(text)) {
			void controller.addUrlInput(text);
		}
	}

	function handleTemplateChange(e: Event): void {
		const val = (e.currentTarget as HTMLSelectElement).value as CaptureTemplateId;
		const tpl = CAPTURE_TEMPLATES.find((item) => item.id === val);
		if (tpl?.isPro && !$isPro) {
			requestProUpgrade(plugin.app, {
				focusFeature: "source-capture",
				reasonMessage: $tStore("proUpgrade.contextCaptureTemplate"),
			});
			(e.currentTarget as HTMLSelectElement).value = state.templateId;
			return;
		}
		captureStore.update((prev) => ({ ...prev, templateId: val }));
	}

	function handleOutputModeChange(e: Event): void {
		const val = (e.currentTarget as HTMLSelectElement).value as CaptureOutputMode;
		captureStore.update((prev) => ({ ...prev, outputMode: val }));
	}

	function handleBatchModeChange(nextMode: CaptureBatchMode): void {
		controller.setBatchMode(nextMode);
	}

	function formatSourceMeta(item: CaptureSourceItem): string {
		const parts: string[] = [];
		if (item.metadata.author) parts.push(item.metadata.author);
		if (typeof item.metadata.durationSec === "number" && item.metadata.durationSec > 0) {
			parts.push(formatTimestampSec(item.metadata.durationSec));
		}
		if (typeof item.metadata.numPages === "number" && item.metadata.numPages > 0) {
			parts.push(`${item.metadata.numPages}p`);
		}
		if (typeof item.metadata.readingTimeMin === "number") {
			parts.push(`~${item.metadata.readingTimeMin}m`);
		}
		return parts.join(" · ");
	}

	function sourceTypeBadge(type: CaptureSourceItem["type"]): string {
		switch (type) {
			case "youtube":
				return "YT";
			case "pdf":
				return "PDF";
			case "document":
				return "DOC";
			case "web":
			default:
				return "WEB";
		}
	}

	function getFreeLimitHint(item: CaptureSourceItem, idx: number): string {
		if (idx >= FREE_MAX_CAPTURE_SOURCES) {
			return $tStore("sourceCapture.freeLimit.multiSourceBadge");
		}
		if (
			item.type === "youtube" &&
			typeof item.metadata.durationSec === "number" &&
			item.metadata.durationSec > FREE_MAX_CAPTURE_YOUTUBE_SEC
		) {
			return $tStore("sourceCapture.freeLimit.youtubeDurationBadge");
		}
		if (
			item.type === "pdf" &&
			typeof item.metadata.numPages === "number" &&
			item.metadata.numPages > FREE_MAX_CAPTURE_PDF_PAGES
		) {
			return $tStore("sourceCapture.freeLimit.pdfPagesBadge");
		}
		return "PRO";
	}

	function getFreeLimitReason(item: CaptureSourceItem, idx: number): string {
		if (idx >= FREE_MAX_CAPTURE_SOURCES) {
			return $tStore("proUpgrade.contextCaptureMultiSource", { count: state.sources.length });
		}
		if (item.type === "document") {
			return $tStore("proUpgrade.contextCaptureDocument");
		}
		if (
			item.type === "youtube" &&
			typeof item.metadata.durationSec === "number" &&
			item.metadata.durationSec > FREE_MAX_CAPTURE_YOUTUBE_SEC
		) {
			return $tStore("proUpgrade.contextCaptureYoutubeLength", {
				minutes: Math.ceil(item.metadata.durationSec / 60),
			});
		}
		if (
			item.type === "pdf" &&
			typeof item.metadata.numPages === "number" &&
			item.metadata.numPages > FREE_MAX_CAPTURE_PDF_PAGES
		) {
			return $tStore("proUpgrade.contextCapturePdfPages", { pages: item.metadata.numPages });
		}
		return $tStore("proUpgrade.modalSubtitle");
	}
</script>

<div
	class="lumina-capture-panel"
	class:is-studio={mode === "studio"}
	class:is-mobile={isMobile}
>
	<!-- 헤더 -->
	<div class="lumina-capture-header">
		<div class="lumina-capture-header__title-wrap">
			<span class="lumina-capture-header__icon" use:icon={"lumina-source-capture"}></span>
			<div>
				<h2 class="lumina-capture-header__title">{$tStore("sourceCapture.title")}</h2>
				<p class="lumina-capture-header__subtitle">{$tStore("sourceCapture.subtitle")}</p>
			</div>
		</div>
		<div class="lumina-capture-header__actions">
			{#if hasActiveSession}
				<button
					type="button"
					class="lumina-capture-btn-sm"
					disabled={isBusy}
					onclick={handleResetSession}
				>
					<span class="lumina-capture-btn-icon" use:icon={"rotate-ccw"}></span>
					<span>{$tStore("sourceCapture.newCaptureBtn")}</span>
				</button>
			{/if}
			{#if mode === "modal" && onExpandToStudio}
				<button
					type="button"
					class="lumina-capture-btn-sm"
					onclick={onExpandToStudio}
				>
					{$tStore("sourceCapture.expandStudioBtn")} ↗
				</button>
			{/if}
			{#if !$isPro}
				<button
					type="button"
					class="lumina-capture-pro-chip"
					onclick={() =>
						openProUpgradeModal(plugin.app, {
							focusFeature: "source-capture",
							forceModal: true,
						})}
				>
					PRO
				</button>
			{/if}
		</div>
	</div>

	{#if mode === "studio" && isMobile}
		<div class="lumina-capture-mobile-tabs">
			<button
				type="button"
				class="lumina-capture-tab-btn"
				class:is-active={mobileStudioTab === "sources"}
				onclick={() => (mobileStudioTab = "sources")}
			>
				{$tStore("sourceCapture.mobileTabs.sources")}
			</button>
			<button
				type="button"
				class="lumina-capture-tab-btn"
				class:is-active={mobileStudioTab === "options"}
				onclick={() => (mobileStudioTab = "options")}
			>
				{$tStore("sourceCapture.mobileTabs.options")}
			</button>
			<button
				type="button"
				class="lumina-capture-tab-btn"
				class:is-active={mobileStudioTab === "preview"}
				onclick={() => (mobileStudioTab = "preview")}
			>
				{$tStore("sourceCapture.mobileTabs.preview")}
			</button>
		</div>
	{/if}

	<div class="lumina-capture-layout" class:is-studio-grid={mode === "studio" && !isMobile}>
		<!-- 좌측(또는 단일) 컬럼: 소스 입력 + 옵션 + 실행 -->
		<div class="lumina-capture-left-col">
			{#if mode !== "studio" || !isMobile || mobileStudioTab === "sources"}
				<!-- 클립보드 감지 칩 -->
				{#if clipboardUrl}
					<div class="lumina-capture-clipboard-bar">
						<span class="lumina-capture-clipboard-bar__text" title={clipboardUrl}>
							{$tStore("sourceCapture.clipboardDetected", { url: clipboardUrl })}
						</span>
						<button
							type="button"
							class="lumina-capture-btn-sm mod-cta"
							onclick={() => void handleUseClipboardUrl()}
						>
							{$tStore("sourceCapture.addBtn")}
						</button>
						<button
							type="button"
							class="lumina-capture-remove-btn"
							aria-label={$tStore("sourceCapture.dismissBtn")}
							onclick={() => (clipboardUrl = null)}
						>
							<span use:icon={"x"}></span>
						</button>
					</div>
				{/if}

				<!-- 1. 소스 입력 영역 -->
				<div
					class="lumina-capture-dropzone"
					class:is-dragover={isDragOver}
					role="region"
					aria-label={$tStore("sourceCapture.inputZoneLabel")}
					ondragover={(e) => {
						e.preventDefault();
						isDragOver = true;
					}}
					ondragleave={() => {
						isDragOver = false;
					}}
					ondrop={handleDrop}
				>
					<div class="lumina-capture-url-row">
						<textarea
							class="lumina-capture-url-input"
							rows="2"
							bind:value={urlInput}
							placeholder={$tStore("sourceCapture.urlPlaceholder")}
							onkeydown={handleUrlKeydown}
							disabled={isBusy}
						></textarea>
						<button
							type="button"
							class="lumina-capture-add-btn mod-cta"
							onclick={() => void handleAddUrls()}
							disabled={isBusy || !urlInput.trim()}
						>
							{$tStore("sourceCapture.addBtn")}
						</button>
					</div>

					<div class="lumina-capture-source-actions">
						<button
							type="button"
							class="lumina-capture-btn-sm"
							onclick={onOpenVaultPdfPicker}
							disabled={isBusy}
						>
							<span class="lumina-capture-btn-icon" use:icon={"file-text"}></span>
							<span>{$tStore("sourceCapture.pickVaultPdfBtn")}</span>
						</button>
						<button
							type="button"
							class="lumina-capture-btn-sm"
							onclick={() => fileInputEl?.click()}
							disabled={isBusy}
						>
							<span class="lumina-capture-btn-icon" use:icon={"upload"}></span>
							<span>{$tStore("sourceCapture.pickExternalPdfBtn")}</span>
						</button>
						<input
							bind:this={fileInputEl}
							type="file"
							accept=".pdf,.docx,.epub,.pptx,application/pdf"
							multiple
							class="lumina-capture-hidden-input"
							onchange={handleFileSelected}
						/>
					</div>
				</div>

				<!-- 재생목록 로딩 상태 -->
				{#if state.isLoadingPlaylist}
					<div class="lumina-capture-progress-row">
						<span class="lumina-capture-progress-with-spinner">
							<span class="lumina-capture-spinner" aria-hidden="true"></span>
							<span>{$tStore("sourceCapture.loadingPlaylist")}</span>
						</span>
						<button
							type="button"
							class="lumina-capture-btn-sm"
							onclick={() => controller.cancelPlaylistLoad()}
						>
							{$tStore("common.cancel")}
						</button>
					</div>
				{/if}

				<!-- 소스 대기열 목록 -->
				{#if state.sources.length > 0}
					<div class="lumina-capture-queue">
						<div class="lumina-capture-queue__head">
							<div class="lumina-capture-section-label">
								{$tStore("sourceCapture.queueHeading", { count: state.sources.length })}
							</div>
							{#if state.sources.length > 1}
								<div class="lumina-capture-batch-toggle">
									<button
										type="button"
										class="lumina-capture-tab-btn"
										class:is-active={state.batchMode === "synthesize"}
										onclick={() => handleBatchModeChange("synthesize")}
									>
										{$tStore("sourceCapture.batchMode.synthesize")}
									</button>
									<button
										type="button"
										class="lumina-capture-tab-btn"
										class:is-active={state.batchMode === "batch"}
										onclick={() => handleBatchModeChange("batch")}
									>
										{$tStore("sourceCapture.batchMode.batch")}{!$isPro ? " 🔒" : ""}
									</button>
								</div>
							{/if}
						</div>

						<div class="lumina-capture-queue-list">
							{#each state.sources as item, idx (item.id)}
								<div
									class="lumina-capture-source-card"
									class:is-locked={!$isPro && Boolean(item.lockedByFreeTier)}
								>
									<div class="lumina-capture-source-card__top">
										<span class="lumina-capture-type-badge">{sourceTypeBadge(item.type)}</span>
										<div class="lumina-capture-source-card__info">
											<div class="lumina-capture-source-card__title" title={item.label}>
												{item.label}
											</div>
											<div class="lumina-capture-source-card__meta">
												{#if item.status === "prefetching"}
													<span class="lumina-capture-progress-with-spinner">
														<span class="lumina-capture-spinner" aria-hidden="true"></span>
														<span>{$tStore("sourceCapture.statusPrefetching")}</span>
													</span>
												{:else}
													<span>{formatSourceMeta(item) || item.input}</span>
												{/if}
											</div>
										</div>
										{#if !$isPro && item.lockedByFreeTier}
											<button
												type="button"
												class="lumina-capture-lock-badge"
												onclick={() =>
													requestProUpgrade(plugin.app, {
														focusFeature: "source-capture",
														reasonMessage: getFreeLimitReason(item, idx),
													})}
											>
												🔒 {getFreeLimitHint(item, idx)}
											</button>
										{/if}
										{#if state.sources.length > 1}
											<div class="lumina-capture-reorder-btns">
												<button
													type="button"
													class="lumina-capture-remove-btn"
													aria-label={$tStore("sourceCapture.moveUpLabel")}
													title={$tStore("sourceCapture.moveUpLabel")}
													disabled={isBusy || idx === 0}
													onclick={() => controller.moveSource(item.id, -1)}
												>
													<span use:icon={"chevron-up"}></span>
												</button>
												<button
													type="button"
													class="lumina-capture-remove-btn"
													aria-label={$tStore("sourceCapture.moveDownLabel")}
													title={$tStore("sourceCapture.moveDownLabel")}
													disabled={isBusy || idx === state.sources.length - 1}
													onclick={() => controller.moveSource(item.id, 1)}
												>
													<span use:icon={"chevron-down"}></span>
												</button>
											</div>
										{/if}
										<button
											type="button"
											class="lumina-capture-remove-btn"
											aria-label={$tStore("common.delete")}
											onclick={() => controller.removeSource(item.id)}
											disabled={isBusy}
										>
											<span use:icon={"x"}></span>
										</button>
									</div>

									{#if item.metadata.existingNotePath}
										{@const existingPath = item.metadata.existingNotePath}
										<div class="lumina-capture-dup-row">
											<span class="lumina-capture-dup-badge">
												{$tStore("sourceCapture.duplicateBadge")}
											</span>
											<button
												type="button"
												class="lumina-capture-dup-open"
												title={existingPath}
												onclick={() =>
													void openLinkTextSafely(plugin.app, existingPath, "", false).then(() =>
														onClose?.(),
													)}
											>
												{$tStore("sourceCapture.openExistingBtn")}
											</button>
										</div>
									{/if}

									{#if item.type === "youtube" && (item.metadata.captionLanguages?.length ?? 0) > 1}
										<div class="lumina-capture-source-subrow">
											<label class="lumina-capture-inline-label">
												<span>{$tStore("sourceCapture.captionLangLabel")}</span>
												<select
													value={item.metadata.selectedCaptionLang ?? ""}
													onchange={(e) =>
														controller.selectCaptionLang(
															item.id,
															(e.currentTarget as HTMLSelectElement).value,
														)}
												>
													{#each item.metadata.captionLanguages ?? [] as lang (lang.code + String(lang.isAuto))}
														<option value={formatCaptionTrackKey(lang.code, lang.isAuto)}>
															{lang.name}{lang.isAuto ? " (auto)" : ""}
														</option>
													{/each}
												</select>
											</label>
										</div>
									{/if}

									{#if item.type === "pdf" && (item.metadata.numPages ?? 0) > 1}
										<div class="lumina-capture-source-subrow">
											<span class="lumina-capture-inline-label">
												{$tStore("sourceCapture.pdfPageRangeLabel")}{!$isPro ? " 🔒 PRO" : ""}:
											</span>
											<input
												type="number"
												min="1"
												max={item.metadata.numPages}
												placeholder="1"
												class="lumina-capture-page-input"
												readonly={!$isPro}
												value={item.startPage ?? ""}
												onclick={() => {
													if (!$isPro) {
														notifyProFeatureLocked(
															plugin.app,
															"source-capture",
															$tStore("proUpgrade.contextCapturePdfRange"),
														);
													}
												}}
												onchange={(e) => {
													const input = e.currentTarget as HTMLInputElement;
													const v = Number(input.value);
													controller.setPdfPageRange(item.id, v > 0 ? v : undefined, item.endPage);
													if (!$isPro) {
														input.value = "";
													}
												}}
											/>
											<span>~</span>
											<input
												type="number"
												min="1"
												max={item.metadata.numPages}
												placeholder={String(item.metadata.numPages)}
												class="lumina-capture-page-input"
												readonly={!$isPro}
												value={item.endPage ?? ""}
												onclick={() => {
													if (!$isPro) {
														notifyProFeatureLocked(
															plugin.app,
															"source-capture",
															$tStore("proUpgrade.contextCapturePdfRange"),
														);
													}
												}}
												onchange={(e) => {
													const input = e.currentTarget as HTMLInputElement;
													const v = Number(input.value);
													controller.setPdfPageRange(item.id, item.startPage, v > 0 ? v : undefined);
													if (!$isPro) {
														input.value = "";
													}
												}}
											/>
										</div>
									{/if}

									{#if item.status === "needs-manual-input" || item.status === "error" || Boolean(item.metadata.fallbackReason)}
										<div class="lumina-capture-manual-fallback">
											{#if item.status !== "ready"}
												<div class="lumina-capture-manual-fallback__msg">
													{item.errorMessage ?? $tStore("sourceCapture.fallback.prompt")}
												</div>
											{/if}
											<textarea
												class="lumina-capture-manual-fallback__textarea"
												rows="3"
												placeholder={$tStore("sourceCapture.fallback.placeholder")}
												value={item.manualText ?? ""}
												oninput={(e) =>
													controller.updateManualText(
														item.id,
														(e.currentTarget as HTMLTextAreaElement).value,
													)}
											></textarea>
										</div>
									{/if}
								</div>
							{/each}
						</div>
					</div>
				{/if}
			{/if}

			{#if mode !== "studio" || !isMobile || mobileStudioTab === "options"}
				<!-- 2. 출력 옵션 바 -->
				<div class="lumina-capture-options">
					<div class="lumina-capture-option-field">
						<label for="capture-template-select">{$tStore("sourceCapture.options.template")}</label>
						<select
							id="capture-template-select"
							value={state.templateId}
							onchange={handleTemplateChange}
							disabled={isBusy}
						>
							{#each CAPTURE_TEMPLATES as tpl (tpl.id)}
								<option value={tpl.id}>
									{$tStore(tpl.labelKey)}{tpl.isPro && !$isPro ? " 🔒 PRO" : ""}
								</option>
							{/each}
						</select>
						<div class="lumina-capture-option-hint">{$tStore(selectedTemplate.descKey)}</div>
					</div>

					{#if state.templateId === "custom"}
						<div class="lumina-capture-option-field">
							<label for="capture-custom-tpl-input">{$tStore("sourceCapture.options.customTemplatePath")}</label>
							<div class="lumina-capture-custom-tpl-row">
								<input
									id="capture-custom-tpl-input"
									type="text"
									value={state.customTemplatePath}
									placeholder="Templates/Source Note.md"
									oninput={(e) =>
										controller.setCustomTemplatePath((e.currentTarget as HTMLInputElement).value)}
								/>
								{#if onPickCustomTemplate}
									<button
										type="button"
										class="lumina-capture-btn-sm"
										onclick={onPickCustomTemplate}
									>
										{$tStore("sourceCapture.pickTemplateBtn")}
									</button>
								{/if}
							</div>
						</div>
					{/if}

					<div class="lumina-capture-option-field">
						<label for="capture-folder-input">{$tStore("sourceCapture.options.folder")}</label>
						<BatchFolderSelect
							id="capture-folder-input"
							folders={folders}
							value={state.targetFolder}
							placeholder={$tStore("sourceCapture.options.folderPlaceholder")}
							disabled={isBusy}
							onChange={(val) => captureStore.update((prev) => ({ ...prev, targetFolder: val }))}
						/>
					</div>

					<div class="lumina-capture-option-field">
						<label for="capture-output-mode">{$tStore("sourceCapture.options.outputMode")}</label>
						<select
							id="capture-output-mode"
							value={state.outputMode}
							onchange={handleOutputModeChange}
							disabled={isBusy}
						>
							<option value="new-note">{$tStore("sourceCapture.options.modeNewNote")}</option>
							{#if mode !== "studio"}
								<option value="cursor-insert">{$tStore("sourceCapture.options.modeCursorInsert")}</option>
							{/if}
							<option value="save-only">{$tStore("sourceCapture.options.modeSaveOnly")}</option>
						</select>
					</div>

					<label class="lumina-capture-checkbox-row">
						<input
							type="checkbox"
							checked={state.autoWikiLink}
							onchange={(e) =>
								captureStore.update((prev) => ({
									...prev,
									autoWikiLink: (e.currentTarget as HTMLInputElement).checked,
								}))}
							disabled={isBusy}
						/>
						<span>{$tStore("sourceCapture.options.autoWikiLink")}</span>
					</label>
				</div>
				<div
					class="lumina-capture-model-chip"
					class:is-missing={activeModelDisplay.status === "missing"}
				>
					<span class="lumina-capture-model-chip__label">{$tStore("sourceCapture.modelLabel")}:</span>
					<span class="lumina-capture-model-chip__value">{activeModelDisplay.text}</span>
				</div>
			{/if}

			<!-- 생성 버튼 & 진행 상태 (모바일 Studio 미리보기 탭에서는 생성 버튼 중복 노출 숨김) -->
			{#if mode !== "studio" || !isMobile || mobileStudioTab !== "preview" || isGenerating}
				<div class="lumina-capture-run-bar">
					{#if isGenerating}
						<div class="lumina-capture-progress-row">
							<span class="lumina-capture-progress-text">{state.progressMessage}</span>
							<button
								type="button"
								class="lumina-capture-btn-sm"
								onclick={() => controller.cancelActiveRun()}
							>
								{$tStore("common.cancel")}
							</button>
						</div>
					{:else if mode !== "studio" || !isMobile || mobileStudioTab !== "preview"}
						<div class="lumina-capture-run-actions">
							{#if isPrefetching}
								<span class="lumina-capture-prefetch-hint">
									{$tStore("sourceCapture.waitPrefetchHint")}
								</span>
							{/if}
							{#if hasAnyLockedSource && state.sources.length > 1 && !state.sources[0]?.lockedByFreeTier}
								<button
									type="button"
									class="lumina-capture-btn-sm"
									disabled={!canGenerateFirstOnly}
									onclick={() => {
										if (mode === "studio" && isMobile) {
											mobileStudioTab = "preview";
										}
										void controller.generateDraft({ firstSourceOnly: true });
									}}
								>
									{$tStore("sourceCapture.runFirstOnlyBtn")}
								</button>
							{/if}
							<button
								type="button"
								class="lumina-capture-generate-btn mod-cta"
								disabled={!canGenerate}
								title={isPrefetching ? $tStore("sourceCapture.waitPrefetchHint") : undefined}
								onclick={() => {
									if (mode === "studio" && isMobile) {
										mobileStudioTab = "preview";
									}
									void controller.generateDraft();
								}}
							>
								{$tStore("sourceCapture.generateBtn")}
							</button>
						</div>
					{/if}
				</div>
			{/if}

			{#if state.errorMessage}
				<div class="lumina-capture-error-banner">{state.errorMessage}</div>
			{/if}
		</div>

		<!-- 우측(또는 하단) 컬럼: 스트리밍 + 검수 & 저장 -->
		{#if mode !== "studio" || !isMobile || mobileStudioTab === "preview"}
			<div class="lumina-capture-right-col">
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
									{$tStore("sourceCapture.saveBtn")}
								</button>
							</div>
						</div>
					</div>
				{:else if mode === "studio" && !isGenerating}
					<div class="lumina-capture-empty-preview">
						{$tStore("sourceCapture.emptyPreviewHint")}
					</div>
				{/if}
			</div>
		{/if}
	</div>
</div>

<style>
	.lumina-capture-panel {
		display: flex;
		flex-direction: column;
		gap: 12px;
		color: var(--text-normal);
	}

	.lumina-capture-panel.is-studio {
		height: 100%;
		padding: 16px;
		box-sizing: border-box;
	}

	.lumina-capture-panel.is-studio:not(.is-mobile) {
		overflow: hidden;
	}

	.lumina-capture-header {
		display: flex;
		align-items: flex-start;
		justify-content: space-between;
		gap: 10px;
	}

	.lumina-capture-header__title-wrap {
		display: flex;
		align-items: flex-start;
		gap: 10px;
	}

	.lumina-capture-header__actions {
		display: flex;
		align-items: center;
		gap: 8px;
		flex-shrink: 0;
	}

	.lumina-capture-header__icon {
		display: inline-flex;
		color: var(--interactive-accent);
		margin-top: 2px;
	}

	.lumina-capture-header__title {
		margin: 0;
		font-size: 1.15em;
		font-weight: 700;
	}

	.lumina-capture-header__subtitle {
		margin: 2px 0 0;
		font-size: 0.85em;
		color: var(--text-muted);
	}

	.lumina-capture-pro-chip {
		padding: 2px 8px;
		border-radius: 999px;
		font-size: 11px;
		font-weight: 700;
		background: var(--interactive-accent);
		color: var(--text-on-accent);
		border: none;
		cursor: pointer;
	}

	.lumina-capture-mobile-tabs {
		display: flex;
		gap: 6px;
	}

	.lumina-capture-layout {
		display: flex;
		flex-direction: column;
		gap: 12px;
	}

	.lumina-capture-layout.is-studio-grid {
		display: grid;
		grid-template-columns: minmax(320px, 420px) minmax(0, 1fr);
		gap: 16px;
		align-items: stretch;
		flex: 1;
		min-height: 0;
		overflow: hidden;
	}

	.lumina-capture-layout.is-studio-grid > .lumina-capture-left-col,
	.lumina-capture-layout.is-studio-grid > .lumina-capture-right-col {
		height: 100%;
		min-height: 0;
		overflow-y: auto;
		padding-right: 4px;
	}

	.lumina-capture-left-col,
	.lumina-capture-right-col {
		display: flex;
		flex-direction: column;
		gap: 10px;
		min-width: 0;
	}

	.lumina-capture-clipboard-bar {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		padding: 6px 10px;
		border-radius: 6px;
		background: var(--background-secondary);
		border: 1px solid var(--background-modifier-border);
		font-size: 0.84em;
	}

	.lumina-capture-clipboard-bar__text {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.lumina-capture-dropzone {
		display: flex;
		flex-direction: column;
		gap: 8px;
		padding: 10px;
		border-radius: 8px;
		border: 1px dashed var(--background-modifier-border);
		background: var(--background-secondary);
	}

	.lumina-capture-dropzone.is-dragover {
		border-color: var(--interactive-accent);
		background: color-mix(in srgb, var(--interactive-accent) 8%, var(--background-secondary));
	}

	.lumina-capture-url-row {
		display: flex;
		gap: 8px;
		align-items: stretch;
	}

	.lumina-capture-url-input {
		flex: 1;
		min-width: 0;
		resize: vertical;
		font-size: 0.9em;
	}

	.lumina-capture-source-actions {
		display: flex;
		flex-wrap: wrap;
		gap: 8px;
	}

	.lumina-capture-hidden-input {
		display: none;
	}

	.lumina-capture-btn-sm {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		padding: 4px 10px;
		font-size: 0.84em;
	}

	.lumina-capture-btn-icon {
		display: inline-flex;
		align-items: center;
	}

	.lumina-capture-queue__head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		margin-bottom: 4px;
	}

	.lumina-capture-batch-toggle,
	.lumina-capture-batch-tabs {
		display: flex;
		gap: 4px;
		flex-wrap: wrap;
	}

	.lumina-capture-section-label {
		font-size: 0.8em;
		font-weight: 600;
		color: var(--text-muted);
	}

	.lumina-capture-queue-list {
		display: flex;
		flex-direction: column;
		gap: 6px;
		max-height: 240px;
		overflow-y: auto;
	}

	.lumina-capture-source-card {
		display: flex;
		flex-direction: column;
		gap: 6px;
		padding: 8px 10px;
		border-radius: 6px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-primary);
	}

	.lumina-capture-source-card.is-locked {
		opacity: 0.78;
		border-style: dashed;
	}

	.lumina-capture-source-card__top {
		display: flex;
		align-items: center;
		gap: 8px;
	}

	.lumina-capture-type-badge {
		padding: 2px 6px;
		border-radius: 4px;
		font-size: 10px;
		font-weight: 700;
		background: var(--background-modifier-hover);
		color: var(--text-normal);
		flex-shrink: 0;
	}

	.lumina-capture-source-card__info {
		flex: 1;
		min-width: 0;
	}

	.lumina-capture-source-card__title {
		font-size: 0.9em;
		font-weight: 600;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.lumina-capture-source-card__meta {
		font-size: 0.78em;
		color: var(--text-muted);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.lumina-capture-lock-badge {
		font-size: 11px;
		padding: 2px 7px;
		border-radius: 999px;
		border: 1px solid var(--interactive-accent);
		color: var(--interactive-accent);
		background: transparent;
		cursor: pointer;
		flex-shrink: 0;
	}

	.lumina-capture-remove-btn {
		background: transparent;
		border: none;
		padding: 2px;
		cursor: pointer;
		color: var(--text-muted);
		display: inline-flex;
		box-shadow: none;
	}

	.lumina-capture-source-subrow {
		display: flex;
		align-items: center;
		gap: 6px;
		font-size: 0.82em;
	}

	.lumina-capture-dup-row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 6px;
		padding: 3px 6px;
		border-radius: 4px;
		background: var(--background-primary);
		font-size: 0.78em;
	}

	.lumina-capture-dup-badge {
		color: var(--text-warning);
		font-weight: 500;
	}

	.lumina-capture-dup-open {
		padding: 1px 6px;
		font-size: 0.95em;
		border-radius: 4px;
		cursor: pointer;
	}

	.lumina-capture-page-input {
		width: 64px;
		font-size: 0.85em;
	}

	.lumina-capture-inline-label {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		color: var(--text-muted);
	}

	.lumina-capture-manual-fallback {
		display: flex;
		flex-direction: column;
		gap: 4px;
		padding-top: 4px;
	}

	.lumina-capture-manual-fallback__msg {
		font-size: 0.8em;
		color: var(--text-warning);
	}

	.lumina-capture-manual-fallback__textarea {
		width: 100%;
		font-size: 0.84em;
		resize: vertical;
	}

	.lumina-capture-options {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(160px, 1fr));
		gap: 8px;
		align-items: end;
	}

	.lumina-capture-option-field {
		display: flex;
		flex-direction: column;
		gap: 4px;
		font-size: 0.84em;
	}

	.lumina-capture-option-field label {
		color: var(--text-muted);
		font-weight: 500;
	}

	.lumina-capture-custom-tpl-row {
		display: flex;
		gap: 6px;
		align-items: center;
	}

	.lumina-capture-custom-tpl-row input {
		flex: 1;
		min-width: 0;
	}

	.lumina-capture-checkbox-row {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		font-size: 0.85em;
		padding: 6px 0;
		cursor: pointer;
	}

	.lumina-capture-run-bar {
		display: flex;
		align-items: center;
		justify-content: flex-end;
	}

	.lumina-capture-run-actions {
		display: flex;
		align-items: center;
		gap: 8px;
		width: 100%;
		justify-content: flex-end;
	}

	.lumina-capture-generate-btn {
		padding: 6px 14px;
		font-weight: 600;
	}

	.lumina-capture-progress-row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		width: 100%;
		padding: 6px 10px;
		border-radius: 6px;
		background: var(--background-secondary);
		font-size: 0.85em;
	}

	.lumina-capture-error-banner {
		padding: 8px 10px;
		border-radius: 6px;
		border: 1px solid var(--text-error);
		color: var(--text-error);
		font-size: 0.85em;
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

	.lumina-capture-progress-with-spinner {
		display: inline-flex;
		align-items: center;
		gap: 6px;
	}

	.lumina-capture-spinner {
		width: 12px;
		height: 12px;
		border-radius: 50%;
		border: 2px solid var(--background-modifier-border);
		border-top-color: var(--interactive-accent);
		animation: lumina-capture-spin 0.8s linear infinite;
		flex-shrink: 0;
	}

	@keyframes lumina-capture-spin {
		to {
			transform: rotate(360deg);
		}
	}

	.lumina-capture-reorder-btns {
		display: inline-flex;
		align-items: center;
		gap: 2px;
		flex-shrink: 0;
	}

	.lumina-capture-option-hint {
		font-size: 0.88em;
		color: var(--text-muted);
		line-height: 1.35;
	}

	.lumina-capture-model-chip {
		display: flex;
		align-items: center;
		gap: 6px;
		padding: 5px 8px;
		border-radius: 6px;
		background: var(--background-secondary);
		border: 1px solid var(--background-modifier-border);
		font-size: 0.8em;
		color: var(--text-muted);
	}

	.lumina-capture-model-chip.is-missing {
		border-color: var(--text-warning);
		color: var(--text-warning);
	}

	.lumina-capture-model-chip__label {
		font-weight: 600;
	}

	.lumina-capture-model-chip__value {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.lumina-capture-prefetch-hint {
		font-size: 0.8em;
		color: var(--text-muted);
		margin-right: auto;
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

	.lumina-capture-streaming-pre {
		margin: 0;
		white-space: pre-wrap;
		font-family: var(--font-text);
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

	.lumina-capture-tab-btn {
		padding: 4px 10px;
		font-size: 0.82em;
	}

	.lumina-capture-tab-btn.is-active {
		background: var(--interactive-accent);
		color: var(--text-on-accent);
	}

	.lumina-capture-tab-btn.is-saved:not(.is-active) {
		border-color: var(--text-success, var(--interactive-accent));
		color: var(--text-success, var(--interactive-accent));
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

	.lumina-capture-panel.is-mobile .lumina-capture-url-row {
		flex-direction: column;
	}
</style>

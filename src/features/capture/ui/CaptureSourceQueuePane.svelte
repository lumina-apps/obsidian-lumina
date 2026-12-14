<script lang="ts">
	import { onMount } from "svelte";
	import type LuminaPlugin from "../../../main";
	import { captureStore } from "../../../core/store/captureStore";
	import { hasProFeature } from "../../../core/store/entitlementStore";
	import { tStore } from "../../../shared/locales/index";
	import type {
		CaptureBatchMode,
		CaptureSourceItem,
	} from "../../../shared/types/capture.types";
	import { icon } from "../../../shared/utils/iconAction";
	import {
		buildCaptureBookmarklet,
		buildCaptureUriTemplate,
	} from "../../../shared/utils/captureUriUtils";
	import { copyToClipboard } from "../../../shared/utils/clipboardUtils";
	import { requestProUpgrade } from "../../../shared/utils/proUpgradeModal";
	import { openLinkTextSafely } from "../../../shared/utils/workspaceNavUtils";
	import type { CaptureController } from "../captureController";
	import { evaluateSourceFreeTierLock } from "../captureProGuard";
	import { formatCaptionTrackKey, formatTimestampSec } from "../extractors/youtubeExtractor";
	import { normalizeSourceKey } from "../writer/duplicateSourceChecker";

	let {
		plugin,
		controller,
		isBusy,
		isMobile,
		resetToken,
		onOpenVaultPdfPicker,
		onClose,
	}: {
		plugin: LuminaPlugin;
		controller: CaptureController;
		isBusy: boolean;
		isMobile: boolean;
		resetToken: number;
		onOpenVaultPdfPicker: () => void;
		onClose?: () => void;
	} = $props();

	const state = $derived($captureStore);
	const isPro = hasProFeature("source-capture");

	let urlInput = $state("");
	let clipboardUrl = $state<string | null>(null);
	let isDragOver = $state(false);
	let showQuickConnectGuide = $state(false);
	let fileInputEl = $state<HTMLInputElement | null>(null);

	// 상위 셸에서 "새 캡처" 리셋이 트리거되면 입력창을 비웁니다.
	let lastResetToken = $state<number | null>(null);
	$effect(() => {
		if (lastResetToken === null) {
			lastResetToken = resetToken;
			return;
		}
		if (resetToken !== lastResetToken) {
			lastResetToken = resetToken;
			urlInput = "";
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
				const clipKey = normalizeSourceKey(clip);
				const alreadyAdded = clipKey
					? state.sources.some((s) => normalizeSourceKey(s.input) === clipKey)
					: false;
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
		if (isBusy) return;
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

	function handleBatchModeChange(nextMode: CaptureBatchMode): void {
		if (isBusy) return;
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
		const info = evaluateSourceFreeTierLock(item, idx, state.sources.length, $isPro);
		return info.badgeHintKey ? $tStore(info.badgeHintKey) : "PRO";
	}

	function getFreeLimitReason(item: CaptureSourceItem, idx: number): string {
		const info = evaluateSourceFreeTierLock(item, idx, state.sources.length, $isPro);
		return info.reasonKey
			? $tStore(info.reasonKey, info.reasonParams)
			: $tStore("proUpgrade.modalSubtitle");
	}
</script>

<div class="lumina-capture-queue-pane" class:is-mobile={isMobile}>
	<!-- 클립보드 감지 칩 -->
	{#if clipboardUrl}
		<div class="lumina-capture-clipboard-bar">
			<span class="lumina-capture-clipboard-bar__text" title={clipboardUrl}>
				{$tStore("sourceCapture.clipboardDetected", { url: clipboardUrl })}
			</span>
			<button
				type="button"
				class="lumina-capture-btn-sm mod-cta"
				disabled={isBusy}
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

	{#if state.sources.length === 0 && !state.draft && !state.isLoadingPlaylist}
		{@const vaultName = plugin.app.vault?.getName?.()}
		<div class="lumina-capture-quick-connect">
			<button
				type="button"
				class="lumina-capture-quick-connect__toggle"
				aria-expanded={showQuickConnectGuide}
				onclick={() => {
					showQuickConnectGuide = !showQuickConnectGuide;
				}}
			>
				<span class="lumina-capture-btn-icon" use:icon={"link"}></span>
				<span>{$tStore("sourceCapture.quickConnect.hintToggle")}</span>
			</button>

			{#if showQuickConnectGuide}
				<div class="lumina-capture-quick-connect__card">
					<div class="lumina-capture-quick-connect__row">
						<span class="lumina-capture-quick-connect__desc">
							{$tStore("sourceCapture.quickConnect.desktopGuide")}
						</span>
						<button
							type="button"
							class="lumina-capture-btn-sm"
							onclick={() =>
								void copyToClipboard(
									buildCaptureBookmarklet(vaultName),
									$tStore("sourceCapture.quickConnect.bookmarkletCopied"),
								)}
						>
							{$tStore("sourceCapture.quickConnect.copyBookmarkletBtn")}
						</button>
					</div>
					<div class="lumina-capture-quick-connect__row">
						<span class="lumina-capture-quick-connect__desc">
							{$tStore("sourceCapture.quickConnect.mobileGuide")}
						</span>
						<button
							type="button"
							class="lumina-capture-btn-sm"
							onclick={() =>
								void copyToClipboard(
									buildCaptureUriTemplate(vaultName),
									$tStore("sourceCapture.quickConnect.uriCopied"),
								)}
						>
							{$tStore("sourceCapture.quickConnect.copyUriBtn")}
						</button>
					</div>
				</div>
			{/if}
		</div>
	{/if}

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
							disabled={isBusy}
							onclick={() => handleBatchModeChange("synthesize")}
						>
							{$tStore("sourceCapture.batchMode.synthesize")}
						</button>
						<button
							type="button"
							class="lumina-capture-tab-btn"
							class:is-active={state.batchMode === "batch"}
							disabled={isBusy}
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
										disabled={isBusy}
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
									{$tStore("sourceCapture.pdfPageRangeLabel")}:
								</span>
								<input
									type="number"
									min="1"
									max={item.metadata.numPages}
									placeholder="1"
									class="lumina-capture-page-input"
									disabled={isBusy}
									value={item.startPage ?? ""}
									onchange={(e) => {
										const input = e.currentTarget as HTMLInputElement;
										const v = Number(input.value);
										controller.setPdfPageRange(item.id, v > 0 ? v : undefined, item.endPage);
									}}
								/>
								<span>~</span>
								<input
									type="number"
									min="1"
									max={item.metadata.numPages}
									placeholder={String(item.metadata.numPages)}
									class="lumina-capture-page-input"
									disabled={isBusy}
									value={item.endPage ?? ""}
									onchange={(e) => {
										const input = e.currentTarget as HTMLInputElement;
										const v = Number(input.value);
										controller.setPdfPageRange(item.id, item.startPage, v > 0 ? v : undefined);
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
									disabled={isBusy}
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
</div>

<style>
	.lumina-capture-queue-pane {
		display: flex;
		flex-direction: column;
		gap: 10px;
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

	.lumina-capture-queue-pane.is-mobile .lumina-capture-url-row {
		flex-direction: column;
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

	.lumina-capture-quick-connect {
		display: flex;
		flex-direction: column;
		gap: 6px;
	}

	button.lumina-capture-quick-connect__toggle {
		display: inline-flex;
		align-items: center;
		justify-content: flex-start;
		gap: 6px;
		align-self: flex-start;
		height: auto;
		margin: 0;
		padding: 2px 4px;
		border: none;
		background: transparent;
		box-shadow: none;
		color: var(--text-muted);
		font-size: 0.8em;
		cursor: pointer;
		transition: color 0.15s ease;
	}

	button.lumina-capture-quick-connect__toggle:hover {
		color: var(--text-normal);
		box-shadow: none;
	}

	.lumina-capture-quick-connect__card {
		display: flex;
		flex-direction: column;
		gap: 8px;
		padding: 8px 10px;
		border-radius: 6px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-secondary);
		font-size: 0.82em;
	}

	.lumina-capture-quick-connect__row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
	}

	.lumina-capture-quick-connect__desc {
		flex: 1;
		min-width: 0;
		color: var(--text-muted);
		line-height: 1.35;
	}

	.lumina-capture-queue__head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		margin-bottom: 4px;
	}

	.lumina-capture-batch-toggle {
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

	.lumina-capture-reorder-btns {
		display: inline-flex;
		align-items: center;
		gap: 2px;
		flex-shrink: 0;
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
</style>

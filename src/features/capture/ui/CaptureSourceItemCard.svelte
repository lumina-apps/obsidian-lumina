<script lang="ts">
	import { Notice, Platform, TFile } from "obsidian";
	import { tick } from "svelte";
	import type LuminaPlugin from "../../../main";
	import { captureStore } from "../../../core/store/captureStore";
	import { tStore } from "../../../shared/locales/index";
	import type { CaptureSourceItem } from "../../../shared/types/capture.types";
	import { icon } from "../../../shared/utils/iconAction";
	import { requestProUpgrade } from "../../../shared/utils/proUpgradeModal";
	import { openLinkTextSafely } from "../../../shared/utils/workspaceNavUtils";
	import type { CaptureController } from "../captureController";
	import {
		evaluateSourceFreeTierLock,
		validatePdfPageRange,
	} from "../captureProGuard";
	import {
		formatCaptionTrackKey,
		formatTimestampSec,
		hasUsableVideoDescription,
	} from "../extractors/youtubeExtractor";

	let {
		plugin,
		controller,
		item,
		index,
		totalSources,
		isPro,
		isBusy,
		isMobile,
		resetToken,
		isFocused = false,
		focusRequestToken = 0,
	}: {
		plugin: LuminaPlugin;
		controller: CaptureController;
		item: CaptureSourceItem;
		index: number;
		totalSources: number;
		isPro: boolean;
		isBusy: boolean;
		isMobile: boolean;
		resetToken: number;
		isFocused?: boolean;
		focusRequestToken?: number;
	} = $props();

	const isMacOs = typeof Platform !== "undefined" && Boolean(Platform?.isMacOS);
	const pasteShortcut = isMacOs ? "⌘V" : "Ctrl+V";

	let expandedManual = $state(false);
	let editingResolved = $state(false);
	let cardEl = $state<HTMLDivElement | null>(null);
	let textareaEl = $state<HTMLTextAreaElement | null>(null);

	// 상위 셸에서 "새 캡처" 리셋이 트리거되면 카드 로컬 UI 상태를 비웁니다.
	let lastResetToken = $state<number | null>(null);
	$effect(() => {
		if (lastResetToken === null) {
			lastResetToken = resetToken;
			return;
		}
		if (resetToken !== lastResetToken) {
			lastResetToken = resetToken;
			expandedManual = false;
			editingResolved = false;
		}
	});

	// 하단 생성 버튼에서 미해결 소스로 포커스를 요청하면 해당 카드로 스크롤·포커스합니다.
	let lastFocusToken = $state(0);
	$effect(() => {
		if (!isFocused || focusRequestToken === 0 || focusRequestToken === lastFocusToken) {
			return;
		}
		lastFocusToken = focusRequestToken;

		if (item.status === "ready" && item.metadata.fallbackReason) {
			editingResolved = true;
			expandedManual = true;
		} else if (!shouldShowRetryChip(item) && !canUseDescriptionFallback(item)) {
			expandedManual = true;
		}

		void tick().then(() => {
			cardEl?.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
			if (textareaEl) {
				textareaEl.focus();
				return;
			}
			const primaryAction = cardEl?.querySelector<HTMLElement>(
				".lumina-capture-recovery-chip",
			);
			primaryAction?.focus();
		});
	});

	function formatSourceMeta(target: CaptureSourceItem): string {
		const parts: string[] = [];
		if (target.metadata.author) parts.push(target.metadata.author);
		if (typeof target.metadata.durationSec === "number" && target.metadata.durationSec > 0) {
			parts.push(formatTimestampSec(target.metadata.durationSec));
		}
		if (typeof target.metadata.numPages === "number" && target.metadata.numPages > 0) {
			parts.push(`${target.metadata.numPages}p`);
		}
		if (typeof target.metadata.readingTimeMin === "number") {
			parts.push(`~${target.metadata.readingTimeMin}m`);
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

	function getFreeLimitHint(): string {
		const info = evaluateSourceFreeTierLock(item, index, totalSources, isPro);
		return info.badgeHintKey ? $tStore(info.badgeHintKey) : "PRO";
	}

	function getFreeLimitReason(): string {
		const info = evaluateSourceFreeTierLock(item, index, totalSources, isPro);
		return info.reasonKey
			? $tStore(info.reasonKey, info.reasonParams)
			: $tStore("proUpgrade.modalSubtitle");
	}

	function isFetchErrorTone(target: CaptureSourceItem): boolean {
		return target.status === "error" || target.metadata.fallbackReason === "fetch-error";
	}

	function shouldShowRetryChip(target: CaptureSourceItem): boolean {
		if (target.type === "document") return false;
		if (target.type === "youtube" && target.metadata.fallbackReason === "no-captions") {
			return false;
		}
		return (
			target.status === "error" ||
			target.metadata.fallbackReason === "fetch-error" ||
			target.metadata.fallbackReason === "blocked-or-paywall" ||
			target.metadata.fallbackReason === "empty-spa"
		);
	}

	function canUseDescriptionFallback(target: CaptureSourceItem): boolean {
		return target.type === "youtube" && hasUsableVideoDescription(target.metadata.description);
	}

	function isExternalHttpUrl(rawUrl: string): boolean {
		return /^https?:\/\//i.test(rawUrl);
	}

	/** 기존 노트가 볼트에 실제로 존재할 때만 열고, 삭제된 경우 빈 노트 생성을 방지합니다. */
	function handleOpenExistingNote(itemId: string, existingPath: string): void {
		const file = plugin.app.vault?.getAbstractFileByPath?.(existingPath);
		if (!(file instanceof TFile)) {
			captureStore.update((prev) => ({
				...prev,
				sources: prev.sources.map((s) =>
					s.id === itemId
						? { ...s, metadata: { ...s.metadata, existingNotePath: undefined } }
						: s,
				),
			}));
			new Notice($tStore("sourceCapture.errors.fileNotFound", { path: existingPath }));
			return;
		}
		void openLinkTextSafely(plugin.app, file.path, "", false);
	}

	function getRetryLabel(target: CaptureSourceItem): string {
		if (target.type === "youtube") {
			return $tStore("sourceCapture.fallback.retryYoutubeBtn");
		}
		if (target.type === "web") {
			return $tStore("sourceCapture.fallback.retryWebBtn");
		}
		return $tStore("sourceCapture.fallback.retryPdfBtn");
	}

	function getPasteGuideText(target: CaptureSourceItem): string {
		if (target.type === "youtube") {
			return $tStore(
				isMobile
					? "sourceCapture.fallback.youtubePasteGuideMobile"
					: "sourceCapture.fallback.youtubePasteGuide",
				{ shortcut: pasteShortcut },
			);
		}
		if (target.type === "web") {
			return $tStore(
				isMobile
					? "sourceCapture.fallback.webPasteGuideMobile"
					: "sourceCapture.fallback.webPasteGuide",
				{ shortcut: pasteShortcut },
			);
		}
		return $tStore("sourceCapture.fallback.prompt");
	}

	function getTextareaPlaceholder(target: CaptureSourceItem): string {
		if (target.type === "youtube") {
			return $tStore("sourceCapture.fallback.youtubePlaceholder");
		}
		if (target.type === "web") {
			return $tStore("sourceCapture.fallback.webPlaceholder");
		}
		return $tStore("sourceCapture.fallback.placeholder");
	}

	function handleUseDescription(): void {
		if (controller.applyDescriptionFallback(item.id)) {
			expandedManual = false;
			editingResolved = false;
		}
	}

	function handleTextareaPaste(e: ClipboardEvent): void {
		const pasted = e.clipboardData?.getData("text/plain")?.trim() ?? "";
		if (!pasted) return;
		const hasExistingText = (item.manualText?.trim().length ?? 0) > 0;
		const target = e.currentTarget as HTMLTextAreaElement;
		const isReplacingAll =
			!hasExistingText ||
			(target.selectionStart === 0 && target.selectionEnd === target.value.length);

		// URL 한 줄만 복사된 상태에서 잘못 붙여넣는 실수를 방지
		if (/^https?:\/\/[^\s]+$/i.test(pasted) && isReplacingAll) {
			e.preventDefault();
			new Notice($tStore("sourceCapture.fallback.clipboardUrlOnlyNotice"));
			return;
		}

		// 충분한 길이의 본문이 붙여넣어지면 즉시 입력 완료 배지로 전환
		if (pasted.length >= 20 && isReplacingAll) {
			e.preventDefault();
			controller.updateManualText(item.id, pasted, "clipboard");
			expandedManual = false;
			editingResolved = false;
		}
	}

	function handleTextareaInput(e: Event): void {
		const val = (e.currentTarget as HTMLTextAreaElement).value;
		// 직접 타이핑 중에는 첫 글자 입력 직후 입력창이 접히지 않도록 펼침 상태를 유지
		if (val.trim().length > 0 && !expandedManual) {
			expandedManual = true;
		}
		controller.updateManualText(item.id, val, "manual");
	}

	function toggleManualTextarea(): void {
		const nextOpen = !expandedManual;
		expandedManual = nextOpen;
		if (nextOpen) {
			void tick().then(() => textareaEl?.focus());
		}
	}

	function getResolvedBadgeText(target: CaptureSourceItem): string {
		const count = (target.manualText?.trim().length ?? 0).toLocaleString();
		if (target.manualTextOrigin === "description") {
			return $tStore("sourceCapture.fallback.resolvedDescription", { count });
		}
		return $tStore("sourceCapture.fallback.resolvedText", { count });
	}
</script>

<div
	bind:this={cardEl}
	data-source-id={item.id}
	class="lumina-capture-source-card"
	class:is-locked={!isPro && Boolean(item.lockedByFreeTier)}
	class:is-mobile={isMobile}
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
		{#if !isPro && item.lockedByFreeTier}
			<button
				type="button"
				class="lumina-capture-lock-badge"
				onclick={() =>
					requestProUpgrade(plugin.app, {
						focusFeature: "source-capture",
						reasonMessage: getFreeLimitReason(),
					})}
			>
				🔒 {getFreeLimitHint()}
			</button>
		{/if}
		{#if totalSources > 1}
			<div class="lumina-capture-reorder-btns">
				<button
					type="button"
					class="lumina-capture-remove-btn"
					aria-label={$tStore("sourceCapture.moveUpLabel")}
					title={$tStore("sourceCapture.moveUpLabel")}
					disabled={isBusy || index === 0}
					onclick={() => controller.moveSource(item.id, -1)}
				>
					<span use:icon={"chevron-up"}></span>
				</button>
				<button
					type="button"
					class="lumina-capture-remove-btn"
					aria-label={$tStore("sourceCapture.moveDownLabel")}
					title={$tStore("sourceCapture.moveDownLabel")}
					disabled={isBusy || index === totalSources - 1}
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
				onclick={() => handleOpenExistingNote(item.id, existingPath)}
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
					class="dropdown lumina-capture-inline-select"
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
		{@const pageRange = validatePdfPageRange(item)}
		{@const totalPages = item.metadata.numPages ?? 0}
		<div class="lumina-capture-source-subrow">
			<span class="lumina-capture-inline-label">
				{$tStore("sourceCapture.pdfPageRangeLabel")}:
			</span>
			<input
				type="number"
				min="1"
				max={totalPages}
				placeholder="1"
				class="lumina-capture-page-input"
				class:is-invalid={!pageRange.valid}
				aria-invalid={!pageRange.valid}
				disabled={isBusy}
				value={item.startPage ?? ""}
				onchange={(e) => {
					const input = e.currentTarget as HTMLInputElement;
					const v = Number(input.value);
					const normalized = Number.isFinite(v) && v > 0 ? Math.floor(v) : undefined;
					input.value = normalized !== undefined ? String(normalized) : "";
					controller.setPdfPageRange(item.id, normalized, item.endPage);
				}}
			/>
			<span>~</span>
			<input
				type="number"
				min="1"
				max={totalPages}
				placeholder={String(totalPages)}
				class="lumina-capture-page-input"
				class:is-invalid={!pageRange.valid}
				aria-invalid={!pageRange.valid}
				disabled={isBusy}
				value={item.endPage ?? ""}
				onchange={(e) => {
					const input = e.currentTarget as HTMLInputElement;
					const v = Number(input.value);
					const clamped =
						Number.isFinite(v) && v > 0
							? Math.min(totalPages, Math.floor(v))
							: undefined;
					input.value = clamped !== undefined ? String(clamped) : "";
					controller.setPdfPageRange(item.id, item.startPage, clamped);
				}}
			/>
			{#if pageRange.valid && pageRange.effectiveCount !== undefined && pageRange.numPages !== undefined}
				<span class="lumina-capture-page-summary">
					{$tStore("sourceCapture.pdfPageRangeSummary", {
						selected: pageRange.effectiveCount,
						total: pageRange.numPages,
					})}
				</span>
			{/if}
		</div>
		{#if !pageRange.valid}
			<div class="lumina-capture-page-error" role="alert">
				{$tStore("sourceCapture.errors.invalidPdfPageRange", {
					start: pageRange.startPage,
					end: pageRange.effectiveEnd,
				})}
			</div>
		{/if}
	{/if}

	{#if item.status === "ready" && Boolean(item.metadata.fallbackReason) && !editingResolved && !expandedManual}
		<div class="lumina-capture-recovery-resolved">
			<span class="lumina-capture-recovery-resolved__label">
				<span class="lumina-capture-btn-icon" use:icon={"check"}></span>
				<span>{getResolvedBadgeText(item)}</span>
			</span>
			<button
				type="button"
				class="lumina-capture-recovery-change-btn"
				disabled={isBusy}
				onclick={() => {
					editingResolved = true;
					expandedManual = true;
				}}
			>
				{$tStore("sourceCapture.fallback.changeBtn")}
			</button>
		</div>
	{:else if item.status === "needs-manual-input" || item.status === "error" || (Boolean(item.metadata.fallbackReason) && (editingResolved || expandedManual))}
		{@const isErrorTone = isFetchErrorTone(item)}
		{@const showRetry = shouldShowRetryChip(item)}
		{@const showDescription = canUseDescriptionFallback(item)}
		{@const isAutoOpenTextarea = !showRetry && !showDescription}
		{@const isTextareaOpen = isAutoOpenTextarea || expandedManual || editingResolved}
		<div class="lumina-capture-manual-fallback">
			<div
				class="lumina-capture-recovery-header"
				class:is-error={isErrorTone}
			>
				<span
					class="lumina-capture-recovery-header__icon"
					use:icon={isErrorTone ? "alert-circle" : "alert-triangle"}
				></span>
				<span class="lumina-capture-recovery-header__msg">
					{item.errorMessage ?? $tStore("sourceCapture.fallback.prompt")}
				</span>
			</div>

			{#if showRetry || showDescription}
				<div class="lumina-capture-recovery-chips">
					{#if showRetry}
						<button
							type="button"
							class="lumina-capture-recovery-chip is-primary"
							disabled={isBusy}
							onclick={() => void controller.retryPrefetchSource(item.id)}
						>
							<span class="lumina-capture-btn-icon" use:icon={"refresh-cw"}></span>
							<span>{getRetryLabel(item)}</span>
						</button>
					{/if}
					{#if showDescription}
						<button
							type="button"
							class="lumina-capture-recovery-chip"
							class:is-primary={!showRetry}
							disabled={isBusy}
							onclick={handleUseDescription}
						>
							<span class="lumina-capture-btn-icon" use:icon={"file-text"}></span>
							<span>{$tStore("sourceCapture.fallback.useDescriptionBtn")}</span>
						</button>
					{/if}
					<button
						type="button"
						class="lumina-capture-recovery-chip"
						class:is-active={isTextareaOpen}
						disabled={isBusy}
						aria-expanded={isTextareaOpen}
						onclick={toggleManualTextarea}
					>
						<span class="lumina-capture-btn-icon" use:icon={"clipboard"}></span>
						<span>
							{item.type === "youtube"
								? $tStore("sourceCapture.fallback.pasteScriptBtn")
								: $tStore("sourceCapture.fallback.pasteBodyBtn")}
						</span>
					</button>
				</div>
			{/if}

			{#if isTextareaOpen}
				<div class="lumina-capture-recovery-guide">
					<span class="lumina-capture-recovery-guide__text">
						{getPasteGuideText(item)}
					</span>
					{#if (item.type === "youtube" || item.type === "web") && isExternalHttpUrl(item.input)}
						<a
							class="lumina-capture-recovery-link"
							class:is-disabled={isBusy}
							href={item.input}
							target="_blank"
							rel="noopener noreferrer"
							aria-disabled={isBusy}
							onclick={(e) => {
								if (isBusy) {
									e.preventDefault();
								}
							}}
						>
							<span>
								{item.type === "youtube"
									? $tStore("sourceCapture.fallback.openYoutubeBtn")
									: $tStore("sourceCapture.fallback.openPageBtn")}
							</span>
							<span class="lumina-capture-btn-icon" use:icon={"external-link"}></span>
						</a>
					{/if}
				</div>
				<textarea
					bind:this={textareaEl}
					class="lumina-capture-manual-fallback__textarea"
					rows="3"
					disabled={isBusy}
					placeholder={getTextareaPlaceholder(item)}
					value={item.manualText ?? ""}
					onpaste={handleTextareaPaste}
					oninput={handleTextareaInput}
				></textarea>
				{#if item.status === "ready"}
					<div class="lumina-capture-recovery-footer">
						<button
							type="button"
							class="lumina-capture-btn-sm"
							disabled={isBusy}
							onclick={() => {
								editingResolved = false;
								expandedManual = false;
							}}
						>
							{$tStore("common.done")}
						</button>
					</div>
				{/if}
			{/if}
		</div>
	{/if}
</div>

<style>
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
		flex-wrap: wrap;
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

	.lumina-capture-page-input:disabled {
		opacity: 0.55;
		cursor: not-allowed;
	}

	.lumina-capture-page-input.is-invalid {
		border-color: var(--text-error);
		box-shadow: 0 0 0 1px var(--text-error);
	}

	.lumina-capture-page-summary {
		font-size: 0.9em;
		color: var(--text-muted);
		white-space: nowrap;
	}

	.lumina-capture-page-error {
		font-size: 0.78em;
		color: var(--text-error);
		line-height: 1.35;
	}

	.lumina-capture-inline-label {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		color: var(--text-muted);
	}

	.lumina-capture-inline-select {
		height: 26px;
		padding-inline: 8px 26px;
		border-radius: 6px;
		border: 1px solid var(--background-modifier-border);
		background-color: var(--interactive-normal);
		color: var(--text-normal);
		font-size: 12px;
		box-shadow: none;
		cursor: pointer;
	}

	.lumina-capture-inline-select:hover:not(:disabled) {
		border-color: var(--background-modifier-border-hover);
		background-color: var(--interactive-hover);
	}

	.lumina-capture-inline-select:focus-visible {
		outline: none;
		border-color: var(--interactive-accent);
		box-shadow: 0 0 0 2px color-mix(in srgb, var(--interactive-accent) 20%, transparent);
	}

	.lumina-capture-inline-select:disabled {
		opacity: 0.55;
		cursor: not-allowed;
	}

	.lumina-capture-manual-fallback {
		display: flex;
		flex-direction: column;
		gap: 6px;
		padding-top: 4px;
	}

	.lumina-capture-recovery-header {
		display: flex;
		align-items: flex-start;
		gap: 6px;
		padding: 6px 8px;
		border-radius: 6px;
		font-size: 0.8em;
		line-height: 1.35;
		color: var(--text-warning);
		border: 1px solid color-mix(in srgb, var(--text-warning) 40%, transparent);
		background: color-mix(in srgb, var(--text-warning) 10%, transparent);
	}

	.lumina-capture-recovery-header.is-error {
		color: var(--text-error);
		border-color: color-mix(in srgb, var(--text-error) 40%, transparent);
		background: color-mix(in srgb, var(--text-error) 10%, transparent);
	}

	.lumina-capture-recovery-header__icon {
		display: inline-flex;
		align-items: center;
		flex-shrink: 0;
		margin-top: 1px;
	}

	.lumina-capture-recovery-header__msg {
		flex: 1;
		min-width: 0;
		word-break: break-word;
	}

	.lumina-capture-recovery-link {
		display: inline-flex;
		align-items: center;
		gap: 3px;
		flex-shrink: 0;
		height: auto;
		padding: 1px 6px;
		border-radius: 4px;
		border: 1px solid var(--background-modifier-border);
		background: var(--interactive-normal);
		color: var(--text-normal);
		text-decoration: none;
		font-size: 0.92em;
		cursor: pointer;
	}

	.lumina-capture-recovery-link:hover {
		background: var(--interactive-hover);
		color: var(--text-normal);
		text-decoration: none;
	}

	.lumina-capture-recovery-link.is-disabled {
		opacity: 0.5;
		pointer-events: none;
	}

	.lumina-capture-recovery-chips {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
	}

	.lumina-capture-recovery-chip {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		height: auto;
		padding: 4px 8px;
		border-radius: 6px;
		font-size: 0.78em;
		line-height: 1.25;
		cursor: pointer;
	}

	.lumina-capture-recovery-chip:disabled {
		opacity: 0.55;
		cursor: not-allowed;
	}

	.lumina-capture-recovery-chip.is-primary {
		border-color: var(--interactive-accent);
		background: color-mix(in srgb, var(--interactive-accent) 14%, var(--background-primary));
		color: var(--text-normal);
		font-weight: 600;
	}

	.lumina-capture-recovery-chip.is-active {
		border-color: var(--interactive-accent);
		background: var(--background-modifier-hover);
	}

	.lumina-capture-source-card.is-mobile .lumina-capture-recovery-chip {
		padding: 6px 10px;
	}

	.lumina-capture-recovery-guide {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		font-size: 0.78em;
		line-height: 1.35;
		color: var(--text-muted);
	}

	.lumina-capture-recovery-guide__text {
		flex: 1;
		min-width: 0;
	}

	.lumina-capture-manual-fallback__textarea {
		width: 100%;
		font-size: 0.84em;
		resize: vertical;
	}

	.lumina-capture-manual-fallback__textarea:disabled {
		opacity: 0.55;
		cursor: not-allowed;
	}

	.lumina-capture-recovery-footer {
		display: flex;
		justify-content: flex-end;
	}

	.lumina-capture-recovery-resolved {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		padding: 4px 8px;
		border-radius: 6px;
		font-size: 0.78em;
		color: var(--text-success, var(--color-green));
		border: 1px solid color-mix(in srgb, var(--text-success, var(--color-green)) 38%, transparent);
		background: color-mix(in srgb, var(--text-success, var(--color-green)) 10%, transparent);
	}

	.lumina-capture-recovery-resolved__label {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		min-width: 0;
		font-weight: 500;
	}

	.lumina-capture-recovery-change-btn {
		height: auto;
		padding: 1px 6px;
		font-size: 0.92em;
		border-radius: 4px;
		cursor: pointer;
		flex-shrink: 0;
	}

	.lumina-capture-recovery-change-btn:disabled {
		opacity: 0.55;
		cursor: not-allowed;
	}
</style>

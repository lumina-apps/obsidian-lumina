<script lang="ts">
	import type LuminaPlugin from "../../../main";
	import { captureStore } from "../../../core/store/captureStore";
	import { FREE_MAX_CAPTURE_SOURCES } from "../../../core/store/entitlementStore";
	import { tStore } from "../../../shared/locales/index";
	import type { CaptureTemplateId } from "../../../shared/types/capture.types";
	import { requestProUpgrade } from "../../../shared/utils/proUpgradeModal";
	import type { CaptureController } from "../captureController";
	import { validatePdfPageRange } from "../captureProGuard";
	import { MAP_REDUCE_MAX_CHUNKS } from "../synthesis/mapReduceSummarizer";

	let {
		plugin,
		controller,
		isPro,
		isGenerating,
		isBusy,
		showOptions,
		isLockedProPreview,
		customTemplateError,
		onPreviewTemplateChange,
		onBeforeGenerate,
		onFocusUnresolvedSource,
	}: {
		plugin: LuminaPlugin;
		controller: CaptureController;
		isPro: boolean;
		isGenerating: boolean;
		isBusy: boolean;
		showOptions: boolean;
		isLockedProPreview: boolean;
		customTemplateError: string | null;
		onPreviewTemplateChange?: (id: CaptureTemplateId | null) => void;
		onBeforeGenerate?: () => void;
		onFocusUnresolvedSource?: (sourceId: string) => void;
	} = $props();

	const state = $derived($captureStore);

	const hasAnyLockedSource = $derived(
		!isPro && state.sources.some((s) => s.lockedByFreeTier),
	);

	const isPrefetching = $derived(state.sources.some((s) => s.status === "prefetching"));

	const hasInvalidPdfPageRange = $derived(
		state.sources.some((s) => !validatePdfPageRange(s).valid),
	);

	const canGenerate = $derived(
		!isBusy &&
			state.sources.length > 0 &&
			!isPrefetching &&
			!customTemplateError &&
			!hasInvalidPdfPageRange,
	);

	const freeUnlockedSources = $derived(
		state.sources
			.slice(0, FREE_MAX_CAPTURE_SOURCES)
			.filter((s) => !s.lockedByFreeTier),
	);

	const freeEligibleReadySources = $derived(
		freeUnlockedSources.filter((s) => s.status === "ready"),
	);

	const unresolvedSources = $derived(
		state.sources.filter(
			(s) =>
				!s.lockedByFreeTier &&
				(s.status === "needs-manual-input" || s.status === "error"),
		),
	);

	const hasUnresolvedSources = $derived(unresolvedSources.length > 0);

	const readyUnlockedSources = $derived(
		state.sources.filter((s) => !s.lockedByFreeTier && s.status === "ready"),
	);

	const canGenerateFreeOnly = $derived(
		!isBusy &&
			freeEligibleReadySources.length > 0 &&
			freeUnlockedSources.every((s) => s.status !== "prefetching" && validatePdfPageRange(s).valid) &&
			!customTemplateError,
	);

	const canGenerateReadyOnly = $derived(
		!isBusy &&
			readyUnlockedSources.length > 0 &&
			readyUnlockedSources.every((s) => validatePdfPageRange(s).valid) &&
			!isPrefetching &&
			!customTemplateError,
	);

	/** Pro 대용량 PDF 사전 경고용 유효 페이지 수 산정 (페이지 범위를 좁힌 경우 반영) */
	const largePdfWarningPages = $derived.by(() => {
		if (!isPro) return 0;
		let totalPages = 0;
		let maxSinglePages = 0;
		for (const src of state.sources) {
			if (src.type !== "pdf") continue;
			const rawPages = src.metadata.numPages ?? 0;
			if (rawPages <= 0) continue;
			const start = typeof src.startPage === "number" && src.startPage > 0 ? Math.min(rawPages, src.startPage) : 1;
			const end = typeof src.endPage === "number" && src.endPage >= start ? Math.min(rawPages, src.endPage) : rawPages;
			const effectivePages = Math.max(0, end - start + 1);
			totalPages += effectivePages;
			if (effectivePages > maxSinglePages) {
				maxSinglePages = effectivePages;
			}
		}
		if (maxSinglePages > 80 || totalPages > 100) {
			return totalPages;
		}
		return 0;
	});
</script>

{#if !isGenerating && largePdfWarningPages > 0}
	<div class="lumina-capture-large-warn">
		{$tStore("sourceCapture.largeSourceWarn", {
			pages: largePdfWarningPages,
			maxChunks: MAP_REDUCE_MAX_CHUNKS,
		})}
	</div>
{/if}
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
	{:else}
		<div class="lumina-capture-run-actions">
			{#if isPrefetching}
				<span class="lumina-capture-prefetch-hint">
					{$tStore("sourceCapture.waitPrefetchHint")}
				</span>
			{:else if !showOptions && customTemplateError}
				<span class="lumina-capture-custom-tpl-run-hint" role="alert">
					{customTemplateError}
				</span>
			{:else if hasUnresolvedSources}
				<span class="lumina-capture-resolve-hint">
					{$tStore("sourceCapture.fallback.resolveHint")}
				</span>
			{/if}
			{#if hasAnyLockedSource && freeEligibleReadySources.length > 0}
				<button
					type="button"
					class="lumina-capture-btn-sm"
					disabled={!canGenerateFreeOnly}
					onclick={() => {
						onPreviewTemplateChange?.(null);
						onBeforeGenerate?.();
						void controller.generateDraft({ freeLimitOnly: true, readyOnly: true });
					}}
				>
					{$tStore("sourceCapture.runFreeLimitOnlyBtn", { count: freeEligibleReadySources.length })}
				</button>
			{:else if !hasAnyLockedSource && hasUnresolvedSources && readyUnlockedSources.length > 0}
				<button
					type="button"
					class="lumina-capture-btn-sm lumina-capture-ready-only-btn"
					disabled={!canGenerateReadyOnly}
					onclick={() => {
						onBeforeGenerate?.();
						void controller.generateDraft({ readyOnly: true });
					}}
				>
					{$tStore("sourceCapture.runReadyOnlyBtn", { count: readyUnlockedSources.length })}
				</button>
			{/if}
			<button
				type="button"
				class="lumina-capture-generate-btn mod-cta"
				disabled={isBusy || (!isLockedProPreview && !canGenerate)}
				title={isPrefetching ? $tStore("sourceCapture.waitPrefetchHint") : (customTemplateError ?? undefined)}
				onclick={() => {
					if (isLockedProPreview) {
						requestProUpgrade(plugin.app, {
							focusFeature: "source-capture",
							reasonMessage: $tStore("proUpgrade.contextCaptureTemplate"),
						});
						return;
					}
					if (hasUnresolvedSources && onFocusUnresolvedSource) {
						onFocusUnresolvedSource(unresolvedSources[0].id);
						return;
					}
					onBeforeGenerate?.();
					void controller.generateDraft();
				}}
			>
				{isLockedProPreview ? `${$tStore("sourceCapture.generateBtn")} 🔒` : $tStore("sourceCapture.generateBtn")}
			</button>
		</div>
	{/if}
</div>

<style>
	.lumina-capture-run-bar {
		display: flex;
		align-items: center;
		justify-content: flex-end;
	}

	.lumina-capture-run-actions {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 8px;
		width: 100%;
		justify-content: flex-end;
	}

	.lumina-capture-generate-btn {
		padding: 6px 14px;
		font-weight: 600;
	}

	.lumina-capture-prefetch-hint {
		font-size: 0.8em;
		color: var(--text-muted);
		margin-right: auto;
	}

	.lumina-capture-custom-tpl-run-hint {
		font-size: 0.8em;
		color: var(--text-warning);
		margin-right: auto;
	}

	.lumina-capture-resolve-hint {
		font-size: 0.8em;
		color: var(--text-warning);
		margin-right: auto;
	}
</style>

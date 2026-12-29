<script lang="ts">
	import type LuminaPlugin from "../../../main";
	import { captureStore } from "../../../core/store/captureStore";
	import { FREE_MAX_CAPTURE_SOURCES } from "../../../core/store/entitlementStore";
	import { tStore } from "../../../shared/locales/index";
	import type { CaptureTemplateId } from "../../../shared/types/capture.types";
	import { requestProUpgrade } from "../../../shared/utils/proUpgradeModal";
	import { useConfirmState } from "../../../shared/utils/useConfirmState.svelte.ts";
	import type { CaptureController } from "../captureController";
	import {
		computeCaptureSourcesSignature,
		hasUnsavedCaptureDraft,
	} from "../captureDirtyState";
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

	type PendingGenerateOptions = {
		freeLimitOnly?: boolean;
		readyOnly?: boolean;
		clearPreviewTemplate?: boolean;
	};
	const overwriteConfirm = useConfirmState({ timeoutMs: 5000 });
	let pendingGenerate = $state<PendingGenerateOptions | null>(null);

	const hasUnsavedDraft = $derived(hasUnsavedCaptureDraft(state));

	const isSameSourcesAsDraft = $derived(
		Boolean(
			state.draft &&
				state.draftSourcesSignature !== null &&
				computeCaptureSourcesSignature(state.sources) === state.draftSourcesSignature,
		),
	);

	const primaryGenerateLabel = $derived(
		isSameSourcesAsDraft
			? $tStore("sourceCapture.regenerateDraftBtn")
			: $tStore("sourceCapture.generateBtn"),
	);

	function executeGenerate(opts?: PendingGenerateOptions): void {
		overwriteConfirm.reset();
		pendingGenerate = null;
		if (opts?.clearPreviewTemplate) {
			onPreviewTemplateChange?.(null);
		}
		onBeforeGenerate?.();
		const runOpts =
			opts?.freeLimitOnly || opts?.readyOnly
				? {
						...(opts.freeLimitOnly ? { freeLimitOnly: true } : {}),
						...(opts.readyOnly ? { readyOnly: true } : {}),
					}
				: undefined;
		void controller.generateDraft(runOpts);
	}

	function requestGenerate(opts?: PendingGenerateOptions): void {
		if (!hasUnsavedDraft) {
			executeGenerate(opts);
			return;
		}
		pendingGenerate = opts ?? {};
		overwriteConfirm.arm();
	}

	function confirmOverwriteGenerate(): void {
		executeGenerate(pendingGenerate ?? undefined);
	}

	function cancelOverwriteConfirm(): void {
		overwriteConfirm.reset();
		pendingGenerate = null;
	}

	// 미저장 초안이 사라지거나(저장·초기화) 실행이 시작되면 덮어쓰기 확인 상태를 자동 해제합니다.
	$effect(() => {
		if (overwriteConfirm.confirming && (!hasUnsavedDraft || isBusy || state.sources.length === 0)) {
			overwriteConfirm.reset();
			pendingGenerate = null;
		}
	});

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
	{:else if overwriteConfirm.confirming}
		<div class="lumina-capture-overwrite-confirm" role="alert">
			<span class="lumina-capture-overwrite-confirm__prompt">
				{$tStore("sourceCapture.confirmOverwriteDraftPrompt")}
			</span>
			<div class="lumina-capture-overwrite-confirm__actions">
				<button
					type="button"
					class="lumina-capture-btn-sm mod-warning lumina-capture-overwrite-confirm__ok"
					disabled={isBusy}
					onclick={confirmOverwriteGenerate}
				>
					{$tStore("sourceCapture.confirmOverwriteDraftBtn")}
				</button>
				<button
					type="button"
					class="lumina-capture-btn-sm lumina-capture-overwrite-confirm__cancel"
					onclick={cancelOverwriteConfirm}
				>
					{$tStore("common.cancel")}
				</button>
			</div>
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
						requestGenerate({
							freeLimitOnly: true,
							readyOnly: true,
							clearPreviewTemplate: true,
						});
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
						requestGenerate({ readyOnly: true });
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
					requestGenerate();
				}}
			>
				{isLockedProPreview ? `${primaryGenerateLabel} 🔒` : primaryGenerateLabel}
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
		cursor: pointer;
	}

	.lumina-capture-generate-btn:disabled {
		cursor: not-allowed;
	}

	.lumina-capture-overwrite-confirm {
		display: flex;
		align-items: center;
		justify-content: space-between;
		flex-wrap: wrap;
		width: 100%;
		gap: 8px;
		padding: 6px 10px;
		border-radius: 6px;
		border: 1px solid color-mix(in srgb, var(--text-warning) 45%, transparent);
		background: color-mix(in srgb, var(--text-warning) 10%, var(--background-secondary));
	}

	.lumina-capture-overwrite-confirm__prompt {
		font-size: 0.8em;
		color: var(--text-warning);
		font-weight: 500;
	}

	.lumina-capture-overwrite-confirm__actions {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		margin-left: auto;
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

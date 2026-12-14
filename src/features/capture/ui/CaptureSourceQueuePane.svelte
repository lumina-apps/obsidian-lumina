<script lang="ts">
	import type LuminaPlugin from "../../../main";
	import { captureStore } from "../../../core/store/captureStore";
	import { hasProFeature } from "../../../core/store/entitlementStore";
	import { tStore } from "../../../shared/locales/index";
	import type { CaptureBatchMode } from "../../../shared/types/capture.types";
	import type { CaptureController } from "../captureController";
	import CaptureSourceInputBar from "./CaptureSourceInputBar.svelte";
	import CaptureSourceItemCard from "./CaptureSourceItemCard.svelte";

	let {
		plugin,
		controller,
		isBusy,
		isMobile,
		resetToken,
		focusedSourceId = null,
		focusRequestToken = 0,
		onOpenVaultPdfPicker,
		onClose,
	}: {
		plugin: LuminaPlugin;
		controller: CaptureController;
		isBusy: boolean;
		isMobile: boolean;
		resetToken: number;
		focusedSourceId?: string | null;
		focusRequestToken?: number;
		onOpenVaultPdfPicker: () => void;
		onClose?: () => void;
	} = $props();

	const state = $derived($captureStore);
	const isPro = hasProFeature("source-capture");

	// 볼트에서 기존 노트가 삭제·이름변경되면 중복 배지 경로를 즉시 동기화
	$effect(() => {
		const vault = plugin.app?.vault;
		if (!vault || typeof vault.on !== "function" || typeof vault.offref !== "function") {
			return;
		}
		const handleDelete = (file: { path: string }) => {
			captureStore.update((prev) => {
				if (!prev.sources.some((s) => s.metadata.existingNotePath === file.path)) {
					return prev;
				}
				return {
					...prev,
					sources: prev.sources.map((s) =>
						s.metadata.existingNotePath === file.path
							? { ...s, metadata: { ...s.metadata, existingNotePath: undefined } }
							: s,
					),
				};
			});
		};
		const handleRename = (file: { path: string }, oldPath: string) => {
			captureStore.update((prev) => {
				if (!prev.sources.some((s) => s.metadata.existingNotePath === oldPath)) {
					return prev;
				}
				return {
					...prev,
					sources: prev.sources.map((s) =>
						s.metadata.existingNotePath === oldPath
							? { ...s, metadata: { ...s.metadata, existingNotePath: file.path } }
							: s,
					),
				};
			});
		};
		const refs = [vault.on("delete", handleDelete), vault.on("rename", handleRename)];
		return () => {
			for (const ref of refs) {
				vault.offref(ref);
			}
		};
	});

	function handleBatchModeChange(nextMode: CaptureBatchMode): void {
		if (isBusy) return;
		controller.setBatchMode(nextMode);
	}
</script>

<div class="lumina-capture-queue-pane" class:is-mobile={isMobile}>
	<CaptureSourceInputBar
		{plugin}
		{controller}
		{isBusy}
		{isMobile}
		{resetToken}
		showQuickConnect={state.sources.length === 0 && !state.draft && !state.isLoadingPlaylist}
		{onOpenVaultPdfPicker}
	/>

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
					<div class="lumina-capture-batch-toggle" role="radiogroup">
						<button
							type="button"
							role="radio"
							aria-checked={state.batchMode === "synthesize"}
							class="lumina-capture-tab-btn"
							class:is-active={state.batchMode === "synthesize"}
							disabled={isBusy}
							onclick={() => handleBatchModeChange("synthesize")}
						>
							{$tStore("sourceCapture.batchMode.synthesize")}
						</button>
						<button
							type="button"
							role="radio"
							aria-checked={state.batchMode === "batch"}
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
					<CaptureSourceItemCard
						{plugin}
						{controller}
						{item}
						index={idx}
						totalSources={state.sources.length}
						isPro={$isPro}
						{isBusy}
						{isMobile}
						{resetToken}
						isFocused={focusedSourceId === item.id}
						{focusRequestToken}
						{onClose}
					/>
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

	.lumina-capture-queue__head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		flex-wrap: wrap;
		gap: 8px;
		margin-bottom: 4px;
	}

	/* 다중 소스 출력 방식 세그먼트 토글 (액션 버튼과 시각적으로 구분) */
	.lumina-capture-batch-toggle {
		display: inline-flex;
		align-items: center;
		padding: 2px;
		gap: 2px;
		border-radius: 6px;
		background: var(--background-secondary);
		border: 1px solid var(--background-modifier-border);
	}

	.lumina-capture-batch-toggle .lumina-capture-tab-btn {
		height: auto;
		padding: 3px 9px;
		border: none;
		border-radius: 4px;
		background: transparent;
		box-shadow: none;
		color: var(--text-muted);
		font-size: 0.78em;
		font-weight: 500;
		line-height: 1.3;
		white-space: nowrap;
		cursor: pointer;
		transition:
			background 0.15s ease,
			color 0.15s ease,
			box-shadow 0.15s ease;
	}

	.lumina-capture-batch-toggle .lumina-capture-tab-btn:hover:not(:disabled):not(.is-active) {
		color: var(--text-normal);
		background: var(--background-modifier-hover);
	}

	.lumina-capture-batch-toggle .lumina-capture-tab-btn.is-active {
		background: var(--background-primary);
		color: var(--text-normal);
		font-weight: 600;
		box-shadow: 0 1px 2px rgba(0, 0, 0, 0.12);
	}

	.lumina-capture-batch-toggle .lumina-capture-tab-btn:disabled {
		opacity: 0.55;
		cursor: not-allowed;
	}

	.lumina-capture-queue-pane.is-mobile .lumina-capture-batch-toggle .lumina-capture-tab-btn {
		padding: 5px 10px;
	}

	.lumina-capture-section-label {
		font-size: 0.8em;
		font-weight: 600;
		color: var(--text-muted);
	}

	/* 대기열 자체 스크롤 대신 상위 컬럼/패널의 단일 스크롤을 사용해 남은 세로 공간을 모두 활용 */
	.lumina-capture-queue-list {
		display: flex;
		flex-direction: column;
		gap: 6px;
	}
</style>

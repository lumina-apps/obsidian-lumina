<script lang="ts">
	import { Platform } from "obsidian";
	import type LuminaPlugin from "../../../main";
	import { captureStore } from "../../../core/store/captureStore";
	import { hasProFeature } from "../../../core/store/entitlementStore";
	import { tStore } from "../../../shared/locales/index";
	import { icon } from "../../../shared/utils/iconAction";
	import { openProUpgradeModal } from "../../../shared/utils/proUpgradeModal";
	import type { CaptureController } from "../captureController";
	import CaptureDraftReviewPane from "./CaptureDraftReviewPane.svelte";
	import CaptureOptionsBar from "./CaptureOptionsBar.svelte";
	import CaptureSourceQueuePane from "./CaptureSourceQueuePane.svelte";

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

	let mobileStudioTab = $state<"sources" | "options" | "preview">("sources");
	let resetToken = $state(0);

	const isGenerating = $derived(
		state.phase === "extracting" ||
			state.phase === "linking" ||
			state.phase === "generating",
	);

	const isSaving = $derived(state.phase === "saving");

	const isBusy = $derived(isGenerating || isSaving);

	const hasActiveSession = $derived(
		state.sources.length > 0 || state.draft !== null || state.lastSaved !== null,
	);

	function handleResetSession(): void {
		controller.resetSession();
		resetToken += 1;
		if (mode === "studio" && isMobile) {
			mobileStudioTab = "sources";
		}
	}

	function handleBeforeGenerate(): void {
		if (mode === "studio" && isMobile) {
			mobileStudioTab = "preview";
		}
	}

	$effect(() => {
		void $isPro;
		void isBusy;
		controller.refreshFreeLockFlags();
	});

	$effect(() => {
		if (mode === "studio" && state.outputMode === "cursor-insert") {
			captureStore.update((prev) => ({ ...prev, outputMode: "new-note" }));
		}
	});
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
			<div class:is-mobile-hidden={mode === "studio" && isMobile && mobileStudioTab !== "sources"}>
				<CaptureSourceQueuePane
					{plugin}
					{controller}
					{isBusy}
					{isMobile}
					{resetToken}
					{onOpenVaultPdfPicker}
					{onClose}
				/>
			</div>

			<CaptureOptionsBar
				{plugin}
				{controller}
				{mode}
				{isMobile}
				showOptions={mode !== "studio" || !isMobile || mobileStudioTab === "options"}
				showRunBar={mode !== "studio" || !isMobile || mobileStudioTab !== "preview" || isGenerating}
				{isGenerating}
				{isBusy}
				{onPickCustomTemplate}
				onBeforeGenerate={handleBeforeGenerate}
			/>

			{#if state.errorMessage}
				<div class="lumina-capture-error-banner">{state.errorMessage}</div>
			{/if}
		</div>

		<!-- 우측(또는 하단) 컬럼: 스트리밍 + 검수 & 저장 -->
		<div
			class="lumina-capture-right-col"
			class:is-mobile-hidden={mode === "studio" && isMobile && mobileStudioTab !== "preview"}
		>
			<CaptureDraftReviewPane
				{plugin}
				{controller}
				{mode}
				{isMobile}
				{isGenerating}
				{isSaving}
				{resetToken}
				{onPickMocNote}
				{onClose}
			/>
		</div>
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

	.is-mobile-hidden {
		display: none;
	}

	/* 하위 Capture 패널들에서 공통 사용하는 유틸리티 클래스 */
	.lumina-capture-panel :global(.lumina-capture-btn-sm) {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		padding: 4px 10px;
		font-size: 0.84em;
	}

	.lumina-capture-panel :global(.lumina-capture-btn-icon) {
		display: inline-flex;
		align-items: center;
	}

	.lumina-capture-panel :global(.lumina-capture-tab-btn) {
		padding: 4px 10px;
		font-size: 0.82em;
	}

	.lumina-capture-panel :global(.lumina-capture-tab-btn.is-active) {
		background: var(--interactive-accent);
		color: var(--text-on-accent);
	}

	.lumina-capture-panel :global(.lumina-capture-tab-btn.is-saved:not(.is-active)) {
		border-color: var(--text-success, var(--interactive-accent));
		color: var(--text-success, var(--interactive-accent));
	}

	.lumina-capture-panel :global(.lumina-capture-remove-btn) {
		background: transparent;
		border: none;
		padding: 2px;
		cursor: pointer;
		color: var(--text-muted);
		display: inline-flex;
		box-shadow: none;
	}

	.lumina-capture-panel :global(.lumina-capture-progress-row) {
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

	.lumina-capture-panel :global(.lumina-capture-progress-with-spinner) {
		display: inline-flex;
		align-items: center;
		gap: 6px;
	}

	.lumina-capture-panel :global(.lumina-capture-spinner) {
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

	.lumina-capture-panel :global(.lumina-capture-error-banner) {
		padding: 8px 10px;
		border-radius: 6px;
		border: 1px solid var(--text-error);
		color: var(--text-error);
		font-size: 0.85em;
	}

	.lumina-capture-panel :global(.lumina-capture-large-warn),
	.lumina-capture-panel :global(.lumina-capture-truncated-warn) {
		padding: 6px 10px;
		border-radius: 6px;
		font-size: 0.8em;
		line-height: 1.4;
		color: var(--text-warning);
		border: 1px solid color-mix(in srgb, var(--text-warning) 45%, transparent);
		background: color-mix(in srgb, var(--text-warning) 10%, transparent);
	}
</style>

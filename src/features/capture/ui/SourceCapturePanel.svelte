<script lang="ts">
	import { Platform } from "obsidian";
	import { onMount } from "svelte";
	import type LuminaPlugin from "../../../main";
	import { captureStore } from "../../../core/store/captureStore";
	import { sessionModelId, sessionProviderId } from "../../../core/store/chatStore";
	import { hasProFeature } from "../../../core/store/entitlementStore";
	import { settingsStore } from "../../../core/store/settingsStore";
	import { tStore } from "../../../shared/locales/index";
	import { icon } from "../../../shared/utils/iconAction";
	import { openSettingsTab } from "../../../shared/utils/openSettingsTab";
	import type {
		CaptureRunPhase,
		CaptureTemplateId,
	} from "../../../shared/types/capture.types";
	import type { CaptureController } from "../captureController";
	import {
		getResolvedCaptureLlmInfo,
		resolveSourceCapturePreferences,
	} from "../capturePreferences";
	import { CAPTURE_TEMPLATES } from "../templates/captureTemplates";
	import CaptureDraftReviewPane from "./CaptureDraftReviewPane.svelte";
	import CaptureOptionsBar from "./CaptureOptionsBar.svelte";
	import CaptureSourceQueuePane from "./CaptureSourceQueuePane.svelte";

	let {
		plugin,
		controller,
		onOpenVaultPdfPicker,
		onPickCustomTemplate,
		onPickMocNote,
	}: {
		plugin: LuminaPlugin;
		controller: CaptureController;
		onOpenVaultPdfPicker: () => void;
		onPickCustomTemplate?: () => void;
		onPickMocNote?: () => void;
	} = $props();

	const state = $derived($captureStore);
	const isPro = hasProFeature("source-capture");
	const liveSettings = $derived($settingsStore ?? plugin.settings);
	const capturePrefs = $derived(resolveSourceCapturePreferences(liveSettings));
	const isMobile = typeof Platform !== "undefined" && Boolean(Platform?.isMobile);
	const isPhone = typeof Platform !== "undefined" && Boolean(Platform?.isPhone);

	let panelEl = $state<HTMLDivElement | null>(null);
	// 태블릿은 데스크톱과 동일한 좌우 2열 Studio를 기본으로 쓰고, 폰·좁은 분할창(<= 720px)에서만 3탭 모드로 전환
	let containerWidth = $state(isPhone ? 0 : 960);
	const isCompactMobile = $derived(isMobile && (isPhone || containerWidth <= 720));

	let mobileStudioTab = $state<"sources" | "options" | "preview">("sources");
	let resetToken = $state(0);
	let focusedSourceId = $state<string | null>(null);
	let focusRequestToken = $state(0);
	let confirmingReset = $state(false);
	let previewTemplateId = $state<CaptureTemplateId | null>(null);
	let preRunUnresolvedIds = new Set<string>();
	let prevPhase: CaptureRunPhase = "idle";

	const displayedTemplateId = $derived(previewTemplateId ?? state.templateId);
	const selectedTemplate = $derived(
		CAPTURE_TEMPLATES.find((tpl) => tpl.id === displayedTemplateId) ?? CAPTURE_TEMPLATES[1],
	);
	const usesLlm = $derived(selectedTemplate.usesLlm);
	const resolvedLlmInfo = $derived.by(() => {
		const activeSettings = liveSettings;
		void $sessionProviderId;
		void $sessionModelId;
		return getResolvedCaptureLlmInfo(
			{ ...plugin, settings: activeSettings } as LuminaPlugin,
			capturePrefs,
		);
	});

	/** Source-to-Note 워크플로우 설정 아코디언으로 이동합니다. */
	function openCaptureSettings(): void {
		plugin.settingTab?.navigateTo?.("workflows", ".lumina-capture-accordion");
		openSettingsTab(plugin.app, plugin.manifest?.id ?? "lumina");
	}

	/** LLM 연결 설정 탭으로 이동합니다. */
	function openConnectionsSettings(): void {
		plugin.settingTab?.navigateTo?.("connections");
		openSettingsTab(plugin.app, plugin.manifest?.id ?? "lumina");
	}

	onMount(() => {
		if (
			!isMobile ||
			isPhone ||
			!panelEl ||
			typeof ResizeObserver === "undefined"
		) {
			return;
		}
		if (panelEl.clientWidth > 0) {
			containerWidth = panelEl.clientWidth;
		}
		const resizeObserver = new ResizeObserver((entries) => {
			const nextWidth = entries[0]?.contentRect.width;
			if (typeof nextWidth === "number" && nextWidth > 0) {
				containerWidth = nextWidth;
			}
		});
		resizeObserver.observe(panelEl);
		return () => {
			resizeObserver.disconnect();
		};
	});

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

	/** 미저장 초안·저장 후 재편집·수동 붙여넣기 본문이 있으면 실수 초기화 방지를 위해 1회 확인 */
	const needsResetConfirm = $derived.by(() => {
		const hasUnsavedDraft =
			state.batchDrafts.length > 1
				? state.batchDrafts.some((d) => !d.savedRecord)
				: state.draft !== null && !state.lastSaved;
		const hasEditsAfterSave = Boolean(
			state.lastSaved &&
				state.draft &&
				((state.lastSaved.savedTitle !== undefined &&
					state.draft.title !== state.lastSaved.savedTitle) ||
					(state.lastSaved.savedFullMarkdown !== undefined &&
						state.draft.fullMarkdown !== state.lastSaved.savedFullMarkdown)),
		);
		// 초안 생성·저장 전 단계에서 수동 붙여넣기/설명란 텍스트가 남아 있는 경우만 확인
		const hasManualFallbackText =
			state.draft === null &&
			state.sources.some(
				(s) => Boolean(s.metadata.fallbackReason) && Boolean(s.manualText?.trim()),
			);
		return hasUnsavedDraft || hasEditsAfterSave || hasManualFallbackText;
	});

	function performResetSession(): void {
		confirmingReset = false;
		previewTemplateId = null;
		controller.resetSession();
		resetToken += 1;
		focusedSourceId = null;
		if (isCompactMobile) {
			mobileStudioTab = "sources";
		}
	}

	function handleResetClick(): void {
		if (needsResetConfirm) {
			confirmingReset = true;
			return;
		}
		performResetSession();
	}

	$effect(() => {
		if (!confirmingReset) return;
		if (!needsResetConfirm || isBusy) {
			confirmingReset = false;
			return;
		}
		const timer = window.setTimeout(() => {
			confirmingReset = false;
		}, 5000);
		return () => {
			window.clearTimeout(timer);
		};
	});

	function handleBeforeGenerate(): void {
		preRunUnresolvedIds = new Set(
			state.sources
				.filter((s) => s.status === "error" || s.status === "needs-manual-input")
				.map((s) => s.id),
		);
		if (isCompactMobile) {
			mobileStudioTab = "preview";
		}
	}

	function handleFocusUnresolvedSource(sourceId: string): void {
		if (isCompactMobile) {
			mobileStudioTab = "sources";
		}
		focusedSourceId = sourceId;
		focusRequestToken += 1;
	}

	// 컴팩트 모바일 Studio에서는 생성 시작 시 preview 탭으로 이동하므로, 추출 실패로 idle/review로 복귀하면 실패한 소스 카드로 되돌린다.
	$effect(() => {
		const currentPhase = state.phase;
		const leftExtracting = prevPhase === "extracting" && currentPhase !== "extracting";
		prevPhase = currentPhase;

		if (
			!isCompactMobile ||
			!leftExtracting ||
			currentPhase === "generating" ||
			currentPhase === "linking" ||
			currentPhase === "error"
		) {
			return;
		}

		const newlyFailed = state.sources.find(
			(s) =>
				!s.lockedByFreeTier &&
				(s.status === "error" || s.status === "needs-manual-input") &&
				!preRunUnresolvedIds.has(s.id),
		);
		if (newlyFailed) {
			handleFocusUnresolvedSource(newlyFailed.id);
		}
	});

	$effect(() => {
		void $isPro;
		void isBusy;
		controller.refreshFreeLockFlags();
	});

	// 무료 사용자가 Pro 템플릿을 미리보기하던 중 Pro로 전환되면 실제 선택으로 승격
	$effect(() => {
		if ($isPro && previewTemplateId !== null) {
			const nextTpl = previewTemplateId;
			previewTemplateId = null;
			captureStore.update((prev) => ({
				...prev,
				templateId: nextTpl,
			}));
		}
	});
</script>

<div
	bind:this={panelEl}
	class="lumina-capture-panel is-studio"
	class:is-mobile={isMobile}
	class:is-compact-mobile={isCompactMobile}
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
				{#if confirmingReset}
					<div class="lumina-capture-reset-confirm" role="alert">
						<span class="lumina-capture-reset-confirm__prompt">
							{$tStore("sourceCapture.confirmResetPrompt")}
						</span>
						<button
							type="button"
							class="lumina-capture-btn-sm mod-warning lumina-capture-reset-confirm__ok"
							disabled={isBusy}
							onclick={performResetSession}
						>
							{$tStore("sourceCapture.confirmResetBtn")}
						</button>
						<button
							type="button"
							class="lumina-capture-btn-sm lumina-capture-reset-confirm__cancel"
							onclick={() => (confirmingReset = false)}
						>
							{$tStore("common.cancel")}
						</button>
					</div>
				{:else}
					<button
						type="button"
						class="lumina-capture-btn-sm lumina-capture-new-btn"
						disabled={isBusy}
						onclick={handleResetClick}
					>
						<span class="lumina-capture-btn-icon" use:icon={"rotate-ccw"}></span>
						<span>{$tStore("sourceCapture.newCaptureBtn")}</span>
					</button>
				{/if}
			{/if}

			<div class="lumina-capture-llm-actions">
				{#if !usesLlm}
					<span
						class="lumina-capture-model-chip is-no-llm"
						title={$tStore("sourceCapture.modelNoLlm")}
					>
						<span class="lumina-capture-model-chip__text">
							{$tStore("sourceCapture.modelNoLlm")}
						</span>
					</span>
				{:else if resolvedLlmInfo}
					<span
						class="lumina-capture-model-chip"
						title={`${$tStore("common.model")}: ${resolvedLlmInfo.providerName} · ${resolvedLlmInfo.modelId}`}
					>
						<span
							class="lumina-capture-model-chip__icon"
							use:icon={"sparkles"}
							aria-hidden="true"
						></span>
						<span class="lumina-capture-model-chip__text">{resolvedLlmInfo.modelId}</span>
					</span>
				{/if}
				<button
					type="button"
					class="lumina-capture-settings-btn"
					title={$tStore("common.openSettings")}
					aria-label={$tStore("common.openSettings")}
					onclick={openCaptureSettings}
				>
					<span
						class="lumina-capture-settings-btn__icon"
						use:icon={"settings"}
						aria-hidden="true"
					></span>
				</button>
			</div>
		</div>
	</div>

	{#if usesLlm && resolvedLlmInfo === null}
		<div class="lumina-capture-model-warning" role="alert">
			<span
				class="lumina-capture-model-warning__icon"
				use:icon={"alert-triangle"}
				aria-hidden="true"
			></span>
			<span class="lumina-capture-model-warning__msg">
				{$tStore("sourceCapture.errors.noLlmProvider")}
			</span>
			<button
				type="button"
				class="lumina-capture-model-warning__btn"
				onclick={openConnectionsSettings}
			>
				{$tStore("common.openSettings")}
			</button>
		</div>
	{/if}

	{#if isCompactMobile}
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
				{$tStore("common.preview")}
			</button>
		</div>
	{/if}

	<div class="lumina-capture-layout" class:is-studio-grid={!isCompactMobile}>
		<!-- 좌측(또는 단일) 컬럼: 소스 입력 + 옵션 + 실행 -->
		<div class="lumina-capture-left-col">
			<div class:is-mobile-hidden={isCompactMobile && mobileStudioTab !== "sources"}>
				<CaptureSourceQueuePane
					{plugin}
					{controller}
					{isBusy}
					{isMobile}
					{resetToken}
					{focusedSourceId}
					{focusRequestToken}
					{onOpenVaultPdfPicker}
				/>
			</div>

			<CaptureOptionsBar
				{plugin}
				{controller}
				{isMobile}
				isCompactLayout={isCompactMobile}
				showOptions={!isCompactMobile || mobileStudioTab === "options"}
				showRunBar={!isCompactMobile || mobileStudioTab !== "preview" || isGenerating}
				{isGenerating}
				{isBusy}
				{previewTemplateId}
				onPreviewTemplateChange={(id) => (previewTemplateId = id)}
				{onPickCustomTemplate}
				onBeforeGenerate={handleBeforeGenerate}
				onFocusUnresolvedSource={handleFocusUnresolvedSource}
			/>

			{#if state.errorMessage}
				<div class="lumina-capture-error-banner">{state.errorMessage}</div>
			{/if}
		</div>

		<!-- 우측(또는 하단) 컬럼: 스트리밍 + 검수 & 저장 -->
		<div
			class="lumina-capture-right-col"
			class:is-mobile-hidden={isCompactMobile && mobileStudioTab !== "preview"}
		>
			<CaptureDraftReviewPane
				{plugin}
				{controller}
				{isMobile}
				isCompactLayout={isCompactMobile}
				{isGenerating}
				{isSaving}
				{resetToken}
				{previewTemplateId}
				onClearPreviewTemplate={() => (previewTemplateId = null)}
				{onPickCustomTemplate}
				{onPickMocNote}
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

	.lumina-capture-panel.is-studio:not(.is-compact-mobile) {
		overflow: hidden;
		container-type: inline-size;
		container-name: capture-studio;
	}

	.lumina-capture-header {
		display: flex;
		align-items: flex-start;
		justify-content: space-between;
		flex-wrap: wrap;
		gap: 10px;
	}

	.lumina-capture-header__title-wrap {
		display: flex;
		align-items: flex-start;
		gap: 10px;
		min-width: 0;
		flex: 1 1 180px;
	}

	.lumina-capture-header__actions {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 8px;
		flex-shrink: 0;
		max-width: 100%;
	}

	.lumina-capture-llm-actions {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		max-width: 100%;
		flex-shrink: 0;
	}

	.lumina-capture-model-chip {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		max-width: 220px;
		padding: 3px 8px;
		border-radius: 999px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-secondary);
		color: var(--text-muted);
		font-size: 0.78em;
		font-family: var(--font-monospace);
	}

	.lumina-capture-model-chip.is-no-llm {
		font-family: inherit;
	}

	.lumina-capture-model-chip__icon,
	.lumina-capture-settings-btn__icon {
		display: inline-flex;
		align-items: center;
		flex-shrink: 0;
	}

	.lumina-capture-model-chip__icon :global(svg) {
		width: 12px;
		height: 12px;
		color: var(--text-accent);
	}

	.lumina-capture-model-chip__text {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	button.lumina-capture-settings-btn {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 28px;
		height: 28px;
		padding: 0;
		border-radius: 6px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-secondary);
		color: var(--text-muted);
		box-shadow: none;
		cursor: pointer;
	}

	button.lumina-capture-settings-btn:hover {
		color: var(--text-normal);
		background: var(--background-modifier-hover);
		box-shadow: none;
	}

	.lumina-capture-settings-btn__icon :global(svg) {
		width: 14px;
		height: 14px;
	}

	.lumina-capture-model-warning {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 8px;
		padding: 8px 12px;
		border-radius: 8px;
		border: 1px solid color-mix(in srgb, var(--text-warning) 45%, transparent);
		background: color-mix(in srgb, var(--text-warning) 10%, var(--background-secondary));
		font-size: 0.83em;
		flex-shrink: 0;
	}

	.lumina-capture-model-warning__icon {
		display: inline-flex;
		align-items: center;
		flex-shrink: 0;
		color: var(--text-warning);
	}

	.lumina-capture-model-warning__icon :global(svg) {
		width: 15px;
		height: 15px;
	}

	.lumina-capture-model-warning__msg {
		flex: 1 1 200px;
		color: var(--text-normal);
	}

	button.lumina-capture-model-warning__btn {
		flex-shrink: 0;
		cursor: pointer;
	}

	.lumina-capture-reset-confirm {
		display: inline-flex;
		align-items: center;
		flex-wrap: wrap;
		max-width: 100%;
		gap: 6px;
		padding: 2px 6px;
		border-radius: 6px;
		border: 1px solid color-mix(in srgb, var(--text-warning) 45%, transparent);
		background: color-mix(in srgb, var(--text-warning) 10%, var(--background-secondary));
	}

	.lumina-capture-reset-confirm__prompt {
		font-size: 0.78em;
		color: var(--text-warning);
		font-weight: 500;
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
		grid-template-columns: minmax(280px, 380px) minmax(320px, 1fr);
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

	/* 탭 가로폭이 좁아지면 우측 미리보기가 잘리지 않도록 세로 1열 스택으로 자연스럽게 전환 */
	@container capture-studio (max-width: 720px) {
		.lumina-capture-layout.is-studio-grid {
			display: flex;
			flex-direction: column;
			gap: 14px;
			overflow-y: auto;
		}

		.lumina-capture-layout.is-studio-grid > .lumina-capture-left-col,
		.lumina-capture-layout.is-studio-grid > .lumina-capture-right-col {
			height: auto;
			overflow-y: visible;
			flex-shrink: 0;
			padding-right: 0;
		}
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

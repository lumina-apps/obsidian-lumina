<script lang="ts">
	import { Platform } from "obsidian";
	import { onMount } from "svelte";
	import type LuminaPlugin from "../../../main";
	import { sessionModelId, sessionProviderId } from "../../../core/store/chatStore";
	import { patchResearchState, researchStore } from "../../../core/store/researchStore";
	import { settingsStore } from "../../../core/store/settingsStore";
	import { tStore } from "../../../shared/locales/index";
	import { icon } from "../../../shared/utils/iconAction";
	import { openSettingsTab } from "../../../shared/utils/openSettingsTab";
	import type { ResearchController } from "../researchController";
	import {
		getResolvedResearchLlmInfo,
		resolveDeepResearchPreferences,
	} from "../researchPreferences";
	import ResearchErrorPane from "./ResearchErrorPane.svelte";
	import ResearchEvidencePane from "./ResearchEvidencePane.svelte";
	import ResearchModelHeaderActions from "./ResearchModelHeaderActions.svelte";
	import ResearchPlanPane from "./ResearchPlanPane.svelte";
	import ResearchProgressPane from "./ResearchProgressPane.svelte";
	import ResearchReportPane from "./ResearchReportPane.svelte";
	import ResearchSaveBar from "./ResearchSaveBar.svelte";
	import ResearchStartPane from "./ResearchStartPane.svelte";

	let {
		plugin,
		controller,
		onPickFolder,
		onPickMocNote,
		onOpenWebSettings,
		onOpenRagSettings,
		onOpenResearchSettings,
		onOpenConnectionsSettings,
		onPickCustomTemplate,
	}: {
		plugin: LuminaPlugin;
		controller: ResearchController;
		onPickFolder: () => void;
		onPickMocNote: () => void;
		onOpenWebSettings: () => void;
		onOpenRagSettings?: () => void;
		onOpenResearchSettings?: () => void;
		onOpenConnectionsSettings?: () => void;
		onPickCustomTemplate?: () => void;
	} = $props();

	const state = $derived($researchStore);
	const liveSettings = $derived($settingsStore ?? plugin.settings);
	const researchPrefs = $derived(resolveDeepResearchPreferences(liveSettings));
	const resolvedLlmInfo = $derived.by(() => {
		const activeSettings = liveSettings;
		void $sessionProviderId;
		void $sessionModelId;
		return getResolvedResearchLlmInfo(
			{ ...plugin, settings: activeSettings } as LuminaPlugin,
			researchPrefs,
		);
	});

	/** 딥리서치 워크플로우 설정 아코디언으로 이동합니다. */
	function openResearchSettings(): void {
		if (onOpenResearchSettings) {
			onOpenResearchSettings();
			return;
		}
		plugin.settingTab?.navigateTo?.("workflows", ".lumina-research-accordion");
		openSettingsTab(plugin.app, plugin.manifest?.id ?? "lumina");
	}

	/** LLM 연결 설정 탭으로 이동합니다. */
	function openConnectionsSettings(): void {
		if (onOpenConnectionsSettings) {
			onOpenConnectionsSettings();
			return;
		}
		plugin.settingTab?.navigateTo?.("connections");
		openSettingsTab(plugin.app, plugin.manifest?.id ?? "lumina");
	}
	const isMobile = typeof Platform !== "undefined" && Boolean(Platform?.isMobile);
	const isPhone = typeof Platform !== "undefined" && Boolean(Platform?.isPhone);

	let panelEl = $state<HTMLDivElement | null>(null);
	let containerWidth = $state(isPhone ? 0 : 960);
	const isCompact = $derived(isPhone || containerWidth <= 720);
	let mobileTab = $state<"report" | "sources" | "save">("report");
	let confirmingReset = $state(false);
	let prevSessionId: string | null = null;
	let prevPhase: typeof state.phase | null = null;

	// 컴팩트 모드에서 인용/위키링크 클릭으로 근거가 강조되면 출처 탭으로 자동 전환
	$effect(() => {
		if (isCompact && state.highlightedEvidenceId) {
			mobileTab = "sources";
		}
	});

	// 세션 교체 또는 준비 단계에서 실행/검토 단계로 진입할 때만 모바일 탭을 report로 초기화
	$effect(() => {
		const sessionId = state.sessionId;
		const phase = state.phase;
		const sessionChanged = prevSessionId !== null && sessionId !== prevSessionId;
		const enteredFromSetup =
			(prevPhase === "idle" || prevPhase === "planning" || prevPhase === "plan-review") &&
			phase !== "idle" &&
			phase !== "planning" &&
			phase !== "plan-review";
		if (sessionChanged || enteredFromSetup || (!isReviewing && mobileTab === "save")) {
			mobileTab = "report";
		}
		prevSessionId = sessionId;
		prevPhase = phase;
	});

	onMount(() => {
		if (!panelEl || typeof ResizeObserver === "undefined") return;
		if (panelEl.clientWidth > 0) containerWidth = panelEl.clientWidth;
		const observer = new ResizeObserver((entries) => {
			const w = entries[0]?.contentRect.width;
			if (typeof w === "number" && w > 0) containerWidth = w;
		});
		observer.observe(panelEl);
		return () => observer.disconnect();
	});

	const isRunning = $derived(
		state.phase === "collecting" ||
			state.phase === "gap-analyzing" ||
			state.phase === "synthesizing" ||
			state.phase === "verifying",
	);
	const isReviewing = $derived(state.phase === "review" || state.phase === "saving");
	/** 결과 검토·저장·오류 단계에서만 새 리서치 버튼 표시 (이전 단계는 취소·뒤로 버튼으로 제어) */
	const showNewResearchButton = $derived(isReviewing || state.phase === "error");
	const hasUnsavedWork = $derived(Boolean(state.draft && (!state.lastSaved || state.isDraftDirty)));
	/** 중앙 복구 카드가 현재 화면에 보이는 경우 상단 중복 오류 배너를 숨겨 원인 유실을 방지 */
	const showErrorRecoveryPane = $derived(
		state.phase === "error" && !state.draft && (!isCompact || mobileTab === "report"),
	);

	$effect(() => {
		if (!showNewResearchButton || !hasUnsavedWork) {
			confirmingReset = false;
		}
	});

	function handleNewResearch() {
		if (hasUnsavedWork && !confirmingReset) {
			confirmingReset = true;
			return;
		}
		confirmingReset = false;
		controller.resetSession();
	}
</script>

<div class="lumina-research-panel" class:is-mobile={isMobile} bind:this={panelEl}>
	{#if showNewResearchButton}
		<div class="lumina-research-header">
			<div class="lumina-research-title">
				<span use:icon={"lumina-deep-research"}></span>
				<span>{$tStore("deepResearch.studioTitle")}</span>
			</div>
			<div class="lumina-header-actions">
				<ResearchModelHeaderActions
					{resolvedLlmInfo}
					onOpenSettings={openResearchSettings}
				/>
				<button
					type="button"
					class="lumina-new-research-btn"
					class:is-confirming={confirmingReset}
					onclick={handleNewResearch}
				>
					<span class="lumina-new-research-icon" use:icon={confirmingReset ? "rotate-ccw" : "plus"}></span>
					<span>{confirmingReset ? $tStore("deepResearch.confirmResetBtn") : $tStore("deepResearch.newResearchBtn")}</span>
				</button>
			</div>
		</div>
	{/if}

	{#if state.errorMessage && !showErrorRecoveryPane}
		<div class="lumina-research-error">
			<span>{state.errorMessage}</span>
			<button type="button" onclick={() => patchResearchState({ errorMessage: null })}>×</button>
		</div>
	{/if}

	<div class="lumina-research-body">
		{#if state.phase === "idle" || state.phase === "planning"}
			<div class="lumina-stage-scroll">
				<ResearchStartPane
					{plugin}
					{controller}
					{resolvedLlmInfo}
					{onPickFolder}
					{onOpenWebSettings}
					{onOpenRagSettings}
					onOpenResearchSettings={openResearchSettings}
					onOpenConnectionsSettings={openConnectionsSettings}
					{onPickCustomTemplate}
				/>
			</div>
		{:else if state.phase === "plan-review"}
			<div class="lumina-stage-scroll">
				<ResearchPlanPane
					{plugin}
					{controller}
					{resolvedLlmInfo}
					{onOpenWebSettings}
					{onOpenRagSettings}
					onOpenResearchSettings={openResearchSettings}
					onOpenConnectionsSettings={openConnectionsSettings}
					onBack={() => controller.returnToStart()}
				/>
			</div>
		{:else if isRunning || isReviewing || state.phase === "error"}
			{#if isCompact}
				<div class="lumina-mobile-tabs">
					<button type="button" class="lumina-pill-btn" class:is-active={mobileTab === "report"} onclick={() => (mobileTab = "report")}>
						{$tStore("deepResearch.tabs.report")}
					</button>
					<button type="button" class="lumina-pill-btn" class:is-active={mobileTab === "sources"} onclick={() => (mobileTab = "sources")}>
						{$tStore("deepResearch.tabs.sources", { count: state.evidence.length })}
					</button>
					{#if isReviewing}
						<button type="button" class="lumina-pill-btn" class:is-active={mobileTab === "save"} onclick={() => (mobileTab = "save")}>
							{$tStore("common.save")}{#if hasUnsavedWork}<span class="lumina-tab-unsaved-dot" aria-hidden="true"></span>{/if}
						</button>
					{/if}
				</div>
				<div class="lumina-compact-body">
					{#if mobileTab === "sources"}
						<ResearchEvidencePane {plugin} {controller} />
					{:else if mobileTab === "save" && isReviewing}
						<ResearchSaveBar {plugin} {controller} {onPickMocNote} />
					{:else if isRunning}
						<ResearchProgressPane {controller} />
					{:else if state.phase === "error" && !state.draft}
						<ResearchErrorPane {controller} />
					{:else}
						<ResearchReportPane
							{plugin}
							{controller}
							isCompact={true}
							onOpenSaveTab={() => (mobileTab = "save")}
						/>
					{/if}
				</div>
			{:else}
				<div class="lumina-split-layout">
					<div class="lumina-split-main">
						{#if isRunning}
							<ResearchProgressPane {controller} />
						{:else if state.phase === "error" && !state.draft}
							<ResearchErrorPane {controller} />
						{:else}
							<ResearchReportPane {plugin} {controller} />
							<ResearchSaveBar {plugin} {controller} {onPickMocNote} />
						{/if}
					</div>
					<div class="lumina-split-side">
						<ResearchEvidencePane {plugin} {controller} />
					</div>
				</div>
			{/if}
		{/if}
	</div>
</div>

<style>
	.lumina-research-panel {
		display: flex;
		flex-direction: column;
		height: 100%;
		width: 100%;
		overflow: hidden;
		background: var(--background-primary);
	}
	.lumina-research-header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		flex-wrap: wrap;
		padding: 10px 14px;
		border-bottom: 1px solid var(--background-modifier-border);
		gap: 8px;
		flex-shrink: 0;
	}
	.lumina-research-title {
		display: inline-flex;
		align-items: center;
		gap: 8px;
		font-weight: 600;
	}
	.lumina-header-actions {
		display: flex;
		align-items: center;
		gap: 6px;
		flex-wrap: wrap;
		max-width: 100%;
	}
	.lumina-new-research-btn {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		padding: 5px 11px;
		border-radius: 7px;
		font-size: 0.82em;
		font-weight: 500;
		line-height: 1.2;
		color: var(--text-normal);
		background: var(--interactive-normal);
		border: 1px solid var(--background-modifier-border);
		box-shadow: var(--input-shadow);
		cursor: pointer;
		transition: background 0.12s ease, border-color 0.12s ease;
	}
	.lumina-new-research-btn:hover {
		background: var(--interactive-hover);
		border-color: var(--background-modifier-border-hover);
	}
	.lumina-new-research-btn.is-confirming {
		color: var(--text-error);
		border-color: color-mix(in srgb, var(--text-error) 50%, transparent);
		background: color-mix(in srgb, var(--text-error) 10%, var(--background-primary));
	}
	.lumina-new-research-btn.is-confirming:hover {
		background: color-mix(in srgb, var(--text-error) 16%, var(--background-primary));
	}
	.lumina-new-research-icon {
		display: inline-flex;
		align-items: center;
		width: 14px;
		height: 14px;
	}
	.lumina-new-research-icon :global(svg) {
		width: 14px;
		height: 14px;
	}
	.lumina-research-error {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		padding: 6px 12px;
		font-size: 0.84em;
		color: var(--text-error);
		background: color-mix(in srgb, var(--text-error) 10%, transparent);
		border-bottom: 1px solid color-mix(in srgb, var(--text-error) 35%, transparent);
	}
	.lumina-research-error button {
		background: transparent;
		border: none;
		box-shadow: none;
		cursor: pointer;
	}
	.lumina-research-body {
		flex: 1;
		min-height: 0;
		display: flex;
		flex-direction: column;
		overflow: hidden;
	}
	.lumina-stage-scroll {
		flex: 1;
		overflow-y: auto;
	}
	.lumina-split-layout {
		display: grid;
		grid-template-columns: minmax(0, 3fr) minmax(260px, 2fr);
		flex: 1;
		min-height: 0;
		overflow: hidden;
	}
	.lumina-split-main {
		display: flex;
		flex-direction: column;
		min-width: 0;
		min-height: 0;
		overflow: hidden;
	}
	.lumina-split-side {
		min-width: 0;
		min-height: 0;
		overflow: hidden;
	}
	.lumina-mobile-tabs {
		display: flex;
		gap: 6px;
		padding: 8px 12px;
		border-bottom: 1px solid var(--background-modifier-border);
	}
	.lumina-compact-body {
		flex: 1;
		min-height: 0;
		display: flex;
		flex-direction: column;
		overflow: hidden;
	}
	/* 컴팩트 모드 전용 저장 바 세로 스크롤 허용 (데스크톱 분할 뷰 푸터 높이 영향 방지) */
	.lumina-compact-body > :global(.lumina-save-bar) {
		flex: 1;
		min-height: 0;
		overflow-y: auto;
	}
	.lumina-research-panel :global(.lumina-pill-btn) {
		border-radius: 6px;
		padding: 4px 10px;
		font-size: 0.8em;
		background: transparent;
		border: 1px solid transparent;
		cursor: pointer;
		color: var(--text-muted);
		box-shadow: none;
	}
	.lumina-research-panel :global(.lumina-pill-btn.is-active) {
		background: var(--interactive-accent);
		color: var(--text-on-accent);
	}
	.lumina-tab-unsaved-dot {
		display: inline-block;
		width: 6px;
		height: 6px;
		margin-left: 5px;
		border-radius: 50%;
		background: var(--text-warning);
		vertical-align: middle;
	}
	.lumina-pill-btn.is-active .lumina-tab-unsaved-dot {
		background: var(--text-on-accent);
	}
	.lumina-research-panel :global(.lumina-link-btn) {
		background: transparent;
		border: none;
		box-shadow: none;
		cursor: pointer;
		color: var(--text-muted);
		font-size: 0.95em;
		padding: 2px 4px;
	}
	.lumina-research-panel :global(.lumina-link-btn:hover) {
		color: var(--text-normal);
	}
</style>

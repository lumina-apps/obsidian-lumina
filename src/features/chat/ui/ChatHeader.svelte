<script lang="ts">
	import { setIcon } from "obsidian";
	import type LuminaPlugin from "../../../main";
	import ModelSelector from "./ModelSelector.svelte";
	import QuickSettings from "./QuickSettings.svelte";
	import LuminaToolsMenu from "./LuminaToolsMenu.svelte";
	import ProjectSelector from "./ProjectSelector.svelte";
	import MemoryHeaderBadge from "./MemoryHeaderBadge.svelte";
	import type { ProjectConfig } from "../../../shared/types/project.types";
	import { isCliProvider, type FavoriteModel, type LLMProviderConfig } from "../../../shared/types/settings.types";
	import type { IndexingState } from "../../../core/store/ragStore";
	import type { tStore as tStoreRef } from "../../../shared/locales/index";

	let {
		plugin,
		verifiedProviders,
		favoriteModels = [],
		isRagEnabled,
		indexingState,
		indexingProgress,
		estimatedTimeRemaining,
		useRagContext,
		showHistory,
		tStore,
		selectedProviderId = $bindable(),
		selectedModelId = $bindable(),
		projectList,
		activeProjectId,
		onToggleRag,
		onToggleFavorite,
		onToggleHistory,
		onNewChat,
		onProjectSelect,
		canUseSplitChat = false,
		hasAnyTool = false,
		onOpenSplitChat,
		onOpenSourceCapture,
		onOpenDeepResearch,
		onOpenDailyHub,
		onToggleVoiceNote,
		onOpenBatchStudio,
		onOpenVaultHealth,
	} = $props<{
		plugin: LuminaPlugin;
		verifiedProviders: LLMProviderConfig[];
		favoriteModels?: FavoriteModel[];
		isRagEnabled: boolean;
		indexingState: IndexingState;
		indexingProgress: number;
		estimatedTimeRemaining: number | null;
		useRagContext: boolean;
		showHistory: boolean;
		tStore: typeof tStoreRef;
		selectedProviderId: string;
		selectedModelId: string;
		projectList: ProjectConfig[];
		activeProjectId: string;
		onToggleRag: () => void;
		onToggleFavorite?: (providerId: string, modelId: string) => void;
		onToggleHistory: () => void;
		onNewChat: () => void;
		onProjectSelect: (projectId: string) => void;
		canUseSplitChat?: boolean;
		hasAnyTool?: boolean;
		onOpenSplitChat?: () => void;
		onOpenSourceCapture?: () => void;
		onOpenDeepResearch?: () => void;
		onOpenDailyHub?: () => void;
		onToggleVoiceNote?: () => void;
		onOpenBatchStudio?: () => void;
		onOpenVaultHealth?: () => void;
	}>();

	let showQuickSettings = $state(false);
	let showToolsMenu = $state(false);
	const selectedProviderType = $derived(
		verifiedProviders.find((p: LLMProviderConfig) => p.id === selectedProviderId)?.type,
	);
	const isCliSelected = $derived(
		Boolean(selectedProviderType && isCliProvider(selectedProviderType)),
	);

	const hasPartialFailures = $derived(
		indexingState.status === "ready" && (indexingState.failedFilesCount ?? 0) > 0,
	);

	// RAG 토글 버튼 툴팁(토글 안내 + 현재 인덱싱 상태 및 남은 시간 통합)
	const ragButtonTooltip = $derived.by(() => {
		const base = $tStore("settings.rag.toggleTooltip");
		if (!isRagEnabled) {
			return base;
		}
		if (indexingState.status === "ready") {
			if (hasPartialFailures) {
				const count = String(indexingState.failedFilesCount ?? 0);
				const partialMsg = $tStore("settings.rag.status.partialFail").replace("{{count}}", count);
				return `${base} (${partialMsg})`;
			}
			return `${base} (${$tStore("settings.rag.status.ready")})`;
		}
		if (indexingState.status === "loading-model") {
			return `${base} (${$tStore("settings.rag.status.indexingShort")})`;
		}
		if (indexingState.status === "indexing") {
			let detail = `${$tStore("settings.rag.status.indexingShort")} ${indexingProgress}%`;
			if (estimatedTimeRemaining !== null) {
				const remaining =
					estimatedTimeRemaining < 60
						? ($tStore("settings.rag.init.remainingTimeSec") || "").replace(
								"{{sec}}",
								estimatedTimeRemaining.toString(),
							)
						: ($tStore("settings.rag.init.remainingTimeMinSec") || "")
								.replace("{{min}}", Math.floor(estimatedTimeRemaining / 60).toString())
								.replace("{{sec}}", (estimatedTimeRemaining % 60).toString());
				if (remaining) {
					detail += ` · ${remaining}`;
				}
			}
			return `${base} (${detail})`;
		}
		const fallbackStatus =
			indexingState.status === "error"
				? $tStore("settings.rag.status.error")
				: $tStore("settings.rag.status.waiting");
		return `${base} (${fallbackStatus})`;
	});

	function icon(node: HTMLElement, iconId: string) {
		setIcon(node, iconId);
		return {
			update(newIconId: string) {
				node.empty();
				setIcon(node, newIconId);
			},
		};
	}
</script>

<div class="lumina-chat__header">
	<div class="lumina-chat__title">
		<span class="lumina-chat__logo">✦</span>
		{#if projectList.length >= 2}
			<ProjectSelector
				{plugin}
				{projectList}
				{activeProjectId}
				onSelect={onProjectSelect}
			/>
		{:else}
			<span class="lumina-chat__title-text">Lumina</span>
		{/if}
	</div>

	<div class="lumina-chat__controls">
		<button
			type="button"
			class="lumina-chat__toggle-btn"
			class:is-active={useRagContext}
			class:is-off={isRagEnabled && !useRagContext}
			class:is-disabled={!isRagEnabled}
			aria-label={ragButtonTooltip}
			title={ragButtonTooltip}
			onclick={onToggleRag}
		>
			<span>RAG</span>
			{#if isRagEnabled}
				{#if indexingState.status === "indexing" || indexingState.status === "loading-model"}
					<span class="lumina-chat__rag-pct">
						{indexingState.status === "loading-model" ? "…" : `${indexingProgress}%`}
					</span>
				{:else if indexingState.status === "error"}
					<span class="lumina-chat__rag-dot lumina-chat__rag-dot--error" aria-hidden="true"></span>
				{:else if hasPartialFailures}
					<span class="lumina-chat__rag-dot lumina-chat__rag-dot--warning" aria-hidden="true"></span>
				{:else if useRagContext && indexingState.status === "ready"}
					<span class="lumina-chat__rag-check" aria-hidden="true">✓</span>
				{:else if !useRagContext}
					<span class="lumina-chat__rag-off" aria-hidden="true">OFF</span>
				{/if}
			{/if}
		</button>

		<MemoryHeaderBadge {plugin} {activeProjectId} {tStore} {isCliSelected} />

		{#if verifiedProviders.length > 0}
			<ModelSelector
				providers={verifiedProviders}
				{favoriteModels}
				{onToggleFavorite}
				bind:selectedProviderId
				bind:selectedModelId
			/>
		{/if}
	</div>

	<div class="lumina-chat__actions">
		{#if hasAnyTool || (canUseSplitChat && onOpenSplitChat)}
			<button
				class="clickable-icon lumina-chat__icon-btn lumina-chat__tools-btn"
				class:is-active={showToolsMenu}
				aria-label={$tStore("chat.toolsMenu.heading")}
				title={$tStore("chat.toolsMenu.heading")}
				onclick={(e) => {
					e.stopPropagation();
					showQuickSettings = false;
					showToolsMenu = !showToolsMenu;
				}}
				type="button"
				use:icon={"layout-grid"}
			>
			</button>
		{/if}

		<button
			class="clickable-icon lumina-chat__icon-btn"
			aria-label={$tStore("chat.newChat")}
			onclick={onNewChat}
			type="button"
			use:icon={"lumina-message-plus"}
		>
		</button>

		<button
			class="clickable-icon lumina-chat__icon-btn"
			class:is-active={showHistory}
			aria-label={$tStore("chat.history")}
			onclick={onToggleHistory}
			type="button"
			use:icon={"history"}
		>
		</button>

		<button
			class="clickable-icon lumina-chat__icon-btn"
			class:is-active={showQuickSettings}
			aria-label={$tStore("chat.settings")}
			type="button"
			onclick={(e) => {
				e.stopPropagation();
				showToolsMenu = false;
				showQuickSettings = !showQuickSettings;
			}}
			use:icon={"settings"}
		>
		</button>
	</div>

	<LuminaToolsMenu
		{plugin}
		bind:isOpen={showToolsMenu}
		{onOpenSplitChat}
		{onOpenSourceCapture}
		{onOpenDeepResearch}
		{onOpenDailyHub}
		{onToggleVoiceNote}
		{onOpenBatchStudio}
		{onOpenVaultHealth}
	/>
	<QuickSettings
		{plugin}
		bind:isOpen={showQuickSettings}
		providerType={selectedProviderType}
		modelId={selectedModelId}
	/>
</div>

<style>
	.lumina-chat__rag-dot--warning {
		background: var(--text-warning);
	}
</style>

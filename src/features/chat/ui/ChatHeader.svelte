<script lang="ts">
	import { setIcon } from "obsidian";
	import type LuminaPlugin from "../../../main";
	import ModelSelector from "./ModelSelector.svelte";
	import QuickSettings from "./QuickSettings.svelte";
	import ProjectSelector from "./ProjectSelector.svelte";
	import MemoryHeaderBadge from "./MemoryHeaderBadge.svelte";
	import type { ProjectConfig } from "../../../shared/types/project.types";
	import type { FavoriteModel, LLMProviderConfig } from "../../../shared/types/settings.types";
	import type { IndexingState } from "../../../core/store/ragStore";
	import type { tStore } from "../../../shared/locales/index";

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
		onOpenSplitChat,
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
		tStore: typeof tStore;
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
		onOpenSplitChat?: () => void;
	}>();

	let showQuickSettings = $state(false);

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
		{#if isRagEnabled}
			{#if indexingState.status === "ready"}
				<span
					class="lumina-chat__rag-badge lumina-chat__rag-badge--ready"
					title={$tStore("settings.rag.status.ready")}
				>
					RAG ✓
				</span>
			{:else if indexingState.status === "indexing" || indexingState.status === "loading-model"}
				<span
					class="lumina-chat__rag-badge lumina-chat__rag-badge--indexing"
					title={$tStore("settings.rag.status.indexingShort")}
				>
					{#if indexingState.status === "loading-model"}
						RAG …
					{:else}
						RAG {indexingProgress}%
						{#if estimatedTimeRemaining !== null}
							({estimatedTimeRemaining < 60
								? ($tStore("settings.rag.init.remainingTimeSec") || "").replace("{{sec}}", estimatedTimeRemaining.toString())
								: ($tStore("settings.rag.init.remainingTimeMinSec") || "")
										.replace("{{min}}", Math.floor(estimatedTimeRemaining / 60).toString())
										.replace("{{sec}}", (estimatedTimeRemaining % 60).toString())})
						{/if}
					{/if}
				</span>
			{:else if indexingState.status !== "ready"}
				<span
					class="lumina-chat__rag-badge lumina-chat__rag-badge--idle"
					title={indexingState.status === "error" ? $tStore("settings.rag.status.error") : $tStore("settings.rag.status.waiting")}
				>
					RAG -
				</span>
			{/if}
		{/if}

		<button
			class="lumina-chat__toggle-btn"
			class:is-active={useRagContext}
			class:is-disabled={!isRagEnabled}
			aria-label={$tStore("settings.rag.toggleTooltip")}
			onclick={onToggleRag}
		>
			RAG
		</button>

		<MemoryHeaderBadge {plugin} {activeProjectId} {tStore} />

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
		{#if canUseSplitChat && onOpenSplitChat}
			<button
				class="clickable-icon lumina-chat__icon-btn"
				aria-label={$tStore("splitChat.openTooltip")}
				title={$tStore("splitChat.openTooltip")}
				onclick={onOpenSplitChat}
				type="button"
				use:icon={"lumina-split-chat"}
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
				showQuickSettings = !showQuickSettings;
			}}
			use:icon={"settings"}
		>
		</button>
	</div>

	<QuickSettings {plugin} bind:isOpen={showQuickSettings} />
</div>

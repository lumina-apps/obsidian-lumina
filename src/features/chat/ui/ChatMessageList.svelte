<script lang="ts">
	import Message from "./Message.svelte";
	import type LuminaPlugin from "../../../main";
	import type { UIChatMessage, ChatMemoryEvent } from "../../../shared/types/chat.types";
	import type { IndexingState } from "../../../shared/types/rag.types";
	import type { tStore as tStoreRef } from "../../../shared/locales/index";

	let {
		plugin,
		isRagEnabled,
		showIndexingIndicator,
		indexingState,
		indexingProgress,
		estimatedTimeRemaining,
		tStore,
		messages,
		hasProvider,
		sendHint,
		messagesEl = $bindable(),
		handleMessagesScroll,
		handleEditMessage,
		handleRegenerate,
		openSettingsToTab,
		onApproveTool,
		onRejectTool,
		onOpenFile,
		onUndoMemoryEvent,
		onOpenMemoryFile,
	} = $props<{
		plugin: LuminaPlugin;
		isRagEnabled: boolean;
		showIndexingIndicator: boolean;
		indexingState: IndexingState;
		indexingProgress: number;
		estimatedTimeRemaining: number | null;
		tStore: typeof tStoreRef;
		messages: UIChatMessage[];
		hasProvider: boolean;
		sendHint: string;
		messagesEl: HTMLElement | null;
		handleMessagesScroll: () => void;
		handleEditMessage: (messageId: string, newContent: string) => Promise<void>;
		handleRegenerate: (assistantMessageId: string) => Promise<void>;
		openSettingsToTab: () => void;
		onApproveTool?: (id: string) => void;
		onRejectTool?: (id: string) => void;
		onOpenFile?: (path: string) => void;
		onUndoMemoryEvent?: (messageId: string, event: ChatMemoryEvent) => Promise<void>;
		onOpenMemoryFile?: (event: ChatMemoryEvent) => Promise<void>;
	}>();
</script>

<!-- RAG Progress Banner Fixed -->
{#if isRagEnabled && showIndexingIndicator}
	<div class="lumina-chat__rag-banner">
		<div class="lumina-chat__rag-banner-content">
			{#if indexingState.status === "loading-model"}
				<strong>{$tStore("settings.rag.init.loadingModel")}</strong>
				<span>{$tStore("settings.rag.init.loadingModelDesc") || ""}</span>
			{:else}
				<strong>{$tStore("settings.rag.init.indexingVault")}</strong>
				<span>
					{($tStore("settings.rag.init.indexingProgressText") || "")
						.replace("{{processed}}", indexingState.processedFiles.toString())
						.replace("{{total}}", indexingState.totalFiles.toString())
						.replace("{{pct}}", indexingProgress.toString())}
					{#if estimatedTimeRemaining !== null}
						{$tStore("settings.rag.init.remainingTimePrefix") || ""}{estimatedTimeRemaining < 60
							? ($tStore("settings.rag.init.remainingTimeSec") || "").replace("{{sec}}", estimatedTimeRemaining.toString())
							: ($tStore("settings.rag.init.remainingTimeMinSec") || "")
									.replace("{{min}}", Math.floor(estimatedTimeRemaining / 60).toString())
									.replace("{{sec}}", (estimatedTimeRemaining % 60).toString())}
					{/if}
				</span>
			{/if}
		</div>
	</div>
{/if}

<!-- Messages -->
<div
	class="lumina-chat__messages"
	bind:this={messagesEl}
	onscroll={handleMessagesScroll}
>
	{#if messages.length === 0}
		<div class="lumina-chat__empty">
			{#if !hasProvider}
				<div class="lumina-chat__empty-icon">⚙️</div>
				<p>{$tStore("errors.llmNotConnected")}</p>
				<p class="lumina-chat__empty-sub">
					{$tStore("errors.llmConnectRequired")}
				</p>
				<button
					class="lumina-chat__setup-btn"
					type="button"
					onclick={() => openSettingsToTab()}
				>
					⚙️ {$tStore("settings.connections.singleLineTitle")}
				</button>
			{:else}
				<div class="lumina-chat__empty-icon">✦</div>
				<p>{$tStore("errors.chatEmptyWelcome")}</p>
				<p class="lumina-chat__empty-sub">{sendHint}</p>
			{/if}
		</div>
	{:else}
		<div class="lumina-chat__messages-inner">
			{#each messages as msg (msg.id)}
				<Message
					message={msg}
					app={plugin.app}
					onEdit={handleEditMessage}
					onRegenerate={handleRegenerate}
					{onApproveTool}
					{onRejectTool}
					{onOpenFile}
					{onUndoMemoryEvent}
					{onOpenMemoryFile}
				/>
			{/each}
		</div>
	{/if}
</div>

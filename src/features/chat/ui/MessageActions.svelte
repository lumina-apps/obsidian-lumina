<script lang="ts">
	import type { App } from "obsidian";
	import type { UIChatMessage } from "../../../shared/types/chat.types";
	import { tStore } from "../../../shared/locales/helpers";
	import { copyToClipboard } from "../../../shared/utils/clipboardUtils";
	import { sanitizeDisplayContent } from "../../../shared/utils/llmTextSanitizer";
	import { confirmWithModal } from "../../../shared/utils/modal";
	import { icon } from "../../../shared/utils/iconAction";
	import {
		appendToActiveNote,
		insertToNote,
		openSaveAsNoteModal,
	} from "./utils/messageActions";

	let {
		message,
		app,
		onEditStart,
		onRegenerate,
	}: {
		message: UIChatMessage;
		app: App;
		onEditStart?: (id: string, content: string) => void;
		onRegenerate?: (id: string) => void;
	} = $props();

	async function handleCopy(): Promise<void> {
		const contentToCopy = sanitizeDisplayContent(message.content);
		await copyToClipboard(contentToCopy, $tStore("uiMessages.copiedToClipboard"));
	}

	function handleInsertToNote(): void {
		const contentToInsert = sanitizeDisplayContent(message.content);
		insertToNote(app, contentToInsert);
	}

	async function handleAppendToNote(): Promise<void> {
		const contentToAppend = sanitizeDisplayContent(message.content);
		await appendToActiveNote(app, contentToAppend);
	}

	function handleSaveAsNote(): void {
		const contentToSave = sanitizeDisplayContent(message.content);
		openSaveAsNoteModal(app, contentToSave);
	}

	async function handleRegenerate(): Promise<void> {
		if (await confirmWithModal(app, $tStore("uiMessages.regenerate"), $tStore("uiMessages.regenerateConfirm"))) {
			onRegenerate?.(message.id);
		}
	}

	function handleEditStart(): void {
		onEditStart?.(message.id, message.content);
	}
</script>

<div class="lumina-message__actions">
	{#if message.role === "assistant"}
		<button class="clickable-icon lumina-message__action-btn" aria-label={$tStore("common.copy")} title={$tStore("common.copy")} use:icon={"copy"} onclick={handleCopy}></button>
		<button class="clickable-icon lumina-message__action-btn" aria-label={$tStore("uiMessages.appendToNote")} title={$tStore("uiMessages.appendToNote")} use:icon={"arrow-down-to-line"} onclick={handleAppendToNote}></button>
		<button class="clickable-icon lumina-message__action-btn" aria-label={$tStore("uiMessages.saveAsNote")} title={$tStore("uiMessages.saveAsNote")} use:icon={"file-plus"} onclick={handleSaveAsNote}></button>
		<button class="clickable-icon lumina-message__action-btn" aria-label={$tStore("uiMessages.regenerate")} title={$tStore("uiMessages.regenerate")} use:icon={"refresh-cw"} onclick={handleRegenerate}></button>
	{:else}
		<button class="clickable-icon lumina-message__action-btn" aria-label={$tStore("common.copy")} title={$tStore("common.copy")} use:icon={"copy"} onclick={handleCopy}></button>
		<button class="clickable-icon lumina-message__action-btn" aria-label={$tStore("uiMessages.insertToNote")} title={$tStore("uiMessages.insertToNote")} use:icon={"arrow-down"} onclick={handleInsertToNote}></button>
		<button class="clickable-icon lumina-message__action-btn" aria-label={$tStore("uiMessages.edit")} title={$tStore("uiMessages.edit")} use:icon={"pencil"} onclick={handleEditStart}></button>
	{/if}
</div>

<style>
	.lumina-message__actions {
		display: flex;
		flex-direction: row;
		align-items: center;
		gap: 6px;
	}
</style>

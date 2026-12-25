<script lang="ts">
	import { hasFeatureAccess } from "../../../core/store/entitlementStore";
	import type LuminaPlugin from "../../../main";
	import { tStore } from "../../../shared/locales/index";
	import { clickOutside, iconAction } from "../../../shared/utils/domUtils";

	interface ToolEntry {
		id: "daily-note" | "source-capture" | "deep-research" | "split-chat" | "voice-note" | "batch-studio" | "vault-health";
		icon: string;
		title: string;
		desc: string;
		onSelect: () => void;
	}

	let {
		plugin: _plugin,
		isOpen = $bindable(false),
		onOpenSourceCapture,
		onOpenDeepResearch,
		onOpenDailyHub,
		onOpenSplitChat,
		onToggleVoiceNote,
		onOpenBatchStudio,
		onOpenVaultHealth,
	} = $props<{
		plugin: LuminaPlugin;
		isOpen: boolean;
		onOpenSourceCapture?: () => void;
		onOpenDeepResearch?: () => void;
		onOpenDailyHub?: () => void;
		onOpenSplitChat?: () => void;
		onToggleVoiceNote?: () => void;
		onOpenBatchStudio?: () => void;
		onOpenVaultHealth?: () => void;
	}>();

	const dailyNoteEntitled = hasFeatureAccess("daily-note");
	const sourceCaptureEntitled = hasFeatureAccess("source-capture");
	const deepResearchEntitled = hasFeatureAccess("deep-research");
	const splitChatEntitled = hasFeatureAccess("split-chat");
	const voiceNoteEntitled = hasFeatureAccess("voice-note");
	const batchStudioEntitled = hasFeatureAccess("batch-studio");
	const vaultHealthEntitled = hasFeatureAccess("vault-health");

	const toolEntries = $derived.by<ToolEntry[]>(() => {
		const entries: ToolEntry[] = [];

		if ($dailyNoteEntitled && onOpenDailyHub) {
			entries.push({
				id: "daily-note",
				icon: "lumina-daily-note",
				title: $tStore("dailyNote.hub.title"),
				desc: $tStore("chat.toolsMenu.dailyNoteDesc"),
				onSelect: onOpenDailyHub,
			});
		}

		if ($deepResearchEntitled && onOpenDeepResearch) {
			entries.push({
				id: "deep-research",
				icon: "lumina-deep-research",
				title: $tStore("deepResearch.title"),
				desc: $tStore("chat.toolsMenu.deepResearchDesc"),
				onSelect: onOpenDeepResearch,
			});
		}

		if ($sourceCaptureEntitled && onOpenSourceCapture) {
			entries.push({
				id: "source-capture",
				icon: "lumina-source-capture",
				title: $tStore("sourceCapture.title"),
				desc: $tStore("chat.toolsMenu.captureDesc"),
				onSelect: onOpenSourceCapture,
			});
		}

		if ($voiceNoteEntitled && onToggleVoiceNote) {
			entries.push({
				id: "voice-note",
				icon: "lumina-voice-note",
				title: $tStore("voiceNote.title"),
				desc: $tStore("chat.toolsMenu.voiceNoteDesc"),
				onSelect: onToggleVoiceNote,
			});
		}

		if ($batchStudioEntitled && onOpenBatchStudio) {
			entries.push({
				id: "batch-studio",
				icon: "lumina-batch-studio",
				title: $tStore("batchStudio.title"),
				desc: $tStore("chat.toolsMenu.batchStudioDesc"),
				onSelect: onOpenBatchStudio,
			});
		}

		if ($vaultHealthEntitled && onOpenVaultHealth) {
			entries.push({
				id: "vault-health",
				icon: "lumina-vault-health",
				title: $tStore("vaultHealth.title"),
				desc: $tStore("chat.toolsMenu.vaultHealthDesc"),
				onSelect: onOpenVaultHealth,
			});
		}

		if ($splitChatEntitled && onOpenSplitChat) {
			entries.push({
				id: "split-chat",
				icon: "lumina-split-chat",
				title: $tStore("splitChat.title"),
				desc: $tStore("chat.toolsMenu.splitChatDesc"),
				onSelect: onOpenSplitChat,
			});
		}

		return entries;
	});

	function closePopup(): void {
		isOpen = false;
	}

	function handleToolClick(entry: ToolEntry): void {
		closePopup();
		entry.onSelect();
	}
</script>

{#if isOpen && toolEntries.length > 0}
	<div
		class="lumina-tools-menu"
		role="menu"
		tabindex="-1"
		onclick={(e) => e.stopPropagation()}
		onkeydown={(e) => {
			if (e.key === "Escape") {
				closePopup();
			}
			e.stopPropagation();
		}}
		use:clickOutside={closePopup}
	>
		<div class="lumina-tools-menu__header">
			{$tStore("chat.toolsMenu.heading")}
		</div>

		<div class="lumina-tools-menu__list">
			{#each toolEntries as entry (entry.id)}
				<button
					type="button"
					role="menuitem"
					class="lumina-tools-menu__item"
					data-lumina-tool={entry.id}
					onclick={() => handleToolClick(entry)}
				>
					<span class="lumina-tools-menu__icon" use:iconAction={entry.icon}></span>
					<span class="lumina-tools-menu__text">
						<span class="lumina-tools-menu__title">{entry.title}</span>
						<span class="lumina-tools-menu__desc">{entry.desc}</span>
					</span>
				</button>
			{/each}
		</div>
	</div>
{/if}

<style>
	.lumina-tools-menu {
		position: absolute;
		top: calc(100% + 8px);
		right: 16px;
		width: 272px;
		box-sizing: border-box;
		background: var(--background-primary);
		border: 1px solid var(--background-modifier-border);
		border-radius: 10px;
		box-shadow: 0 8px 24px rgba(0, 0, 0, 0.15);
		z-index: 1000;
		display: flex;
		flex-direction: column;
		padding: 10px;
		gap: 8px;
		animation: lumina-tools-fade-in 0.15s cubic-bezier(0.4, 0, 0.2, 1);
	}

	@keyframes lumina-tools-fade-in {
		from {
			opacity: 0;
			transform: translateY(-8px) scale(0.98);
		}
		to {
			opacity: 1;
			transform: translateY(0) scale(1);
		}
	}

	.lumina-tools-menu__header {
		font-size: 11px;
		font-weight: 600;
		color: var(--text-muted);
		text-transform: uppercase;
		letter-spacing: 0.05em;
		padding: 0 4px;
	}

	.lumina-tools-menu__list {
		display: flex;
		flex-direction: column;
		gap: 4px;
	}

	button.lumina-tools-menu__item {
		display: flex;
		align-items: center;
		justify-content: flex-start;
		gap: 10px;
		width: 100%;
		height: auto;
		min-height: 44px;
		margin: 0;
		padding: 8px 10px;
		box-sizing: border-box;
		border: 1px solid transparent;
		border-radius: 8px;
		background: transparent;
		box-shadow: none;
		color: var(--text-normal);
		font-weight: 400;
		text-align: left;
		white-space: normal;
		cursor: pointer;
		transition: background 0.15s ease, border-color 0.15s ease;
	}

	button.lumina-tools-menu__item:hover {
		background: var(--background-modifier-hover);
		border-color: var(--background-modifier-border);
		box-shadow: none;
	}

	.lumina-tools-menu__icon {
		display: flex;
		align-items: center;
		justify-content: center;
		width: 28px;
		height: 28px;
		border-radius: 6px;
		background: var(--background-secondary);
		color: var(--text-accent);
		flex-shrink: 0;
	}

	.lumina-tools-menu__icon :global(svg) {
		width: 15px;
		height: 15px;
	}

	.lumina-tools-menu__text {
		flex: 1;
		display: flex;
		flex-direction: column;
		align-items: flex-start;
		text-align: left;
		min-width: 0;
		gap: 2px;
	}

	.lumina-tools-menu__title {
		display: block;
		width: 100%;
		font-size: 12.5px;
		font-weight: 600;
		color: var(--text-normal);
		line-height: 1.2;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.lumina-tools-menu__desc {
		display: block;
		width: 100%;
		font-size: 11px;
		color: var(--text-muted);
		line-height: 1.25;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	:global(body.is-mobile) .lumina-tools-menu {
		max-width: calc(100% - 16px);
		box-sizing: border-box;
	}

	@container (max-width: 520px) {
		:global(body.is-mobile) .lumina-tools-menu {
			left: 8px;
			right: 8px;
			width: auto;
		}
	}
</style>

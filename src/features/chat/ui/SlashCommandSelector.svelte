<script lang="ts">
	import type { SlashCommand } from "../types/slashCommand.types";
	import { clickOutside, iconAction } from "../../../shared/utils/domUtils";
	import { useKeyboardListNav } from "./composables/useKeyboardListNav";
	import { isImeComposingEvent } from "./composables/useInputHandler";
	import { tStore } from "../../../shared/locales/index";

	let {
		commands = [],
		searchQuery = "",
		onSelect,
		onClose,
	}: {
		commands: SlashCommand[];
		searchQuery: string;
		onSelect: (cmd: SlashCommand) => void;
		onClose: (focusTextarea?: boolean) => void;
	} = $props();

	let containerEl: HTMLDivElement | null = $state(null);
	let listEl: HTMLDivElement | null = $state(null);

	const filteredCommands = $derived.by(() => {
		const query = searchQuery.toLowerCase().trim();
		if (!query) return commands;
		return commands.filter(
			(cmd) =>
				cmd.id.toLowerCase().includes(query) ||
				cmd.name.toLowerCase().includes(query) ||
				cmd.description.toLowerCase().includes(query),
		);
	});

	function selectItem(cmd: SlashCommand) {
		onSelect(cmd);
		onClose();
	}

	let activeIndex = $state(0);
	let isKeyboardNavigating = $state(false);

	const nav = useKeyboardListNav({
		isOpen: () => true,
		itemCount: () => filteredCommands.length,
		onSelect: (index: number) => {
			const cmd = filteredCommands[index];
			if (cmd) selectItem(cmd);
		},
		onClose: () => onClose(true),
		enableMouseConflict: true,
		getActiveIndex: () => activeIndex,
		setActiveIndex: (val) => { activeIndex = val; },
		getIsKeyboardNavigating: () => isKeyboardNavigating,
		setIsKeyboardNavigating: (val) => { isKeyboardNavigating = val; },
	});

	// Global keydown capture (SlashCommandSelector는 capture phase로 등록)
	function handleGlobalKeydown(e: KeyboardEvent) {
		if (isImeComposingEvent(e) && e.key === "Enter") return; // IME 조합 중 Enter 무시
		if (e.key === "ArrowDown" || e.key === "ArrowUp" || e.key === "Enter" || e.key === "Tab" || e.key === "Escape") {
			e.stopPropagation();
		}
		nav.handleKeydown(e);
		nav.scrollToActive(listEl);
	}

	$effect(() => {
		const doc = containerEl?.ownerDocument ?? activeDocument;
		const onKeydown = (e: KeyboardEvent): void => {
			if (containerEl && !containerEl.isConnected) {
				doc.removeEventListener("keydown", onKeydown, true);
				return;
			}
			handleGlobalKeydown(e);
		};
		doc.addEventListener("keydown", onKeydown, true);
		return () => {
			doc.removeEventListener("keydown", onKeydown, true);
		};
	});

	// Reset activeIndex when search query changes
	$effect(() => {
		void searchQuery;
		nav.resetIndex();
	});
</script>

<div class="lumina-popup-selector" bind:this={containerEl} use:clickOutside={() => onClose(false)}>
	<div class="lumina-popup-selector__list lumina-scrollbar-thin" bind:this={listEl} role="listbox">
		{#if filteredCommands.length === 0}
			<div class="lumina-popup-selector__empty">{$tStore('uiMessages.noSearchResults')}</div>
		{:else}
			{#each filteredCommands as cmd, i}
				{#if cmd.category === "custom" && (i === 0 || filteredCommands[i - 1]?.category !== "custom")}
					<div class="lumina-slash-selector__section-header" role="presentation">
						{$tStore("chat.slashCommands.customSection")}
					</div>
				{:else if cmd.category === "skill" && (i === 0 || filteredCommands[i - 1]?.category !== "skill")}
					<div class="lumina-slash-selector__section-header" role="presentation">
						{$tStore("chat.slashCommands.skillsSection")}
					</div>
				{/if}
				<button
					class="lumina-popup-selector__item"
					class:is-active={i === nav.activeIndex}
					role="option"
					aria-selected={i === nav.activeIndex}
					onclick={() => selectItem(cmd)}
					onmouseenter={() => {
						if (!nav.isKeyboardNavigating) nav.setActiveIndex(i);
					}}
					onmousemove={() => {
						if (!nav.isKeyboardNavigating && nav.activeIndex !== i) nav.setActiveIndex(i);
					}}
					type="button"
				>
					<span class="lumina-popup-selector__item-icon" use:iconAction={cmd.icon}></span>
					<div class="lumina-popup-selector__item-info">
						<span class="lumina-popup-selector__item-name">{cmd.name}</span>
						<span class="lumina-slash-selector__item-desc">{cmd.description}</span>
					</div>
					<span class="lumina-popup-selector__item-badge lumina-slash-selector__item-badge">/{cmd.id}</span>
				</button>
			{/each}
		{/if}
	</div>
</div>

<style>
	.lumina-slash-selector__item-desc {
		font-size: 10px;
		color: var(--text-muted);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.lumina-slash-selector__section-header {
		padding: 6px 10px 4px;
		font-size: 10px;
		font-weight: 600;
		color: var(--text-muted);
		text-transform: uppercase;
		letter-spacing: 0.04em;
		border-top: 1px solid var(--background-modifier-border);
		margin-top: 2px;
		user-select: none;
	}

	.lumina-slash-selector__section-header:first-child {
		border-top: none;
		margin-top: 0;
	}

	/* 배지(/{cmd.id}) 길이가 항목마다 달라도 텍스트 영역 폭이 일정하도록 고정 최소 폭 + 긴 슬러그 말줄임 */
	.lumina-slash-selector__item-badge {
		display: inline-block;
		min-width: 72px;
		max-width: 150px;
		text-align: center;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	/* 모바일 슬래시 배지 폭 축소로 명령어 이름·설명 가독 공간 확보 */
	:global(body.is-mobile) .lumina-slash-selector__item-badge {
		min-width: 48px;
		max-width: 96px;
		flex-shrink: 0;
	}
</style>
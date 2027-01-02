<script lang="ts">
	import { setIcon } from "obsidian";
	import type LuminaPlugin from "../../../main";
	import type { ContextAttachment } from "../../../shared/types/chat.types";
	import type { TFile } from "obsidian";
	import { tick } from "svelte";
	import { tStore } from "../../../shared/locales/index";
	import { getAttachmentIcon } from "../utils/fileAttachmentUtils";
	import {
		buildCategoryContext,
		buildCategories,
		filterCategories,
		isImmediateCategory,
		type CategoryItem,
	} from "./lib/contextSelector/categories";
	import {
		buildCategoryItems,
		filterItems,
	} from "./lib/contextSelector/items";
	import { clickOutside } from "../../../shared/utils/domUtils";
	import { useKeyboardNav } from "./lib/contextSelector/keyboardNav.svelte.ts";
	import { isImeComposingEvent } from "./composables/useInputHandler";

	let {
		plugin,
		searchQuery = "",
		onSelect,
		onClose,
		onFocusTextarea,
	} = $props<{
		plugin: LuminaPlugin;
		searchQuery: string;
		onSelect: (attachment: ContextAttachment) => void;
		onClose: (focusTextarea?: boolean) => void;
		onFocusTextarea?: () => void;
	}>();

	let containerEl: HTMLDivElement | null = $state(null);
	let listEl: HTMLDivElement | null = $state(null);
	let urlInputEl: HTMLInputElement | null = $state(null);
	let urlText = $state("");
	let urlError = $state("");

	// Navigation state: 'categories' | 'items' | 'url_input'
	let view = $state<"categories" | "items" | "url_input">("categories");
	let activeCategory = $state<string | null>(null);

	// ── Category context (built once, reused) ─────────────────────────────────
	const context = $derived(buildCategoryContext(plugin));
	const files: TFile[] = $derived(context.files);
	const tagsInfo = $derived(context.tagsInfo);

	// ── Category definitions ──────────────────────────────────────────────────
	const categories = $derived(
		buildCategories(context, (key) => $tStore(key)),
	);

	// ── Category filtering ────────────────────────────────────────────────────
	const filteredCategories = $derived(
		filterCategories(categories, searchQuery),
	);

	// ── Base vault items cached separately from searchQuery typing ────────────
	const allFileItems = $derived(
		buildCategoryItems("file", files, tagsInfo, plugin, (key, vars) => $tStore(key, vars as Record<string, string>)),
	);
	const allFolderItems = $derived(
		buildCategoryItems("folder", files, tagsInfo, plugin, (key, vars) => $tStore(key, vars as Record<string, string>)),
	);
	const allTagItems = $derived(
		buildCategoryItems("tag", files, tagsInfo, plugin, (key, vars) => $tStore(key, vars as Record<string, string>)),
	);

	// ── Direct vault item search from initial categories view ────────────────
	const directSearchItems = $derived.by(() => {
		const q = searchQuery.toLowerCase().trim();
		if (!q || view !== "categories") return [];
		const fileItems = filterItems(allFileItems, q, 20);
		const folderItems = filterItems(allFolderItems, q, 10);
		const tagItems = filterItems(allTagItems, q, 10);
		return [...fileItems, ...folderItems, ...tagItems];
	});

	// ── Items for selected category ───────────────────────────────────────────
	const categoryItems = $derived.by(() => {
		if (!activeCategory) return [];
		const items = buildCategoryItems(
			activeCategory,
			files,
			tagsInfo,
			plugin,
			(key, vars) => $tStore(key, vars as Record<string, string>),
		);
		return filterItems(items, searchQuery);
	});

	// Total selectable items count (categories or items depending on view)
	const selectableCount = $derived(
		view === "categories"
			? filteredCategories.length + directSearchItems.length
			: categoryItems.length,
	);

	// ── Actions ───────────────────────────────────────────────────────────────
	function selectCategory(cat: CategoryItem) {
		if (cat.id === "url") {
			view = "url_input";
			activeCategory = "url";
			urlText = searchQuery;
			urlError = "";
			nav.resetIndex();
			tick().then(() => urlInputEl?.focus());
			return;
		}

		// For single-item categories (active_note, selection), select immediately
		if (isImmediateCategory(cat.id)) {
			const items = buildCategoryItems(
				cat.id,
				files,
				tagsInfo,
				plugin,
				(key, vars) => $tStore(key, vars as Record<string, string>),
			);
			if (items.length > 0) {
				selectItem(items[0]);
				return;
			}
		}

		// Navigate to items view
		view = "items";
		activeCategory = cat.id;
		nav.resetIndex();
		onFocusTextarea?.();
	}

	function goBack() {
		view = "categories";
		activeCategory = null;
		nav.resetIndex();
		onFocusTextarea?.();
	}

	function selectItem(item: ContextAttachment) {
		onSelect(item);
		onClose();
	}

	function isValidUrl(text: string): boolean {
		try {
			const url = new URL(text);
			return url.protocol === "http:" || url.protocol === "https:";
		} catch {
			return false;
		}
	}

	function submitUrl() {
		const trimmed = urlText.trim();
		if (!trimmed) return;

		let targetUrl = trimmed;
		if (!isValidUrl(targetUrl)) {
			// Try prepending https:// only if the text doesn't already look like a URL
			if (!targetUrl.includes("://")) {
				const withHttps = `https://${targetUrl}`;
				if (isValidUrl(withHttps)) {
					targetUrl = withHttps;
				} else {
					urlError = $tStore("settings.chat.context.urlInputInvalid");
					urlInputEl?.focus();
					return;
				}
			} else {
				urlError = $tStore("settings.chat.context.urlInputInvalid");
				urlInputEl?.focus();
				return;
			}
		}

		urlError = "";
		selectItem({
			type: "url",
			path: targetUrl,
			name: targetUrl,
		});
	}

	function handleUrlKeydown(e: KeyboardEvent) {
		if (e.key === "Enter") {
			if (isImeComposingEvent(e)) return; // IME 조합 중 Enter 무시
			e.preventDefault();
			submitUrl();
		} else if (e.key === "Escape") {
			e.preventDefault();
			urlError = "";
			view = "categories";
			activeCategory = null;
			onFocusTextarea?.();
		}
	}

	// ── Icon helper ───────────────────────────────────────────────────────────
	function icon(node: HTMLElement, iconId: string) {
		setIcon(node, iconId);
	}

	// ── Keyboard handling (using Runes composable) ─────────────────────────────
	function handleSelectCurrent() {
		if (view === "categories") {
			if (nav.activeIndex < filteredCategories.length) {
				const cat = filteredCategories[nav.activeIndex];
				if (cat) selectCategory(cat);
			} else {
				const directIndex = nav.activeIndex - filteredCategories.length;
				const item = directSearchItems[directIndex];
				if (item) selectItem(item);
			}
		} else if (view === "items") {
			const item = categoryItems[nav.activeIndex];
			if (item) selectItem(item);
		}
	}

	function handleEscape() {
		if (view === "items") {
			goBack();
		} else {
			onClose(true);
		}
	}

	function handleBack(): boolean {
		if (view === "items" && !searchQuery) {
			goBack();
			return true;
		}
		return false;
	}

	let activeIndex = $state(0);
	let isKeyboardNavigating = $state(false);

	const nav = useKeyboardNav({
		selectableCount: () => selectableCount,
		onSelectCurrent: handleSelectCurrent,
		onEscape: handleEscape,
		onBack: handleBack,
		scrollIntoView: () => nav.scrollActiveIntoView(listEl),
		enableMouseConflict: true,
		getActiveIndex: () => activeIndex,
		setActiveIndex: (val) => { activeIndex = val; },
		getIsKeyboardNavigating: () => isKeyboardNavigating,
		setIsKeyboardNavigating: (val) => { isKeyboardNavigating = val; },
	});

	$effect(() => {
		const doc = listEl?.ownerDocument ?? activeDocument;
		const onGlobalKeydown = (e: KeyboardEvent) => {
			if (listEl && !listEl.isConnected) {
				doc.removeEventListener("keydown", onGlobalKeydown, true);
				return;
			}
			if (view === "url_input") return;
			if (isImeComposingEvent(e) && e.key === "Enter") return; // IME 조합 중 Enter 무시
			nav.handleKeydown(e);
		};
		doc.addEventListener("keydown", onGlobalKeydown, true);
		return () => {
			doc.removeEventListener("keydown", onGlobalKeydown, true);
		};
	});

	$effect(() => {
		// Reset active index when search query or view changes
		void searchQuery;
		void view;
		nav.resetIndex();
	});

	// ── Check for URL pattern on search query ─────────────────────────────────
	$effect(() => {
		const q = searchQuery.trim();
		if (view === "categories" && (q.startsWith("http://") || q.startsWith("https://"))) {
			// Auto-switch to URL input mode
			view = "url_input";
			activeCategory = "url";
			urlText = q;
			tick().then(() => urlInputEl?.focus());
		}
	});
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="lumina-popup-selector" bind:this={containerEl} use:clickOutside={() => onClose(false)}>
	{#if view === 'categories'}
		<div class="lumina-popup-selector__header">
			<span class="lumina-context-selector__header-title">{$tStore('settings.chat.context.categoryTitle')}</span>
		</div>
		<div class="lumina-popup-selector__list" bind:this={listEl}>
			{#if filteredCategories.length === 0 && directSearchItems.length === 0}
				<div class="lumina-popup-selector__empty">{$tStore('uiMessages.noSearchResults')}</div>
			{:else}
				{#each filteredCategories as cat, i}
					<button
						class="lumina-popup-selector__item lumina-context-selector__item--category"
						class:is-active={i === nav.activeIndex}
						onclick={() => selectCategory(cat)}
						onmouseenter={() => { if (!nav.isKeyboardNavigating) nav.activeIndex = i; }}
						onmousemove={() => { if (!nav.isKeyboardNavigating && nav.activeIndex !== i) nav.activeIndex = i; }}
						type="button"
					>
						<span class="lumina-popup-selector__item-icon" use:icon={cat.icon}></span>
						<div class="lumina-popup-selector__item-info">
							<span class="lumina-popup-selector__item-name">{cat.label}</span>
						</div>
						<span class="lumina-context-selector__item-arrow">→</span>
					</button>
				{/each}
				{#each directSearchItems as item, j}
					{@const itemIndex = filteredCategories.length + j}
					<button
						class="lumina-popup-selector__item"
						class:is-active={itemIndex === nav.activeIndex}
						onclick={() => selectItem(item)}
						onmouseenter={() => { if (!nav.isKeyboardNavigating) nav.activeIndex = itemIndex; }}
						onmousemove={() => { if (!nav.isKeyboardNavigating && nav.activeIndex !== itemIndex) nav.activeIndex = itemIndex; }}
						type="button"
					>
						<span class="lumina-popup-selector__item-icon" use:icon={getAttachmentIcon(item.type)}></span>
						<div class="lumina-popup-selector__item-info">
							<span class="lumina-popup-selector__item-name">{item.name}</span>
							{#if item.type === 'file' || item.type === 'folder' || item.type === 'canvas'}
								<span class="lumina-context-selector__item-path">{item.path}</span>
							{/if}
						</div>
						<span class="lumina-popup-selector__item-badge">{item.type}</span>
					</button>
				{/each}
			{/if}
		</div>
	{:else if view === 'items'}
		<div class="lumina-popup-selector__header">
			<button class="lumina-context-selector__back-btn" onclick={goBack} type="button">
				<span use:icon={"arrow-left"}></span>
				<span>{$tStore('common.back')}</span>
			</button>
		</div>
		<div class="lumina-popup-selector__list" bind:this={listEl}>
			{#if categoryItems.length === 0}
				<div class="lumina-popup-selector__empty">{$tStore('uiMessages.noSearchResults')}</div>
			{:else}
				{#each categoryItems as item, i}
					<button
						class="lumina-popup-selector__item"
						class:is-active={i === nav.activeIndex}
						onclick={() => selectItem(item)}
						onmouseenter={() => { if (!nav.isKeyboardNavigating) nav.activeIndex = i; }}
						onmousemove={() => { if (!nav.isKeyboardNavigating && nav.activeIndex !== i) nav.activeIndex = i; }}
						type="button"
					>
						<span class="lumina-popup-selector__item-icon" use:icon={getAttachmentIcon(item.type)}></span>
						<div class="lumina-popup-selector__item-info">
							<span class="lumina-popup-selector__item-name">{item.name}</span>
							{#if item.type === 'file' || item.type === 'folder' || item.type === 'canvas'}
								<span class="lumina-context-selector__item-path">{item.path}</span>
							{/if}
						</div>
						<span class="lumina-popup-selector__item-badge">{item.type}</span>
					</button>
				{/each}
			{/if}
		</div>
	{:else if view === 'url_input'}
		<div class="lumina-context-selector__url-input-area">
			<div class="lumina-popup-selector__header">
				<button class="lumina-context-selector__back-btn" onclick={() => { urlError = ''; view = 'categories'; activeCategory = null; }} type="button">
					<span use:icon={"arrow-left"}></span>
					<span>{$tStore('common.back')}</span>
				</button>
			</div>
			<div class="lumina-context-selector__url-input-wrap">
				<span class="lumina-context-selector__url-icon" use:icon={"globe"}></span>
				<input
					bind:this={urlInputEl}
					type="url"
					class="lumina-context-selector__url-input"
					class:is-invalid={Boolean(urlError)}
					aria-invalid={Boolean(urlError)}
					bind:value={urlText}
					placeholder={$tStore('settings.chat.context.urlInputPlaceholder')}
					oninput={() => {
						if (urlError) urlError = "";
					}}
					onkeydown={handleUrlKeydown}
				/>
				<button
					class="lumina-context-selector__url-submit"
					disabled={!urlText.trim()}
					onclick={submitUrl}
					type="button"
					aria-label="Submit URL"
				>
					<span use:icon={"corner-down-right"}></span>
				</button>
			</div>
			{#if urlError}
				<div class="lumina-context-selector__url-error" role="alert">{urlError}</div>
			{/if}
			<div class="lumina-context-selector__url-hint">{$tStore('settings.chat.context.urlInputPrompt')}</div>
		</div>
	{/if}
</div>

<style>
	.lumina-context-selector__header-title {
		font-size: 11px;
		font-weight: 600;
		color: var(--text-muted);
		text-transform: uppercase;
		letter-spacing: 0.5px;
	}

	.lumina-context-selector__back-btn {
		all: unset;
		display: flex;
		align-items: center;
		gap: 6px;
		font-size: 12px;
		color: var(--text-muted);
		cursor: pointer;
		padding: 2px 4px;
		border-radius: 4px;
		transition: color 0.1s, background-color 0.1s;
	}

	.lumina-context-selector__back-btn:hover {
		color: var(--text-normal);
		background: var(--background-modifier-hover);
	}

	.lumina-context-selector__back-btn:focus-visible {
		outline: 2px solid var(--interactive-accent);
		outline-offset: 1px;
	}

	.lumina-context-selector__back-btn :global(svg) {
		width: 14px;
		height: 14px;
	}

	.lumina-context-selector__item--category {
		padding: 10px 12px;
	}

	.lumina-context-selector__item-path {
		font-size: 10px;
		color: var(--text-muted);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.lumina-context-selector__item-arrow {
		font-size: 14px;
		color: var(--text-faint);
		flex-shrink: 0;
		margin-left: auto;
	}

	.lumina-popup-selector__item.is-active .lumina-context-selector__item-arrow {
		color: var(--interactive-accent);
	}

	/* URL Input Area */
	.lumina-context-selector__url-input-area {
		padding: 4px 0;
	}

	.lumina-context-selector__url-input-wrap {
		display: flex;
		align-items: center;
		padding: 8px 12px;
		gap: 8px;
	}

	.lumina-context-selector__url-icon {
		display: flex;
		align-items: center;
		color: var(--text-muted);
		flex-shrink: 0;
	}

	.lumina-context-selector__url-icon :global(svg) {
		width: 16px;
		height: 16px;
	}

	.lumina-context-selector__url-input {
		flex-grow: 1;
		border: 1px solid var(--background-modifier-border);
		border-radius: 4px;
		padding: 6px 8px;
		font-size: 12px;
		color: var(--text-normal);
		background: var(--background-secondary);
		outline: none;
	}

	.lumina-context-selector__url-input:focus {
		border-color: var(--interactive-accent);
		box-shadow: 0 0 0 1px var(--interactive-accent);
	}

	.lumina-context-selector__url-input.is-invalid {
		border-color: var(--text-error);
		box-shadow: 0 0 0 1px var(--text-error);
	}

	.lumina-context-selector__url-input::placeholder {
		color: var(--text-muted);
	}

	.lumina-context-selector__url-submit {
		all: unset;
		display: flex;
		align-items: center;
		justify-content: center;
		width: 28px;
		height: 28px;
		border-radius: 4px;
		cursor: pointer;
		color: var(--text-muted);
		flex-shrink: 0;
		transition: color 0.1s, background-color 0.1s;
	}

	.lumina-context-selector__url-submit:hover {
		color: var(--interactive-accent);
		background: var(--background-modifier-hover);
	}

	.lumina-context-selector__url-submit:focus-visible {
		outline: 2px solid var(--interactive-accent);
		outline-offset: 1px;
	}

	.lumina-context-selector__url-submit:disabled {
		opacity: 0.4;
		cursor: not-allowed;
		color: var(--text-faint);
		background: transparent;
	}

	.lumina-context-selector__url-submit :global(svg) {
		width: 16px;
		height: 16px;
	}

	.lumina-context-selector__url-error {
		font-size: 11px;
		color: var(--text-error);
		padding: 0 12px 4px;
	}

	.lumina-context-selector__url-hint {
		font-size: 10px;
		color: var(--text-faint);
		padding: 0 12px 8px;
	}
</style>
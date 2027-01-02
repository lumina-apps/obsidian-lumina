<script lang="ts">
	import { Platform } from 'obsidian';
	import { tStore } from '../../../../shared/locales/index';
	import { iconAction, readObsidianKeyboardHeight } from '../../../../shared/utils/domUtils';
	import { buildDiscoveryFilterQuery } from '../../utils/searchUtils';

	interface PopoverItem {
		kind: 'folder' | 'tag';
		value: string;
		selected: boolean;
	}

	const MAX_SUGGESTIONS_PER_GROUP = 50;
	const listboxId = `lumina-discovery-filter-listbox-${Math.random().toString(36).slice(2, 8)}`;

	let {
		searchQuery = $bindable(),
		filterQuery = $bindable(),
		folders = [],
		tags = [],
		onRefreshSuggestions,
	}: {
		searchQuery: string;
		filterQuery: string;
		folders?: string[];
		tags?: string[];
		onRefreshSuggestions?: () => void;
	} = $props();

	let selectedFolders = $state<string[]>([]);
	let selectedTags = $state<string[]>([]);
	let filterInput = $state('');
	let isPopoverOpen = $state(false);
	let activeIndex = $state(-1);
	let popoverStyle = $state('');

	let filterBoxEl = $state<HTMLDivElement | null>(null);
	let filterInputEl = $state<HTMLInputElement | null>(null);
	let popoverEl = $state<HTMLDivElement | null>(null);

	function isMobileEnv(): boolean {
		return typeof Platform !== 'undefined' && Boolean(Platform?.isMobile);
	}

	/**
	 * container-type / overflow 조상의 클리핑을 피하기 위해 팝오버를 document.body 직속으로 이동시키는 포털 액션
	 */
	function portalToBody(node: HTMLElement) {
		const targetDoc = node.ownerDocument ?? (typeof document !== 'undefined' ? document : null);
		if (targetDoc?.body) {
			targetDoc.body.appendChild(node);
		}
		return {
			destroy() {
				node.remove();
			},
		};
	}

	/** 선택된 칩과 자유 입력 텍스트를 `filterQuery`에 동기화합니다. */
	function syncFilterQuery(): void {
		filterQuery = buildDiscoveryFilterQuery(selectedFolders, selectedTags, filterInput);
	}

	// 외부에서 filterQuery가 빈 문자열로 초기화된 경우 내부 칩·입력 상태도 함께 정리
	$effect(() => {
		if (filterQuery === '' && (selectedFolders.length > 0 || selectedTags.length > 0 || filterInput !== '')) {
			selectedFolders = [];
			selectedTags = [];
			filterInput = '';
		}
	});

	const hasAnyFilter = $derived(
		selectedFolders.length > 0 || selectedTags.length > 0 || filterInput.trim().length > 0,
	);

	const selectedFolderSet = $derived(new Set(selectedFolders.map(f => f.toLowerCase())));
	const selectedTagSet = $derived(new Set(selectedTags.map(t => t.toLowerCase())));

	const trimmedFilterInput = $derived(filterInput.trim());
	const isTagOnlyQuery = $derived(trimmedFilterInput.startsWith('#'));
	const normalizedQuery = $derived(trimmedFilterInput.replace(/^#+/, '').toLowerCase());

	const matchedFolders = $derived.by((): string[] => {
		if (isTagOnlyQuery) return [];
		const list = normalizedQuery
			? folders.filter(f => f.toLowerCase().includes(normalizedQuery))
			: folders;
		return list.slice(0, MAX_SUGGESTIONS_PER_GROUP);
	});

	const matchedTags = $derived.by((): string[] => {
		const list = normalizedQuery
			? tags.filter(t => t.toLowerCase().includes(normalizedQuery))
			: tags;
		return list.slice(0, MAX_SUGGESTIONS_PER_GROUP);
	});

	const popoverItems = $derived.by((): PopoverItem[] => {
		const items: PopoverItem[] = [];
		for (const f of matchedFolders) {
			items.push({ kind: 'folder', value: f, selected: selectedFolderSet.has(f.toLowerCase()) });
		}
		for (const tag of matchedTags) {
			items.push({ kind: 'tag', value: tag, selected: selectedTagSet.has(tag.toLowerCase()) });
		}
		return items;
	});

	// 목록 길이가 줄어들 때 키보드 하이라이트 인덱스를 안전 범위로 보정
	$effect(() => {
		if (activeIndex >= popoverItems.length) {
			activeIndex = popoverItems.length - 1;
		}
	});

	function updatePopoverPosition(): void {
		if (!filterBoxEl || typeof window === 'undefined') return;
		const rect = filterBoxEl.getBoundingClientRect();
		const maxMenuHeight = 240;

		if (!isMobileEnv()) {
			const spaceBelow = window.innerHeight - rect.bottom - 8;
			const openUpward = spaceBelow < 150 && rect.top > spaceBelow;
			const top = openUpward
				? Math.max(8, rect.top - Math.min(maxMenuHeight, rect.top - 8) - 4)
				: rect.bottom + 4;
			const maxHeight = openUpward
				? Math.min(maxMenuHeight, Math.max(100, rect.top - 12))
				: Math.min(maxMenuHeight, Math.max(100, spaceBelow));
			const viewportWidth = window.innerWidth;
			const menuWidth =
				viewportWidth > 0
					? Math.min(Math.max(rect.width, 200), Math.max(140, viewportWidth - 16))
					: Math.max(rect.width, 200);
			const left =
				viewportWidth > 0
					? Math.max(8, Math.min(rect.left, viewportWidth - menuWidth - 8))
					: rect.left;
			popoverStyle = `top:${top}px;left:${left}px;width:${menuWidth}px;max-height:${maxHeight}px;`;
			return;
		}

		// 모바일: visualViewport 및 Obsidian --keyboard-height를 반영해 가상 키보드에 가리지 않게 배치
		const vv = window.visualViewport;
		const visibleTop = Math.max(0, vv?.offsetTop ?? 0);
		const vvBottom = vv ? vv.offsetTop + vv.height : window.innerHeight;
		const keyboardHeight = readObsidianKeyboardHeight();
		const obsidianBottom =
			keyboardHeight > 0
				? Math.max(visibleTop + 120, window.innerHeight - keyboardHeight)
				: window.innerHeight;
		const visibleBottom = Math.min(window.innerHeight, vvBottom, obsidianBottom);
		const spaceBelow = visibleBottom - rect.bottom - 8;
		const spaceAbove = rect.top - visibleTop - 8;
		const openUpward = spaceBelow < 150 && spaceAbove > spaceBelow;

		const viewportWidth = vv?.width && vv.width > 0 ? vv.width : window.innerWidth;
		const menuWidth =
			viewportWidth > 0
				? Math.min(Math.max(rect.width, 200), Math.max(140, viewportWidth - 16))
				: Math.max(rect.width, 200);
		const left =
			viewportWidth > 0
				? Math.max(8, Math.min(rect.left, viewportWidth - menuWidth - 8))
				: rect.left;
		const maxHeight = openUpward
			? Math.min(maxMenuHeight, Math.max(100, spaceAbove))
			: Math.min(maxMenuHeight, Math.max(100, spaceBelow));
		const top = openUpward
			? Math.max(visibleTop + 8, rect.top - maxHeight - 4)
			: rect.bottom + 4;
		popoverStyle = `top:${top}px;left:${left}px;width:${menuWidth}px;max-height:${maxHeight}px;`;
	}

	function openPopover(): void {
		onRefreshSuggestions?.();
		isPopoverOpen = true;
		activeIndex = -1;
		updatePopoverPosition();
	}

	function closePopover(): void {
		isPopoverOpen = false;
		activeIndex = -1;
	}

	function togglePopover(): void {
		if (isPopoverOpen) {
			closePopover();
		} else {
			openPopover();
			filterInputEl?.focus();
		}
	}

	function toggleFolderChip(folder: string): void {
		const lower = folder.toLowerCase();
		if (selectedFolderSet.has(lower)) {
			selectedFolders = selectedFolders.filter(f => f.toLowerCase() !== lower);
		} else {
			selectedFolders = [...selectedFolders, folder];
		}
		filterInput = '';
		syncFilterQuery();
		closePopover();
	}

	function toggleTagChip(tag: string): void {
		const cleaned = tag.replace(/^#+/, '');
		const lower = cleaned.toLowerCase();
		if (selectedTagSet.has(lower)) {
			selectedTags = selectedTags.filter(t => t.toLowerCase() !== lower);
		} else {
			selectedTags = [...selectedTags, cleaned];
		}
		filterInput = '';
		syncFilterQuery();
		closePopover();
	}

	function selectPopoverItem(item: PopoverItem): void {
		if (item.kind === 'folder') {
			toggleFolderChip(item.value);
		} else {
			toggleTagChip(item.value);
		}
	}

	function removeFolderChip(folder: string): void {
		const lower = folder.toLowerCase();
		selectedFolders = selectedFolders.filter(f => f.toLowerCase() !== lower);
		syncFilterQuery();
	}

	function removeTagChip(tag: string): void {
		const lower = tag.toLowerCase();
		selectedTags = selectedTags.filter(t => t.toLowerCase() !== lower);
		syncFilterQuery();
	}

	function clearAllFilters(): void {
		selectedFolders = [];
		selectedTags = [];
		filterInput = '';
		filterQuery = '';
		closePopover();
	}

	function handleFilterInput(e: Event): void {
		filterInput = (e.currentTarget as HTMLInputElement).value;
		syncFilterQuery();
		if (!isPopoverOpen) {
			openPopover();
		} else {
			activeIndex = -1;
			updatePopoverPosition();
		}
	}

	function handleFilterKeydown(e: KeyboardEvent): void {
		if (e.key === 'ArrowDown') {
			e.preventDefault();
			if (!isPopoverOpen) {
				openPopover();
			}
			if (popoverItems.length > 0) {
				activeIndex = (activeIndex + 1) % popoverItems.length;
			}
			return;
		}
		if (e.key === 'ArrowUp') {
			e.preventDefault();
			if (!isPopoverOpen) {
				openPopover();
			}
			if (popoverItems.length > 0) {
				activeIndex = activeIndex <= 0 ? popoverItems.length - 1 : activeIndex - 1;
			}
			return;
		}
		if (e.key === 'Enter' && isPopoverOpen && activeIndex >= 0 && activeIndex < popoverItems.length) {
			e.preventDefault();
			selectPopoverItem(popoverItems[activeIndex]);
			return;
		}
		if (e.key === 'Escape' && isPopoverOpen) {
			e.preventDefault();
			e.stopPropagation();
			closePopover();
			return;
		}
		if (e.key === 'Backspace' && filterInput === '') {
			if (selectedTags.length > 0) {
				selectedTags = selectedTags.slice(0, -1);
				syncFilterQuery();
			} else if (selectedFolders.length > 0) {
				selectedFolders = selectedFolders.slice(0, -1);
				syncFilterQuery();
			}
		}
	}

	// 팝오버가 열려 있는 동안 외부 클릭 닫기 및 리사이즈/스크롤 위치 동기화 등록
	$effect(() => {
		if (!isPopoverOpen || typeof document === 'undefined' || typeof window === 'undefined') return;

		const handlePointerDown = (e: Event) => {
			const target = e.target as Node | null;
			if (!target) return;
			if (filterBoxEl?.contains(target) || popoverEl?.contains(target)) {
				return;
			}
			closePopover();
		};
		const handleReposition = () => updatePopoverPosition();

		document.addEventListener('pointerdown', handlePointerDown, true);
		window.addEventListener('resize', handleReposition);
		window.addEventListener('scroll', handleReposition, true);
		window.visualViewport?.addEventListener('resize', handleReposition);
		window.visualViewport?.addEventListener('scroll', handleReposition);

		return () => {
			document.removeEventListener('pointerdown', handlePointerDown, true);
			window.removeEventListener('resize', handleReposition);
			window.removeEventListener('scroll', handleReposition, true);
			window.visualViewport?.removeEventListener('resize', handleReposition);
			window.visualViewport?.removeEventListener('scroll', handleReposition);
		};
	});
</script>

<div class="lumina-discovery__controls">
	<!-- 2줄: 볼트 전체 시맨틱 검색 -->
	<div class="lumina-discovery__field lumina-discovery__field--search">
		<span class="lumina-discovery__field-icon" use:iconAction={'search'}></span>
		<input
			type="text"
			class="lumina-discovery__search-input"
			placeholder={$tStore('discovery.searchPlaceholder')}
			bind:value={searchQuery}
		/>
		{#if searchQuery}
			<button
				type="button"
				class="lumina-discovery__clear-btn"
				aria-label={$tStore('common.clearSearch')}
				onclick={() => (searchQuery = '')}
			>
				<span use:iconAction={'x'}></span>
			</button>
		{/if}
	</div>

	<!-- 3줄: 폴더·태그 범위 필터 (자동 목록 팝오버 + 직접 입력 지원) -->
	<div
		class="lumina-discovery__field lumina-discovery__field--filter"
		class:is-open={isPopoverOpen}
		class:has-filter={hasAnyFilter}
		bind:this={filterBoxEl}
	>
		<span class="lumina-discovery__field-icon" use:iconAction={'filter'}></span>
		<input
			bind:this={filterInputEl}
			type="text"
			class="lumina-discovery__filter-input"
			role="combobox"
			aria-controls={listboxId}
			aria-expanded={isPopoverOpen}
			aria-autocomplete="list"
			aria-label={$tStore('discovery.filterPlaceholder')}
			placeholder={$tStore('discovery.filterPlaceholder')}
			value={filterInput}
			onfocus={openPopover}
			onclick={() => {
				if (!isPopoverOpen) openPopover();
			}}
			oninput={handleFilterInput}
			onkeydown={handleFilterKeydown}
		/>
		{#if hasAnyFilter}
			<button
				type="button"
				class="lumina-discovery__clear-btn"
				aria-label={$tStore('discovery.clearFilter')}
				onclick={clearAllFilters}
			>
				<span use:iconAction={'x'}></span>
			</button>
		{/if}
		<button
			type="button"
			class="lumina-discovery__dropdown-btn"
			class:is-open={isPopoverOpen}
			aria-label={$tStore('discovery.filterToggleList')}
			aria-expanded={isPopoverOpen}
			onmousedown={(e) => e.preventDefault()}
			onclick={togglePopover}
		>
			<span use:iconAction={'chevron-down'}></span>
		</button>
	</div>

	<!-- 선택된 폴더·태그 칩 목록 -->
	{#if selectedFolders.length > 0 || selectedTags.length > 0}
		<div class="lumina-discovery__filter-chips">
			{#each selectedFolders as folder (folder)}
				<span class="lumina-discovery__filter-chip lumina-discovery__filter-chip--folder">
					<span class="lumina-discovery__filter-chip-icon" use:iconAction={'folder'}></span>
					<span class="lumina-discovery__filter-chip-label">{folder}</span>
					<button
						type="button"
						class="lumina-discovery__filter-chip-remove"
						aria-label={`${$tStore('common.remove')} ${folder}`}
						onclick={() => removeFolderChip(folder)}
					>
						<span use:iconAction={'x'}></span>
					</button>
				</span>
			{/each}
			{#each selectedTags as tag (tag)}
				<span class="lumina-discovery__filter-chip lumina-discovery__filter-chip--tag">
					<span class="lumina-discovery__filter-chip-label">#{tag}</span>
					<button
						type="button"
						class="lumina-discovery__filter-chip-remove"
						aria-label={`${$tStore('common.remove')} #${tag}`}
						onclick={() => removeTagChip(tag)}
					>
						<span use:iconAction={'x'}></span>
					</button>
				</span>
			{/each}
		</div>
	{/if}
</div>

{#if isPopoverOpen}
	<div
		use:portalToBody
		bind:this={popoverEl}
		id={listboxId}
		class="lumina-discovery__filter-popover"
		role="listbox"
		style={popoverStyle}
	>
		{#if popoverItems.length === 0}
			<div class="lumina-discovery__filter-popover-empty">
				{$tStore('discovery.filterNoMatches')}
			</div>
		{:else}
			{#if matchedFolders.length > 0}
				<div class="lumina-discovery__filter-popover-group">
					<div class="lumina-discovery__filter-popover-title">
						<span use:iconAction={'folder'}></span>
						<span>{$tStore('discovery.filterFoldersSection')}</span>
					</div>
					{#each matchedFolders as folder, idx (folder)}
						{@const isSelected = selectedFolderSet.has(folder.toLowerCase())}
						<button
							type="button"
							role="option"
							aria-selected={isSelected}
							class="lumina-discovery__filter-option"
							class:is-active={activeIndex === idx}
							class:is-selected={isSelected}
							onmousedown={(e) => e.preventDefault()}
							onclick={() => toggleFolderChip(folder)}
						>
							<span class="lumina-discovery__filter-option-icon" use:iconAction={'folder'}></span>
							<span class="lumina-discovery__filter-option-text">{folder}</span>
							{#if isSelected}
								<span class="lumina-discovery__filter-option-check" use:iconAction={'check'}></span>
							{/if}
						</button>
					{/each}
				</div>
			{/if}

			{#if matchedTags.length > 0}
				<div class="lumina-discovery__filter-popover-group">
					<div class="lumina-discovery__filter-popover-title">
						<span use:iconAction={'hash'}></span>
						<span>{$tStore('discovery.filterTagsSection')}</span>
					</div>
					{#each matchedTags as tag, idx (tag)}
						{@const globalIdx = matchedFolders.length + idx}
						{@const isSelected = selectedTagSet.has(tag.toLowerCase())}
						<button
							type="button"
							role="option"
							aria-selected={isSelected}
							class="lumina-discovery__filter-option"
							class:is-active={activeIndex === globalIdx}
							class:is-selected={isSelected}
							onmousedown={(e) => e.preventDefault()}
							onclick={() => toggleTagChip(tag)}
						>
							<span class="lumina-discovery__filter-option-icon" use:iconAction={'hash'}></span>
							<span class="lumina-discovery__filter-option-text">{tag}</span>
							{#if isSelected}
								<span class="lumina-discovery__filter-option-check" use:iconAction={'check'}></span>
							{/if}
						</button>
					{/each}
				</div>
			{/if}
		{/if}
	</div>
{/if}

<style>
	.lumina-discovery__controls {
		display: flex;
		flex-direction: column;
		gap: 6px;
		padding: 8px;
		background: var(--background-secondary);
		border-bottom: 1px solid var(--background-modifier-border);
		flex-shrink: 0;
	}

	.lumina-discovery__field {
		display: flex;
		align-items: center;
		gap: 6px;
		min-height: 30px;
		padding: 2px 6px 2px 8px;
		border-radius: 6px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-primary);
		transition: border-color 0.15s ease, box-shadow 0.15s ease, background-color 0.15s ease;
	}

	.lumina-discovery__field--filter {
		background: var(--background-primary-alt, var(--background-primary));
	}

	.lumina-discovery__field--filter.has-filter {
		border-color: color-mix(in srgb, var(--interactive-accent) 45%, var(--background-modifier-border));
	}

	.lumina-discovery__field:focus-within,
	.lumina-discovery__field--filter.is-open {
		border-color: var(--interactive-accent);
		box-shadow: 0 0 0 1px color-mix(in srgb, var(--interactive-accent) 22%, transparent);
		background: var(--background-primary);
	}

	.lumina-discovery__field-icon {
		color: var(--text-muted);
		display: inline-flex;
		align-items: center;
		justify-content: center;
		flex-shrink: 0;
	}

	.lumina-discovery__field-icon :global(svg) {
		width: 14px;
		height: 14px;
	}

	.lumina-discovery__field--filter.has-filter .lumina-discovery__field-icon {
		color: var(--text-accent);
	}

	.lumina-discovery__search-input,
	.lumina-discovery__filter-input {
		flex: 1;
		min-width: 0;
		border: none;
		background: transparent;
		outline: none;
		box-shadow: none;
		padding: 2px 0;
		height: auto;
		font-size: 12.5px;
		color: var(--text-normal);
	}

	.lumina-discovery__search-input:focus,
	.lumina-discovery__filter-input:focus {
		box-shadow: none;
		border: none;
	}

	.lumina-discovery__search-input::placeholder,
	.lumina-discovery__filter-input::placeholder {
		color: var(--text-faint);
	}

	.lumina-discovery__clear-btn,
	.lumina-discovery__dropdown-btn {
		background: transparent;
		border: none;
		box-shadow: none;
		color: var(--text-muted);
		cursor: pointer;
		display: inline-flex;
		align-items: center;
		justify-content: center;
		padding: 3px;
		border-radius: 4px;
		height: auto;
		flex-shrink: 0;
		transition: color 0.15s ease, background-color 0.15s ease, transform 0.15s ease;
	}

	.lumina-discovery__clear-btn :global(svg),
	.lumina-discovery__dropdown-btn :global(svg) {
		width: 13px;
		height: 13px;
	}

	.lumina-discovery__clear-btn:hover,
	.lumina-discovery__dropdown-btn:hover {
		color: var(--text-normal);
		background: var(--background-modifier-hover);
	}

	.lumina-discovery__dropdown-btn.is-open {
		color: var(--text-accent);
		transform: rotate(180deg);
	}

	/* 선택된 필터 칩 */
	.lumina-discovery__filter-chips {
		display: flex;
		flex-wrap: wrap;
		gap: 4px;
		padding-top: 1px;
	}

	.lumina-discovery__filter-chip {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		max-width: 100%;
		padding: 2px 5px 2px 7px;
		border-radius: 999px;
		font-size: 11px;
		line-height: 1.3;
		border: 1px solid color-mix(in srgb, var(--interactive-accent) 30%, var(--background-modifier-border));
		background: color-mix(in srgb, var(--interactive-accent) 10%, var(--background-primary));
		color: var(--text-normal);
	}

	.lumina-discovery__filter-chip--tag {
		color: var(--text-accent);
	}

	.lumina-discovery__filter-chip-icon {
		display: inline-flex;
		align-items: center;
		color: var(--text-accent);
		flex-shrink: 0;
	}

	.lumina-discovery__filter-chip-icon :global(svg) {
		width: 11px;
		height: 11px;
	}

	.lumina-discovery__filter-chip-label {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.lumina-discovery__filter-chip-remove {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		border: none;
		background: transparent;
		box-shadow: none;
		color: var(--text-muted);
		cursor: pointer;
		padding: 1px;
		height: auto;
		border-radius: 50%;
		flex-shrink: 0;
	}

	.lumina-discovery__filter-chip-remove :global(svg) {
		width: 11px;
		height: 11px;
	}

	.lumina-discovery__filter-chip-remove:hover {
		color: var(--text-normal);
		background: var(--background-modifier-hover);
	}

	/* 포털 드롭다운 팝오버 (body 직속 마운트이므로 :global 사용) */
	:global(.lumina-discovery__filter-popover) {
		position: fixed;
		z-index: 1000;
		overflow-y: auto;
		background: var(--background-primary);
		border: 1px solid var(--background-modifier-border);
		border-radius: 8px;
		box-shadow: var(--shadow-s, 0 6px 20px rgba(0, 0, 0, 0.18));
		padding: 4px;
		display: flex;
		flex-direction: column;
		gap: 4px;
		font-family: var(--font-interface);
	}

	:global(.lumina-discovery__filter-popover-empty) {
		padding: 10px 8px;
		font-size: 12px;
		color: var(--text-muted);
		text-align: center;
	}

	:global(.lumina-discovery__filter-popover-group) {
		display: flex;
		flex-direction: column;
		gap: 1px;
	}

	:global(.lumina-discovery__filter-popover-group + .lumina-discovery__filter-popover-group) {
		border-top: 1px solid var(--background-modifier-border);
		padding-top: 4px;
	}

	:global(.lumina-discovery__filter-popover-title) {
		display: flex;
		align-items: center;
		gap: 5px;
		padding: 4px 8px 3px;
		font-size: 10.5px;
		font-weight: 700;
		text-transform: uppercase;
		letter-spacing: 0.4px;
		color: var(--text-muted);
	}

	:global(.lumina-discovery__filter-popover-title svg) {
		width: 11px;
		height: 11px;
	}

	:global(.lumina-discovery__filter-option) {
		display: flex;
		align-items: center;
		gap: 6px;
		width: 100%;
		padding: 5px 8px;
		border: none;
		border-radius: 5px;
		background: transparent;
		box-shadow: none;
		color: var(--text-normal);
		font-size: 12px;
		text-align: left;
		cursor: pointer;
		height: auto;
	}

	:global(.lumina-discovery__filter-option:hover),
	:global(.lumina-discovery__filter-option.is-active) {
		background: var(--background-modifier-hover);
	}

	:global(.lumina-discovery__filter-option.is-selected) {
		background: color-mix(in srgb, var(--interactive-accent) 12%, transparent);
		color: var(--text-accent);
		font-weight: 600;
	}

	:global(.lumina-discovery__filter-option-icon) {
		display: inline-flex;
		align-items: center;
		color: var(--text-muted);
		flex-shrink: 0;
	}

	:global(.lumina-discovery__filter-option.is-selected .lumina-discovery__filter-option-icon) {
		color: var(--text-accent);
	}

	:global(.lumina-discovery__filter-option-icon svg) {
		width: 12px;
		height: 12px;
	}

	:global(.lumina-discovery__filter-option-text) {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	:global(.lumina-discovery__filter-option-check) {
		display: inline-flex;
		align-items: center;
		color: var(--text-accent);
		flex-shrink: 0;
	}

	:global(.lumina-discovery__filter-option-check svg) {
		width: 13px;
		height: 13px;
	}

	/* 모바일 터치 입력 높이 및 버튼 타겟 보강 */
	:global(body.is-mobile) .lumina-discovery__controls {
		padding: 8px 10px;
		gap: 8px;
	}

	:global(body.is-mobile) .lumina-discovery__field {
		min-height: 36px;
		padding: 4px 8px 4px 10px;
	}

	:global(body.is-mobile) .lumina-discovery__search-input,
	:global(body.is-mobile) .lumina-discovery__filter-input {
		font-size: 13.5px;
	}

	:global(body.is-mobile) .lumina-discovery__clear-btn,
	:global(body.is-mobile) .lumina-discovery__dropdown-btn {
		width: 28px;
		height: 28px;
		padding: 0;
	}

	:global(body.is-mobile .lumina-discovery__filter-option) {
		min-height: 34px;
		padding: 6px 10px;
		font-size: 13px;
	}
</style>

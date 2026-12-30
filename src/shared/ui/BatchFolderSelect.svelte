<script lang="ts">
	import { Platform } from "obsidian";
	import { iconAction, readObsidianKeyboardHeight } from "../utils/domUtils";

	/** 현재 실행 환경이 모바일(iOS/Android)인지 동적으로 판별합니다. */
	function isMobileEnv(): boolean {
		return typeof Platform !== "undefined" && Boolean(Platform?.isMobile);
	}

	/**
	 * 배치 스튜디오 전용 폴더 선택 콤보박스.
	 * HTML 기본 datalist와 달리 이미 폴더가 선택된 상태에서 다시 열어도
	 * 항상 전체 폴더 목록을 먼저 보여주고, 직접 타이핑할 때만 필터링합니다.
	 */
	let {
		folders,
		value,
		placeholder = "",
		id = undefined,
		disabled = false,
		inputClass = "",
		onChange,
		onSelect = undefined,
		onEnter = undefined,
		onBlur = undefined,
	}: {
		folders: string[];
		value: string;
		placeholder?: string;
		id?: string;
		disabled?: boolean;
		inputClass?: string;
		onChange: (nextValue: string) => void;
		onSelect?: (selectedFolder: string) => void;
		onEnter?: () => void;
		onBlur?: () => void;
	} = $props();

	let rootEl = $state<HTMLDivElement | null>(null);
	let inputEl = $state<HTMLInputElement | null>(null);
	let menuEl = $state<HTMLDivElement | null>(null);
	let isOpen = $state(false);
	let isFiltering = $state(false);
	let activeIndex = $state(-1);
	let menuStyle = $state("");

	/**
	 * container-type / transform 조상의 containing block 영향을 받지 않도록
	 * 드롭다운 메뉴를 document.body 직속으로 이동시키는 포털 액션
	 */
	function portalToBody(node: HTMLElement) {
		const targetDoc = node.ownerDocument ?? (typeof document !== "undefined" ? document : null);
		if (targetDoc?.body) {
			targetDoc.body.appendChild(node);
		}
		return {
			destroy() {
				node.remove();
			},
		};
	}

	const filteredFolders = $derived.by(() => {
		if (!isFiltering) return folders;
		const query = value.trim().toLowerCase();
		if (!query) return folders;
		return folders.filter((folder) => folder.toLowerCase().includes(query));
	});

	function updateMenuPosition(): void {
		if (!rootEl || typeof window === "undefined") return;
		const rect = rootEl.getBoundingClientRect();
		const maxMenuHeight = 220;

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
					? Math.min(Math.max(rect.width, 180), Math.max(120, viewportWidth - 16))
					: Math.max(rect.width, 180);
			const left =
				viewportWidth > 0
					? Math.max(8, Math.min(rect.left, viewportWidth - menuWidth - 8))
					: rect.left;
			menuStyle = `top:${top}px;left:${left}px;width:${menuWidth}px;max-height:${maxHeight}px;`;
			return;
		}

		// 모바일: visualViewport 및 Obsidian --keyboard-height를 반영해 가상 키보드에 드롭다운이 가리지 않도록 배치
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
				? Math.min(Math.max(rect.width, 180), Math.max(120, viewportWidth - 16))
				: Math.max(rect.width, 180);
		const left =
			viewportWidth > 0
				? Math.max(8, Math.min(rect.left, viewportWidth - menuWidth - 8))
				: rect.left;

		if (openUpward && spaceAbove >= 96) {
			const bottom = Math.max(8, window.innerHeight - rect.top + 4);
			const maxHeight = Math.min(maxMenuHeight, Math.max(96, spaceAbove - 4));
			menuStyle = `bottom:${bottom}px;left:${left}px;width:${menuWidth}px;max-height:${maxHeight}px;`;
		} else if (spaceBelow >= 96) {
			const top = rect.bottom + 4;
			const maxHeight = Math.min(maxMenuHeight, Math.max(96, spaceBelow));
			menuStyle = `top:${top}px;left:${left}px;width:${menuWidth}px;max-height:${maxHeight}px;`;
		} else {
			const top = visibleTop + 8;
			const maxHeight = Math.min(maxMenuHeight, Math.max(96, visibleBottom - visibleTop - 16));
			menuStyle = `top:${top}px;left:${left}px;width:${menuWidth}px;max-height:${maxHeight}px;`;
		}
	}

	function openFullList(): void {
		if (disabled) return;
		isFiltering = false;
		activeIndex = folders.indexOf(value);
		updateMenuPosition();
		isOpen = true;
	}

	function closeList(): void {
		isOpen = false;
		isFiltering = false;
		activeIndex = -1;
	}

	function handleInput(e: Event): void {
		const nextVal = (e.currentTarget as HTMLInputElement).value;
		onChange(nextVal);
		isFiltering = true;
		activeIndex = -1;
		updateMenuPosition();
		isOpen = true;
	}

	function handleSelect(folder: string): void {
		onChange(folder);
		onSelect?.(folder);
		closeList();
	}

	function handleClear(e: MouseEvent): void {
		e.stopPropagation();
		if (disabled) return;
		onChange("");
		openFullList();
		if (!isMobileEnv()) {
			inputEl?.focus();
		}
	}

	function handleToggleBtn(e: MouseEvent): void {
		e.stopPropagation();
		if (disabled) return;
		if (isOpen) {
			closeList();
		} else {
			// 모바일에서는 화살표 버튼 탭 시 가상 키보드가 강제로 열리지 않도록 포커스 이동을 생략
			if (isMobileEnv() && typeof document !== "undefined" && document.activeElement === inputEl) {
				inputEl?.blur();
			}
			openFullList();
			if (!isMobileEnv()) {
				inputEl?.focus();
			}
		}
	}

	function handleKeydown(e: KeyboardEvent): void {
		if (disabled) return;
		if (e.key === "Escape") {
			if (isOpen) {
				e.preventDefault();
				closeList();
			}
			return;
		}
		if (e.key === "ArrowDown") {
			e.preventDefault();
			if (!isOpen) {
				openFullList();
				return;
			}
			if (filteredFolders.length > 0) {
				activeIndex = (activeIndex + 1) % filteredFolders.length;
			}
			return;
		}
		if (e.key === "ArrowUp") {
			e.preventDefault();
			if (!isOpen) {
				openFullList();
				return;
			}
			if (filteredFolders.length > 0) {
				activeIndex = (activeIndex - 1 + filteredFolders.length) % filteredFolders.length;
			}
			return;
		}
		if (e.key === "Enter") {
			if (isOpen && activeIndex >= 0 && activeIndex < filteredFolders.length) {
				e.preventDefault();
				handleSelect(filteredFolders[activeIndex]);
				return;
			}
			if (onEnter) {
				e.preventDefault();
				closeList();
				onEnter();
			}
		}
	}

	$effect(() => {
		if (!isOpen || typeof window === "undefined") return;
		const onReposition = () => updateMenuPosition();
		const onScroll = (ev: Event) => {
			const target = ev.target;
			if (menuEl && target instanceof Node && menuEl.contains(target)) return;
			updateMenuPosition();
		};
		const onOutsideEvent = (ev: Event) => {
			const target = ev.target as Node | null;
			if (!target) return;
			if (rootEl?.contains(target) || menuEl?.contains(target)) return;
			closeList();
		};
		const mobile = isMobileEnv();
		const vv = mobile ? window.visualViewport : null;
		const settleTimers: number[] = [];

		window.addEventListener("resize", onReposition);
		window.addEventListener("scroll", onScroll, true);
		document.addEventListener("mousedown", onOutsideEvent, true);
		if (mobile) {
			document.addEventListener("touchstart", onOutsideEvent, true);
			vv?.addEventListener("resize", onReposition);
			vv?.addEventListener("scroll", onReposition);
			// 모바일 가상 키보드 애니메이션 직후 위치를 재보정하기 위한 단발성 타이머
			settleTimers.push(
				window.setTimeout(onReposition, 120),
				window.setTimeout(onReposition, 320),
			);
		}
		return () => {
			window.removeEventListener("resize", onReposition);
			window.removeEventListener("scroll", onScroll, true);
			document.removeEventListener("mousedown", onOutsideEvent, true);
			if (mobile) {
				document.removeEventListener("touchstart", onOutsideEvent, true);
				vv?.removeEventListener("resize", onReposition);
				vv?.removeEventListener("scroll", onReposition);
				for (const timerId of settleTimers) {
					window.clearTimeout(timerId);
				}
			}
		};
	});
</script>

<div
	class="lumina-folder-select"
	class:is-disabled={disabled}
	bind:this={rootEl}
>
	<input
		bind:this={inputEl}
		{id}
		type="text"
		autocomplete="off"
		class={`lumina-folder-select__input ${inputClass}`.trim()}
		{disabled}
		{placeholder}
		{value}
		onfocus={openFullList}
		onclick={openFullList}
		oninput={handleInput}
		onkeydown={handleKeydown}
		onblur={() => onBlur?.()}
	/>

	<div class="lumina-folder-select__controls">
		{#if !disabled && value}
			<button
				type="button"
				class="lumina-folder-select__icon-btn"
				tabindex="-1"
				aria-label="Clear"
				onmousedown={(e) => e.preventDefault()}
				onclick={handleClear}
			>
				<span use:iconAction={"x"}></span>
			</button>
		{/if}
		<button
			type="button"
			class="lumina-folder-select__icon-btn"
			tabindex="-1"
			{disabled}
			aria-label="Toggle folders"
			onmousedown={(e) => e.preventDefault()}
			onclick={handleToggleBtn}
		>
			<span use:iconAction={isOpen ? "chevron-up" : "chevron-down"}></span>
		</button>
	</div>

	{#if isOpen && filteredFolders.length > 0}
		<div
			class="lumina-folder-select__menu lumina-scrollbar-thin"
			style={menuStyle}
			role="listbox"
			bind:this={menuEl}
			use:portalToBody
		>
			{#each filteredFolders as folder, idx (folder)}
				<button
					type="button"
					role="option"
					aria-selected={folder === value}
					class="lumina-folder-select__option"
					class:is-selected={folder === value}
					class:is-highlighted={idx === activeIndex}
					onmousedown={(e) => e.preventDefault()}
					onclick={() => handleSelect(folder)}
				>
					<span class="lumina-folder-select__option-icon" use:iconAction={"folder"}></span>
					<span class="lumina-folder-select__option-text">{folder}</span>
				</button>
			{/each}
		</div>
	{/if}
</div>

<style>
	.lumina-folder-select {
		position: relative;
		display: flex;
		align-items: center;
		flex: 1 1 0;
		min-width: 0;
		width: 100%;
	}

	.lumina-folder-select__input {
		box-sizing: border-box;
		width: 100%;
		min-width: 0;
		padding: 5px 48px 5px 8px;
		border: 1px solid var(--background-modifier-border);
		border-radius: 6px;
		background: var(--background-primary);
		color: var(--text-normal);
		font-size: 12px;
	}

	.lumina-folder-select__input:disabled {
		opacity: 0.55;
		cursor: not-allowed;
	}

	.lumina-folder-select__controls {
		position: absolute;
		right: 4px;
		top: 50%;
		transform: translateY(-50%);
		display: inline-flex;
		align-items: center;
		gap: 2px;
	}

	.lumina-folder-select__icon-btn {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 20px;
		height: 20px;
		padding: 0;
		border: none;
		border-radius: 4px;
		background: transparent;
		box-shadow: none;
		color: var(--text-muted);
		cursor: pointer;
	}

	.lumina-folder-select__icon-btn:hover:not(:disabled) {
		background: var(--background-modifier-hover);
		color: var(--text-normal);
	}

	.lumina-folder-select__icon-btn:disabled {
		opacity: 0.45;
		cursor: not-allowed;
	}

	.lumina-folder-select__icon-btn :global(svg) {
		width: 13px;
		height: 13px;
	}

	.lumina-folder-select__menu {
		position: fixed;
		z-index: 9999;
		display: flex;
		flex-direction: column;
		padding: 4px;
		border-radius: 6px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-primary);
		box-shadow: var(--shadow-s);
		overflow-y: auto;
	}

	.lumina-folder-select__option {
		display: flex;
		align-items: center;
		justify-content: flex-start;
		gap: 6px;
		width: 100%;
		padding: 5px 8px;
		border: none;
		border-radius: 4px;
		background: transparent;
		box-shadow: none;
		color: var(--text-normal);
		font-size: 12px;
		text-align: left;
		cursor: pointer;
	}

	.lumina-folder-select__option:hover,
	.lumina-folder-select__option.is-highlighted {
		background: var(--background-modifier-hover);
	}

	.lumina-folder-select__option.is-selected {
		background: color-mix(in srgb, var(--interactive-accent) 14%, transparent);
		color: var(--text-accent);
		font-weight: 600;
	}

	.lumina-folder-select__option-icon {
		display: inline-flex;
		flex-shrink: 0;
		color: var(--text-muted);
	}

	.lumina-folder-select__option-icon :global(svg) {
		width: 12px;
		height: 12px;
	}

	.lumina-folder-select__option-text {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	/* 모바일 Obsidian 기본 input/button 높이(--input-height)로 콤보박스 내부 버튼이 커지지 않도록 보정 및 터치 타겟·iOS 자동 줌 방지 확보 */
	:global(body.is-mobile) .lumina-folder-select__input {
		font-size: 16px;
		height: auto;
		min-height: 34px;
		padding: 5px 58px 5px 8px;
	}

	:global(body.is-mobile) .lumina-folder-select__icon-btn {
		width: 26px;
		height: 26px;
		min-height: 26px;
		padding: 0;
	}

	:global(body.is-mobile) .lumina-folder-select__menu {
		-webkit-overflow-scrolling: touch;
	}

	:global(body.is-mobile) .lumina-folder-select__option {
		min-height: 36px;
		padding: 8px 10px;
		font-size: 13px;
	}
</style>

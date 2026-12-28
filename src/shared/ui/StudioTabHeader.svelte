<script lang="ts">
	import { icon } from "../utils/iconAction";

	/** 스튜디오 상단 탭 아이템 정의 */
	export interface StudioTabItem<T extends string = string> {
		id: T;
		icon: string;
		label: string;
		/** 카운트·잠금 아이콘 등 라벨 뒤에 붙는 보조 텍스트 (예: "(3)", "🔒") */
		suffix?: string;
	}

	let {
		brandIcon,
		brandTitle,
		tabs,
		activeTabId,
		onSelectTab,
		headerClass = "",
		brandClass = "",
		brandIconClass = "",
		brandTitleClass = "",
		tabsClass = "",
		tabClass = "",
		tabIconClass = "",
	}: {
		brandIcon: string;
		brandTitle: string;
		tabs: readonly StudioTabItem[];
		activeTabId: string;
		onSelectTab: (id: string) => void;
		headerClass?: string;
		brandClass?: string;
		brandIconClass?: string;
		brandTitleClass?: string;
		tabsClass?: string;
		tabClass?: string;
		tabIconClass?: string;
	} = $props();
</script>

<header class={`lumina-studio-tab-header ${headerClass}`.trim()}>
	<div class={`lumina-studio-tab-header__brand ${brandClass}`.trim()}>
		<span
			class={`lumina-studio-tab-header__brand-icon ${brandIconClass}`.trim()}
			use:icon={brandIcon}
		></span>
		<h2 class={`lumina-studio-tab-header__brand-title ${brandTitleClass}`.trim()}>
			{brandTitle}
		</h2>
	</div>

	<div class={`lumina-studio-tab-header__tabs ${tabsClass}`.trim()}>
		{#each tabs as tab (tab.id)}
			<button
				type="button"
				class={`lumina-studio-tab-header__tab ${tabClass}`.trim()}
				data-tab={tab.id}
				class:is-active={activeTabId === tab.id}
				onclick={() => onSelectTab(tab.id)}
			>
				<span
					class={`lumina-studio-tab-header__tab-icon ${tabIconClass}`.trim()}
					use:icon={tab.icon}
				></span>
				<span>
					{tab.label}{#if tab.suffix}{` ${tab.suffix}`}{/if}
				</span>
			</button>
		{/each}
	</div>
</header>

<style>
	.lumina-studio-tab-header {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 10px;
		padding: 10px 16px;
		border-bottom: 1px solid var(--background-modifier-border);
		background: var(--background-secondary);
		flex-shrink: 0;
	}

	.lumina-studio-tab-header__brand {
		display: flex;
		align-items: center;
		gap: 8px;
	}

	.lumina-studio-tab-header__brand-icon {
		display: inline-flex;
		color: var(--interactive-accent);
	}

	.lumina-studio-tab-header__brand-title {
		margin: 0;
		font-size: 15px;
		font-weight: 600;
	}

	.lumina-studio-tab-header__tabs {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px;
	}

	.lumina-studio-tab-header__tab {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		padding: 5px 10px;
		border-radius: 6px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-primary);
		color: var(--text-muted);
		font-size: 12px;
		cursor: pointer;
	}

	.lumina-studio-tab-header__tab.is-active {
		border-color: var(--interactive-accent);
		background: var(--interactive-accent);
		color: var(--text-on-accent);
		font-weight: 600;
	}

	.lumina-studio-tab-header__tab-icon {
		display: inline-flex;
		align-items: center;
		width: 14px;
		height: 14px;
	}

	.lumina-studio-tab-header__tab-icon :global(svg) {
		width: 14px;
		height: 14px;
	}

	:global(body.is-mobile) .lumina-studio-tab-header__tab {
		padding: 4px 10px;
		line-height: 1.2;
	}
</style>

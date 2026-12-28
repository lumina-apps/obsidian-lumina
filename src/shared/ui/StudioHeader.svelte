<script lang="ts">
	import type { Snippet } from "svelte";
	import { icon } from "../utils/iconAction";

	let {
		iconName,
		title,
		subtitle,
		layout = "side-icon",
		actions,
		headerClass = "",
		mainClass = "",
		titleRowClass = "",
		titlesClass = "",
		iconClass = "",
		titleClass = "",
		subtitleClass = "",
		actionsClass = "",
	}: {
		iconName: string;
		title: string;
		subtitle: string;
		/** "side-icon": 좌측 아이콘 + 우측 제목/부제 (Capture, Voice) / "inline-icon": [아이콘+제목] 1줄 + 아래 부제 (Daily, Research) */
		layout?: "side-icon" | "inline-icon";
		actions?: Snippet;
		headerClass?: string;
		mainClass?: string;
		titleRowClass?: string;
		titlesClass?: string;
		iconClass?: string;
		titleClass?: string;
		subtitleClass?: string;
		actionsClass?: string;
	} = $props();
</script>

<header class={`lumina-studio-header is-${layout} ${headerClass}`.trim()}>
	{#if layout === "side-icon"}
		<div class={`lumina-studio-header__main ${mainClass}`.trim()}>
			<span
				class={`lumina-studio-header__icon ${iconClass}`.trim()}
				use:icon={iconName}
				aria-hidden="true"
			></span>
			<div class={`lumina-studio-header__titles ${titlesClass}`.trim()}>
				<h2 class={`lumina-studio-header__title ${titleClass}`.trim()}>{title}</h2>
				<p class={`lumina-studio-header__subtitle ${subtitleClass}`.trim()}>{subtitle}</p>
			</div>
		</div>
	{:else}
		<div class={`lumina-studio-header__main ${mainClass}`.trim()}>
			<div class={`lumina-studio-header__title-row ${titleRowClass}`.trim()}>
				<span
					class={`lumina-studio-header__icon ${iconClass}`.trim()}
					use:icon={iconName}
					aria-hidden="true"
				></span>
				<h2 class={`lumina-studio-header__title ${titleClass}`.trim()}>{title}</h2>
			</div>
			<p class={`lumina-studio-header__subtitle ${subtitleClass}`.trim()}>{subtitle}</p>
		</div>
	{/if}

	{#if actions}
		<div class={`lumina-studio-header__actions ${actionsClass}`.trim()}>
			{@render actions()}
		</div>
	{/if}
</header>

<style>
	.lumina-studio-header {
		display: flex;
		align-items: flex-start;
		justify-content: space-between;
		flex-wrap: wrap;
		gap: 10px 12px;
	}

	.lumina-studio-header__main {
		min-width: 0;
		flex: 1 1 200px;
	}

	.lumina-studio-header.is-side-icon .lumina-studio-header__main {
		display: flex;
		align-items: flex-start;
		gap: 10px;
	}

	.lumina-studio-header__title-row {
		display: flex;
		align-items: center;
		gap: 8px;
	}

	.lumina-studio-header__titles {
		min-width: 0;
	}

	.lumina-studio-header__icon {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		color: var(--interactive-accent);
		width: 20px;
		height: 20px;
		flex-shrink: 0;
	}

	.lumina-studio-header.is-side-icon .lumina-studio-header__icon {
		margin-top: 2px;
	}

	.lumina-studio-header__icon :global(svg) {
		width: 20px;
		height: 20px;
	}

	.lumina-studio-header__title {
		margin: 0;
		font-size: 1.2em;
		font-weight: 700;
		line-height: 1.25;
	}

	.lumina-studio-header__subtitle {
		margin: 2px 0 0;
		font-size: 0.85em;
		color: var(--text-muted);
		line-height: 1.35;
	}

	.lumina-studio-header__actions {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 6px;
		flex-shrink: 0;
		max-width: 100%;
	}
</style>

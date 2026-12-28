<script lang="ts">
	import { icon } from "../utils/iconAction";

	/** 스튜디오 헤더 우측 모델/STT 상태 칩 정의 */
	export interface StudioHeaderChip {
		text: string;
		title: string;
		icon?: string;
		accentIcon?: boolean;
		muted?: boolean;
		className?: string;
		iconClassName?: string;
		textClassName?: string;
	}

	let {
		chips,
		settingsTitle,
		onOpenSettings,
		wrap = false,
		chipMaxWidth = "220px",
		containerClass = "",
		chipClass = "",
		chipIconClass = "",
		chipTextClass = "",
		settingsBtnClass = "",
		settingsBtnIconClass = "",
	}: {
		chips: readonly StudioHeaderChip[];
		settingsTitle: string;
		onOpenSettings: () => void;
		wrap?: boolean;
		chipMaxWidth?: string;
		containerClass?: string;
		chipClass?: string;
		chipIconClass?: string;
		chipTextClass?: string;
		settingsBtnClass?: string;
		settingsBtnIconClass?: string;
	} = $props();
</script>

<div
	class={`lumina-studio-model-actions ${containerClass}`.trim()}
	class:is-wrap={wrap}
	style={`--lumina-studio-chip-max-width: ${chipMaxWidth};`}
>
	{#each chips as chip, idx (`${chip.text}-${idx}`)}
		<span
			class={`lumina-studio-model-chip ${chipClass} ${chip.className ?? ""}`.trim()}
			class:is-muted={chip.muted}
			title={chip.title}
		>
			{#if chip.icon}
				<span
					class={`lumina-studio-model-chip__icon ${chipIconClass} ${chip.iconClassName ?? ""}`.trim()}
					class:is-accent={chip.accentIcon}
					use:icon={chip.icon}
					aria-hidden="true"
				></span>
			{/if}
			<span
				class={`lumina-studio-model-chip__text ${chipTextClass} ${chip.textClassName ?? ""}`.trim()}
			>
				{chip.text}
			</span>
		</span>
	{/each}
	<button
		type="button"
		class={`lumina-studio-settings-btn ${settingsBtnClass}`.trim()}
		title={settingsTitle}
		aria-label={settingsTitle}
		onclick={onOpenSettings}
	>
		<span
			class={`lumina-studio-settings-btn__icon ${settingsBtnIconClass}`.trim()}
			use:icon={"settings"}
			aria-hidden="true"
		></span>
	</button>
</div>

<style>
	.lumina-studio-model-actions {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		max-width: 100%;
		flex-shrink: 0;
	}

	.lumina-studio-model-actions.is-wrap {
		flex-wrap: wrap;
	}

	.lumina-studio-model-chip {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		max-width: var(--lumina-studio-chip-max-width, 220px);
		padding: 3px 8px;
		border-radius: 999px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-secondary);
		color: var(--text-muted);
		font-size: 0.78em;
		font-family: var(--font-monospace);
	}

	.lumina-studio-model-chip.is-muted {
		font-family: inherit;
	}

	.lumina-studio-model-chip__icon,
	.lumina-studio-settings-btn__icon {
		display: inline-flex;
		align-items: center;
		flex-shrink: 0;
	}

	.lumina-studio-model-chip__icon :global(svg) {
		width: 12px;
		height: 12px;
	}

	.lumina-studio-model-chip__icon.is-accent :global(svg) {
		color: var(--text-accent);
	}

	.lumina-studio-model-chip__text {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	button.lumina-studio-settings-btn {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 28px;
		height: 28px;
		padding: 0;
		border-radius: 6px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-secondary);
		color: var(--text-muted);
		box-shadow: none;
		cursor: pointer;
	}

	button.lumina-studio-settings-btn:hover {
		color: var(--text-normal);
		background: var(--background-modifier-hover);
		box-shadow: none;
	}

	.lumina-studio-settings-btn__icon :global(svg) {
		width: 14px;
		height: 14px;
	}
</style>

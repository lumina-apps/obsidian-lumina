<script lang="ts">
	import { icon } from "../utils/iconAction";

	let {
		message,
		actionLabel,
		onAction,
		tone = "warning",
		iconName,
		role,
		bannerClass = "",
		iconClass = "",
		msgClass = "",
		btnClass = "",
	}: {
		message: string;
		actionLabel: string;
		onAction: () => void;
		tone?: "warning" | "info";
		iconName?: string;
		role?: "alert" | "status";
		bannerClass?: string;
		iconClass?: string;
		msgClass?: string;
		btnClass?: string;
	} = $props();

	const resolvedIcon = $derived(iconName ?? (tone === "info" ? "info" : "alert-triangle"));
	const resolvedRole = $derived(role ?? (tone === "info" ? "status" : "alert"));
</script>

<div
	class={`lumina-studio-model-warning is-${tone} ${bannerClass}`.trim()}
	role={resolvedRole}
>
	<span
		class={`lumina-studio-model-warning__icon ${iconClass}`.trim()}
		use:icon={resolvedIcon}
		aria-hidden="true"
	></span>
	<span class={`lumina-studio-model-warning__msg ${msgClass}`.trim()}>
		{message}
	</span>
	<button
		type="button"
		class={`lumina-studio-model-warning__btn ${btnClass}`.trim()}
		onclick={onAction}
	>
		{actionLabel}
	</button>
</div>

<style>
	.lumina-studio-model-warning {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 8px;
		padding: 8px 12px;
		border-radius: 8px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-secondary);
		font-size: 0.83em;
		line-height: 1.35;
		flex-shrink: 0;
	}

	.lumina-studio-model-warning.is-warning {
		border-color: color-mix(in srgb, var(--text-warning) 45%, transparent);
		background: color-mix(in srgb, var(--text-warning) 10%, var(--background-secondary));
	}

	.lumina-studio-model-warning__icon {
		display: inline-flex;
		align-items: center;
		flex-shrink: 0;
		color: var(--text-muted);
	}

	.lumina-studio-model-warning.is-warning .lumina-studio-model-warning__icon {
		color: var(--text-warning);
	}

	.lumina-studio-model-warning__icon :global(svg) {
		width: 15px;
		height: 15px;
	}

	.lumina-studio-model-warning__msg {
		flex: 1 1 200px;
		min-width: 0;
		color: var(--text-normal);
	}

	button.lumina-studio-model-warning__btn {
		flex-shrink: 0;
		cursor: pointer;
	}
</style>

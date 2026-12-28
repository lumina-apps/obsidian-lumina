<script lang="ts">
	let {
		inputId,
		label,
		placeholder,
		value,
		error,
		disabled = false,
		isCreatingStarter = false,
		pickBtnLabel,
		createStarterBtnLabel,
		switchFallbackBtnLabel,
		showTopDivider = true,
		barClass = "",
		actionBtnClass = "",
		inputClass = "",
		warnClass = "",
		switchBtnClass = "",
		onInput,
		onCommit,
		onPick,
		onCreateStarter,
		onSwitchFallback,
	}: {
		inputId?: string;
		label: string;
		placeholder: string;
		value: string;
		error: string | null;
		disabled?: boolean;
		isCreatingStarter?: boolean;
		pickBtnLabel: string;
		createStarterBtnLabel: string;
		switchFallbackBtnLabel?: string;
		showTopDivider?: boolean;
		barClass?: string;
		actionBtnClass?: string;
		inputClass?: string;
		warnClass?: string;
		switchBtnClass?: string;
		onInput: (path: string) => void;
		onCommit?: (path: string) => void;
		onPick?: () => void;
		onCreateStarter: () => void | Promise<void>;
		onSwitchFallback?: () => void;
	} = $props();

	let inputEl = $state<HTMLInputElement | null>(null);

	/** 긴 경로라도 입력칸 오른쪽 끝(파일명)이 잘리지 않고 바로 보이도록 스크롤 정렬 */
	function scrollInputToFilenameEnd(): void {
		if (!inputEl) return;
		if (typeof document !== "undefined" && document.activeElement === inputEl) return;
		inputEl.scrollLeft = inputEl.scrollWidth;
	}

	$effect(() => {
		void value;
		scrollInputToFilenameEnd();
	});
</script>

<div
	class={`lumina-tpl-path-bar ${barClass}`.trim()}
	class:has-top-divider={showTopDivider}
>
	<div class="lumina-tpl-path-bar__head">
		<label class="lumina-tpl-path-bar__label" for={inputId}>
			{label}
		</label>
		<div class="lumina-tpl-path-bar__actions">
			{#if onPick}
				<button
					type="button"
					class={`lumina-tpl-path-bar__btn ${actionBtnClass}`.trim()}
					{disabled}
					onclick={onPick}
				>
					{pickBtnLabel}
				</button>
			{/if}
			<button
				type="button"
				class={`lumina-tpl-path-bar__btn ${actionBtnClass}`.trim()}
				disabled={disabled || isCreatingStarter}
				onclick={() => void onCreateStarter()}
			>
				{createStarterBtnLabel}
			</button>
		</div>
	</div>

	<input
		bind:this={inputEl}
		id={inputId}
		type="text"
		class={`lumina-tpl-path-bar__input ${inputClass}`.trim()}
		class:is-invalid={Boolean(error)}
		aria-label={inputId ? undefined : label}
		aria-invalid={Boolean(error)}
		{disabled}
		title={value}
		{value}
		{placeholder}
		oninput={(ev) => onInput((ev.currentTarget as HTMLInputElement).value)}
		onblur={(ev) => {
			onCommit?.((ev.currentTarget as HTMLInputElement).value);
			scrollInputToFilenameEnd();
		}}
		onkeydown={(ev) => {
			if (ev.key === "Enter" && onCommit) {
				onCommit((ev.currentTarget as HTMLInputElement).value);
			}
		}}
	/>

	{#if error}
		<div class={`lumina-tpl-path-bar__warn ${warnClass}`.trim()} role="alert">
			<span>{error}</span>
			{#if onSwitchFallback && switchFallbackBtnLabel}
				<button
					type="button"
					class={`lumina-tpl-path-bar__switch ${switchBtnClass}`.trim()}
					{disabled}
					onclick={onSwitchFallback}
				>
					{switchFallbackBtnLabel}
				</button>
			{/if}
		</div>
	{/if}
</div>

<style>
	.lumina-tpl-path-bar {
		display: flex;
		flex-direction: column;
		gap: 6px;
		min-width: 0;
	}

	.lumina-tpl-path-bar.has-top-divider {
		padding-top: 6px;
		margin-top: 2px;
		border-top: 1px solid var(--background-modifier-border);
	}

	.lumina-tpl-path-bar__head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		flex-wrap: wrap;
		gap: 6px;
	}

	.lumina-tpl-path-bar__label {
		font-size: 11px;
		font-weight: 500;
		color: var(--text-muted);
	}

	.lumina-tpl-path-bar__actions {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		flex-shrink: 0;
	}

	.lumina-tpl-path-bar__input {
		width: 100%;
		min-width: 0;
		height: 28px;
		padding: 0 8px;
		border-radius: 6px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-primary);
		color: var(--text-normal);
		font-size: 11.5px;
		font-family: var(--font-monospace);
		box-sizing: border-box;
	}

	.lumina-tpl-path-bar__input.is-invalid {
		border-color: var(--text-warning);
	}

	.lumina-tpl-path-bar__input:disabled,
	button.lumina-tpl-path-bar__switch:disabled {
		opacity: 0.55;
		cursor: not-allowed;
	}

	button.lumina-tpl-path-bar__btn {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		height: 24px;
		padding: 0 8px;
		border-radius: 6px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-primary);
		color: var(--text-normal);
		font-size: 11px;
		cursor: pointer;
		box-shadow: none;
		white-space: nowrap;
	}

	button.lumina-tpl-path-bar__btn:hover:not(:disabled) {
		background: var(--background-modifier-hover);
	}

	button.lumina-tpl-path-bar__btn:disabled {
		opacity: 0.6;
		cursor: not-allowed;
	}

	.lumina-tpl-path-bar__warn {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px;
		padding: 5px 8px;
		border-radius: 6px;
		font-size: 11.5px;
		line-height: 1.35;
		color: var(--text-warning);
		border: 1px solid color-mix(in srgb, var(--text-warning) 45%, transparent);
		background: color-mix(in srgb, var(--text-warning) 10%, var(--background-primary));
	}

	button.lumina-tpl-path-bar__switch {
		padding: 0;
		height: auto;
		border: none;
		background: transparent;
		box-shadow: none;
		color: var(--interactive-accent);
		font-size: inherit;
		font-weight: 600;
		text-decoration: underline;
		cursor: pointer;
	}
</style>

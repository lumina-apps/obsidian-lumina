<script lang="ts">
	import { tStore } from "../../../shared/locales/index";

	let {
		customTemplatePath,
		customTemplateError,
		disabled = false,
		isCreatingStarter = false,
		onPathInput,
		onPathCommit,
		onPickCustomTemplate,
		onCreateStarterTemplate,
		onSwitchToClean,
	}: {
		customTemplatePath: string;
		customTemplateError: string | null;
		disabled?: boolean;
		isCreatingStarter?: boolean;
		onPathInput: (path: string) => void;
		onPathCommit: (path: string) => void;
		onPickCustomTemplate: () => void;
		onCreateStarterTemplate: () => void | Promise<void>;
		onSwitchToClean: () => void;
	} = $props();

	let inputEl = $state<HTMLInputElement | null>(null);

	/** 긴 경로라도 입력칸 오른쪽 끝(파일명)이 잘리지 않고 바로 보이도록 스크롤 정렬 */
	function scrollInputToFilenameEnd(): void {
		if (!inputEl) return;
		if (typeof document !== "undefined" && document.activeElement === inputEl) return;
		inputEl.scrollLeft = inputEl.scrollWidth;
	}

	$effect(() => {
		void customTemplatePath;
		scrollInputToFilenameEnd();
	});
</script>

<div class="lumina-vs-custom-tpl-bar">
	<div class="lumina-vs-custom-tpl-head">
		<label class="lumina-vs-custom-tpl-label" for="lumina-vs-custom-tpl-input">
			{$tStore("voiceNote.customTemplate.pathLabel")}
		</label>
		<div class="lumina-vs-custom-tpl-actions">
			<button
				type="button"
				class="lumina-vs-custom-tpl-btn"
				{disabled}
				onclick={onPickCustomTemplate}
			>
				{$tStore("voiceNote.customTemplate.pickBtn")}
			</button>
			<button
				type="button"
				class="lumina-vs-custom-tpl-btn"
				disabled={disabled || isCreatingStarter}
				onclick={() => void onCreateStarterTemplate()}
			>
				{$tStore("voiceNote.customTemplate.createStarterShortBtn")}
			</button>
		</div>
	</div>

	<input
		bind:this={inputEl}
		id="lumina-vs-custom-tpl-input"
		type="text"
		class="lumina-vs-custom-tpl-input"
		class:is-invalid={Boolean(customTemplateError)}
		aria-invalid={Boolean(customTemplateError)}
		{disabled}
		title={customTemplatePath}
		value={customTemplatePath}
		placeholder={$tStore("voiceNote.customTemplate.pathPlaceholder")}
		oninput={(ev) => onPathInput((ev.currentTarget as HTMLInputElement).value)}
		onblur={(ev) => {
			onPathCommit((ev.currentTarget as HTMLInputElement).value);
			scrollInputToFilenameEnd();
		}}
		onkeydown={(ev) => {
			if (ev.key === "Enter") {
				onPathCommit((ev.currentTarget as HTMLInputElement).value);
			}
		}}
	/>

	{#if customTemplateError}
		<div class="lumina-vs-custom-tpl-warn" role="alert">
			<span>{customTemplateError}</span>
			<button
				type="button"
				class="lumina-vs-custom-tpl-switch"
				{disabled}
				onclick={onSwitchToClean}
			>
				{$tStore("voiceNote.customTemplate.switchToCleanBtn")}
			</button>
		</div>
	{/if}
</div>

<style>
	.lumina-vs-custom-tpl-bar {
		display: flex;
		flex-direction: column;
		gap: 6px;
		padding-top: 6px;
		margin-top: 2px;
		border-top: 1px solid var(--background-modifier-border);
	}

	.lumina-vs-custom-tpl-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		flex-wrap: wrap;
		gap: 6px;
	}

	.lumina-vs-custom-tpl-label {
		font-size: 11px;
		font-weight: 500;
		color: var(--text-muted);
	}

	.lumina-vs-custom-tpl-actions {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		flex-shrink: 0;
	}

	.lumina-vs-custom-tpl-input {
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

	.lumina-vs-custom-tpl-input.is-invalid {
		border-color: var(--text-warning);
	}

	.lumina-vs-custom-tpl-input:disabled,
	button.lumina-vs-custom-tpl-switch:disabled {
		opacity: 0.55;
		cursor: not-allowed;
	}

	button.lumina-vs-custom-tpl-btn {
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

	button.lumina-vs-custom-tpl-btn:hover:not(:disabled) {
		background: var(--background-modifier-hover);
	}

	button.lumina-vs-custom-tpl-btn:disabled {
		opacity: 0.6;
		cursor: not-allowed;
	}

	.lumina-vs-custom-tpl-warn {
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

	button.lumina-vs-custom-tpl-switch {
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

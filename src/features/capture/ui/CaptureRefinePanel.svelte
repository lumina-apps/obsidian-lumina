<script lang="ts">
	import { tick } from "svelte";
	import { tStore } from "../../../shared/locales/index";
	import { icon } from "../../../shared/utils/iconAction";
	import { isImeComposingEvent } from "../../../shared/utils/imeUtils";

	let {
		isSaving,
		isManuallyEdited,
		hasPreviousDraft,
		resetToken,
		onRegenerate,
		onRestorePrevious,
	}: {
		isSaving: boolean;
		isManuallyEdited: boolean;
		hasPreviousDraft: boolean;
		resetToken: number;
		onRegenerate: (instruction: string) => void;
		onRestorePrevious: () => void;
	} = $props();

	let customInstruction = $state("");
	let showRefinePanel = $state(false);
	let refineInputEl = $state<HTMLInputElement | null>(null);

	// 상위 셸에서 "새 캡처" 리셋이 트리거되면 재작성 패널 상태를 초기화합니다.
	let lastResetToken = $state<number | null>(null);
	$effect(() => {
		if (lastResetToken === null) {
			lastResetToken = resetToken;
			return;
		}
		if (resetToken !== lastResetToken) {
			lastResetToken = resetToken;
			customInstruction = "";
			showRefinePanel = false;
		}
	});

	function handleSelectRefinePreset(presetText: string): void {
		customInstruction = presetText;
		void tick().then(() => {
			refineInputEl?.focus();
			refineInputEl?.select();
		});
	}

	function handleApplyCustomInstruction(): void {
		const text = customInstruction.trim();
		if (!text || isSaving) return;
		customInstruction = "";
		showRefinePanel = false;
		onRegenerate(text);
	}
</script>

<div class="lumina-capture-refine-section">
	<div class="lumina-capture-refine-toggle-bar">
		<button
			type="button"
			class="lumina-capture-refine-toggle"
			aria-expanded={showRefinePanel}
			disabled={isSaving}
			onclick={() => {
				showRefinePanel = !showRefinePanel;
				if (showRefinePanel) {
					void tick().then(() => refineInputEl?.focus());
				}
			}}
		>
			<span class="lumina-capture-btn-icon" use:icon={"sparkles"}></span>
			<span>{$tStore("sourceCapture.refine.toggleBtn")}</span>
			<span
				class="lumina-capture-btn-icon"
				use:icon={showRefinePanel ? "chevron-up" : "chevron-down"}
			></span>
		</button>
		{#if hasPreviousDraft}
			<button
				type="button"
				class="lumina-capture-btn-sm"
				disabled={isSaving}
				onclick={onRestorePrevious}
			>
				{$tStore("sourceCapture.refine.restorePrevBtn")}
			</button>
		{/if}
	</div>

	{#if showRefinePanel}
		<div class="lumina-capture-refine-panel">
			<div class="lumina-capture-refine-presets">
				<button
					type="button"
					class="lumina-capture-btn-sm lumina-capture-refine-preset"
					disabled={isSaving}
					onclick={() =>
						handleSelectRefinePreset($tStore("sourceCapture.refine.shorterPrompt"))}
				>
					{$tStore("sourceCapture.refine.shorter")}
				</button>
				<button
					type="button"
					class="lumina-capture-btn-sm lumina-capture-refine-preset"
					disabled={isSaving}
					onclick={() =>
						handleSelectRefinePreset($tStore("sourceCapture.refine.detailedPrompt"))}
				>
					{$tStore("sourceCapture.refine.detailed")}
				</button>
			</div>
			<div class="lumina-capture-refine-row">
				<input
					bind:this={refineInputEl}
					type="text"
					class="lumina-capture-refine-input"
					bind:value={customInstruction}
					disabled={isSaving}
					placeholder={$tStore("sourceCapture.refine.customPlaceholder")}
					onkeydown={(e) => {
						if (e.key === "Enter" && !isImeComposingEvent(e) && customInstruction.trim()) {
							e.preventDefault();
							handleApplyCustomInstruction();
						}
					}}
				/>
				<button
					type="button"
					class="lumina-capture-btn-sm mod-cta lumina-capture-refine-apply"
					disabled={isSaving || !customInstruction.trim()}
					onclick={handleApplyCustomInstruction}
				>
					{$tStore("sourceCapture.refine.applyBtn")}
				</button>
			</div>
			{#if isManuallyEdited}
				<div class="lumina-capture-refine-warn">
					{$tStore("sourceCapture.refine.manualEditWarn")}
				</div>
			{/if}
		</div>
	{/if}
</div>

<style>
	.lumina-capture-refine-section {
		display: flex;
		flex-direction: column;
		gap: 6px;
	}

	.lumina-capture-refine-toggle-bar {
		display: flex;
		align-items: center;
		justify-content: space-between;
		flex-wrap: wrap;
		gap: 6px;
	}

	button.lumina-capture-refine-toggle {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		height: auto;
		padding: 3px 6px;
		border: none;
		background: transparent;
		box-shadow: none;
		color: var(--text-muted);
		font-size: 0.8em;
		cursor: pointer;
	}

	button.lumina-capture-refine-toggle:hover {
		color: var(--text-normal);
		box-shadow: none;
	}

	.lumina-capture-refine-panel {
		display: flex;
		flex-direction: column;
		gap: 6px;
		padding: 8px 10px;
		border-radius: 6px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-secondary);
	}

	.lumina-capture-refine-presets {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
	}

	.lumina-capture-refine-row {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
		align-items: center;
	}

	.lumina-capture-refine-input {
		flex: 1;
		min-width: 140px;
		font-size: 0.84em;
	}

	.lumina-capture-refine-warn {
		font-size: 0.78em;
		color: var(--text-warning);
	}
</style>

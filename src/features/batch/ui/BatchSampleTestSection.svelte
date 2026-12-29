<script lang="ts">
	import type { TFile } from "obsidian";
	import { patchBatchState } from "../../../core/store/batchStore";
	import { tStore } from "../../../shared/locales/index";
	import type {
		BatchDiffLine,
		BatchProposedChange,
	} from "../../../shared/types/batch.types";
	import BatchDiffPreview from "../../../shared/ui/BatchDiffPreview.svelte";
	import { icon } from "../../../shared/utils/iconAction";

	let {
		resolvedMatchedFiles,
		sampleFilePath,
		sampleRunning,
		sampleError,
		sampleNoChanges,
		sampleResult,
		sampleLineDiff,
		isRunningOrPaused,
		isSummaryFiltering = false,
		onRunSampleTest,
	}: {
		resolvedMatchedFiles: TFile[];
		sampleFilePath: string;
		sampleRunning: boolean;
		sampleError: string | null;
		sampleNoChanges: boolean;
		sampleResult: BatchProposedChange | null;
		sampleLineDiff: BatchDiffLine[];
		isRunningOrPaused: boolean;
		isSummaryFiltering?: boolean;
		onRunSampleTest: () => void;
	} = $props();

	const visibleSampleFiles = $derived(resolvedMatchedFiles.slice(0, 100));
	const effectiveSamplePath = $derived(
		visibleSampleFiles.some((f) => f.path === sampleFilePath)
			? sampleFilePath
			: (visibleSampleFiles[0]?.path ?? ""),
	);
</script>

<!-- 1개 샘플 테스트 영역 -->
<div class="lumina-batch-sample-box">
	<div class="lumina-batch-sample-box__controls">
		<select
			class="dropdown lumina-batch-select"
			disabled={visibleSampleFiles.length === 0 || sampleRunning || isRunningOrPaused || isSummaryFiltering}
			value={effectiveSamplePath}
			onchange={(e) =>
				patchBatchState({
					sampleFilePath: (e.currentTarget as HTMLSelectElement).value,
					sampleResult: null,
					sampleNoChanges: false,
					sampleError: null,
				})}
		>
			{#if visibleSampleFiles.length === 0}
				<option value="">{$tStore("batchStudio.sample.noTargetNotes")}</option>
			{:else}
				{#each visibleSampleFiles as f (f.path)}
					<option value={f.path}>{f.path}</option>
				{/each}
			{/if}
		</select>

		<button
			type="button"
			class="lumina-batch-btn"
			title={$tStore("batchStudio.sample.previewOnlyHint")}
			disabled={
				visibleSampleFiles.length === 0 ||
				sampleRunning ||
				isRunningOrPaused ||
				isSummaryFiltering
			}
			onclick={onRunSampleTest}
		>
			<span class="lumina-batch-tab-icon" use:icon={"play"}></span>
			<span>
				{sampleRunning
					? $tStore("batchStudio.sample.runningSample")
					: $tStore("batchStudio.sample.runSampleBtn")}
			</span>
		</button>
	</div>
	<div class="lumina-batch-sample-hint">
		{$tStore("batchStudio.sample.previewOnlyHint")}
	</div>

	{#if sampleError}
		<div class="lumina-batch-sample-msg is-error">
			{$tStore("batchStudio.sample.sampleError", { error: sampleError })}
		</div>
	{:else if sampleNoChanges}
		<div class="lumina-batch-sample-msg">
			{$tStore("batchStudio.sample.sampleNoChanges")}
		</div>
	{:else if sampleResult}
		<div class="lumina-batch-sample-preview">
			{#if sampleResult.kind === "frontmatter"}
				{#if sampleResult.customFmKey}
					<div>
						<strong>{sampleResult.customFmKey}:</strong>
						<span>{sampleResult.afterCustomFmVal}</span>
					</div>
				{:else}
					{#if sampleResult.afterTags}
						<div class="lumina-batch-sample-row">
							<span class="lumina-batch-sample-key">tags:</span>
							<div class="lumina-batch-tag-list">
								{#each sampleResult.afterTags as tag, idx (`${tag}-${idx}`)}
									<span class="lumina-batch-tag-pill">#{tag}</span>
								{/each}
							</div>
						</div>
					{/if}
					{#if sampleResult.afterDescription}
						<div class="lumina-batch-sample-row">
							<span class="lumina-batch-sample-key">description:</span>
							<span>{sampleResult.afterDescription}</span>
						</div>
					{/if}
				{/if}
			{:else if sampleResult.kind === "move"}
				<div class="lumina-batch-sample-row">
					<span class="lumina-batch-sample-key">→</span>
					<span>
						{sampleResult.moveFromPath} → <strong>{sampleResult.moveToPath}</strong>
						{#if sampleResult.moveReason}
							({sampleResult.moveReason})
						{/if}
					</span>
				</div>
			{:else}
				<BatchDiffPreview
					lines={sampleLineDiff}
					onlyChanged
					maxLines={10}
					compact
					variant="batch"
				/>
			{/if}
		</div>
	{/if}
</div>

<style>
	select.lumina-batch-select {
		box-sizing: border-box;
		width: 100%;
		min-width: 0;
		height: var(--input-height, 30px);
		padding-inline: 8px 28px;
		border-radius: 6px;
		border: 1px solid var(--background-modifier-border);
		background-color: var(--interactive-normal);
		color: var(--text-normal);
		font-size: 12px;
		box-shadow: none;
		text-overflow: ellipsis;
		cursor: pointer;
		transition: border-color 0.15s ease, background-color 0.15s ease;
	}

	select.lumina-batch-select:hover:not(:disabled) {
		border-color: var(--background-modifier-border-hover);
		background-color: var(--interactive-hover);
	}

	select.lumina-batch-select:focus-visible {
		outline: none;
		border-color: var(--interactive-accent);
		box-shadow: 0 0 0 2px color-mix(in srgb, var(--interactive-accent) 20%, transparent);
	}

	select.lumina-batch-select:disabled {
		opacity: 0.55;
		cursor: not-allowed;
	}

	.lumina-batch-sample-box {
		display: flex;
		flex-direction: column;
		gap: 8px;
		padding-top: 8px;
		border-top: 1px dashed var(--background-modifier-border);
	}

	.lumina-batch-sample-box__controls {
		display: flex;
		gap: 8px;
	}

	.lumina-batch-sample-box__controls button:disabled {
		opacity: 0.55;
		cursor: not-allowed;
	}

	.lumina-batch-sample-hint {
		font-size: 11px;
		color: var(--text-muted);
	}

	.lumina-batch-sample-preview {
		padding: 8px;
		border-radius: 6px;
		background: var(--background-primary);
		border: 1px solid var(--background-modifier-border);
		font-size: 12px;
		max-height: 120px;
		overflow-y: auto;
	}

	.lumina-batch-sample-row {
		display: flex;
		align-items: flex-start;
		gap: 6px;
		margin-bottom: 4px;
	}

	.lumina-batch-sample-key {
		font-family: var(--font-monospace);
		font-size: 11px;
		color: var(--text-muted);
	}

	.lumina-batch-sample-msg {
		font-size: 12px;
		color: var(--text-muted);
	}

	.lumina-batch-sample-msg.is-error {
		color: var(--text-error);
	}

	.lumina-batch-tag-list {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
	}

	.lumina-batch-tag-pill {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		padding: 2px 8px;
		border-radius: 999px;
		background: rgba(var(--color-accent-rgb, 139, 92, 246), 0.14);
		color: var(--interactive-accent);
		font-size: 12px;
		font-weight: 500;
	}

	:global(body.is-mobile) select.lumina-batch-select {
		height: auto;
		min-height: 30px;
		padding-block: 4px;
		padding-inline: 8px 30px;
	}
</style>

<script lang="ts">
	import { onDestroy } from "svelte";
	import { researchStore } from "../../../core/store/researchStore";
	import { tStore } from "../../../shared/locales/index";
	import type { ResearchPhase } from "../../../shared/types/research.types";
	import { useAutoScroll } from "../../../shared/utils/useAutoScroll.svelte.ts";
	import type { ResearchController } from "../researchController";

	let { controller }: { controller: ResearchController } = $props();

	const state = $derived($researchStore);

	const STEPS: Array<{ key: ResearchPhase; labelKey: string }> = [
		{ key: "plan-review", labelKey: "deepResearch.progress.stepPlan" },
		{ key: "collecting", labelKey: "deepResearch.progress.stepCollect" },
		{ key: "gap-analyzing", labelKey: "deepResearch.progress.stepGap" },
		{ key: "synthesizing", labelKey: "deepResearch.progress.stepSynthesize" },
		{ key: "verifying", labelKey: "deepResearch.progress.stepVerify" },
	];

	function stepIndex(phase: ResearchPhase): number {
		const idx = STEPS.findIndex((s) => s.key === phase);
		return idx === -1 ? 0 : idx;
	}

	const currentIdx = $derived(stepIndex(state.phase));
	const canStopAndSynthesize = $derived(
		(state.phase === "collecting" || state.phase === "gap-analyzing") &&
			state.evidence.length > 0 &&
			!state.stopAndSynthesizeRequested,
	);
	const hasStreaming = $derived(Boolean(state.streamingMarkdown));
	let logOpen = $state(true);
	let prevHasStreaming: boolean | null = null;
	let streamingBoxEl = $state<HTMLDivElement | null>(null);
	const streamingAutoScroll = useAutoScroll(() => streamingBoxEl);

	$effect(() => {
		if (prevHasStreaming === null || hasStreaming !== prevHasStreaming) {
			logOpen = !hasStreaming;
			if (hasStreaming) {
				streamingAutoScroll.resetUserScrolledUp();
			}
			prevHasStreaming = hasStreaming;
		}
	});

	// 실시간 초안 스트리밍 중 사용자가 위로 스크롤하지 않았다면 하단으로 자동 스크롤합니다.
	$effect(() => {
		const streamingText = state.streamingMarkdown;
		if (!streamingText) return;
		void streamingAutoScroll.scrollToBottomIfPinned("instant");
	});

	onDestroy(() => {
		streamingAutoScroll.destroy();
	});
</script>

<div class="lumina-progress-pane">
	<div class="lumina-stepper">
		{#each STEPS as step, i (step.key)}
			<div
				class="lumina-step"
				class:is-done={i < currentIdx}
				class:is-active={i === currentIdx}
			>
				<span class="lumina-step-dot">{i < currentIdx ? "✓" : i + 1}</span>
				<span class="lumina-step-label">{$tStore(step.labelKey)}</span>
			</div>
		{/each}
	</div>

	<div class="lumina-progress-status">
		<div class="lumina-progress-row">
			<span class="lumina-spinner"></span>
			<span class="lumina-progress-msg">{state.progressMessage}</span>
		</div>
		<div class="lumina-progress-actions">
			{#if canStopAndSynthesize}
				<button
					type="button"
					class="mod-cta"
					onclick={() => controller.stopAndSynthesizeNow()}
				>
					{$tStore("deepResearch.progress.stopAndWriteBtn")}
				</button>
			{/if}
			<button type="button" onclick={() => controller.cancelActiveRun()}>
				{$tStore("common.cancel")}
			</button>
		</div>
	</div>

	{#if state.streamingMarkdown}
		<div
			class="lumina-streaming-box"
			bind:this={streamingBoxEl}
			onscroll={streamingAutoScroll.handleScroll}
		>
			<div class="lumina-streaming-label">{$tStore("deepResearch.progress.liveDraftLabel")}</div>
			<pre class="lumina-streaming-pre">{state.streamingMarkdown}</pre>
		</div>
	{/if}

	{#if state.progressLog.length > 0}
		<details
			class="lumina-progress-log"
			class:is-compact-log={hasStreaming}
			bind:open={logOpen}
		>
			<summary>{$tStore("deepResearch.progress.logSummary", { count: state.progressLog.length })}</summary>
			<ul>
				{#each [...state.progressLog].reverse() as entry (entry.id)}
					<li>
						{#if entry.round}
							<span class="lumina-log-round">R{entry.round}</span>
						{/if}
						<span>{entry.message}</span>
					</li>
				{/each}
			</ul>
		</details>
	{/if}
</div>

<style>
	.lumina-progress-pane {
		display: flex;
		flex-direction: column;
		gap: 12px;
		padding: 12px;
		height: 100%;
		overflow-y: auto;
	}
	.lumina-stepper {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
	}
	.lumina-step {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		padding: 4px 10px;
		border-radius: 999px;
		font-size: 0.78em;
		background: var(--background-secondary);
		color: var(--text-muted);
		border: 1px solid var(--background-modifier-border);
	}
	.lumina-step.is-active {
		border-color: var(--interactive-accent);
		color: var(--text-normal);
		font-weight: 600;
	}
	.lumina-step.is-done {
		color: var(--interactive-accent);
	}
	.lumina-progress-status {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		flex-wrap: wrap;
		padding: 10px 12px;
		border-radius: 10px;
		background: var(--background-secondary);
		border: 1px solid var(--background-modifier-border);
	}
	.lumina-progress-row {
		display: inline-flex;
		align-items: center;
		gap: 8px;
		min-width: 0;
	}
	.lumina-progress-msg {
		font-size: 0.88em;
	}
	.lumina-spinner {
		width: 13px;
		height: 13px;
		border-radius: 50%;
		border: 2px solid var(--background-modifier-border);
		border-top-color: var(--interactive-accent);
		animation: lumina-research-spin 0.8s linear infinite;
		flex-shrink: 0;
	}
	@keyframes lumina-research-spin {
		to { transform: rotate(360deg); }
	}
	.lumina-progress-actions {
		display: inline-flex;
		flex-wrap: wrap;
		gap: 6px;
	}
	.lumina-streaming-box {
		border: 1px solid var(--background-modifier-border);
		border-radius: 10px;
		padding: 10px 12px;
		background: var(--background-primary);
		flex: 1;
		min-height: 160px;
		overflow-y: auto;
		overflow-anchor: none;
	}
	.lumina-streaming-label {
		font-size: 0.76em;
		color: var(--text-muted);
		margin-bottom: 6px;
	}
	.lumina-streaming-pre {
		white-space: pre-wrap;
		word-break: break-word;
		margin: 0;
		font-family: var(--font-text);
		font-size: 0.9em;
		line-height: 1.55;
	}
	.lumina-progress-log {
		flex-shrink: 0;
		font-size: 0.8em;
		color: var(--text-muted);
		border: 1px solid var(--background-modifier-border);
		border-radius: 8px;
		padding: 6px 10px;
	}
	.lumina-progress-log ul {
		list-style: none;
		padding: 0 4px 0 0;
		margin: 6px 0 0;
		display: flex;
		flex-direction: column;
		gap: 4px;
		max-height: min(50vh, 360px);
		overflow-y: auto;
	}
	.lumina-progress-log.is-compact-log ul {
		max-height: 180px;
	}
	.lumina-log-round {
		font-weight: 600;
		margin-right: 6px;
		color: var(--interactive-accent);
	}
</style>

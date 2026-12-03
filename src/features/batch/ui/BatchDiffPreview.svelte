<script lang="ts">
	import type { BatchDiffLine } from "../../../shared/types/batch.types";

	/**
	 * 줄 단위 Diff 목록을 배치 스튜디오 / 고아 노트 / 자동감시 각 변형 스타일로 렌더링하는 공용 컴포넌트.
	 * 보안 불변식(SEC-01) 준수를 위해 원시 HTML 삽입 문법을 사용하지 않고 텍스트 바인딩만 사용합니다.
	 */
	let {
		lines,
		onlyChanged = false,
		maxLines,
		compact = false,
		variant = "batch",
	}: {
		lines: readonly BatchDiffLine[];
		onlyChanged?: boolean;
		maxLines?: number;
		compact?: boolean;
		variant?: "batch" | "orphan" | "watch";
	} = $props();

	const displayLines = $derived.by(() => {
		const filtered = onlyChanged ? lines.filter((l) => l.type !== "same") : lines;
		return typeof maxLines === "number" ? filtered.slice(0, maxLines) : filtered;
	});
</script>

{#if variant === "orphan"}
	<div class="lumina-orphan-diff-lines">
		{#each displayLines as line, idx (idx)}
			<div
				class="lumina-orphan-diff-line"
				class:is-added={line.type === "added"}
				class:is-removed={line.type === "removed"}
			>
				<span>{line.type === "added" ? "+" : line.type === "removed" ? "-" : " "}</span>
				<span>{line.text}</span>
			</div>
		{/each}
	</div>
{:else if variant === "watch"}
	<div class="lumina-watch-mini-diff">
		{#each displayLines as line, idx (idx)}
			<div class="is-{line.type}">
				{line.type === "added" ? "+" : line.type === "removed" ? "-" : " "} {line.text}
			</div>
		{/each}
	</div>
{:else}
	<div class="lumina-batch-diff-preview" class:is-compact={compact}>
		{#each displayLines as line, idx (idx)}
			<div class="lumina-batch-diff-line is-{line.type}">
				<span class="lumina-batch-diff-prefix">
					{line.type === "added" ? "+" : line.type === "removed" ? "-" : " "}
				</span>
				<span class="lumina-batch-diff-text">{line.text}</span>
			</div>
		{/each}
	</div>
{/if}

<style>
	.lumina-batch-diff-preview {
		border: 1px solid var(--background-modifier-border);
		border-radius: 8px;
		background: var(--background-secondary);
		font-family: var(--font-monospace);
		font-size: 12px;
		line-height: 1.5;
		overflow-x: auto;
	}

	.lumina-batch-diff-line {
		display: flex;
		gap: 8px;
		padding: 1px 10px;
		white-space: pre-wrap;
		word-break: break-word;
	}

	.lumina-batch-diff-line.is-added {
		background: rgba(16, 185, 129, 0.15);
		color: var(--text-normal);
	}

	.lumina-batch-diff-line.is-removed {
		background: rgba(239, 68, 68, 0.15);
		color: var(--text-muted);
		text-decoration: line-through;
	}

	.lumina-batch-diff-prefix {
		user-select: none;
		opacity: 0.7;
		width: 12px;
		flex-shrink: 0;
	}

	.lumina-orphan-diff-lines {
		font-family: var(--font-monospace);
		font-size: 12px;
		display: flex;
		flex-direction: column;
		gap: 3px;
	}

	.lumina-orphan-diff-line {
		display: flex;
		gap: 8px;
		padding: 2px 6px;
		border-radius: 4px;
		white-space: pre-wrap;
		word-break: break-word;
	}

	.lumina-orphan-diff-line.is-added {
		background: rgba(var(--color-green-rgb), 0.14);
	}

	.lumina-orphan-diff-line.is-removed {
		background: rgba(var(--color-red-rgb), 0.14);
	}

	.lumina-watch-mini-diff {
		font-family: var(--font-monospace);
		font-size: 11px;
		padding: 4px 6px;
		border-radius: 4px;
		background: var(--background-primary);
	}

	.lumina-watch-mini-diff .is-added {
		color: var(--color-green);
	}

	.lumina-watch-mini-diff .is-removed {
		color: var(--text-error);
	}
</style>

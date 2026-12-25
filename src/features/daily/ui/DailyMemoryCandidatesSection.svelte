<script lang="ts">
	import { dailyStore, patchDailyState } from "../../../core/store/dailyStore";
	import { tStore } from "../../../shared/locales/index";
	import type { DailyNoteManager } from "../dailyNoteManager";

	let {
		manager,
	}: {
		manager: DailyNoteManager;
	} = $props();

	const memoryCandidates = $derived($dailyStore.memoryCandidates);
	const selectedCandidateIds = $derived(new Set($dailyStore.selectedCandidateIds));
	const isSavingMemory = $derived($dailyStore.isSavingMemory);

	function toggleCandidate(id: string): void {
		const next = new Set(selectedCandidateIds);
		if (next.has(id)) {
			next.delete(id);
		} else {
			next.add(id);
		}
		patchDailyState({ selectedCandidateIds: Array.from(next) });
	}

	async function handleSaveMemoryCandidates(): Promise<void> {
		await manager.saveRollupMemoryCandidates();
	}
</script>

<div class="lumina-daily-memory">
	<div class="lumina-daily-memory__title">
		{$tStore("dailyNote.rollup.memoryHeading")}
	</div>
	{#each memoryCandidates as candidate (candidate.id)}
		<label class="lumina-daily-memory__item">
			<input
				type="checkbox"
				checked={selectedCandidateIds.has(candidate.id)}
				onchange={() => toggleCandidate(candidate.id)}
			/>
			<div>
				<div class="lumina-daily-memory__content">{candidate.content}</div>
				{#if candidate.reason}
					<div class="lumina-daily-memory__reason">{candidate.reason}</div>
				{/if}
			</div>
		</label>
	{/each}
	<div class="lumina-daily-rollup__actions">
		<button
			type="button"
			class="mod-cta"
			disabled={selectedCandidateIds.size === 0 || isSavingMemory}
			onclick={() => void handleSaveMemoryCandidates()}
		>
			{$tStore("dailyNote.rollup.saveMemoryBtn")}
		</button>
	</div>
</div>

<style>
	.lumina-daily-memory {
		display: flex;
		flex-direction: column;
		gap: 10px;
		padding: 12px;
		border-radius: 8px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-secondary);
	}

	.lumina-daily-memory__title {
		font-weight: 600;
		font-size: 0.9em;
	}

	.lumina-daily-memory__item {
		display: flex;
		align-items: flex-start;
		gap: 8px;
		font-size: 0.85em;
	}

	.lumina-daily-memory__reason {
		font-size: 0.85em;
		color: var(--text-muted);
	}

	.lumina-daily-rollup__actions {
		display: flex;
		flex-wrap: wrap;
		gap: 8px;
		align-items: center;
		justify-content: flex-end;
	}

	button {
		cursor: pointer;
	}

	button:disabled {
		cursor: not-allowed;
	}
</style>

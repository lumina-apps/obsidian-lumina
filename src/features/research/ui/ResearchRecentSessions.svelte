<script lang="ts">
	import { tStore } from "../../../shared/locales/index";
	import type { ResearchSessionSummary } from "../../../shared/types/research.types";

	let {
		sessions,
		onLoadSession,
		onDeleteSession,
	}: {
		sessions: readonly ResearchSessionSummary[];
		onLoadSession: (sessionId: string) => void | Promise<void>;
		onDeleteSession: (sessionId: string) => void | Promise<void>;
	} = $props();
</script>

{#if sessions.length > 0}
	<div class="lumina-research-recent">
		<div class="lumina-recent-label">{$tStore("deepResearch.start.recentHeading")}</div>
		<div class="lumina-recent-chips">
			{#each sessions.slice(0, 5) as session (session.id)}
				<div class="lumina-recent-chip">
					<button
						type="button"
						class="lumina-recent-chip-btn"
						onclick={() => void onLoadSession(session.id)}
					>
						<span class="lumina-recent-topic">{session.topic}</span>
						<span class="lumina-recent-meta">{session.evidenceCount}</span>
					</button>
					<button
						type="button"
						class="lumina-recent-del"
						onclick={() => void onDeleteSession(session.id)}
						aria-label={$tStore("common.delete")}
					>
						×
					</button>
				</div>
			{/each}
		</div>
	</div>
{/if}

<style>
	.lumina-research-recent {
		display: flex;
		flex-direction: column;
		gap: 6px;
		margin-top: 4px;
	}
	.lumina-recent-label {
		font-size: 0.78em;
		color: var(--text-muted);
		font-weight: 600;
	}
	.lumina-recent-chips {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
	}
	.lumina-recent-chip {
		display: inline-flex;
		align-items: center;
		border: 1px solid var(--background-modifier-border);
		border-radius: 999px;
		background: var(--background-secondary);
		padding: 2px 6px 2px 10px;
		gap: 4px;
		max-width: 260px;
	}
	.lumina-recent-chip-btn {
		background: transparent;
		border: none;
		box-shadow: none;
		padding: 2px 0;
		cursor: pointer;
		display: inline-flex;
		align-items: center;
		gap: 6px;
		min-width: 0;
		font-size: 0.8em;
	}
	.lumina-recent-topic {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.lumina-recent-meta {
		color: var(--text-muted);
		font-size: 0.88em;
	}
	.lumina-recent-del {
		background: transparent;
		border: none;
		box-shadow: none;
		padding: 0 2px;
		cursor: pointer;
		color: var(--text-muted);
	}
</style>

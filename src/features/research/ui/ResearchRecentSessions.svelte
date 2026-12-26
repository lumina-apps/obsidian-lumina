<script lang="ts">
	import { tStore } from "../../../shared/locales/index";
	import type { ResearchSessionSummary } from "../../../shared/types/research.types";
	import { MAX_PERSISTED_SESSIONS } from "../researchSessionPersistence";

	const DELETE_CONFIRM_TIMEOUT_MS = 3000;

	let {
		sessions,
		disabled = false,
		onLoadSession,
		onDeleteSession,
	}: {
		sessions: readonly ResearchSessionSummary[];
		disabled?: boolean;
		onLoadSession: (sessionId: string) => void | Promise<void>;
		onDeleteSession: (sessionId: string) => void | Promise<void>;
	} = $props();

	const visibleSessions = $derived(sessions.slice(0, MAX_PERSISTED_SESSIONS));
	let confirmingDeleteId = $state<string | null>(null);

	$effect(() => {
		const targetId = confirmingDeleteId;
		if (!targetId) return;
		if (!visibleSessions.some((s) => s.id === targetId)) {
			confirmingDeleteId = null;
			return;
		}
		const timer = setTimeout(() => {
			if (confirmingDeleteId === targetId) {
				confirmingDeleteId = null;
			}
		}, DELETE_CONFIRM_TIMEOUT_MS);
		return () => clearTimeout(timer);
	});

	function handleLoadClick(sessionId: string) {
		if (disabled) return;
		confirmingDeleteId = null;
		void onLoadSession(sessionId);
	}

	function handleDeleteClick(sessionId: string) {
		if (disabled) return;
		if (confirmingDeleteId !== sessionId) {
			confirmingDeleteId = sessionId;
			return;
		}
		confirmingDeleteId = null;
		void onDeleteSession(sessionId);
	}
</script>

{#if visibleSessions.length > 0}
	<div class="lumina-research-recent">
		<div class="lumina-recent-header">
			<div class="lumina-recent-label">
				<span>{$tStore("deepResearch.start.recentHeading")}</span>
				<span class="lumina-recent-count">({visibleSessions.length}/{MAX_PERSISTED_SESSIONS})</span>
			</div>
			<span class="lumina-recent-limit-hint">
				{$tStore("deepResearch.start.recentLimitHint", { max: MAX_PERSISTED_SESSIONS })}
			</span>
		</div>
		<div class="lumina-recent-chips">
			{#each visibleSessions as session (session.id)}
				{@const isConfirming = confirmingDeleteId === session.id}
				<div class="lumina-recent-chip" class:is-confirming={isConfirming}>
					<button
						type="button"
						class="lumina-recent-chip-btn"
						title={session.topic}
						disabled={disabled}
						onclick={() => handleLoadClick(session.id)}
					>
						<span class="lumina-recent-topic">{session.topic}</span>
						{#if !isConfirming}
							<span class="lumina-recent-meta">{session.evidenceCount}</span>
						{/if}
					</button>
					<button
						type="button"
						class="lumina-recent-del"
						class:is-confirming={isConfirming}
						disabled={disabled}
						onclick={() => handleDeleteClick(session.id)}
						aria-label={$tStore("common.delete")}
					>
						{isConfirming ? $tStore("common.delete") : "×"}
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
	.lumina-recent-header {
		display: flex;
		align-items: baseline;
		justify-content: space-between;
		flex-wrap: wrap;
		gap: 2px 10px;
	}
	.lumina-recent-label {
		display: inline-flex;
		align-items: baseline;
		gap: 4px;
		font-size: 0.78em;
		color: var(--text-muted);
		font-weight: 600;
	}
	.lumina-recent-count {
		font-weight: 500;
		opacity: 0.85;
	}
	.lumina-recent-limit-hint {
		font-size: 0.72em;
		color: var(--text-faint);
	}
	.lumina-recent-chips {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(min(220px, 100%), 1fr));
		gap: 6px;
	}
	.lumina-recent-chip {
		display: flex;
		align-items: center;
		min-width: 0;
		border: 1px solid var(--background-modifier-border);
		border-radius: 8px;
		background: var(--background-secondary);
		padding: 4px 6px 4px 10px;
		gap: 4px;
		transition: border-color 0.12s ease, background-color 0.12s ease;
	}
	.lumina-recent-chip:hover {
		border-color: var(--background-modifier-border-hover);
		background: var(--background-modifier-hover);
	}
	.lumina-recent-chip.is-confirming {
		border-color: color-mix(in srgb, var(--text-error) 45%, transparent);
	}
	.lumina-recent-chip-btn {
		flex: 1 1 auto;
		min-width: 0;
		background: transparent;
		border: none;
		box-shadow: none;
		padding: 2px 0;
		cursor: pointer;
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		text-align: left;
		font-size: 0.8em;
	}
	.lumina-recent-chip-btn:disabled,
	.lumina-recent-del:disabled {
		opacity: 0.55;
		cursor: not-allowed;
	}
	.lumina-recent-topic {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		min-width: 0;
	}
	.lumina-recent-meta {
		flex-shrink: 0;
		color: var(--text-muted);
		font-size: 0.88em;
	}
	.lumina-recent-del {
		flex-shrink: 0;
		background: transparent;
		border: 1px solid transparent;
		border-radius: 5px;
		box-shadow: none;
		padding: 1px 4px;
		cursor: pointer;
		color: var(--text-muted);
		transition: background-color 0.12s ease, border-color 0.12s ease, color 0.12s ease;
	}
	:global(body.is-mobile) .lumina-recent-del {
		min-width: 28px;
		min-height: 28px;
		padding: 4px 6px;
	}
	.lumina-recent-del:hover {
		color: var(--text-normal);
	}
	.lumina-recent-del.is-confirming {
		color: var(--text-error);
		border-color: color-mix(in srgb, var(--text-error) 50%, transparent);
		background: color-mix(in srgb, var(--text-error) 10%, var(--background-primary));
		padding: 1px 6px;
		font-size: 0.72em;
		font-weight: 600;
	}
	.lumina-recent-del.is-confirming:hover {
		color: var(--text-error);
		background: color-mix(in srgb, var(--text-error) 16%, var(--background-primary));
	}
</style>

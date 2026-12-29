<script lang="ts">
	import { patchDailyState } from "../../../core/store/dailyStore";
	import { tStore } from "../../../shared/locales/index";
	import { iconAction } from "../../../shared/utils/domUtils";
	import type { DailyNoteEntry, DailyRollupPeriod } from "../../../shared/types/daily.types";

	let {
		rollupPeriod,
		startDate,
		endDate,
		rangeDays,
		isPro,
		isRollupRunning,
		isCountingNotes,
		matchingNotes,
		matchingNotesCount,
		rangeValidationError,
		maxAllowedDays,
		isNotesListExpanded = $bindable(false),
		onSelectPeriodPreset,
		onOpenNote,
	}: {
		rollupPeriod: DailyRollupPeriod;
		startDate: string;
		endDate: string;
		rangeDays: number;
		isPro: boolean;
		isRollupRunning: boolean;
		isCountingNotes: boolean;
		matchingNotes: readonly DailyNoteEntry[] | null;
		matchingNotesCount: number | null;
		rangeValidationError: "invalid" | "exceeds_max" | null;
		maxAllowedDays: number;
		isNotesListExpanded: boolean;
		onSelectPeriodPreset: (period: DailyRollupPeriod) => void;
		onOpenNote: (path: string) => void;
	} = $props();
</script>

<div class="lumina-daily-presets">
	<button
		type="button"
		class="lumina-daily-preset"
		class:is-active={rollupPeriod === "weekly"}
		disabled={isRollupRunning}
		onclick={() => onSelectPeriodPreset("weekly")}
	>
		{$tStore("dailyNote.rollup.presetWeekly")}
	</button>
	<button
		type="button"
		class="lumina-daily-preset"
		class:is-active={rollupPeriod === "monthly"}
		disabled={isRollupRunning}
		onclick={() => onSelectPeriodPreset("monthly")}
	>
		{$tStore("dailyNote.rollup.presetMonthly")}{!isPro ? " 🔒 PRO" : ""}
	</button>
	<button
		type="button"
		class="lumina-daily-preset"
		class:is-active={rollupPeriod === "custom"}
		disabled={isRollupRunning}
		onclick={() => onSelectPeriodPreset("custom")}
	>
		{$tStore("dailyNote.rollup.presetCustom")}{!isPro ? " 🔒 PRO" : ""}
	</button>
</div>

{#if rollupPeriod === "custom" && isPro}
	<div class="lumina-daily-dates">
		<label>
			<span>{$tStore("dailyNote.rollup.startDate")}</span>
			<input
				type="date"
				value={startDate}
				disabled={isRollupRunning}
				oninput={(e) => {
					if (isRollupRunning) return;
					patchDailyState({ startDate: (e.currentTarget as HTMLInputElement).value });
				}}
			/>
		</label>
		<label>
			<span>{$tStore("dailyNote.rollup.endDate")}</span>
			<input
				type="date"
				value={endDate}
				disabled={isRollupRunning}
				oninput={(e) => {
					if (isRollupRunning) return;
					patchDailyState({ endDate: (e.currentTarget as HTMLInputElement).value });
				}}
			/>
		</label>
	</div>
{/if}

<div class="lumina-daily-summary-card">
	<div class="lumina-daily-summary-row">
		<div class="lumina-daily-summary-range">
			<span class="lumina-daily-summary-icon" use:iconAction={"calendar"}></span>
			<span class="lumina-daily-summary-dates">{startDate} → {endDate}</span>
			{#if rangeDays > 0}
				<span class="lumina-daily-days-chip">{rangeDays}d</span>
			{/if}
		</div>
		{#if !isCountingNotes && matchingNotes && matchingNotes.length > 0}
			<button
				type="button"
				class="lumina-daily-summary-count is-expandable"
				aria-expanded={isNotesListExpanded}
				onclick={() => {
					isNotesListExpanded = !isNotesListExpanded;
				}}
			>
				<span class="lumina-daily-summary-icon" use:iconAction={"file-text"}></span>
				<span>
					{$tStore("dailyNote.rollup.foundNotes", { count: matchingNotes.length })}
				</span>
				<span
					class="lumina-daily-summary-chevron"
					class:is-open={isNotesListExpanded}
					use:iconAction={"chevron-down"}
				></span>
			</button>
		{:else}
			<div
				class="lumina-daily-summary-count"
				class:is-empty={!isCountingNotes && matchingNotesCount === 0}
			>
				<span class="lumina-daily-summary-icon" use:iconAction={"file-text"}></span>
				{#if isCountingNotes}
					<span>…</span>
				{:else if matchingNotesCount !== null}
					<span>
						{$tStore("dailyNote.rollup.foundNotes", { count: matchingNotesCount })}
					</span>
				{:else}
					<span>—</span>
				{/if}
			</div>
		{/if}
	</div>

	{#if rangeValidationError === "invalid"}
		<div class="lumina-daily-range-warning" role="alert">
			{$tStore("dailyNote.rollup.invalidDateRange")}
		</div>
	{:else if rangeValidationError === "exceeds_max"}
		<div class="lumina-daily-range-warning" role="alert">
			{$tStore("dailyNote.rollup.rangeExceedsMax", { max: maxAllowedDays })}
		</div>
	{:else if isNotesListExpanded && matchingNotes && matchingNotes.length > 0}
		<div class="lumina-daily-notes-list">
			{#each matchingNotes as entry (entry.path)}
				<button
					type="button"
					class="lumina-daily-note-chip"
					title={entry.path}
					onclick={() => onOpenNote(entry.path)}
				>
					{entry.file.basename}
				</button>
			{/each}
		</div>
	{:else if !isCountingNotes && matchingNotesCount === 0}
		<div class="lumina-daily-empty-hint">
			{$tStore("dailyNote.rollup.emptyNotesHint")}
		</div>
	{/if}
</div>

<style>
	.lumina-daily-presets {
		display: grid;
		grid-template-columns: repeat(3, minmax(0, 1fr));
		gap: 4px;
		padding: 3px;
		border-radius: 8px;
		background: var(--background-secondary);
		border: 1px solid var(--background-modifier-border);
	}

	@media (max-width: 480px) {
		.lumina-daily-presets {
			grid-template-columns: 1fr;
		}
	}

	button.lumina-daily-preset {
		height: auto;
		min-height: 32px;
		margin: 0;
		padding: 6px 8px;
		border-radius: 6px;
		border: 1px solid transparent;
		background: transparent;
		box-shadow: none;
		color: var(--text-muted);
		font-size: 0.84em;
		font-weight: 500;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
		cursor: pointer;
		transition: color 0.15s ease, background-color 0.15s ease, border-color 0.15s ease;
	}

	button.lumina-daily-preset:hover {
		color: var(--text-normal);
		background: var(--background-modifier-hover);
		box-shadow: none;
	}

	button.lumina-daily-preset.is-active {
		background: var(--background-primary);
		border-color: var(--background-modifier-border);
		color: var(--text-normal);
		font-weight: 600;
		box-shadow: 0 1px 2px rgba(0, 0, 0, 0.08);
	}

	.lumina-daily-dates {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 10px;
	}

	:global(.lumina-daily-rollup.is-mobile) .lumina-daily-dates {
		grid-template-columns: 1fr;
	}

	@media (max-width: 560px) {
		.lumina-daily-dates {
			grid-template-columns: 1fr;
		}
	}

	.lumina-daily-dates label {
		display: flex;
		flex-direction: column;
		gap: 4px;
		font-size: 0.82em;
		color: var(--text-muted);
	}

	.lumina-daily-dates input[type="date"] {
		box-sizing: border-box;
		width: 100%;
		min-width: 0;
	}

	.lumina-daily-summary-card {
		display: flex;
		flex-direction: column;
		gap: 8px;
		padding: 10px 12px;
		border-radius: 8px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-secondary);
	}

	.lumina-daily-summary-row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		flex-wrap: wrap;
		gap: 10px;
	}

	.lumina-daily-summary-range {
		display: inline-flex;
		align-items: center;
		gap: 8px;
		min-width: 0;
	}

	.lumina-daily-summary-dates {
		font-family: var(--font-monospace);
		font-variant-numeric: tabular-nums;
		font-size: 0.86em;
		color: var(--text-normal);
	}

	.lumina-daily-days-chip {
		padding: 1px 6px;
		border-radius: 999px;
		background: var(--background-primary);
		border: 1px solid var(--background-modifier-border);
		font-size: 0.76em;
		font-weight: 600;
		color: var(--text-muted);
	}

	.lumina-daily-summary-count {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		height: auto;
		margin: 0;
		padding: 3px 9px;
		border-radius: 999px;
		background: color-mix(in srgb, var(--interactive-accent) 14%, var(--background-primary));
		border: 1px solid color-mix(in srgb, var(--interactive-accent) 35%, transparent);
		box-shadow: none;
		font-size: 0.82em;
		font-weight: 600;
		color: var(--text-accent);
	}

	button.lumina-daily-summary-count.is-expandable {
		cursor: pointer;
		transition: background-color 0.15s ease, border-color 0.15s ease;
	}

	button.lumina-daily-summary-count.is-expandable:hover {
		background: color-mix(in srgb, var(--interactive-accent) 22%, var(--background-primary));
		border-color: color-mix(in srgb, var(--interactive-accent) 55%, transparent);
		box-shadow: none;
	}

	.lumina-daily-summary-count.is-empty {
		background: var(--background-primary);
		border-color: var(--background-modifier-border);
		color: var(--text-muted);
	}

	.lumina-daily-summary-icon,
	.lumina-daily-summary-chevron {
		display: inline-flex;
		align-items: center;
		color: currentColor;
		opacity: 0.85;
	}

	.lumina-daily-summary-icon :global(svg),
	.lumina-daily-summary-chevron :global(svg) {
		width: 14px;
		height: 14px;
	}

	.lumina-daily-summary-chevron {
		transition: transform 0.15s ease;
	}

	.lumina-daily-summary-chevron.is-open {
		transform: rotate(180deg);
	}

	.lumina-daily-notes-list {
		display: flex;
		flex-wrap: wrap;
		gap: 5px;
		padding-top: 8px;
		border-top: 1px solid var(--background-modifier-border);
		max-height: 112px;
		overflow-y: auto;
	}

	button.lumina-daily-note-chip {
		display: inline-flex;
		align-items: center;
		height: auto;
		margin: 0;
		padding: 2px 8px;
		border-radius: 6px;
		background: var(--background-primary);
		border: 1px solid var(--background-modifier-border);
		box-shadow: none;
		font-family: var(--font-monospace);
		font-size: 0.78em;
		color: var(--text-normal);
		cursor: pointer;
		transition: color 0.15s ease, border-color 0.15s ease, background-color 0.15s ease;
	}

	button.lumina-daily-note-chip:hover {
		color: var(--text-accent);
		border-color: var(--interactive-accent);
		background: var(--background-modifier-hover);
		box-shadow: none;
	}

	button.lumina-daily-note-chip:focus-visible {
		outline: 2px solid var(--interactive-accent);
		outline-offset: 1px;
	}

	.lumina-daily-empty-hint {
		padding-top: 6px;
		border-top: 1px solid var(--background-modifier-border);
		font-size: 0.8em;
		line-height: 1.4;
		color: var(--text-muted);
	}

	.lumina-daily-range-warning {
		padding-top: 6px;
		border-top: 1px solid var(--background-modifier-border);
		font-size: 0.82em;
		line-height: 1.4;
		color: var(--text-error);
		font-weight: 500;
	}
</style>

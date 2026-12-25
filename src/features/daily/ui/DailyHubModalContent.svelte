<script lang="ts">
	import { Notice, Platform, TFile } from "obsidian";
	import { onDestroy, untrack } from "svelte";
	import type LuminaPlugin from "../../../main";
	import {
		FREE_MAX_DAILY_RANGE_DAYS,
		PRO_MAX_DAILY_RANGE_DAYS,
		hasProFeature,
	} from "../../../core/store/entitlementStore";
	import {
		calculateInclusiveDateRangeDays,
		getTodayIsoDate,
		listDailyNotesInRange,
		shiftIsoDate,
	} from "../../../core/vault/dailyNoteService";
	import { tStore } from "../../../shared/locales/index";
	import { iconAction } from "../../../shared/utils/domUtils";
	import type {
		DailyBriefingMode,
		DailyRollupMemoryCandidate,
		DailyRollupPeriod,
	} from "../../../shared/types/daily.types";
	import { requestProUpgrade } from "../../../shared/utils/proUpgradeModal";
	import {
		applyDailyBriefingToNote,
		generateDailyBriefing,
		undoDailyBriefingInsert,
	} from "../dailyBriefingService";
	import { resolveDailyNotePreferences } from "../dailyPreferences";
	import {
		generatePeriodicRollup,
		saveRollupNoteToVault,
		saveSelectedMemoryCandidates,
	} from "../dailyRollupService";

	let {
		plugin,
		initialTab = "briefing",
		onClose,
	}: {
		plugin: LuminaPlugin;
		initialTab?: "briefing" | "rollup";
		onClose: () => void;
	} = $props();

	const isPro = hasProFeature("daily-note");
	const isMobile = Platform.isMobile;
	const todayIso = getTodayIsoDate();

	let activeTab = $state<"briefing" | "rollup">(
		untrack(() => (initialTab === "rollup" ? "rollup" : "briefing")),
	);

	// ── 브리핑 / 랩업 상태 ──
	let isBriefingRunning = $state(false);
	let briefingAbort: AbortController | null = null;
	let activeBriefingMode = $state<DailyBriefingMode | null>(null);
	let briefingError = $state<string | null>(null);
	let lastBriefingResult = $state<{
		mode: DailyBriefingMode;
		path: string;
		insertedBlock: string;
		undone: boolean;
	} | null>(null);

	// ── 주간·월간 회고 상태 ──
	let rollupPeriod = $state<DailyRollupPeriod>("weekly");
	let startDate = $state(shiftIsoDate(todayIso, -6));
	let endDate = $state(todayIso);
	let matchingNotesCount = $state<number | null>(null);
	let isCountingNotes = $state(false);
	let isRollupRunning = $state(false);
	let rollupAbort: AbortController | null = null;
	let rollupError = $state<string | null>(null);
	let rollupMarkdown = $state("");
	let rollupTitle = $state("");
	let rollupUsedMapReduce = $state(false);
	let savedRollupPath = $state<string | null>(null);
	let memoryCandidates = $state<DailyRollupMemoryCandidate[]>([]);
	let selectedCandidateIds = $state<Set<string>>(new Set());
	let isSavingMemory = $state(false);

	const rangeDays = $derived.by(() => {
		try {
			return calculateInclusiveDateRangeDays(startDate, endDate);
		} catch {
			return 0;
		}
	});

	async function refreshNoteCount(): Promise<void> {
		if (!startDate || !endDate || rangeDays <= 0) {
			matchingNotesCount = 0;
			return;
		}
		const maxAllowed = $isPro ? PRO_MAX_DAILY_RANGE_DAYS : FREE_MAX_DAILY_RANGE_DAYS;
		if (rangeDays > maxAllowed) {
			matchingNotesCount = null;
			return;
		}
		isCountingNotes = true;
		try {
			const entries = await listDailyNotesInRange(plugin.app, startDate, endDate, {
				maxDays: maxAllowed,
			});
			matchingNotesCount = entries.length;
		} catch {
			matchingNotesCount = 0;
		} finally {
			isCountingNotes = false;
		}
	}

	$effect(() => {
		// startDate, endDate, isPro 변경 시 발견된 데일리노트 수 갱신
		void startDate;
		void endDate;
		void $isPro;
		void refreshNoteCount();
	});

	function selectPeriodPreset(next: DailyRollupPeriod): void {
		if (!$isPro && next !== "weekly") {
			requestProUpgrade(plugin.app, {
				focusFeature: "daily-note",
				reasonMessage: $tStore("dailyNote.rollup.proRangeNotice"),
			});
			return;
		}
		rollupPeriod = next;
		rollupError = null;
		if (next === "weekly") {
			endDate = todayIso;
			startDate = shiftIsoDate(todayIso, -6);
		} else if (next === "monthly") {
			endDate = todayIso;
			startDate = shiftIsoDate(todayIso, -29);
		}
	}

	async function openNoteByPath(path: string): Promise<void> {
		const abs = plugin.app.vault.getAbstractFileByPath(path);
		if (abs instanceof TFile) {
			await plugin.app.workspace.getLeaf(false).openFile(abs);
			onClose();
		}
	}

	async function runBriefing(mode: DailyBriefingMode): Promise<void> {
		if (isBriefingRunning) return;
		briefingError = null;
		lastBriefingResult = null;
		activeBriefingMode = mode;
		isBriefingRunning = true;
		briefingAbort = new AbortController();

		try {
			const result = await generateDailyBriefing(plugin, mode, {
				targetDate: todayIso,
				signal: briefingAbort.signal,
			});
			if (result.emptyContext) {
				briefingError = $tStore("dailyNote.briefing.emptyContext");
				return;
			}
			const prefs = resolveDailyNotePreferences(plugin.settings);
			const heading = mode === "morning" ? prefs.briefingHeading : prefs.wrapupHeading;
			const applied = await applyDailyBriefingToNote(plugin.app, {
				mode,
				targetDate: todayIso,
				markdown: result.markdown,
				heading,
			});
			lastBriefingResult = {
				mode,
				path: applied.path,
				insertedBlock: applied.insertedBlock,
				undone: false,
			};
			new Notice($tStore("dailyNote.briefing.appliedNotice", { path: applied.path }));
		} catch (err) {
			if ((err as { name?: string })?.name === "AbortError") {
				return;
			}
			briefingError = err instanceof Error ? err.message : String(err);
		} finally {
			isBriefingRunning = false;
			activeBriefingMode = null;
			briefingAbort = null;
		}
	}

	function cancelBriefing(): void {
		briefingAbort?.abort();
	}

	async function handleUndoBriefing(): Promise<void> {
		if (!lastBriefingResult || lastBriefingResult.undone) return;
		const ok = await undoDailyBriefingInsert(
			plugin.app,
			lastBriefingResult.path,
			lastBriefingResult.insertedBlock,
		);
		if (ok) {
			lastBriefingResult = { ...lastBriefingResult, undone: true };
			new Notice($tStore("dailyNote.briefing.undoneNotice"));
		}
	}

	async function handleGenerateRollup(): Promise<void> {
		if (isRollupRunning) return;
		rollupError = null;
		savedRollupPath = null;
		memoryCandidates = [];
		selectedCandidateIds = new Set();

		if (!$isPro && (rollupPeriod !== "weekly" || rangeDays > FREE_MAX_DAILY_RANGE_DAYS)) {
			requestProUpgrade(plugin.app, {
				focusFeature: "daily-note",
				reasonMessage: $tStore("dailyNote.rollup.proRangeNotice"),
			});
			return;
		}

		isRollupRunning = true;
		rollupAbort = new AbortController();
		try {
			const res = await generatePeriodicRollup(plugin, {
				startDate,
				endDate,
				period: rollupPeriod,
				signal: rollupAbort.signal,
			});
			if (res.notesCount === 0) {
				rollupError = $tStore("dailyNote.rollup.noNotesFound");
				return;
			}
			rollupMarkdown = res.markdown;
			rollupTitle = res.suggestedTitle;
			rollupUsedMapReduce = res.usedMapReduce;
			memoryCandidates = res.memoryCandidates;
		} catch (err) {
			if ((err as { name?: string })?.name === "AbortError") {
				return;
			}
			rollupError = err instanceof Error ? err.message : String(err);
		} finally {
			isRollupRunning = false;
			rollupAbort = null;
		}
	}

	function cancelRollup(): void {
		rollupAbort?.abort();
	}

	async function handleSaveRollup(): Promise<void> {
		if (!rollupMarkdown.trim()) return;
		try {
			const saved = await saveRollupNoteToVault(plugin.app, plugin, {
				period: rollupPeriod,
				title: rollupTitle || `Review ${startDate} ~ ${endDate}`,
				markdown: rollupMarkdown,
			});
			savedRollupPath = saved.path;
			new Notice($tStore("dailyNote.rollup.savedNotice", { path: saved.path }));
			await plugin.app.workspace.getLeaf(false).openFile(saved.file);
			if (memoryCandidates.length === 0) {
				onClose();
			}
		} catch (err) {
			rollupError = err instanceof Error ? err.message : String(err);
		}
	}

	function toggleCandidate(id: string): void {
		const next = new Set(selectedCandidateIds);
		if (next.has(id)) {
			next.delete(id);
		} else {
			next.add(id);
		}
		selectedCandidateIds = next;
	}

	async function handleSaveMemoryCandidates(): Promise<void> {
		const chosen = memoryCandidates.filter((c) => selectedCandidateIds.has(c.id));
		if (chosen.length === 0 || isSavingMemory) return;
		isSavingMemory = true;
		try {
			const res = await saveSelectedMemoryCandidates(plugin, chosen);
			new Notice(
				$tStore("dailyNote.rollup.memorySavedNotice", {
					saved: res.saved,
					skipped: res.deduplicated,
				}),
			);
			memoryCandidates = [];
			selectedCandidateIds = new Set();
			onClose();
		} catch (err) {
			rollupError = err instanceof Error ? err.message : String(err);
		} finally {
			isSavingMemory = false;
		}
	}

	onDestroy(() => {
		briefingAbort?.abort();
		rollupAbort?.abort();
	});
</script>

<div class="lumina-daily-hub" class:is-mobile={isMobile}>
	<div class="lumina-daily-hub__header">
		<h2 class="lumina-daily-hub__title">{$tStore("dailyNote.hub.title")}</h2>
		<p class="lumina-daily-hub__subtitle">{$tStore("dailyNote.hub.subtitle")}</p>
	</div>

	<div class="lumina-daily-hub__tabs" role="tablist">
		<button
			type="button"
			role="tab"
			aria-selected={activeTab === "briefing"}
			class="lumina-daily-hub__tab"
			class:is-active={activeTab === "briefing"}
			onclick={() => {
				activeTab = "briefing";
			}}
		>
			<span class="lumina-daily-hub__tab-icon" use:iconAction={"sunrise"}></span>
			<span>{$tStore("dailyNote.hub.tabBriefing")}</span>
		</button>
		<button
			type="button"
			role="tab"
			aria-selected={activeTab === "rollup"}
			class="lumina-daily-hub__tab"
			class:is-active={activeTab === "rollup"}
			onclick={() => {
				activeTab = "rollup";
			}}
		>
			<span class="lumina-daily-hub__tab-icon" use:iconAction={"calendar-range"}></span>
			<span>{$tStore("dailyNote.hub.tabRollup")}</span>
		</button>
	</div>

	{#if activeTab === "briefing"}
		<div class="lumina-daily-hub__cards">
			<div class="lumina-daily-card">
				<div class="lumina-daily-card__top">
					<span class="lumina-daily-card__icon" use:iconAction={"sunrise"}></span>
					<span class="lumina-daily-card__title">
						{$tStore("dailyNote.briefing.morningTitle")}
					</span>
				</div>
				<p class="lumina-daily-card__desc">{$tStore("dailyNote.briefing.morningDesc")}</p>
				<button
					type="button"
					class="mod-cta lumina-daily-card__btn"
					disabled={isBriefingRunning}
					onclick={() => void runBriefing("morning")}
				>
					{isBriefingRunning && activeBriefingMode === "morning"
						? $tStore("dailyNote.briefing.generating")
						: $tStore("dailyNote.briefing.morningBtn")}
				</button>
			</div>

			<div class="lumina-daily-card">
				<div class="lumina-daily-card__top">
					<span class="lumina-daily-card__icon" use:iconAction={"moon"}></span>
					<span class="lumina-daily-card__title">
						{$tStore("dailyNote.briefing.eveningTitle")}
					</span>
				</div>
				<p class="lumina-daily-card__desc">{$tStore("dailyNote.briefing.eveningDesc")}</p>
				<button
					type="button"
					class="mod-cta lumina-daily-card__btn"
					disabled={isBriefingRunning}
					onclick={() => void runBriefing("evening")}
				>
					{isBriefingRunning && activeBriefingMode === "evening"
						? $tStore("dailyNote.briefing.generating")
						: $tStore("dailyNote.briefing.eveningBtn")}
				</button>
			</div>
		</div>

		{#if isBriefingRunning}
			<div class="lumina-daily-status">
				<span>{$tStore("dailyNote.briefing.generating")}</span>
				<button type="button" onclick={cancelBriefing}>{$tStore("common.cancel")}</button>
			</div>
		{/if}

		{#if briefingError}
			<div class="lumina-daily-error">{briefingError}</div>
		{/if}

		{#if lastBriefingResult}
			{@const result = lastBriefingResult}
			<div class="lumina-daily-result-bar">
				<span>
					{result.undone
						? $tStore("dailyNote.briefing.undoneNotice")
						: $tStore("dailyNote.briefing.appliedNotice", { path: result.path })}
				</span>
				<div class="lumina-daily-result-bar__actions">
					<button
						type="button"
						onclick={() => void openNoteByPath(result.path)}
					>
						{$tStore("common.openNote")}
					</button>
					{#if !result.undone}
						<button type="button" onclick={() => void handleUndoBriefing()}>
							{$tStore("common.undo")}
						</button>
					{/if}
				</div>
			</div>
		{/if}
	{:else}
		<div class="lumina-daily-rollup">
			<div class="lumina-daily-presets">
				<button
					type="button"
					class="lumina-daily-preset"
					class:is-active={rollupPeriod === "weekly"}
					onclick={() => selectPeriodPreset("weekly")}
				>
					{$tStore("dailyNote.rollup.presetWeekly")}
				</button>
				<button
					type="button"
					class="lumina-daily-preset"
					class:is-active={rollupPeriod === "monthly"}
					onclick={() => selectPeriodPreset("monthly")}
				>
					{$tStore("dailyNote.rollup.presetMonthly")}{!$isPro ? " 🔒 PRO" : ""}
				</button>
				<button
					type="button"
					class="lumina-daily-preset"
					class:is-active={rollupPeriod === "custom"}
					onclick={() => selectPeriodPreset("custom")}
				>
					{$tStore("dailyNote.rollup.presetCustom")}{!$isPro ? " 🔒 PRO" : ""}
				</button>
			</div>

			{#if rollupPeriod === "custom" && $isPro}
				<div class="lumina-daily-dates">
					<label>
						<span>{$tStore("dailyNote.rollup.startDate")}</span>
						<input type="date" bind:value={startDate} />
					</label>
					<label>
						<span>{$tStore("dailyNote.rollup.endDate")}</span>
						<input type="date" bind:value={endDate} />
					</label>
				</div>
			{/if}

			<div class="lumina-daily-summary-card">
				<div class="lumina-daily-summary-range">
					<span class="lumina-daily-summary-icon" use:iconAction={"calendar"}></span>
					<span class="lumina-daily-summary-dates">{startDate} → {endDate}</span>
					{#if rangeDays > 0}
						<span class="lumina-daily-days-chip">{rangeDays}d</span>
					{/if}
				</div>
				<div
					class="lumina-daily-summary-count"
					class:is-empty={!isCountingNotes && matchingNotesCount === 0}
				>
					<span class="lumina-daily-summary-icon" use:iconAction={"file-text"}></span>
					{#if isCountingNotes}
						<span>…</span>
					{:else if matchingNotesCount !== null}
						<span>{$tStore("dailyNote.rollup.foundNotes", { count: matchingNotesCount })}</span>
					{:else}
						<span>—</span>
					{/if}
				</div>
			</div>

			<div class="lumina-daily-rollup__actions is-primary-row">
				{#if isRollupRunning}
					<button
						type="button"
						class="lumina-daily-cancel-btn"
						onclick={cancelRollup}
					>
						{$tStore("common.cancel")}
					</button>
				{/if}
				<button
					type="button"
					class="mod-cta lumina-daily-generate-btn"
					disabled={isRollupRunning || matchingNotesCount === 0}
					onclick={() => void handleGenerateRollup()}
				>
					<span class="lumina-daily-btn-icon" use:iconAction={"sparkles"}></span>
					<span>
						{isRollupRunning
							? $tStore("dailyNote.rollup.generating")
							: $tStore("dailyNote.rollup.generateBtn")}
					</span>
				</button>
			</div>

			{#if rollupError}
				<div class="lumina-daily-error">{rollupError}</div>
			{/if}

			{#if rollupMarkdown}
				<div class="lumina-daily-preview">
					{#if rollupUsedMapReduce}
						<div class="lumina-daily-hint">{$tStore("dailyNote.rollup.mapReduceBadge")}</div>
					{/if}
					<input
						type="text"
						class="lumina-daily-title-input"
						bind:value={rollupTitle}
						placeholder={$tStore("dailyNote.rollup.titlePlaceholder")}
					/>
					<textarea
						class="lumina-daily-textarea"
						rows="10"
						bind:value={rollupMarkdown}
					></textarea>
					<div class="lumina-daily-rollup__actions">
						<button
							type="button"
							class="mod-cta"
							onclick={() => void handleSaveRollup()}
						>
							{$tStore("dailyNote.rollup.saveBtn")}
						</button>
						{#if savedRollupPath}
							<span class="lumina-daily-saved-label">{savedRollupPath}</span>
						{/if}
					</div>
				</div>
			{/if}

			{#if savedRollupPath && memoryCandidates.length > 0}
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
						<button type="button" onclick={onClose}>{$tStore("common.close")}</button>
					</div>
				</div>
			{/if}
		</div>
	{/if}
</div>

<style>
	.lumina-daily-hub {
		display: flex;
		flex-direction: column;
		gap: 14px;
		padding: 4px 2px;
	}

	.lumina-daily-hub__title {
		margin: 0;
		font-size: 1.15em;
	}

	.lumina-daily-hub__subtitle {
		margin: 4px 0 0;
		font-size: 0.88em;
		color: var(--text-muted);
	}

	.lumina-daily-hub__tabs {
		display: flex;
		align-items: stretch;
		gap: 4px;
		border-bottom: 1px solid var(--background-modifier-border);
		padding: 0;
		margin: 0;
	}

	button.lumina-daily-hub__tab {
		flex: 1;
		display: inline-flex;
		align-items: center;
		justify-content: center;
		gap: 6px;
		height: auto;
		min-height: 36px;
		margin: 0 0 -1px 0;
		padding: 9px 14px;
		border: none;
		border-bottom: 2px solid transparent;
		border-radius: 6px 6px 0 0;
		background: transparent;
		box-shadow: none;
		color: var(--text-muted);
		font-size: var(--font-ui-small, 13px);
		font-weight: 500;
		white-space: nowrap;
		cursor: pointer;
		transition: color 0.15s ease, background-color 0.15s ease, border-color 0.15s ease;
	}

	button.lumina-daily-hub__tab:hover {
		color: var(--text-normal);
		background: var(--background-modifier-hover);
		box-shadow: none;
	}

	button.lumina-daily-hub__tab:focus-visible {
		outline: 2px solid var(--interactive-accent);
		outline-offset: -2px;
	}

	button.lumina-daily-hub__tab.is-active {
		color: var(--text-accent);
		border-bottom-color: var(--interactive-accent);
		background: transparent;
		box-shadow: none;
		font-weight: 600;
	}

	.lumina-daily-hub__tab-icon {
		display: inline-flex;
		align-items: center;
	}

	.lumina-daily-hub__tab-icon :global(svg) {
		width: 14px;
		height: 14px;
	}

	.lumina-daily-hub__cards {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 10px;
	}

	.is-mobile .lumina-daily-hub__cards {
		grid-template-columns: 1fr;
	}

	.lumina-daily-card {
		display: flex;
		flex-direction: column;
		gap: 10px;
		padding: 14px;
		border: 1px solid var(--background-modifier-border);
		border-radius: 10px;
		background: var(--background-secondary);
		transition: border-color 0.15s ease;
	}

	.lumina-daily-card:hover {
		border-color: var(--interactive-accent);
	}

	.lumina-daily-card__top {
		display: flex;
		align-items: center;
		gap: 8px;
	}

	.lumina-daily-card__icon {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 26px;
		height: 26px;
		border-radius: 6px;
		background: var(--background-primary);
		border: 1px solid var(--background-modifier-border);
		color: var(--text-accent);
		flex-shrink: 0;
	}

	.lumina-daily-card__icon :global(svg) {
		width: 14px;
		height: 14px;
	}

	.lumina-daily-card__title {
		font-weight: 600;
		font-size: 0.96em;
	}

	.lumina-daily-card__desc {
		margin: 0;
		flex: 1;
		font-size: 0.85em;
		line-height: 1.45;
		color: var(--text-muted);
	}

	button.lumina-daily-card__btn {
		width: 100%;
		min-height: 34px;
		justify-content: center;
	}

	.lumina-daily-status,
	.lumina-daily-result-bar {
		display: flex;
		align-items: center;
		justify-content: space-between;
		flex-wrap: wrap;
		gap: 8px;
		padding: 8px 10px;
		border-radius: 6px;
		background: var(--background-secondary);
		font-size: 0.86em;
	}

	.lumina-daily-result-bar__actions,
	.lumina-daily-rollup__actions {
		display: flex;
		flex-wrap: wrap;
		gap: 8px;
		align-items: center;
		justify-content: flex-end;
	}

	.lumina-daily-rollup__actions.is-primary-row {
		flex-wrap: nowrap;
		justify-content: flex-end;
	}

	button.lumina-daily-generate-btn {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		gap: 6px;
		min-height: 34px;
		padding: 0 16px;
		white-space: nowrap;
	}

	button.lumina-daily-cancel-btn {
		min-height: 34px;
		padding: 0 12px;
		flex-shrink: 0;
		white-space: nowrap;
	}

	.lumina-daily-btn-icon {
		display: inline-flex;
		align-items: center;
	}

	.lumina-daily-btn-icon :global(svg) {
		width: 14px;
		height: 14px;
	}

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

	.lumina-daily-dates label {
		display: flex;
		flex-direction: column;
		gap: 4px;
		font-size: 0.82em;
		color: var(--text-muted);
	}

	.lumina-daily-dates input[type="date"] {
		width: 100%;
	}

	.lumina-daily-summary-card {
		display: flex;
		align-items: center;
		justify-content: space-between;
		flex-wrap: wrap;
		gap: 10px;
		padding: 10px 12px;
		border-radius: 8px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-secondary);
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
		padding: 3px 9px;
		border-radius: 999px;
		background: color-mix(in srgb, var(--interactive-accent) 14%, var(--background-primary));
		border: 1px solid color-mix(in srgb, var(--interactive-accent) 35%, transparent);
		font-size: 0.82em;
		font-weight: 600;
		color: var(--text-accent);
	}

	.lumina-daily-summary-count.is-empty {
		background: var(--background-primary);
		border-color: var(--background-modifier-border);
		color: var(--text-muted);
	}

	.lumina-daily-summary-icon {
		display: inline-flex;
		align-items: center;
		color: currentColor;
		opacity: 0.85;
	}

	.lumina-daily-summary-icon :global(svg) {
		width: 14px;
		height: 14px;
	}

	.lumina-daily-hint {
		font-size: 0.84em;
		color: var(--text-muted);
	}

	.lumina-daily-error {
		padding: 8px 10px;
		border-radius: 6px;
		background: var(--background-modifier-error);
		color: var(--text-on-accent);
		font-size: 0.85em;
	}

	.lumina-daily-preview,
	.lumina-daily-memory,
	.lumina-daily-rollup {
		display: flex;
		flex-direction: column;
		gap: 10px;
	}

	.lumina-daily-title-input {
		width: 100%;
	}

	.lumina-daily-textarea {
		width: 100%;
		font-family: var(--font-monospace);
		font-size: 0.85em;
		resize: vertical;
	}

	.lumina-daily-memory {
		padding: 10px;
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

	.lumina-daily-saved-label {
		font-size: 0.82em;
		color: var(--text-muted);
	}
</style>

<script lang="ts">
	import { onDestroy } from "svelte";
	import { TFile } from "obsidian";
	import type LuminaPlugin from "../../../main";
	import {
		dailyStore,
		patchDailyState,
		resetDailyRollupToFreeRange,
	} from "../../../core/store/dailyStore";
	import {
		FREE_MAX_DAILY_RANGE_DAYS,
		PRO_MAX_DAILY_RANGE_DAYS,
	} from "../../../core/store/entitlementStore";
	import {
		calculateInclusiveDateRangeDays,
		getTodayIsoDate,
		listDailyNotesInRange,
		shiftIsoDate,
		type DailyNoteEntry,
	} from "../../../core/vault/dailyNoteService";
	import { tStore } from "../../../shared/locales/index";
	import BatchFolderSelect from "../../../shared/ui/BatchFolderSelect.svelte";
	import MarkdownPreview from "../../../shared/ui/MarkdownPreview.svelte";
	import { iconAction } from "../../../shared/utils/domUtils";
	import { sanitizeFilePath } from "../../../shared/utils/fileUtils";
	import { useAutoScroll } from "../../../shared/utils/useAutoScroll.svelte.ts";
	import { listVaultFolders } from "../../../shared/utils/vaultQueryUtils";
	import type {
		DailyRollupPeriod,
		DailyTemplateKind,
	} from "../../../shared/types/daily.types";
	import { requestProUpgrade } from "../../../shared/utils/proUpgradeModal";
	import {
		buildRollupNotePath,
		resolveRollupOutputFolder,
	} from "../dailyNoteFormatters";
	import type { DailyNoteManager } from "../dailyNoteManager";
	import { resolveDailyNotePreferences } from "../dailyPreferences";
	import type { DailyTemplateValidationResult } from "../dailyTemplates";
	import DailyMemoryCandidatesSection from "./DailyMemoryCandidatesSection.svelte";
	import DailyTemplateBar from "./DailyTemplateBar.svelte";

	let {
		plugin,
		manager,
		isPro,
		isMobile,
		vaultRevision,
		hasConfiguredModel = true,
		configuredOutputFolder,
		creatingStarterKind,
		rollupTemplateValidation,
		onPickTemplate,
		onCreateStarterTemplate,
		onResetTemplate,
		onOpenNote,
	}: {
		plugin: LuminaPlugin;
		manager: DailyNoteManager;
		isPro: boolean;
		isMobile: boolean;
		vaultRevision: number;
		hasConfiguredModel?: boolean;
		configuredOutputFolder: string;
		creatingStarterKind: DailyTemplateKind | null;
		rollupTemplateValidation: DailyTemplateValidationResult;
		onPickTemplate: (kind: DailyTemplateKind) => void;
		onCreateStarterTemplate: (kind: DailyTemplateKind) => void;
		onResetTemplate: (kind: DailyTemplateKind) => void;
		onOpenNote: (path: string) => void;
	} = $props();

	let matchingNotes = $state<DailyNoteEntry[] | null>(null);
	let isNotesListExpanded = $state(false);
	let isCountingNotes = $state(false);
	let previewViewMode = $state<"rendered" | "edit">("rendered");
	let previewSectionEl = $state<HTMLDivElement | null>(null);
	let streamingBoxEl = $state<HTMLDivElement | null>(null);
	let resolvedOutputFolder = $state("");
	let confirmingRegenerate = $state(false);

	const activeTab = $derived($dailyStore.activeTab);
	const rollupPeriod = $derived($dailyStore.rollupPeriod);
	const startDate = $derived($dailyStore.startDate);
	const endDate = $derived($dailyStore.endDate);
	const isRollupRunning = $derived($dailyStore.isRollupRunning);
	const rollupProgress = $derived($dailyStore.rollupProgress);
	const rollupError = $derived($dailyStore.rollupError);
	const rollupStreamingMarkdown = $derived($dailyStore.rollupStreamingMarkdown);
	const isStreamingRollup = $derived(
		isRollupRunning && Boolean(rollupStreamingMarkdown),
	);
	const rollupMarkdown = $derived($dailyStore.rollupMarkdown);
	const rollupDraftPeriod = $derived($dailyStore.rollupDraftPeriod);
	const rollupDraftStartDate = $derived($dailyStore.rollupDraftStartDate);
	const rollupDraftEndDate = $derived($dailyStore.rollupDraftEndDate);
	const effectiveDraftPeriod = $derived(rollupDraftPeriod ?? rollupPeriod);
	const effectiveDraftStartDate = $derived(rollupDraftStartDate ?? startDate);
	const effectiveDraftEndDate = $derived(rollupDraftEndDate ?? endDate);
	const streamingAutoScroll = useAutoScroll(() => streamingBoxEl);
	let wasStreamingRollup = false;

	// 회고 실시간 스트리밍 중 사용자가 위로 올리지 않았다면 하단으로 자동 스크롤합니다.
	$effect(() => {
		const active = isStreamingRollup;
		const streamingText = rollupStreamingMarkdown;
		if (active && !wasStreamingRollup) {
			streamingAutoScroll.resetUserScrolledUp();
		}
		wasStreamingRollup = active;
		if (active && streamingText) {
			void streamingAutoScroll.scrollToBottomIfPinned("instant");
		}
	});

	onDestroy(() => {
		streamingAutoScroll.destroy();
	});
	const rollupTitle = $derived($dailyStore.rollupTitle);
	const rollupUsedMapReduce = $derived($dailyStore.rollupUsedMapReduce);
	const savedRollupPath = $derived($dailyStore.savedRollupPath);
	const savedRollupSnapshot = $derived($dailyStore.savedRollupSnapshot);
	const rollupFolderOverride = $derived($dailyStore.rollupFolderOverride);
	const memoryCandidates = $derived($dailyStore.memoryCandidates);
	const isSavingRollup = $derived($dailyStore.isSavingRollup);

	const vaultFolders = $derived.by(() => {
		void vaultRevision;
		return listVaultFolders(plugin.app);
	});

	const effectiveOutputFolder = $derived(
		rollupFolderOverride !== null ? rollupFolderOverride : resolvedOutputFolder,
	);
	const normalizedEffectiveOutputFolder = $derived(
		effectiveOutputFolder ? sanitizeFilePath(effectiveOutputFolder, false) : "",
	);

	const fallbackRollupTitle = $derived(`Review ${effectiveDraftStartDate} ~ ${effectiveDraftEndDate}`);

	// 충돌 회피 전 기준 저장 경로 (동일 경로 재저장 시 기존 파일 업데이트 판별용)
	const desiredBasePath = $derived(
		buildRollupNotePath(
			effectiveOutputFolder,
			rollupTitle || fallbackRollupTitle,
			{ avoidCollision: false },
		),
	);

	// 직전 저장 당시(충돌 회피 전) 기준 경로 — `_2.md`로 저장된 뒤에도 무한 복제를 방지
	const savedBasePath = $derived(
		savedRollupSnapshot
			? buildRollupNotePath(
					savedRollupSnapshot.folder ?? "",
					savedRollupSnapshot.title || fallbackRollupTitle,
					{ avoidCollision: false },
				)
			: null,
	);

	// 현재 제목·폴더가 이미 저장된 기존 회고 노트와 일치하고 파일이 실제 존재하는지 여부
	const isUpdatingSavedNote = $derived.by(() => {
		void vaultRevision;
		if (!savedRollupPath) return false;
		const desiredLower = desiredBasePath.toLowerCase();
		const matchesSavedPath = desiredLower === savedRollupPath.toLowerCase();
		const matchesSavedBase =
			savedBasePath !== null && desiredLower === savedBasePath.toLowerCase();
		if (!matchesSavedPath && !matchesSavedBase) return false;
		return plugin.app.vault.getAbstractFileByPath(savedRollupPath) instanceof TFile;
	});

	// 미저장 또는 저장 후 폴더·제목·본문이 수정된 초안이 있는지 여부
	const hasUnsavedRollupDraft = $derived(
		rollupMarkdown.trim().length > 0 &&
			(!savedRollupPath ||
				savedRollupSnapshot === null ||
				savedRollupSnapshot.markdown !== rollupMarkdown ||
				savedRollupSnapshot.title !== rollupTitle ||
				(savedRollupSnapshot.folder !== undefined &&
					savedRollupSnapshot.folder !== normalizedEffectiveOutputFolder)),
	);

	const matchingNotesCount = $derived(matchingNotes === null ? null : matchingNotes.length);

	const rollupStatusText = $derived.by(() => {
		if (!rollupProgress) {
			return $tStore("dailyNote.rollup.generating");
		}
		if (rollupProgress.stage === "chunk") {
			return $tStore("dailyNote.rollup.progressChunk", {
				current: rollupProgress.current,
				total: rollupProgress.total,
			});
		}
		if (rollupProgress.stage === "reduce") {
			return $tStore("dailyNote.rollup.progressReduce");
		}
		return $tStore("dailyNote.rollup.progressMemory");
	});

	const maxAllowedDays = $derived(
		isPro ? PRO_MAX_DAILY_RANGE_DAYS : FREE_MAX_DAILY_RANGE_DAYS,
	);

	const rangeDays = $derived.by(() => {
		try {
			return calculateInclusiveDateRangeDays(startDate, endDate);
		} catch {
			return 0;
		}
	});

	const rangeValidationError = $derived.by<"invalid" | "exceeds_max" | null>(() => {
		if (!startDate || !endDate || rangeDays <= 0) {
			return "invalid";
		}
		if (rangeDays > maxAllowedDays) {
			return "exceeds_max";
		}
		return null;
	});

	// 저장 시 생성·업데이트될 예상 볼트 경로 (saveRollupNoteToVault SSOT 규칙과 동일)
	const previewSavePath = $derived.by(() => {
		void vaultRevision;
		if (isUpdatingSavedNote && savedRollupPath) {
			return savedRollupPath;
		}
		return buildRollupNotePath(
			effectiveOutputFolder,
			rollupTitle || `Review ${effectiveDraftStartDate} ~ ${effectiveDraftEndDate}`,
			{ app: plugin.app, avoidCollision: true },
		);
	});

	let noteCountRequestSeq = 0;
	async function refreshNoteCount(): Promise<void> {
		const reqId = ++noteCountRequestSeq;
		if (!startDate || !endDate || rangeDays <= 0) {
			matchingNotes = [];
			isNotesListExpanded = false;
			return;
		}
		const maxAllowed = isPro ? PRO_MAX_DAILY_RANGE_DAYS : FREE_MAX_DAILY_RANGE_DAYS;
		if (rangeDays > maxAllowed) {
			matchingNotes = null;
			isNotesListExpanded = false;
			return;
		}
		isCountingNotes = true;
		try {
			const entries = await listDailyNotesInRange(plugin.app, startDate, endDate, {
				maxDays: maxAllowed,
			});
			if (reqId !== noteCountRequestSeq) return;
			matchingNotes = entries;
			if (entries.length === 0) {
				isNotesListExpanded = false;
			}
		} catch {
			if (reqId !== noteCountRequestSeq) return;
			matchingNotes = [];
			isNotesListExpanded = false;
		} finally {
			if (reqId === noteCountRequestSeq) {
				isCountingNotes = false;
			}
		}
	}

	let outputFolderRequestSeq = 0;
	async function refreshOutputFolder(
		period: DailyRollupPeriod,
		configuredFolder: string,
	): Promise<void> {
		const reqId = ++outputFolderRequestSeq;
		const prefs = {
			...resolveDailyNotePreferences(plugin.settings),
			rollupOutputFolder: configuredFolder.trim(),
		};
		let folder: string;
		try {
			folder = await resolveRollupOutputFolder(plugin.app, prefs, period);
		} catch {
			folder = prefs.rollupOutputFolder;
		}
		if (reqId === outputFolderRequestSeq) {
			resolvedOutputFolder = folder;
		}
	}

	$effect(() => {
		// startDate, endDate, isPro, 볼트 파일 변경 시 발견된 데일리노트 목록 갱신
		void startDate;
		void endDate;
		void isPro;
		void vaultRevision;
		void refreshNoteCount();
	});

	$effect(() => {
		// Pro → Free 런타임 다운그레이드 시 잠긴 프리셋/범위를 무료 주간 7일로 복구
		if (
			!isPro &&
			(rollupPeriod !== "weekly" ||
				rangeDays <= 0 ||
				rangeDays > FREE_MAX_DAILY_RANGE_DAYS)
		) {
			resetDailyRollupToFreeRange();
		}
	});

	$effect(() => {
		// 탭 전환·초안 저장·실행 시작 시 재생성 확인 바를 자동으로 닫습니다.
		if (confirmingRegenerate && (!hasUnsavedRollupDraft || isRollupRunning || activeTab !== "rollup")) {
			confirmingRegenerate = false;
		}
	});

	$effect(() => {
		// 회고 기간(초안 존재 시 생성 시점 기간 기준) 또는 설정의 회고 저장 폴더 변경 시 저장 예정 폴더 갱신
		const period = rollupMarkdown ? effectiveDraftPeriod : rollupPeriod;
		const configuredFolder = configuredOutputFolder;
		void refreshOutputFolder(period, configuredFolder);
	});

	function selectPeriodPreset(next: DailyRollupPeriod): void {
		if (isRollupRunning) return;
		if (!isPro && next !== "weekly") {
			requestProUpgrade(plugin.app, {
				focusFeature: "daily-note",
				reasonMessage: $tStore("dailyNote.rollup.proRangeNotice"),
			});
			return;
		}
		confirmingRegenerate = false;
		// 자정 경과 후에도 최신 날짜 기준 프리셋 범위를 계산
		const currentTodayIso = getTodayIsoDate();
		if (next === "weekly") {
			patchDailyState({
				rollupPeriod: next,
				rollupError: null,
				endDate: currentTodayIso,
				startDate: shiftIsoDate(currentTodayIso, -6),
			});
		} else if (next === "monthly") {
			patchDailyState({
				rollupPeriod: next,
				rollupError: null,
				endDate: currentTodayIso,
				startDate: shiftIsoDate(currentTodayIso, -29),
			});
		} else {
			patchDailyState({
				rollupPeriod: next,
				rollupError: null,
			});
		}
	}

	async function handleGenerateRollup(force = false): Promise<void> {
		if (isRollupRunning || !hasConfiguredModel) return;
		if (!isPro && (rollupPeriod !== "weekly" || rangeDays > FREE_MAX_DAILY_RANGE_DAYS)) {
			requestProUpgrade(plugin.app, {
				focusFeature: "daily-note",
				reasonMessage: $tStore("dailyNote.rollup.proRangeNotice"),
			});
			return;
		}
		if (!force && hasUnsavedRollupDraft) {
			confirmingRegenerate = true;
			return;
		}
		confirmingRegenerate = false;
		const prevMarkdown = rollupMarkdown;
		await manager.runRollupInHub();
		if ($dailyStore.rollupMarkdown && $dailyStore.rollupMarkdown !== prevMarkdown) {
			previewViewMode = "rendered";
			window.requestAnimationFrame(() => {
				previewSectionEl?.scrollIntoView?.({ behavior: "smooth", block: "start" });
			});
		}
	}

	function cancelRollup(): void {
		manager.cancelRollupInHub();
	}

	async function handleSaveRollup(): Promise<void> {
		await manager.saveRollupNote();
	}
</script>

<div class="lumina-daily-rollup" class:is-mobile={isMobile}>
	<div class="lumina-daily-presets">
		<button
			type="button"
			class="lumina-daily-preset"
			class:is-active={rollupPeriod === "weekly"}
			disabled={isRollupRunning}
			onclick={() => selectPeriodPreset("weekly")}
		>
			{$tStore("dailyNote.rollup.presetWeekly")}
		</button>
		<button
			type="button"
			class="lumina-daily-preset"
			class:is-active={rollupPeriod === "monthly"}
			disabled={isRollupRunning}
			onclick={() => selectPeriodPreset("monthly")}
		>
			{$tStore("dailyNote.rollup.presetMonthly")}{!isPro ? " 🔒 PRO" : ""}
		</button>
		<button
			type="button"
			class="lumina-daily-preset"
			class:is-active={rollupPeriod === "custom"}
			disabled={isRollupRunning}
			onclick={() => selectPeriodPreset("custom")}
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

	<DailyTemplateBar
		kind="rollup"
		validation={rollupTemplateValidation}
		{isPro}
		disabled={isRollupRunning || creatingStarterKind !== null}
		isCreatingStarter={creatingStarterKind === "rollup"}
		onPick={() => onPickTemplate("rollup")}
		onCreateStarter={() => onCreateStarterTemplate("rollup")}
		onReset={() => onResetTemplate("rollup")}
		onOpen={onOpenNote}
	/>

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
			disabled={isRollupRunning || isCountingNotes || rangeValidationError !== null || matchingNotesCount === 0 || !hasConfiguredModel}
			onclick={() => void handleGenerateRollup()}
		>
			<span class="lumina-daily-btn-icon" use:iconAction={"sparkles"}></span>
			<span>
				{isRollupRunning
					? rollupStatusText
					: $tStore("dailyNote.rollup.generateBtn")}
			</span>
		</button>
	</div>

	{#if confirmingRegenerate}
		<div class="lumina-daily-confirm-bar" role="alert">
			<span class="lumina-daily-confirm-bar__msg">
				{$tStore("dailyNote.rollup.confirmRegeneratePrompt")}
			</span>
			<div class="lumina-daily-confirm-bar__actions">
				<button
					type="button"
					class="mod-warning lumina-daily-confirm-bar__ok"
					disabled={isRollupRunning}
					onclick={() => void handleGenerateRollup(true)}
				>
					{$tStore("dailyNote.rollup.confirmRegenerateBtn")}
				</button>
				<button
					type="button"
					class="lumina-daily-confirm-bar__cancel"
					onclick={() => {
						confirmingRegenerate = false;
					}}
				>
					{$tStore("common.cancel")}
				</button>
			</div>
		</div>
	{/if}

	{#if rollupError}
		<div class="lumina-daily-error">{rollupError}</div>
	{/if}

	{#if isStreamingRollup}
		<div class="lumina-daily-field">
			<span class="lumina-daily-field__label">
				{$tStore("common.preview")}
			</span>
			<div
				class="lumina-daily-streaming-box"
				bind:this={streamingBoxEl}
				onscroll={streamingAutoScroll.handleScroll}
			>
				<pre class="lumina-daily-streaming-pre">{rollupStreamingMarkdown}</pre>
			</div>
		</div>
	{/if}

	{#if rollupMarkdown && !isStreamingRollup && (!isRollupRunning || rollupProgress?.stage === "memory")}
		<div class="lumina-daily-preview" bind:this={previewSectionEl}>
			{#if rollupUsedMapReduce}
				<div class="lumina-daily-hint">{$tStore("dailyNote.rollup.mapReduceBadge")}</div>
			{/if}

			<div class="lumina-daily-field">
				<div class="lumina-daily-save-meta">
					<div class="lumina-daily-field">
						<label class="lumina-daily-field__label" for="lumina-rollup-title">
							{$tStore("dailyNote.rollup.titleLabel")}
						</label>
						<div class="lumina-daily-title-input-wrap">
							<input
								id="lumina-rollup-title"
								type="text"
								class="lumina-daily-title-input"
								value={rollupTitle}
								disabled={isRollupRunning}
								oninput={(e) => {
									if (isRollupRunning) return;
									patchDailyState({ rollupTitle: (e.currentTarget as HTMLInputElement).value });
								}}
								placeholder={$tStore("dailyNote.rollup.titlePlaceholder")}
							/>
							<span class="lumina-daily-title-ext">.md</span>
						</div>
					</div>

					<div class="lumina-daily-field">
						<label class="lumina-daily-field__label" for="lumina-rollup-folder">
							{$tStore("dailyNote.rollup.folderLabel")}
						</label>
						<BatchFolderSelect
							id="lumina-rollup-folder"
							folders={vaultFolders}
							value={effectiveOutputFolder}
							disabled={isRollupRunning}
							placeholder={$tStore("dailyNote.rollup.folderPlaceholder")}
							onChange={(val) => {
								if (isRollupRunning) return;
								patchDailyState({ rollupFolderOverride: val });
							}}
						/>
					</div>
				</div>
				<div class="lumina-daily-save-path">
					{$tStore("dailyNote.rollup.savePathPreview", { path: previewSavePath })}
				</div>
			</div>

			<div class="lumina-daily-field">
				<div class="lumina-daily-field__header">
					<span class="lumina-daily-field__label">
						{$tStore("dailyNote.rollup.contentLabel")}
					</span>
					<div
						class="lumina-daily-view-toggle"
						role="group"
						aria-label={$tStore("dailyNote.rollup.contentLabel")}
					>
						<button
							type="button"
							class="lumina-daily-view-toggle__btn"
							class:is-active={previewViewMode === "rendered"}
							aria-pressed={previewViewMode === "rendered"}
							onclick={() => {
								previewViewMode = "rendered";
							}}
						>
							<span class="lumina-daily-btn-icon" use:iconAction={"eye"}></span>
							<span>{$tStore("common.preview")}</span>
						</button>
						<button
							type="button"
							class="lumina-daily-view-toggle__btn"
							class:is-active={previewViewMode === "edit"}
							aria-pressed={previewViewMode === "edit"}
							onclick={() => {
								previewViewMode = "edit";
							}}
						>
							<span class="lumina-daily-btn-icon" use:iconAction={"pencil"}></span>
							<span>{$tStore("dailyNote.rollup.editModeBtn")}</span>
						</button>
					</div>
				</div>

				{#if previewViewMode === "rendered"}
					<MarkdownPreview
						app={plugin.app}
						markdown={rollupMarkdown}
						sourcePath={effectiveOutputFolder || ""}
						className="lumina-daily-rendered-preview"
					/>
				{:else}
					<textarea
						class="lumina-daily-textarea"
						rows="16"
						aria-label={$tStore("dailyNote.rollup.contentLabel")}
						value={rollupMarkdown}
						disabled={isRollupRunning}
						oninput={(e) => {
							if (isRollupRunning) return;
							patchDailyState({ rollupMarkdown: (e.currentTarget as HTMLTextAreaElement).value });
						}}
					></textarea>
				{/if}
			</div>

			<div class="lumina-daily-rollup__actions">
				<button
					type="button"
					class="mod-cta"
					disabled={isRollupRunning || isSavingRollup || (isUpdatingSavedNote && !hasUnsavedRollupDraft)}
					onclick={() => void handleSaveRollup()}
				>
					{isUpdatingSavedNote
						? $tStore("dailyNote.rollup.updateBtn")
						: $tStore("dailyNote.rollup.saveBtn")}
				</button>
				{#if savedRollupPath}
					<button
						type="button"
						class="lumina-daily-saved-label"
						title={$tStore("common.openNote")}
						onclick={() => onOpenNote(savedRollupPath)}
					>
						<span class="lumina-daily-btn-icon" use:iconAction={"file-text"}></span>
						<span>{savedRollupPath}</span>
					</button>
				{/if}
			</div>
		</div>
	{/if}

	{#if !isRollupRunning && memoryCandidates.length > 0}
		<DailyMemoryCandidatesSection {manager} />
	{/if}
</div>

<style>
	button {
		cursor: pointer;
	}

	button:disabled {
		cursor: not-allowed;
	}

	.lumina-daily-preview,
	.lumina-daily-rollup {
		display: flex;
		flex-direction: column;
		gap: 10px;
	}

	.lumina-daily-preview {
		margin-top: 4px;
		padding-top: 14px;
		border-top: 1px solid var(--background-modifier-border);
		gap: 12px;
	}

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

	.is-mobile .lumina-daily-rollup__actions.is-primary-row {
		flex-wrap: wrap;
	}

	@media (max-width: 560px) {
		.lumina-daily-rollup__actions.is-primary-row {
			flex-wrap: wrap;
		}
	}

	button.lumina-daily-generate-btn {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		gap: 6px;
		min-height: 34px;
		min-width: 0;
		max-width: 100%;
		padding: 0 16px;
		white-space: nowrap;
	}

	button.lumina-daily-generate-btn > span:last-child {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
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

	.is-mobile .lumina-daily-dates {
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

	.lumina-daily-field {
		display: flex;
		flex-direction: column;
		gap: 6px;
	}

	.lumina-daily-field__header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
	}

	.lumina-daily-field__label {
		font-size: 0.82em;
		font-weight: 600;
		color: var(--text-muted);
	}

	.lumina-daily-title-input-wrap {
		display: flex;
		align-items: center;
		border: 1px solid var(--background-modifier-border);
		border-radius: 6px;
		background: var(--background-modifier-form-field);
		transition: border-color 0.15s ease, box-shadow 0.15s ease;
	}

	.lumina-daily-title-input-wrap:focus-within {
		border-color: var(--interactive-accent);
		box-shadow: 0 0 0 1px var(--interactive-accent);
	}

	.lumina-daily-title-input-wrap input.lumina-daily-title-input,
	.lumina-daily-title-input-wrap input.lumina-daily-title-input:focus {
		flex: 1;
		width: 100%;
		border: none;
		background: transparent;
		box-shadow: none;
		outline: none;
		font-size: 0.96em;
		font-weight: 600;
		padding: 7px 10px;
	}

	/* 모바일 iOS 자동 줌 방지 (스코프 선택자 명시도 보강) */
	.is-mobile .lumina-daily-title-input-wrap input.lumina-daily-title-input,
	.is-mobile .lumina-daily-title-input-wrap input.lumina-daily-title-input:focus {
		font-size: 16px;
	}

	.lumina-daily-title-ext {
		padding: 0 10px 0 4px;
		font-family: var(--font-monospace);
		font-size: 0.82em;
		color: var(--text-faint);
		user-select: none;
	}

	.lumina-daily-save-meta {
		display: grid;
		grid-template-columns: minmax(0, 1.35fr) minmax(0, 1fr);
		gap: 10px;
		align-items: start;
	}

	.is-mobile .lumina-daily-save-meta {
		grid-template-columns: 1fr;
	}

	@media (max-width: 560px) {
		.lumina-daily-save-meta {
			grid-template-columns: 1fr;
		}
	}

	.lumina-daily-confirm-bar {
		display: flex;
		align-items: center;
		justify-content: space-between;
		flex-wrap: wrap;
		gap: 8px;
		padding: 8px 12px;
		border-radius: 8px;
		border: 1px solid color-mix(in srgb, var(--text-warning) 45%, transparent);
		background: color-mix(in srgb, var(--text-warning) 10%, var(--background-secondary));
		font-size: 0.84em;
	}

	.lumina-daily-confirm-bar__msg {
		color: var(--text-warning);
		font-weight: 500;
	}

	.lumina-daily-confirm-bar__actions {
		display: flex;
		align-items: center;
		gap: 6px;
		flex-shrink: 0;
	}

	.lumina-daily-save-path {
		font-family: var(--font-monospace);
		font-size: 0.78em;
		color: var(--text-muted);
		overflow-wrap: anywhere;
	}

	.lumina-daily-view-toggle {
		display: inline-flex;
		align-items: center;
		gap: 2px;
		padding: 2px;
		border-radius: 6px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-secondary);
		flex-shrink: 0;
	}

	button.lumina-daily-view-toggle__btn {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		height: auto;
		margin: 0;
		padding: 3px 9px;
		border: none;
		border-radius: 4px;
		background: transparent;
		box-shadow: none;
		color: var(--text-muted);
		font-size: 0.78em;
		font-weight: 500;
		cursor: pointer;
	}

	button.lumina-daily-view-toggle__btn:hover {
		color: var(--text-normal);
		box-shadow: none;
	}

	button.lumina-daily-view-toggle__btn.is-active {
		background: var(--background-primary);
		color: var(--text-normal);
		font-weight: 600;
		box-shadow: 0 1px 2px rgba(0, 0, 0, 0.08);
	}

	.lumina-daily-streaming-box {
		min-height: 220px;
		max-height: 55vh;
		overflow-y: auto;
		overflow-anchor: none;
		padding: 14px 16px;
		border-radius: 8px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-primary);
	}

	.lumina-daily-streaming-pre {
		margin: 0;
		white-space: pre-wrap;
		word-break: break-word;
		font-family: var(--font-text);
		font-size: 0.9em;
		line-height: 1.6;
	}

	:global(.lumina-daily-rendered-preview) {
		min-height: 260px;
		max-height: 55vh;
		overflow-y: auto;
		padding: 16px 18px;
		border-radius: 8px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-primary);
		font-size: 0.92em;
		line-height: 1.65;
		user-select: text;
	}

	:global(.lumina-daily-rendered-preview > :first-child) {
		margin-top: 0;
	}

	:global(.lumina-daily-rendered-preview > :last-child) {
		margin-bottom: 0;
	}

	.lumina-daily-textarea {
		width: 100%;
		min-height: 280px;
		max-height: 60vh;
		padding: 12px 14px;
		font-family: var(--font-monospace);
		font-size: 0.86em;
		line-height: 1.55;
		resize: vertical;
	}

	button.lumina-daily-saved-label {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		height: auto;
		margin: 0;
		padding: 3px 6px;
		border: none;
		border-radius: 4px;
		background: transparent;
		box-shadow: none;
		font-size: 0.82em;
		color: var(--text-accent);
		text-decoration: underline;
		text-underline-offset: 2px;
		overflow-wrap: anywhere;
		cursor: pointer;
	}

	button.lumina-daily-saved-label:hover {
		background: var(--background-modifier-hover);
		box-shadow: none;
	}
</style>

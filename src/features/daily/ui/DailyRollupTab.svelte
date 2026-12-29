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
	import DailyRollupRangeCard from "./DailyRollupRangeCard.svelte";
	import DailyRollupResultPane from "./DailyRollupResultPane.svelte";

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

	// 저장된 회고 노트 파일이 현재 볼트에 실제로 존재하는지 여부 (삭제·이동 시 즉시 false)
	const savedRollupFileExists = $derived.by(() => {
		void vaultRevision;
		if (!savedRollupPath) return false;
		return plugin.app.vault.getAbstractFileByPath(savedRollupPath) instanceof TFile;
	});

	// 볼트에 실제 존재하는 유효 저장 경로 (삭제·이동된 경우 링크 숨김 및 미저장 상태 복원)
	const activeSavedRollupPath = $derived(
		savedRollupFileExists && savedRollupPath ? savedRollupPath : null,
	);

	// 현재 제목·폴더가 이미 저장된 기존 회고 노트와 일치하고 파일이 실제 존재하는지 여부
	const isUpdatingSavedNote = $derived.by(() => {
		if (!activeSavedRollupPath) return false;
		const desiredLower = desiredBasePath.toLowerCase();
		const matchesSavedPath = desiredLower === activeSavedRollupPath.toLowerCase();
		const matchesSavedBase =
			savedBasePath !== null && desiredLower === savedBasePath.toLowerCase();
		return matchesSavedPath || matchesSavedBase;
	});

	// 미저장 또는 저장 후 삭제·폴더·제목·본문이 변경된 초안이 있는지 여부
	const hasUnsavedRollupDraft = $derived(
		rollupMarkdown.trim().length > 0 &&
			(!activeSavedRollupPath ||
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
	<DailyRollupRangeCard
		{rollupPeriod}
		{startDate}
		{endDate}
		{rangeDays}
		{isPro}
		{isRollupRunning}
		{isCountingNotes}
		{matchingNotes}
		{matchingNotesCount}
		{rangeValidationError}
		{maxAllowedDays}
		bind:isNotesListExpanded
		onSelectPeriodPreset={selectPeriodPreset}
		{onOpenNote}
	/>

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
		<DailyRollupResultPane
			{plugin}
			bind:previewSectionEl
			{rollupUsedMapReduce}
			{rollupTitle}
			{rollupMarkdown}
			{isRollupRunning}
			{isSavingRollup}
			{isUpdatingSavedNote}
			{hasUnsavedRollupDraft}
			savedRollupPath={activeSavedRollupPath}
			{vaultFolders}
			{effectiveOutputFolder}
			{previewSavePath}
			bind:previewViewMode
			onSaveRollup={() => void handleSaveRollup()}
			{onOpenNote}
		/>
	{/if}

	{#if !isRollupRunning && memoryCandidates.length > 0}
		<DailyMemoryCandidatesSection {manager} />
	{/if}
</div>

<style>
	.lumina-daily-rollup :global(button) {
		cursor: pointer;
	}

	.lumina-daily-rollup :global(button:disabled) {
		cursor: not-allowed;
	}

	.lumina-daily-rollup {
		display: flex;
		flex-direction: column;
		gap: 10px;
	}

	.lumina-daily-rollup :global(.lumina-daily-rollup__actions) {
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

	.lumina-daily-rollup :global(.lumina-daily-btn-icon) {
		display: inline-flex;
		align-items: center;
	}

	.lumina-daily-rollup :global(.lumina-daily-btn-icon svg) {
		width: 14px;
		height: 14px;
	}

	.lumina-daily-error {
		padding: 8px 10px;
		border-radius: 6px;
		background: var(--background-modifier-error);
		color: var(--text-on-accent);
		font-size: 0.85em;
	}

	.lumina-daily-rollup :global(.lumina-daily-field) {
		display: flex;
		flex-direction: column;
		gap: 6px;
	}

	.lumina-daily-rollup :global(.lumina-daily-field__label) {
		font-size: 0.82em;
		font-weight: 600;
		color: var(--text-muted);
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
</style>

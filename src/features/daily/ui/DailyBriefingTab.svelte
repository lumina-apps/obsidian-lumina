<script lang="ts">
	import { TFile } from "obsidian";
	import { onDestroy } from "svelte";
	import type LuminaPlugin from "../../../main";
	import { dailyStore } from "../../../core/store/dailyStore";
	import {
		findDailyNoteFileForExactPath,
		getDailyNotePath,
		getTodayIsoDate,
	} from "../../../core/vault/dailyNoteService";
	import { tStore } from "../../../shared/locales/index";
	import MarkdownPreview from "../../../shared/ui/MarkdownPreview.svelte";
	import { iconAction } from "../../../shared/utils/domUtils";
	import { useAutoScroll } from "../../../shared/utils/useAutoScroll.svelte.ts";
	import type {
		DailyBriefingMode,
		DailyTemplateKind,
	} from "../../../shared/types/daily.types";
	import { findBriefingCalloutRanges } from "../dailyNoteFormatters";
	import type { DailyNoteManager } from "../dailyNoteManager";
	import type { DailyTemplateValidationResult } from "../dailyTemplates";
	import DailyTemplateBar from "./DailyTemplateBar.svelte";

	let {
		plugin,
		manager,
		isPro,
		isMobile,
		vaultRevision,
		todayDate = "",
		hasConfiguredModel = true,
		creatingStarterKind,
		morningTemplateValidation,
		eveningTemplateValidation,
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
		todayDate?: string;
		hasConfiguredModel?: boolean;
		creatingStarterKind: DailyTemplateKind | null;
		morningTemplateValidation: DailyTemplateValidationResult;
		eveningTemplateValidation: DailyTemplateValidationResult;
		onPickTemplate: (kind: DailyTemplateKind) => void;
		onCreateStarterTemplate: (kind: DailyTemplateKind) => void;
		onResetTemplate: (kind: DailyTemplateKind) => void;
		onOpenNote: (path: string) => void;
	} = $props();

	let briefingResultSectionEl = $state<HTMLDivElement | null>(null);
	let streamingBoxEl = $state<HTMLDivElement | null>(null);
	let todayDailyNotePath = $state("");
	let todayDailyNoteExists = $state(false);
	let confirmingDuplicateMode = $state<DailyBriefingMode | null>(null);

	const isBriefingRunning = $derived($dailyStore.isBriefingRunning);
	const activeBriefingMode = $derived($dailyStore.activeBriefingMode);
	const briefingError = $derived($dailyStore.briefingError);
	const briefingStreamingMarkdown = $derived($dailyStore.briefingStreamingMarkdown);
	const isStreamingBriefing = $derived(
		isBriefingRunning && Boolean(briefingStreamingMarkdown),
	);
	const lastBriefingResult = $derived($dailyStore.lastBriefingResult);
	const hasActivePreview = $derived(
		isStreamingBriefing ||
			Boolean(
				!isBriefingRunning &&
					lastBriefingResult &&
					!lastBriefingResult.undone &&
					lastBriefingResult.markdown,
			),
	);
	const streamingAutoScroll = useAutoScroll(() => streamingBoxEl);
	let wasStreamingBriefing = false;

	// 브리핑·랩업 실시간 스트리밍 중 사용자가 위로 올리지 않았다면 하단으로 자동 스크롤합니다.
	$effect(() => {
		const active = isStreamingBriefing;
		const streamingText = briefingStreamingMarkdown;
		if (active && !wasStreamingBriefing) {
			streamingAutoScroll.resetUserScrolledUp();
		}
		wasStreamingBriefing = active;
		if (active && streamingText) {
			void streamingAutoScroll.scrollToBottomIfPinned("instant");
		}
	});

	onDestroy(() => {
		streamingAutoScroll.destroy();
	});

	let targetNoteRequestSeq = 0;
	async function refreshTodayDailyNoteTarget(): Promise<void> {
		const reqId = ++targetNoteRequestSeq;
		// 자정 경과 시 어제 날짜가 고착되지 않도록 호출 시점에 동적으로 오늘 날짜 계산
		const currentTodayIso = getTodayIsoDate();
		try {
			const path = await getDailyNotePath(plugin.app, currentTodayIso);
			if (reqId !== targetNoteRequestSeq) return;
			const { file } = findDailyNoteFileForExactPath(plugin.app, path, {
				matchMode: "unique",
			});
			todayDailyNotePath = file ? file.path : path;
			todayDailyNoteExists = file instanceof TFile;
		} catch {
			if (reqId !== targetNoteRequestSeq) return;
			const fallbackPath = `${currentTodayIso}.md`;
			todayDailyNotePath = fallbackPath;
			todayDailyNoteExists = plugin.app.vault.getAbstractFileByPath(fallbackPath) instanceof TFile;
		}
	}

	$effect(() => {
		// 삽입 결과 변경, 볼트 파일 변경, 또는 자정 경과(todayDate 변경) 시 오늘 데일리노트 경로·존재 여부 갱신
		void lastBriefingResult;
		void vaultRevision;
		void todayDate;
		void refreshTodayDailyNoteTarget();
	});

	$effect(() => {
		// 실행이 시작되면 중복 삽입 확인 바를 자동으로 닫습니다.
		if (confirmingDuplicateMode && isBriefingRunning) {
			confirmingDuplicateMode = null;
		}
	});

	/** 접힘 콜아웃(`> [!tip]-`)을 미리보기에서는 펼침 상태로 렌더링하도록 변환합니다. */
	function expandCalloutForPreview(markdown: string): string {
		return markdown.replace(/^(>\s*\[![^\]]+\])-/m, "$1+");
	}

	/** 오늘 노트에 동일 날짜·모드 콜아웃이 이미 있으면 교체/추가 선택 바를 노출합니다. */
	async function handleBriefingClick(mode: DailyBriefingMode): Promise<void> {
		if (isBriefingRunning || !hasConfiguredModel) return;
		const currentTodayIso = getTodayIsoDate();
		if (typeof plugin.app.vault?.read === "function") {
			try {
				const path = await getDailyNotePath(plugin.app, currentTodayIso);
				const { file } = findDailyNoteFileForExactPath(plugin.app, path, {
					matchMode: "unique",
				});
				if (file instanceof TFile) {
					const existingContent = await plugin.app.vault.read(file);
					if (findBriefingCalloutRanges(existingContent, mode, currentTodayIso).length > 0) {
						confirmingDuplicateMode = mode;
						return;
					}
				}
			} catch {
				// 중복 검사 실패 시 기존 실행 흐름으로 폴백
			}
		}
		await runBriefing(mode, "append");
	}

	async function runBriefing(
		mode: DailyBriefingMode,
		conflictStrategy: "append" | "replace" = "append",
	): Promise<void> {
		confirmingDuplicateMode = null;
		const prevResult = $dailyStore.lastBriefingResult;
		await manager.runBriefingInHub(mode, { conflictStrategy });
		const nextResult = $dailyStore.lastBriefingResult;
		if (nextResult && nextResult !== prevResult) {
			window.requestAnimationFrame(() => {
				briefingResultSectionEl?.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
			});
		}
	}

	function cancelBriefing(): void {
		manager.cancelBriefingInHub();
	}

	async function handleUndoBriefing(): Promise<void> {
		await manager.undoLastBriefing();
	}
</script>

{#if todayDailyNotePath}
	<div class="lumina-daily-target-bar">
		<span
			class="lumina-daily-target-bar__icon"
			use:iconAction={"file-text"}
			aria-hidden="true"
		></span>
		<span class="lumina-daily-target-bar__label">
			{$tStore("dailyNote.briefing.targetNoteLabel")}
		</span>
		<code class="lumina-daily-target-bar__path">{todayDailyNotePath}</code>
		{#if !todayDailyNoteExists}
			<span class="lumina-daily-target-bar__hint">
				({$tStore("dailyNote.briefing.targetNoteAutoCreate")})
			</span>
		{/if}
	</div>
{/if}

<div
	class="lumina-daily-hub__cards"
	class:is-mobile={isMobile}
	class:is-compact-desktop={!isMobile && hasActivePreview}
>
	<div class="lumina-daily-card">
		<div class="lumina-daily-card__top">
			<span class="lumina-daily-card__icon" use:iconAction={"sunrise"}></span>
			<span class="lumina-daily-card__title">
				{$tStore("dailyNote.briefing.morningTitle")}
			</span>
		</div>
		<p
			class="lumina-daily-card__desc"
			title={$tStore("dailyNote.briefing.morningDesc")}
		>
			{$tStore("dailyNote.briefing.morningDesc")}
		</p>
		<DailyTemplateBar
			kind="morning"
			validation={morningTemplateValidation}
			{isPro}
			disabled={isBriefingRunning || creatingStarterKind !== null}
			isCreatingStarter={creatingStarterKind === "morning"}
			onPick={() => onPickTemplate("morning")}
			onCreateStarter={() => onCreateStarterTemplate("morning")}
			onReset={() => onResetTemplate("morning")}
			onOpen={onOpenNote}
		/>
		<button
			type="button"
			class="mod-cta lumina-daily-card__btn"
			disabled={isBriefingRunning || !hasConfiguredModel}
			onclick={() => void handleBriefingClick("morning")}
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
		<p
			class="lumina-daily-card__desc"
			title={$tStore("dailyNote.briefing.eveningDesc")}
		>
			{$tStore("dailyNote.briefing.eveningDesc")}
		</p>
		<DailyTemplateBar
			kind="evening"
			validation={eveningTemplateValidation}
			{isPro}
			disabled={isBriefingRunning || creatingStarterKind !== null}
			isCreatingStarter={creatingStarterKind === "evening"}
			onPick={() => onPickTemplate("evening")}
			onCreateStarter={() => onCreateStarterTemplate("evening")}
			onReset={() => onResetTemplate("evening")}
			onOpen={onOpenNote}
		/>
		<button
			type="button"
			class="mod-cta lumina-daily-card__btn"
			disabled={isBriefingRunning || !hasConfiguredModel}
			onclick={() => void handleBriefingClick("evening")}
		>
			{isBriefingRunning && activeBriefingMode === "evening"
				? $tStore("dailyNote.briefing.generatingWrapup")
				: $tStore("dailyNote.briefing.eveningBtn")}
		</button>
	</div>
</div>

{#if confirmingDuplicateMode && !isBriefingRunning}
	{@const dupMode = confirmingDuplicateMode}
	<div class="lumina-daily-confirm-bar" role="alert">
		<span class="lumina-daily-confirm-bar__msg">
			{$tStore(
				dupMode === "evening"
					? "dailyNote.briefing.duplicateConfirmEveningPrompt"
					: "dailyNote.briefing.duplicateConfirmMorningPrompt",
			)}
		</span>
		<div class="lumina-daily-confirm-bar__actions">
			<button
				type="button"
				class="mod-warning"
				onclick={() => void runBriefing(dupMode, "replace")}
			>
				{$tStore("dailyNote.briefing.replaceExistingBtn")}
			</button>
			<button
				type="button"
				onclick={() => void runBriefing(dupMode, "append")}
			>
				{$tStore("dailyNote.briefing.insertAsNewBtn")}
			</button>
			<button
				type="button"
				onclick={() => {
					confirmingDuplicateMode = null;
				}}
			>
				{$tStore("common.cancel")}
			</button>
		</div>
	</div>
{/if}

{#if isBriefingRunning}
	<div class="lumina-daily-status">
		<span>
			{$tStore(
				activeBriefingMode === "evening"
					? "dailyNote.briefing.generatingWrapup"
					: "dailyNote.briefing.generating",
			)}
		</span>
		<button type="button" onclick={cancelBriefing}>{$tStore("common.cancel")}</button>
	</div>
{/if}

{#if isStreamingBriefing}
	<div class="lumina-daily-field" class:lumina-daily-preview-fill={!isMobile}>
		<span class="lumina-daily-field__label">
			{$tStore("common.preview")}
		</span>
		<div
			class="lumina-daily-streaming-box"
			class:is-desktop-fill={!isMobile}
			bind:this={streamingBoxEl}
			onscroll={streamingAutoScroll.handleScroll}
		>
			<pre class="lumina-daily-streaming-pre">{briefingStreamingMarkdown}</pre>
		</div>
	</div>
{/if}

{#if briefingError}
	<div class="lumina-daily-error">{briefingError}</div>
{/if}

{#if lastBriefingResult && !isBriefingRunning}
	{@const result = lastBriefingResult}
	<div
		class="lumina-daily-briefing-result"
		class:is-desktop-fill={!isMobile && !result.undone && Boolean(result.markdown)}
		bind:this={briefingResultSectionEl}
	>
		<div class="lumina-daily-result-bar">
			<span class="lumina-daily-result-bar__msg">
				{result.undone
					? $tStore(
							result.replacedBlock
								? result.mode === "evening"
									? "dailyNote.briefing.restoredWrapupNotice"
									: "dailyNote.briefing.restoredNotice"
								: result.mode === "evening"
									? "dailyNote.briefing.undoneWrapupNotice"
									: "dailyNote.briefing.undoneNotice",
						)
					: $tStore("dailyNote.briefing.appliedNotice", { path: result.path })}
			</span>
			<div class="lumina-daily-result-bar__actions">
				<button type="button" onclick={() => onOpenNote(result.path)}>
					{$tStore("common.openNote")}
				</button>
				{#if !result.undone}
					<button type="button" onclick={() => void handleUndoBriefing()}>
						{$tStore("common.undo")}
					</button>
				{/if}
			</div>
		</div>

		{#if !result.undone && result.markdown}
			<div class="lumina-daily-field" class:lumina-daily-preview-fill={!isMobile}>
				<span class="lumina-daily-field__label">
					{$tStore("common.preview")}
				</span>
				<MarkdownPreview
					app={plugin.app}
					markdown={expandCalloutForPreview(result.markdown)}
					sourcePath={result.path}
					className={`lumina-daily-rendered-preview lumina-daily-briefing-preview${!isMobile ? " is-desktop-fill" : ""}`}
				/>
			</div>
		{/if}
	</div>
{/if}

<style>
	button {
		cursor: pointer;
	}

	button:disabled {
		cursor: not-allowed;
	}

	.lumina-daily-target-bar {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 6px;
		padding: 6px 10px;
		border: 1px solid var(--background-modifier-border);
		border-radius: 8px;
		background: var(--background-secondary);
		font-size: 0.82em;
		color: var(--text-muted);
		flex-shrink: 0;
	}

	.lumina-daily-target-bar__icon {
		display: inline-flex;
		align-items: center;
		color: var(--text-accent);
		flex-shrink: 0;
	}

	.lumina-daily-target-bar__icon :global(svg) {
		width: 14px;
		height: 14px;
	}

	.lumina-daily-target-bar__label {
		font-weight: 500;
		color: var(--text-normal);
	}

	.lumina-daily-target-bar__path {
		padding: 1px 6px;
		border-radius: 4px;
		background: var(--background-primary);
		border: 1px solid var(--background-modifier-border);
		font-family: var(--font-monospace);
		font-size: 0.92em;
		color: var(--text-normal);
		word-break: break-all;
	}

	.lumina-daily-target-bar__hint {
		font-size: 0.92em;
		color: var(--text-muted);
	}

	.lumina-daily-hub__cards {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 10px;
		flex-shrink: 0;
	}

	.lumina-daily-hub__cards.is-mobile {
		grid-template-columns: 1fr;
		gap: 12px;
	}

	.lumina-daily-card {
		display: flex;
		flex-direction: column;
		gap: 6px;
		min-width: 0;
		padding: 10px 12px;
		border: 1px solid var(--background-modifier-border);
		border-radius: 9px;
		background: var(--background-secondary);
	}

	.lumina-daily-hub__cards.is-mobile .lumina-daily-card {
		gap: 10px;
		padding: 14px;
	}

	.lumina-daily-card :global(.lumina-daily-tpl-bar) {
		padding: 4px 8px;
		gap: 4px 8px;
	}

	.lumina-daily-card__top {
		display: flex;
		align-items: center;
		gap: 7px;
	}

	.lumina-daily-card__icon {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 22px;
		height: 22px;
		border-radius: 5px;
		background: var(--background-primary);
		border: 1px solid var(--background-modifier-border);
		color: var(--text-accent);
		flex-shrink: 0;
	}

	.lumina-daily-card__icon :global(svg) {
		width: 13px;
		height: 13px;
	}

	.lumina-daily-card__title {
		font-weight: 600;
		font-size: 0.92em;
	}

	.lumina-daily-card__desc {
		margin: 0;
		flex: 1;
		font-size: 0.8em;
		line-height: 1.38;
		color: var(--text-muted);
	}

	.lumina-daily-hub__cards.is-compact-desktop .lumina-daily-card__desc {
		display: -webkit-box;
		-webkit-line-clamp: 2;
		line-clamp: 2;
		-webkit-box-orient: vertical;
		overflow: hidden;
	}

	button.lumina-daily-card__btn {
		width: 100%;
		min-height: 30px;
		padding: 4px 10px;
		font-size: 0.88em;
		justify-content: center;
	}

	.lumina-daily-hub__cards.is-mobile button.lumina-daily-card__btn {
		min-height: 36px;
		padding: 6px 12px;
		font-size: 0.92em;
	}

	.lumina-daily-briefing-result {
		display: flex;
		flex-direction: column;
		gap: 8px;
		padding-top: 8px;
		border-top: 1px solid var(--background-modifier-border);
	}

	.lumina-daily-briefing-result.is-desktop-fill {
		flex: 1;
		min-height: 0;
	}

	.lumina-daily-result-bar__msg {
		overflow-wrap: anywhere;
	}

	.lumina-daily-status,
	.lumina-daily-result-bar {
		display: flex;
		align-items: center;
		justify-content: space-between;
		flex-wrap: wrap;
		gap: 8px;
		padding: 6px 10px;
		border-radius: 6px;
		background: var(--background-secondary);
		font-size: 0.84em;
		flex-shrink: 0;
	}

	.lumina-daily-result-bar__actions {
		display: flex;
		flex-wrap: wrap;
		gap: 8px;
		align-items: center;
		justify-content: flex-end;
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
		flex-shrink: 0;
	}

	.lumina-daily-confirm-bar__msg {
		color: var(--text-warning);
		font-weight: 500;
	}

	.lumina-daily-confirm-bar__actions {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 6px;
		flex-shrink: 0;
	}

	.lumina-daily-error {
		padding: 8px 10px;
		border-radius: 6px;
		background: var(--background-modifier-error);
		color: var(--text-on-accent);
		font-size: 0.85em;
		flex-shrink: 0;
	}

	.lumina-daily-field {
		display: flex;
		flex-direction: column;
		gap: 6px;
	}

	.lumina-daily-field.lumina-daily-preview-fill {
		flex: 1;
		min-height: 0;
	}

	.lumina-daily-field__label {
		font-size: 0.82em;
		font-weight: 600;
		color: var(--text-muted);
		flex-shrink: 0;
	}

	.lumina-daily-streaming-box {
		min-height: 140px;
		max-height: 55vh;
		overflow-y: auto;
		overflow-anchor: none;
		padding: 14px 16px;
		border-radius: 8px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-primary);
	}

	.lumina-daily-streaming-box.is-desktop-fill {
		flex: 1;
		min-height: 180px;
		max-height: none;
	}

	.lumina-daily-streaming-pre {
		margin: 0;
		white-space: pre-wrap;
		word-break: break-word;
		font-family: var(--font-text);
		font-size: 0.9em;
		line-height: 1.6;
	}

	:global(.lumina-daily-rendered-preview.lumina-daily-briefing-preview) {
		min-height: 140px;
		max-height: 55vh;
		overflow-y: auto;
		padding: 14px 16px;
		border-radius: 8px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-primary);
		font-size: 0.92em;
		line-height: 1.65;
		user-select: text;
	}

	:global(.lumina-daily-rendered-preview.lumina-daily-briefing-preview.is-desktop-fill) {
		flex: 1;
		min-height: 180px;
		max-height: none;
	}

	:global(.lumina-daily-rendered-preview.lumina-daily-briefing-preview > :first-child) {
		margin-top: 0;
	}

	:global(.lumina-daily-rendered-preview.lumina-daily-briefing-preview > :last-child) {
		margin-bottom: 0;
	}
</style>

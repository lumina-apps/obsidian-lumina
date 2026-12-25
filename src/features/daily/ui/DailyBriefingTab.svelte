<script lang="ts">
	import { TFile } from "obsidian";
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
	import type {
		DailyBriefingMode,
		DailyTemplateKind,
	} from "../../../shared/types/daily.types";
	import type { DailyNoteManager } from "../dailyNoteManager";
	import type { DailyTemplateValidationResult } from "../dailyTemplates";
	import DailyTemplateBar from "./DailyTemplateBar.svelte";

	let {
		plugin,
		manager,
		isPro,
		isMobile,
		vaultRevision,
		morningTemplateValidation,
		eveningTemplateValidation,
		onPickTemplate,
		onResetTemplate,
		onOpenNote,
	}: {
		plugin: LuminaPlugin;
		manager: DailyNoteManager;
		isPro: boolean;
		isMobile: boolean;
		vaultRevision: number;
		morningTemplateValidation: DailyTemplateValidationResult;
		eveningTemplateValidation: DailyTemplateValidationResult;
		onPickTemplate: (kind: DailyTemplateKind) => void;
		onResetTemplate: (kind: DailyTemplateKind) => void;
		onOpenNote: (path: string) => void;
	} = $props();

	let briefingResultSectionEl = $state<HTMLDivElement | null>(null);
	let todayDailyNotePath = $state("");
	let todayDailyNoteExists = $state(false);

	const isBriefingRunning = $derived($dailyStore.isBriefingRunning);
	const activeBriefingMode = $derived($dailyStore.activeBriefingMode);
	const briefingError = $derived($dailyStore.briefingError);
	const lastBriefingResult = $derived($dailyStore.lastBriefingResult);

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
		// 삽입 결과 변경 또는 볼트 파일 변경 시 오늘 데일리노트 경로·존재 여부 갱신
		void lastBriefingResult;
		void vaultRevision;
		void refreshTodayDailyNoteTarget();
	});

	/** 접힘 콜아웃(`> [!tip]-`)을 미리보기에서는 펼침 상태로 렌더링하도록 변환합니다. */
	function expandCalloutForPreview(markdown: string): string {
		return markdown.replace(/^(>\s*\[![^\]]+\])-/m, "$1+");
	}

	async function runBriefing(mode: DailyBriefingMode): Promise<void> {
		await manager.runBriefingInHub(mode);
		if ($dailyStore.lastBriefingResult) {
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

<div class="lumina-daily-hub__cards" class:is-mobile={isMobile}>
	<div class="lumina-daily-card">
		<div class="lumina-daily-card__top">
			<span class="lumina-daily-card__icon" use:iconAction={"sunrise"}></span>
			<span class="lumina-daily-card__title">
				{$tStore("dailyNote.briefing.morningTitle")}
			</span>
		</div>
		<p class="lumina-daily-card__desc">{$tStore("dailyNote.briefing.morningDesc")}</p>
		<DailyTemplateBar
			kind="morning"
			validation={morningTemplateValidation}
			{isPro}
			disabled={isBriefingRunning}
			onPick={() => onPickTemplate("morning")}
			onReset={() => onResetTemplate("morning")}
			onOpen={onOpenNote}
		/>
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
		<DailyTemplateBar
			kind="evening"
			validation={eveningTemplateValidation}
			{isPro}
			disabled={isBriefingRunning}
			onPick={() => onPickTemplate("evening")}
			onReset={() => onResetTemplate("evening")}
			onOpen={onOpenNote}
		/>
		<button
			type="button"
			class="mod-cta lumina-daily-card__btn"
			disabled={isBriefingRunning}
			onclick={() => void runBriefing("evening")}
		>
			{isBriefingRunning && activeBriefingMode === "evening"
				? $tStore("dailyNote.briefing.generatingWrapup")
				: $tStore("dailyNote.briefing.eveningBtn")}
		</button>
	</div>
</div>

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

{#if briefingError}
	<div class="lumina-daily-error">{briefingError}</div>
{/if}

{#if lastBriefingResult}
	{@const result = lastBriefingResult}
	<div class="lumina-daily-briefing-result" bind:this={briefingResultSectionEl}>
		<div class="lumina-daily-result-bar">
			<span class="lumina-daily-result-bar__msg">
				{result.undone
					? $tStore(
							result.mode === "evening"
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
			<div class="lumina-daily-field">
				<span class="lumina-daily-field__label">
					{$tStore("common.preview")}
				</span>
				<MarkdownPreview
					app={plugin.app}
					markdown={expandCalloutForPreview(result.markdown)}
					sourcePath={result.path}
					className="lumina-daily-rendered-preview lumina-daily-briefing-preview"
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
		padding: 8px 12px;
		border: 1px solid var(--background-modifier-border);
		border-radius: 8px;
		background: var(--background-secondary);
		font-size: 0.84em;
		color: var(--text-muted);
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
		gap: 12px;
	}

	.lumina-daily-hub__cards.is-mobile {
		grid-template-columns: 1fr;
	}

	.lumina-daily-card {
		display: flex;
		flex-direction: column;
		gap: 10px;
		padding: 16px;
		border: 1px solid var(--background-modifier-border);
		border-radius: 10px;
		background: var(--background-secondary);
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

	.lumina-daily-briefing-result {
		display: flex;
		flex-direction: column;
		gap: 10px;
		padding-top: 10px;
		border-top: 1px solid var(--background-modifier-border);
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
		padding: 8px 10px;
		border-radius: 6px;
		background: var(--background-secondary);
		font-size: 0.86em;
	}

	.lumina-daily-result-bar__actions {
		display: flex;
		flex-wrap: wrap;
		gap: 8px;
		align-items: center;
		justify-content: flex-end;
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

	.lumina-daily-field__label {
		font-size: 0.82em;
		font-weight: 600;
		color: var(--text-muted);
	}

	:global(.lumina-daily-rendered-preview.lumina-daily-briefing-preview) {
		min-height: 140px;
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

	:global(.lumina-daily-rendered-preview.lumina-daily-briefing-preview > :first-child) {
		margin-top: 0;
	}

	:global(.lumina-daily-rendered-preview.lumina-daily-briefing-preview > :last-child) {
		margin-bottom: 0;
	}
</style>

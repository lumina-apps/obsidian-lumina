<script module lang="ts">
	import type { TranslationKeys } from "../locales/locale.types";

	/** 미리보기 패널 상단 요약 칩 항목 */
	export interface TemplatePreviewChip {
		/** 표시할 텍스트 */
		text: string;
		/** 시각적 강조 변형 */
		variant?: "mono" | "accent" | "muted";
		/** 호버 툴팁 */
		title?: string;
	}

	/** 커스텀 템플릿 지원 변수 칩 정의 */
	export interface TemplatePreviewVariableSpec {
		/** 고유 키 */
		key: string;
		/** 삽입/복사할 토큰 (예: `{{summary}}`) */
		token: string;
		/** 변수 설명 번역 키 */
		descKey: TranslationKeys;
	}

	/** 인라인 편집 미저장 초안의 실시간 미리보기 결과 */
	export interface TemplatePreviewLiveResult {
		/** 실시간 렌더링용 마크다운 본문 */
		markdownBody: string;
		/** 실시간 갱신된 요약 칩 목록 */
		chips: TemplatePreviewChip[];
	}

	/** 기존 기능별 단위 테스트 및 E2E 셀렉터 호환을 위한 선택적 클래스 훅 */
	export interface TemplatePreviewCompatClasses {
		root?: string;
		badge?: string;
		title?: string;
		pill?: string;
		proPill?: string;
		filePath?: string;
		headerActions?: string;
		openBtn?: string;
		modeToggle?: string;
		modeBtn?: string;
		proBanner?: string;
		proActions?: string;
		starterBanner?: string;
		starterActions?: string;
		chip?: string;
		varsToggle?: string;
		varChip?: string;
		source?: string;
		editor?: string;
		rendered?: string;
		footer?: string;
	}
</script>

<script lang="ts">
	import { Notice, Platform, TFile, type App } from "obsidian";
	import { tick } from "svelte";
	import { debugLogger } from "../debugLogger";
	import { tStore } from "../locales/index";
	import { copyToClipboard } from "../utils/clipboardUtils";
	import { normalizeError } from "../utils/errorUtils";
	import { icon } from "../utils/iconAction";
	import { insertTemplateTokenAtSelection } from "../utils/vaultTemplateUtils";
	import { revealLeafOnMobile } from "../utils/workspaceNavUtils";
	import MarkdownPreview from "./MarkdownPreview.svelte";

	let {
		app,
		logDomain,
		hoverSource,
		badgeText,
		templateTitle,
		description,
		secondaryBadgeText,
		isPro,
		isProTemplate,
		isLockedProPreview = false,
		isCustomTemplate,
		isCustomVaultFile,
		customFilePath,
		rawTemplateText,
		markdownBody,
		chips = [],
		buildLiveDraftPreview,
		defaultViewMode = "rendered",
		compact = false,
		studioFull = false,
		openFileLabel,
		sourceViewLabel,
		renderedViewLabel,
		lockedProNotice,
		backToFreeLabel,
		starterHint,
		createStarterLabel,
		pickTemplateLabel,
		isCreatingStarter = false,
		variableSpecs,
		supportedVarsLabel,
		copyVarTooltip,
		formatVarCopied,
		footerNote,
		onUpgradePro,
		onSwitchToFree,
		onCreateStarter,
		onPickCustomTemplate,
		compat = {},
	}: {
		app: App;
		logDomain: string;
		hoverSource: string;
		badgeText: string;
		templateTitle: string;
		description?: string;
		secondaryBadgeText?: string;
		isPro: boolean;
		isProTemplate: boolean;
		isLockedProPreview?: boolean;
		isCustomTemplate: boolean;
		isCustomVaultFile: boolean;
		customFilePath?: string;
		rawTemplateText?: string;
		markdownBody: string;
		chips?: TemplatePreviewChip[];
		buildLiveDraftPreview?: (draftRaw: string) => TemplatePreviewLiveResult;
		defaultViewMode?: "rendered" | "source";
		compact?: boolean;
		studioFull?: boolean;
		openFileLabel: string;
		sourceViewLabel: string;
		renderedViewLabel: string;
		lockedProNotice?: string;
		backToFreeLabel?: string;
		starterHint?: string;
		createStarterLabel?: string;
		pickTemplateLabel?: string;
		isCreatingStarter?: boolean;
		variableSpecs?: readonly TemplatePreviewVariableSpec[];
		supportedVarsLabel?: string;
		copyVarTooltip?: string;
		formatVarCopied?: (token: string) => string;
		footerNote?: string;
		onUpgradePro?: () => void;
		onSwitchToFree?: () => void;
		onCreateStarter?: () => void | Promise<void>;
		onPickCustomTemplate?: () => void;
		compat?: TemplatePreviewCompatClasses;
	} = $props();

	let viewMode = $state<"rendered" | "source">("rendered");
	let hasInitializedViewMode = false;
	$effect(() => {
		if (!hasInitializedViewMode) {
			hasInitializedViewMode = true;
			viewMode = defaultViewMode;
		}
	});

	let showVarChips = $state(false);
	let sourceDraft = $state("");
	let savedBaseline = $state("");
	let loadedFilePath = $state<string | null>(null);
	let isSavingTemplate = $state(false);
	let sourceTextareaEl = $state<HTMLTextAreaElement | null>(null);
	let lastSelection = $state<{ start: number; end: number } | null>(null);

	// 볼트 내 실제 커스텀 템플릿 파일이 로드된 Pro 환경에서만 인라인 편집·변수 삽입·저장을 허용
	const canEditTemplate = $derived(isPro && isCustomVaultFile && Boolean(customFilePath));

	$effect(() => {
		const nextPath = isPro && isCustomVaultFile ? (customFilePath ?? null) : null;
		const nextRaw = rawTemplateText ?? "";
		if (nextPath !== loadedFilePath) {
			loadedFilePath = nextPath;
			sourceDraft = nextRaw;
			savedBaseline = nextRaw;
			lastSelection = null;
			return;
		}
		if (!nextPath) {
			sourceDraft = "";
			savedBaseline = "";
			lastSelection = null;
			return;
		}
		// 동일 파일이 외부에서 수정되었을 때 미저장 편집이 없을 때만 안전하게 동기화
		if (sourceDraft === savedBaseline && nextRaw !== savedBaseline) {
			sourceDraft = nextRaw;
			savedBaseline = nextRaw;
		}
	});

	const isDirty = $derived(canEditTemplate && sourceDraft !== savedBaseline);

	// 인라인 편집 중 렌더링 탭으로 전환하면 저장 전 초안도 즉시 미리보기에 반영
	const liveDraftPreview = $derived.by((): TemplatePreviewLiveResult | null => {
		if (!canEditTemplate || !isDirty || !buildLiveDraftPreview) return null;
		return buildLiveDraftPreview(sourceDraft);
	});

	const displayedMarkdownBody = $derived(
		liveDraftPreview ? liveDraftPreview.markdownBody : markdownBody,
	);
	const displayedChips = $derived(liveDraftPreview ? liveDraftPreview.chips : chips);

	// 원문 텍스트가 있는 커스텀 템플릿에서만 원문 보기를 허용하고 내장 템플릿은 항상 렌더링 보기를 유지
	const showSourceView = $derived(
		(canEditTemplate || Boolean(rawTemplateText)) && viewMode === "source",
	);

	// 원문 편집기가 활성화된 상태에서만 변수 칩 클릭을 커서 삽입으로 처리하고, 렌더링(미리보기) 모드에서는 클립보드 복사로 동작
	const canInsertVarAtCursor = $derived(canEditTemplate && showSourceView);

	function captureTextareaSelection(): void {
		if (!sourceTextareaEl) return;
		lastSelection = {
			start: sourceTextareaEl.selectionStart ?? sourceDraft.length,
			end: sourceTextareaEl.selectionEnd ?? sourceDraft.length,
		};
	}

	async function handleVarChipClick(token: string): Promise<void> {
		if (!canInsertVarAtCursor) {
			const copiedMsg = formatVarCopied ? formatVarCopied(token) : token;
			await copyToClipboard(token, copiedMsg);
			return;
		}

		const activeSelection =
			sourceTextareaEl &&
			typeof document !== "undefined" &&
			document.activeElement === sourceTextareaEl
				? {
						start: sourceTextareaEl.selectionStart ?? sourceDraft.length,
						end: sourceTextareaEl.selectionEnd ?? sourceDraft.length,
					}
				: lastSelection;

		const { nextText, nextCursor } = insertTemplateTokenAtSelection(
			sourceDraft,
			token,
			activeSelection,
		);
		sourceDraft = nextText;
		lastSelection = { start: nextCursor, end: nextCursor };

		await tick();
		if (sourceTextareaEl) {
			sourceTextareaEl.focus();
			sourceTextareaEl.setSelectionRange(nextCursor, nextCursor);
		}
	}

	async function handleSaveTemplate(): Promise<void> {
		if (!canEditTemplate || !isDirty || isSavingTemplate || !customFilePath) return;
		const target = app?.vault?.getAbstractFileByPath?.(customFilePath);
		if (!(target instanceof TFile)) return;
		isSavingTemplate = true;
		try {
			await app.vault.modify(target, sourceDraft);
			savedBaseline = sourceDraft;
			new Notice($tStore("common.templateSaved", { path: customFilePath }));
		} catch (err: unknown) {
			const normalized = normalizeError(err, String(err));
			debugLogger.logError(logDomain, normalized);
			new Notice(normalized.message);
		} finally {
			isSavingTemplate = false;
		}
	}

	function handleSourceKeydown(ev: KeyboardEvent): void {
		if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === "s") {
			ev.preventDefault();
			void handleSaveTemplate();
		}
	}

	async function handleOpenCustomTemplate(): Promise<void> {
		if (!canEditTemplate || !customFilePath) return;
		const target = app?.vault?.getAbstractFileByPath?.(customFilePath);
		if (!(target instanceof TFile)) return;
		const workspace = app?.workspace;
		if (!workspace || typeof workspace.getLeaf !== "function") return;
		const isMobileEnv = typeof Platform !== "undefined" && Boolean(Platform?.isMobile);
		const leaf = workspace.getLeaf("tab");
		await leaf?.openFile?.(target);
		if (isMobileEnv) {
			await revealLeafOnMobile(workspace, leaf);
		}
	}
</script>

<div
	class={`lumina-tpl-preview ${compat.root ?? ""}`.trim()}
	class:is-compact={compact}
	class:is-studio-full={studioFull}
>
	<div class="lumina-tpl-preview__head">
		<div class="lumina-tpl-preview__title-group">
			<span class={`lumina-tpl-preview__badge ${compat.badge ?? ""}`.trim()}>
				{badgeText}
			</span>
			<span class={`lumina-tpl-preview__title ${compat.title ?? ""}`.trim()}>
				{templateTitle}
			</span>
			{#if secondaryBadgeText}
				<span class={`lumina-tpl-preview__pill ${compat.pill ?? ""}`.trim()}>
					{secondaryBadgeText}
				</span>
			{/if}
			{#if isProTemplate && !isPro}
				<span class={`lumina-tpl-preview__pro-pill ${compat.proPill ?? ""}`.trim()}>
					🔒 PRO
				</span>
			{/if}
			{#if isCustomVaultFile && customFilePath}
				<span
					class={`lumina-tpl-preview__file-path ${compat.filePath ?? ""}`.trim()}
					title={customFilePath}
				>
					{customFilePath}
				</span>
			{/if}
		</div>

		{#if canEditTemplate || rawTemplateText}
			<div class={`lumina-tpl-preview__head-actions ${compat.headerActions ?? ""}`.trim()}>
				{#if canEditTemplate}
					<button
						type="button"
						class="lumina-tpl-preview__btn-sm"
						class:is-primary={isDirty}
						data-template-action="save"
						disabled={!isDirty || isSavingTemplate}
						onclick={() => void handleSaveTemplate()}
					>
						<span class="lumina-tpl-preview__btn-icon" use:icon={"save"} aria-hidden="true"></span>
						<span>{$tStore("common.save")}</span>
					</button>
					<button
						type="button"
						class={`lumina-tpl-preview__btn-sm ${compat.openBtn ?? ""}`.trim()}
						data-template-action="open"
						onclick={() => void handleOpenCustomTemplate()}
					>
						<span class="lumina-tpl-preview__btn-icon" use:icon={"external-link"} aria-hidden="true"></span>
						<span>{openFileLabel}</span>
					</button>
				{/if}

				<div
					class={`lumina-tpl-preview__mode-toggle ${compat.modeToggle ?? ""}`.trim()}
					role="group"
				>
					<button
						type="button"
						class={`lumina-tpl-preview__mode-btn ${compat.modeBtn ?? ""}`.trim()}
						class:is-active={showSourceView}
						aria-pressed={showSourceView}
						onclick={() => {
							viewMode = "source";
						}}
					>
						{sourceViewLabel}
					</button>
					<button
						type="button"
						class={`lumina-tpl-preview__mode-btn ${compat.modeBtn ?? ""}`.trim()}
						class:is-active={!showSourceView}
						aria-pressed={!showSourceView}
						onclick={() => {
							viewMode = "rendered";
						}}
					>
						{renderedViewLabel}
					</button>
				</div>
			</div>
		{/if}
	</div>

	{#if description}
		<p class="lumina-tpl-preview__desc">{description}</p>
	{/if}

	{#if isLockedProPreview && lockedProNotice}
		<div class={`lumina-tpl-preview__banner is-pro ${compat.proBanner ?? ""}`.trim()} role="status">
			<span class="lumina-tpl-preview__banner-text">{lockedProNotice}</span>
			<div class={`lumina-tpl-preview__banner-actions ${compat.proActions ?? ""}`.trim()}>
				{#if onUpgradePro}
					<button
						type="button"
						class="lumina-tpl-preview__btn-sm is-primary"
						onclick={onUpgradePro}
					>
						{$tStore("common.upgradeToPro")}
					</button>
				{/if}
				{#if onSwitchToFree && backToFreeLabel}
					<button
						type="button"
						class="lumina-tpl-preview__btn-sm"
						onclick={onSwitchToFree}
					>
						{backToFreeLabel}
					</button>
				{/if}
			</div>
		</div>
	{/if}

	{#if isCustomTemplate && isPro && !isCustomVaultFile && starterHint}
		<div class={`lumina-tpl-preview__banner ${compat.starterBanner ?? ""}`.trim()} role="status">
			<span class="lumina-tpl-preview__banner-text">{starterHint}</span>
			<div class={`lumina-tpl-preview__banner-actions ${compat.starterActions ?? ""}`.trim()}>
				{#if onCreateStarter && createStarterLabel}
					<button
						type="button"
						class="lumina-tpl-preview__btn-sm is-primary"
						disabled={isCreatingStarter}
						onclick={() => void onCreateStarter()}
					>
						<span class="lumina-tpl-preview__btn-icon" use:icon={"file-plus"} aria-hidden="true"></span>
						<span>{createStarterLabel}</span>
					</button>
				{/if}
				{#if onPickCustomTemplate && pickTemplateLabel}
					<button
						type="button"
						class="lumina-tpl-preview__btn-sm"
						onclick={onPickCustomTemplate}
					>
						{pickTemplateLabel}
					</button>
				{/if}
			</div>
		</div>
	{/if}

	{#if displayedChips.length > 0}
		<div class="lumina-tpl-preview__chips">
			{#each displayedChips as chip, idx (`${chip.text}-${idx}`)}
				<span
					class={`lumina-tpl-preview__chip ${compat.chip ?? ""}`.trim()}
					class:is-mono={chip.variant === "mono" || !chip.variant}
					class:is-accent={chip.variant === "accent"}
					class:is-muted={chip.variant === "muted"}
					title={chip.title}
				>
					{chip.text}
				</span>
			{/each}
		</div>
	{/if}

	{#if isCustomTemplate && variableSpecs && variableSpecs.length > 0 && supportedVarsLabel}
		<div class="lumina-tpl-preview__vars">
			<button
				type="button"
				class={`lumina-tpl-preview__vars-toggle ${compat.varsToggle ?? ""}`.trim()}
				aria-expanded={showVarChips}
				onclick={() => (showVarChips = !showVarChips)}
			>
				{supportedVarsLabel} ({variableSpecs.length}) {showVarChips ? "▴" : "▾"}
			</button>
			{#if showVarChips}
				<div class="lumina-tpl-preview__var-chips">
					{#each variableSpecs as spec (spec.key)}
						<button
							type="button"
							class={`lumina-tpl-preview__var-chip ${compat.varChip ?? ""}`.trim()}
							title={`${$tStore(spec.descKey)} — ${canInsertVarAtCursor ? $tStore("common.insertVarTooltip") : (copyVarTooltip ?? "")}`}
							onmousedown={(ev) => {
								if (canInsertVarAtCursor) {
									ev.preventDefault();
								}
							}}
							onclick={() => void handleVarChipClick(spec.token)}
						>
							{spec.token}
						</button>
					{/each}
				</div>
			{/if}
		</div>
	{/if}

	<div
		class="lumina-tpl-preview__body"
		class:is-muted={!isCustomVaultFile}
		class:is-editing={showSourceView && canEditTemplate}
	>
		{#if showSourceView && canEditTemplate}
			<textarea
				bind:this={sourceTextareaEl}
				class={`lumina-tpl-preview__editor ${compat.editor ?? ""}`.trim()}
				spellcheck="false"
				aria-label={sourceViewLabel}
				value={sourceDraft}
				oninput={(ev) => {
					sourceDraft = (ev.currentTarget as HTMLTextAreaElement).value;
					captureTextareaSelection();
				}}
				onselect={captureTextareaSelection}
				onkeyup={captureTextareaSelection}
				onclick={captureTextareaSelection}
				onblur={captureTextareaSelection}
				onkeydown={handleSourceKeydown}
			></textarea>
		{:else if showSourceView && rawTemplateText}
			<pre class={`lumina-tpl-preview__source ${compat.source ?? ""}`.trim()}>{rawTemplateText}</pre>
		{:else}
			<MarkdownPreview
				{app}
				markdown={displayedMarkdownBody}
				className={`lumina-tpl-preview__rendered ${compat.rendered ?? ""}`.trim()}
				{hoverSource}
			/>
		{/if}
	</div>

	{#if footerNote}
		<div class={`lumina-tpl-preview__footer ${compat.footer ?? ""}`.trim()}>
			{footerNote}
		</div>
	{/if}
</div>

<style>
	.lumina-tpl-preview {
		display: flex;
		flex-direction: column;
		gap: 10px;
		padding: 14px;
		border-radius: 10px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-primary);
		box-sizing: border-box;
		flex: 1 1 auto;
		min-width: 0;
		min-height: 260px;
	}

	.lumina-tpl-preview.is-compact {
		flex: 0 0 auto;
		padding: 10px 12px;
		gap: 8px;
		min-height: 0;
	}

	.lumina-tpl-preview.is-studio-full {
		flex: 1 1 auto;
		min-height: 0;
		height: 100%;
	}

	.lumina-tpl-preview__head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		flex-wrap: wrap;
		gap: 8px;
		padding-bottom: 8px;
		border-bottom: 1px solid var(--background-modifier-border);
	}

	.lumina-tpl-preview__title-group {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 6px;
		min-width: 0;
	}

	.lumina-tpl-preview__badge {
		padding: 2px 7px;
		border-radius: 999px;
		font-size: 11px;
		font-weight: 600;
		color: var(--interactive-accent);
		background: color-mix(in srgb, var(--interactive-accent) 12%, transparent);
		border: 1px solid color-mix(in srgb, var(--interactive-accent) 30%, transparent);
	}

	.lumina-tpl-preview__title {
		font-size: var(--font-ui-small, 13px);
		font-weight: 600;
		color: var(--text-normal);
	}

	.lumina-tpl-preview__pill {
		padding: 1px 6px;
		border-radius: 999px;
		font-size: 10.5px;
		color: var(--text-muted);
		background: var(--background-secondary);
		border: 1px solid var(--background-modifier-border);
	}

	.lumina-tpl-preview__pro-pill {
		padding: 1px 6px;
		border-radius: 999px;
		font-size: 10.5px;
		font-weight: 600;
		color: var(--text-warning);
		border: 1px solid color-mix(in srgb, var(--text-warning) 45%, transparent);
		background: color-mix(in srgb, var(--text-warning) 10%, transparent);
	}

	.lumina-tpl-preview__file-path {
		font-size: 11.5px;
		color: var(--text-muted);
		font-family: var(--font-monospace);
		overflow-wrap: anywhere;
		word-break: break-word;
	}

	.lumina-tpl-preview__head-actions {
		display: inline-flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 6px;
	}

	button.lumina-tpl-preview__btn-sm {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		height: 26px;
		padding: 0 9px;
		border-radius: 6px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-secondary);
		color: var(--text-normal);
		font-size: 11.5px;
		cursor: pointer;
		box-shadow: none;
		white-space: nowrap;
	}

	button.lumina-tpl-preview__btn-sm:hover:not(:disabled) {
		background: var(--background-modifier-hover);
	}

	button.lumina-tpl-preview__btn-sm.is-primary {
		background: var(--interactive-accent);
		border-color: var(--interactive-accent);
		color: var(--text-on-accent);
		font-weight: 600;
	}

	button.lumina-tpl-preview__btn-sm:disabled {
		opacity: 0.6;
		cursor: not-allowed;
	}

	.lumina-tpl-preview__btn-icon {
		display: inline-flex;
		align-items: center;
		flex-shrink: 0;
	}

	.lumina-tpl-preview__btn-icon :global(svg) {
		width: 13px;
		height: 13px;
	}

	.lumina-tpl-preview__mode-toggle {
		display: inline-flex;
		align-items: center;
		gap: 2px;
		padding: 2px;
		border-radius: 6px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-secondary);
		flex-shrink: 0;
	}

	button.lumina-tpl-preview__mode-btn {
		display: inline-flex;
		align-items: center;
		height: 22px;
		padding: 0 8px;
		border: none;
		border-radius: 4px;
		background: transparent;
		box-shadow: none;
		color: var(--text-muted);
		font-size: 11.5px;
		font-weight: 500;
		white-space: nowrap;
		cursor: pointer;
	}

	button.lumina-tpl-preview__mode-btn:hover {
		color: var(--text-normal);
		background: var(--background-modifier-hover);
	}

	button.lumina-tpl-preview__mode-btn.is-active,
	button.lumina-tpl-preview__mode-btn.is-active:hover {
		background: var(--interactive-accent);
		color: var(--text-on-accent);
		font-weight: 600;
	}

	.lumina-tpl-preview__desc {
		margin: 0;
		font-size: 12px;
		color: var(--text-muted);
		line-height: 1.4;
	}

	.lumina-tpl-preview__banner {
		display: flex;
		align-items: center;
		justify-content: space-between;
		flex-wrap: wrap;
		gap: 8px;
		padding: 8px 10px;
		border-radius: 7px;
		border: 1px solid color-mix(in srgb, var(--interactive-accent) 35%, transparent);
		background: color-mix(in srgb, var(--interactive-accent) 8%, var(--background-secondary));
		font-size: 12px;
		line-height: 1.4;
	}

	.lumina-tpl-preview__banner-text {
		flex: 1 1 200px;
		min-width: 0;
		color: var(--text-normal);
	}

	.lumina-tpl-preview__banner-actions {
		display: inline-flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 6px;
	}

	.lumina-tpl-preview__chips {
		display: flex;
		flex-wrap: wrap;
		gap: 5px;
	}

	.lumina-tpl-preview__chip {
		padding: 2px 7px;
		border-radius: 5px;
		font-size: 11px;
		color: var(--text-muted);
		background: var(--background-secondary);
		border: 1px solid var(--background-modifier-border);
	}

	.lumina-tpl-preview__chip.is-mono {
		font-family: var(--font-monospace);
	}

	.lumina-tpl-preview__chip.is-accent {
		color: var(--text-accent);
		border-color: color-mix(in srgb, var(--interactive-accent) 35%, transparent);
		background: color-mix(in srgb, var(--interactive-accent) 8%, var(--background-secondary));
	}

	.lumina-tpl-preview__chip.is-muted {
		font-style: italic;
	}

	.lumina-tpl-preview__vars {
		display: flex;
		flex-direction: column;
		gap: 5px;
	}

	button.lumina-tpl-preview__vars-toggle {
		align-self: flex-start;
		height: auto;
		padding: 2px 0;
		border: none;
		background: transparent;
		box-shadow: none;
		font-size: 11.5px;
		font-weight: 600;
		color: var(--interactive-accent);
		cursor: pointer;
	}

	.lumina-tpl-preview__var-chips {
		display: flex;
		flex-wrap: wrap;
		gap: 4px;
	}

	button.lumina-tpl-preview__var-chip {
		height: auto;
		padding: 2px 6px;
		border-radius: 4px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-secondary);
		color: var(--text-normal);
		font-family: var(--font-monospace);
		font-size: 11px;
		cursor: pointer;
		box-shadow: none;
	}

	button.lumina-tpl-preview__var-chip:hover {
		border-color: var(--interactive-accent);
		color: var(--interactive-accent);
	}

	.lumina-tpl-preview__body {
		flex: 1 1 auto;
		min-height: 180px;
		overflow-y: auto;
		padding: 10px 12px;
		border-radius: 8px;
		background: var(--background-secondary);
		font-size: 13.5px;
		line-height: 1.55;
	}

	.lumina-tpl-preview.is-compact .lumina-tpl-preview__body {
		min-height: 120px;
		max-height: 240px;
	}

	.lumina-tpl-preview.is-studio-full .lumina-tpl-preview__body {
		flex: 1 1 auto;
		min-height: 200px;
		max-height: none;
	}

	@container capture-studio (max-width: 720px) {
		.lumina-tpl-preview.is-studio-full {
			flex: 0 0 auto;
			height: auto;
		}

		.lumina-tpl-preview.is-studio-full .lumina-tpl-preview__body {
			flex: 0 0 auto;
			max-height: 520px;
		}
	}

	.lumina-tpl-preview__body.is-muted {
		opacity: 0.9;
	}

	.lumina-tpl-preview__body.is-editing {
		padding: 0;
		display: flex;
		flex-direction: column;
		overflow: hidden;
		border: 1px solid var(--background-modifier-border);
	}

	.lumina-tpl-preview__body.is-editing:focus-within {
		border-color: var(--interactive-accent);
	}

	.lumina-tpl-preview__editor {
		width: 100%;
		flex: 1 1 auto;
		min-height: 220px;
		padding: 10px 12px;
		border: none;
		background: transparent;
		color: var(--text-normal);
		font-family: var(--font-monospace);
		font-size: 12px;
		line-height: 1.5;
		resize: none;
		box-sizing: border-box;
		outline: none;
		box-shadow: none;
	}

	.lumina-tpl-preview.is-compact .lumina-tpl-preview__editor {
		min-height: 140px;
	}

	.lumina-tpl-preview__source {
		margin: 0;
		white-space: pre-wrap;
		font-family: var(--font-monospace);
		font-size: 12px;
		line-height: 1.5;
		color: var(--text-normal);
	}

	.lumina-tpl-preview__footer {
		font-size: 11.5px;
		color: var(--text-muted);
		line-height: 1.35;
	}
</style>

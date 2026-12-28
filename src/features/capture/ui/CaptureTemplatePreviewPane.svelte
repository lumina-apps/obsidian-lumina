<script lang="ts">
	import { Component, MarkdownRenderer, Notice, Platform, TFile } from "obsidian";
	import { tick } from "svelte";
	import type LuminaPlugin from "../../../main";
	import { settingsStore } from "../../../core/store/settingsStore";
	import { debugLogger } from "../../../shared/debugLogger";
	import { tStore } from "../../../shared/locales/index";
	import type { CaptureSourceItem, CaptureTemplateId } from "../../../shared/types/capture.types";
	import { copyToClipboard } from "../../../shared/utils/clipboardUtils";
	import { normalizeError } from "../../../shared/utils/errorUtils";
	import { icon } from "../../../shared/utils/iconAction";
	import { insertTemplateTokenAtSelection } from "../../../shared/utils/vaultTemplateUtils";
	import { revealLeafOnMobile } from "../../../shared/utils/workspaceNavUtils";
	import { resolveSourceCapturePreferences } from "../capturePreferences";
	import { getCaptureTemplateDefinition } from "../templates/captureTemplates";
	import {
		CUSTOM_TEMPLATE_VARIABLE_SPECS,
		createStarterCustomTemplateFile,
		resolveStarterCustomTemplatePath,
	} from "../templates/customTemplateResolver";
	import {
		type TemplatePreviewModel,
		buildBuiltinTemplatePreview,
		buildRenderedCaptureCustomTemplatePreview,
		resolveTemplatePreviewModel,
	} from "../templates/templatePreviewBuilder";

	let {
		plugin,
		templateId,
		isPro,
		isLockedProPreview = false,
		customTemplatePath = "",
		sampleSource,
		secondarySource,
		compact = false,
		isStudioFull = false,
		showEmptyHint = false,
		onUpgradePro,
		onSwitchToFreeTemplate,
		onSelectCustomTemplatePath,
		onPickCustomTemplate,
	}: {
		plugin: LuminaPlugin;
		templateId: CaptureTemplateId;
		isPro: boolean;
		isLockedProPreview?: boolean;
		customTemplatePath?: string;
		sampleSource?: CaptureSourceItem;
		secondarySource?: CaptureSourceItem;
		compact?: boolean;
		isStudioFull?: boolean;
		showEmptyHint?: boolean;
		onUpgradePro?: () => void;
		onSwitchToFreeTemplate?: () => void;
		onSelectCustomTemplatePath?: (path: string) => void;
		onPickCustomTemplate?: () => void;
	} = $props();

	const templateDef = $derived(getCaptureTemplateDefinition(templateId));

	let vaultRevision = $state(0);
	let customViewMode = $state<"rendered" | "source">("source");
	let showVarChips = $state(false);
	let previewContainerEl = $state<HTMLDivElement | null>(null);
	let isCreatingStarter = $state(false);
	let sourceDraft = $state("");
	let savedBaseline = $state("");
	let loadedFilePath = $state<string | null>(null);
	let isSavingTemplate = $state(false);
	let sourceTextareaEl = $state<HTMLTextAreaElement | null>(null);
	let lastSelection = $state<{ start: number; end: number } | null>(null);

	// 볼트 내 커스텀 템플릿 파일 수정·생성·삭제·이름변경을 실시간 감지
	$effect(() => {
		if (templateId !== "custom" || !isPro) return;
		const vault = plugin.app?.vault;
		if (!vault || typeof vault.on !== "function" || typeof vault.offref !== "function") {
			return;
		}
		const bump = () => {
			vaultRevision += 1;
		};
		const refs = [
			vault.on("create", bump),
			vault.on("modify", bump),
			vault.on("delete", bump),
			vault.on("rename", bump),
		];
		return () => {
			for (const ref of refs) {
				vault.offref(ref);
			}
		};
	});

	let previewModel = $state<TemplatePreviewModel | null>(null);

	const syncFallbackModel = $derived(
		buildBuiltinTemplatePreview(templateId, {
			sampleSource,
			secondarySource,
		}),
	);

	$effect(() => {
		void vaultRevision;
		const activeTpl = templateId;
		const activePro = isPro;
		if (activeTpl !== "custom" || !activePro) {
			previewModel = null;
			return;
		}
		const activePath = customTemplatePath;
		const firstSrc = sampleSource;
		const secondSrc = secondarySource;

		let cancelled = false;
		void resolveTemplatePreviewModel(plugin.app, {
			templateId: activeTpl,
			isPro: activePro,
			customTemplatePath: activePath,
			sampleSource: firstSrc,
			secondarySource: secondSrc,
		})
			.then((model) => {
				if (!cancelled) {
					previewModel = model;
				}
			})
			.catch(() => {
				if (!cancelled) {
					previewModel = null;
				}
			});
		return () => {
			cancelled = true;
		};
	});

	const effectiveModel = $derived(
		previewModel && previewModel.templateId === templateId ? previewModel : syncFallbackModel,
	);

	// 볼트 내 실제 커스텀 템플릿 파일이 로드된 Pro 환경에서만 인라인 편집·변수 삽입·저장을 허용
	const canEditTemplate = $derived(
		isPro && effectiveModel.isCustomVaultFile && Boolean(effectiveModel.customFilePath),
	);

	$effect(() => {
		const nextPath =
			isPro && effectiveModel.isCustomVaultFile ? (effectiveModel.customFilePath ?? null) : null;
		const nextRaw = effectiveModel.rawTemplateText ?? "";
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
	const liveDraftPreview = $derived.by(() => {
		if (!canEditTemplate || !isDirty) return null;
		return buildRenderedCaptureCustomTemplatePreview(sourceDraft, {
			sampleSource,
			secondarySource,
			fallbackFrontmatter: effectiveModel.frontmatterPreview,
		});
	});

	// 원문 텍스트가 있는 커스텀 템플릿에서만 원문 모드를 적용하고, 내장 템플릿은 항상 렌더링 보기를 유지
	const showSourceView = $derived(
		(canEditTemplate || Boolean(effectiveModel.rawTemplateText)) && customViewMode === "source",
	);
	const renderedBody = $derived(
		showSourceView
			? null
			: (liveDraftPreview ? liveDraftPreview.markdownBody : effectiveModel.markdownBody),
	);

	const frontmatterSummaryKeys = $derived.by(() => {
		const fm = liveDraftPreview
			? liveDraftPreview.frontmatterPreview
			: effectiveModel.frontmatterPreview;
		const chips: string[] = [];
		if (typeof fm.type === "string" && fm.type) {
			chips.push(`type: ${fm.type}`);
		} else if (typeof fm.source_type === "string" && fm.source_type) {
			chips.push(`source_type: ${fm.source_type}`);
		}
		if (Array.isArray(fm.tags) && fm.tags.length > 0) {
			chips.push(`tags: ${fm.tags.slice(0, 3).map((x) => `#${String(x)}`).join(" ")}`);
		}
		return chips;
	});

	function captureTextareaSelection(): void {
		if (!sourceTextareaEl) return;
		lastSelection = {
			start: sourceTextareaEl.selectionStart ?? sourceDraft.length,
			end: sourceTextareaEl.selectionEnd ?? sourceDraft.length,
		};
	}

	async function handleVarChipClick(token: string): Promise<void> {
		if (!canEditTemplate) {
			await copyToClipboard(
				token,
				$tStore("sourceCapture.preview.varCopied", { token }),
			);
			return;
		}

		const activeSelection =
			sourceTextareaEl && typeof document !== "undefined" && document.activeElement === sourceTextareaEl
				? {
						start: sourceTextareaEl.selectionStart ?? sourceDraft.length,
						end: sourceTextareaEl.selectionEnd ?? sourceDraft.length,
					}
				: lastSelection;

		if (customViewMode !== "source") {
			customViewMode = "source";
		}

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
		if (!canEditTemplate || !isDirty || isSavingTemplate) return;
		const path = effectiveModel.customFilePath;
		if (!path) return;
		const target = plugin.app?.vault?.getAbstractFileByPath?.(path);
		if (!(target instanceof TFile)) return;
		isSavingTemplate = true;
		try {
			await plugin.app.vault.modify(target, sourceDraft);
			savedBaseline = sourceDraft;
			new Notice($tStore("common.templateSaved", { path }));
		} catch (err: unknown) {
			const normalized = normalizeError(err, String(err));
			debugLogger.logError("capture", normalized);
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

	$effect(() => {
		const el = previewContainerEl;
		const body = renderedBody;
		if (!el || !body) return;
		let cancelled = false;
		const comp = new Component();
		comp.load();
		const tempContainer = document.createElement("div");
		void Promise.resolve(
			MarkdownRenderer.render(plugin.app, body, tempContainer, "", comp),
		)
			.then(() => {
				if (cancelled) return;
				el.empty();
				while (tempContainer.firstChild) {
					el.appendChild(tempContainer.firstChild);
				}
			})
			.catch(() => {
				// 렌더링 실패 시 기존 프리뷰 상태를 유지
			});
		return () => {
			cancelled = true;
			comp.unload();
		};
	});

	const liveSettings = $derived($settingsStore ?? plugin.settings);
	const capturePrefs = $derived(resolveSourceCapturePreferences(liveSettings));

	async function handleCreateStarter(): Promise<void> {
		if (!isPro || isCreatingStarter) return;
		isCreatingStarter = true;
		try {
			const preferredPath = resolveStarterCustomTemplatePath(
				capturePrefs.customTemplateFolder,
				plugin.app,
			);
			const created = await createStarterCustomTemplateFile(plugin.app, preferredPath);
			onSelectCustomTemplatePath?.(created.path);
		} finally {
			isCreatingStarter = false;
		}
	}

	async function handleOpenCustomTemplate(): Promise<void> {
		const path = effectiveModel.customFilePath;
		if (!isPro || !effectiveModel.isCustomVaultFile || !path) return;
		const target = plugin.app?.vault?.getAbstractFileByPath?.(path);
		if (!(target instanceof TFile)) return;
		const workspace = plugin.app?.workspace;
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
	class="lumina-capture-tpl-preview"
	class:is-compact={compact}
	class:is-studio-full={isStudioFull}
>
	<div class="lumina-capture-tpl-preview__header">
		<div class="lumina-capture-tpl-preview__title-group">
			<span class="lumina-capture-tpl-preview__badge">
				{$tStore("sourceCapture.preview.structureBadge")}
			</span>
			<strong class="lumina-capture-tpl-preview__name">
				{$tStore(templateDef.labelKey)}
			</strong>
			{#if !templateDef.usesLlm}
				<span class="lumina-capture-tpl-preview__pill">
					{$tStore("sourceCapture.preview.noLlmBadge")}
				</span>
			{/if}
			{#if templateDef.isPro && !isPro}
				<span class="lumina-capture-tpl-preview__pill is-pro">🔒 PRO</span>
			{/if}
			{#if effectiveModel.isCustomVaultFile && effectiveModel.customFilePath}
				<span class="lumina-capture-tpl-preview__file-path" title={effectiveModel.customFilePath}>
					{effectiveModel.customFilePath}
				</span>
			{/if}
		</div>

		{#if canEditTemplate || effectiveModel.rawTemplateText}
			<div class="lumina-capture-tpl-preview__header-actions">
				{#if canEditTemplate}
					<button
						type="button"
						class="lumina-capture-btn-sm"
						class:mod-cta={isDirty}
						data-template-action="save"
						disabled={!isDirty || isSavingTemplate}
						onclick={() => void handleSaveTemplate()}
					>
						<span class="lumina-capture-btn-icon" use:icon={"save"}></span>
						<span>{$tStore("common.save")}</span>
					</button>
					<button
						type="button"
						class="lumina-capture-btn-sm lumina-capture-tpl-preview__open-btn"
						onclick={() => void handleOpenCustomTemplate()}
					>
						<span class="lumina-capture-btn-icon" use:icon={"external-link"}></span>
						<span>{$tStore("sourceCapture.preview.openTemplateBtn")}</span>
					</button>
				{/if}
				<div class="lumina-capture-tpl-preview__mode-toggle" role="group">
					<button
						type="button"
						class="lumina-capture-tpl-preview__mode-btn"
						class:is-active={showSourceView}
						aria-pressed={showSourceView}
						onclick={() => {
							customViewMode = "source";
						}}
					>
						{$tStore("sourceCapture.preview.sourceViewBtn")}
					</button>
					<button
						type="button"
						class="lumina-capture-tpl-preview__mode-btn"
						class:is-active={!showSourceView}
						aria-pressed={!showSourceView}
						onclick={() => {
							customViewMode = "rendered";
						}}
					>
						{$tStore("sourceCapture.preview.renderedViewBtn")}
					</button>
				</div>
			</div>
		{/if}
	</div>

	<p class="lumina-capture-tpl-preview__desc">{$tStore(templateDef.descKey)}</p>

	{#if frontmatterSummaryKeys.length > 0}
		<div class="lumina-capture-tpl-preview__fm-chips">
			{#each frontmatterSummaryKeys as chip (chip)}
				<span class="lumina-capture-tpl-preview__fm-chip">{chip}</span>
			{/each}
		</div>
	{/if}

	{#if isLockedProPreview}
		<div class="lumina-capture-tpl-preview__pro-banner">
			<div class="lumina-capture-tpl-preview__pro-text">
				{$tStore("sourceCapture.preview.lockedProPreviewNotice")}
			</div>
			<div class="lumina-capture-tpl-preview__pro-actions">
				{#if onUpgradePro}
					<button
						type="button"
						class="lumina-capture-btn-sm mod-cta"
						onclick={onUpgradePro}
					>
						{$tStore("common.upgradeToPro")}
					</button>
				{/if}
				{#if onSwitchToFreeTemplate}
					<button
						type="button"
						class="lumina-capture-btn-sm"
						onclick={onSwitchToFreeTemplate}
					>
						{$tStore("sourceCapture.preview.backToFreeBtn")}
					</button>
				{/if}
			</div>
		</div>
	{/if}

	{#if templateId === "custom" && isPro && !effectiveModel.isCustomVaultFile}
		<div class="lumina-capture-tpl-preview__starter-bar">
			<span class="lumina-capture-tpl-preview__starter-hint">
				{effectiveModel.customFileError ?? $tStore("sourceCapture.preview.starterHint")}
			</span>
			<div class="lumina-capture-tpl-preview__starter-actions">
				<button
					type="button"
					class="lumina-capture-btn-sm mod-cta"
					disabled={isCreatingStarter}
					onclick={() => void handleCreateStarter()}
				>
					<span class="lumina-capture-btn-icon" use:icon={"file-plus"}></span>
					<span>{$tStore("sourceCapture.preview.createStarterBtn")}</span>
				</button>
				{#if onPickCustomTemplate}
					<button
						type="button"
						class="lumina-capture-btn-sm"
						onclick={onPickCustomTemplate}
					>
						{$tStore("sourceCapture.pickTemplateBtn")}
					</button>
				{/if}
			</div>
		</div>
	{/if}

	{#if templateId === "custom"}
		<div class="lumina-capture-tpl-preview__vars">
			<button
				type="button"
				class="lumina-capture-tpl-preview__vars-toggle"
				aria-expanded={showVarChips}
				onclick={() => (showVarChips = !showVarChips)}
			>
				{$tStore("sourceCapture.preview.supportedVarsLabel")} ({CUSTOM_TEMPLATE_VARIABLE_SPECS.length}) {showVarChips ? "▴" : "▾"}
			</button>
			{#if showVarChips}
				<div class="lumina-capture-tpl-preview__var-chips">
					{#each CUSTOM_TEMPLATE_VARIABLE_SPECS as spec (spec.key)}
						<button
							type="button"
							class="lumina-capture-tpl-preview__var-chip"
							title={`${$tStore(spec.descKey)} — ${$tStore(canEditTemplate ? "common.insertVarTooltip" : "sourceCapture.preview.copyVarTooltip")}`}
							onmousedown={(ev) => {
								if (canEditTemplate) {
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
		class="lumina-capture-tpl-preview__body"
		class:is-editing={showSourceView && canEditTemplate}
	>
		{#if showSourceView && canEditTemplate}
			<textarea
				bind:this={sourceTextareaEl}
				class="lumina-capture-tpl-preview__editor"
				spellcheck="false"
				aria-label={$tStore("sourceCapture.preview.sourceViewBtn")}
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
		{:else if showSourceView && effectiveModel.rawTemplateText}
			<pre class="lumina-capture-tpl-preview__source">{effectiveModel.rawTemplateText}</pre>
		{:else}
			<div
				class="lumina-capture-tpl-preview__rendered markdown-rendered"
				bind:this={previewContainerEl}
			></div>
		{/if}
	</div>

	{#if showEmptyHint}
		<div class="lumina-capture-tpl-preview__footer-hint">
			{$tStore("sourceCapture.emptyPreviewHint")}
		</div>
	{/if}
</div>

<style>
	.lumina-capture-tpl-preview {
		display: flex;
		flex-direction: column;
		gap: 8px;
		padding: 12px;
		border-radius: 8px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-secondary);
		min-height: 0;
		flex: 1;
	}

	.lumina-capture-tpl-preview.is-compact {
		flex: 0 0 auto;
		padding: 10px;
	}

	.lumina-capture-tpl-preview.is-studio-full {
		flex: 1;
		min-height: 0;
		height: 100%;
		box-sizing: border-box;
	}

	.lumina-capture-tpl-preview__header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		flex-wrap: wrap;
		gap: 8px;
	}

	.lumina-capture-tpl-preview__title-group {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 6px;
		min-width: 0;
	}

	.lumina-capture-tpl-preview__badge {
		padding: 2px 7px;
		border-radius: 999px;
		font-size: 0.72em;
		font-weight: 600;
		color: var(--interactive-accent);
		background: color-mix(in srgb, var(--interactive-accent) 12%, transparent);
		border: 1px solid color-mix(in srgb, var(--interactive-accent) 30%, transparent);
	}

	.lumina-capture-tpl-preview__name {
		font-size: 0.94em;
		color: var(--text-normal);
	}

	.lumina-capture-tpl-preview__pill {
		padding: 1px 6px;
		border-radius: 999px;
		font-size: 0.72em;
		color: var(--text-muted);
		background: var(--background-primary);
		border: 1px solid var(--background-modifier-border);
	}

	.lumina-capture-tpl-preview__pill.is-pro {
		color: var(--text-warning);
		border-color: color-mix(in srgb, var(--text-warning) 45%, transparent);
		background: color-mix(in srgb, var(--text-warning) 10%, transparent);
		font-weight: 600;
	}

	.lumina-capture-tpl-preview__file-path {
		font-size: 0.75em;
		color: var(--text-muted);
		font-family: var(--font-monospace);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		max-width: 220px;
	}

	.lumina-capture-tpl-preview__header-actions {
		display: inline-flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 8px;
	}

	.lumina-capture-tpl-preview__mode-toggle {
		display: inline-flex;
		align-items: center;
		gap: 2px;
		padding: 2px;
		border-radius: 6px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-primary);
		flex-shrink: 0;
	}

	button.lumina-capture-tpl-preview__mode-btn {
		display: inline-flex;
		align-items: center;
		height: auto;
		padding: 3px 8px;
		border: none;
		border-radius: 4px;
		background: transparent;
		box-shadow: none;
		color: var(--text-muted);
		font-size: 0.78em;
		font-weight: 500;
		line-height: 1.3;
		white-space: nowrap;
		cursor: pointer;
		transition: background-color 0.15s ease, color 0.15s ease;
	}

	button.lumina-capture-tpl-preview__mode-btn:hover {
		color: var(--text-normal);
		background: var(--background-modifier-hover);
		box-shadow: none;
	}

	button.lumina-capture-tpl-preview__mode-btn.is-active,
	button.lumina-capture-tpl-preview__mode-btn.is-active:hover {
		background: var(--interactive-accent);
		color: var(--text-on-accent);
		font-weight: 600;
	}

	.lumina-capture-tpl-preview__desc {
		margin: 0;
		font-size: 0.82em;
		color: var(--text-muted);
		line-height: 1.4;
	}

	.lumina-capture-tpl-preview__fm-chips {
		display: flex;
		flex-wrap: wrap;
		gap: 5px;
	}

	.lumina-capture-tpl-preview__fm-chip {
		padding: 2px 7px;
		border-radius: 5px;
		font-family: var(--font-monospace);
		font-size: 0.72em;
		color: var(--text-muted);
		background: var(--background-primary);
		border: 1px solid var(--background-modifier-border);
	}

	.lumina-capture-tpl-preview__pro-banner,
	.lumina-capture-tpl-preview__starter-bar {
		display: flex;
		align-items: center;
		justify-content: space-between;
		flex-wrap: wrap;
		gap: 8px;
		padding: 8px 10px;
		border-radius: 6px;
		border: 1px solid color-mix(in srgb, var(--interactive-accent) 35%, transparent);
		background: color-mix(in srgb, var(--interactive-accent) 8%, var(--background-primary));
		font-size: 0.8em;
	}

	.lumina-capture-tpl-preview__pro-actions,
	.lumina-capture-tpl-preview__starter-actions {
		display: flex;
		align-items: center;
		gap: 6px;
	}

	.lumina-capture-tpl-preview__vars {
		display: flex;
		flex-direction: column;
		gap: 4px;
	}

	button.lumina-capture-tpl-preview__vars-toggle {
		align-self: flex-start;
		height: auto;
		padding: 2px 0;
		border: none;
		background: transparent;
		box-shadow: none;
		font-size: 0.76em;
		color: var(--interactive-accent);
		font-weight: 600;
		cursor: pointer;
	}

	.lumina-capture-tpl-preview__var-chips {
		display: flex;
		flex-wrap: wrap;
		gap: 4px;
	}

	button.lumina-capture-tpl-preview__var-chip {
		height: auto;
		padding: 2px 6px;
		font-family: var(--font-monospace);
		font-size: 0.72em;
		border-radius: 4px;
		background: var(--background-primary);
		border: 1px solid var(--background-modifier-border);
		color: var(--text-normal);
		cursor: pointer;
	}

	button.lumina-capture-tpl-preview__var-chip:hover {
		border-color: var(--interactive-accent);
		color: var(--interactive-accent);
	}

	.lumina-capture-tpl-preview__body {
		flex: 1;
		min-height: 160px;
		max-height: 460px;
		overflow-y: auto;
		padding: 10px 12px;
		border-radius: 6px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-primary);
	}

	.lumina-capture-tpl-preview.is-compact .lumina-capture-tpl-preview__body {
		min-height: 120px;
		max-height: 240px;
	}

	.lumina-capture-tpl-preview.is-studio-full .lumina-capture-tpl-preview__body {
		flex: 1;
		min-height: 200px;
		max-height: none;
	}

	@container capture-studio (max-width: 720px) {
		.lumina-capture-tpl-preview.is-studio-full {
			flex: 0 0 auto;
			height: auto;
		}

		.lumina-capture-tpl-preview.is-studio-full .lumina-capture-tpl-preview__body {
			flex: 0 0 auto;
			max-height: 520px;
		}
	}

	.lumina-capture-tpl-preview__body.is-editing {
		padding: 0;
		display: flex;
		flex-direction: column;
		overflow: hidden;
	}

	.lumina-capture-tpl-preview__body.is-editing:focus-within {
		border-color: var(--interactive-accent);
	}

	.lumina-capture-tpl-preview__editor {
		width: 100%;
		flex: 1 1 auto;
		min-height: 160px;
		padding: 10px 12px;
		border: none;
		background: transparent;
		color: var(--text-normal);
		font-family: var(--font-monospace);
		font-size: 0.8em;
		line-height: 1.45;
		resize: none;
		box-sizing: border-box;
		outline: none;
		box-shadow: none;
	}

	.lumina-capture-tpl-preview.is-compact .lumina-capture-tpl-preview__editor {
		min-height: 120px;
	}

	.lumina-capture-tpl-preview__source {
		margin: 0;
		white-space: pre-wrap;
		font-family: var(--font-monospace);
		font-size: 0.8em;
		line-height: 1.45;
		color: var(--text-normal);
	}

	.lumina-capture-tpl-preview__rendered {
		font-size: 0.86em;
		line-height: 1.5;
	}

	.lumina-capture-tpl-preview__footer-hint {
		font-size: 0.78em;
		color: var(--text-muted);
		text-align: center;
		padding-top: 2px;
	}
</style>

<script lang="ts">
	import { Notice, Platform, TFile } from "obsidian";
	import { tick } from "svelte";
	import type LuminaPlugin from "../../../main";
	import { debugLogger } from "../../../shared/debugLogger";
	import { tStore } from "../../../shared/locales/index";
	import type { TranslationKeys } from "../../../shared/locales/locale.types";
	import MarkdownPreview from "../../../shared/ui/MarkdownPreview.svelte";
	import type {
		VoiceStudioSaveMode,
		VoiceTemplateId,
	} from "../../../shared/types/voice.types";
	import { copyToClipboard } from "../../../shared/utils/clipboardUtils";
	import { normalizeError } from "../../../shared/utils/errorUtils";
	import { icon } from "../../../shared/utils/iconAction";
	import { insertTemplateTokenAtSelection } from "../../../shared/utils/vaultTemplateUtils";
	import { revealLeafOnMobile } from "../../../shared/utils/workspaceNavUtils";
	import {
		type VoiceTemplatePreviewModel,
		VOICE_CUSTOM_TEMPLATE_VARIABLE_SPECS,
		buildBuiltinVoiceTemplatePreview,
		buildRenderedCustomTemplatePreview,
		resolveVoiceTemplatePreviewModel,
	} from "../llm/voiceCustomTemplate";

	let {
		plugin,
		templateId,
		saveMode,
		isPro,
		isLockedProPreview = false,
		customTemplatePath = "",
		isCreatingStarter = false,
		onUpgradePro,
		onSwitchToFreeTemplate,
		onPickCustomTemplate,
		onCreateStarterTemplate,
	}: {
		plugin: LuminaPlugin;
		templateId: VoiceTemplateId;
		saveMode: VoiceStudioSaveMode;
		isPro: boolean;
		isLockedProPreview?: boolean;
		customTemplatePath?: string;
		isCreatingStarter?: boolean;
		onUpgradePro?: () => void;
		onSwitchToFreeTemplate?: () => void;
		onPickCustomTemplate?: () => void;
		onCreateStarterTemplate?: () => void | Promise<void>;
	} = $props();

	let vaultRevision = $state(0);
	let customViewMode = $state<"rendered" | "source">("rendered");
	let showVarChips = $state(false);
	let previewModel = $state<VoiceTemplatePreviewModel | null>(null);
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

	const templateLabelKey = $derived.by((): TranslationKeys => {
		switch (templateId) {
			case "meeting":
				return "voiceNote.templates.meeting";
			case "daily-journal":
				return "voiceNote.templates.dailyJournal";
			case "verbatim":
				return "voiceNote.templates.verbatim";
			case "custom":
				return "voiceNote.templates.custom";
			case "clean":
			default:
				return "voiceNote.templates.clean";
		}
	});

	const syncFallbackModel = $derived.by(() => {
		void $tStore;
		return buildBuiltinVoiceTemplatePreview(templateId);
	});

	$effect(() => {
		void vaultRevision;
		void $tStore;
		const activeTpl = templateId;
		const activePro = isPro;
		if (activeTpl !== "custom" || !activePro) {
			previewModel = null;
			return;
		}
		const activePath = customTemplatePath;

		let cancelled = false;
		void resolveVoiceTemplatePreviewModel(plugin.app, {
			templateId: activeTpl,
			isPro: activePro,
			customTemplatePath: activePath,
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
		void $tStore;
		if (!canEditTemplate || !isDirty) return null;
		return buildRenderedCustomTemplatePreview(sourceDraft);
	});

	const displayedMarkdownBody = $derived(
		liveDraftPreview ? liveDraftPreview.markdownBody : effectiveModel.markdownBody,
	);
	const displayedFrontmatterChips = $derived(
		liveDraftPreview ? liveDraftPreview.frontmatterChips : effectiveModel.frontmatterChips,
	);
	const displayedSuppressAudioEmbed = $derived(
		liveDraftPreview ? liveDraftPreview.suppressAudioEmbed : effectiveModel.suppressAudioEmbed,
	);
	const displayedSuppressRawTranscript = $derived(
		liveDraftPreview
			? liveDraftPreview.suppressRawTranscript
			: effectiveModel.suppressRawTranscript,
	);

	// 원문 텍스트가 있는 커스텀 템플릿에서만 원문 보기를 허용하고 내장 템플릿은 항상 렌더링 보기를 유지
	const showSourceView = $derived(
		(canEditTemplate || Boolean(effectiveModel.rawTemplateText)) && customViewMode === "source",
	);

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
				$tStore("voiceNote.customTemplate.varCopied", { token }),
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
			debugLogger.logError("voice", normalized);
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

<div class="lumina-vs-ws-card lumina-vs-ws-card--fill lumina-vs-tpl-preview">
	<div class="lumina-vs-tpl-preview__head">
		<div class="lumina-vs-tpl-preview__title-group">
			<span class="lumina-vs-tpl-preview__badge">{$tStore("common.preview")}</span>
			<span class="lumina-vs-tpl-preview__title">{$tStore(templateLabelKey)}</span>
			{#if effectiveModel.isPro && !isPro}
				<span class="lumina-vs-tpl-preview__pro-pill">🔒 PRO</span>
			{/if}
			{#if effectiveModel.isCustomVaultFile && effectiveModel.customFilePath}
				<span
					class="lumina-vs-tpl-preview__file-path"
					title={effectiveModel.customFilePath}
				>
					{effectiveModel.customFilePath}
				</span>
			{/if}
		</div>

		{#if canEditTemplate || effectiveModel.rawTemplateText}
			<div class="lumina-vs-tpl-preview__head-actions">
				{#if canEditTemplate}
					<button
						type="button"
						class="lumina-vs-tpl-preview__btn-sm"
						class:is-primary={isDirty}
						data-template-action="save"
						disabled={!isDirty || isSavingTemplate}
						onclick={() => void handleSaveTemplate()}
					>
						<span class="lumina-vs-tpl-preview__btn-icon" use:icon={"save"} aria-hidden="true"></span>
						<span>{$tStore("common.save")}</span>
					</button>
					<button
						type="button"
						class="lumina-vs-tpl-preview__btn-sm"
						onclick={() => void handleOpenCustomTemplate()}
					>
						<span class="lumina-vs-tpl-preview__btn-icon" use:icon={"external-link"} aria-hidden="true"></span>
						<span>{$tStore("common.openFile")}</span>
					</button>
				{/if}

				<div class="lumina-vs-tpl-preview__mode-toggle" role="group">
					<button
						type="button"
						class="lumina-vs-tpl-preview__mode-btn"
						class:is-active={showSourceView}
						aria-pressed={showSourceView}
						onclick={() => {
							customViewMode = "source";
						}}
					>
						{$tStore("voiceNote.customTemplate.sourceViewBtn")}
					</button>
					<button
						type="button"
						class="lumina-vs-tpl-preview__mode-btn"
						class:is-active={!showSourceView}
						aria-pressed={!showSourceView}
						onclick={() => {
							customViewMode = "rendered";
						}}
					>
						{$tStore("voiceNote.customTemplate.renderedViewBtn")}
					</button>
				</div>
			</div>
		{/if}
	</div>

	{#if isLockedProPreview}
		<div class="lumina-vs-tpl-preview__banner is-pro" role="status">
			<span class="lumina-vs-tpl-preview__banner-text">
				{$tStore("voiceNote.customTemplate.lockedProNotice")}
			</span>
			<div class="lumina-vs-tpl-preview__banner-actions">
				{#if onUpgradePro}
					<button
						type="button"
						class="lumina-vs-tpl-preview__btn-sm is-primary"
						onclick={onUpgradePro}
					>
						{$tStore("common.upgradeToPro")}
					</button>
				{/if}
				{#if onSwitchToFreeTemplate}
					<button
						type="button"
						class="lumina-vs-tpl-preview__btn-sm"
						onclick={onSwitchToFreeTemplate}
					>
						{$tStore("voiceNote.customTemplate.backToFreeBtn")}
					</button>
				{/if}
			</div>
		</div>
	{/if}

	{#if templateId === "custom" && isPro && !effectiveModel.isCustomVaultFile}
		<div class="lumina-vs-tpl-preview__banner" role="status">
			<span class="lumina-vs-tpl-preview__banner-text">
				{effectiveModel.customFileError ?? $tStore("voiceNote.customTemplate.starterHint")}
			</span>
			<div class="lumina-vs-tpl-preview__banner-actions">
				{#if onCreateStarterTemplate}
					<button
						type="button"
						class="lumina-vs-tpl-preview__btn-sm is-primary"
						disabled={isCreatingStarter}
						onclick={() => void onCreateStarterTemplate()}
					>
						<span class="lumina-vs-tpl-preview__btn-icon" use:icon={"file-plus"} aria-hidden="true"></span>
						<span>{$tStore("voiceNote.customTemplate.createStarterBtn")}</span>
					</button>
				{/if}
				{#if onPickCustomTemplate}
					<button
						type="button"
						class="lumina-vs-tpl-preview__btn-sm"
						onclick={onPickCustomTemplate}
					>
						{$tStore("voiceNote.customTemplate.pickBtn")}
					</button>
				{/if}
			</div>
		</div>
	{/if}

	{#if templateId === "custom" && (displayedFrontmatterChips.length > 0 || displayedSuppressAudioEmbed || displayedSuppressRawTranscript)}
		<div class="lumina-vs-tpl-preview__chips">
			{#each displayedFrontmatterChips as chip (chip)}
				<span
					class="lumina-vs-tpl-preview__chip is-mono"
					title={saveMode !== "new-note" ? $tStore("voiceNote.customTemplate.frontmatterNewNoteHint") : undefined}
				>
					{chip}
				</span>
			{/each}
			{#if displayedFrontmatterChips.length > 0 && saveMode !== "new-note"}
				<span class="lumina-vs-tpl-preview__chip is-muted">
					{$tStore("voiceNote.customTemplate.frontmatterNewNoteHint")}
				</span>
			{/if}
			{#if displayedSuppressAudioEmbed}
				<span class="lumina-vs-tpl-preview__chip is-accent">
					{$tStore("voiceNote.customTemplate.suppressAudioBadge")}
				</span>
			{/if}
			{#if displayedSuppressRawTranscript}
				<span class="lumina-vs-tpl-preview__chip is-accent">
					{$tStore("voiceNote.customTemplate.suppressTranscriptBadge")}
				</span>
			{/if}
		</div>
	{/if}

	{#if templateId === "custom"}
		<div class="lumina-vs-tpl-preview__vars">
			<button
				type="button"
				class="lumina-vs-tpl-preview__vars-toggle"
				aria-expanded={showVarChips}
				onclick={() => (showVarChips = !showVarChips)}
			>
				{$tStore("voiceNote.customTemplate.supportedVarsLabel")} ({VOICE_CUSTOM_TEMPLATE_VARIABLE_SPECS.length}) {showVarChips ? "▴" : "▾"}
			</button>
			{#if showVarChips}
				<div class="lumina-vs-tpl-preview__var-chips">
					{#each VOICE_CUSTOM_TEMPLATE_VARIABLE_SPECS as spec (spec.key)}
						<button
							type="button"
							class="lumina-vs-tpl-preview__var-chip"
							title={`${$tStore(spec.descKey)} — ${$tStore(canEditTemplate ? "common.insertVarTooltip" : "voiceNote.customTemplate.copyVarTooltip")}`}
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
		class="lumina-vs-tpl-preview__body"
		class:is-muted={!effectiveModel.isCustomVaultFile}
		class:is-editing={showSourceView && canEditTemplate}
	>
		{#if showSourceView && canEditTemplate}
			<textarea
				bind:this={sourceTextareaEl}
				class="lumina-vs-tpl-preview__editor"
				spellcheck="false"
				aria-label={$tStore("voiceNote.customTemplate.sourceViewBtn")}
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
			<pre class="lumina-vs-tpl-preview__source">{effectiveModel.rawTemplateText}</pre>
		{:else}
			<MarkdownPreview
				app={plugin.app}
				markdown={displayedMarkdownBody}
				hoverSource="lumina-voice-studio"
			/>
		{/if}
	</div>
</div>

<style>
	.lumina-vs-tpl-preview {
		display: flex;
		flex-direction: column;
		gap: 10px;
		padding: 14px;
		border-radius: 10px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-primary);
		box-sizing: border-box;
		flex: 1 1 auto;
		min-height: 360px;
	}

	.lumina-vs-tpl-preview__head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		flex-wrap: wrap;
		gap: 8px;
		padding-bottom: 8px;
		border-bottom: 1px solid var(--background-modifier-border);
	}

	.lumina-vs-tpl-preview__title-group {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 6px;
		min-width: 0;
	}

	.lumina-vs-tpl-preview__badge {
		padding: 2px 7px;
		border-radius: 999px;
		font-size: 11px;
		font-weight: 600;
		color: var(--interactive-accent);
		background: color-mix(in srgb, var(--interactive-accent) 12%, transparent);
		border: 1px solid color-mix(in srgb, var(--interactive-accent) 30%, transparent);
	}

	.lumina-vs-tpl-preview__title {
		font-size: var(--font-ui-small, 13px);
		font-weight: 600;
		color: var(--text-normal);
	}

	.lumina-vs-tpl-preview__pro-pill {
		padding: 1px 6px;
		border-radius: 999px;
		font-size: 10.5px;
		font-weight: 600;
		color: var(--text-warning);
		border: 1px solid color-mix(in srgb, var(--text-warning) 45%, transparent);
		background: color-mix(in srgb, var(--text-warning) 10%, transparent);
	}

	.lumina-vs-tpl-preview__file-path {
		font-size: 11.5px;
		color: var(--text-muted);
		font-family: var(--font-monospace);
		overflow-wrap: anywhere;
		word-break: break-word;
	}

	.lumina-vs-tpl-preview__head-actions {
		display: inline-flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 6px;
	}

	button.lumina-vs-tpl-preview__btn-sm {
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

	button.lumina-vs-tpl-preview__btn-sm:hover:not(:disabled) {
		background: var(--background-modifier-hover);
	}

	button.lumina-vs-tpl-preview__btn-sm.is-primary {
		background: var(--interactive-accent);
		border-color: var(--interactive-accent);
		color: var(--text-on-accent);
		font-weight: 600;
	}

	button.lumina-vs-tpl-preview__btn-sm:disabled {
		opacity: 0.6;
		cursor: not-allowed;
	}

	.lumina-vs-tpl-preview__btn-icon {
		display: inline-flex;
		align-items: center;
		flex-shrink: 0;
	}

	.lumina-vs-tpl-preview__btn-icon :global(svg) {
		width: 13px;
		height: 13px;
	}

	.lumina-vs-tpl-preview__mode-toggle {
		display: inline-flex;
		align-items: center;
		gap: 2px;
		padding: 2px;
		border-radius: 6px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-secondary);
		flex-shrink: 0;
	}

	button.lumina-vs-tpl-preview__mode-btn {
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

	button.lumina-vs-tpl-preview__mode-btn:hover {
		color: var(--text-normal);
		background: var(--background-modifier-hover);
	}

	button.lumina-vs-tpl-preview__mode-btn.is-active,
	button.lumina-vs-tpl-preview__mode-btn.is-active:hover {
		background: var(--interactive-accent);
		color: var(--text-on-accent);
		font-weight: 600;
	}

	.lumina-vs-tpl-preview__banner {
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

	.lumina-vs-tpl-preview__banner-text {
		flex: 1 1 200px;
		min-width: 0;
		color: var(--text-normal);
	}

	.lumina-vs-tpl-preview__banner-actions {
		display: inline-flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 6px;
	}

	.lumina-vs-tpl-preview__chips {
		display: flex;
		flex-wrap: wrap;
		gap: 5px;
	}

	.lumina-vs-tpl-preview__chip {
		padding: 2px 7px;
		border-radius: 5px;
		font-size: 11px;
		color: var(--text-muted);
		background: var(--background-secondary);
		border: 1px solid var(--background-modifier-border);
	}

	.lumina-vs-tpl-preview__chip.is-mono {
		font-family: var(--font-monospace);
	}

	.lumina-vs-tpl-preview__chip.is-accent {
		color: var(--text-accent);
		border-color: color-mix(in srgb, var(--interactive-accent) 35%, transparent);
		background: color-mix(in srgb, var(--interactive-accent) 8%, var(--background-secondary));
	}

	.lumina-vs-tpl-preview__chip.is-muted {
		font-style: italic;
	}

	.lumina-vs-tpl-preview__vars {
		display: flex;
		flex-direction: column;
		gap: 5px;
	}

	button.lumina-vs-tpl-preview__vars-toggle {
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

	.lumina-vs-tpl-preview__var-chips {
		display: flex;
		flex-wrap: wrap;
		gap: 4px;
	}

	button.lumina-vs-tpl-preview__var-chip {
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

	button.lumina-vs-tpl-preview__var-chip:hover {
		border-color: var(--interactive-accent);
		color: var(--interactive-accent);
	}

	.lumina-vs-tpl-preview__body {
		flex: 1 1 auto;
		min-height: 180px;
		overflow-y: auto;
		padding: 10px 12px;
		border-radius: 8px;
		background: var(--background-secondary);
		font-size: 13.5px;
		line-height: 1.55;
	}

	.lumina-vs-tpl-preview__body.is-muted {
		opacity: 0.9;
	}

	.lumina-vs-tpl-preview__body.is-editing {
		padding: 0;
		display: flex;
		flex-direction: column;
		overflow: hidden;
		border: 1px solid var(--background-modifier-border);
	}

	.lumina-vs-tpl-preview__body.is-editing:focus-within {
		border-color: var(--interactive-accent);
	}

	.lumina-vs-tpl-preview__editor {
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

	.lumina-vs-tpl-preview__source {
		margin: 0;
		white-space: pre-wrap;
		font-family: var(--font-monospace);
		font-size: 12px;
		line-height: 1.5;
		color: var(--text-normal);
	}
</style>

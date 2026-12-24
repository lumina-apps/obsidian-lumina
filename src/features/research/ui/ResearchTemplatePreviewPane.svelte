<script lang="ts">
	import { Component, MarkdownRenderer, Platform, TFile } from "obsidian";
	import type LuminaPlugin from "../../../main";
	import { tStore } from "../../../shared/locales/index";
	import type {
		ResearchDepth,
		ResearchScope,
		ResearchTemplateId,
	} from "../../../shared/types/research.types";
	import { icon } from "../../../shared/utils/iconAction";
	import { revealLeafOnMobile } from "../../../shared/utils/workspaceNavUtils";
	import {
		createStarterResearchTemplateFile,
		getResearchTemplateDefinition,
	} from "../templates/researchTemplates";
	import {
		type ResearchTemplatePreviewModel,
		buildBuiltinResearchTemplatePreview,
		resolveResearchTemplatePreviewModel,
	} from "../templates/researchTemplatePreviewBuilder";

	let {
		plugin,
		templateId,
		scope,
		depth,
		isPro,
		isLockedProPreview = false,
		customTemplatePath = "",
		onUpgradePro,
		onSwitchToBriefing,
		onSelectCustomTemplatePath,
		onPickCustomTemplate,
	}: {
		plugin: LuminaPlugin;
		templateId: ResearchTemplateId;
		scope: ResearchScope;
		depth: ResearchDepth;
		isPro: boolean;
		isLockedProPreview?: boolean;
		customTemplatePath?: string;
		onUpgradePro?: () => void;
		onSwitchToBriefing?: () => void;
		onSelectCustomTemplatePath?: (path: string) => void;
		onPickCustomTemplate?: () => void;
	} = $props();

	const templateDef = $derived(getResearchTemplateDefinition(templateId));

	let vaultRevision = $state(0);
	let customViewMode = $state<"rendered" | "source">("rendered");
	let previewContainerEl = $state<HTMLDivElement | null>(null);
	let isCreatingStarter = $state(false);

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

	let previewModel = $state<ResearchTemplatePreviewModel | null>(null);

	const syncFallbackModel = $derived(
		buildBuiltinResearchTemplatePreview(templateId, {
			scope,
			depth,
			isPro,
		}),
	);

	$effect(() => {
		void vaultRevision;
		const activeTpl = templateId;
		const activePro = isPro;
		const activeScope = scope;
		const activeDepth = depth;
		if (activeTpl !== "custom" || !activePro) {
			previewModel = null;
			return;
		}
		const activePath = customTemplatePath;

		let cancelled = false;
		void resolveResearchTemplatePreviewModel(plugin.app, {
			templateId: activeTpl,
			isPro: activePro,
			customTemplatePath: activePath,
			scope: activeScope,
			depth: activeDepth,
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

	// 원문 텍스트가 있는 커스텀 템플릿에서만 원문 보기를 허용하고 내장 템플릿은 항상 렌더링 보기를 유지
	const showSourceView = $derived(
		Boolean(effectiveModel.rawTemplateText) && customViewMode === "source",
	);
	const renderedBody = $derived(showSourceView ? null : effectiveModel.markdownBody);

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
				// 렌더링 실패 시 기존 미리보기 상태를 유지
			});
		return () => {
			cancelled = true;
			comp.unload();
		};
	});

	async function handleCreateStarter(): Promise<void> {
		if (!isPro || isCreatingStarter) return;
		isCreatingStarter = true;
		try {
			const created = await createStarterResearchTemplateFile(plugin.app);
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

<div class="lumina-research-tpl-preview">
	<div class="lumina-research-tpl-preview__header">
		<div class="lumina-research-tpl-preview__title-group">
			<span class="lumina-research-tpl-preview__badge">
				{$tStore("deepResearch.preview.structureBadge")}
			</span>
			<strong class="lumina-research-tpl-preview__name">
				{$tStore(templateDef.labelKey)}
			</strong>
			{#if templateDef.isPro && !isPro}
				<span class="lumina-research-tpl-preview__pill is-pro">🔒 PRO</span>
			{/if}
			{#if effectiveModel.isCustomVaultFile && effectiveModel.customFilePath}
				<span
					class="lumina-research-tpl-preview__file-path"
					title={effectiveModel.customFilePath}
				>
					{effectiveModel.customFilePath}
				</span>
			{/if}
		</div>

		{#if effectiveModel.rawTemplateText}
			<div class="lumina-research-tpl-preview__header-actions">
				{#if isPro && effectiveModel.isCustomVaultFile && effectiveModel.customFilePath}
					<button
						type="button"
						class="lumina-research-tpl-preview__btn-sm"
						onclick={() => void handleOpenCustomTemplate()}
					>
						<span class="lumina-research-tpl-preview__btn-icon" use:icon={"external-link"}></span>
						<span>{$tStore("deepResearch.preview.openTemplateBtn")}</span>
					</button>
				{/if}
				<div class="lumina-research-tpl-preview__mode-toggle" role="group">
					<button
						type="button"
						class="lumina-research-tpl-preview__mode-btn"
						class:is-active={showSourceView}
						aria-pressed={showSourceView}
						onclick={() => {
							customViewMode = "source";
						}}
					>
						{$tStore("deepResearch.preview.sourceViewBtn")}
					</button>
					<button
						type="button"
						class="lumina-research-tpl-preview__mode-btn"
						class:is-active={!showSourceView}
						aria-pressed={!showSourceView}
						onclick={() => {
							customViewMode = "rendered";
						}}
					>
						{$tStore("deepResearch.preview.renderedViewBtn")}
					</button>
				</div>
			</div>
		{/if}
	</div>

	<div class="lumina-research-tpl-preview__fm-chips">
		{#each effectiveModel.frontmatterChips as chip (chip)}
			<span class="lumina-research-tpl-preview__fm-chip">{chip}</span>
		{/each}
	</div>

	{#if isLockedProPreview}
		<div class="lumina-research-tpl-preview__pro-banner">
			<div class="lumina-research-tpl-preview__pro-text">
				{$tStore("deepResearch.preview.lockedProNotice")}
			</div>
			<div class="lumina-research-tpl-preview__pro-actions">
				{#if onUpgradePro}
					<button
						type="button"
						class="lumina-research-tpl-preview__btn-sm mod-cta"
						onclick={onUpgradePro}
					>
						{$tStore("deepResearch.preview.upgradeProBtn")}
					</button>
				{/if}
				{#if onSwitchToBriefing}
					<button
						type="button"
						class="lumina-research-tpl-preview__btn-sm"
						onclick={onSwitchToBriefing}
					>
						{$tStore("deepResearch.preview.backToFreeBtn")}
					</button>
				{/if}
			</div>
		</div>
	{/if}

	{#if templateId === "custom" && isPro && !effectiveModel.isCustomVaultFile}
		<div class="lumina-research-tpl-preview__starter-bar">
			<span class="lumina-research-tpl-preview__starter-hint">
				{effectiveModel.customFileError ?? $tStore("deepResearch.preview.starterHint")}
			</span>
			<div class="lumina-research-tpl-preview__starter-actions">
				<button
					type="button"
					class="lumina-research-tpl-preview__btn-sm mod-cta"
					disabled={isCreatingStarter}
					onclick={() => void handleCreateStarter()}
				>
					<span class="lumina-research-tpl-preview__btn-icon" use:icon={"file-plus"}></span>
					<span>{$tStore("deepResearch.templates.createStarterBtn")}</span>
				</button>
				{#if onPickCustomTemplate}
					<button
						type="button"
						class="lumina-research-tpl-preview__btn-sm"
						onclick={onPickCustomTemplate}
					>
						{$tStore("deepResearch.templates.pickTemplateBtn")}
					</button>
				{/if}
			</div>
		</div>
	{/if}

	<div class="lumina-research-tpl-preview__body">
		{#if showSourceView && effectiveModel.rawTemplateText}
			<pre class="lumina-research-tpl-preview__source">{effectiveModel.rawTemplateText}</pre>
		{:else}
			<div
				class="lumina-research-tpl-preview__rendered markdown-rendered"
				bind:this={previewContainerEl}
			></div>
		{/if}
	</div>

	<div class="lumina-research-tpl-preview__footer-note">
		{$tStore("deepResearch.preview.autoMetaNotice")}
	</div>
</div>

<style>
	.lumina-research-tpl-preview {
		display: flex;
		flex-direction: column;
		gap: 8px;
		padding: 10px 12px;
		border-radius: 8px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-primary);
		min-width: 0;
	}

	.lumina-research-tpl-preview__header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		flex-wrap: wrap;
		gap: 8px;
	}

	.lumina-research-tpl-preview__title-group {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 6px;
		min-width: 0;
	}

	.lumina-research-tpl-preview__badge {
		padding: 2px 7px;
		border-radius: 999px;
		font-size: 0.72em;
		font-weight: 600;
		color: var(--interactive-accent);
		background: color-mix(in srgb, var(--interactive-accent) 12%, transparent);
		border: 1px solid color-mix(in srgb, var(--interactive-accent) 30%, transparent);
	}

	.lumina-research-tpl-preview__name {
		font-size: 0.9em;
		color: var(--text-normal);
	}

	.lumina-research-tpl-preview__pill.is-pro {
		padding: 1px 6px;
		border-radius: 999px;
		font-size: 0.7em;
		color: var(--text-warning);
		border: 1px solid color-mix(in srgb, var(--text-warning) 45%, transparent);
		background: color-mix(in srgb, var(--text-warning) 10%, transparent);
		font-weight: 600;
	}

	.lumina-research-tpl-preview__file-path {
		font-size: 0.74em;
		color: var(--text-muted);
		font-family: var(--font-monospace);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		max-width: 220px;
	}

	.lumina-research-tpl-preview__header-actions {
		display: inline-flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 6px;
	}

	.lumina-research-tpl-preview__btn-sm {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		padding: 3px 8px;
		font-size: 0.78em;
		height: auto;
	}

	.lumina-research-tpl-preview__btn-icon {
		display: inline-flex;
		align-items: center;
		width: 13px;
		height: 13px;
	}

	.lumina-research-tpl-preview__btn-icon :global(svg) {
		width: 13px;
		height: 13px;
	}

	.lumina-research-tpl-preview__mode-toggle {
		display: inline-flex;
		align-items: center;
		gap: 2px;
		padding: 2px;
		border-radius: 6px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-secondary);
		flex-shrink: 0;
	}

	button.lumina-research-tpl-preview__mode-btn {
		display: inline-flex;
		align-items: center;
		height: auto;
		padding: 2px 7px;
		border: none;
		border-radius: 4px;
		background: transparent;
		box-shadow: none;
		color: var(--text-muted);
		font-size: 0.76em;
		font-weight: 500;
		line-height: 1.3;
		white-space: nowrap;
		cursor: pointer;
	}

	button.lumina-research-tpl-preview__mode-btn:hover {
		color: var(--text-normal);
		background: var(--background-modifier-hover);
	}

	button.lumina-research-tpl-preview__mode-btn.is-active,
	button.lumina-research-tpl-preview__mode-btn.is-active:hover {
		background: var(--interactive-accent);
		color: var(--text-on-accent);
		font-weight: 600;
	}

	.lumina-research-tpl-preview__fm-chips {
		display: flex;
		flex-wrap: wrap;
		gap: 4px;
	}

	.lumina-research-tpl-preview__fm-chip {
		padding: 1px 6px;
		border-radius: 5px;
		font-family: var(--font-monospace);
		font-size: 0.71em;
		color: var(--text-muted);
		background: var(--background-secondary);
		border: 1px solid var(--background-modifier-border);
	}

	.lumina-research-tpl-preview__pro-banner,
	.lumina-research-tpl-preview__starter-bar {
		display: flex;
		align-items: center;
		justify-content: space-between;
		flex-wrap: wrap;
		gap: 8px;
		padding: 7px 9px;
		border-radius: 6px;
		border: 1px solid color-mix(in srgb, var(--interactive-accent) 35%, transparent);
		background: color-mix(in srgb, var(--interactive-accent) 8%, var(--background-secondary));
		font-size: 0.78em;
	}

	.lumina-research-tpl-preview__pro-actions,
	.lumina-research-tpl-preview__starter-actions {
		display: inline-flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 6px;
	}

	.lumina-research-tpl-preview__body {
		max-height: 280px;
		overflow-y: auto;
		padding: 8px 10px;
		border-radius: 6px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-secondary);
	}

	.lumina-research-tpl-preview__source {
		margin: 0;
		white-space: pre-wrap;
		font-family: var(--font-monospace);
		font-size: 0.78em;
		line-height: 1.45;
		color: var(--text-normal);
	}

	.lumina-research-tpl-preview__rendered {
		font-size: 0.82em;
		line-height: 1.48;
	}

	.lumina-research-tpl-preview__rendered :global(h2) {
		font-size: 1em;
		margin: 0.75em 0 0.25em;
	}

	.lumina-research-tpl-preview__rendered :global(h2:first-child) {
		margin-top: 0;
	}

	.lumina-research-tpl-preview__rendered :global(h3) {
		font-size: 0.92em;
		margin: 0.5em 0 0.2em;
	}

	.lumina-research-tpl-preview__footer-note {
		font-size: 0.74em;
		color: var(--text-muted);
	}
</style>

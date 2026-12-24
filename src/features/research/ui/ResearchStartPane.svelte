<script lang="ts">
	import { Platform } from "obsidian";
	import type LuminaPlugin from "../../../main";
	import { hasProFeature } from "../../../core/store/entitlementStore";
	import { patchResearchState, researchStore } from "../../../core/store/researchStore";
	import { settingsStore } from "../../../core/store/settingsStore";
	import { debugLogger } from "../../../shared/debugLogger";
	import { tStore } from "../../../shared/locales/index";
	import { normalizeError } from "../../../shared/utils/errorUtils";
	import { icon } from "../../../shared/utils/iconAction";
	import { requestProUpgrade } from "../../../shared/utils/proUpgradeModal";
	import { isWebSearchProviderConfigured } from "../../../shared/utils/webSearchConfig";
	import type {
		ResearchDepth,
		ResearchScope,
		ResearchTemplateId,
	} from "../../../shared/types/research.types";
	import { WEB_SEARCH_PROVIDER_LABELS } from "../../../shared/types/settings.types";
	import type { ResearchController } from "../researchController";
	import { resolveDeepResearchPreferences } from "../researchPreferences";
	import {
		RESEARCH_TEMPLATES,
		createStarterResearchTemplateFile,
		getResearchTemplateDefinition,
		listCustomResearchTemplatesInFolder,
		validateCustomResearchTemplatePath,
	} from "../templates/researchTemplates";
	import { formatCustomResearchTemplateError } from "../templates/researchTemplatePreviewBuilder";
	import ResearchTemplatePreviewPane from "./ResearchTemplatePreviewPane.svelte";

	let {
		plugin,
		controller,
		onPickFolder,
		onOpenWebSettings,
		onPickCustomTemplate,
	}: {
		plugin: LuminaPlugin;
		controller: ResearchController;
		onPickFolder: () => void;
		onOpenWebSettings: () => void;
		onPickCustomTemplate?: () => void;
	} = $props();

	const state = $derived($researchStore);
	const isPro = hasProFeature("deep-research");
	const isMobile = typeof Platform !== "undefined" && Boolean(Platform?.isMobile);

	const webSearchConfig = $derived($settingsStore?.webSearch ?? plugin.settings.webSearch);
	const activeWebProvider = $derived(
		webSearchConfig?.enabled
			? webSearchConfig.providers.find((p) => p.type === webSearchConfig.activeProviderId)
			: undefined,
	);
	const isWebConfigured = $derived(
		Boolean(webSearchConfig?.enabled && isWebSearchProviderConfigured(activeWebProvider)),
	);
	const activeWebProviderLabel = $derived(
		activeWebProvider
			? (WEB_SEARCH_PROVIDER_LABELS[activeWebProvider.type] ?? activeWebProvider.type)
			: "",
	);

	const isPlanning = $derived(state.phase === "planning");
	const isWebOnlyBlocked = $derived(state.scope === "web" && !isWebConfigured);

	const liveSettings = $derived($settingsStore ?? plugin.settings);
	const researchPrefs = $derived(resolveDeepResearchPreferences(liveSettings));

	// 볼트 파일 변경을 감지해 폴더 템플릿 목록과 커스텀 경로 검증을 즉시 갱신
	let vaultRevision = $state(0);
	$effect(() => {
		const vault = plugin.app?.vault;
		if (!vault || typeof vault.on !== "function" || typeof vault.offref !== "function") {
			return;
		}
		const bump = () => {
			vaultRevision += 1;
		};
		const refs = [
			vault.on("create", bump),
			vault.on("delete", bump),
			vault.on("rename", bump),
		];
		return () => {
			for (const ref of refs) {
				vault.offref(ref);
			}
		};
	});

	// 무료 사용자가 잠긴 Pro 템플릿을 선택했을 때 상태 변경 없이 미리보기만 유지
	let previewTemplateId = $state<ResearchTemplateId | null>(null);
	// 템플릿 접이식 미리보기 펼침 상태 (내장 기본 접힘, 커스텀/잠긴 Pro 선택 시 자동 펼침)
	let showTemplatePreview = $state(false);
	let isCreatingStarter = $state(false);

	const displayedTemplateId = $derived<ResearchTemplateId>(previewTemplateId ?? state.templateId);
	const selectedTemplate = $derived(getResearchTemplateDefinition(displayedTemplateId));
	const isLockedProPreview = $derived(!$isPro && selectedTemplate.isPro);

	const folderTemplates = $derived.by(() => {
		void vaultRevision;
		if (!$isPro || !researchPrefs.customTemplateFolder) return [];
		return listCustomResearchTemplatesInFolder(plugin.app, researchPrefs.customTemplateFolder);
	});

	const templateSelectValue = $derived.by(() => {
		if (
			$isPro &&
			state.templateId === "custom" &&
			previewTemplateId === null &&
			folderTemplates.some((f) => f.path === state.customTemplatePath)
		) {
			return `custom-file:${state.customTemplatePath}`;
		}
		return displayedTemplateId;
	});

	const customTemplateError = $derived.by(() => {
		void vaultRevision;
		if (!$isPro || state.templateId !== "custom" || isLockedProPreview) return null;
		const validation = validateCustomResearchTemplatePath(plugin.app, state.customTemplatePath);
		if (validation.ok) return null;
		return formatCustomResearchTemplateError(validation.error, validation.normalizedPath);
	});

	// 미리보기 중 Pro로 전환되면 잠긴 미리보기를 실제 선택 상태로 승격
	$effect(() => {
		if ($isPro && previewTemplateId !== null) {
			const nextTpl = previewTemplateId;
			previewTemplateId = null;
			controller.setTemplate(nextTpl);
		}
	});

	const DEPTH_OPTIONS: ResearchDepth[] = ["quick", "standard", "deep"];
	// 마우스 호버/포커스 중인 깊이 프리셋 미리보기 상태
	let hoveredDepth = $state<ResearchDepth | null>(null);
	// Quick/Standard/Deep 전체 비교 목록 펼침 상태
	let showDepthCompare = $state(false);
	const previewDepth = $derived<ResearchDepth>(hoveredDepth ?? state.depth);

	function handleScopeSelect(scope: ResearchScope) {
		controller.setScope(scope);
	}

	function handleTemplateChange(e: Event) {
		const rawVal = (e.currentTarget as HTMLSelectElement).value;
		if (rawVal.startsWith("custom-file:")) {
			const filePath = rawVal.slice("custom-file:".length);
			if (!$isPro) {
				previewTemplateId = "custom";
				showTemplatePreview = true;
				return;
			}
			previewTemplateId = null;
			controller.setTemplate("custom");
			controller.setCustomTemplatePath(filePath);
			showTemplatePreview = true;
			return;
		}
		const val = rawVal as ResearchTemplateId;
		const tpl = getResearchTemplateDefinition(val);
		if (tpl.isPro && !$isPro) {
			previewTemplateId = val;
			showTemplatePreview = true;
			return;
		}
		previewTemplateId = null;
		controller.setTemplate(val);
		if (val === "custom") {
			showTemplatePreview = true;
		}
	}

	function handleSwitchToBriefing() {
		previewTemplateId = null;
		controller.setTemplate("briefing");
	}

	function openTemplateProModal() {
		requestProUpgrade(plugin.app, {
			focusFeature: "deep-research",
			reasonMessage: $tStore("deepResearch.pro.templateLocked"),
		});
	}

	async function handleCreateStarterTemplate() {
		if (!$isPro || isCreatingStarter || isPlanning) return;
		isCreatingStarter = true;
		try {
			const created = await createStarterResearchTemplateFile(plugin.app);
			controller.setCustomTemplatePath(created.path);
		} catch (err) {
			debugLogger.logError("research", normalizeError(err));
		} finally {
			isCreatingStarter = false;
		}
	}

	function handlePrimaryAction() {
		if (isLockedProPreview) {
			openTemplateProModal();
			return;
		}
		if (customTemplateError) return;
		void controller.startPlanning();
	}

	function handleKeydown(e: KeyboardEvent) {
		if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && state.topic.trim() && !isPlanning && !isWebOnlyBlocked) {
			e.preventDefault();
			handlePrimaryAction();
		}
	}
</script>

<div class="lumina-research-start">
	<div class="lumina-research-hero">
		<div class="lumina-research-hero-icon" use:icon={"lumina-deep-research"}></div>
		<h2 class="lumina-research-hero-title">{$tStore("deepResearch.start.heading")}</h2>
		<p class="lumina-research-hero-sub">{$tStore("deepResearch.start.subheading")}</p>
	</div>

	<div class="lumina-research-input-box">
		<textarea
			class="lumina-research-topic-input"
			rows="3"
			placeholder={$tStore("deepResearch.start.topicPlaceholder")}
			value={state.topic}
			oninput={(e) => patchResearchState({ topic: (e.currentTarget as HTMLTextAreaElement).value })}
			onkeydown={handleKeydown}
			disabled={isPlanning}
		></textarea>

		<div class="lumina-research-option-rows">
			<div class="lumina-research-option-row">
				<div class="lumina-option-group" role="group" aria-label={$tStore("deepResearch.start.scopeLabel")}>
					<button
						type="button"
						class="lumina-pill-btn"
						class:is-active={state.scope === "vault"}
						onclick={() => handleScopeSelect("vault")}
					>
						{$tStore("deepResearch.scope.vault")}
					</button>
					<button
						type="button"
						class="lumina-pill-btn"
						class:is-active={state.scope === "vault-web"}
						onclick={() => handleScopeSelect("vault-web")}
					>
						{$tStore("deepResearch.scope.vaultWeb")}
					</button>
					<button
						type="button"
						class="lumina-pill-btn"
						class:is-active={state.scope === "web"}
						onclick={() => handleScopeSelect("web")}
					>
						{$tStore("deepResearch.scope.web")}
					</button>
				</div>

				{#if state.scope !== "web"}
					<select
						class="dropdown lumina-compact-select"
						value={state.vaultFilter}
						onchange={(e) => {
							const val = (e.currentTarget as HTMLSelectElement).value as "all" | "folder" | "project";
							if (val === "folder") {
								controller.setVaultFilter("folder");
								onPickFolder();
							} else {
								controller.setVaultFilter(val);
							}
						}}
					>
						<option value="all">{$tStore("deepResearch.vaultFilter.all")}</option>
						<option value="project">{$tStore("deepResearch.vaultFilter.project")}</option>
						<option value="folder">
							{state.vaultFolderPath ? `📁 ${state.vaultFolderPath}` : $tStore("deepResearch.vaultFilter.folder")}
						</option>
					</select>
				{/if}
			</div>

			<div class="lumina-research-option-row">
				<div class="lumina-option-group">
					{#each DEPTH_OPTIONS as depthOpt}
						<button
							type="button"
							class="lumina-pill-btn"
							class:is-active={state.depth === depthOpt}
							title={$tStore(`deepResearch.depthDesc.${depthOpt}`)}
							onclick={() => controller.setDepth(depthOpt)}
							onmouseenter={() => (hoveredDepth = depthOpt)}
							onmouseleave={() => {
								if (hoveredDepth === depthOpt) hoveredDepth = null;
							}}
							onfocus={() => (hoveredDepth = depthOpt)}
							onblur={() => {
								if (hoveredDepth === depthOpt) hoveredDepth = null;
							}}
						>
							{$tStore(`deepResearch.depth.${depthOpt}`)}{depthOpt !== "quick" && !$isPro ? " 🔒" : ""}
						</button>
					{/each}
				</div>

				<select
					class="dropdown lumina-compact-select"
					value={templateSelectValue}
					title={$tStore(selectedTemplate.descKey)}
					onchange={handleTemplateChange}
					disabled={isPlanning}
				>
					{#if folderTemplates.length > 0}
						<optgroup label={$tStore("deepResearch.templates.builtinGroup")}>
							{#each RESEARCH_TEMPLATES as tpl (tpl.id)}
								<option value={tpl.id}>
									{$tStore(tpl.labelKey)}{tpl.isPro && !$isPro ? " 🔒 PRO" : ""}
								</option>
							{/each}
						</optgroup>
						<optgroup label={$tStore("deepResearch.templates.customFolderGroup")}>
							{#each folderTemplates as file (file.path)}
								<option value={`custom-file:${file.path}`}>{file.basename}</option>
							{/each}
						</optgroup>
					{:else}
						{#each RESEARCH_TEMPLATES as tpl (tpl.id)}
							<option value={tpl.id}>
								{$tStore(tpl.labelKey)}{tpl.isPro && !$isPro ? " 🔒 PRO" : ""}
							</option>
						{/each}
					{/if}
				</select>

				<button
					type="button"
					class="mod-cta lumina-start-cta"
					disabled={isPlanning || !state.topic.trim() || (!isLockedProPreview && (isWebOnlyBlocked || Boolean(customTemplateError)))}
					onclick={handlePrimaryAction}
				>
					{isPlanning
						? $tStore("deepResearch.start.planningBtn")
						: isLockedProPreview
							? `${$tStore("deepResearch.start.createPlanBtn")} 🔒`
							: $tStore("deepResearch.start.createPlanBtn")}
				</button>
			</div>
		</div>

		{#if $isPro && state.templateId === "custom" && !isLockedProPreview}
			<div class="lumina-custom-tpl-bar">
				<div class="lumina-custom-tpl-row">
					<input
						type="text"
						class="lumina-custom-tpl-input"
						class:is-invalid={Boolean(customTemplateError)}
						aria-label={$tStore("deepResearch.templates.customPathLabel")}
						aria-invalid={Boolean(customTemplateError)}
						value={state.customTemplatePath}
						disabled={isPlanning}
						placeholder={$tStore("deepResearch.templates.customPathPlaceholder")}
						oninput={(e) =>
							controller.setCustomTemplatePath((e.currentTarget as HTMLInputElement).value)}
					/>
					{#if onPickCustomTemplate}
						<button
							type="button"
							class="lumina-tpl-action-btn"
							disabled={isPlanning}
							onclick={onPickCustomTemplate}
						>
							{$tStore("deepResearch.templates.pickTemplateBtn")}
						</button>
					{/if}
					<button
						type="button"
						class="lumina-tpl-action-btn"
						disabled={isPlanning || isCreatingStarter}
						onclick={() => void handleCreateStarterTemplate()}
					>
						{$tStore("deepResearch.templates.createStarterShortBtn")}
					</button>
				</div>
				{#if customTemplateError}
					<div class="lumina-custom-tpl-warn" role="alert">
						<span>{customTemplateError}</span>
						<button
							type="button"
							class="lumina-custom-tpl-switch"
							disabled={isPlanning}
							onclick={handleSwitchToBriefing}
						>
							{$tStore("deepResearch.templates.switchToBriefingBtn")}
						</button>
					</div>
				{/if}
			</div>
		{/if}

		<div class="lumina-depth-hint-row">
			<div class="lumina-depth-hint-text">
				<span class="lumina-depth-hint-name">
					{$tStore(`deepResearch.depth.${previewDepth}`)}
				</span>
				{#if previewDepth !== "quick" && !$isPro}
					<span class="lumina-depth-pro-badge">PRO</span>
				{/if}
				<span class="lumina-depth-hint-desc">
					{$tStore(`deepResearch.depthDesc.${previewDepth}`)}
				</span>
			</div>
			<button
				type="button"
				class="lumina-link-btn lumina-depth-compare-toggle"
				aria-expanded={showDepthCompare}
				onclick={() => (showDepthCompare = !showDepthCompare)}
			>
				{$tStore(showDepthCompare ? "deepResearch.depthDesc.hideCompareBtn" : "deepResearch.depthDesc.compareBtn")}
			</button>
		</div>

		{#if showDepthCompare}
			<div class="lumina-depth-compare-list">
				{#each DEPTH_OPTIONS as depthOpt}
					<button
						type="button"
						class="lumina-depth-compare-item"
						class:is-active={state.depth === depthOpt}
						onclick={() => controller.setDepth(depthOpt)}
					>
						<span class="lumina-depth-compare-head">
							<span class="lumina-depth-hint-name">
								{$tStore(`deepResearch.depth.${depthOpt}`)}
							</span>
							{#if depthOpt !== "quick" && !$isPro}
								<span class="lumina-depth-pro-badge">🔒 PRO</span>
							{/if}
						</span>
						<span class="lumina-depth-hint-desc">
							{$tStore(`deepResearch.depthDesc.${depthOpt}`)}
						</span>
					</button>
				{/each}
			</div>
		{/if}

		<div class="lumina-depth-hint-row lumina-template-hint-row">
			<div class="lumina-depth-hint-text">
				<span class="lumina-depth-hint-name">
					{$tStore(selectedTemplate.labelKey)}
				</span>
				{#if selectedTemplate.isPro && !$isPro}
					<span class="lumina-depth-pro-badge">PRO</span>
				{/if}
				{#if selectedTemplate.sectionOutline.length > 0}
					<span class="lumina-tpl-section-chip">
						{$tStore("deepResearch.templates.sectionCount", { count: selectedTemplate.sectionOutline.length })}
					</span>
				{/if}
				<span class="lumina-depth-hint-desc">
					{$tStore(selectedTemplate.descKey)}
				</span>
			</div>
			<button
				type="button"
				class="lumina-link-btn lumina-depth-compare-toggle"
				aria-expanded={showTemplatePreview}
				onclick={() => (showTemplatePreview = !showTemplatePreview)}
			>
				{$tStore(showTemplatePreview ? "deepResearch.preview.hideBtn" : "deepResearch.preview.showBtn")} {showTemplatePreview ? "▴" : "▾"}
			</button>
		</div>

		{#if showTemplatePreview}
			<ResearchTemplatePreviewPane
				{plugin}
				templateId={displayedTemplateId}
				scope={state.scope}
				depth={state.depth}
				isPro={$isPro}
				{isLockedProPreview}
				customTemplatePath={state.customTemplatePath}
				onUpgradePro={openTemplateProModal}
				onSwitchToBriefing={handleSwitchToBriefing}
				onSelectCustomTemplatePath={(path) => controller.setCustomTemplatePath(path)}
				{onPickCustomTemplate}
			/>
		{/if}
	</div>

	{#if state.scope !== "vault"}
		{#if !isWebConfigured}
			<div class="lumina-web-status-bar" class:is-blocked={isWebOnlyBlocked}>
				<span class="lumina-web-status-text">
					{isWebOnlyBlocked
						? $tStore("deepResearch.webStatus.webOnlyBlocked")
						: $tStore("deepResearch.webStatus.vaultWebFallback")}
				</span>
				<div class="lumina-web-status-actions">
					{#if isWebOnlyBlocked}
						<button type="button" class="lumina-pill-btn" onclick={() => handleScopeSelect("vault")}>
							{$tStore("deepResearch.webStatus.switchToVaultBtn")}
						</button>
					{/if}
					<button type="button" class="mod-cta" onclick={onOpenWebSettings}>
						{$tStore("deepResearch.webStatus.openWebSettingsBtn")}
					</button>
				</div>
			</div>
		{:else if activeWebProviderLabel}
			<div class="lumina-web-connected-row">
				<span>{$tStore("deepResearch.webStatus.connectedBadge", { provider: activeWebProviderLabel })}</span>
				<button type="button" class="lumina-link-btn" onclick={onOpenWebSettings}>
					{$tStore("deepResearch.webStatus.openWebSettingsBtn")}
				</button>
			</div>
		{/if}
	{/if}

	{#if isMobile && state.depth === "deep"}
		<div class="lumina-research-warn">{$tStore("deepResearch.start.mobileDeepWarning")}</div>
	{/if}

	{#if state.recentSessions.length > 0}
		<div class="lumina-research-recent">
			<div class="lumina-recent-label">{$tStore("deepResearch.start.recentHeading")}</div>
			<div class="lumina-recent-chips">
				{#each state.recentSessions.slice(0, 5) as session (session.id)}
					<div class="lumina-recent-chip">
						<button
							type="button"
							class="lumina-recent-chip-btn"
							onclick={() => void controller.loadPersistedSession(session.id)}
						>
							<span class="lumina-recent-topic">{session.topic}</span>
							<span class="lumina-recent-meta">{session.evidenceCount}</span>
						</button>
						<button
							type="button"
							class="lumina-recent-del"
							onclick={() => void controller.deletePersistedSession(session.id)}
							aria-label={$tStore("common.delete")}
						>
							×
						</button>
					</div>
				{/each}
			</div>
		</div>
	{/if}
</div>

<style>
	.lumina-research-start {
		max-width: 920px;
		box-sizing: border-box;
		margin: 24px auto;
		padding: 0 16px;
		display: flex;
		flex-direction: column;
		gap: 14px;
		width: 100%;
	}
	.lumina-research-hero {
		text-align: center;
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 6px;
	}
	.lumina-research-hero-icon {
		color: var(--interactive-accent);
		width: 28px;
		height: 28px;
	}
	.lumina-research-hero-title {
		margin: 0;
		font-size: 1.35em;
	}
	.lumina-research-hero-sub {
		margin: 0;
		color: var(--text-muted);
		font-size: 0.9em;
	}
	.lumina-research-input-box {
		border: 1px solid var(--background-modifier-border);
		border-radius: 12px;
		padding: 12px;
		background: var(--background-secondary);
		display: flex;
		flex-direction: column;
		gap: 10px;
	}
	.lumina-research-topic-input {
		width: 100%;
		resize: vertical;
		border: none;
		background: transparent;
		font-size: 0.98em;
		line-height: 1.45;
		color: var(--text-normal);
		box-shadow: none;
	}
	.lumina-research-option-rows {
		display: flex;
		flex-direction: column;
		gap: 8px;
	}
	.lumina-research-option-row {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px;
	}
	.lumina-option-group {
		display: inline-flex;
		gap: 4px;
		background: var(--background-primary);
		padding: 2px;
		border-radius: 8px;
		border: 1px solid var(--background-modifier-border);
	}
	.lumina-compact-select {
		max-width: 220px;
		font-size: 0.82em;
	}
	.lumina-start-cta {
		margin-left: auto;
	}
	.lumina-depth-hint-row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		padding-top: 6px;
		border-top: 1px solid var(--background-modifier-border);
		font-size: 0.78em;
		color: var(--text-muted);
	}
	.lumina-depth-hint-text {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 6px;
		min-width: 0;
	}
	.lumina-depth-hint-name {
		font-weight: 600;
		color: var(--text-normal);
	}
	.lumina-depth-pro-badge {
		font-size: 0.85em;
		font-weight: 600;
		padding: 1px 5px;
		border-radius: 4px;
		color: var(--text-accent);
		background: color-mix(in srgb, var(--interactive-accent) 14%, transparent);
	}
	.lumina-depth-hint-desc {
		color: var(--text-muted);
	}
	.lumina-depth-compare-toggle {
		flex-shrink: 0;
		font-size: 0.95em;
		text-decoration: underline;
		text-underline-offset: 2px;
	}
	.lumina-depth-compare-list {
		display: flex;
		flex-direction: column;
		gap: 4px;
		padding-top: 2px;
	}
	.lumina-depth-compare-item {
		display: flex;
		align-items: baseline;
		justify-content: flex-start;
		flex-wrap: wrap;
		gap: 6px 10px;
		width: 100%;
		text-align: left;
		padding: 6px 8px;
		border-radius: 6px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-primary);
		box-shadow: none;
		cursor: pointer;
		font-size: 0.78em;
	}
	.lumina-depth-compare-item:hover {
		border-color: var(--interactive-accent);
	}
	.lumina-depth-compare-item.is-active {
		border-color: var(--interactive-accent);
		background: color-mix(in srgb, var(--interactive-accent) 8%, var(--background-primary));
	}
	.lumina-depth-compare-head {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		min-width: 90px;
	}
	.lumina-custom-tpl-bar {
		display: flex;
		flex-direction: column;
		gap: 6px;
		padding-top: 6px;
		border-top: 1px solid var(--background-modifier-border);
	}
	.lumina-custom-tpl-row {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px;
	}
	.lumina-custom-tpl-input {
		flex: 1 1 200px;
		min-width: 0;
		font-size: 0.82em;
	}
	.lumina-custom-tpl-input.is-invalid {
		border-color: var(--text-warning);
	}
	.lumina-tpl-action-btn {
		padding: 4px 10px;
		font-size: 0.8em;
		height: auto;
	}
	.lumina-custom-tpl-warn {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px;
		padding: 5px 8px;
		border-radius: 6px;
		font-size: 0.78em;
		line-height: 1.35;
		color: var(--text-warning);
		border: 1px solid color-mix(in srgb, var(--text-warning) 45%, transparent);
		background: color-mix(in srgb, var(--text-warning) 10%, transparent);
	}
	.lumina-custom-tpl-switch {
		padding: 0;
		border: none;
		background: transparent;
		box-shadow: none;
		color: var(--interactive-accent);
		font-size: inherit;
		font-weight: 600;
		text-decoration: underline;
		cursor: pointer;
	}
	.lumina-tpl-section-chip {
		font-size: 0.85em;
		padding: 1px 6px;
		border-radius: 4px;
		color: var(--text-muted);
		background: var(--background-primary);
		border: 1px solid var(--background-modifier-border);
	}
	.lumina-web-status-bar {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 10px;
		flex-wrap: wrap;
		padding: 10px 12px;
		border-radius: 10px;
		font-size: 0.84em;
		background: var(--background-secondary);
		border: 1px solid var(--background-modifier-border);
	}
	.lumina-web-status-bar.is-blocked {
		border-color: color-mix(in srgb, var(--text-warning) 50%, transparent);
		background: color-mix(in srgb, var(--text-warning) 10%, transparent);
	}
	.lumina-web-status-text {
		color: var(--text-normal);
		flex: 1;
		min-width: 200px;
	}
	.lumina-web-status-actions {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		flex-wrap: wrap;
	}
	.lumina-web-connected-row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		font-size: 0.8em;
		color: var(--text-muted);
		padding: 0 4px;
	}
	.lumina-link-btn {
		background: transparent;
		border: none;
		box-shadow: none;
		cursor: pointer;
		color: var(--text-muted);
		font-size: 0.95em;
		padding: 2px 4px;
	}
	.lumina-link-btn:hover {
		color: var(--text-normal);
	}
	.lumina-research-warn {
		padding: 8px 10px;
		border-radius: 8px;
		font-size: 0.82em;
		color: var(--text-warning);
		border: 1px solid color-mix(in srgb, var(--text-warning) 45%, transparent);
		background: color-mix(in srgb, var(--text-warning) 10%, transparent);
	}
	.lumina-research-recent {
		display: flex;
		flex-direction: column;
		gap: 6px;
		margin-top: 4px;
	}
	.lumina-recent-label {
		font-size: 0.78em;
		color: var(--text-muted);
		font-weight: 600;
	}
	.lumina-recent-chips {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
	}
	.lumina-recent-chip {
		display: inline-flex;
		align-items: center;
		border: 1px solid var(--background-modifier-border);
		border-radius: 999px;
		background: var(--background-secondary);
		padding: 2px 6px 2px 10px;
		gap: 4px;
		max-width: 260px;
	}
	.lumina-recent-chip-btn {
		background: transparent;
		border: none;
		box-shadow: none;
		padding: 2px 0;
		cursor: pointer;
		display: inline-flex;
		align-items: center;
		gap: 6px;
		min-width: 0;
		font-size: 0.8em;
	}
	.lumina-recent-topic {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.lumina-recent-meta {
		color: var(--text-muted);
		font-size: 0.88em;
	}
	.lumina-recent-del {
		background: transparent;
		border: none;
		box-shadow: none;
		padding: 0 2px;
		cursor: pointer;
		color: var(--text-muted);
	}
</style>

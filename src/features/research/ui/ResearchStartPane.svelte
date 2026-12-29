<script lang="ts">
	import { Platform } from "obsidian";
	import { tick } from "svelte";
	import type LuminaPlugin from "../../../main";
	import { sessionModelId, sessionProviderId } from "../../../core/store/chatStore";
	import { hasProFeature } from "../../../core/store/entitlementStore";
	import { activeProject } from "../../../core/store/projectStore";
	import { indexingState } from "../../../core/store/ragStore";
	import { patchResearchState, researchStore } from "../../../core/store/researchStore";
	import { settingsStore } from "../../../core/store/settingsStore";
	import { debugLogger } from "../../../shared/debugLogger";
	import { tStore } from "../../../shared/locales/index";
	import { normalizeError } from "../../../shared/utils/errorUtils";
	import { openSettingsTab } from "../../../shared/utils/openSettingsTab";
	import StudioHeader from "../../../shared/ui/StudioHeader.svelte";
	import { requestProUpgrade } from "../../../shared/utils/proUpgradeModal";
	import { isWebSearchProviderConfigured } from "../../../shared/utils/webSearchConfig";
	import {
		DEFAULT_CAPTURE_STARTER_BASENAME,
		DEFAULT_CAPTURE_TEMPLATE_FOLDER,
		DEFAULT_DAILY_EVENING_STARTER_BASENAME,
		DEFAULT_DAILY_MORNING_STARTER_BASENAME,
		DEFAULT_DAILY_ROLLUP_STARTER_BASENAME,
		DEFAULT_DAILY_TEMPLATE_FOLDER,
		DEFAULT_VOICE_STARTER_BASENAME,
		DEFAULT_VOICE_TEMPLATE_FOLDER,
		LEGACY_CAPTURE_STARTER_BASENAMES,
		LEGACY_DAILY_STARTER_BASENAMES,
		LEGACY_VOICE_STARTER_BASENAMES,
	} from "../../../shared/utils/vaultTemplateUtils";
	import { DEFAULT_PROJECT_ID } from "../../../shared/types/project.types";
	import type {
		ResearchDepth,
		ResearchScope,
		ResearchTemplateId,
	} from "../../../shared/types/research.types";
	import { WEB_SEARCH_PROVIDER_LABELS } from "../../../shared/types/settings.types";
	import type { ResearchController } from "../researchController";
	import {
		getResolvedResearchLlmInfo,
		resolveDeepResearchPreferences,
		type ResolvedResearchLlmInfo,
	} from "../researchPreferences";
	import {
		RESEARCH_TEMPLATES,
		createStarterResearchTemplateFile,
		getResearchTemplateDefinition,
		listCustomResearchTemplatesInFolder,
		resolveStarterResearchTemplatePath,
		validateCustomResearchTemplatePath,
	} from "../templates/researchTemplates";
	import { formatCustomResearchTemplateError } from "../templates/researchTemplatePreviewBuilder";
	import ResearchCustomTemplateBar from "./ResearchCustomTemplateBar.svelte";
	import ResearchDepthCompare from "./ResearchDepthCompare.svelte";
	import ResearchModelHeaderActions from "./ResearchModelHeaderActions.svelte";
	import ResearchModelWarningBanner from "./ResearchModelWarningBanner.svelte";
	import ResearchRecentSessions from "./ResearchRecentSessions.svelte";
	import ResearchOptionBar from "./ResearchOptionBar.svelte";
	import ResearchTemplatePreviewPane from "./ResearchTemplatePreviewPane.svelte";
	import ResearchWebStatusBanner from "./ResearchWebStatusBanner.svelte";
	import { confirmVaultWebFallback } from "./VaultWebFallbackModal";
	import { subscribeVaultEvents } from "../../../shared/utils/vaultWatchHelper";

	let {
		plugin,
		controller,
		resolvedLlmInfo,
		onPickFolder,
		onOpenWebSettings,
		onOpenRagSettings,
		onOpenResearchSettings,
		onOpenConnectionsSettings,
		onPickCustomTemplate,
	}: {
		plugin: LuminaPlugin;
		controller: ResearchController;
		resolvedLlmInfo?: ResolvedResearchLlmInfo | null;
		onPickFolder: () => void;
		onOpenWebSettings: () => void;
		onOpenRagSettings?: () => void;
		onOpenResearchSettings?: () => void;
		onOpenConnectionsSettings?: () => void;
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
	const isCustomProject = $derived(
		Boolean($activeProject && $activeProject.id !== DEFAULT_PROJECT_ID && $activeProject.name),
	);
	const vaultFilterSelectValue = $derived<"all" | "folder">(
		state.vaultFilter === "folder" && state.vaultFolderPath.trim().length > 0 ? "folder" : "all",
	);

	const liveSettings = $derived($settingsStore ?? plugin.settings);
	const researchPrefs = $derived(resolveDeepResearchPreferences(liveSettings));
	const effectiveLlmInfo = $derived.by(() => {
		if (resolvedLlmInfo !== undefined) return resolvedLlmInfo;
		const activeSettings = liveSettings;
		void $sessionProviderId;
		void $sessionModelId;
		return getResolvedResearchLlmInfo(
			{ ...plugin, settings: activeSettings } as LuminaPlugin,
			researchPrefs,
		);
	});
	const hasConfiguredModel = $derived(effectiveLlmInfo !== null);

	/** 딥리서치 워크플로우 설정 아코디언으로 이동합니다. */
	function handleOpenResearchSettings(): void {
		if (onOpenResearchSettings) {
			onOpenResearchSettings();
			return;
		}
		plugin.settingTab?.navigateTo?.("workflows", ".lumina-research-accordion");
		openSettingsTab(plugin.app, plugin.manifest?.id ?? "lumina");
	}

	/** LLM 연결 설정 탭으로 이동합니다. */
	function handleOpenConnectionsSettings(): void {
		if (onOpenConnectionsSettings) {
			onOpenConnectionsSettings();
			return;
		}
		plugin.settingTab?.navigateTo?.("connections");
		openSettingsTab(plugin.app, plugin.manifest?.id ?? "lumina");
	}
	const ragIndexing = $derived($indexingState);
	const vaultIndexStatus = $derived.by<"ok" | "disabled" | "indexing" | "empty">(() => {
		if (state.scope === "web") return "ok";
		if (liveSettings.connections?.ragEnabled === false) return "disabled";
		if (ragIndexing.status === "loading-model" || ragIndexing.status === "indexing") {
			return "indexing";
		}
		if ("indexer" in plugin) {
			const hasChunks = Boolean(
				plugin.indexer &&
					plugin.indexer.oramaDb &&
					plugin.indexer.indexedParentChunks.length > 0,
			);
			if (!hasChunks) return "empty";
		}
		return "ok";
	});
	// 볼트 전용 모드 또는 웹 미연결 볼트+웹 모드에서 RAG가 꺼져 있거나 인덱스가 비어 있으면 수집 단계에서 반드시 실패하므로 사전 차단
	const isVaultOnlyBlocked = $derived(
		(state.scope === "vault" || (state.scope === "vault-web" && !isWebConfigured)) &&
			(vaultIndexStatus === "disabled" || vaultIndexStatus === "empty"),
	);

	// 볼트 파일 변경을 감지해 폴더 템플릿 목록과 커스텀 경로 검증을 즉시 갱신
	let vaultRevision = $state(0);
	$effect(() =>
		subscribeVaultEvents(plugin.app, ["create", "delete", "rename"], () => {
			vaultRevision += 1;
		}),
	);

	// 무료 사용자가 잠긴 Pro 템플릿을 선택했을 때 상태 변경 없이 미리보기만 유지
	let previewTemplateId = $state<ResearchTemplateId | null>(null);
	// 템플릿 접이식 미리보기 펼침 상태 (내장 기본 접힘, 커스텀/잠긴 Pro 선택 시 자동 펼침)
	let showTemplatePreview = $state(false);
	// 추가 지시 입력란 펼침 상태 (기본 접힘, 값이 복원/입력되면 자동 펼침)
	let showCustomInstructions = $state(false);
	let customInstructionsInputEl = $state<HTMLInputElement | null>(null);
	const hasCustomInstructions = $derived(state.customInstructions.trim().length > 0);
	let isCreatingStarter = $state(false);
	let isConfirmingWebFallback = $state(false);
	let showTopicRequiredHint = $state(false);

	$effect(() => {
		if (state.topic.trim().length > 0 && showTopicRequiredHint) {
			showTopicRequiredHint = false;
		}
	});

	$effect(() => {
		if (state.customInstructions.trim().length > 0) {
			showCustomInstructions = true;
		}
	});

	async function toggleCustomInstructions() {
		showCustomInstructions = !showCustomInstructions;
		if (showCustomInstructions) {
			await tick();
			customInstructionsInputEl?.focus();
		}
	}

	const displayedTemplateId = $derived<ResearchTemplateId>(previewTemplateId ?? state.templateId);
	const selectedTemplate = $derived(getResearchTemplateDefinition(displayedTemplateId));
	const isLockedProPreview = $derived(!$isPro && selectedTemplate.isPro);
	const isLockedDepth = $derived(!$isPro && state.depth !== "quick");
	const isLockedProAction = $derived(isLockedProPreview || isLockedDepth);

	const folderTemplates = $derived.by(() => {
		void vaultRevision;
		if (!$isPro || !researchPrefs.customTemplateFolder) return [];
		return listCustomResearchTemplatesInFolder(plugin.app, researchPrefs.customTemplateFolder, {
			excludeFolders: [
				liveSettings.sourceCapture?.customTemplateFolder,
				DEFAULT_CAPTURE_TEMPLATE_FOLDER,
				DEFAULT_DAILY_TEMPLATE_FOLDER,
				DEFAULT_VOICE_TEMPLATE_FOLDER,
			],
			excludePaths: [
				liveSettings.sourceCapture?.customTemplatePath,
				liveSettings.voiceNote?.customTemplatePath,
				liveSettings.dailyNote?.customBriefingTemplatePath,
				liveSettings.dailyNote?.customWrapupTemplatePath,
				liveSettings.dailyNote?.customRollupTemplatePath,
			],
			excludeStarterBasenames: [
				DEFAULT_CAPTURE_STARTER_BASENAME,
				DEFAULT_DAILY_MORNING_STARTER_BASENAME,
				DEFAULT_DAILY_EVENING_STARTER_BASENAME,
				DEFAULT_DAILY_ROLLUP_STARTER_BASENAME,
				DEFAULT_VOICE_STARTER_BASENAME,
				...LEGACY_CAPTURE_STARTER_BASENAMES,
				...LEGACY_DAILY_STARTER_BASENAMES,
				...LEGACY_VOICE_STARTER_BASENAMES,
			],
			keepPaths: [researchPrefs.customTemplatePath, state.customTemplatePath],
		});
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
	const previewDepth = $derived<ResearchDepth>(hoveredDepth ?? state.depth);

	function handleScopeSelect(scope: ResearchScope) {
		if (isPlanning) return;
		controller.setScope(scope);
	}

	function handleTemplateChange(e: Event) {
		if (isPlanning) return;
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
		if (isPlanning) return;
		previewTemplateId = null;
		controller.setTemplate("briefing");
	}

	function openTemplateProModal() {
		requestProUpgrade(plugin.app, {
			focusFeature: "deep-research",
			reasonMessage: $tStore("deepResearch.pro.templateLocked"),
		});
	}

	function openDepthProModal() {
		requestProUpgrade(plugin.app, {
			focusFeature: "deep-research",
			reasonMessage: $tStore("deepResearch.pro.depthLocked"),
		});
	}

	async function handleCreateStarterTemplate() {
		if (!$isPro || isCreatingStarter || isPlanning) return;
		isCreatingStarter = true;
		try {
			const preferredPath = resolveStarterResearchTemplatePath(
				researchPrefs.customTemplateFolder,
				plugin.app,
			);
			const created = await createStarterResearchTemplateFile(plugin.app, preferredPath);
			controller.setCustomTemplatePath(created.path);
		} catch (err) {
			debugLogger.logError("research", normalizeError(err));
		} finally {
			isCreatingStarter = false;
		}
	}

	const ctaDisabledReason = $derived.by(() => {
		if (isPlanning) return "";
		if (!isLockedProAction) {
			if (!hasConfiguredModel) return $tStore("deepResearch.errors.noLlmProvider");
			if (isWebOnlyBlocked) return $tStore("deepResearch.webStatus.webOnlyBlocked");
			if (isVaultOnlyBlocked) {
				return vaultIndexStatus === "disabled"
					? $tStore("deepResearch.vaultStatus.disabled")
					: $tStore("deepResearch.vaultStatus.empty");
			}
			if (customTemplateError) return customTemplateError;
		}
		if (!state.topic.trim()) return $tStore("deepResearch.start.topicRequiredHint");
		return "";
	});

	async function handlePrimaryAction() {
		if (!state.topic.trim()) {
			showTopicRequiredHint = true;
			topicTextareaEl?.focus();
			return;
		}
		if (isLockedDepth) {
			openDepthProModal();
			return;
		}
		if (isLockedProPreview) {
			openTemplateProModal();
			return;
		}
		if (customTemplateError || isConfirmingWebFallback) return;
		if (state.scope === "vault-web" && !isWebConfigured) {
			isConfirmingWebFallback = true;
			try {
				const action = await confirmVaultWebFallback(plugin.app);
				if (action === "open-web-settings") {
					onOpenWebSettings();
					return;
				}
				if (action !== "continue-vault") {
					return;
				}
				controller.setScope("vault");
			} finally {
				isConfirmingWebFallback = false;
			}
		}
		void controller.startPlanning();
	}

	let topicTextareaEl = $state<HTMLTextAreaElement | null>(null);

	function triggerPlanFromShortcut() {
		const rawValue = topicTextareaEl?.value ?? state.topic;
		if (rawValue !== state.topic) {
			patchResearchState({ topic: rawValue });
		}
		if (
			isPlanning ||
			(!isLockedProAction &&
				(!hasConfiguredModel || isWebOnlyBlocked || isVaultOnlyBlocked || Boolean(customTemplateError)))
		) {
			return;
		}
		void handlePrimaryAction();
	}

	function handleTopicKeydown(e: KeyboardEvent) {
		if (e.defaultPrevented) return;
		if ((e.metaKey || e.ctrlKey) && !e.altKey && (e.key === "Enter" || e.code === "Enter")) {
			if (
				isPlanning ||
				(!isLockedProAction &&
					(!hasConfiguredModel || isWebOnlyBlocked || isVaultOnlyBlocked || Boolean(customTemplateError)))
			) {
				return;
			}
			e.preventDefault();
			e.stopPropagation();
			triggerPlanFromShortcut();
		}
	}

	// Svelte 5의 onkeydown은 document에 위임되어 Obsidian 전역 Keymap(macOS Cmd+Enter = Mod+Enter)보다
	// 늦게 실행되므로, textarea에 직접 리스너를 바인딩하고 View Scope 커스텀 이벤트도 수신합니다.
	$effect(() => {
		const el = topicTextareaEl;
		if (!el) return;
		const onKeydown = (e: KeyboardEvent) => handleTopicKeydown(e);
		const onScopeSubmit = () => triggerPlanFromShortcut();
		el.addEventListener("keydown", onKeydown);
		el.addEventListener("lumina-research-submit", onScopeSubmit);
		return () => {
			el.removeEventListener("keydown", onKeydown);
			el.removeEventListener("lumina-research-submit", onScopeSubmit);
		};
	});
</script>

<div class="lumina-research-start">
	<StudioHeader
		layout="inline-icon"
		iconName="lumina-deep-research"
		title={$tStore("deepResearch.title")}
		subtitle={$tStore("deepResearch.start.subheading")}
		headerClass="lumina-research-hero"
		mainClass="lumina-research-hero-main"
		titleRowClass="lumina-research-hero-heading"
		iconClass="lumina-research-hero-icon"
		titleClass="lumina-research-hero-title"
		subtitleClass="lumina-research-hero-sub"
		actionsClass="lumina-research-hero-actions"
	>
		{#snippet actions()}
			<ResearchModelHeaderActions
				resolvedLlmInfo={effectiveLlmInfo}
				onOpenSettings={handleOpenResearchSettings}
			/>
		{/snippet}
	</StudioHeader>

	{#if !hasConfiguredModel}
		<ResearchModelWarningBanner onOpenConnectionsSettings={handleOpenConnectionsSettings} />
	{/if}

	<div class="lumina-research-input-box">
		<textarea
			bind:this={topicTextareaEl}
			class="lumina-research-topic-input"
			class:is-required-error={showTopicRequiredHint}
			aria-invalid={showTopicRequiredHint ? "true" : undefined}
			rows="3"
			placeholder={$tStore("deepResearch.start.topicPlaceholder")}
			value={state.topic}
			oninput={(e) => patchResearchState({ topic: (e.currentTarget as HTMLTextAreaElement).value })}
			disabled={isPlanning}
		></textarea>

		{#if showTopicRequiredHint}
			<div class="lumina-topic-required-hint" role="alert">
				{$tStore("deepResearch.start.topicRequiredHint")}
			</div>
		{/if}

		<ResearchOptionBar
			scope={state.scope}
			depth={state.depth}
			depthOptions={DEPTH_OPTIONS}
			isPro={$isPro}
			{isPlanning}
			{vaultFilterSelectValue}
			vaultFolderPath={state.vaultFolderPath}
			{isCustomProject}
			activeProjectName={$activeProject.name}
			{templateSelectValue}
			{selectedTemplate}
			researchTemplates={RESEARCH_TEMPLATES}
			{folderTemplates}
			topicTrimmed={state.topic.trim()}
			{isLockedProAction}
			{hasConfiguredModel}
			{isWebOnlyBlocked}
			{isVaultOnlyBlocked}
			hasCustomTemplateError={Boolean(customTemplateError)}
			{ctaDisabledReason}
			onScopeSelect={handleScopeSelect}
			onVaultFilterChange={(filter) => controller.setVaultFilter(filter)}
			{onPickFolder}
			onSelectDepth={(d) => controller.setDepth(d)}
			onHoverDepth={(d) => {
				hoveredDepth = d;
			}}
			onTemplateChange={handleTemplateChange}
			onCancel={() => controller.cancelActiveRun()}
			onPrimaryAction={() => void handlePrimaryAction()}
		/>

		<ResearchWebStatusBanner
			scope={state.scope}
			{isWebConfigured}
			{isWebOnlyBlocked}
			{activeWebProviderLabel}
			onSwitchToVault={() => handleScopeSelect("vault")}
			{onOpenWebSettings}
		/>

		{#if showCustomInstructions}
			<div class="lumina-custom-instructions-row">
				<input
					bind:this={customInstructionsInputEl}
					type="text"
					class="lumina-custom-instructions-input"
					maxlength="500"
					aria-label={$tStore("deepResearch.start.customInstructionsLabel")}
					placeholder={$tStore("deepResearch.start.customInstructionsPlaceholder")}
					value={state.customInstructions}
					disabled={isPlanning}
					oninput={(e) =>
						controller.setCustomInstructions((e.currentTarget as HTMLInputElement).value)}
				/>
				{#if state.customInstructions}
					<button
						type="button"
						class="lumina-custom-instructions-clear"
						aria-label={$tStore("common.delete")}
						disabled={isPlanning}
						onclick={() => controller.setCustomInstructions("")}
					>
						×
					</button>
				{/if}
			</div>
		{/if}

		{#if $isPro && state.templateId === "custom" && !isLockedProPreview}
			<ResearchCustomTemplateBar
				customTemplatePath={state.customTemplatePath}
				{customTemplateError}
				{isPlanning}
				{isCreatingStarter}
				onPathInput={(path) => controller.setCustomTemplatePath(path)}
				{onPickCustomTemplate}
				onCreateStarterTemplate={handleCreateStarterTemplate}
				onSwitchToBriefing={handleSwitchToBriefing}
			/>
		{/if}

		<ResearchDepthCompare
			depthOptions={DEPTH_OPTIONS}
			selectedDepth={state.depth}
			{previewDepth}
			isPro={$isPro}
			disabled={isPlanning}
			onSelectDepth={(depth) => controller.setDepth(depth)}
		/>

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
			<div class="lumina-template-hint-actions">
				<button
					type="button"
					class="lumina-link-btn lumina-depth-compare-toggle"
					class:is-active={hasCustomInstructions}
					aria-expanded={showCustomInstructions}
					onclick={toggleCustomInstructions}
				>
					{#if showCustomInstructions}
						{$tStore("deepResearch.start.customInstructionsHide")} ▴
					{:else if hasCustomInstructions}
						{$tStore("deepResearch.start.customInstructionsLabel")} • ▾
					{:else}
						+ {$tStore("deepResearch.start.customInstructionsToggle")}
					{/if}
				</button>
				<button
					type="button"
					class="lumina-link-btn lumina-depth-compare-toggle"
					aria-expanded={showTemplatePreview}
					onclick={() => (showTemplatePreview = !showTemplatePreview)}
				>
					{$tStore(showTemplatePreview ? "deepResearch.preview.hideBtn" : "common.preview")} {showTemplatePreview ? "▴" : "▾"}
				</button>
				{#if isLockedProPreview && !showTemplatePreview}
					<button
						type="button"
						class="lumina-link-btn lumina-template-back-free-btn"
						onclick={handleSwitchToBriefing}
					>
						{$tStore("deepResearch.preview.backToFreeBtn")}
					</button>
				{/if}
			</div>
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
				responseLanguage={liveSettings.chat?.responseLanguage}
				{isCreatingStarter}
				onUpgradePro={openTemplateProModal}
				onSwitchToBriefing={handleSwitchToBriefing}
				onCreateStarterTemplate={handleCreateStarterTemplate}
				{onPickCustomTemplate}
			/>
		{/if}
	</div>

	{#if vaultIndexStatus !== "ok"}
		<div
			class="lumina-vault-status-banner"
			class:is-blocked={isVaultOnlyBlocked}
			role={isVaultOnlyBlocked ? "alert" : "status"}
		>
			<span>
				{#if vaultIndexStatus === "disabled"}
					{$tStore("deepResearch.vaultStatus.disabled")}
				{:else if vaultIndexStatus === "indexing"}
					{$tStore("deepResearch.vaultStatus.indexing")}
				{:else}
					{$tStore("deepResearch.vaultStatus.empty")}
				{/if}
			</span>
			{#if onOpenRagSettings}
				<button type="button" class="lumina-pill-btn" onclick={onOpenRagSettings}>
					{$tStore("deepResearch.vaultStatus.openRagSettingsBtn")}
				</button>
			{/if}
		</div>
	{/if}

	{#if isMobile && state.depth !== "quick"}
		<div class="lumina-research-warn">{$tStore("deepResearch.start.mobileDeepWarning")}</div>
	{/if}

	<ResearchRecentSessions
		sessions={state.recentSessions}
		disabled={isPlanning}
		onLoadSession={(id) => controller.loadPersistedSession(id)}
		onDeleteSession={(id) => controller.deletePersistedSession(id)}
	/>
</div>

<style>
	.lumina-research-start {
		max-width: 980px;
		box-sizing: border-box;
		margin: 16px auto;
		padding: 0 16px;
		display: flex;
		flex-direction: column;
		gap: 14px;
		width: 100%;
	}
	.lumina-research-input-box {
		border: 1px solid var(--background-modifier-border);
		border-radius: 12px;
		padding: 12px;
		background: var(--background-secondary);
		display: flex;
		flex-direction: column;
		gap: 10px;
		container-type: inline-size;
		container-name: research-composer;
	}
	.lumina-research-topic-input {
		box-sizing: border-box;
		width: 100%;
		min-height: 76px;
		padding: 10px 12px;
		resize: vertical;
		border: 1px solid var(--background-modifier-border);
		border-radius: 8px;
		background: var(--background-primary);
		font-size: 0.98em;
		line-height: 1.45;
		color: var(--text-normal);
		box-shadow: none;
		transition: border-color 0.15s ease, box-shadow 0.15s ease;
	}
	.lumina-research-topic-input:hover:not(:disabled) {
		border-color: var(--background-modifier-border-hover);
	}
	.lumina-research-topic-input:focus,
	.lumina-research-topic-input:focus-visible {
		outline: none;
		border-color: var(--interactive-accent);
		box-shadow: 0 0 0 2px color-mix(in srgb, var(--interactive-accent) 20%, transparent);
	}
	.lumina-research-topic-input:disabled {
		opacity: 0.65;
		cursor: not-allowed;
	}
	.lumina-research-topic-input.is-required-error {
		border-color: var(--text-warning);
		box-shadow: 0 0 0 2px color-mix(in srgb, var(--text-warning) 20%, transparent);
	}
	.lumina-topic-required-hint {
		font-size: 0.8em;
		color: var(--text-warning);
		margin-top: -4px;
		padding-left: 2px;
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
	.lumina-depth-compare-toggle.is-active {
		color: var(--text-accent);
	}
	.lumina-template-hint-actions {
		display: inline-flex;
		align-items: center;
		gap: 10px;
		flex-shrink: 0;
	}
	.lumina-custom-instructions-row {
		display: flex;
		align-items: center;
		gap: 6px;
		padding-top: 2px;
	}
	.lumina-custom-instructions-input {
		flex: 1 1 auto;
		min-width: 0;
		font-size: 0.82em;
		padding: 4px 8px;
		border-radius: 6px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-primary);
		color: var(--text-normal);
	}
	.lumina-custom-instructions-clear {
		flex-shrink: 0;
		background: transparent;
		border: none;
		box-shadow: none;
		cursor: pointer;
		color: var(--text-muted);
		padding: 2px 6px;
	}
	.lumina-tpl-section-chip {
		font-size: 0.85em;
		padding: 1px 6px;
		border-radius: 4px;
		color: var(--text-muted);
		background: var(--background-primary);
		border: 1px solid var(--background-modifier-border);
	}
	.lumina-template-back-free-btn {
		flex-shrink: 0;
		font-size: 0.95em;
		color: var(--text-accent);
		text-decoration: underline;
		text-underline-offset: 2px;
	}
	.lumina-vault-status-banner {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 10px;
		flex-wrap: wrap;
		padding: 10px 12px;
		border-radius: 10px;
		font-size: 0.84em;
		color: var(--text-warning);
		border: 1px solid color-mix(in srgb, var(--text-warning) 45%, transparent);
		background: color-mix(in srgb, var(--text-warning) 10%, transparent);
	}
	.lumina-vault-status-banner.is-blocked {
		color: var(--text-error);
		border-color: color-mix(in srgb, var(--text-error) 45%, transparent);
		background: color-mix(in srgb, var(--text-error) 10%, transparent);
	}
	.lumina-research-warn {
		padding: 8px 10px;
		border-radius: 8px;
		font-size: 0.82em;
		color: var(--text-warning);
		border: 1px solid color-mix(in srgb, var(--text-warning) 45%, transparent);
		background: color-mix(in srgb, var(--text-warning) 10%, transparent);
	}
</style>

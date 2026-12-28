<script lang="ts">
	import { Notice, Platform, normalizePath } from "obsidian";
	import type LuminaPlugin from "../../../main";
	import { sessionModelId, sessionProviderId } from "../../../core/store/chatStore";
	import { hasProFeature } from "../../../core/store/entitlementStore";
	import { settingsStore } from "../../../core/store/settingsStore";
	import { getVoiceState, patchVoiceState, voiceStore } from "../../../core/store/voiceStore";
	import { debugLogger } from "../../../shared/debugLogger";
	import { tStore } from "../../../shared/locales/index";
	import type { VoiceTemplateId } from "../../../shared/types/voice.types";
	import { normalizeError } from "../../../shared/utils/errorUtils";
	import { icon } from "../../../shared/utils/iconAction";
	import { openSettingsTab } from "../../../shared/utils/openSettingsTab";
	import { VaultMarkdownSuggestModal } from "../../../shared/utils/vaultMarkdownSuggestModal";
	import { createStarterVoiceTemplateFile } from "../llm/voiceCustomTemplate";
	import { getResolvedVoiceLlmInfo } from "../llm/voiceNoteProcessor";
	import type { VoiceNoteManager } from "../voiceManager";
	import {
		getResolvedVoiceSttInfo,
		getVoicePreferences,
		resolveEffectiveLocalWhisperLanguage,
		updateVoicePreferences,
	} from "../voicePreferences";
	import VoiceStudioInputColumn from "./VoiceStudioInputColumn.svelte";
	import VoiceStudioWorkspaceColumn from "./VoiceStudioWorkspaceColumn.svelte";
	import { dispatchVoiceDropPayload, isFileOrVaultDrag } from "./voiceDropUtils";

	let {
		plugin,
		manager,
	}: {
		plugin: LuminaPlugin;
		manager: VoiceNoteManager;
	} = $props();

	const isMobile = typeof Platform !== "undefined" && Boolean(Platform?.isMobile);
	const isPhone = isMobile && typeof Platform !== "undefined" && !Platform?.isTablet;

	const state = $derived($voiceStore);
	const isProVoice = hasProFeature("voice-note");
	const liveSettings = $derived($settingsStore ?? plugin.settings);
	const prefs = $derived(getVoicePreferences(liveSettings));

	// 무료 사용자의 Pro 템플릿 구조 미리보기 상태 (실제 녹음 템플릿 스토어는 변경하지 않음)
	let previewTemplateId = $state<VoiceTemplateId | null>(null);
	// 좌측 입력칸과 우측 미리보기가 실시간으로 공유하는 커스텀 템플릿 경로 초안
	let customTemplatePathDraft = $state("");
	let isCreatingStarter = $state(false);
	let isPanelDropActive = $state(false);

	const isBusy = $derived(
		state.status === "recording" ||
			state.status === "paused" ||
			state.status === "transcribing" ||
			state.status === "processing",
	);

	function handlePanelDragOver(ev: DragEvent): void {
		if (isBusy) return;
		if (!isFileOrVaultDrag(plugin.app, ev.dataTransfer)) return;
		ev.preventDefault();
		if (ev.dataTransfer) {
			ev.dataTransfer.dropEffect = "copy";
		}
		isPanelDropActive = true;
	}

	function handlePanelDragLeave(ev: DragEvent): void {
		const current = ev.currentTarget as HTMLElement | null;
		const related = ev.relatedTarget as Node | null;
		if (related && current?.contains(related)) {
			return;
		}
		isPanelDropActive = false;
	}

	function handlePanelDrop(ev: DragEvent): void {
		isPanelDropActive = false;
		if (isBusy) return;
		const target = ev.target as HTMLElement | null;
		const isEditableTarget =
			target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement;
		if (isEditableTarget && !isFileOrVaultDrag(plugin.app, ev.dataTransfer)) {
			return;
		}
		if (dispatchVoiceDropPayload(plugin.app, manager, ev.dataTransfer)) {
			ev.preventDefault();
			ev.stopPropagation();
		}
	}

	$effect(() => {
		customTemplatePathDraft = prefs.customTemplatePath;
	});

	$effect(() => {
		if ($isProVoice || state.status !== "idle") {
			previewTemplateId = null;
		}
	});

	function clearTemplateFromStudioTarget(templatePath: string): void {
		const normalized = templatePath.trim() ? normalizePath(templatePath.trim()) : "";
		if (!normalized) return;
		const current = getVoiceState();
		const patch: Partial<{
			studioTargetNotePath: string | null;
			lastActiveMarkdownPath: string | null;
		}> = {};
		if (
			current.studioTargetNotePath &&
			normalizePath(current.studioTargetNotePath) === normalized
		) {
			patch.studioTargetNotePath = null;
		}
		if (
			current.lastActiveMarkdownPath &&
			normalizePath(current.lastActiveMarkdownPath) === normalized
		) {
			patch.lastActiveMarkdownPath = null;
		}
		if (Object.keys(patch).length > 0) {
			patchVoiceState(patch);
		}
	}

	function persistCustomTemplatePath(rawPath: string): void {
		const normalized = rawPath.trim();
		clearTemplateFromStudioTarget(normalized);
		const currentSaved =
			plugin.settings.voiceNote?.customTemplatePath?.trim() ?? prefs.customTemplatePath;
		if (normalized !== currentSaved) {
			void updateVoicePreferences(plugin, { customTemplatePath: normalized });
		}
	}

	function handleCustomTemplatePathInput(nextPath: string): void {
		customTemplatePathDraft = nextPath;
	}

	function handleCustomTemplatePathCommit(nextPath: string): void {
		customTemplatePathDraft = nextPath;
		persistCustomTemplatePath(nextPath);
	}

	function openCustomTemplatePicker(): void {
		new VaultMarkdownSuggestModal(
			plugin.app,
			$tStore("voiceNote.customTemplate.pickPlaceholder"),
			(file) => {
				customTemplatePathDraft = file.path;
				persistCustomTemplatePath(file.path);
			},
		).open();
	}

	async function handleCreateStarterTemplate(): Promise<void> {
		if (!$isProVoice || isCreatingStarter) return;
		isCreatingStarter = true;
		try {
			const created = await createStarterVoiceTemplateFile(plugin.app);
			customTemplatePathDraft = created.path;
			clearTemplateFromStudioTarget(created.path);
			await updateVoicePreferences(plugin, { customTemplatePath: created.path });
			new Notice(
				$tStore("voiceNote.customTemplate.starterCreatedNotice", { path: created.path }),
			);
		} catch (err: unknown) {
			const normalized = normalizeError(err, String(err));
			debugLogger.logError("voice", normalized);
			new Notice(normalized.message);
		} finally {
			isCreatingStarter = false;
		}
	}

	const sttInfo = $derived(
		getResolvedVoiceSttInfo(liveSettings.connections?.providers ?? [], prefs),
	);
	const sttLanguageBadge = $derived.by(() => {
		void $tStore;
		if (!sttInfo?.isLocal) return "";
		return resolveEffectiveLocalWhisperLanguage(prefs);
	});
	const llmInfo = $derived.by(() => {
		const activeSettings = liveSettings;
		void $sessionProviderId;
		void $sessionModelId;
		return getResolvedVoiceLlmInfo(
			{ ...plugin, settings: activeSettings } as LuminaPlugin,
			prefs,
			state.templateId,
		);
	});

	const readyPendingCount = $derived(
		state.pendingItems.filter((item) => item.status === "ready").length,
	);
	const waitingPendingCount = $derived(
		state.pendingItems.filter((item) => item.status === "waiting-audio").length,
	);
	const showRecoveryBanner = $derived(state.hasRecoverableSession && state.status === "idle");
	const showPendingBanner = $derived(
		!isMobile &&
			state.pendingItems.length > 0 &&
			!state.pendingBannerDismissed &&
			state.status === "idle",
	);

	function openVoiceSettings(): void {
		plugin.settingTab?.navigateTo?.("workflows", ".lumina-voice-accordion");
		openSettingsTab(plugin.app, plugin.manifest?.id ?? "lumina");
	}

	function openConnectionsSettings(): void {
		plugin.settingTab?.navigateTo?.("connections");
		openSettingsTab(plugin.app, plugin.manifest?.id ?? "lumina");
	}
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
	class="lumina-voice-studio"
	class:is-mobile={isMobile}
	class:is-phone={isPhone}
	ondragover={handlePanelDragOver}
	ondragleave={handlePanelDragLeave}
	ondrop={handlePanelDrop}
>
	<!-- 상단 헤더: 좌측 타이틀, 우측 STT/LLM 모노스페이스 필 칩 + 설정 버튼 -->
	<header class="lumina-voice-studio__header">
		<div class="lumina-voice-studio__title-wrap">
			<span class="lumina-voice-studio__icon" use:icon={"lumina-voice-note"} aria-hidden="true"></span>
			<div class="lumina-voice-studio__titles">
				<h2 class="lumina-voice-studio__title">{$tStore("voiceNote.studioTitle")}</h2>
				<p class="lumina-voice-studio__subtitle">{$tStore("voiceNote.studio.subtitle")}</p>
			</div>
		</div>

		<div class="lumina-voice-studio__header-actions">
			{#if sttInfo}
				<span
					class="lumina-voice-chip"
					title={`${$tStore("voiceNote.settings.sttMode.name")}: ${sttInfo.providerLabel} · ${sttInfo.modelLabel}${sttLanguageBadge ? ` (${sttLanguageBadge})` : ""}`}
				>
					<span class="lumina-voice-chip__icon" use:icon={"mic"} aria-hidden="true"></span>
					<span class="lumina-voice-chip__text">
						{sttInfo.providerLabel}{sttLanguageBadge ? ` · ${sttLanguageBadge}` : ""}
					</span>
				</span>
			{/if}

			{#if llmInfo}
				<span
					class="lumina-voice-chip"
					title={`${$tStore("common.model")}: ${llmInfo.providerName} · ${llmInfo.modelId}`}
				>
					<span class="lumina-voice-chip__icon is-accent" use:icon={"sparkles"} aria-hidden="true"></span>
					<span class="lumina-voice-chip__text">{llmInfo.modelId}</span>
				</span>
			{/if}

			<button
				type="button"
				class="lumina-voice-settings-btn"
				title={$tStore("common.openSettings")}
				aria-label={$tStore("common.openSettings")}
				onclick={openVoiceSettings}
			>
				<span class="lumina-voice-settings-btn__icon" use:icon={"settings"} aria-hidden="true"></span>
			</button>
		</div>
	</header>

	<!-- 조건부 배너 영역 -->
	{#if !sttInfo || !llmInfo}
		<div class="lumina-voice-banners">
			{#if !sttInfo}
				<div class="lumina-voice-banner is-warning" role="alert">
					<span class="lumina-voice-banner__icon" use:icon={"alert-triangle"} aria-hidden="true"></span>
					<span class="lumina-voice-banner__text">{$tStore("voiceNote.notices.noSttAvailable")}</span>
					<button
						type="button"
						class="lumina-voice-banner__btn"
						onclick={openVoiceSettings}
					>
						{$tStore("common.openSettings")}
					</button>
				</div>
			{:else if !llmInfo}
				<div class="lumina-voice-banner is-info" role="status">
					<span class="lumina-voice-banner__icon" use:icon={"info"} aria-hidden="true"></span>
					<span class="lumina-voice-banner__text">{$tStore("voiceNote.studio.noLlmBanner")}</span>
					<button
						type="button"
						class="lumina-voice-banner__btn"
						onclick={openConnectionsSettings}
					>
						{$tStore("common.openSettings")}
					</button>
				</div>
			{/if}
		</div>
	{/if}

	{#if state.status === "error" && state.errorMessage}
		<div class="lumina-voice-banner is-error" role="alert">
			<span class="lumina-voice-banner__icon" use:icon={"alert-circle"} aria-hidden="true"></span>
			<span class="lumina-voice-banner__text">{state.errorMessage}</span>
			<div class="lumina-voice-banner__actions">
				{#if state.hasRecoverableSession && state.draft === null && state.reviewResult === null}
					<button
						type="button"
						class="lumina-voice-banner__btn is-primary"
						onclick={() => void manager.recoverUnfinishedSession({ sessionMode: "studio-draft" })}
					>
						{$tStore("common.retry")}
					</button>
					<button
						type="button"
						class="lumina-voice-banner__btn"
						onclick={() => void manager.saveUnfinishedSessionOnly({ sessionMode: "studio-draft" })}
					>
						{$tStore("voiceNote.recorder.saveAudioOnlyBtn")}
					</button>
				{/if}
				<button
					type="button"
					class="lumina-voice-banner__btn"
					onclick={() => manager.dismissError()}
				>
					{$tStore("common.close")}
				</button>
			</div>
		</div>
	{/if}

	{#if showRecoveryBanner}
		<div class="lumina-voice-banner is-recovery" role="status">
			<span class="lumina-voice-banner__icon" use:icon={"history"} aria-hidden="true"></span>
			<span class="lumina-voice-banner__text">{$tStore("voiceNote.recorder.recoverPrompt")}</span>
			<div class="lumina-voice-banner__actions">
				<button
					type="button"
					class="lumina-voice-banner__btn is-primary"
					onclick={() => void manager.recoverUnfinishedSession({ sessionMode: "studio-draft" })}
				>
					{$tStore("voiceNote.recorder.recoverBtn")}
				</button>
				<button
					type="button"
					class="lumina-voice-banner__btn"
					onclick={() => void manager.saveUnfinishedSessionOnly({ sessionMode: "studio-draft" })}
				>
					{$tStore("voiceNote.recorder.saveAudioOnlyBtn")}
				</button>
				<button
					type="button"
					class="lumina-voice-banner__btn"
					onclick={() => void manager.discardUnfinishedSession()}
				>
					{$tStore("voiceNote.recorder.discardRecoverBtn")}
				</button>
			</div>
		</div>
	{/if}

	{#if showPendingBanner}
		<div class="lumina-voice-banner is-recovery" role="status">
			<span class="lumina-voice-banner__icon" use:icon={"smartphone"} aria-hidden="true"></span>
			<span class="lumina-voice-banner__text">
				{#if readyPendingCount > 0}
					{$tStore("voiceNote.deferred.bannerReady", { count: readyPendingCount })}
				{:else}
					{$tStore("voiceNote.deferred.bannerWaitingAudio", { count: waitingPendingCount })}
				{/if}
			</span>
			<div class="lumina-voice-banner__actions">
				{#if readyPendingCount > 0}
					<button
						type="button"
						class="lumina-voice-banner__btn is-primary"
						onclick={() => void manager.processAllPendingItems()}
					>
						{$tStore("voiceNote.deferred.convertAllBtn")}
					</button>
				{/if}
				<button
					type="button"
					class="lumina-voice-banner__btn"
					onclick={() => manager.dismissPendingBanner()}
				>
					{$tStore("voiceNote.deferred.laterBtn")}
				</button>
			</div>
		</div>
	{/if}

	<!-- 본문 2열 스튜디오 그리드 (>720px: 2열, <=720px: 1열 스택) -->
	<div class="lumina-voice-studio__grid">
		<VoiceStudioInputColumn
			{plugin}
			{manager}
			{prefs}
			{sttInfo}
			{previewTemplateId}
			customTemplatePath={customTemplatePathDraft}
			{isCreatingStarter}
			{isPanelDropActive}
			onDropHandled={() => {
				isPanelDropActive = false;
			}}
			onPreviewTemplateChange={(id) => (previewTemplateId = id)}
			onCustomTemplatePathInput={handleCustomTemplatePathInput}
			onCustomTemplatePathCommit={handleCustomTemplatePathCommit}
			onPickCustomTemplate={openCustomTemplatePicker}
			onCreateStarterTemplate={handleCreateStarterTemplate}
		/>
		<VoiceStudioWorkspaceColumn
			{plugin}
			{manager}
			{prefs}
			{previewTemplateId}
			customTemplatePath={customTemplatePathDraft}
			{isCreatingStarter}
			onPreviewTemplateChange={(id) => (previewTemplateId = id)}
			onPickCustomTemplate={openCustomTemplatePicker}
			onCreateStarterTemplate={handleCreateStarterTemplate}
		/>
	</div>
</div>

<style>
	.lumina-voice-studio {
		display: flex;
		flex-direction: column;
		gap: 12px;
		height: 100%;
		padding: 16px;
		box-sizing: border-box;
		color: var(--text-normal);
		overflow-y: auto;
		container-type: inline-size;
		container-name: voice-studio;
	}

	.lumina-voice-studio__header {
		display: flex;
		align-items: flex-start;
		justify-content: space-between;
		flex-wrap: wrap;
		gap: 10px;
	}

	.lumina-voice-studio__title-wrap {
		display: flex;
		align-items: flex-start;
		gap: 10px;
		min-width: 0;
		flex: 1 1 200px;
	}

	.lumina-voice-studio__icon {
		display: inline-flex;
		align-items: center;
		color: var(--interactive-accent);
		margin-top: 2px;
		flex-shrink: 0;
	}

	.lumina-voice-studio__icon :global(svg) {
		width: 20px;
		height: 20px;
	}

	.lumina-voice-studio__titles {
		min-width: 0;
	}

	.lumina-voice-studio__title {
		margin: 0;
		font-size: 1.15em;
		font-weight: 600;
		line-height: 1.25;
	}

	.lumina-voice-studio__subtitle {
		margin: 2px 0 0;
		font-size: var(--font-ui-smaller, 12px);
		color: var(--text-muted);
		line-height: 1.35;
	}

	.lumina-voice-studio__header-actions {
		display: inline-flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 6px;
		flex-shrink: 0;
		max-width: 100%;
	}

	.lumina-voice-chip {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		max-width: 190px;
		padding: 3px 8px;
		border-radius: 999px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-secondary);
		color: var(--text-muted);
		font-size: 0.78em;
		font-family: var(--font-monospace);
	}

	.lumina-voice-chip__icon,
	.lumina-voice-settings-btn__icon {
		display: inline-flex;
		align-items: center;
		flex-shrink: 0;
	}

	.lumina-voice-chip__icon :global(svg) {
		width: 12px;
		height: 12px;
	}

	.lumina-voice-chip__icon.is-accent :global(svg) {
		color: var(--text-accent);
	}

	.lumina-voice-chip__text {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	button.lumina-voice-settings-btn {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 28px;
		height: 28px;
		padding: 0;
		border-radius: 6px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-secondary);
		color: var(--text-muted);
		box-shadow: none;
		cursor: pointer;
	}

	button.lumina-voice-settings-btn:hover {
		color: var(--text-normal);
		background: var(--background-modifier-hover);
		box-shadow: none;
	}

	.lumina-voice-settings-btn__icon :global(svg) {
		width: 14px;
		height: 14px;
	}

	.lumina-voice-banners {
		display: flex;
		flex-direction: column;
		gap: 8px;
	}

	.lumina-voice-banner {
		display: flex;
		align-items: center;
		gap: 8px;
		flex-wrap: wrap;
		padding: 8px 12px;
		border-radius: 8px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-secondary);
		font-size: var(--font-ui-small, 12.5px);
		line-height: 1.35;
	}

	.lumina-voice-banner.is-warning {
		border-color: color-mix(in srgb, var(--text-warning) 50%, transparent);
		background: color-mix(in srgb, var(--text-warning) 10%, var(--background-secondary));
	}

	.lumina-voice-banner.is-error {
		border-color: color-mix(in srgb, var(--text-error) 50%, transparent);
		background: color-mix(in srgb, var(--text-error) 10%, var(--background-secondary));
	}

	.lumina-voice-banner.is-recovery {
		border-color: color-mix(in srgb, var(--interactive-accent) 45%, transparent);
		background: color-mix(in srgb, var(--interactive-accent) 8%, var(--background-secondary));
	}

	.lumina-voice-banner__icon {
		display: inline-flex;
		align-items: center;
		flex-shrink: 0;
		color: var(--text-muted);
	}

	.lumina-voice-banner.is-warning .lumina-voice-banner__icon {
		color: var(--text-warning);
	}

	.lumina-voice-banner.is-error .lumina-voice-banner__icon {
		color: var(--text-error);
	}

	.lumina-voice-banner.is-recovery .lumina-voice-banner__icon {
		color: var(--interactive-accent);
	}

	.lumina-voice-banner__icon :global(svg) {
		width: 15px;
		height: 15px;
	}

	.lumina-voice-banner__text {
		flex: 1 1 200px;
		min-width: 0;
	}

	.lumina-voice-banner__actions {
		display: inline-flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 6px;
	}

	button.lumina-voice-banner__btn {
		height: 26px;
		padding: 0 10px;
		border-radius: 6px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-primary);
		color: var(--text-normal);
		font-size: 12px;
		cursor: pointer;
		box-shadow: none;
	}

	button.lumina-voice-banner__btn:hover {
		background: var(--background-modifier-hover);
	}

	button.lumina-voice-banner__btn.is-primary {
		background: var(--interactive-accent);
		border-color: var(--interactive-accent);
		color: var(--text-on-accent);
		font-weight: 600;
	}

	.lumina-voice-studio__grid {
		display: grid;
		grid-template-columns: minmax(320px, 360px) minmax(0, 1fr);
		gap: 14px;
		align-items: start;
		flex: 1 1 auto;
		min-height: 0;
	}

	@container voice-studio (max-width: 720px) {
		.lumina-voice-studio__grid {
			grid-template-columns: 1fr;
		}
	}

	.is-phone .lumina-voice-studio__grid {
		grid-template-columns: 1fr;
	}
</style>

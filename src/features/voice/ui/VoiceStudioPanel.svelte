<script lang="ts">
	import { Notice, Platform, TFile, normalizePath } from "obsidian";
	import { onDestroy } from "svelte";
	import type LuminaPlugin from "../../../main";
	import { sessionModelId, sessionProviderId } from "../../../core/store/chatStore";
	import { hasProFeature } from "../../../core/store/entitlementStore";
	import { settingsStore } from "../../../core/store/settingsStore";
	import { getVoiceState, patchVoiceState, voiceStore } from "../../../core/store/voiceStore";
	import { debugLogger } from "../../../shared/debugLogger";
	import { tStore } from "../../../shared/locales/index";
	import type { VoiceTemplateId } from "../../../shared/types/voice.types";
	import SavedNoteBanner from "../../../shared/ui/SavedNoteBanner.svelte";
	import StudioHeader from "../../../shared/ui/StudioHeader.svelte";
	import StudioModelActions, {
		type StudioHeaderChip,
	} from "../../../shared/ui/StudioModelActions.svelte";
	import StudioModelWarningBanner from "../../../shared/ui/StudioModelWarningBanner.svelte";
	import { normalizeError } from "../../../shared/utils/errorUtils";
	import { icon } from "../../../shared/utils/iconAction";
	import { openSettingsTab } from "../../../shared/utils/openSettingsTab";
	import { VaultMarkdownSuggestModal } from "../../../shared/utils/vaultMarkdownSuggestModal";
	import { subscribeVaultEvents } from "../../../shared/utils/vaultWatchHelper";
	import { openOrFocusMarkdownFile } from "../../../shared/utils/workspaceNavUtils";
	import { createStarterVoiceTemplateFile } from "../llm/voiceCustomTemplate";
	import { getResolvedVoiceLlmInfo } from "../llm/voiceNoteProcessor";
	import type { VoiceNoteManager } from "../voiceManager";
	import {
		getResolvedVoiceSttInfo,
		getVoicePreferences,
		resolveEffectiveLocalWhisperLanguage,
		resolveVoiceStudioExistingTargetPath,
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
	let vaultRevision = $state(0);

	// 볼트 파일/폴더 변경 시 폴더 목록과 기존 노트 대상 유효성을 즉시 갱신
	$effect(() =>
		subscribeVaultEvents(plugin.app, ["create", "delete", "rename"], () => {
			vaultRevision += 1;
		}),
	);

	const isRecordingOrPaused = $derived(
		state.status === "recording" || state.status === "paused",
	);
	const isProcessing = $derived(
		state.status === "transcribing" || state.status === "processing",
	);
	const isReview = $derived(
		state.status === "review" ||
			(state.status === "error" && (state.draft !== null || state.reviewResult !== null)),
	);
	const isQuickInsertActive = $derived(
		(isRecordingOrPaused || isProcessing) && state.sessionMode === "quick-insert",
	);
	const isAppliedQuickReview = $derived(
		isReview && state.draft === null && state.reviewResult !== null,
	);
	const isSaveTargetLocked = $derived(
		isProcessing || isQuickInsertActive || isAppliedQuickReview,
	);

	const isBusy = $derived(isRecordingOrPaused || isProcessing);

	const effectiveCustomTemplatePath = $derived(
		customTemplatePathDraft || prefs.customTemplatePath || "",
	);
	const effectiveExistingTargetPath = $derived(
		resolveVoiceStudioExistingTargetPath(state, effectiveCustomTemplatePath, {
			excludeCustomTemplateTarget: true,
		}) ?? "",
	);
	// 기존 노트에 추가 모드에서 대상 노트가 미선택이거나 볼트에서 삭제되었는지 검증
	const isExistingTargetMissing = $derived.by(() => {
		void vaultRevision;
		if (isSaveTargetLocked || state.studioSaveMode !== "existing-note") return false;
		if (!effectiveExistingTargetPath) return true;
		const abs = plugin.app.vault.getAbstractFileByPath(effectiveExistingTargetPath);
		return !(abs instanceof TFile);
	});

	// 대상 노트 미선택 상태에서 저장 시도 시 에러 강조·흔들림·스크롤 피드백 상태
	let existingTargetAttention = $state(false);
	let existingTargetAttentionSeq = $state(0);
	let isShakingTargetAttention = $state(false);
	let attentionShakeTimer: number | null = null;
	let attentionRafId: number | null = null;

	function clearAttentionTimers(): void {
		if (attentionShakeTimer !== null) {
			window.clearTimeout(attentionShakeTimer);
			attentionShakeTimer = null;
		}
		if (attentionRafId !== null) {
			window.cancelAnimationFrame(attentionRafId);
			attentionRafId = null;
		}
	}

	function triggerExistingTargetAttention(): void {
		existingTargetAttention = true;
		existingTargetAttentionSeq += 1;
		isShakingTargetAttention = false;
		clearAttentionTimers();
		const startShake = () => {
			attentionRafId = null;
			isShakingTargetAttention = true;
			attentionShakeTimer = window.setTimeout(() => {
				isShakingTargetAttention = false;
				attentionShakeTimer = null;
			}, 450);
		};
		if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
			attentionRafId = window.requestAnimationFrame(startShake);
		} else {
			startShake();
		}
	}

	$effect(() => {
		if (!isExistingTargetMissing) {
			existingTargetAttention = false;
			isShakingTargetAttention = false;
			clearAttentionTimers();
		}
	});

	onDestroy(() => {
		clearAttentionTimers();
	});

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
	// 모바일에서 명시적으로 데스크탑 지연 처리를 선택한 경우 클라우드 STT/LLM 미연결은 정상 구성
	const isExplicitDeferToDesktop = $derived(
		isMobile && prefs.mobileCaptureMode === "defer-to-desktop",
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
	const headerChips = $derived.by<StudioHeaderChip[]>(() => {
		const next: StudioHeaderChip[] = [];
		if (sttInfo) {
			next.push({
				text: `${sttInfo.providerLabel}${sttLanguageBadge ? ` · ${sttLanguageBadge}` : ""}`,
				title: `${$tStore("voiceNote.settings.sttMode.name")}: ${sttInfo.providerLabel} · ${sttInfo.modelLabel}${sttLanguageBadge ? ` (${sttLanguageBadge})` : ""}`,
				icon: "mic",
			});
		}
		if (llmInfo) {
			next.push({
				text: llmInfo.modelId,
				title: `${$tStore("common.model")}: ${llmInfo.providerName} · ${llmInfo.modelId}`,
				icon: "sparkles",
				accentIcon: true,
			});
		}
		return next;
	});

	const readyPendingCount = $derived(
		state.pendingItems.filter((item) => item.status === "ready").length,
	);
	const waitingPendingCount = $derived(
		state.pendingItems.filter((item) => item.status === "waiting-audio").length,
	);
	const showRecoveryBanner = $derived(state.hasRecoverableSession && state.status === "idle");
	const showSavedBanner = $derived(state.lastSavedNote !== null && state.status === "idle");
	const savedBannerSummary = $derived.by(() => {
		const rec = state.lastSavedNote;
		if (!rec) return "";
		const key =
			rec.saveMode === "new-note"
				? "voiceNote.studio.savedNoteBanner"
				: "voiceNote.studio.appendedNoteBanner";
		return `✓ ${$tStore(key, { path: rec.filePath })}`;
	});
	const showPendingBanner = $derived(
		!isMobile &&
			state.pendingItems.length > 0 &&
			!state.pendingBannerDismissed &&
			state.status === "idle",
	);

	async function openLastSavedNote(): Promise<void> {
		const rec = state.lastSavedNote;
		if (!rec) return;
		const abs = plugin.app.vault.getAbstractFileByPath(rec.filePath);
		if (!(abs instanceof TFile)) {
			new Notice($tStore("voiceNote.review.targetNoteNotFound"));
			patchVoiceState({ lastSavedNote: null });
			return;
		}
		await openOrFocusMarkdownFile(plugin.app, abs, { openInNewTab: true });
	}

	function dismissLastSavedNote(): void {
		patchVoiceState({ lastSavedNote: null });
	}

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
	<StudioHeader
		layout="side-icon"
		iconName="lumina-voice-note"
		title={$tStore("voiceNote.studioTitle")}
		subtitle={$tStore("voiceNote.studio.subtitle")}
		headerClass="lumina-voice-studio__header"
		mainClass="lumina-voice-studio__title-wrap"
		titlesClass="lumina-voice-studio__titles"
		iconClass="lumina-voice-studio__icon"
		titleClass="lumina-voice-studio__title"
		subtitleClass="lumina-voice-studio__subtitle"
	>
		{#snippet actions()}
			<StudioModelActions
				chips={headerChips}
				settingsTitle={$tStore("common.openSettings")}
				onOpenSettings={openVoiceSettings}
				wrap={true}
				chipMaxWidth="190px"
				containerClass="lumina-voice-studio__header-actions"
				chipClass="lumina-voice-chip"
				chipIconClass="lumina-voice-chip__icon"
				chipTextClass="lumina-voice-chip__text"
				settingsBtnClass="lumina-voice-settings-btn"
				settingsBtnIconClass="lumina-voice-settings-btn__icon"
			/>
		{/snippet}
	</StudioHeader>

	<!-- 조건부 배너 영역 -->
	{#if !isExplicitDeferToDesktop && (!sttInfo || !llmInfo)}
		<div class="lumina-voice-banners">
			{#if !sttInfo}
				<StudioModelWarningBanner
					tone="warning"
					message={$tStore("voiceNote.notices.noSttAvailable")}
					actionLabel={$tStore("common.openSettings")}
					onAction={openVoiceSettings}
					bannerClass="lumina-voice-banner is-warning"
					iconClass="lumina-voice-banner__icon"
					msgClass="lumina-voice-banner__text"
					btnClass="lumina-voice-banner__btn"
				/>
			{:else if !llmInfo}
				<StudioModelWarningBanner
					tone="info"
					message={$tStore("voiceNote.studio.noLlmBanner")}
					actionLabel={$tStore("common.openSettings")}
					onAction={openConnectionsSettings}
					bannerClass="lumina-voice-banner is-info"
					iconClass="lumina-voice-banner__icon"
					msgClass="lumina-voice-banner__text"
					btnClass="lumina-voice-banner__btn"
				/>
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

	{#if showSavedBanner && state.lastSavedNote}
		<SavedNoteBanner
			variant="surface"
			summaryText={savedBannerSummary}
			rowClass="lumina-voice-banner is-saved"
			summaryClass="lumina-voice-banner__saved-summary"
			actionsClass="lumina-voice-banner__actions"
		>
			{#snippet actions()}
				<button
					type="button"
					class="lumina-voice-banner__btn is-primary"
					data-voice-action="open-saved-note"
					title={state.lastSavedNote.filePath}
					onclick={() => void openLastSavedNote()}
				>
					{$tStore("common.openNote")}
				</button>
				<button
					type="button"
					class="lumina-voice-banner__btn"
					data-voice-action="dismiss-saved-banner"
					onclick={dismissLastSavedNote}
				>
					{$tStore("common.close")}
				</button>
			{/snippet}
		</SavedNoteBanner>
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
			{vaultRevision}
			{isExistingTargetMissing}
			{existingTargetAttention}
			{existingTargetAttentionSeq}
			{isShakingTargetAttention}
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
			{isExistingTargetMissing}
			onTriggerExistingTargetAttention={triggerExistingTargetAttention}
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

	.lumina-voice-banners {
		display: flex;
		flex-direction: column;
		gap: 8px;
	}

	.lumina-voice-banners :global(button.lumina-voice-banner__btn) {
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

	.lumina-voice-banners :global(button.lumina-voice-banner__btn:hover) {
		background: var(--background-modifier-hover);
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

	.lumina-voice-banner.is-error {
		border-color: color-mix(in srgb, var(--text-error) 50%, transparent);
		background: color-mix(in srgb, var(--text-error) 10%, var(--background-secondary));
	}

	.lumina-voice-banner.is-recovery {
		border-color: color-mix(in srgb, var(--interactive-accent) 45%, transparent);
		background: color-mix(in srgb, var(--interactive-accent) 8%, var(--background-secondary));
	}

	.lumina-voice-studio :global(.lumina-voice-banner.is-saved) {
		padding: 8px 12px;
		border-radius: 8px;
		border: 1px solid color-mix(in srgb, var(--text-success, var(--interactive-accent)) 45%, transparent);
		background: color-mix(in srgb, var(--text-success, var(--interactive-accent)) 9%, var(--background-secondary));
		font-size: var(--font-ui-small, 12.5px);
		line-height: 1.35;
	}

	.lumina-voice-studio :global(.lumina-voice-banner__saved-summary) {
		color: var(--text-success, var(--interactive-accent));
		font-weight: 600;
		overflow-wrap: anywhere;
	}

	.lumina-voice-banner__icon {
		display: inline-flex;
		align-items: center;
		flex-shrink: 0;
		color: var(--text-muted);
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

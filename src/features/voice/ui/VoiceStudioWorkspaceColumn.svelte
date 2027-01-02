<script lang="ts">
	import { Platform, TFile } from "obsidian";
	import { onDestroy } from "svelte";
	import type LuminaPlugin from "../../../main";
	import { hasProFeature } from "../../../core/store/entitlementStore";
	import { patchVoiceState, voiceStore } from "../../../core/store/voiceStore";
	import { tStore } from "../../../shared/locales/index";
	import MarkdownPreview from "../../../shared/ui/MarkdownPreview.svelte";
	import type {
		PendingVoiceItem,
		VoiceNotePreferences,
		VoiceTemplateId,
	} from "../../../shared/types/voice.types";
	import { icon } from "../../../shared/utils/iconAction";
	import { requestProUpgrade } from "../../../shared/utils/proUpgradeModal";
	import { useAutoScroll } from "../../../shared/utils/useAutoScroll.svelte.ts";
	import { useConfirmState } from "../../../shared/utils/useConfirmState.svelte.ts";
	import { VaultMarkdownSuggestModal } from "../../../shared/utils/vaultMarkdownSuggestModal";
	import { openOrFocusMarkdownFile } from "../../../shared/utils/workspaceNavUtils";
	import { validateVoiceCustomTemplatePath } from "../llm/voiceCustomTemplate";
	import { formatTimestamp } from "../llm/voicePrompts";
	import type { VoiceNoteManager } from "../voiceManager";
	import { buildVoiceDraftPreviewMarkdown } from "../voiceNoteWriter";
	import {
		getVoiceTemplateOptions,
		isFreeVoiceTemplate,
		resolveEffectiveVoiceTemplate,
		updateVoicePreferences,
	} from "../voicePreferences";
	import VoiceTemplatePreviewPane from "./VoiceTemplatePreviewPane.svelte";

	let {
		plugin,
		manager,
		prefs,
		previewTemplateId = null,
		customTemplatePath = "",
		isCreatingStarter = false,
		isExistingTargetMissing = false,
		onTriggerExistingTargetAttention,
		onPreviewTemplateChange,
		onPickCustomTemplate,
		onCreateStarterTemplate,
	}: {
		plugin: LuminaPlugin;
		manager: VoiceNoteManager;
		prefs: Required<VoiceNotePreferences>;
		previewTemplateId?: VoiceTemplateId | null;
		customTemplatePath?: string;
		isCreatingStarter?: boolean;
		isExistingTargetMissing?: boolean;
		onTriggerExistingTargetAttention?: () => void;
		onPreviewTemplateChange?: (id: VoiceTemplateId | null) => void;
		onPickCustomTemplate?: () => void;
		onCreateStarterTemplate?: () => void | Promise<void>;
	} = $props();

	const state = $derived($voiceStore);
	const isProVoice = hasProFeature("voice-note");
	const isMobile = typeof Platform !== "undefined" && Boolean(Platform?.isMobile);

	const isRecordingOrPaused = $derived(
		state.status === "recording" || state.status === "paused",
	);
	const isProcessing = $derived(
		state.status === "transcribing" || state.status === "processing",
	);
	// 재정리 오류(status === "error") 중에도 보존된 초안/검토 결과를 화면에서 유지
	const isReviewOrError = $derived(
		state.status === "review" || state.status === "error",
	);

	let captionsEl = $state<HTMLDivElement | null>(null);
	const captionsAutoScroll = useAutoScroll(() => captionsEl, { bottomThreshold: 28 });
	const discardConfirm = useConfirmState();
	let isSaving = $state(false);
	let audioPlayerEl = $state<HTMLAudioElement | null>(null);
	let workspaceEl = $state<HTMLElement | null>(null);
	let draftViewMode = $state<"rendered" | "edit">("rendered");

	// 본문 편집 중 오디오 재생·뷰 모드가 초기화되지 않도록 오디오 소스 및 초안 세션 키를 분리 추적
	const draftAudioBlob = $derived(state.draft?.pendingAudioBlob ?? null);
	const draftAudioPath = $derived(state.draft?.existingAudioVaultPath ?? null);
	const draftSessionKey = $derived(
		state.draft ? `${state.draft.templateId}::${state.draft.rawTranscript}` : null,
	);

	// 초안 임시 오디오 ObjectURL 수명주기 관리 (previewObjectUrl을 읽지 않고 cleanup에서만 해제해 무한 루프 방지)
	let previewObjectUrl = $state<string | null>(null);
	$effect(() => {
		const blob = draftAudioBlob;
		const existingPath = draftAudioPath;
		let nextUrl: string | null = null;
		let createdBlobUrl: string | null = null;
		if (blob && blob.size > 0 && typeof URL.createObjectURL === "function") {
			createdBlobUrl = URL.createObjectURL(blob);
			nextUrl = createdBlobUrl;
		} else if (existingPath) {
			try {
				const adapter = plugin.app.vault?.adapter as {
					getResourcePath?: (path: string) => string;
				};
				if (typeof adapter?.getResourcePath === "function") {
					nextUrl = adapter.getResourcePath(existingPath);
				}
			} catch {
				nextUrl = null;
			}
		}
		previewObjectUrl = nextUrl;
		return () => {
			if (createdBlobUrl) {
				URL.revokeObjectURL(createdBlobUrl);
			}
		};
	});

	// 타임스탬프 링크 클릭 위임 리스너 (비대화형 <main> onclick a11y 경고 회피)
	$effect(() => {
		const el = workspaceEl;
		if (!el) return;
		el.addEventListener("click", handlePreviewTimestampClick);
		return () => {
			el.removeEventListener("click", handlePreviewTimestampClick);
		};
	});

	// 새 초안이 생성되거나 재정리·폐기될 때만 폐기 확인 상태와 편집 뷰 모드를 초기화
	$effect(() => {
		void draftSessionKey;
		discardConfirm.reset();
		draftViewMode = "rendered";
	});

	// 녹음 중 자막 자동 스크롤
	$effect(() => {
		const count = state.liveSegments.length;
		if (count === 0) {
			captionsAutoScroll.resetUserScrolledUp();
			return;
		}
		if (isRecordingOrPaused && captionsEl && count > 0) {
			void captionsAutoScroll.scrollToBottomIfPinned("instant");
		}
	});

	onDestroy(() => {
		captionsAutoScroll.destroy();
	});

	const activeTemplateId = $derived(
		resolveEffectiveVoiceTemplate(state.templateId, $isProVoice),
	);

	const templateOptions = $derived(
		getVoiceTemplateOptions($isProVoice, {
			labelStyle: "short",
			translate: $tStore,
		}),
	);

	const displayedTemplateId = $derived(previewTemplateId ?? activeTemplateId);
	const isLockedProPreview = $derived(!$isProVoice && !isFreeVoiceTemplate(displayedTemplateId));

	const draftPreviewMarkdown = $derived.by(() => {
		if (!state.draft) return "";
		// 상단 미니 플레이어가 이미 제공되므로 기본 템플릿 미리보기에서는 중복 임베드를 제외
		return buildVoiceDraftPreviewMarkdown(
			state.draft,
			state.studioSaveMode,
			prefs.includeRawTranscript,
			null,
		);
	});

	// 커스텀 템플릿 {{audio}} 등으로 본문에 이미 오디오 임베드가 포함된 경우 상단 미니 플레이어 중복 방지
	const hasEmbeddedAudioInDraftPreview = $derived.by(() => {
		const existingPath = state.draft?.existingAudioVaultPath;
		if (!existingPath) return false;
		return draftPreviewMarkdown.includes(`![[${existingPath}]]`);
	});

	function handleTemplateReprocess(ev: Event): void {
		const target = ev.currentTarget as HTMLSelectElement;
		const nextTpl = target.value as VoiceTemplateId;
		const previousTpl = resolveEffectiveVoiceTemplate(
			state.draft?.templateId ?? state.reviewResult?.templateId ?? "clean",
			$isProVoice,
		);
		if (!$isProVoice && !isFreeVoiceTemplate(nextTpl)) {
			target.value = previousTpl;
			void manager.reprocessWithTemplate(nextTpl);
			return;
		}
		if (nextTpl === "custom" && $isProVoice) {
			const validation = validateVoiceCustomTemplatePath(
				plugin.app,
				customTemplatePath || prefs.customTemplatePath,
			);
			if (!validation.ok) {
				// 모달 취소 시 드롭다운이 깨지지 않도록 즉시 직전 템플릿으로 되돌린 뒤 파일 선택을 유도
				target.value = previousTpl;
				new VaultMarkdownSuggestModal(
					plugin.app,
					$tStore("voiceNote.customTemplate.pickPlaceholder"),
					(file) => {
						void updateVoicePreferences(plugin, { customTemplatePath: file.path }).then(() =>
							manager.reprocessWithTemplate("custom"),
						);
					},
				).open();
				return;
			}
		}
		void manager.reprocessWithTemplate(nextTpl);
	}

	async function handleSaveDraft(): Promise<void> {
		if (isSaving) return;
		if (isExistingTargetMissing) {
			onTriggerExistingTargetAttention?.();
			return;
		}
		isSaving = true;
		try {
			await manager.saveStudioDraft();
		} finally {
			isSaving = false;
		}
	}

	async function handleDiscardDraft(): Promise<void> {
		if (!discardConfirm.confirming) {
			discardConfirm.arm();
			return;
		}
		discardConfirm.reset();
		await manager.discardStudioDraft();
	}

	function handleDraftBodyInput(nextBody: string): void {
		if (!state.draft) return;
		patchVoiceState({
			draft: {
				...state.draft,
				formattedBody: nextBody,
			},
		});
	}

	async function openNoteByPath(notePath: string): Promise<void> {
		const abs = plugin.app.vault.getAbstractFileByPath(notePath);
		if (!(abs instanceof TFile)) return;
		await openOrFocusMarkdownFile(plugin.app, abs, { openInNewTab: true });
	}

	function handlePreviewTimestampClick(ev: MouseEvent): void {
		const target = ev.target as HTMLElement | null;
		const link = target?.closest?.("a") as HTMLAnchorElement | null;
		const player = audioPlayerEl ?? workspaceEl?.querySelector<HTMLAudioElement>("audio") ?? null;
		if (!link || !player) return;
		const href = link.getAttribute("href") || link.getAttribute("data-href") || "";
		const match = href.match(/#lumina-ts=(\d+)/);
		if (!match) return;
		const seekSec = parseInt(match[1], 10);
		if (Number.isNaN(seekSec)) return;
		ev.preventDefault();
		ev.stopPropagation();
		try {
			player.currentTime = seekSec;
			void player.play();
		} catch {
			// 오디오 재생 불가 환경 무시
		}
	}

	function handleConvertSinglePending(item: PendingVoiceItem): void {
		void manager.processPendingItem(item, { showReviewBar: true, manageLifecycle: true });
	}
</script>

<main class="lumina-vs-workspace" bind:this={workspaceEl}>
	{#if isRecordingOrPaused}
		<div class="lumina-vs-ws-card lumina-vs-ws-card--fill">
			<div class="lumina-vs-ws-head">
				<span class="lumina-vs-ws-title">{$tStore("voiceNote.studio.liveCaptionsTitle")}</span>
				<div class="lumina-vs-ws-head-actions">
					{#if state.captionsEnabled}
						<span class="lumina-vs-ws-meta">
							{state.liveSegments.length} {$tStore("voiceNote.studio.segmentsUnit")}
						</span>
					{/if}
					{#if !state.isDeferredCapture}
						<label class="lumina-vs-caption-toggle">
							<input
								type="checkbox"
								checked={state.captionsEnabled}
								onchange={(ev) =>
									manager.setCaptionsEnabled((ev.currentTarget as HTMLInputElement).checked)}
							/>
							<span>{$tStore("voiceNote.studio.toggleCaptions")}</span>
						</label>
					{/if}
				</div>
			</div>

			<div
				class="lumina-vs-captions"
				bind:this={captionsEl}
				onscroll={captionsAutoScroll.handleScroll}
			>
				{#if state.liveSttError}
					<div class="lumina-vs-caption-error" role="alert">
						<span class="lumina-vs-caption-error__icon" use:icon={"alert-triangle"} aria-hidden="true"></span>
						<span>{$tStore("voiceNote.recorder.liveSttErrorBanner", { error: state.liveSttError })}</span>
					</div>
				{/if}
				{#if !state.captionsEnabled}
					<div class="lumina-vs-empty">
						{$tStore("voiceNote.studio.captionsOffHint")}
					</div>
				{:else if state.liveSegments.length === 0}
					{#if !state.liveSttError}
						<div class="lumina-vs-empty">
							{$tStore("voiceNote.recorder.noCaptionsYet")}
						</div>
					{/if}
				{:else}
					{#each state.liveSegments as seg, idx (idx)}
						<div class="lumina-vs-caption-row">
							<span class="lumina-vs-caption-ts">[{formatTimestamp(seg.startSec)}]</span>
							<span class="lumina-vs-caption-text">{seg.text}</span>
						</div>
					{/each}
				{/if}
			</div>

			{#if state.sessionMode === "studio-draft"}
				<div class="lumina-vs-memo">
					<label class="lumina-vs-memo__label" for="lumina-vs-memo-input">
						{$tStore("voiceNote.studio.memoLabel")}
					</label>
					<textarea
						id="lumina-vs-memo-input"
						class="lumina-vs-memo__input"
						rows="3"
						placeholder={$tStore("voiceNote.studio.memoPlaceholder")}
						value={state.studioMemo}
						oninput={(ev) =>
							manager.setStudioMemo((ev.currentTarget as HTMLTextAreaElement).value)}
					></textarea>
				</div>
			{/if}
		</div>
	{:else if isProcessing}
		<div class="lumina-vs-ws-card lumina-vs-ws-card--fill">
			<div class="lumina-vs-ws-head">
				<span class="lumina-vs-ws-title">{$tStore("voiceNote.studio.processingTitle")}</span>
			</div>
			<div class="lumina-vs-processing-body">
				<span class="lumina-vs-ws-spinner" aria-hidden="true"></span>
				<p class="lumina-vs-processing-body__text">
					{state.progressDetail || $tStore("voiceNote.progress.stepTranscribing")}
				</p>
			</div>
		</div>
	{:else if isReviewOrError && state.draft}
		<div class="lumina-vs-ws-card lumina-vs-ws-card--fill">
			<div class="lumina-vs-ws-head">
				<div class="lumina-vs-ws-head-title-group">
					<span class="lumina-vs-ws-title">{$tStore("voiceNote.studio.draftTitle")}</span>
					<span class="lumina-vs-ws-badge">{$tStore("voiceNote.studio.unsavedBadge")}</span>
				</div>
				<div class="lumina-vs-view-toggle" role="group" aria-label={$tStore("voiceNote.studio.draftTitle")}>
					<button
						type="button"
						class="lumina-vs-view-toggle__btn"
						class:is-active={draftViewMode === "rendered"}
						aria-pressed={draftViewMode === "rendered"}
						data-draft-view="rendered"
						onclick={() => (draftViewMode = "rendered")}
					>
						<span class="lumina-vs-view-toggle__icon" use:icon={"eye"} aria-hidden="true"></span>
						<span>{$tStore("common.preview")}</span>
					</button>
					<button
						type="button"
						class="lumina-vs-view-toggle__btn"
						class:is-active={draftViewMode === "edit"}
						aria-pressed={draftViewMode === "edit"}
						data-draft-view="edit"
						onclick={() => (draftViewMode = "edit")}
					>
						<span class="lumina-vs-view-toggle__icon" use:icon={"pencil"} aria-hidden="true"></span>
						<span>{$tStore("common.edit")}</span>
					</button>
				</div>
			</div>

			{#if previewObjectUrl && !hasEmbeddedAudioInDraftPreview}
				<div class="lumina-vs-audio-wrap">
					<audio controls preload="metadata" src={previewObjectUrl} bind:this={audioPlayerEl}>
						<track kind="captions" />
					</audio>
				</div>
			{/if}

			{#if state.stoppedByFreeLimit && !$isProVoice}
				<div class="lumina-vs-inline-hint">
					<span>✦ {$tStore("voiceNote.proLimitReviewHint")}</span>
					<button
						type="button"
						class="lumina-vs-hint-btn"
						onclick={() => manager.openProUpgradeForFreeLimit()}
					>
						{$tStore("voiceNote.proLimitReviewCta")}
					</button>
				</div>
			{:else if !$isProVoice && !state.wikiLinkHintDismissed && state.draft.potentialWikiLinkCount > 0}
				{@const count = state.draft.potentialWikiLinkCount}
				<div class="lumina-vs-inline-hint">
					<span>✦ {$tStore("voiceNote.review.wikiLinkHint", { count })}</span>
					<div class="lumina-vs-hint-actions">
						<button
							type="button"
							class="lumina-vs-hint-btn"
							onclick={() => manager.openProUpgradeForWikiLinkHint(count)}
						>
							🔒 PRO
						</button>
						<button
							type="button"
							class="lumina-vs-hint-close"
							aria-label={$tStore("common.close")}
							onclick={() => manager.dismissWikiLinkHint()}
						>
							<span use:icon={"x"}></span>
						</button>
					</div>
				</div>
			{/if}

			{#if draftViewMode === "edit"}
				<textarea
					class="lumina-vs-draft-editor"
					aria-label={$tStore("voiceNote.studio.draftTitle")}
					placeholder={$tStore("voiceNote.studio.draftEditorPlaceholder")}
					value={state.draft.formattedBody}
					oninput={(ev) => handleDraftBodyInput((ev.currentTarget as HTMLTextAreaElement).value)}
				></textarea>
			{:else}
				<div class="lumina-vs-preview-scroll">
					<MarkdownPreview
						app={plugin.app}
						markdown={draftPreviewMarkdown}
						hoverSource="lumina-voice-studio"
					/>
				</div>
			{/if}

			<div class="lumina-vs-action-bar">
				<button
					type="button"
					class="lumina-vs-act-btn is-primary"
					disabled={isSaving}
					onclick={() => void handleSaveDraft()}
				>
					<span class="lumina-vs-act-icon" use:icon={"save"} aria-hidden="true"></span>
					<span>{$tStore("common.save")}</span>
				</button>

				<label class="lumina-vs-act-reprocess">
					<span class="lumina-vs-act-reprocess__label">
						{$tStore("voiceNote.review.reprocessLabel")}
					</span>
					<select
						class="dropdown lumina-vs-act-select"
						value={resolveEffectiveVoiceTemplate(state.draft.templateId, $isProVoice)}
						onchange={handleTemplateReprocess}
						aria-label={$tStore("voiceNote.review.reprocessLabel")}
					>
						{#each templateOptions as opt (opt.id)}
							<option value={opt.id}>{opt.dropdownLabel}</option>
						{/each}
					</select>
				</label>

				{#if $isProVoice || state.draft.templateId !== "verbatim"}
					<button
						type="button"
						class="lumina-vs-act-btn"
						onclick={() => void manager.replaceWithRawTranscriptOnly()}
					>
						{$tStore("voiceNote.review.rawOnlyBtn")}
					</button>
				{/if}

				<button
					type="button"
					class="lumina-vs-act-btn is-danger"
					class:is-confirming={discardConfirm.confirming}
					onclick={() => void handleDiscardDraft()}
				>
					<span class="lumina-vs-act-icon" use:icon={"trash-2"} aria-hidden="true"></span>
					<span>
						{discardConfirm.confirming
							? $tStore("voiceNote.studio.confirmDiscardBtn")
							: $tStore("common.delete")}
					</span>
				</button>
			</div>
		</div>
	{:else if isReviewOrError && state.reviewResult}
		<div class="lumina-vs-ws-card lumina-vs-ws-card--fill">
			<div class="lumina-vs-ws-head">
				<span class="lumina-vs-ws-title">{$tStore("voiceNote.studio.appliedReviewTitle")}</span>
				{#if state.reviewResult.targetFilePath}
					<button
						type="button"
						class="lumina-vs-link-btn"
						onclick={() => {
							if (state.reviewResult?.targetFilePath) {
								void openNoteByPath(state.reviewResult.targetFilePath);
							}
						}}
					>
						{$tStore("common.openNote")}
					</button>
				{/if}
			</div>

			{#if state.reviewResult.targetFilePath}
				<div class="lumina-vs-applied-path">{state.reviewResult.targetFilePath}</div>
			{/if}

			<div class="lumina-vs-preview-scroll">
				<MarkdownPreview
					app={plugin.app}
					markdown={state.reviewResult.formattedMarkdown}
					sourcePath={state.reviewResult.targetFilePath ?? ""}
					hoverSource="lumina-voice-studio"
				/>
			</div>

			<div class="lumina-vs-action-bar">
				<button
					type="button"
					class="lumina-vs-act-btn is-primary"
					onclick={() => manager.applyReview()}
				>
					<span class="lumina-vs-act-icon" use:icon={"check"} aria-hidden="true"></span>
					<span>{$tStore("voiceNote.review.applyBtn")}</span>
				</button>

				<label class="lumina-vs-act-reprocess">
					<span class="lumina-vs-act-reprocess__label">
						{$tStore("voiceNote.review.reprocessLabel")}
					</span>
					<select
						class="dropdown lumina-vs-act-select"
						value={resolveEffectiveVoiceTemplate(state.reviewResult.templateId, $isProVoice)}
						onchange={handleTemplateReprocess}
						aria-label={$tStore("voiceNote.review.reprocessLabel")}
					>
						{#each templateOptions as opt (opt.id)}
							<option value={opt.id}>{opt.dropdownLabel}</option>
						{/each}
					</select>
				</label>

				{#if $isProVoice || state.reviewResult.templateId !== "verbatim"}
					<button
						type="button"
						class="lumina-vs-act-btn"
						onclick={() => void manager.replaceWithRawTranscriptOnly()}
					>
						{$tStore("voiceNote.review.rawOnlyBtn")}
					</button>
				{/if}

				<button
					type="button"
					class="lumina-vs-act-btn is-danger"
					onclick={() => void manager.undoReview()}
				>
					<span class="lumina-vs-act-icon" use:icon={"undo-2"} aria-hidden="true"></span>
					<span>{$tStore("common.undo")}</span>
				</button>
			</div>
		</div>
	{:else if !isMobile && state.pendingItems.length > 0}
		<div class="lumina-vs-ws-card lumina-vs-ws-card--fill">
			<div class="lumina-vs-ws-head">
				<span class="lumina-vs-ws-title">{$tStore("voiceNote.studio.pendingListTitle")}</span>
				<span class="lumina-vs-ws-meta">{state.pendingItems.length}</span>
			</div>
			<div class="lumina-vs-pending-list">
				{#each state.pendingItems as item (item.id)}
					<div class="lumina-vs-pending-item">
						<div class="lumina-vs-pending-item__meta">
							<div class="lumina-vs-pending-item__note">{item.notePath}</div>
							<div class="lumina-vs-pending-item__audio">{item.audioPath}</div>
						</div>
						<div class="lumina-vs-pending-item__actions">
							{#if item.status === "ready"}
								<button
									type="button"
									class="lumina-vs-act-btn is-primary"
									onclick={() => handleConvertSinglePending(item)}
								>
									{$tStore("voiceNote.studio.convertOneBtn")}
								</button>
							{:else}
								<span class="lumina-vs-ws-meta">{$tStore("voiceNote.studio.waitingAudioShort")}</span>
							{/if}
							<button
								type="button"
								class="lumina-vs-act-btn"
								onclick={() => void openNoteByPath(item.notePath)}
							>
								{$tStore("common.openNote")}
							</button>
						</div>
					</div>
				{/each}
			</div>
		</div>
	{:else}
		<VoiceTemplatePreviewPane
			{plugin}
			templateId={displayedTemplateId}
			saveMode={state.studioSaveMode}
			isPro={$isProVoice}
			{isLockedProPreview}
			{customTemplatePath}
			{isCreatingStarter}
			onUpgradePro={() =>
				requestProUpgrade(plugin.app, {
					focusFeature: "voice-note",
					reasonMessage: $tStore("voiceNote.proTemplateNotice"),
				})}
			onSwitchToFreeTemplate={() => onPreviewTemplateChange?.(null)}
			{onPickCustomTemplate}
			{onCreateStarterTemplate}
		/>
	{/if}
</main>

<style>
	.lumina-vs-workspace {
		display: flex;
		flex-direction: column;
		min-width: 0;
		min-height: 360px;
		height: 100%;
	}

	.lumina-vs-ws-card {
		display: flex;
		flex-direction: column;
		gap: 10px;
		padding: 14px;
		border-radius: 10px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-primary);
		box-sizing: border-box;
	}

	.lumina-vs-ws-card--fill {
		flex: 1 1 auto;
		min-height: 360px;
	}

	.lumina-vs-ws-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		padding-bottom: 6px;
		border-bottom: 1px solid var(--background-modifier-border);
	}

	.lumina-vs-ws-title {
		font-size: var(--font-ui-small, 13px);
		font-weight: 600;
	}

	.lumina-vs-ws-meta {
		font-size: 11.5px;
		color: var(--text-muted);
	}

	.lumina-vs-ws-head-title-group {
		display: inline-flex;
		align-items: center;
		gap: 8px;
		min-width: 0;
	}

	.lumina-vs-ws-head-actions {
		display: inline-flex;
		align-items: center;
		gap: 10px;
	}

	.lumina-vs-view-toggle {
		display: inline-flex;
		align-items: center;
		gap: 2px;
		padding: 2px;
		border-radius: 6px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-secondary);
		flex-shrink: 0;
	}

	button.lumina-vs-view-toggle__btn {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		height: 22px;
		padding: 0 8px;
		border: none;
		border-radius: 4px;
		background: transparent;
		color: var(--text-muted);
		font-size: 11.5px;
		font-weight: 500;
		cursor: pointer;
		box-shadow: none;
		white-space: nowrap;
	}

	button.lumina-vs-view-toggle__btn:hover {
		color: var(--text-normal);
	}

	button.lumina-vs-view-toggle__btn.is-active {
		background: var(--background-primary);
		color: var(--text-normal);
		font-weight: 600;
		box-shadow: 0 1px 2px rgba(0, 0, 0, 0.08);
	}

	.lumina-vs-view-toggle__icon {
		display: inline-flex;
		align-items: center;
	}

	.lumina-vs-view-toggle__icon :global(svg) {
		width: 12px;
		height: 12px;
	}

	.lumina-vs-caption-toggle {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		font-size: 11.5px;
		color: var(--text-normal);
		cursor: pointer;
		user-select: none;
	}

	.lumina-vs-ws-badge {
		padding: 2px 7px;
		border-radius: 999px;
		background: color-mix(in srgb, var(--interactive-accent) 14%, var(--background-secondary));
		color: var(--text-accent);
		font-size: 11px;
		font-weight: 600;
	}

	.lumina-vs-captions {
		flex: 1 1 auto;
		min-height: 180px;
		max-height: 380px;
		overflow-y: auto;
		overflow-anchor: none;
		display: flex;
		flex-direction: column;
		gap: 6px;
		padding: 8px;
		border-radius: 8px;
		background: var(--background-secondary);
	}

	.lumina-vs-empty {
		color: var(--text-muted);
		font-size: 12.5px;
		font-style: italic;
		padding: 16px;
		text-align: center;
	}

	.lumina-vs-caption-error {
		display: flex;
		align-items: flex-start;
		gap: 6px;
		padding: 8px 10px;
		border-radius: 6px;
		border: 1px solid color-mix(in srgb, var(--text-error) 45%, transparent);
		background: color-mix(in srgb, var(--text-error) 10%, var(--background-primary));
		color: var(--text-error);
		font-size: 12px;
		line-height: 1.4;
	}

	.lumina-vs-caption-error__icon {
		display: inline-flex;
		align-items: center;
		flex-shrink: 0;
		margin-top: 1px;
	}

	.lumina-vs-caption-error__icon :global(svg) {
		width: 14px;
		height: 14px;
	}

	.lumina-vs-caption-row {
		display: flex;
		gap: 8px;
		font-size: 13px;
		line-height: 1.45;
	}

	.lumina-vs-caption-ts {
		color: var(--text-muted);
		font-family: var(--font-monospace);
		font-size: 11.5px;
		flex-shrink: 0;
		padding-top: 1px;
	}

	.lumina-vs-memo {
		display: flex;
		flex-direction: column;
		gap: 5px;
	}

	.lumina-vs-memo__label {
		font-size: 11.5px;
		font-weight: 500;
		color: var(--text-muted);
	}

	.lumina-vs-memo__input {
		width: 100%;
		padding: 8px 10px;
		border-radius: 7px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-secondary);
		color: var(--text-normal);
		font-size: 12.5px;
		resize: vertical;
		box-sizing: border-box;
	}

	.lumina-vs-processing-body {
		flex: 1;
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: 12px;
		color: var(--text-muted);
	}

	.lumina-vs-ws-spinner {
		width: 24px;
		height: 24px;
		border-radius: 50%;
		border: 2.5px solid var(--background-modifier-border);
		border-top-color: var(--interactive-accent);
		animation: lumina-vs-ws-spin 0.8s linear infinite;
	}

	.lumina-vs-processing-body__text {
		margin: 0;
		font-size: 13px;
	}

	.lumina-vs-audio-wrap audio {
		width: 100%;
		height: 36px;
	}

	.lumina-vs-inline-hint {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		flex-wrap: wrap;
		padding: 6px 10px;
		border-radius: 7px;
		border: 1px solid color-mix(in srgb, var(--interactive-accent) 40%, transparent);
		background: color-mix(in srgb, var(--interactive-accent) 9%, var(--background-secondary));
		font-size: 12px;
	}

	.lumina-vs-hint-actions {
		display: inline-flex;
		align-items: center;
		gap: 4px;
	}

	button.lumina-vs-hint-btn {
		height: 24px;
		padding: 0 8px;
		border-radius: 5px;
		border: 1px solid var(--interactive-accent);
		background: var(--interactive-accent);
		color: var(--text-on-accent);
		font-size: 11px;
		font-weight: 600;
		cursor: pointer;
		box-shadow: none;
	}

	button.lumina-vs-hint-close {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 22px;
		height: 22px;
		padding: 0;
		border: none;
		border-radius: 4px;
		background: transparent;
		color: var(--text-muted);
		cursor: pointer;
		box-shadow: none;
	}

	.lumina-vs-preview-scroll {
		flex: 1 1 auto;
		min-height: 180px;
		overflow-y: auto;
		padding: 10px 12px;
		border-radius: 8px;
		background: var(--background-secondary);
		font-size: 13.5px;
		line-height: 1.55;
	}

	.lumina-vs-draft-editor {
		flex: 1 1 auto;
		width: 100%;
		min-height: 220px;
		padding: 10px 12px;
		border-radius: 8px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-secondary);
		color: var(--text-normal);
		font-family: var(--font-monospace);
		font-size: 12.5px;
		line-height: 1.55;
		resize: vertical;
		box-sizing: border-box;
	}

	.lumina-vs-draft-editor:focus {
		outline: none;
		border-color: var(--interactive-accent);
	}

	.lumina-vs-applied-path {
		font-family: var(--font-monospace);
		font-size: 11.5px;
		color: var(--text-muted);
	}

	.lumina-vs-action-bar {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 8px;
		padding-top: 8px;
		border-top: 1px solid var(--background-modifier-border);
	}

	button.lumina-vs-act-btn,
	button.lumina-vs-link-btn {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		height: 30px;
		padding: 0 11px;
		border-radius: 6px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-secondary);
		color: var(--text-normal);
		font-size: 12px;
		cursor: pointer;
		box-shadow: none;
	}

	button.lumina-vs-act-btn:hover,
	button.lumina-vs-link-btn:hover {
		background: var(--background-modifier-hover);
	}

	button.lumina-vs-act-btn.is-primary {
		background: var(--interactive-accent);
		border-color: var(--interactive-accent);
		color: var(--text-on-accent);
		font-weight: 600;
	}

	button.lumina-vs-act-btn.is-danger:hover,
	button.lumina-vs-act-btn.is-danger.is-confirming {
		color: var(--text-error);
		border-color: var(--text-error);
	}

	button.lumina-vs-act-btn.is-danger.is-confirming {
		background: color-mix(in srgb, var(--text-error) 12%, var(--background-secondary));
		font-weight: 600;
	}

	button.lumina-vs-act-btn:disabled {
		opacity: 0.6;
		cursor: not-allowed;
	}

	.lumina-vs-act-icon {
		display: inline-flex;
		align-items: center;
	}

	.lumina-vs-act-icon :global(svg) {
		width: 13px;
		height: 13px;
	}

	.lumina-vs-act-reprocess {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		padding: 0 2px 0 8px;
		border-left: 1px solid var(--background-modifier-border);
	}

	.lumina-vs-act-reprocess__label {
		font-size: 11.5px;
		font-weight: 500;
		color: var(--text-muted);
		white-space: nowrap;
	}

	.lumina-vs-act-select {
		height: 30px;
		padding-inline: 10px 28px;
		border-radius: 6px;
		border: 1px solid var(--background-modifier-border);
		background-color: var(--background-primary);
		color: var(--text-normal);
		font-size: 12px;
		box-shadow: none;
		cursor: pointer;
	}

	.lumina-vs-act-select:hover {
		border-color: var(--background-modifier-border-hover);
		background-color: var(--background-modifier-hover);
	}

	.lumina-vs-pending-list {
		display: flex;
		flex-direction: column;
		gap: 8px;
	}

	.lumina-vs-pending-item {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 10px;
		flex-wrap: wrap;
		padding: 10px;
		border-radius: 8px;
		background: var(--background-secondary);
		border: 1px solid var(--background-modifier-border);
	}

	.lumina-vs-pending-item__meta {
		min-width: 0;
		flex: 1 1 180px;
	}

	.lumina-vs-pending-item__note {
		font-size: 12.5px;
		font-weight: 600;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.lumina-vs-pending-item__audio {
		font-size: 11px;
		color: var(--text-muted);
		font-family: var(--font-monospace);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.lumina-vs-pending-item__actions {
		display: inline-flex;
		align-items: center;
		gap: 6px;
	}

	@keyframes lumina-vs-ws-spin {
		to { transform: rotate(360deg); }
	}

	/* 모바일 힌트 배너 버튼 터치 타겟 보정 */
	:global(body.is-mobile) button.lumina-vs-hint-btn {
		min-height: 32px;
		height: auto;
		padding: 4px 10px;
	}

	:global(body.is-mobile) button.lumina-vs-hint-close {
		width: 32px;
		height: 32px;
		min-width: 32px;
		min-height: 32px;
	}
</style>

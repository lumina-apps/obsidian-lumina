<script lang="ts">
	import { Platform } from "obsidian";
	import { onDestroy } from "svelte";
	import {
		FREE_MAX_VOICE_DURATION_SEC,
		hasProFeature,
	} from "../../../core/store/entitlementStore";
	import { voiceStore } from "../../../core/store/voiceStore";
	import { tStore } from "../../../shared/locales/index";
	import type { VoiceTemplateId } from "../../../shared/types/voice.types";
	import { icon } from "../../../shared/utils/iconAction";
	import { useAutoScroll } from "../../../shared/utils/useAutoScroll.svelte.ts";
	import { formatTimestamp } from "../llm/voicePrompts";
	import type { VoiceNoteManager } from "../voiceManager";
	import {
		getVoiceTemplateOptions,
		isFreeVoiceTemplate,
		resolveEffectiveVoiceTemplate,
	} from "../voicePreferences";

	let { manager }: { manager: VoiceNoteManager } = $props();

	let captionsBoxEl = $state<HTMLDivElement | null>(null);
	let isCollapsed = $state(false);
	const captionsAutoScroll = useAutoScroll(() => captionsBoxEl, { bottomThreshold: 24 });
	let wasCaptionsVisible = false;

	const state = $derived($voiceStore);
	const showCaptions = $derived(state.captionsEnabled);
	const isProVoice = hasProFeature("voice-note");
	const isMobile = Platform.isMobile;
	const isRecordingOrPaused = $derived(
		state.status === "recording" || state.status === "paused",
	);
	const isProcessing = $derived(
		state.status === "transcribing" || state.status === "processing",
	);
	const showUnsavedDraftBanner = $derived(
		state.status === "review" && state.draft !== null,
	);
	const showRecoveryBanner = $derived(
		state.status === "idle" && state.hasRecoverableSession,
	);
	const readyPendingCount = $derived(
		state.pendingItems.filter((item) => item.status === "ready").length,
	);
	const waitingPendingCount = $derived(
		state.pendingItems.filter((item) => item.status === "waiting-audio").length,
	);
	const showPendingBanner = $derived(
		!isMobile &&
			state.status === "idle" &&
			!showRecoveryBanner &&
			!state.pendingBannerDismissed &&
			state.pendingItems.length > 0,
	);
	const isVisible = $derived(
		!state.isStudioVisible &&
			(isRecordingOrPaused ||
				isProcessing ||
				state.status === "error" ||
				showUnsavedDraftBanner ||
				showRecoveryBanner ||
				showPendingBanner),
	);
	const freeRemainingSec = $derived(Math.max(0, FREE_MAX_VOICE_DURATION_SEC - state.elapsedSec));
	const isFreeLimitWarning = $derived(
		!$isProVoice &&
			!state.isDeferredCapture &&
			!state.freeLimitExceeded &&
			state.elapsedSec >= FREE_MAX_VOICE_DURATION_SEC - 30 &&
			state.elapsedSec < FREE_MAX_VOICE_DURATION_SEC,
	);
	const isFreeLimitExtended = $derived(
		!$isProVoice && !state.isDeferredCapture && state.freeLimitExceeded,
	);
	const templateOptions = $derived(
		getVoiceTemplateOptions($isProVoice, {
			labelStyle: "short",
			translate: $tStore,
		}),
	);

	// 10개 파형 막대의 시각적 가중치 곡선
	const barWeights = [0.4, 0.65, 0.9, 1.0, 0.8, 0.95, 0.7, 0.85, 0.55, 0.45];

	// 녹음/일시정지 상태를 벗어나면(오류/복구/처리 중) 접힘 상태를 자동 해제합니다.
	$effect(() => {
		if (!isRecordingOrPaused && isCollapsed) {
			isCollapsed = false;
		}
	});

	// 실시간 자막이 추가될 때 사용자가 위로 올리지 않았다면 맨 아래로 유지합니다.
	$effect(() => {
		const visible = showCaptions && isRecordingOrPaused;
		const segCount = state.liveSegments.length;
		const lastTextLen = segCount > 0 ? state.liveSegments[segCount - 1].text.length : 0;
		if ((visible && !wasCaptionsVisible) || segCount === 0) {
			captionsAutoScroll.resetUserScrolledUp();
		}
		wasCaptionsVisible = visible;
		if (visible && captionsBoxEl && (segCount > 0 || lastTextLen > 0)) {
			void captionsAutoScroll.scrollToBottomIfPinned("instant");
		}
	});

	onDestroy(() => {
		captionsAutoScroll.destroy();
	});

	function handleTemplateChange(ev: Event): void {
		const target = ev.currentTarget as HTMLSelectElement;
		const nextTpl = target.value as VoiceTemplateId;
		if (!$isProVoice && !isFreeVoiceTemplate(nextTpl)) {
			target.value = resolveEffectiveVoiceTemplate(state.templateId, false);
		}
		manager.setTemplateId(nextTpl);
	}
</script>

{#if isVisible}
	<div
		class="lumina-voice-pill-wrap"
		class:is-mobile={isMobile}
		role="region"
		aria-label={$tStore("voiceNote.recorder.title")}
	>
		{#if showUnsavedDraftBanner}
			<div class="lumina-voice-pill lumina-voice-pill--recovery">
				<span class="lumina-voice-icon" use:icon={"lumina-voice-note"}></span>
				<span class="lumina-voice-status-text">
					{$tStore("voiceNote.studio.unsavedDraftFloatingPrompt")}
				</span>
				<div class="lumina-voice-actions">
					<button
						type="button"
						class="lumina-voice-btn lumina-voice-btn--primary"
						data-voice-action="return-to-studio"
						onclick={() => void manager.openStudioView()}
					>
						{$tStore("voiceNote.studio.returnToStudioBtn")}
					</button>
				</div>
			</div>
		{:else if showRecoveryBanner}
			<div class="lumina-voice-pill lumina-voice-pill--recovery">
				<span class="lumina-voice-icon" use:icon={"lumina-voice-note"}></span>
				<span class="lumina-voice-status-text">{$tStore("voiceNote.recorder.recoverPrompt")}</span>
				<div class="lumina-voice-actions">
					<button
						type="button"
						class="lumina-voice-btn lumina-voice-btn--primary"
						onclick={() => void manager.recoverUnfinishedSession()}
					>
						{$tStore("voiceNote.recorder.recoverBtn")}
					</button>
					<button
						type="button"
						class="lumina-voice-btn"
						onclick={() => void manager.saveUnfinishedSessionOnly()}
					>
						{$tStore("voiceNote.recorder.saveAudioOnlyBtn")}
					</button>
					<button
						type="button"
						class="lumina-voice-btn"
						onclick={() => void manager.discardUnfinishedSession()}
					>
						{$tStore("voiceNote.recorder.discardRecoverBtn")}
					</button>
				</div>
			</div>
		{:else if showPendingBanner}
			<div class="lumina-voice-pill lumina-voice-pill--recovery">
				<span class="lumina-voice-icon" use:icon={"lumina-voice-note"}></span>
				<span class="lumina-voice-status-text">
					{#if readyPendingCount > 0}
						{$tStore("voiceNote.deferred.bannerReady", { count: readyPendingCount })}
					{:else}
						{$tStore("voiceNote.deferred.bannerWaitingAudio", { count: waitingPendingCount })}
					{/if}
				</span>
				<div class="lumina-voice-actions">
					{#if readyPendingCount > 0}
						<button
							type="button"
							class="lumina-voice-btn lumina-voice-btn--primary"
							onclick={() => void manager.processAllPendingItems()}
						>
							{$tStore("voiceNote.deferred.convertAllBtn")}
						</button>
					{/if}
					<button
						type="button"
						class="lumina-voice-btn"
						onclick={() => manager.dismissPendingBanner()}
					>
						{$tStore("voiceNote.deferred.laterBtn")}
					</button>
				</div>
			</div>
		{:else if state.status === "error"}
			<div class="lumina-voice-pill lumina-voice-pill--error" role="alert">
				<span class="lumina-voice-icon lumina-voice-icon--error" use:icon={"alert-circle"}></span>
				<span class="lumina-voice-error-text" title={state.errorMessage ?? ""}>{state.errorMessage}</span>
				<div class="lumina-voice-actions">
					{#if state.hasRecoverableSession && state.draft === null && state.reviewResult === null}
						<button
							type="button"
							class="lumina-voice-btn lumina-voice-btn--primary"
							onclick={() =>
								void manager.recoverUnfinishedSession({ sessionMode: state.sessionMode })}
						>
							{$tStore("common.retry")}
						</button>
						<button
							type="button"
							class="lumina-voice-btn"
							onclick={() =>
								void manager.saveUnfinishedSessionOnly({ sessionMode: state.sessionMode })}
						>
							{$tStore("voiceNote.recorder.saveAudioOnlyBtn")}
						</button>
					{/if}
					<button
						type="button"
						class="lumina-voice-btn"
						onclick={() => manager.dismissError()}
					>
						{$tStore("common.close")}
					</button>
				</div>
			</div>
		{:else if isProcessing}
			<div class="lumina-voice-pill lumina-voice-pill--processing">
				<span class="lumina-voice-spinner" aria-hidden="true"></span>
				<span class="lumina-voice-status-text">
					{state.progressDetail || $tStore("voiceNote.progress.stepTranscribing")}
				</span>
				<button
					type="button"
					class="lumina-voice-btn lumina-voice-btn--icon"
					data-voice-action="open-studio"
					onclick={() => void manager.openStudioView()}
					title={$tStore("voiceNote.studio.openStudioTooltip")}
					aria-label={$tStore("voiceNote.studio.openStudioTooltip")}
				>
					<span use:icon={"external-link"}></span>
				</button>
				<button
					type="button"
					class="lumina-voice-btn"
					onclick={() => manager.cancelRecording()}
					title={$tStore("common.cancel")}
				>
					{$tStore("common.cancel")}
				</button>
			</div>
		{:else if isRecordingOrPaused}
			{#if isCollapsed}
				<div class="lumina-voice-pill lumina-voice-pill--collapsed">
					<div class="lumina-voice-left">
						<span
							class="lumina-voice-dot"
							class:is-paused={state.status === "paused"}
							aria-label={state.status === "paused"
								? $tStore("voiceNote.recorder.paused")
								: $tStore("voiceNote.recorder.recording")}
						></span>

						<span
							class="lumina-voice-timer"
							class:is-warning={isFreeLimitWarning}
							class:is-over-limit={isFreeLimitExtended}
						>
							{#if isFreeLimitExtended}
								{formatTimestamp(state.elapsedSec)}
							{:else}
								{formatTimestamp(state.elapsedSec)}{#if !$isProVoice && !state.isDeferredCapture} / {formatTimestamp(FREE_MAX_VOICE_DURATION_SEC)}{/if}
							{/if}
						</span>
					</div>

					<div class="lumina-voice-controls">
						{#if state.status === "recording"}
							<button
								type="button"
								class="lumina-voice-btn lumina-voice-btn--icon"
								data-voice-action="pause"
								onclick={() => manager.pauseRecording()}
								title={$tStore("common.pause")}
								aria-label={$tStore("common.pause")}
							>
								<span use:icon={"pause"}></span>
							</button>
						{:else if !state.recordingInterrupted}
							<button
								type="button"
								class="lumina-voice-btn lumina-voice-btn--icon"
								data-voice-action="resume"
								onclick={() => manager.resumeRecording()}
								title={$tStore("common.resume")}
								aria-label={$tStore("common.resume")}
							>
								<span use:icon={"play"}></span>
							</button>
						{/if}

						<button
							type="button"
							class="lumina-voice-btn lumina-voice-btn--primary"
							onclick={() => void manager.stopAndProcess()}
						>
							{state.isDeferredCapture
								? $tStore("common.save")
								: $tStore("common.done")}
						</button>

						<button
							type="button"
							class="lumina-voice-btn lumina-voice-btn--icon"
							data-voice-action="expand"
							onclick={() => (isCollapsed = false)}
							title={$tStore("common.expand")}
							aria-label={$tStore("common.expand")}
						>
							<span use:icon={"chevron-up"}></span>
						</button>
					</div>
				</div>
			{:else}
			{#if showCaptions}
				<div
					class="lumina-voice-captions"
					bind:this={captionsBoxEl}
					onscroll={captionsAutoScroll.handleScroll}
				>
					{#if state.liveSttError}
						<div class="lumina-voice-captions-error" role="alert">
							<span class="lumina-voice-icon lumina-voice-icon--error" use:icon={"alert-triangle"} aria-hidden="true"></span>
							<span>{$tStore("voiceNote.recorder.liveSttErrorBanner", { error: state.liveSttError })}</span>
						</div>
					{/if}
					{#if state.liveSegments.length === 0}
						{#if !state.liveSttError}
							<div class="lumina-voice-captions-empty">
								{$tStore("voiceNote.recorder.noCaptionsYet")}
							</div>
						{/if}
					{:else}
						{#each state.liveSegments as seg, idx (idx)}
							<div class="lumina-voice-caption-line">
								<span class="lumina-voice-caption-ts">[{formatTimestamp(seg.startSec)}]</span>
								<span>{seg.text}</span>
							</div>
						{/each}
					{/if}
				</div>
			{/if}

			<div class="lumina-voice-pill">
				<div class="lumina-voice-left">
					<span
						class="lumina-voice-dot"
						class:is-paused={state.status === "paused"}
						aria-label={state.status === "paused"
							? $tStore("voiceNote.recorder.paused")
							: $tStore("voiceNote.recorder.recording")}
					></span>

					<div class="lumina-voice-waveform" aria-hidden="true">
						{#each barWeights as weight, i (i)}
							{@const pct =
								state.status === "recording"
									? Math.max(18, Math.min(100, Math.round(18 + state.audioLevel * weight * 82)))
									: 18}
							<span class="lumina-voice-bar" style="height: {pct}%"></span>
						{/each}
					</div>

					<span
						class="lumina-voice-timer"
						class:is-warning={isFreeLimitWarning}
						class:is-over-limit={isFreeLimitExtended}
					>
						{#if isFreeLimitExtended}
							{formatTimestamp(state.elapsedSec)}
						{:else}
							{formatTimestamp(state.elapsedSec)}{#if !$isProVoice && !state.isDeferredCapture} / {formatTimestamp(FREE_MAX_VOICE_DURATION_SEC)}{/if}
						{/if}
					</span>
				</div>

				<div class="lumina-voice-controls">
					<select
						class="dropdown lumina-voice-select"
						value={resolveEffectiveVoiceTemplate(state.templateId, $isProVoice)}
						onchange={handleTemplateChange}
						aria-label={$tStore("voiceNote.settings.defaultTemplate.name")}
					>
						{#each templateOptions as opt (opt.id)}
							<option value={opt.id}>{opt.dropdownLabel}</option>
						{/each}
					</select>

					{#if !state.isDeferredCapture}
						<button
							type="button"
							class="lumina-voice-btn"
							class:is-active={showCaptions}
							onclick={() => {
								manager.setCaptionsEnabled(!showCaptions);
							}}
						>
							{$tStore("voiceNote.recorder.captionsToggle")}
						</button>
					{/if}

					<button
						type="button"
						class="lumina-voice-btn lumina-voice-btn--icon"
						data-voice-action="open-studio"
						onclick={() => void manager.openStudioView()}
						title={$tStore("voiceNote.studio.openStudioTooltip")}
						aria-label={$tStore("voiceNote.studio.openStudioTooltip")}
					>
						<span use:icon={"external-link"}></span>
					</button>

					{#if state.status === "recording"}
						<button
							type="button"
							class="lumina-voice-btn lumina-voice-btn--icon"
							data-voice-action="pause"
							onclick={() => manager.pauseRecording()}
							title={$tStore("common.pause")}
							aria-label={$tStore("common.pause")}
						>
							<span use:icon={"pause"}></span>
						</button>
					{:else if !state.recordingInterrupted}
						<button
							type="button"
							class="lumina-voice-btn lumina-voice-btn--icon"
							data-voice-action="resume"
							onclick={() => manager.resumeRecording()}
							title={$tStore("common.resume")}
							aria-label={$tStore("common.resume")}
						>
							<span use:icon={"play"}></span>
						</button>
					{/if}

					<button
						type="button"
						class="lumina-voice-btn lumina-voice-btn--primary"
						onclick={() => void manager.stopAndProcess()}
					>
						{state.isDeferredCapture
							? $tStore("common.save")
							: $tStore("common.done")}
					</button>

					<button
						type="button"
						class="lumina-voice-btn lumina-voice-btn--icon"
						data-voice-action="collapse"
						onclick={() => (isCollapsed = true)}
						title={$tStore("common.collapse")}
						aria-label={$tStore("common.collapse")}
					>
						<span use:icon={"chevron-down"}></span>
					</button>

					<button
						type="button"
						class="lumina-voice-btn lumina-voice-btn--icon"
						data-voice-action="cancel"
						onclick={() => manager.cancelRecording()}
						title={$tStore("common.cancel")}
						aria-label={$tStore("common.cancel")}
					>
						<span use:icon={"x"}></span>
					</button>
				</div>
			</div>

			{#if state.status === "paused" && state.recordingInterrupted}
				<div class="lumina-voice-limit-banner is-warning" role="alert">
					{$tStore("voiceNote.recorder.interruptedBanner")}
				</div>
			{/if}

			{#if state.liveSttError && !showCaptions}
				<div class="lumina-voice-limit-banner is-error" role="alert">
					{$tStore("voiceNote.recorder.liveSttErrorBanner", { error: state.liveSttError })}
				</div>
			{/if}

			{#if isFreeLimitWarning}
				<div class="lumina-voice-limit-banner is-warning">
					{$tStore("voiceNote.recorder.freeLimitWarningBadge", { sec: freeRemainingSec })}
				</div>
			{:else if isFreeLimitExtended}
				<div class="lumina-voice-limit-banner is-over-limit">
					{$tStore("voiceNote.recorder.freeLimitExtendedBadge")}
				</div>
			{/if}

			{#if isMobile}
				<div class="lumina-voice-mobile-hint">
					{state.isDeferredCapture
						? $tStore("voiceNote.deferred.mobileDeferredHint")
						: $tStore("voiceNote.recorder.mobileScreenHint")}
				</div>
			{/if}
			{/if}
		{/if}
	</div>
{/if}

<style>
	.lumina-voice-pill-wrap {
		position: fixed;
		bottom: 24px;
		left: 50%;
		transform: translateX(-50%);
		z-index: calc(var(--layer-modal, 50) - 5);
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 8px;
		pointer-events: none;
		max-width: calc(100vw - 24px);
	}

	.lumina-voice-pill-wrap.is-mobile {
		bottom: calc(64px + env(safe-area-inset-bottom, 0px));
		max-width: min(680px, calc(100vw - 32px));
	}

	:global(.lumina-voice-overlay-root.is-keyboard-open) .lumina-voice-pill-wrap.is-mobile {
		bottom: calc(12px + var(--lumina-voice-keyboard-offset, 0px));
	}

	:global(.lumina-voice-overlay-root.is-keyboard-open) .lumina-voice-captions {
		max-height: min(96px, 18vh);
	}

	.lumina-voice-pill--collapsed,
	.is-mobile .lumina-voice-pill--collapsed {
		flex-wrap: nowrap;
		gap: 8px;
	}

	.lumina-voice-pill.lumina-voice-pill--collapsed .lumina-voice-controls,
	.is-mobile .lumina-voice-pill.lumina-voice-pill--collapsed .lumina-voice-controls {
		flex-wrap: nowrap;
		width: auto;
	}

	.lumina-voice-pill {
		pointer-events: auto;
		display: flex;
		align-items: center;
		gap: 10px;
		padding: 8px 12px;
		border-radius: 999px;
		background: var(--background-primary);
		border: 1px solid var(--background-modifier-border);
		box-shadow: var(--shadow-s, 0 8px 24px rgba(0, 0, 0, 0.2));
		color: var(--text-normal);
		font-size: var(--font-ui-small, 13px);
		flex-wrap: wrap;
	}

	/* 좁은 화면(스마트폰 <= 600px)에서만 화면 전체 폭 확장 및 컨트롤 2행 배치 */
	@media (max-width: 600px) {
		.lumina-voice-pill-wrap.is-mobile {
			left: 12px;
			right: 12px;
			transform: none;
			max-width: none;
		}

		.is-mobile .lumina-voice-pill {
			width: 100%;
			justify-content: space-between;
			border-radius: 14px;
			padding: 10px 12px;
		}
	}

	.lumina-voice-left {
		display: flex;
		align-items: center;
		gap: 8px;
	}

	.lumina-voice-dot {
		width: 9px;
		height: 9px;
		border-radius: 50%;
		background: var(--text-error, #e05252);
		animation: lumina-voice-pulse 1.3s ease-in-out infinite;
		flex-shrink: 0;
	}

	.lumina-voice-dot.is-paused {
		background: var(--text-muted);
		animation: none;
	}

	.lumina-voice-waveform {
		display: flex;
		align-items: center;
		gap: 2px;
		height: 18px;
	}

	.lumina-voice-bar {
		width: 2.5px;
		border-radius: 2px;
		background: var(--interactive-accent);
		transition: height 75ms linear;
	}

	.lumina-voice-timer {
		font-variant-numeric: tabular-nums;
		font-weight: 600;
		min-width: 42px;
		white-space: nowrap;
	}

	.lumina-voice-timer.is-warning {
		color: var(--text-warning, #d97706);
	}

	.lumina-voice-timer.is-over-limit {
		color: var(--text-accent);
	}

	.lumina-voice-limit-banner {
		pointer-events: auto;
		font-size: var(--font-ui-smaller, 11.5px);
		font-weight: 500;
		padding: 3px 10px;
		border-radius: 999px;
		background: var(--background-secondary);
		border: 1px solid var(--background-modifier-border);
		color: var(--text-normal);
		text-align: center;
	}

	.lumina-voice-limit-banner.is-warning {
		border-color: var(--text-warning, #d97706);
		color: var(--text-warning, #d97706);
	}

	.lumina-voice-limit-banner.is-over-limit {
		border-color: var(--interactive-accent);
		color: var(--text-accent);
	}

	.lumina-voice-limit-banner.is-error {
		border-color: var(--text-error);
		color: var(--text-error);
		max-width: min(460px, 92vw);
	}

	.lumina-voice-controls,
	.lumina-voice-actions {
		display: flex;
		align-items: center;
		gap: 6px;
	}

	.lumina-voice-select {
		height: 28px;
		padding-inline: 10px 28px;
		border-radius: 6px;
		border: 1px solid var(--background-modifier-border);
		background-color: var(--background-secondary);
		color: var(--text-normal);
		box-shadow: none;
		cursor: pointer;
		font-size: var(--font-ui-smaller, 12px);
	}

	.lumina-voice-btn {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		gap: 4px;
		height: 28px;
		padding: 0 10px;
		border-radius: 6px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-secondary);
		color: var(--text-normal);
		font-size: var(--font-ui-smaller, 12px);
		cursor: pointer;
	}

	.lumina-voice-btn:hover {
		background: var(--background-modifier-hover);
	}

	.lumina-voice-btn.is-active {
		border-color: var(--interactive-accent);
		color: var(--interactive-accent);
	}

	.lumina-voice-btn--primary {
		background: var(--interactive-accent);
		border-color: var(--interactive-accent);
		color: var(--text-on-accent);
		font-weight: 600;
	}

	.lumina-voice-btn--primary:hover {
		background: var(--interactive-accent-hover, var(--interactive-accent));
	}

	.lumina-voice-btn--icon {
		width: 28px;
		padding: 0;
	}

	.is-mobile .lumina-voice-btn,
	.is-mobile .lumina-voice-select {
		min-height: 38px;
	}

	.is-mobile .lumina-voice-btn--icon {
		min-width: 38px;
	}

	/* 좁은 화면(스마트폰 <= 600px)에서만 컨트롤 줄바꿈·우측 정렬 및 상태 메시지 폭 확장 */
	@media (max-width: 600px) {
		.is-mobile .lumina-voice-controls,
		.is-mobile .lumina-voice-actions {
			flex-wrap: wrap;
			width: 100%;
			justify-content: flex-end;
			gap: 8px;
		}

		.is-mobile .lumina-voice-status-text,
		.is-mobile .lumina-voice-error-text {
			flex: 1 1 120px;
			min-width: 0;
			max-width: 100%;
		}
	}

	.lumina-voice-captions {
		pointer-events: auto;
		width: min(460px, 92vw);
		max-height: 150px;
		overflow-y: auto;
		overflow-anchor: none;
		padding: 10px 12px;
		border-radius: 10px;
		background: var(--background-primary);
		border: 1px solid var(--background-modifier-border);
		box-shadow: var(--shadow-s, 0 6px 18px rgba(0, 0, 0, 0.16));
		font-size: var(--font-ui-small, 13px);
		line-height: 1.45;
	}

	.lumina-voice-captions-empty {
		color: var(--text-muted);
		font-style: italic;
	}

	.lumina-voice-captions-error {
		display: flex;
		align-items: flex-start;
		gap: 6px;
		margin-bottom: 6px;
		padding: 6px 8px;
		border-radius: 6px;
		border: 1px solid color-mix(in srgb, var(--text-error) 45%, transparent);
		background: color-mix(in srgb, var(--text-error) 10%, var(--background-secondary));
		color: var(--text-error);
		font-size: var(--font-ui-smaller, 12px);
		line-height: 1.4;
	}

	.lumina-voice-caption-line {
		margin-bottom: 4px;
	}

	.lumina-voice-caption-ts {
		color: var(--text-muted);
		font-size: var(--font-ui-smaller, 11px);
		margin-right: 6px;
		font-variant-numeric: tabular-nums;
	}

	.lumina-voice-spinner {
		width: 14px;
		height: 14px;
		border-radius: 50%;
		border: 2px solid var(--background-modifier-border);
		border-top-color: var(--interactive-accent);
		animation: lumina-voice-spin 0.8s linear infinite;
		flex-shrink: 0;
	}

	.lumina-voice-status-text,
	.lumina-voice-error-text {
		color: var(--text-normal);
		max-width: 300px;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.lumina-voice-error-text {
		color: var(--text-error);
	}

	.lumina-voice-icon {
		display: inline-flex;
		align-items: center;
		color: var(--interactive-accent);
	}

	.lumina-voice-icon--error {
		color: var(--text-error);
	}

	.lumina-voice-mobile-hint {
		font-size: 11px;
		color: var(--text-muted);
		background: var(--background-primary);
		padding: 2px 8px;
		border-radius: 6px;
	}

	@keyframes lumina-voice-pulse {
		0%, 100% {
			opacity: 1;
			transform: scale(1);
		}
		50% {
			opacity: 0.45;
			transform: scale(0.85);
		}
	}

	@keyframes lumina-voice-spin {
		to {
			transform: rotate(360deg);
		}
	}
</style>

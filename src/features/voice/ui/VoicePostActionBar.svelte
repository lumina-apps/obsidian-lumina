<script lang="ts">
	import { Platform } from "obsidian";
	import { hasProFeature } from "../../../core/store/entitlementStore";
	import { voiceStore } from "../../../core/store/voiceStore";
	import { tStore } from "../../../shared/locales/index";
	import type { VoiceTemplateId } from "../../../shared/types/voice.types";
	import { icon } from "../../../shared/utils/iconAction";
	import type { VoiceNoteManager } from "../voiceManager";
	import {
		getVoiceTemplateOptions,
		isFreeVoiceTemplate,
		resolveEffectiveVoiceTemplate,
	} from "../voicePreferences";

	let { manager }: { manager: VoiceNoteManager } = $props();

	const state = $derived($voiceStore);
	const isProVoice = hasProFeature("voice-note");
	const isMobile = Platform.isMobile;
	const isVisible = $derived(
		!state.isStudioVisible && state.status === "review" && state.reviewResult !== null,
	);
	const reviewTargetPath = $derived(state.reviewResult?.targetFilePath ?? null);
	const showTargetNoteChip = $derived(
		Boolean(reviewTargetPath) && !state.isReviewTargetVisible,
	);
	const reviewTargetLabel = $derived(
		reviewTargetPath ? extractNoteDisplayName(reviewTargetPath) : "",
	);
	const templateOptions = $derived(
		getVoiceTemplateOptions($isProVoice, {
			labelStyle: "short",
			translate: $tStore,
		}),
	);

	function extractNoteDisplayName(path: string): string {
		const segments = path.split("/");
		const filename = segments[segments.length - 1] || path;
		return filename.replace(/\.md$/i, "");
	}

	function handleTemplateSelect(ev: Event): void {
		const target = ev.currentTarget as HTMLSelectElement;
		const nextTpl = target.value as VoiceTemplateId;
		if (!$isProVoice && !isFreeVoiceTemplate(nextTpl)) {
			target.value = state.reviewResult
				? resolveEffectiveVoiceTemplate(state.reviewResult.templateId, false)
				: "clean";
		}
		void manager.reprocessWithTemplate(nextTpl);
	}
</script>

{#if isVisible && state.reviewResult}
	<div
		class="lumina-voice-review-wrap"
		class:is-mobile={isMobile}
		role="region"
		aria-label={$tStore("voiceNote.recorder.title")}
	>
		{#if state.stoppedByFreeLimit && !$isProVoice}
			<div class="lumina-voice-limit-hint">
				<span class="lumina-voice-limit-hint__text">
					✦ {$tStore("voiceNote.proLimitReviewHint")}
				</span>
				<div class="lumina-voice-limit-hint__actions">
					<button
						type="button"
						class="lumina-voice-limit-hint__cta"
						onclick={() => manager.openProUpgradeForFreeLimit()}
					>
						{$tStore("voiceNote.proLimitReviewCta")}
					</button>
					<button
						type="button"
						class="lumina-voice-limit-hint__close"
						aria-label={$tStore("common.close")}
						onclick={() => manager.dismissFreeLimitHint()}
					>
						<span use:icon={"x"}></span>
					</button>
				</div>
			</div>
		{:else if !$isProVoice && !state.wikiLinkHintDismissed && (state.reviewResult.potentialWikiLinkCount ?? 0) > 0}
			{@const linkCount = state.reviewResult.potentialWikiLinkCount ?? 0}
			<div class="lumina-voice-limit-hint">
				<span class="lumina-voice-limit-hint__text">
					✦ {$tStore("voiceNote.review.wikiLinkHint", { count: linkCount })}
				</span>
				<div class="lumina-voice-limit-hint__actions">
					<button
						type="button"
						class="lumina-voice-limit-hint__cta"
						onclick={() => manager.openProUpgradeForWikiLinkHint(linkCount)}
					>
						🔒 PRO
					</button>
					<button
						type="button"
						class="lumina-voice-limit-hint__close"
						aria-label={$tStore("common.close")}
						onclick={() => manager.dismissWikiLinkHint()}
					>
						<span use:icon={"x"}></span>
					</button>
				</div>
			</div>
		{/if}
		<div class="lumina-voice-review-bar">
			{#if showTargetNoteChip && reviewTargetPath}
				<button
					type="button"
					class="lumina-voice-rbtn lumina-voice-rbtn--target"
					data-voice-action="open-review-target"
					title={$tStore("voiceNote.review.openTargetTooltip", { path: reviewTargetPath })}
					aria-label={$tStore("voiceNote.review.openTargetTooltip", { path: reviewTargetPath })}
					onclick={() => void manager.openReviewTargetNote()}
				>
					<span class="lumina-voice-target-icon" use:icon={"file-text"}></span>
					<span class="lumina-voice-target-name">{reviewTargetLabel}</span>
				</button>
			{/if}

			<button
				type="button"
				class="lumina-voice-rbtn lumina-voice-rbtn--primary"
				onclick={() => manager.applyReview()}
			>
				<span use:icon={"check"}></span>
				<span>{$tStore("voiceNote.review.applyBtn")}</span>
			</button>

			<label class="lumina-voice-reprocess">
				<span class="lumina-voice-reprocess-label">
					{$tStore("voiceNote.review.reprocessLabel")}
				</span>
				<select
					class="dropdown lumina-voice-rselect"
					value={resolveEffectiveVoiceTemplate(state.reviewResult.templateId, $isProVoice)}
					onchange={handleTemplateSelect}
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
					class="lumina-voice-rbtn"
					onclick={() => void manager.replaceWithRawTranscriptOnly()}
				>
					{$tStore("voiceNote.review.rawOnlyBtn")}
				</button>
			{/if}

			<button
				type="button"
				class="lumina-voice-rbtn lumina-voice-rbtn--danger"
				onclick={() => void manager.undoReview()}
			>
				<span use:icon={"undo-2"}></span>
				<span>{$tStore("voiceNote.review.undoBtn")}</span>
			</button>
		</div>
	</div>
{/if}

<style>
	.lumina-voice-review-wrap {
		position: fixed;
		bottom: 24px;
		left: 50%;
		transform: translateX(-50%);
		z-index: calc(var(--layer-modal, 50) - 5);
		max-width: calc(100vw - 24px);
	}

	.lumina-voice-review-wrap.is-mobile {
		bottom: calc(64px + env(safe-area-inset-bottom, 0px));
		max-width: min(680px, calc(100vw - 32px));
	}

	:global(.lumina-voice-overlay-root.is-keyboard-open) .lumina-voice-review-wrap.is-mobile {
		bottom: calc(12px + var(--lumina-voice-keyboard-offset, 0px));
	}

	.lumina-voice-review-bar {
		display: flex;
		align-items: center;
		gap: 8px;
		padding: 8px 12px;
		border-radius: 12px;
		background: var(--background-primary);
		border: 1px solid var(--background-modifier-border);
		box-shadow: var(--shadow-s, 0 8px 24px rgba(0, 0, 0, 0.2));
		flex-wrap: wrap;
	}

	/* 좁은 화면(스마트폰 <= 600px)에서만 하단 전체 폭으로 확장 */
	@media (max-width: 600px) {
		.lumina-voice-review-wrap.is-mobile {
			left: 12px;
			right: 12px;
			transform: none;
			max-width: none;
		}

		.is-mobile .lumina-voice-review-bar {
			justify-content: space-between;
		}

		.is-mobile .lumina-voice-rbtn--target {
			max-width: 100%;
		}
	}

	.lumina-voice-rbtn {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		height: 30px;
		padding: 0 10px;
		border-radius: 6px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-secondary);
		color: var(--text-normal);
		font-size: var(--font-ui-small, 12px);
		cursor: pointer;
	}

	.lumina-voice-rbtn:hover {
		background: var(--background-modifier-hover);
	}

	.lumina-voice-rbtn--primary {
		background: var(--interactive-accent);
		border-color: var(--interactive-accent);
		color: var(--text-on-accent);
		font-weight: 600;
	}

	.lumina-voice-rbtn--danger:hover {
		color: var(--text-error);
		border-color: var(--text-error);
	}

	.lumina-voice-rbtn--target {
		max-width: 180px;
		border-color: color-mix(in srgb, var(--interactive-accent) 35%, var(--background-modifier-border));
	}

	.lumina-voice-rbtn--target:hover {
		border-color: var(--interactive-accent);
	}

	.lumina-voice-target-icon {
		display: inline-flex;
		align-items: center;
		flex-shrink: 0;
		color: var(--text-accent);
	}

	.lumina-voice-target-name {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.lumina-voice-reprocess {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		font-size: var(--font-ui-smaller, 12px);
		color: var(--text-muted);
	}

	.lumina-voice-rselect {
		height: 30px;
		padding-inline: 10px 28px;
		border-radius: 6px;
		border: 1px solid var(--background-modifier-border);
		background-color: var(--background-secondary);
		color: var(--text-normal);
		font-size: var(--font-ui-smaller, 12px);
		box-shadow: none;
		cursor: pointer;
	}

	.is-mobile .lumina-voice-rbtn,
	.is-mobile .lumina-voice-rselect {
		min-height: 38px;
	}

	.lumina-voice-limit-hint {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		margin-bottom: 6px;
		padding: 6px 10px;
		border-radius: 8px;
		border: 1px solid color-mix(in srgb, var(--interactive-accent) 42%, transparent);
		background: color-mix(in srgb, var(--interactive-accent) 10%, var(--background-primary));
		box-shadow: var(--shadow-s, 0 4px 12px rgba(0, 0, 0, 0.14));
		font-size: var(--font-ui-smaller, 12px);
		line-height: 1.35;
		color: var(--text-normal);
	}

	.lumina-voice-limit-hint__text {
		flex: 1;
		min-width: 0;
	}

	.lumina-voice-limit-hint__actions {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		flex-shrink: 0;
	}

	.lumina-voice-limit-hint__cta {
		height: 26px;
		padding: 0 9px;
		border-radius: 6px;
		border: 1px solid var(--interactive-accent);
		background: var(--interactive-accent);
		color: var(--text-on-accent);
		font-size: 11px;
		font-weight: 600;
		cursor: pointer;
		white-space: nowrap;
	}

	.lumina-voice-limit-hint__close {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 24px;
		height: 24px;
		padding: 0;
		border: none;
		border-radius: 4px;
		background: transparent;
		color: var(--text-muted);
		cursor: pointer;
	}

	.lumina-voice-limit-hint__close:hover {
		color: var(--text-normal);
		background: var(--background-modifier-hover);
	}

	.lumina-voice-limit-hint__close :global(svg) {
		width: 13px;
		height: 13px;
	}

	@media (max-width: 600px) {
		.lumina-voice-limit-hint {
			flex-wrap: wrap;
		}
	}

	/* 모바일 제한 안내 배너 버튼 터치 타겟 보정 */
	:global(body.is-mobile) .lumina-voice-limit-hint__cta {
		min-height: 32px;
		height: auto;
		padding: 4px 10px;
	}

	:global(body.is-mobile) .lumina-voice-limit-hint__close {
		width: 32px;
		height: 32px;
		min-width: 32px;
		min-height: 32px;
	}
</style>

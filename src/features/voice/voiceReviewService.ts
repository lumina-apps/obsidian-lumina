/**
 * voiceReviewService — 음성 노트 생성 직후 검토 바 재정리·원본 교체·확정·되돌리기 서비스
 */

import { Editor, Notice, TFile, normalizePath } from 'obsidian';
import type LuminaPlugin from '../../main';
import { canUseFeature, canUseProFeature } from '../../core/store/entitlementStore';
import { getVoiceState, patchVoiceState } from '../../core/store/voiceStore';
import { t } from '../../shared/locales/helpers';
import type { VoiceTemplateId } from '../../shared/types/voice.types';
import { requestProUpgrade } from '../../shared/utils/proUpgradeModal';
import {
	countPotentialVaultWikiLinks,
	processTranscriptToNote,
} from './llm/voiceNoteProcessor';
import { assembleVoiceNoteMarkdown } from './llm/voicePrompts';
import { replaceInsertedVoiceOutput, undoVoiceReviewOutput } from './voiceNoteWriter';
import {
	getVoicePreferences,
	isFreeVoiceTemplate,
	resolveEffectiveVoicePreferences,
} from './voicePreferences';

/** 검토 바 후처리 작업에 필요한 컨텍스트 */
export interface VoiceReviewContext {
	plugin: LuminaPlugin;
	getTargetEditor: () => Editor | null;
	setAbortController: (ac: AbortController) => void;
	handlePipelineError: (err: unknown) => void;
	unmountOverlayIfIdle: () => void;
}

/**
 * 생성 직후 검토 바에서 다른 템플릿으로 즉시 재정리합니다 (오디오 재전송 없음).
 */
export async function reprocessVoiceReviewWithTemplate(
	ctx: VoiceReviewContext,
	templateId: VoiceTemplateId,
): Promise<void> {
	const state = getVoiceState();
	if (
		state.status === 'recording' ||
		state.status === 'paused' ||
		state.status === 'transcribing' ||
		state.status === 'processing'
	) {
		return;
	}
	const isStudioDraft = state.sessionMode === 'studio-draft' && state.draft !== null;
	const draft = isStudioDraft ? state.draft : null;
	const review = !isStudioDraft ? state.reviewResult : null;
	if ((!draft && !review) || !canUseFeature('voice-note')) return;

	const isProVoice = canUseProFeature('voice-note');
	if (!isProVoice) {
		if (!isFreeVoiceTemplate(templateId)) {
			requestProUpgrade(ctx.plugin.app, {
				focusFeature: 'voice-note',
				reasonMessage: t('voiceNote.proTemplateNotice'),
			});
			return;
		}
		if (templateId === 'verbatim') {
			await replaceVoiceReviewWithRawTranscript(ctx);
			return;
		}
	}

	const prefs = resolveEffectiveVoicePreferences(
		getVoicePreferences(ctx.plugin.settings),
		isProVoice,
	);
	const ac = new AbortController();
	ctx.setAbortController(ac);

	patchVoiceState({
		status: 'processing',
		templateId,
		progressStep: 2,
		progressDetail: t('voiceNote.progress.stepFormatting'),
		errorMessage: null,
	});

	try {
		const targetFile = review?.targetFilePath
			? ctx.plugin.app.vault.getAbstractFileByPath(review.targetFilePath)
			: null;
		const resolvedFile = targetFile instanceof TFile ? targetFile : null;

		const rawTranscript = draft ? draft.rawTranscript : (review?.rawTranscript ?? '');
		const segments = draft ? draft.segments : (review?.segments ?? []);
		const userMemoDiff = draft ? draft.userMemoSnapshot : (review?.userMemoSnapshot ?? '');
		const audioVaultPath = draft ? draft.existingAudioVaultPath : (review?.audioVaultPath ?? null);
		let titleOverride: string | undefined;
		if (draft) {
			if (state.studioSaveMode === 'new-note') {
				titleOverride = state.studioNoteTitle.trim() || undefined;
			} else if (state.studioSaveMode === 'existing-note') {
				const configuredTpl = prefs.customTemplatePath.trim()
					? normalizePath(prefs.customTemplatePath.trim())
					: '';
				const safeLastActive =
					state.lastActiveMarkdownPath &&
					(!configuredTpl || normalizePath(state.lastActiveMarkdownPath) !== configuredTpl)
						? state.lastActiveMarkdownPath
						: null;
				const candidatePath = state.studioTargetNotePath ?? safeLastActive;
				const candidateFile = candidatePath
					? ctx.plugin.app.vault.getAbstractFileByPath(candidatePath)
					: null;
				if (candidateFile instanceof TFile) {
					titleOverride = candidateFile.basename;
				}
			}
		}
		const deferAudioEmbed = Boolean(
			draft && !audioVaultPath && draft.pendingAudioBlob && prefs.audioStorageMode === 'vault',
		);

		const output = await processTranscriptToNote({
			plugin: ctx.plugin,
			prefs,
			templateId,
			rawTranscript,
			segments,
			targetFile: resolvedFile,
			userMemoDiff,
			audioVaultPath,
			allowFrontmatter: draft ? true : Boolean(review?.createdNewFile),
			titleOverride,
			deferAudioEmbed,
			signal: ac.signal,
			onStage: (step) => {
				patchVoiceState({
					progressStep: step,
					progressDetail:
						step === 2
							? t('voiceNote.progress.stepLinking')
							: t('voiceNote.progress.stepFormatting'),
				});
			},
		});

		const finalTemplateId = output.effectiveTemplateId ?? templateId;
		const potentialWikiLinkCount = !isProVoice
			? countPotentialVaultWikiLinks(ctx.plugin.app, resolvedFile, output.formattedBody)
			: 0;

		if (draft) {
			patchVoiceState({
				status: 'review',
				templateId: finalTemplateId,
				draft: {
					...draft,
					templateId: finalTemplateId,
					formattedBody: output.formattedBody,
					frontmatter: output.frontmatter ?? null,
					suppressAudioEmbed: output.suppressAudioEmbed,
					suppressRawTranscript: output.suppressRawTranscript,
					potentialWikiLinkCount,
				},
				progressStep: 0,
				progressDetail: '',
			});
			new Notice(t('voiceNote.review.reformattedNotice'));
			return;
		}

		if (!review) return;

		const nextMarkdown = assembleVoiceNoteMarkdown({
			formattedBody: output.formattedBody,
			segments: review.segments,
			rawTranscript: review.rawTranscript,
			audioVaultPath: review.audioVaultPath,
			includeRawTranscript: prefs.includeRawTranscript,
			frontmatter: output.frontmatter,
			suppressAudioEmbed: output.suppressAudioEmbed,
			suppressRawTranscript: output.suppressRawTranscript,
		});

		const nextRange = await replaceInsertedVoiceOutput(
			ctx.plugin.app,
			ctx.getTargetEditor(),
			review,
			nextMarkdown,
		);
		patchVoiceState({
			status: 'review',
			templateId: finalTemplateId,
			reviewResult: {
				...review,
				templateId: finalTemplateId,
				formattedMarkdown: nextMarkdown,
				insertedRange: nextRange ?? review.insertedRange,
				potentialWikiLinkCount,
			},
		});
		new Notice(t('voiceNote.review.reformattedNotice'));
	} catch (err: unknown) {
		ctx.handlePipelineError(err);
	}
}

/**
 * 현재 검토 결과를 최종 확정하고 후처리 바를 닫습니다.
 */
export function applyVoiceReview(unmountOverlayIfIdle: () => void): void {
	patchVoiceState({
		status: 'idle',
		reviewResult: null,
		isReviewTargetVisible: true,
		quickInsertTargetPath: null,
		quickInsertOutputTarget: 'auto',
		stoppedByFreeLimit: false,
		wikiLinkHintDismissed: false,
	});
	new Notice(t('voiceNote.review.appliedNotice'));
	unmountOverlayIfIdle();
}

/**
 * AI 요약 없이 원본 전사 텍스트만 남기도록 교체합니다.
 */
export async function replaceVoiceReviewWithRawTranscript(
	ctx: VoiceReviewContext,
): Promise<void> {
	const state = getVoiceState();
	if (state.sessionMode === 'studio-draft' && state.draft) {
		const isProVoice = canUseProFeature('voice-note');
		const potentialWikiLinkCount = !isProVoice
			? countPotentialVaultWikiLinks(ctx.plugin.app, null, state.draft.rawTranscript)
			: 0;
		patchVoiceState({
			status: 'review',
			templateId: 'verbatim',
			errorMessage: null,
			draft: {
				...state.draft,
				templateId: 'verbatim',
				formattedBody: state.draft.rawTranscript,
				frontmatter: null,
				suppressAudioEmbed: false,
				suppressRawTranscript: true,
				potentialWikiLinkCount,
			},
		});
		return;
	}

	const review = state.reviewResult;
	if (!review) return;
	const rawMarkdown = assembleVoiceNoteMarkdown({
		formattedBody: review.rawTranscript,
		segments: review.segments,
		rawTranscript: review.rawTranscript,
		audioVaultPath: review.audioVaultPath,
		includeRawTranscript: false,
	});

	const nextRange = await replaceInsertedVoiceOutput(
		ctx.plugin.app,
		ctx.getTargetEditor(),
		review,
		rawMarkdown,
	);
	const isProVoice = canUseProFeature('voice-note');
	const targetFile = review.targetFilePath
		? ctx.plugin.app.vault.getAbstractFileByPath(review.targetFilePath)
		: null;
	const resolvedFile = targetFile instanceof TFile ? targetFile : null;
	const potentialWikiLinkCount = !isProVoice
		? countPotentialVaultWikiLinks(ctx.plugin.app, resolvedFile, review.rawTranscript)
		: 0;

	patchVoiceState({
		status: 'review',
		templateId: 'verbatim',
		errorMessage: null,
		reviewResult: {
			...review,
			templateId: 'verbatim',
			formattedMarkdown: rawMarkdown,
			insertedRange: nextRange ?? review.insertedRange,
			potentialWikiLinkCount,
		},
	});
}

/**
 * 방금 삽입·생성한 음성 노트 결과를 완전히 되돌립니다.
 */
export async function undoVoiceReview(ctx: VoiceReviewContext): Promise<void> {
	const review = getVoiceState().reviewResult;
	if (!review) return;

	await undoVoiceReviewOutput(ctx.plugin.app, ctx.getTargetEditor(), review);

	patchVoiceState({
		status: 'idle',
		reviewResult: null,
		isReviewTargetVisible: true,
		quickInsertTargetPath: null,
		quickInsertOutputTarget: 'auto',
		stoppedByFreeLimit: false,
		wikiLinkHintDismissed: false,
	});
	new Notice(t('voiceNote.review.undoneNotice'));
	ctx.unmountOverlayIfIdle();
}

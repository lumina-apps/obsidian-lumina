/**
 * pendingVoiceProcessor.ts
 *
 * 모바일 지연 저장(오디오 + 대기 마커 블록 기록) 및
 * 데스크톱 동기화 대기 음성 노트 일괄/단건 변환 처리기.
 */

import { Notice, Platform, TFile } from 'obsidian';
import type LuminaPlugin from '../../../main';
import { canUseFeature, canUseProFeature } from '../../../core/store/entitlementStore';
import { getVoiceState, patchVoiceState } from '../../../core/store/voiceStore';
import { debugLogger } from '../../../shared/debugLogger';
import { t } from '../../../shared/locales/helpers';
import type {
	PendingVoiceItem,
	VoiceReviewResult,
	VoiceSessionMode,
	VoiceTemplateId,
} from '../../../shared/types/voice.types';
import { normalizeError } from '../../../shared/utils/errorUtils';
import type { ISttEngine } from '../stt/sttTypes';
import { mimeFromAudioExtension, saveAudioToVault } from '../voiceNoteWriter';
import {
	checkFreeAudioDurationAllowed,
	transcribeAndFormatAudio,
} from '../voicePipelineService';
import { getVoicePreferences, resolveEffectiveVoiceTemplate } from '../voicePreferences';
import {
	buildPendingVoiceBlock,
	generatePendingVoiceId,
	replacePendingVoiceBlock,
} from './pendingVoiceMarker';
import type { PendingVoiceScanner } from './pendingVoiceScanner';

export interface PendingVoiceProcessorContext {
	plugin: LuminaPlugin;
	isDestroyed: () => boolean;
	ensureOverlayMounted: () => void;
	unmountOverlayIfIdle: () => void;
	getPendingScanner: () => PendingVoiceScanner | null;
	getAbortController: () => AbortController | null;
	setAbortController: (ac: AbortController | null) => void;
	getIsProcessingPending: () => boolean;
	setIsProcessingPending: (value: boolean) => void;
	getOrCreateSttEngine: (prefs: ReturnType<typeof getVoicePreferences>) => ISttEngine;
	setReviewTarget: (file: TFile) => void;
	handlePipelineError: (err: unknown) => void;
	writeDeferredBlock: (block: string, sessionMode?: VoiceSessionMode) => Promise<void>;
	/** 미저장 스튜디오 초안을 덮어쓸지 사용자에게 확인하는 선택적 콜백 */
	confirmOverwriteUnsavedDraft?: () => Promise<boolean>;
	/** 매니저 내부 활성 세션 모드를 quick-insert로 초기화하는 선택적 콜백 */
	resetSessionMode?: () => void;
}

/**
 * 미저장 스튜디오 초안이 존재할 때 덮어쓰기 확인을 받고 승인 시 초안 상태를 정리합니다.
 */
async function confirmAndClearUnsavedDraftIfNeeded(
	ctx: PendingVoiceProcessorContext,
): Promise<boolean> {
	const state = getVoiceState();
	if (state.draft === null) {
		return true;
	}
	if (ctx.confirmOverwriteUnsavedDraft) {
		const confirmed = await ctx.confirmOverwriteUnsavedDraft();
		if (!confirmed || ctx.isDestroyed()) {
			return false;
		}
	}
	patchVoiceState({
		draft: null,
		reviewResult: null,
		sessionMode: 'quick-insert',
		stoppedByFreeLimit: false,
		wikiLinkHintDismissed: false,
		errorMessage: null,
	});
	ctx.resetSessionMode?.();
	return true;
}

/**
 * 오디오를 볼트에 저장하거나(또는 기존 볼트 오디오 경로를 재사용해)
 * 노트에 데스크톱 변환 대기 마커 블록을 삽입합니다.
 */
export async function saveDeferredVoiceNote(
	ctx: PendingVoiceProcessorContext,
	params: {
		blob?: Blob;
		filename?: string;
		templateId: VoiceTemplateId;
		audioFolder?: string;
		existingAudioVaultPath?: string | null;
		sessionMode?: VoiceSessionMode;
		/** 기본 저장 완료 안내 대신 표시할 사용자 정의 알림 메시지 */
		noticeMessage?: string;
	},
): Promise<void> {
	let audioVaultPath: string;
	if (params.existingAudioVaultPath) {
		audioVaultPath = params.existingAudioVaultPath;
	} else {
		if (!params.blob || !params.filename) {
			throw new Error('saveDeferredVoiceNote requires blob and filename when existingAudioVaultPath is not provided.');
		}
		audioVaultPath = await saveAudioToVault(
			ctx.plugin.app,
			params.blob,
			params.filename,
			params.audioFolder ?? '',
		);
	}
	const block = buildPendingVoiceBlock({
		id: generatePendingVoiceId(),
		audioVaultPath,
		templateId: params.templateId,
		pendingNoticeText: t('voiceNote.deferred.calloutPending'),
	});
	await ctx.writeDeferredBlock(block, params.sessionMode);
	new Notice(params.noticeMessage ?? t('voiceNote.deferred.savedForDesktopNotice'));
}

/**
 * 단일 대기 음성 항목을 변환해 해당 마크다운 노트의 마커 위치에 제자리 반영합니다.
 */
export async function processPendingVoiceItem(
	ctx: PendingVoiceProcessorContext,
	item: PendingVoiceItem,
	options: { showReviewBar?: boolean; manageLifecycle?: boolean } = {},
): Promise<boolean> {
	if (!canUseFeature('voice-note') || ctx.isDestroyed()) return false;
	const showReviewBar = options.showReviewBar !== false;
	const manageLifecycle = options.manageLifecycle !== false;
	if (manageLifecycle) {
		const { status } = getVoiceState();
		if (
			status === 'recording' ||
			status === 'paused' ||
			status === 'transcribing' ||
			status === 'processing'
		) {
			return false;
		}
	}

	const noteAbs = ctx.plugin.app.vault.getAbstractFileByPath(item.notePath);
	const audioAbs = ctx.plugin.app.vault.getAbstractFileByPath(item.audioPath);
	if (!(noteAbs instanceof TFile) || !(audioAbs instanceof TFile)) {
		return false;
	}

	if (manageLifecycle && !(await confirmAndClearUnsavedDraftIfNeeded(ctx))) {
		return false;
	}

	if (manageLifecycle) {
		ctx.ensureOverlayMounted();
		ctx.setAbortController(new AbortController());
	}

	const prefs = getVoicePreferences(ctx.plugin.settings);
	const signal = ctx.getAbortController()?.signal;
	const effectiveTemplate: VoiceTemplateId = resolveEffectiveVoiceTemplate(
		item.templateId,
		canUseProFeature('voice-note'),
	);

	if (manageLifecycle) {
		patchVoiceState({
			status: 'transcribing',
			audioLevel: 0,
			progressStep: 1,
			progressDetail: t('voiceNote.progress.stepTranscribing'),
		});
	}

	try {
		const binary = await ctx.plugin.app.vault.readBinary(audioAbs);
		const blob = new Blob([binary], { type: mimeFromAudioExtension(audioAbs.extension) });
		const allowed = await checkFreeAudioDurationAllowed(
			ctx.plugin.app,
			blob,
			() => ctx.unmountOverlayIfIdle(),
		);
		if (!allowed) {
			if (manageLifecycle && getVoiceState().status === 'transcribing') {
				patchVoiceState({ status: 'idle', progressStep: 0, progressDetail: '' });
			}
			return false;
		}

		const output = await transcribeAndFormatAudio({
			plugin: ctx.plugin,
			blob,
			filename: audioAbs.name,
			templateId: effectiveTemplate,
			targetFile: noteAbs,
			userMemoDiff: '',
			precomputedSegments: [],
			existingAudioVaultPath: item.audioPath,
			keepAudioInVault: true,
			prefs,
			signal,
			isDestroyed: ctx.isDestroyed,
			getOrCreateSttEngine: ctx.getOrCreateSttEngine,
		});

		if (!output) return false;

		let didReplace = false;
		if (typeof ctx.plugin.app.vault.process === 'function') {
			await ctx.plugin.app.vault.process(noteAbs, (currentContent) => {
				const res = replacePendingVoiceBlock(currentContent, item.id, output.finalMarkdown);
				didReplace = res.replaced;
				return res.updated;
			});
		} else {
			const currentContent = await ctx.plugin.app.vault.read(noteAbs);
			const res = replacePendingVoiceBlock(currentContent, item.id, output.finalMarkdown);
			didReplace = res.replaced;
			if (res.replaced) {
				await ctx.plugin.app.vault.modify(noteAbs, res.updated);
			}
		}

		const scanner = ctx.getPendingScanner();
		if (scanner) {
			const refreshed = await scanner.refreshNow();
			patchVoiceState({ pendingItems: refreshed });
		}

		if (showReviewBar && didReplace) {
			ctx.setReviewTarget(noteAbs);
			const reviewResult: VoiceReviewResult = {
				targetFilePath: noteAbs.path,
				rawTranscript: output.rawTranscript,
				segments: output.segments,
				formattedMarkdown: output.finalMarkdown,
				audioVaultPath: item.audioPath,
				templateId: output.effectiveTemplateId,
				userMemoSnapshot: '',
				createdNewFile: false,
				potentialWikiLinkCount: output.potentialWikiLinkCount ?? 0,
			};
			ctx.resetSessionMode?.();
			patchVoiceState({
				status: 'review',
				sessionMode: 'quick-insert',
				draft: null,
				templateId: output.effectiveTemplateId,
				reviewResult,
				wikiLinkHintDismissed: false,
				progressStep: 0,
				progressDetail: '',
			});
		}

		return didReplace;
	} catch (err: unknown) {
		if (manageLifecycle) {
			ctx.handlePipelineError(err);
		} else if ((err as { name?: string })?.name !== 'AbortError') {
			debugLogger.logError('voice', normalizeError(err, String(err)));
		}
		return false;
	}
}

/**
 * 데스크톱에서 동기화된 모든 준비 완료 대기 음성 노트를 순차 변환합니다.
 */
export async function processAllPendingVoiceItems(
	ctx: PendingVoiceProcessorContext,
): Promise<void> {
	if (!canUseFeature('voice-note') || ctx.isDestroyed()) return;
	if (Platform.isMobile) {
		new Notice(t('voiceNote.deferred.desktopOnlyNotice'));
		return;
	}
	if (ctx.getIsProcessingPending()) return;

	const { status } = getVoiceState();
	if (status === 'recording' || status === 'paused' || status === 'transcribing' || status === 'processing') {
		return;
	}

	const scanner = ctx.getPendingScanner();
	const allItems = scanner ? await scanner.refreshNow() : getVoiceState().pendingItems;
	patchVoiceState({ pendingItems: allItems });

	const readyItems = allItems.filter((item) => item.status === 'ready');
	if (readyItems.length === 0) {
		if (allItems.some((item) => item.status === 'waiting-audio')) {
			new Notice(t('voiceNote.deferred.waitingAudioNotice'));
		} else {
			new Notice(t('voiceNote.deferred.noPendingNotice'));
		}
		return;
	}

	if (!(await confirmAndClearUnsavedDraftIfNeeded(ctx))) {
		return;
	}

	if (readyItems.length === 1) {
		await processPendingVoiceItem(ctx, readyItems[0], {
			showReviewBar: true,
			manageLifecycle: true,
		});
		return;
	}

	ctx.setIsProcessingPending(true);
	ctx.ensureOverlayMounted();
	const ac = new AbortController();
	ctx.setAbortController(ac);

	let successCount = 0;
	try {
		for (let i = 0; i < readyItems.length; i++) {
			if (ctx.isDestroyed() || ac.signal.aborted) break;
			const item = readyItems[i];
			patchVoiceState({
				status: 'transcribing',
				progressStep: 1,
				progressDetail: t('voiceNote.deferred.batchProgress', {
					current: i + 1,
					total: readyItems.length,
				}),
			});
			const ok = await processPendingVoiceItem(ctx, item, {
				showReviewBar: false,
				manageLifecycle: false,
			});
			if (ok) {
				successCount++;
			} else if (ctx.getAbortController()?.signal.aborted) {
				break;
			}
		}

		if (successCount > 0) {
			new Notice(t('voiceNote.deferred.batchCompletedNotice', { count: successCount }));
		}
	} finally {
		ctx.setIsProcessingPending(false);
		if (!ctx.isDestroyed()) {
			const currentStatus = getVoiceState().status;
			if (currentStatus === 'transcribing' || currentStatus === 'processing') {
				patchVoiceState({
					status: 'idle',
					progressStep: 0,
					progressDetail: '',
				});
			}
			const latestScanner = ctx.getPendingScanner();
			if (latestScanner) {
				const refreshed = await latestScanner.refreshNow();
				patchVoiceState({ pendingItems: refreshed });
			}
			ctx.unmountOverlayIfIdle();
		}
	}
}

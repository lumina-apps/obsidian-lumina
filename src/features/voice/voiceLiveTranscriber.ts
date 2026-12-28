/**
 * voiceLiveTranscriber — 실시간 음성 청크 직렬 STT 전사 큐 및 에디터 live-insert 처리기
 */

import { Notice, type Editor, type TFile } from 'obsidian';
import type LuminaPlugin from '../../main';
import { canUseProFeature } from '../../core/store/entitlementStore';
import {
	appendLiveSegment,
	getVoiceState,
	patchVoiceState,
} from '../../core/store/voiceStore';
import { debugLogger } from '../../shared/debugLogger';
import { t } from '../../shared/locales/helpers';
import type { VoiceEditorPosition } from '../../shared/types/voice.types';
import { normalizeError } from '../../shared/utils/errorUtils';
import type { ISttEngine } from './stt/sttTypes';
import { resolveSttLanguageForEngine, type getVoicePreferences } from './voicePreferences';

/** 실시간 청크 전사 실행에 필요한 컨텍스트 */
export interface VoiceLiveTranscribeContext {
	plugin: LuminaPlugin;
	isDestroyed: () => boolean;
	getAbortSignal: () => AbortSignal | undefined;
	getOrCreateSttEngine: (prefs: ReturnType<typeof getVoicePreferences>) => ISttEngine;
	getTargetFile: () => TFile | null;
	getTargetEditor: () => Editor | null;
	getLiveInsertStart: () => VoiceEditorPosition | null;
	getLiveInsertEnd: () => VoiceEditorPosition | null;
	setLiveInsertEnd: (pos: VoiceEditorPosition) => void;
	/** live-insert로 실제 에디터에 삽입된 원문 조각을 누적 기록하는 선택적 콜백 */
	onLiveChunkInserted?: (insertedText: string) => void;
}

/**
 * 시작 위치에 텍스트를 삽입한 직후의 다음 에디터 커서 위치를 계산합니다.
 */
export function computeNextCursorPosition(
	fromPos: VoiceEditorPosition,
	insertedText: string,
): VoiceEditorPosition {
	const lines = insertedText.split('\n');
	if (lines.length === 1) {
		return {
			line: fromPos.line,
			ch: fromPos.ch + lines[0].length,
		};
	}
	return {
		line: fromPos.line + lines.length - 1,
		ch: lines[lines.length - 1].length,
	};
}

/**
 * 실시간 녹음 중 발화 청크를 순서대로 STT 처리하고 자막·에디터 live-insert에 반영하는 직렬 큐
 */
export class VoiceLiveTranscriber {
	private queue: Promise<void> = Promise.resolve();
	private hasNotifiedLiveError = false;

	/** 직렬 큐 및 실시간 오류 알림 상태를 초기 상태로 리셋합니다. */
	reset(): void {
		this.queue = Promise.resolve();
		this.hasNotifiedLiveError = false;
	}

	/** 현재 큐에 대기·진행 중인 모든 실시간 전사 작업 완료를 대기합니다. */
	waitForIdle(): Promise<void> {
		return this.queue;
	}

	/**
	 * 단일 실시간 발화 청크를 직렬 큐에 추가해 STT 전사 및 live-insert를 수행합니다.
	 */
	enqueue(
		wavBlob: Blob,
		offsetSec: number,
		prefs: ReturnType<typeof getVoicePreferences>,
		ctx: VoiceLiveTranscribeContext,
	): void {
		const signal = ctx.getAbortSignal();

		this.queue = this.queue
			.then(async () => {
				if (ctx.isDestroyed() || signal?.aborted) return;
				const engine = ctx.getOrCreateSttEngine(prefs);
				const vocab = canUseProFeature('voice-note') ? prefs.customVocabulary : [];
				const promptHint = [ctx.getTargetFile()?.basename, ...vocab]
					.filter(Boolean)
					.join(', ');
				const res = await engine.transcribe(wavBlob, `live_${Math.floor(offsetSec)}.wav`, {
					language: resolveSttLanguageForEngine(engine.id, prefs),
					promptHint,
					offsetSec,
					signal,
				});
				if (ctx.isDestroyed() || signal?.aborted) return;

				// 실시간 STT 호출이 정상 복구되면 이전 오류 상태를 해제
				this.hasNotifiedLiveError = false;
				if (getVoiceState().liveSttError !== null) {
					patchVoiceState({ liveSttError: null });
				}

				if (!res.text.trim()) return;

				if (res.segments.length > 0) {
					for (const seg of res.segments) {
						appendLiveSegment(seg);
					}
				} else {
					appendLiveSegment({
						startSec: offsetSec,
						endSec: offsetSec,
						text: res.text.trim(),
					});
				}

				const editor = ctx.getTargetEditor();
				const liveEnd = ctx.getLiveInsertEnd();
				if (prefs.recordMode === 'live-insert' && editor && liveEnd) {
					const liveStart = ctx.getLiveInsertStart();
					const prefix =
						liveStart && (liveEnd.line !== liveStart.line || liveEnd.ch !== liveStart.ch)
							? ' '
							: '';
					const insertChunk = `${prefix}${res.text.trim()}`;
					const fromPos = { ...liveEnd };
					editor.replaceRange(insertChunk, fromPos);
					ctx.onLiveChunkInserted?.(insertChunk);
					const nextEnd = computeNextCursorPosition(fromPos, insertChunk);
					ctx.setLiveInsertEnd(nextEnd);
					editor.setCursor(nextEnd);
				}
			})
			.catch((err: unknown) => {
				if ((err as { name?: string })?.name === 'AbortError') return;
				const msg = normalizeError(err).message;
				debugLogger.logWarn('voice', `Live chunk STT skipped: ${msg}`);
				if (ctx.isDestroyed() || signal?.aborted) return;
				patchVoiceState({ liveSttError: msg });
				if (!this.hasNotifiedLiveError) {
					this.hasNotifiedLiveError = true;
					new Notice(t('voiceNote.notices.liveCaptionFailed', { error: msg }), 6000);
				}
			});
	}
}

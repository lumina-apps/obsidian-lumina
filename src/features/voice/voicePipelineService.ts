/**
 * voicePipelineService.ts
 *
 * Voice-to-Note STT + LLM 변환 파이프라인 및 지연/무료 제한 판별 서비스.
 * - 모바일 지연 캡처 여부 판별 (`shouldUseDeferredCapture`)
 * - 무료 사용자 오디오 최대 길이 제한 검사 (`checkFreeAudioDurationAllowed`)
 * - 대용량 분할 → STT 순차 실행 → Pro/무료 분기 LLM 정리 → 마크다운 조립 (`transcribeAndFormatAudio`)
 */

import { Notice, Platform, TFile, type App } from 'obsidian';
import type LuminaPlugin from '../../main';
import {
	canUseProFeature,
	FREE_MAX_VOICE_DURATION_SEC,
} from '../../core/store/entitlementStore';
import { getVoiceState, patchVoiceState } from '../../core/store/voiceStore';
import { t } from '../../shared/locales/helpers';
import type { LLMProviderConfig } from '../../shared/types/settings.types';
import type {
	SttTranscriptionResult,
	TranscriptSegment,
	VoiceTemplateId,
} from '../../shared/types/voice.types';
import { requestProUpgrade } from '../../shared/utils/proUpgradeModal';
import {
	DEFAULT_MAX_API_AUDIO_BYTES,
	isCompressedAudioBlob,
	measureAudioBlobDurationSec,
	MOBILE_DURATION_DECODE_MAX_BYTES,
	splitAudioBlobForApi,
	type AudioSplitChunk,
} from './audio/audioChunker';
import {
	countPotentialVaultWikiLinks,
	processTranscriptToNote,
} from './llm/voiceNoteProcessor';
import { assembleVoiceNoteMarkdown } from './llm/voicePrompts';
import { resolveSttEngine } from './stt/sttResolver';
import type { ISttEngine } from './stt/sttTypes';
import { saveAudioToVault } from './voiceNoteWriter';
import {
	getVoicePreferences,
	resolveEffectiveVoicePreferences,
	resolveEffectiveVoiceTemplate,
	resolveSttLanguageForEngine,
} from './voicePreferences';

/**
 * 모바일 환경에서 즉시 STT 대신 볼트 저장 전용(데스크톱 지연 변환) 모드를 사용할지 판별합니다.
 * - 데스크톱은 항상 false
 * - 모바일에서 'defer-to-desktop' 설정 시 true
 * - 모바일에서 사용 가능한 클라우드 STT 엔진이 없거나 local-whisper 선택 시 true
 */
export function shouldUseDeferredCapture(
	app: App,
	providers: LLMProviderConfig[],
	prefs: ReturnType<typeof getVoicePreferences>,
): boolean {
	if (!Platform.isMobile) return false;
	if (prefs.mobileCaptureMode === 'defer-to-desktop') return true;
	try {
		resolveSttEngine(app, providers, prefs);
		return false;
	} catch {
		return true;
	}
}

function formatDurationMinSec(totalSec: number): string {
	const clamped = Math.max(0, Math.floor(totalSec));
	const mins = Math.floor(clamped / 60);
	const secs = clamped % 60;
	return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

/** 재생 길이 측정 실패 시 압축 오디오(mp3/m4a/webm 등)에 적용하는 무료 허용 용량 상한 (10MB) */
const FREE_FALLBACK_COMPRESSED_MAX_BYTES = 10 * 1024 * 1024;
/** 재생 길이 측정 실패 시 비압축·미상 오디오에 적용하는 무료 허용 용량 상한 (25MB) */
const FREE_FALLBACK_UNCOMPRESSED_MAX_BYTES = MOBILE_DURATION_DECODE_MAX_BYTES;
/** 무료 5분 자동 종료 시 1초 타이머 지터 및 MediaRecorder 종료 지연을 흡수하는 허용 오차 (초) */
export const FREE_VOICE_DURATION_TOLERANCE_SEC = 2;

/**
 * 무료(Freemium) 사용자의 오디오 파일 길이가 허용 상한(`FREE_MAX_VOICE_DURATION_SEC` + 종료 지연 허용 오차) 이내인지 검사합니다.
 * 초과 시 유휴 상태로 복구하고 업그레이드 안내 모달을 표시한 뒤 false를 반환합니다.
 * 길이 측정에 실패(`null`)한 대용량 파일도 용량 기반 상한으로 보수적 차단합니다.
 */
export async function checkFreeAudioDurationAllowed(
	app: App,
	blob: Blob,
	onBlocked: () => void,
	knownDurationSec?: number,
): Promise<boolean> {
	if (canUseProFeature('voice-note')) return true;

	const durationSec =
		knownDurationSec !== undefined && knownDurationSec > 0
			? knownDurationSec
			: await measureAudioBlobDurationSec(blob);

	if (
		durationSec !== null &&
		durationSec > FREE_MAX_VOICE_DURATION_SEC + FREE_VOICE_DURATION_TOLERANCE_SEC
	) {
		const current = getVoiceState();
		if (current.status !== 'review' && current.draft === null && current.reviewResult === null) {
			patchVoiceState({ status: 'idle', progressStep: 0, progressDetail: '' });
			onBlocked();
		}
		requestProUpgrade(app, {
			focusFeature: 'voice-note',
			reasonMessage: t('proUpgrade.contextVoiceFileDuration', {
				duration: formatDurationMinSec(durationSec),
			}),
		});
		return false;
	}

	if (durationSec === null) {
		const fallbackLimitBytes = isCompressedAudioBlob(blob)
			? FREE_FALLBACK_COMPRESSED_MAX_BYTES
			: FREE_FALLBACK_UNCOMPRESSED_MAX_BYTES;
		if (blob.size > fallbackLimitBytes) {
			const current = getVoiceState();
			if (current.status !== 'review' && current.draft === null && current.reviewResult === null) {
				patchVoiceState({ status: 'idle', progressStep: 0, progressDetail: '' });
				onBlocked();
			}
			requestProUpgrade(app, {
				focusFeature: 'voice-note',
				reasonMessage: t('voiceNote.proFileTooLongNotice'),
			});
			return false;
		}
	}

	return true;
}

/**
 * 오디오 Blob(또는 실시간 사전 전사 세그먼트)을 전사하고,
 * Pro/무료 권한에 따라 LLM 노트 정리 또는 순수 받아쓰기 마크다운을 조립해 반환합니다.
 */
export async function transcribeAndFormatAudio(params: {
	plugin: LuminaPlugin;
	blob: Blob;
	filename: string;
	templateId: VoiceTemplateId;
	targetFile: TFile | null;
	userMemoDiff: string;
	precomputedSegments: TranscriptSegment[];
	existingAudioVaultPath: string | null;
	keepAudioInVault?: boolean;
	prefs: ReturnType<typeof getVoicePreferences>;
	signal?: AbortSignal;
	isDestroyed: () => boolean;
	getOrCreateSttEngine: (prefs: ReturnType<typeof getVoicePreferences>) => ISttEngine;
	/** 헤드리스 MCP 호출 등에서 전역 UI 스토어(`voiceStore`) 및 Notice 알림 갱신을 생략할지 여부 */
	silent?: boolean;
	/** STT 전사만 수행하고 오디오 저장·LLM 노트 정리를 건너뛸지 여부 */
	rawTranscriptOnly?: boolean;
	/** 스튜디오 초안 모드 등에서 최종 저장 시점까지 오디오 볼트 저장을 지연할지 여부 */
	deferAudioSave?: boolean;
	/** 프론트매터 생성 허용 여부 강제 지정 (초안 모드에서 true) */
	allowFrontmatterOverride?: boolean;
	/** 스튜디오 초안 모드 등에서 사용할 노트 제목 재정의 */
	titleOverride?: string;
}): Promise<{
	rawTranscript: string;
	segments: TranscriptSegment[];
	finalMarkdown: string;
	formattedBody: string;
	frontmatter: Record<string, unknown> | null;
	suppressAudioEmbed?: boolean;
	suppressRawTranscript?: boolean;
	effectiveTemplateId: VoiceTemplateId;
	audioVaultPath: string | null;
	potentialWikiLinkCount?: number;
} | null> {
	const { plugin, prefs, signal } = params;
	let segments: TranscriptSegment[] = [...params.precomputedSegments];
	let rawTranscript = segments.map((s) => s.text).join(' ').trim();

	if (segments.length === 0) {
		if (params.blob.size === 0) {
			return null;
		}

		const engine = params.getOrCreateSttEngine(prefs);
		const maxApiBytes = engine.maxDirectAudioBytes ?? DEFAULT_MAX_API_AUDIO_BYTES;
		const chunks = await splitAudioBlobForApi(params.blob, params.filename, maxApiBytes);
		if (chunks.length === 0) {
			return null;
		}

		const isProVoice = canUseProFeature('voice-note');
		const vocab = isProVoice ? prefs.customVocabulary : [];
		const promptHint = [params.targetFile?.basename, ...vocab]
			.filter(Boolean)
			.join(', ');

		const pendingChunks: Array<AudioSplitChunk | null> = [...chunks];
		const totalChunks = pendingChunks.length;
		const allResults: SttTranscriptionResult[] = [];
		for (let i = 0; i < totalChunks; i++) {
			if (signal?.aborted || params.isDestroyed()) return null;
			if (totalChunks > 1 && !params.silent) {
				patchVoiceState({
					progressDetail: t('voiceNote.progress.chunkProgress', {
						current: i + 1,
						total: totalChunks,
					}),
				});
			}
			const chunk = pendingChunks[i];
			if (!chunk) continue;
			try {
				const result = await engine.transcribe(chunk.blob, chunk.filename, {
					language: resolveSttLanguageForEngine(engine.id, prefs),
					promptHint,
					offsetSec: chunk.offsetSec,
					signal,
					onProgress: (pct) => {
						if (!params.silent) {
							patchVoiceState({
								progressDetail: t('voiceNote.progress.loadingLocalModel', {
									pct: Math.round(pct * 100),
								}),
							});
						}
					},
				});
				allResults.push(result);
			} finally {
				// 전송 완료된 분할 WAV 청크 참조를 즉시 해제해 메모리 누적 방지
				pendingChunks[i] = null;
			}
		}

		segments = allResults.flatMap((r) => r.segments);
		rawTranscript = allResults
			.map((r) => r.text.trim())
			.filter(Boolean)
			.join('\n')
			.trim();
	}

	if (!rawTranscript.trim()) {
		return null;
	}

	if (params.rawTranscriptOnly) {
		const rawBody = rawTranscript.trim();
		return {
			rawTranscript,
			segments,
			finalMarkdown: rawBody,
			formattedBody: rawBody,
			frontmatter: null,
			effectiveTemplateId: 'verbatim',
			audioVaultPath: params.existingAudioVaultPath,
		};
	}

	// 볼트에 오디오 파일 저장 (옵션 활성 시 또는 지연 처리 보존 모드; 초안 모드에서는 최종 저장 시점까지 지연)
	let audioVaultPath: string | null = params.existingAudioVaultPath;
	if (
		!audioVaultPath &&
		!params.deferAudioSave &&
		(params.keepAudioInVault || prefs.audioStorageMode === 'vault') &&
		params.blob.size > 0
	) {
		audioVaultPath = await saveAudioToVault(
			plugin.app,
			params.blob,
			params.filename,
			prefs.audioFolder,
		);
	}

	const isProVoice = canUseProFeature('voice-note');
	let effectiveTemplateId = resolveEffectiveVoiceTemplate(params.templateId, isProVoice);
	const effectivePrefs = resolveEffectiveVoicePreferences(prefs, isProVoice);
	let finalMarkdown: string;
	let formattedBody: string;
	let frontmatter: Record<string, unknown> | null = null;
	let suppressAudioEmbed: boolean | undefined;
	let suppressRawTranscript: boolean | undefined;
	let potentialWikiLinkCount = 0;

	if (isProVoice || effectiveTemplateId !== 'verbatim') {
		if (!params.silent) {
			patchVoiceState({
				status: 'processing',
				progressStep: 2,
				progressDetail: isProVoice
					? t('voiceNote.progress.stepLinking')
					: t('voiceNote.progress.stepFormatting'),
			});
		}

		const deferAudioEmbed = Boolean(
			params.deferAudioSave && !audioVaultPath && prefs.audioStorageMode === 'vault',
		);

		const llmOutput = await processTranscriptToNote({
			plugin,
			prefs: effectivePrefs,
			templateId: effectiveTemplateId,
			rawTranscript,
			segments,
			targetFile: params.targetFile,
			userMemoDiff: params.userMemoDiff,
			audioVaultPath,
			allowFrontmatter: params.allowFrontmatterOverride ?? (params.targetFile === null),
			titleOverride: params.titleOverride,
			deferAudioEmbed,
			signal,
			onStage: (step) => {
				if (!params.silent) {
					patchVoiceState({
						progressStep: step,
						progressDetail:
							step === 2
								? t('voiceNote.progress.stepLinking')
								: t('voiceNote.progress.stepFormatting'),
					});
				}
			},
		});

		if (llmOutput.effectiveTemplateId) {
			effectiveTemplateId = llmOutput.effectiveTemplateId;
		}

		if (!llmOutput.usedLlm && !params.silent) {
			new Notice(t('voiceNote.notices.noLlmAvailable'));
		}

		if (!isProVoice) {
			potentialWikiLinkCount = countPotentialVaultWikiLinks(
				plugin.app,
				params.targetFile,
				llmOutput.formattedBody,
			);
		}

		formattedBody = llmOutput.formattedBody;
		frontmatter = llmOutput.frontmatter ?? null;
		suppressAudioEmbed = llmOutput.suppressAudioEmbed;
		suppressRawTranscript = llmOutput.suppressRawTranscript;

		finalMarkdown = assembleVoiceNoteMarkdown({
			formattedBody,
			segments,
			rawTranscript,
			audioVaultPath,
			includeRawTranscript: prefs.includeRawTranscript,
			frontmatter,
			suppressAudioEmbed,
			suppressRawTranscript,
		});
	} else {
		// 무료 + verbatim 모드: LLM 정리·자동 위키링크 없이 순수 STT 받아쓰기만 반영
		// 스튜디오 초안에서 오디오 보관(vault) 예정이고 세그먼트가 있을 때만 타임스탬프 싱크용 원본 콜아웃을 유지
		const willHaveAudioForTimestampSync =
			Boolean(audioVaultPath) ||
			Boolean(
				params.deferAudioSave &&
					prefs.audioStorageMode === 'vault' &&
					params.blob.size > 0,
			);
		suppressRawTranscript = !(willHaveAudioForTimestampSync && segments.length > 0);
		const rawBody = rawTranscript.trim();
		formattedBody = rawBody;
		potentialWikiLinkCount = countPotentialVaultWikiLinks(
			plugin.app,
			params.targetFile,
			rawBody,
		);
		finalMarkdown = assembleVoiceNoteMarkdown({
			formattedBody: rawBody,
			segments,
			rawTranscript,
			audioVaultPath,
			includeRawTranscript:
				Boolean(audioVaultPath) && prefs.includeRawTranscript && segments.length > 0,
		});
	}

	return {
		rawTranscript,
		segments,
		finalMarkdown,
		formattedBody,
		frontmatter,
		suppressAudioEmbed,
		suppressRawTranscript,
		effectiveTemplateId,
		audioVaultPath,
		potentialWikiLinkCount,
	};
}

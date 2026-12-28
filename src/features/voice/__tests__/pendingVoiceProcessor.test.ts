/**
 * pendingVoiceProcessor.test.ts
 *
 * 모바일 지연 저장(saveDeferredVoiceNote), 단건 대기 음성 변환(processPendingVoiceItem),
 * 데스크톱 일괄 처리 루프·중단(Abort)·모바일 차단(processAllPendingVoiceItems)을 검증합니다.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App, Platform, TFile } from 'obsidian';
import type LuminaPlugin from '../../../main';
import { debugLogger } from '../../../shared/debugLogger';
import type { PendingVoiceItem, VoiceSessionMode } from '../../../shared/types/voice.types';
import {
	resetEntitlementState,
	setEntitlementState,
	setReleasedFeatures,
} from '../../../core/store/entitlementStore';
import { getVoiceState, patchVoiceState, resetVoiceStore } from '../../../core/store/voiceStore';
import { DEFAULT_SETTINGS } from '../../../core/settings/defaultSettings';
import * as voiceNoteWriter from '../voiceNoteWriter';
import * as voicePipelineService from '../voicePipelineService';
import { buildPendingVoiceBlock } from '../deferred/pendingVoiceMarker';
import {
	processAllPendingVoiceItems,
	processPendingVoiceItem,
	saveDeferredVoiceNote,
	type PendingVoiceProcessorContext,
} from '../deferred/pendingVoiceProcessor';
import type { PendingVoiceScanner } from '../deferred/pendingVoiceScanner';

function makeFile(path: string): TFile {
	const name = path.split('/').pop() ?? path;
	const basename = name.replace(/\.[^.]+$/, '');
	const ext = name.includes('.') ? name.split('.').pop() ?? '' : '';
	return Object.assign(new TFile(), {
		path,
		name,
		basename,
		extension: ext,
		stat: { ctime: 0, mtime: 0, size: 1024 },
	});
}

function makePendingItem(id: string, notePath: string, audioPath: string): PendingVoiceItem {
	return {
		id,
		notePath,
		audioPath,
		templateId: 'meeting',
		status: 'ready',
	};
}

function createHarness(files: TFile[], contents: Map<string, string>, useVaultProcess = true) {
	const fileMap = new Map<string, TFile>(files.map((f) => [f.path, f]));
	const vault: Record<string, unknown> = {
		getAbstractFileByPath: vi.fn((p: string) => fileMap.get(p) ?? null),
		readBinary: vi.fn(async () => new ArrayBuffer(16)),
		read: vi.fn(async (f: TFile) => contents.get(f.path) ?? ''),
		modify: vi.fn(async (f: TFile, next: string) => {
			contents.set(f.path, next);
		}),
	};
	if (useVaultProcess) {
		vault.process = vi.fn(async (f: TFile, updater: (data: string) => string) => {
			const next = updater(contents.get(f.path) ?? '');
			contents.set(f.path, next);
			return next;
		});
	}

	const app = { vault } as unknown as App;
	const plugin = {
		app,
		settings: JSON.parse(JSON.stringify(DEFAULT_SETTINGS)),
	} as unknown as LuminaPlugin;

	let destroyed = false;
	let abortController: AbortController | null = null;
	let isProcessingPending = false;
	let pendingItems: PendingVoiceItem[] = [];

	const refreshNow = vi.fn(async () => pendingItems);
	const scanner = { refreshNow } as unknown as PendingVoiceScanner;
	const ensureOverlayMounted = vi.fn();
	const unmountOverlayIfIdle = vi.fn();
	const setReviewTarget = vi.fn();
	const handlePipelineError = vi.fn();
	const writeDeferredBlock = vi.fn<(block: string, sessionMode?: VoiceSessionMode) => Promise<void>>(
		async () => undefined,
	);
	const getOrCreateSttEngine = vi.fn(() => ({
		id: 'mock-stt',
		label: 'Mock STT',
		transcribe: vi.fn(),
	}));

	const ctx: PendingVoiceProcessorContext = {
		plugin,
		isDestroyed: () => destroyed,
		ensureOverlayMounted,
		unmountOverlayIfIdle,
		getPendingScanner: () => scanner,
		getAbortController: () => abortController,
		setAbortController: (ac) => {
			abortController = ac;
		},
		getIsProcessingPending: () => isProcessingPending,
		setIsProcessingPending: (value) => {
			isProcessingPending = value;
		},
		getOrCreateSttEngine,
		setReviewTarget,
		handlePipelineError,
		writeDeferredBlock,
	};

	return {
		app,
		plugin,
		ctx,
		contents,
		refreshNow,
		ensureOverlayMounted,
		unmountOverlayIfIdle,
		setReviewTarget,
		handlePipelineError,
		writeDeferredBlock,
		setDestroyed: (val: boolean) => {
			destroyed = val;
		},
		setScannerItems: (items: PendingVoiceItem[]) => {
			pendingItems = items;
		},
	};
}

describe('pendingVoiceProcessor', () => {
	const origIsMobile = Platform.isMobile;

	beforeEach(() => {
		(Platform as { isMobile: boolean }).isMobile = false;
		resetEntitlementState();
		resetVoiceStore();
	});

	afterEach(() => {
		(Platform as { isMobile: boolean }).isMobile = origIsMobile;
		resetEntitlementState();
		resetVoiceStore();
		vi.restoreAllMocks();
	});

	it('saveDeferredVoiceNote는 오디오를 볼트에 저장하고 대기 마커 블록을 노트에 기록한다', async () => {
		const { ctx, writeDeferredBlock } = createHarness([], new Map());
		const saveSpy = vi
			.spyOn(voiceNoteWriter, 'saveAudioToVault')
			.mockResolvedValue('Attachments/Voice/deferred.webm');

		await saveDeferredVoiceNote(ctx, {
			blob: new Blob(['audio'], { type: 'audio/webm' }),
			filename: 'deferred.webm',
			templateId: 'clean',
			audioFolder: 'Attachments/Voice',
		});

		expect(saveSpy).toHaveBeenCalledTimes(1);
		expect(writeDeferredBlock).toHaveBeenCalledTimes(1);
		const block = writeDeferredBlock.mock.calls[0]?.[0] ?? '';
		expect(block).toContain('<!-- lumina-voice:pending');
		expect(block).toContain('Attachments/Voice/deferred.webm');
	});

	it('processPendingVoiceItem은 권한·파괴·파일 부재 시 false를 반환한다', async () => {
		const note = makeFile('Notes/a.md');
		const audio = makeFile('Attachments/Voice/a.webm');
		const { ctx, setDestroyed } = createHarness([note, audio], new Map());
		const item = makePendingItem('v_1', note.path, audio.path);

		// 권한 비활성
		setReleasedFeatures([]);
		expect(await processPendingVoiceItem(ctx, item)).toBe(false);

		// 매니저 파괴됨
		setReleasedFeatures(['voice-note']);
		setDestroyed(true);
		expect(await processPendingVoiceItem(ctx, item)).toBe(false);

		// 오디오 파일 미존재
		setDestroyed(false);
		expect(await processPendingVoiceItem(ctx, makePendingItem('v_2', note.path, 'missing.webm'))).toBe(
			false,
		);
	});

	it('Freemium 상태에서는 Pro 전용 meeting 항목을 clean으로 폴백(verbatim은 유지)하고, 5분 초과 차단 시 변환을 중단한다', async () => {
		setReleasedFeatures(['voice-note']);
		const note = makeFile('Notes/free.md');
		const audio = makeFile('Attachments/Voice/free.webm');
		const block = buildPendingVoiceBlock({
			id: 'v_free',
			audioVaultPath: audio.path,
			templateId: 'meeting',
			pendingNoticeText: '대기 중',
		});
		const contents = new Map([[note.path, `상단\n\n${block}\n\n하단`]]);
		const { ctx, unmountOverlayIfIdle, setReviewTarget } = createHarness([note, audio], contents);
		const item = makePendingItem('v_free', note.path, audio.path);

		// 1) 5분 길이 초과로 차단되면 transcribeAndFormatAudio를 호출하지 않고 false 반환
		const durationSpy = vi
			.spyOn(voicePipelineService, 'checkFreeAudioDurationAllowed')
			.mockImplementation(async (_app, _blob, onBlocked) => {
				onBlocked();
				return false;
			});
		const pipelineSpy = vi.spyOn(voicePipelineService, 'transcribeAndFormatAudio');

		expect(await processPendingVoiceItem(ctx, item)).toBe(false);
		expect(unmountOverlayIfIdle).toHaveBeenCalledTimes(1);
		expect(pipelineSpy).not.toHaveBeenCalled();

		// 2) 길이 통과 시 item.templateId='meeting'은 무료 허용 템플릿인 'clean'으로 폴백 전달
		durationSpy.mockResolvedValue(true);
		pipelineSpy.mockResolvedValue({
			rawTranscript: '깔끔 정리 원문',
			segments: [{ startSec: 0, endSec: 2, text: '깔끔 정리 원문' }],
			finalMarkdown: '깔끔 정리 결과',
			formattedBody: '깔끔 정리 결과',
			frontmatter: null,
			effectiveTemplateId: 'clean',
			audioVaultPath: audio.path,
		});

		const ok = await processPendingVoiceItem(ctx, item);
		expect(ok).toBe(true);
		expect(pipelineSpy).toHaveBeenCalledWith(
			expect.objectContaining({
				templateId: 'clean',
				existingAudioVaultPath: audio.path,
				keepAudioInVault: true,
			}),
		);
		expect(contents.get(note.path)).toBe('상단\n\n깔끔 정리 결과\n\n하단');
		expect(setReviewTarget).toHaveBeenCalledWith(note);
		expect(getVoiceState().status).toBe('review');
	});

	it('processPendingVoiceItem은 vault.process 부재 시 read+modify로 폴백하고 manageLifecycle=false 예외를 logError로 기록한다', async () => {
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['voice-note']),
		});
		const note = makeFile('Notes/fallback.md');
		const audio = makeFile('Attachments/Voice/fallback.webm');
		const block = buildPendingVoiceBlock({
			id: 'v_fb',
			audioVaultPath: audio.path,
			templateId: 'clean',
			pendingNoticeText: '대기 중',
		});
		const contents = new Map([[note.path, block]]);
		const { ctx, app, handlePipelineError } = createHarness([note, audio], contents, false);
		const item = makePendingItem('v_fb', note.path, audio.path);

		vi.spyOn(voicePipelineService, 'checkFreeAudioDurationAllowed').mockResolvedValue(true);
		const pipelineSpy = vi
			.spyOn(voicePipelineService, 'transcribeAndFormatAudio')
			.mockResolvedValue({
				rawTranscript: '원문',
				segments: [],
				finalMarkdown: '치환 완료',
				formattedBody: '치환 완료',
				frontmatter: null,
				effectiveTemplateId: 'clean',
				audioVaultPath: audio.path,
			});

		expect(await processPendingVoiceItem(ctx, item, { showReviewBar: false })).toBe(true);
		expect(app.vault.modify).toHaveBeenCalledTimes(1);
		expect(contents.get(note.path)).toBe('치환 완료');

		// manageLifecycle=false에서 예외 발생 시 handlePipelineError 대신 debugLogger.logError 호출
		const logErrorSpy = vi.spyOn(debugLogger, 'logError').mockImplementation(() => {});
		pipelineSpy.mockRejectedValueOnce(new Error('STT failure'));
		expect(
			await processPendingVoiceItem(ctx, item, { showReviewBar: false, manageLifecycle: false }),
		).toBe(false);
		expect(handlePipelineError).not.toHaveBeenCalled();
		expect(logErrorSpy).toHaveBeenCalledWith(
			'voice',
			expect.objectContaining({ message: 'STT failure' }),
		);
	});

	it('processAllPendingVoiceItems는 모바일·중복 실행·녹음 중 상태를 차단하고, 대기 없음/오디오 대기 분기를 처리한다', async () => {
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['voice-note']),
		});
		const { ctx, refreshNow, setScannerItems } = createHarness([], new Map());

		// 1) 모바일 차단
		(Platform as { isMobile: boolean }).isMobile = true;
		await processAllPendingVoiceItems(ctx);
		expect(refreshNow).not.toHaveBeenCalled();
		(Platform as { isMobile: boolean }).isMobile = false;

		// 2) 이미 처리 중이면 반환
		ctx.setIsProcessingPending(true);
		await processAllPendingVoiceItems(ctx);
		expect(refreshNow).not.toHaveBeenCalled();
		ctx.setIsProcessingPending(false);

		// 3) 녹음 중 상태면 반환
		patchVoiceState({ status: 'recording' });
		await processAllPendingVoiceItems(ctx);
		expect(refreshNow).not.toHaveBeenCalled();
		patchVoiceState({ status: 'idle' });

		// 4) ready=0 & waiting-audio 존재 -> 스캔만 하고 종료
		setScannerItems([
			{
				id: 'v_wait',
				notePath: 'Notes/wait.md',
				audioPath: 'Attachments/wait.webm',
				templateId: 'clean',
				status: 'waiting-audio',
			},
		]);
		await processAllPendingVoiceItems(ctx);
		expect(refreshNow).toHaveBeenCalledTimes(1);

		// 5) 대기 항목 전혀 없음 -> 스캔만 하고 종료
		setScannerItems([]);
		await processAllPendingVoiceItems(ctx);
		expect(refreshNow).toHaveBeenCalledTimes(2);
	});

	it('processAllPendingVoiceItems는 2건 이상 다건 일괄 처리 루프와 AbortSignal 중간 중단을 수행한다', async () => {
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['voice-note']),
		});

		const note1 = makeFile('Notes/n1.md');
		const note2 = makeFile('Notes/n2.md');
		const note3 = makeFile('Notes/n3.md');
		const audio1 = makeFile('Attachments/Voice/a1.webm');
		const audio2 = makeFile('Attachments/Voice/a2.webm');
		const audio3 = makeFile('Attachments/Voice/a3.webm');

		const block1 = buildPendingVoiceBlock({
			id: 'v_1',
			audioVaultPath: audio1.path,
			templateId: 'clean',
			pendingNoticeText: '대기 1',
		});
		const block2 = buildPendingVoiceBlock({
			id: 'v_2',
			audioVaultPath: audio2.path,
			templateId: 'clean',
			pendingNoticeText: '대기 2',
		});
		const block3 = buildPendingVoiceBlock({
			id: 'v_3',
			audioVaultPath: audio3.path,
			templateId: 'clean',
			pendingNoticeText: '대기 3',
		});

		const contents = new Map([
			[note1.path, block1],
			[note2.path, block2],
			[note3.path, block3],
		]);
		const items = [
			makePendingItem('v_1', note1.path, audio1.path),
			makePendingItem('v_2', note2.path, audio2.path),
			makePendingItem('v_3', note3.path, audio3.path),
		];
		const { ctx, refreshNow, unmountOverlayIfIdle, setScannerItems } = createHarness(
			[note1, note2, note3, audio1, audio2, audio3],
			contents,
		);
		setScannerItems(items);

		vi.spyOn(voicePipelineService, 'checkFreeAudioDurationAllowed').mockResolvedValue(true);
		const pipelineSpy = vi
			.spyOn(voicePipelineService, 'transcribeAndFormatAudio')
			.mockImplementation(async (params) => ({
				rawTranscript: params.filename,
				segments: [],
				finalMarkdown: `변환됨:${params.filename}`,
				formattedBody: `변환됨:${params.filename}`,
				frontmatter: null,
				effectiveTemplateId: 'clean',
				audioVaultPath: params.existingAudioVaultPath ?? null,
			}));

		// 1) 3건 전체 순차 일괄 처리
		await processAllPendingVoiceItems(ctx);

		expect(pipelineSpy).toHaveBeenCalledTimes(3);
		expect(contents.get(note1.path)).toBe('변환됨:a1.webm');
		expect(contents.get(note2.path)).toBe('변환됨:a2.webm');
		expect(contents.get(note3.path)).toBe('변환됨:a3.webm');
		expect(ctx.getIsProcessingPending()).toBe(false);
		expect(getVoiceState().status).toBe('idle');
		expect(unmountOverlayIfIdle).toHaveBeenCalledTimes(1);
		expect(refreshNow).toHaveBeenCalled();

		// 2) 첫 번째 항목 처리 직후 Abort 시 두 번째 항목부터 실행되지 않음
		pipelineSpy.mockClear();
		unmountOverlayIfIdle.mockClear();
		contents.set(note1.path, block1);
		contents.set(note2.path, block2);
		setScannerItems(items.slice(0, 2));

		pipelineSpy.mockImplementationOnce(async (params) => {
			ctx.getAbortController()?.abort();
			return {
				rawTranscript: params.filename,
				segments: [],
				finalMarkdown: `중단전:${params.filename}`,
				formattedBody: `중단전:${params.filename}`,
				frontmatter: null,
				effectiveTemplateId: 'clean',
				audioVaultPath: params.existingAudioVaultPath ?? null,
			};
		});

		await processAllPendingVoiceItems(ctx);

		expect(pipelineSpy).toHaveBeenCalledTimes(1);
		expect(contents.get(note1.path)).toBe('중단전:a1.webm');
		expect(contents.get(note2.path)).toBe(block2);
		expect(ctx.getIsProcessingPending()).toBe(false);
		expect(getVoiceState().status).toBe('idle');
		expect(unmountOverlayIfIdle).toHaveBeenCalledTimes(1);
	});

	it('미저장 초안(draft) 존재 시 단건/다건 대기 변환은 확인 모달 취소 시 초안을 보존하고, 승인 시 draft와 sessionMode를 초기화한다', async () => {
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['voice-note']),
		});

		const note1 = makeFile('Notes/d1.md');
		const note2 = makeFile('Notes/d2.md');
		const audio1 = makeFile('Attachments/Voice/d1.webm');
		const audio2 = makeFile('Attachments/Voice/d2.webm');
		const block1 = buildPendingVoiceBlock({
			id: 'vd_1',
			audioVaultPath: audio1.path,
			templateId: 'clean',
			pendingNoticeText: '대기 1',
		});
		const block2 = buildPendingVoiceBlock({
			id: 'vd_2',
			audioVaultPath: audio2.path,
			templateId: 'clean',
			pendingNoticeText: '대기 2',
		});
		const contents = new Map([
			[note1.path, block1],
			[note2.path, block2],
		]);
		const items = [
			makePendingItem('vd_1', note1.path, audio1.path),
			makePendingItem('vd_2', note2.path, audio2.path),
		];
		const existingDraft = {
			rawTranscript: '보호할 초안 원문',
			segments: [],
			formattedBody: '## 보호할 초안',
			frontmatter: null,
			templateId: 'clean' as const,
			userMemoSnapshot: '',
			pendingAudioBlob: null,
			pendingAudioFilename: null,
			existingAudioVaultPath: null,
			potentialWikiLinkCount: 0,
		};

		const confirmOverwriteUnsavedDraft = vi.fn().mockResolvedValue(false);
		const resetSessionMode = vi.fn();
		const { ctx, setScannerItems } = createHarness([note1, note2, audio1, audio2], contents);
		ctx.confirmOverwriteUnsavedDraft = confirmOverwriteUnsavedDraft;
		ctx.resetSessionMode = resetSessionMode;
		setScannerItems(items);

		vi.spyOn(voicePipelineService, 'checkFreeAudioDurationAllowed').mockResolvedValue(true);
		const pipelineSpy = vi
			.spyOn(voicePipelineService, 'transcribeAndFormatAudio')
			.mockImplementation(async (params) => ({
				rawTranscript: params.filename,
				segments: [],
				finalMarkdown: `변환:${params.filename}`,
				formattedBody: `변환:${params.filename}`,
				frontmatter: null,
				effectiveTemplateId: 'clean',
				audioVaultPath: params.existingAudioVaultPath ?? null,
			}));

		// 1) 취소 시 단건/다건 모두 초안 보존 및 변환 미실행
		patchVoiceState({ status: 'review', sessionMode: 'studio-draft', draft: existingDraft });
		expect(await processPendingVoiceItem(ctx, items[0])).toBe(false);
		await processAllPendingVoiceItems(ctx);
		expect(confirmOverwriteUnsavedDraft).toHaveBeenCalledTimes(2);
		expect(pipelineSpy).not.toHaveBeenCalled();
		expect(getVoiceState().draft).toEqual(existingDraft);
		expect(getVoiceState().sessionMode).toBe('studio-draft');

		// 2) 승인 시 단건 변환 완료 후 draft: null 및 sessionMode: 'quick-insert' 정리
		confirmOverwriteUnsavedDraft.mockResolvedValueOnce(true);
		setScannerItems([items[0]]);
		await processAllPendingVoiceItems(ctx);
		expect(confirmOverwriteUnsavedDraft).toHaveBeenCalledTimes(3);
		expect(resetSessionMode).toHaveBeenCalled();
		expect(pipelineSpy).toHaveBeenCalledTimes(1);
		expect(getVoiceState().status).toBe('review');
		expect(getVoiceState().draft).toBeNull();
		expect(getVoiceState().reviewResult?.targetFilePath).toBe(note1.path);
		expect(getVoiceState().sessionMode).toBe('quick-insert');

		// 3) 승인 시 다건 변환 완료 후 draft 잔류 없이 idle 복귀
		contents.set(note1.path, block1);
		contents.set(note2.path, block2);
		setScannerItems(items);
		patchVoiceState({ status: 'review', sessionMode: 'studio-draft', draft: existingDraft });
		confirmOverwriteUnsavedDraft.mockResolvedValueOnce(true);
		resetSessionMode.mockClear();

		await processAllPendingVoiceItems(ctx);
		expect(resetSessionMode).toHaveBeenCalled();
		expect(getVoiceState().status).toBe('idle');
		expect(getVoiceState().draft).toBeNull();
		expect(getVoiceState().sessionMode).toBe('quick-insert');
	});

	it('saveDeferredVoiceNote는 existingAudioVaultPath 제공 시 중복 복사 없이 대기 마커와 sessionMode를 전달한다', async () => {
		const { ctx, writeDeferredBlock } = createHarness([], new Map());
		const saveSpy = vi.spyOn(voiceNoteWriter, 'saveAudioToVault');

		await saveDeferredVoiceNote(ctx, {
			existingAudioVaultPath: 'Recordings/existing.m4a',
			templateId: 'meeting',
			sessionMode: 'studio-draft',
		});

		expect(saveSpy).not.toHaveBeenCalled();
		expect(writeDeferredBlock).toHaveBeenCalledTimes(1);
		const [block, sessionMode] = writeDeferredBlock.mock.calls[0] ?? [];
		expect(block).toContain('<!-- lumina-voice:pending');
		expect(block).toContain('Recordings/existing.m4a');
		expect(sessionMode).toBe('studio-draft');
	});

	it('오류+미저장 초안(status === "error" && draft !== null) 상태에서 대기 변환 시 덮어쓰기 확인 모달을 거치고 승인 시 errorMessage를 초기화한다', async () => {
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['voice-note']),
		});
		const note = makeFile('Notes/err_draft.md');
		const audio = makeFile('Attachments/Voice/err_draft.webm');
		const block = buildPendingVoiceBlock({
			id: 've_1',
			audioVaultPath: audio.path,
			templateId: 'clean',
			pendingNoticeText: '대기',
		});
		const contents = new Map([[note.path, block]]);
		const item = makePendingItem('ve_1', note.path, audio.path);
		const existingDraft = {
			rawTranscript: '오류 중 초안',
			segments: [],
			formattedBody: '## 오류 중 초안',
			frontmatter: null,
			templateId: 'clean' as const,
			userMemoSnapshot: '',
			pendingAudioBlob: null,
			pendingAudioFilename: null,
			existingAudioVaultPath: null,
			potentialWikiLinkCount: 0,
		};
		const confirmOverwriteUnsavedDraft = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
		const { ctx } = createHarness([note, audio], contents);
		ctx.confirmOverwriteUnsavedDraft = confirmOverwriteUnsavedDraft;

		vi.spyOn(voicePipelineService, 'checkFreeAudioDurationAllowed').mockResolvedValue(true);
		vi.spyOn(voicePipelineService, 'transcribeAndFormatAudio').mockResolvedValue({
			rawTranscript: '새 변환',
			segments: [],
			finalMarkdown: '새 변환 결과',
			formattedBody: '새 변환 결과',
			frontmatter: null,
			effectiveTemplateId: 'clean',
			audioVaultPath: audio.path,
		});

		patchVoiceState({
			status: 'error',
			errorMessage: '429 Rate Limit',
			sessionMode: 'studio-draft',
			draft: existingDraft,
		});

		// 취소 시 초안·오류 보존
		expect(await processPendingVoiceItem(ctx, item)).toBe(false);
		expect(confirmOverwriteUnsavedDraft).toHaveBeenCalledTimes(1);
		expect(getVoiceState().draft).toEqual(existingDraft);
		expect(getVoiceState().errorMessage).toBe('429 Rate Limit');

		// 승인 시 덮어쓰기 및 errorMessage 초기화
		expect(await processPendingVoiceItem(ctx, item)).toBe(true);
		expect(confirmOverwriteUnsavedDraft).toHaveBeenCalledTimes(2);
		expect(getVoiceState().draft).toBeNull();
		expect(getVoiceState().errorMessage).toBeNull();
	});
});

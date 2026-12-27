import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { Editor, TFile } from 'obsidian';
import type LuminaPlugin from '../../../main';
import {
	resetEntitlementState,
	setEntitlementState,
	setReleasedFeatures,
} from '../../../core/store/entitlementStore';
import { getVoiceState, resetVoiceStore } from '../../../core/store/voiceStore';
import { debugLogger } from '../../../shared/debugLogger';
import type { VoiceEditorPosition } from '../../../shared/types/voice.types';
import { DEFAULT_SETTINGS } from '../../../core/settings/defaultSettings';
import {
	computeNextCursorPosition,
	VoiceLiveTranscriber,
	type VoiceLiveTranscribeContext,
} from '../voiceLiveTranscriber';
import { getVoicePreferences } from '../voicePreferences';

function makePrefs(recordMode: 'post-process' | 'live-insert' = 'post-process'): ReturnType<typeof getVoicePreferences> {
	const base = getVoicePreferences(DEFAULT_SETTINGS);
	return {
		...base,
		recordMode,
		defaultTemplate: 'meeting',
		language: 'ko',
		audioFolder: 'Lumina/Audio',
		customVocabulary: ['Obsidian', 'Lumina'],
	};
}

describe('voiceLiveTranscriber', () => {
	beforeEach(() => {
		resetVoiceStore();
		resetEntitlementState();
		setReleasedFeatures(['voice-note']);
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['voice-note']),
		});
	});

	afterEach(() => {
		resetVoiceStore();
		resetEntitlementState();
		vi.restoreAllMocks();
	});

	it('computeNextCursorPosition()는 단일줄 및 멀티줄 삽입 후 커서 위치를 올바르게 계산한다', () => {
		expect(computeNextCursorPosition({ line: 2, ch: 5 }, 'hello')).toEqual({ line: 2, ch: 10 });
		expect(computeNextCursorPosition({ line: 2, ch: 5 }, 'line1\nline2\nend')).toEqual({
			line: 4,
			ch: 3,
		});
	});

	it('enqueue()는 청크들을 직렬 실행하고 segments 유무에 따라 liveSegments를 누적한다', async () => {
		const order: number[] = [];
		const transcribe = vi
			.fn()
			.mockImplementationOnce(async () => {
				await new Promise((r) => setTimeout(r, 10));
				order.push(1);
				return {
					text: '첫 문장',
					segments: [{ startSec: 0, endSec: 2, text: '첫 문장' }],
				};
			})
			.mockImplementationOnce(async () => {
				order.push(2);
				return {
					text: '  둘째 문장  ',
					segments: [],
				};
			});

		const transcriber = new VoiceLiveTranscriber();
		const ctx: VoiceLiveTranscribeContext = {
			plugin: {} as LuminaPlugin,
			isDestroyed: () => false,
			getAbortSignal: () => undefined,
			getOrCreateSttEngine: () => ({
				id: 'mock',
				label: 'mock',
				transcribe,
				destroy: vi.fn(),
			}),
			getTargetFile: () => ({ basename: '회의록' } as TFile),
			getTargetEditor: () => null,
			getLiveInsertStart: () => null,
			getLiveInsertEnd: () => null,
			setLiveInsertEnd: vi.fn(),
		};

		const prefs = makePrefs('post-process');
		transcriber.enqueue(new Blob(['a']), 0, prefs, ctx);
		transcriber.enqueue(new Blob(['b']), 3, prefs, ctx);
		await transcriber.waitForIdle();

		expect(order).toEqual([1, 2]);
		expect(transcribe.mock.calls[0][2].promptHint).toContain('회의록');
		expect(transcribe.mock.calls[0][2].promptHint).toContain('Obsidian');
		expect(getVoiceState().liveSegments).toEqual([
			{ startSec: 0, endSec: 2, text: '첫 문장' },
			{ startSec: 3, endSec: 3, text: '둘째 문장' },
		]);
	});

	it('live-insert 모드에서 첫 청크와 후속 청크를 공백 prefix와 함께 삽입하고 커서를 이동한다', async () => {
		const replaceRange = vi.fn();
		const setCursor = vi.fn();
		const liveStart: VoiceEditorPosition = { line: 1, ch: 0 };
		let liveEnd: VoiceEditorPosition | null = { line: 1, ch: 0 };

		const transcribe = vi
			.fn()
			.mockResolvedValueOnce({ text: '안녕', segments: [] })
			.mockResolvedValueOnce({ text: '하세요', segments: [] });

		const transcriber = new VoiceLiveTranscriber();
		const ctx: VoiceLiveTranscribeContext = {
			plugin: {} as LuminaPlugin,
			isDestroyed: () => false,
			getAbortSignal: () => undefined,
			getOrCreateSttEngine: () => ({
				id: 'mock',
				label: 'mock',
				transcribe,
				destroy: vi.fn(),
			}),
			getTargetFile: () => null,
			getTargetEditor: () => ({ replaceRange, setCursor } as unknown as Editor),
			getLiveInsertStart: () => liveStart,
			getLiveInsertEnd: () => liveEnd,
			setLiveInsertEnd: (pos) => {
				liveEnd = pos;
			},
		};

		const prefs = makePrefs('live-insert');
		transcriber.enqueue(new Blob(['1']), 0, prefs, ctx);
		transcriber.enqueue(new Blob(['2']), 2, prefs, ctx);
		await transcriber.waitForIdle();

		expect(replaceRange).toHaveBeenNthCalledWith(1, '안녕', { line: 1, ch: 0 });
		expect(replaceRange).toHaveBeenNthCalledWith(2, ' 하세요', { line: 1, ch: 2 });
		expect(setCursor).toHaveBeenLastCalledWith({ line: 1, ch: 6 });
	});

	it('AbortError와 일반 오류 시 큐를 깨뜨리지 않고 다음 청크를 계속 처리한다', async () => {
		const warnSpy = vi.spyOn(debugLogger, 'logWarn').mockImplementation(() => {});
		const abortErr = new Error('aborted');
		abortErr.name = 'AbortError';

		const transcribe = vi
			.fn()
			.mockRejectedValueOnce(abortErr)
			.mockRejectedValueOnce(new Error('network hiccup'))
			.mockResolvedValueOnce({ text: '정상 복구', segments: [] });

		const transcriber = new VoiceLiveTranscriber();
		const ctx: VoiceLiveTranscribeContext = {
			plugin: {} as LuminaPlugin,
			isDestroyed: () => false,
			getAbortSignal: () => undefined,
			getOrCreateSttEngine: () => ({
				id: 'mock',
				label: 'mock',
				transcribe,
				destroy: vi.fn(),
			}),
			getTargetFile: () => null,
			getTargetEditor: () => null,
			getLiveInsertStart: () => null,
			getLiveInsertEnd: () => null,
			setLiveInsertEnd: vi.fn(),
		};

		const prefs = makePrefs();
		transcriber.enqueue(new Blob(['1']), 0, prefs, ctx);
		transcriber.enqueue(new Blob(['2']), 1, prefs, ctx);
		transcriber.enqueue(new Blob(['3']), 2, prefs, ctx);
		await transcriber.waitForIdle();

		expect(warnSpy).toHaveBeenCalledTimes(1);
		expect(getVoiceState().liveSegments).toEqual([
			{ startSec: 2, endSec: 2, text: '정상 복구' },
		]);
		expect(getVoiceState().liveSttError).toBeNull();
	});

	it('실시간 청크 STT가 실패하면 liveSttError에 오류를 즉시 기록하고, AbortError에서는 기록하지 않는다', async () => {
		vi.spyOn(debugLogger, 'logWarn').mockImplementation(() => {});
		const abortErr = new Error('aborted');
		abortErr.name = 'AbortError';

		const transcribe = vi
			.fn()
			.mockRejectedValueOnce(abortErr)
			.mockRejectedValueOnce(new Error('Gemini API 400'));

		const transcriber = new VoiceLiveTranscriber();
		const ctx: VoiceLiveTranscribeContext = {
			plugin: {} as LuminaPlugin,
			isDestroyed: () => false,
			getAbortSignal: () => undefined,
			getOrCreateSttEngine: () => ({
				id: 'mock',
				label: 'mock',
				transcribe,
				destroy: vi.fn(),
			}),
			getTargetFile: () => null,
			getTargetEditor: () => null,
			getLiveInsertStart: () => null,
			getLiveInsertEnd: () => null,
			setLiveInsertEnd: vi.fn(),
		};

		const prefs = makePrefs();
		transcriber.enqueue(new Blob(['1']), 0, prefs, ctx);
		await transcriber.waitForIdle();
		expect(getVoiceState().liveSttError).toBeNull();

		transcriber.enqueue(new Blob(['2']), 1, prefs, ctx);
		await transcriber.waitForIdle();
		expect(getVoiceState().liveSttError).toBe('Gemini API 400');
	});
});

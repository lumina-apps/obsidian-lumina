import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { TFile } from 'obsidian';
import type LuminaPlugin from '../../../main';
import { DEFAULT_SETTINGS } from '../../../core/settings/defaultSettings';
import {
	resetEntitlementState,
	setEntitlementState,
	setReleasedFeatures,
} from '../../../core/store/entitlementStore';
import { getVoiceState, patchVoiceState, resetVoiceStore } from '../../../core/store/voiceStore';
import type { VoiceReviewResult } from '../../../shared/types/voice.types';
import * as proUpgradeModal from '../../../shared/utils/proUpgradeModal';
import * as noteProcessor from '../llm/voiceNoteProcessor';
import * as noteWriter from '../voiceNoteWriter';
import {
	applyVoiceReview,
	replaceVoiceReviewWithRawTranscript,
	reprocessVoiceReviewWithTemplate,
	undoVoiceReview,
	type VoiceReviewContext,
} from '../voiceReviewService';

function makeReview(overrides: Partial<VoiceReviewResult> = {}): VoiceReviewResult {
	return {
		targetFilePath: 'Notes/voice.md',
		rawTranscript: '원본 전사 텍스트',
		segments: [{ startSec: 0, endSec: 2, text: '원본 전사 텍스트' }],
		formattedMarkdown: '## 요약\n- 항목',
		audioVaultPath: null,
		templateId: 'meeting',
		userMemoSnapshot: '',
		createdNewFile: false,
		...overrides,
	};
}

function makeContext(overrides: Partial<VoiceReviewContext> = {}): VoiceReviewContext {
	const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as typeof DEFAULT_SETTINGS;
	const targetFile = new TFile();
	targetFile.path = 'Notes/voice.md';

	const plugin = {
		app: {
			vault: {
				getAbstractFileByPath: vi.fn((p: string) => (p === 'Notes/voice.md' ? targetFile : null)),
			},
		},
		settings,
	} as unknown as LuminaPlugin;

	return {
		plugin,
		getTargetEditor: () => null,
		setAbortController: vi.fn(),
		handlePipelineError: vi.fn(),
		unmountOverlayIfIdle: vi.fn(),
		...overrides,
	};
}

describe('voiceReviewService', () => {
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

	it('Pro 활성 시 reprocessVoiceReviewWithTemplate()가 새 템플릿으로 재정리하고 노트를 교체한다', async () => {
		patchVoiceState({ status: 'review', reviewResult: makeReview() });
		const procSpy = vi.spyOn(noteProcessor, 'processTranscriptToNote').mockImplementation(async (opts) => {
			opts.onStage?.(2);
			return { formattedBody: '## 회의록\n- 결정 사항', usedLlm: true };
		});
		const replaceSpy = vi
			.spyOn(noteWriter, 'replaceInsertedVoiceOutput')
			.mockResolvedValue({ from: { line: 0, ch: 0 }, to: { line: 1, ch: 5 } });

		const ctx = makeContext();
		await reprocessVoiceReviewWithTemplate(ctx, 'meeting');

		expect(procSpy).toHaveBeenCalledTimes(1);
		expect(replaceSpy).toHaveBeenCalledTimes(1);
		const st = getVoiceState();
		expect(st.status).toBe('review');
		expect(st.templateId).toBe('meeting');
		expect(st.reviewResult?.formattedMarkdown).toContain('## 회의록');
	});

	it('무료 티어에서 meeting은 업그레이드 모달을 요청하고, clean은 정제된 설정으로 재정리하며, verbatim은 원본 전사로 교체한다', async () => {
		resetEntitlementState();
		setReleasedFeatures(['voice-note']);
		patchVoiceState({ status: 'review', reviewResult: makeReview({ templateId: 'clean' }) });

		const upgradeSpy = vi.spyOn(proUpgradeModal, 'requestProUpgrade').mockImplementation(() => {});
		const procSpy = vi.spyOn(noteProcessor, 'processTranscriptToNote').mockResolvedValue({
			formattedBody: '## 깔끔 정리\n- 정돈된 본문',
			usedLlm: true,
		});
		vi.spyOn(noteProcessor, 'countPotentialVaultWikiLinks').mockReturnValue(3);
		const replaceSpy = vi.spyOn(noteWriter, 'replaceInsertedVoiceOutput').mockResolvedValue(undefined);
		const ctx = makeContext();
		ctx.plugin.settings.voiceNote = {
			llmProviderId: 'prov-1',
			llmModelId: 'gpt-4o-mini',
			autoWikiLink: true,
			customVocabulary: ['SecretTerm'],
		};

		// 1) Pro 전용 meeting / custom 템플릿은 업그레이드 모달 요청 후 중단
		await reprocessVoiceReviewWithTemplate(ctx, 'meeting');
		await reprocessVoiceReviewWithTemplate(ctx, 'custom');
		expect(upgradeSpy).toHaveBeenCalledTimes(2);
		expect(procSpy).not.toHaveBeenCalled();
		expect(replaceSpy).not.toHaveBeenCalled();

		// 2) 무료 허용 clean 템플릿은 전용 LLM 설정은 유지하고 autoWikiLink/customVocabulary는 비활성화해 재정리하며 잠재 링크 수를 갱신
		await reprocessVoiceReviewWithTemplate(ctx, 'clean');
		expect(procSpy).toHaveBeenCalledTimes(1);
		expect(procSpy).toHaveBeenCalledWith(
			expect.objectContaining({
				templateId: 'clean',
				prefs: expect.objectContaining({
					llmProviderId: 'prov-1',
					llmModelId: 'gpt-4o-mini',
					autoWikiLink: false,
					customVocabulary: [],
				}),
			}),
		);
		expect(replaceSpy).toHaveBeenCalledTimes(1);
		expect(getVoiceState().templateId).toBe('clean');
		expect(getVoiceState().reviewResult?.formattedMarkdown).toContain('## 깔끔 정리');
		expect(getVoiceState().reviewResult?.potentialWikiLinkCount).toBe(3);

		// 3) verbatim 선택 시 LLM 호출 없이 원본 전사로 즉시 교체
		await reprocessVoiceReviewWithTemplate(ctx, 'verbatim');
		expect(procSpy).toHaveBeenCalledTimes(1);
		expect(replaceSpy).toHaveBeenCalledTimes(2);
		expect(getVoiceState().templateId).toBe('verbatim');
		expect(getVoiceState().reviewResult?.formattedMarkdown).toContain('원본 전사 텍스트');
		expect(getVoiceState().reviewResult?.potentialWikiLinkCount).toBe(3);
	});

	it('재정리 중 오류 발생 시 ctx.handlePipelineError()로 위임한다', async () => {
		patchVoiceState({ status: 'review', reviewResult: makeReview() });
		vi.spyOn(noteProcessor, 'processTranscriptToNote').mockRejectedValueOnce(new Error('llm error'));
		const ctx = makeContext();

		await reprocessVoiceReviewWithTemplate(ctx, 'meeting');
		expect(ctx.handlePipelineError).toHaveBeenCalledWith(expect.any(Error));
	});

	it('replaceVoiceReviewWithRawTranscript(), undoVoiceReview(), applyVoiceReview()가 상태를 올바르게 전이한다', async () => {
		patchVoiceState({ status: 'review', reviewResult: makeReview(), stoppedByFreeLimit: true });
		vi.spyOn(noteWriter, 'replaceInsertedVoiceOutput').mockResolvedValue(undefined);
		const undoSpy = vi.spyOn(noteWriter, 'undoVoiceReviewOutput').mockResolvedValue(undefined);
		const ctx = makeContext();

		await replaceVoiceReviewWithRawTranscript(ctx);
		expect(getVoiceState().templateId).toBe('verbatim');

		await undoVoiceReview(ctx);
		expect(undoSpy).toHaveBeenCalledTimes(1);
		expect(getVoiceState().status).toBe('idle');
		expect(getVoiceState().reviewResult).toBeNull();
		expect(getVoiceState().stoppedByFreeLimit).toBe(false);
		expect(ctx.unmountOverlayIfIdle).toHaveBeenCalledTimes(1);

		patchVoiceState({ status: 'review', reviewResult: makeReview(), stoppedByFreeLimit: true });
		applyVoiceReview(ctx.unmountOverlayIfIdle);
		expect(getVoiceState().status).toBe('idle');
		expect(getVoiceState().reviewResult).toBeNull();
		expect(ctx.unmountOverlayIfIdle).toHaveBeenCalledTimes(2);
	});

	it('studio-draft 모드에서는 재정리와 원본 교체 시 볼트를 수정하지 않고 draft 상태만 갱신한다', async () => {
		patchVoiceState({
			status: 'review',
			sessionMode: 'studio-draft',
			draft: {
				rawTranscript: '스튜디오 초안 원본 발화',
				segments: [{ startSec: 0, endSec: 2, text: '스튜디오 초안 원본 발화' }],
				formattedBody: '## 기존 요약',
				frontmatter: null,
				templateId: 'clean',
				userMemoSnapshot: '사용자 메모',
				pendingAudioBlob: null,
				pendingAudioFilename: 'recording.webm',
				existingAudioVaultPath: null,
				suppressAudioEmbed: false,
				suppressRawTranscript: false,
				potentialWikiLinkCount: 0,
			},
		});
		const procSpy = vi.spyOn(noteProcessor, 'processTranscriptToNote').mockResolvedValue({
			formattedBody: '## 회의록\n- 초안 재정리',
			usedLlm: true,
			frontmatter: { type: 'meeting' },
		});
		const replaceSpy = vi.spyOn(noteWriter, 'replaceInsertedVoiceOutput').mockResolvedValue(undefined);
		const ctx = makeContext();

		await reprocessVoiceReviewWithTemplate(ctx, 'meeting');

		expect(procSpy).toHaveBeenCalledWith(
			expect.objectContaining({
				templateId: 'meeting',
				userMemoDiff: '사용자 메모',
				allowFrontmatter: true,
			}),
		);
		expect(replaceSpy).not.toHaveBeenCalled();
		const afterReprocess = getVoiceState();
		expect(afterReprocess.status).toBe('review');
		expect(afterReprocess.templateId).toBe('meeting');
		expect(afterReprocess.draft?.formattedBody).toBe('## 회의록\n- 초안 재정리');
		expect(afterReprocess.draft?.frontmatter).toEqual({ type: 'meeting' });

		await replaceVoiceReviewWithRawTranscript(ctx);

		expect(replaceSpy).not.toHaveBeenCalled();
		const afterRaw = getVoiceState();
		expect(afterRaw.templateId).toBe('verbatim');
		expect(afterRaw.draft?.formattedBody).toBe('스튜디오 초안 원본 발화');
		expect(afterRaw.draft?.frontmatter).toBeNull();
		expect(afterRaw.draft?.suppressRawTranscript).toBe(true);
	});

	it('reprocessVoiceReviewWithTemplate는 진행 중 상태에서는 중복 실행을 차단하고 초안 재정리 시 titleOverride와 deferAudioEmbed를 전달한다', async () => {
		const procSpy = vi.spyOn(noteProcessor, 'processTranscriptToNote').mockResolvedValue({
			formattedBody: '## 커스텀 결과',
			usedLlm: true,
			frontmatter: { title: '새 제목' },
			suppressAudioEmbed: true,
		});
		const ctx = makeContext();
		ctx.plugin.settings.voiceNote = {
			...ctx.plugin.settings.voiceNote,
			audioStorageMode: 'vault',
		};

		// 1) 이미 processing 중이면 중복 호출 차단
		patchVoiceState({
			status: 'processing',
			sessionMode: 'studio-draft',
			draft: {
				rawTranscript: '원문',
				segments: [],
				formattedBody: '기존',
				frontmatter: null,
				templateId: 'clean',
				userMemoSnapshot: '',
				pendingAudioBlob: new Blob([new Uint8Array([1, 2])], { type: 'audio/webm' }),
				pendingAudioFilename: 'rec.webm',
				existingAudioVaultPath: null,
				potentialWikiLinkCount: 0,
			},
		});
		await reprocessVoiceReviewWithTemplate(ctx, 'custom');
		expect(procSpy).not.toHaveBeenCalled();

		// 2) review 상태에서 재정리 시 studioNoteTitle → titleOverride, pendingAudioBlob → deferAudioEmbed 전달
		patchVoiceState({
			status: 'review',
			studioSaveMode: 'new-note',
			studioNoteTitle: '새 제목',
		});
		await reprocessVoiceReviewWithTemplate(ctx, 'custom');
		expect(procSpy).toHaveBeenCalledTimes(1);
		expect(procSpy).toHaveBeenCalledWith(
			expect.objectContaining({
				templateId: 'custom',
				titleOverride: '새 제목',
				deferAudioEmbed: true,
			}),
		);
	});
});

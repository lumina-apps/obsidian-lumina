import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { type App, type WorkspaceLeaf } from 'obsidian';
import type LuminaPlugin from '../../../main';
import { DEFAULT_SETTINGS } from '../../../core/settings/defaultSettings';
import { getCaptureState, patchCaptureState, resetCaptureStore } from '../../../core/store/captureStore';
import {
	resetEntitlementState,
	setEntitlementState,
	setReleasedFeatures,
} from '../../../core/store/entitlementStore';
import { SOURCE_CAPTURE_VIEW_TYPE } from '../../../shared/constants/viewTypes';
import { CaptureController } from '../captureController';
import { SourceCaptureManager } from '../captureManager';
import * as linkSuggester from '../linking/captureLinkSuggester';
import * as webExtractor from '../extractors/webExtractor';
import * as youtubeExtractor from '../extractors/youtubeExtractor';
import * as promptBuilder from '../synthesis/capturePromptBuilder';
import * as captureNoteWriter from '../writer/captureNoteWriter';
import * as proUpgradeModal from '../../../shared/utils/proUpgradeModal';
import type { CaptureDraftResult, ExtractedSourcePayload } from '../../../shared/types/capture.types';

function makePlugin(overrides?: {
	getLeavesOfType?: (type: string) => WorkspaceLeaf[];
}): LuminaPlugin {
	const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as LuminaPlugin['settings'];
	settings.connections.providers = [
		{
			id: 'openai',
			name: 'OpenAI',
			type: 'openai',
			enabled: true,
			isVerified: true,
			apiKey: 'test-key',
			availableModels: ['gpt-5-mini'],
		} as unknown as LuminaPlugin['settings']['connections']['providers'][number],
	];
	settings.connections.taskProviderId = 'openai';
	settings.connections.taskModelId = 'gpt-5-mini';

	return {
		app: {
			vault: {
				getMarkdownFiles: () => [],
				getAbstractFileByPath: () => null,
			},
			workspace: {
				getLeavesOfType: overrides?.getLeavesOfType ?? (() => []),
				getActiveViewOfType: () => null,
				getActiveFile: () => null,
			},
			metadataCache: {
				getFileCache: () => null,
			},
		} as unknown as App,
		settings,
	} as unknown as LuminaPlugin;
}

describe('CaptureController / SourceCaptureManager 회귀 검증', () => {
	beforeEach(() => {
		resetEntitlementState();
		setReleasedFeatures(['source-capture']);
		resetCaptureStore();
	});

	afterEach(() => {
		resetCaptureStore();
		resetEntitlementState();
		vi.restoreAllMocks();
	});

	it('updateManualText는 fallbackReason과 errorMessage를 유지하며 입력/삭제에 따라 status를 전환한다', () => {
		const controller = new CaptureController(makePlugin());
		patchCaptureState({
			sources: [
				{
					id: 's-manual',
					type: 'web',
					input: 'https://example.com/paywall',
					label: 'Paywalled Article',
					status: 'needs-manual-input',
					metadata: { fallbackReason: 'blocked-or-paywall' },
					errorMessage: 'HTTP 403',
				},
			],
		});

		controller.updateManualText('s-manual', '첫 글자');
		let item = getCaptureState().sources[0];
		expect(item.status).toBe('ready');
		expect(item.metadata.fallbackReason).toBe('blocked-or-paywall');
		expect(item.errorMessage).toBe('HTTP 403');

		controller.updateManualText('s-manual', '   ');
		item = getCaptureState().sources[0];
		expect(item.status).toBe('needs-manual-input');
		expect(item.metadata.fallbackReason).toBe('blocked-or-paywall');
		expect(item.errorMessage).toBe('HTTP 403');
	});

	it('prefetchItem 예외(catch) 발생 시 fallbackReason: fetch-error를 설정한다', async () => {
		vi.spyOn(webExtractor, 'fetchAndExtractWebPage').mockRejectedValue(new Error('Network timeout'));
		const controller = new CaptureController(makePlugin());

		await controller.addUrlInput('https://example.com/timeout');
		await vi.waitFor(() => {
			expect(getCaptureState().sources[0]?.status).toBe('needs-manual-input');
		});

		const item = getCaptureState().sources[0];
		expect(item.metadata.fallbackReason).toBe('fetch-error');
		expect(item.errorMessage).toContain('Network timeout');
	});

	it('autoWikiLink가 꺼져 있으면 Pro 의미 기반 추천의 초기 selected를 모두 false로 설정한다', async () => {
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['source-capture']),
		});

		vi.spyOn(linkSuggester, 'suggestSemanticRelatedNotesPro').mockResolvedValue([
			{
				path: 'Notes/A.md',
				basename: 'A',
				score: 0.91,
				snippet: 'Match A',
				selected: true,
				source: 'rag',
			},
			{
				path: 'Notes/B.md',
				basename: 'B',
				score: 0.72,
				snippet: 'Match B',
				selected: true,
				source: 'metadata',
			},
		]);

		const controller = new CaptureController(makePlugin());
		patchCaptureState({
			templateId: 'clipping',
			autoWikiLink: false,
			sources: [
				{
					id: 's1',
					type: 'web',
					input: 'https://example.com/post',
					label: 'Sample Post',
					status: 'ready',
					metadata: { title: 'Sample Post' },
					manualText: 'Some article body text.',
				},
			],
		});

		await controller.generateDraft();
		const draft = getCaptureState().draft;
		expect(draft).not.toBeNull();
		expect(draft?.semanticSuggestions?.every((s) => !s.selected)).toBe(true);
		expect(draft?.bodyMarkdown).not.toContain('[[A]]');
		expect(draft?.bodyMarkdown).not.toContain('[[B]]');

		// 하나만 토글하면 나머지 미선택 항목이 따라 들어가지 않고 토글한 항목만 본문에 반영됨
		controller.toggleSemanticSuggestion('Notes/A.md');
		const updated = getCaptureState().draft;
		expect(updated?.bodyMarkdown).toContain('[[A]]');
		expect(updated?.bodyMarkdown).not.toContain('[[B]]');
	});

	it('배치 모드에서 regenerateWithInstruction은 현재 선택된 activeBatchIndex 초안만 재생성한다', async () => {
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['source-capture']),
		});

		const controller = new CaptureController(makePlugin());
		const payload0: ExtractedSourcePayload = {
			sourceId: 's0',
			type: 'web',
			title: 'First Source',
			sourceRef: 'https://example.com/1',
			text: 'Original text 1',
		};
		const payload1: ExtractedSourcePayload = {
			sourceId: 's1',
			type: 'web',
			title: 'Second Source',
			sourceRef: 'https://example.com/2',
			text: 'Original text 2',
		};
		const draft0: CaptureDraftResult = {
			title: 'First Source',
			frontmatter: { title: 'First Source' },
			bodyMarkdown: 'Manually edited first draft',
			fullMarkdown: '---\ntitle: First Source\n---\n\nManually edited first draft',
			autoLinkedCount: 0,
			ragHintCount: 0,
			usedLlm: false,
			sources: [payload0],
		};
		const draft1: CaptureDraftResult = {
			title: 'Second Source',
			frontmatter: { title: 'Second Source' },
			bodyMarkdown: 'Initial second draft',
			fullMarkdown: '---\ntitle: Second Source\n---\n\nInitial second draft',
			autoLinkedCount: 0,
			ragHintCount: 0,
			usedLlm: false,
			sources: [payload1],
		};

		const priv = controller as unknown as {
			lastPayloads: ExtractedSourcePayload[];
		};
		priv.lastPayloads = [payload0, payload1];

		patchCaptureState({
			templateId: 'clipping',
			batchMode: 'batch',
			batchDrafts: [draft0, draft1],
			activeBatchIndex: 1,
			draft: draft1,
		});

		const buildSpy = vi
			.spyOn(promptBuilder, 'buildClippingMarkdownBody')
			.mockReturnValue('Regenerated second draft');

		await controller.regenerateWithInstruction('Make it shorter');

		expect(buildSpy).toHaveBeenCalledTimes(1);
		expect(buildSpy).toHaveBeenCalledWith([payload1]);

		const state = getCaptureState();
		expect(state.activeBatchIndex).toBe(1);
		expect(state.batchDrafts[0]?.bodyMarkdown).toBe('Manually edited first draft');
		expect(state.batchDrafts[1]?.bodyMarkdown).toBe('Regenerated second draft');
		expect(state.draft?.bodyMarkdown).toBe('Regenerated second draft');
	});

	it('SourceCaptureManager.cancelActiveRunIfNoOtherViews는 다른 모달이나 Studio 탭이 없을 때만 실행을 취소한다', () => {
		const closingLeaf = { id: 'leaf-1' } as unknown as WorkspaceLeaf;
		const otherLeaf = { id: 'leaf-2' } as unknown as WorkspaceLeaf;
		let currentLeaves: WorkspaceLeaf[] = [closingLeaf];

		const plugin = makePlugin({
			getLeavesOfType: (type) => (type === SOURCE_CAPTURE_VIEW_TYPE ? currentLeaves : []),
		});
		const manager = new SourceCaptureManager(plugin);
		const controller = manager.getController();
		const cancelSpy = vi.spyOn(controller, 'cancelActiveRun');

		// 1) 다른 Studio 탭이 열려 있으면 취소하지 않음
		currentLeaves = [closingLeaf, otherLeaf];
		manager.cancelActiveRunIfNoOtherViews(closingLeaf);
		expect(cancelSpy).not.toHaveBeenCalled();

		// 2) 활성 모달이 열려 있으면 취소하지 않음
		currentLeaves = [closingLeaf];
		(manager as unknown as { activeModal: object | null }).activeModal = {};
		manager.cancelActiveRunIfNoOtherViews(closingLeaf);
		expect(cancelSpy).not.toHaveBeenCalled();

		// 3) 모달도 없고 다른 Studio 탭도 없으면 즉시 취소
		(manager as unknown as { activeModal: object | null }).activeModal = null;
		manager.cancelActiveRunIfNoOtherViews(closingLeaf);
		expect(cancelSpy).toHaveBeenCalledTimes(1);
	});

	it('saveCurrentDraft와 saveAllBatchDrafts는 phase === saving 중 중복 호출을 무시한다', async () => {
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['source-capture']),
		});
		const saveSpy = vi.spyOn(captureNoteWriter, 'saveCaptureNote').mockResolvedValue({
			filePath: 'Saved.md',
			outputMode: 'new-note',
			createdNewFile: true,
		});

		const controller = new CaptureController(makePlugin());
		const draft: CaptureDraftResult = {
			title: 'Draft',
			frontmatter: { title: 'Draft' },
			bodyMarkdown: 'Body',
			fullMarkdown: '---\ntitle: Draft\n---\n\nBody',
			autoLinkedCount: 0,
			ragHintCount: 0,
			usedLlm: false,
			sources: [],
		};
		patchCaptureState({
			phase: 'saving',
			draft,
			batchDrafts: [draft],
		});

		await controller.saveCurrentDraft();
		await controller.saveAllBatchDrafts();
		expect(saveSpy).not.toHaveBeenCalled();
	});

	it('refreshFreeLockFlags는 Free↔Pro 전환 시 대기열 잠금 상태를 즉시 갱신한다', () => {
		const controller = new CaptureController(makePlugin());
		patchCaptureState({
			sources: [
				{
					id: 's1',
					type: 'web',
					input: 'https://example.com/1',
					label: '1',
					status: 'ready',
					metadata: {},
				},
				{
					id: 's2',
					type: 'web',
					input: 'https://example.com/2',
					label: '2',
					status: 'ready',
					metadata: {},
				},
			],
		});

		controller.refreshFreeLockFlags();
		expect(getCaptureState().sources.map((s) => Boolean(s.lockedByFreeTier))).toEqual([false, true]);

		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['source-capture']),
		});
		controller.refreshFreeLockFlags();
		expect(getCaptureState().sources.map((s) => Boolean(s.lockedByFreeTier))).toEqual([false, false]);
	});

	it('추출 후 postCheck에서 Free 한도를 초과하면 state.sources의 durationSec·lockedByFreeTier를 동기화하고 재실행 시 중복 추출을 막는다', async () => {
		const upgradeSpy = vi.spyOn(proUpgradeModal, 'requestProUpgrade').mockImplementation(() => {});
		const extractYtSpy = vi.spyOn(youtubeExtractor, 'extractYouTubeTranscript').mockResolvedValue({
			meta: {
				videoId: 'dQw4w9WgXcQ',
				title: 'Long Video',
				author: 'Channel',
				durationSec: 2400,
				tracks: [],
			},
			segments: [{ startSec: 0, endSec: 2400, text: 'Transcript content' }],
			formattedText: '[00:00] Transcript content',
			effectiveDurationSec: 2400,
		});

		const controller = new CaptureController(makePlugin());
		patchCaptureState({
			templateId: 'clipping',
			sources: [
				{
					id: 'yt-1',
					type: 'youtube',
					input: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
					label: 'Long Video',
					status: 'ready',
					metadata: { title: 'Long Video' },
				},
				{
					id: 'web-2',
					type: 'web',
					input: 'https://example.com/2',
					label: 'Second Source',
					status: 'ready',
					metadata: {},
					lockedByFreeTier: true,
				},
			],
		});

		await controller.generateDraft({ firstSourceOnly: true });

		const state = getCaptureState();
		expect(upgradeSpy).toHaveBeenCalledTimes(1);
		expect(extractYtSpy).toHaveBeenCalledTimes(1);
		expect(state.phase).toBe('idle');
		expect(state.sources).toHaveLength(2);
		expect(state.sources[0]?.metadata.durationSec).toBe(2400);
		expect(state.sources[0]?.lockedByFreeTier).toBe(true);
		expect(state.sources[1]?.id).toBe('web-2');

		// 재시도 시 사전 검증에서 즉시 차단되어 중복 추출이 발생하지 않음
		await controller.generateDraft({ firstSourceOnly: true });
		expect(extractYtSpy).toHaveBeenCalledTimes(1);
		expect(upgradeSpy).toHaveBeenCalledTimes(2);
	});

	it('saveCurrentDraft 후 제목·본문을 수정해도 lastSaved와 스냅샷이 유지되고 원복 시 다시 일치한다', async () => {
		vi.spyOn(captureNoteWriter, 'saveCaptureNote').mockResolvedValue({
			filePath: 'Captured/Initial Title.md',
			outputMode: 'new-note',
			createdNewFile: true,
		});

		const controller = new CaptureController(makePlugin());
		const initialDraft: CaptureDraftResult = {
			title: 'Initial Title',
			frontmatter: { title: 'Initial Title' },
			bodyMarkdown: 'Initial body',
			fullMarkdown: '---\ntitle: Initial Title\n---\n\nInitial body\n',
			autoLinkedCount: 0,
			ragHintCount: 0,
			usedLlm: false,
			sources: [],
		};
		patchCaptureState({
			phase: 'review',
			draft: initialDraft,
			batchDrafts: [initialDraft],
			activeBatchIndex: 0,
		});

		await controller.saveCurrentDraft();

		const afterSave = getCaptureState();
		expect(afterSave.lastSaved?.filePath).toBe('Captured/Initial Title.md');
		expect(afterSave.lastSaved?.savedTitle).toBe('Initial Title');
		expect(afterSave.lastSaved?.savedFullMarkdown).toBe(afterSave.draft?.fullMarkdown);

		// 제목 수정 후에도 lastSaved(Undo용)는 유지되며 스냅샷과 달라진다
		controller.updateDraftTitle('Edited Title');
		let edited = getCaptureState();
		expect(edited.lastSaved?.filePath).toBe('Captured/Initial Title.md');
		expect(edited.draft?.title).not.toBe(edited.lastSaved?.savedTitle);

		// 본문 수정 후에도 동일
		controller.updateDraftTitle('Initial Title');
		controller.updateDraftBody('Edited body');
		edited = getCaptureState();
		expect(edited.lastSaved?.filePath).toBe('Captured/Initial Title.md');
		expect(edited.draft?.fullMarkdown).not.toBe(edited.lastSaved?.savedFullMarkdown);

		// 원복하면 스냅샷과 다시 일치
		controller.updateDraftBody('Initial body');
		const reverted = getCaptureState();
		expect(reverted.draft?.title).toBe(reverted.lastSaved?.savedTitle);
		expect(reverted.draft?.fullMarkdown).toBe(reverted.lastSaved?.savedFullMarkdown);
	});

	it('saveAllBatchDrafts는 활성 배치 초안의 스냅샷을 lastSaved에 기록한다', async () => {
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['source-capture']),
		});
		let callCount = 0;
		vi.spyOn(captureNoteWriter, 'saveCaptureNote').mockImplementation(async (params) => {
			callCount++;
			return {
				filePath: `Captured/${params.title}.md`,
				outputMode: callCount === 1 ? 'new-note' : 'save-only',
				createdNewFile: true,
			};
		});

		const controller = new CaptureController(makePlugin());
		const draft0: CaptureDraftResult = {
			title: 'Batch 1',
			frontmatter: { title: 'Batch 1' },
			bodyMarkdown: 'Body 1',
			fullMarkdown: '---\ntitle: Batch 1\n---\n\nBody 1\n',
			autoLinkedCount: 0,
			ragHintCount: 0,
			usedLlm: false,
			sources: [],
		};
		const draft1: CaptureDraftResult = {
			title: 'Batch 2',
			frontmatter: { title: 'Batch 2' },
			bodyMarkdown: 'Body 2',
			fullMarkdown: '---\ntitle: Batch 2\n---\n\nBody 2\n',
			autoLinkedCount: 0,
			ragHintCount: 0,
			usedLlm: false,
			sources: [],
		};
		patchCaptureState({
			phase: 'review',
			batchMode: 'batch',
			batchDrafts: [draft0, draft1],
			activeBatchIndex: 1,
			draft: draft1,
		});

		await controller.saveAllBatchDrafts();

		const state = getCaptureState();
		expect(state.lastSaved?.batchRecords).toHaveLength(2);
		expect(state.lastSaved?.savedTitle).toBe('Batch 2');
		expect(state.lastSaved?.savedFullMarkdown).toBe(draft1.fullMarkdown);
	});
});

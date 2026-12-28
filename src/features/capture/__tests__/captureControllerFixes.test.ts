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
import { t } from '../../../shared/locales/helpers';
import { CaptureController } from '../captureController';
import { SourceCaptureManager } from '../captureManager';
import * as llmProviders from '../../../core/llm-providers';
import * as linkSuggester from '../linking/captureLinkSuggester';
import * as webExtractor from '../extractors/webExtractor';
import * as youtubeExtractor from '../extractors/youtubeExtractor';
import * as promptBuilder from '../synthesis/capturePromptBuilder';
import * as mapReduceSummarizer from '../synthesis/mapReduceSummarizer';
import * as customTemplateResolver from '../templates/customTemplateResolver';
import * as captureNoteWriter from '../writer/captureNoteWriter';
import * as backlinkAppender from '../../../core/vault/backlinkAppender';
import * as proUpgradeModal from '../../../shared/utils/proUpgradeModal';
import { isDraftDirtyAfterSave } from '../captureDirtyState';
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

	it('SourceCaptureManager.cancelActiveRunIfNoOtherViews는 다른 Studio 탭이 없을 때만 실행을 취소한다', () => {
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

		// 2) 다른 Studio 탭이 없으면 즉시 취소
		currentLeaves = [closingLeaf];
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
				{
					id: 's3',
					type: 'web',
					input: 'https://example.com/3',
					label: '3',
					status: 'ready',
					metadata: {},
				},
			],
		});

		controller.refreshFreeLockFlags();
		expect(getCaptureState().sources.map((s) => Boolean(s.lockedByFreeTier))).toEqual([false, false, true]);

		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['source-capture']),
		});
		controller.refreshFreeLockFlags();
		expect(getCaptureState().sources.map((s) => Boolean(s.lockedByFreeTier))).toEqual([false, false, false]);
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

	it('Pro 커스텀 템플릿 사용 시 템플릿의 YAML 프론트매터를 최종 초안 프론트매터에 병합하고 LLM 지시문에서는 제외한다', async () => {
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['source-capture']),
		});

		const tplContent = [
			'---',
			'type: research-note',
			'status: inbox',
			'title: "Study: {{title}}"',
			'tags: [reading, custom-tag]',
			'---',
			'# {{title}}',
			'## Summary',
			'{{summary}}',
		].join('\n');

		vi.spyOn(customTemplateResolver, 'loadVaultTemplateContent').mockResolvedValue(tplContent);
		vi.spyOn(linkSuggester, 'suggestSemanticRelatedNotesPro').mockResolvedValue([]);

		let capturedSystemPrompt = '';
		vi.spyOn(llmProviders, 'createProvider').mockReturnValue({
			stream: vi.fn(async (messages, _opts, onChunk) => {
				capturedSystemPrompt = messages[0]?.content ?? '';
				onChunk('# Study Body\n\nSynthesized summary.');
			}),
		} as unknown as ReturnType<typeof llmProviders.createProvider>);

		const controller = new CaptureController(makePlugin());
		patchCaptureState({
			templateId: 'custom',
			customTemplatePath: 'Templates/Research.md',
			autoWikiLink: false,
			sources: [
				{
					id: 's1',
					type: 'web',
					input: 'https://example.com/paper',
					label: 'Attention Paper',
					status: 'ready',
					metadata: { title: 'Attention Paper', author: 'Vaswani' },
					manualText: 'Detailed content about transformers and self-attention.',
				},
			],
		});

		await controller.generateDraft();

		const draft = getCaptureState().draft;
		expect(draft).not.toBeNull();
		expect(draft?.title).toBe('Study: Attention Paper');
		expect(draft?.frontmatter.type).toBe('research-note');
		expect(draft?.frontmatter.status).toBe('inbox');
		expect(draft?.frontmatter.source).toBe('https://example.com/paper');
		expect(draft?.frontmatter.tags).toEqual(['source-capture', 'reading', 'custom-tag']);
		expect(draft?.fullMarkdown).toContain('type: research-note');
		expect(capturedSystemPrompt).not.toContain('type: research-note');
		expect(capturedSystemPrompt).toContain('## Summary');
	});

	it('추출·생성·저장 진행 중에는 setBatchMode 변경을 무시한다', () => {
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['source-capture']),
		});
		const controller = new CaptureController(makePlugin());

		patchCaptureState({ phase: 'extracting', batchMode: 'synthesize' });
		controller.setBatchMode('batch');
		expect(getCaptureState().batchMode).toBe('synthesize');

		patchCaptureState({ phase: 'generating', batchMode: 'synthesize' });
		controller.setBatchMode('batch');
		expect(getCaptureState().batchMode).toBe('synthesize');

		patchCaptureState({ phase: 'idle', batchMode: 'synthesize' });
		controller.setBatchMode('batch');
		expect(getCaptureState().batchMode).toBe('batch');
	});

	it('일반 LLM 및 Map-Reduce 경로에서 본문/청크 절단 시 draft.hasTruncatedSource와 omittedMapReduceChunks를 보존한다', async () => {
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['source-capture']),
		});
		vi.spyOn(linkSuggester, 'suggestSemanticRelatedNotesPro').mockResolvedValue([]);
		vi.spyOn(llmProviders, 'createProvider').mockReturnValue({
			stream: vi.fn(async (_msgs, _opts, onChunk) => {
				onChunk('# Synthesized');
			}),
			chat: vi.fn().mockResolvedValue({ content: 'Chunk summary' }),
		} as unknown as ReturnType<typeof llmProviders.createProvider>);

		const ctrl = new CaptureController(makePlugin());

		// 1) 일반 경로: 45,000자 미만이지만 단일/다중 소스 buildCaptureMessages 절단 시뮬레이션
		vi.spyOn(promptBuilder, 'buildCaptureMessages').mockReturnValue({
			messages: [{ role: 'user', content: 'clipped' }],
			hasTruncatedSource: true,
		});
		patchCaptureState({
			templateId: 'summary',
			autoWikiLink: false,
			sources: [
				{
					id: 's1',
					type: 'web',
					input: 'https://example.com/long',
					label: 'Long Web',
					status: 'ready',
					metadata: { title: 'Long Web' },
					manualText: 'Short placeholder text',
				},
			],
		});
		await ctrl.generateDraft();
		expect(getCaptureState().draft?.hasTruncatedSource).toBe(true);
		expect(getCaptureState().draft?.omittedMapReduceChunks).toBeUndefined();

		// 2) Map-Reduce 경로: 청크 상한으로 생략된 경우
		vi.spyOn(mapReduceSummarizer, 'shouldUseMapReduce').mockReturnValue(true);
		vi.spyOn(mapReduceSummarizer, 'runMapReduceSynthesis').mockResolvedValue({
			bodyMarkdown: '# Map-Reduce Result',
			totalChunks: 24,
			hasTruncatedSource: true,
			omittedChunks: 6,
			intermediateReduceCount: 1,
		});

		await ctrl.generateDraft();
		expect(getCaptureState().draft?.usedMapReduce).toBe(true);
		expect(getCaptureState().draft?.mapReduceChunks).toBe(24);
		expect(getCaptureState().draft?.hasTruncatedSource).toBe(true);
		expect(getCaptureState().draft?.omittedMapReduceChunks).toBe(6);
	});

	it('saveCurrentDraft 후 본문·제목 수정 뒤 재저장하면 _2.md를 새로 만들지 않고 기존 노트를 갱신한다', async () => {
		const saveSpy = vi.spyOn(captureNoteWriter, 'saveCaptureNote').mockResolvedValue({
			filePath: 'Captured/Initial Title.md',
			outputMode: 'new-note',
			createdNewFile: true,
		});
		const updateSpy = vi.spyOn(captureNoteWriter, 'updateSavedCaptureNote').mockResolvedValue({
			filePath: 'Captured/Updated Title.md',
			outputMode: 'new-note',
			createdNewFile: true,
		});

		const ctrl = new CaptureController(makePlugin());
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
			targetFolder: 'Captured',
			draft: initialDraft,
			batchDrafts: [initialDraft],
			activeBatchIndex: 0,
		});

		// 1차 저장: saveCaptureNote 호출
		await ctrl.saveCurrentDraft();
		expect(saveSpy).toHaveBeenCalledTimes(1);
		expect(updateSpy).not.toHaveBeenCalled();

		// 제목·본문 수정 후 재저장: updateSavedCaptureNote 호출, saveCaptureNote 추가 호출 없음
		ctrl.updateDraftTitle('Updated Title');
		ctrl.updateDraftBody('Updated body');
		await ctrl.saveCurrentDraft();

		expect(saveSpy).toHaveBeenCalledTimes(1);
		expect(updateSpy).toHaveBeenCalledTimes(1);
		expect(getCaptureState().lastSaved?.filePath).toBe('Captured/Updated Title.md');
		expect(getCaptureState().lastSaved?.savedTitle).toBe('Updated Title');
		expect(getCaptureState().draft?.savedRecord?.filePath).toBe('Captured/Updated Title.md');
	});

	it('무료(Free) 티어에서도 saveCurrentDraft 호출 시 filenamePattern 설정이 저장 파이프라인에 전달된다', async () => {
		const saveSpy = vi.spyOn(captureNoteWriter, 'saveCaptureNote').mockResolvedValue({
			filePath: 'Captured/2026-12-13 - Free Note.md',
			outputMode: 'new-note',
			createdNewFile: true,
		});

		const plugin = makePlugin();
		plugin.settings.sourceCapture = { filenamePattern: '{{date}} - {{title}}' };
		const ctrl = new CaptureController(plugin);

		const draft: CaptureDraftResult = {
			title: 'Free Note',
			frontmatter: { title: 'Free Note' },
			bodyMarkdown: 'Body',
			fullMarkdown: '---\ntitle: Free Note\n---\n\nBody\n',
			autoLinkedCount: 0,
			ragHintCount: 0,
			usedLlm: false,
			sources: [{ sourceId: 's1', type: 'web', title: 'Free Note', sourceRef: 'https://example.com', text: 'Body' }],
		};
		patchCaptureState({
			phase: 'review',
			targetFolder: 'Captured',
			draft,
			batchDrafts: [draft],
			activeBatchIndex: 0,
		});

		await ctrl.saveCurrentDraft();
		expect(saveSpy).toHaveBeenCalledWith(
			expect.objectContaining({
				filenamePattern: '{{date}} - {{title}}',
			}),
		);
	});

	it('무료(Free) 티어에서 freeLimitOnly 실행 시 잠기지 않은 허용 소스만 합성하고 regenerateWithInstruction도 해당 소스만 재검증한다', async () => {
		const upgradeSpy = vi.spyOn(proUpgradeModal, 'requestProUpgrade').mockImplementation(() => {});
		const fetchWebSpy = vi.spyOn(webExtractor, 'fetchAndExtractWebPage').mockResolvedValue({
			ok: true,
			needsManualInput: false,
			metadata: { title: 'Allowed Web' },
			markdownText: 'Allowed web content',
		});

		const ctrl = new CaptureController(makePlugin());
		patchCaptureState({
			templateId: 'clipping',
			autoWikiLink: false,
			sources: [
				{
					id: 'pdf-locked',
					type: 'pdf',
					input: 'Docs/large.pdf',
					label: 'Large PDF',
					status: 'ready',
					metadata: { numPages: 50 },
					lockedByFreeTier: true,
				},
				{
					id: 'web-allowed',
					type: 'web',
					input: 'https://example.com/allowed',
					label: 'Allowed Web',
					status: 'ready',
					metadata: { title: 'Allowed Web' },
					lockedByFreeTier: false,
				},
				{
					id: 'web-3',
					type: 'web',
					input: 'https://example.com/third',
					label: 'Third Web',
					status: 'ready',
					metadata: { title: 'Third Web' },
					lockedByFreeTier: true,
				},
			],
		});

		await ctrl.generateDraft({ freeLimitOnly: true });
		expect(upgradeSpy).not.toHaveBeenCalled();
		expect(fetchWebSpy).toHaveBeenCalledTimes(1);
		expect(getCaptureState().phase).toBe('review');
		expect(getCaptureState().draft?.sources.map((s) => s.sourceId)).toEqual(['web-allowed']);

		// 이후 재정리(regenerateWithInstruction) 시에도 잠긴 1번째 PDF가 아닌 web-allowed만 검사해야 함
		await ctrl.regenerateWithInstruction();
		expect(upgradeSpy).not.toHaveBeenCalled();
		expect(getCaptureState().phase).toBe('review');
	});

	it('Pro→Free 다운그레이드 시 refreshFreeLockFlags가 Pro 전용 옵션을 자동 클램핑하여 무료 한도만 실행을 허용한다', async () => {
		const upgradeSpy = vi.spyOn(proUpgradeModal, 'requestProUpgrade').mockImplementation(() => {});
		const fetchWebSpy = vi.spyOn(webExtractor, 'fetchAndExtractWebPage').mockResolvedValue({
			ok: true,
			needsManualInput: false,
			metadata: { title: 'Web Note' },
			markdownText: 'Web note body content',
		});
		vi.spyOn(llmProviders, 'createProvider').mockReturnValue({
			stream: vi.fn(async (_msgs, _opts, onChunk) => {
				onChunk('# Summary Note\n\nSynthesized summary.');
			}),
		} as unknown as ReturnType<typeof llmProviders.createProvider>);

		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['source-capture']),
		});

		const ctrl = new CaptureController(makePlugin());
		patchCaptureState({
			batchMode: 'batch',
			templateId: 'custom',
			customTemplatePath: 'Templates/Capture.md',
			autoWikiLink: false,
			sources: [
				{
					id: 'w1',
					type: 'web',
					input: 'https://example.com/1',
					label: 'Web 1',
					status: 'ready',
					metadata: { title: 'Web 1' },
				},
				{
					id: 'w2',
					type: 'web',
					input: 'https://example.com/2',
					label: 'Web 2',
					status: 'ready',
					metadata: { title: 'Web 2' },
				},
				{
					id: 'w3',
					type: 'web',
					input: 'https://example.com/3',
					label: 'Web 3',
					status: 'ready',
					metadata: { title: 'Web 3' },
				},
			],
		});

		// 세션 중 Free로 다운그레이드
		resetEntitlementState();
		setReleasedFeatures(['source-capture']);
		ctrl.refreshFreeLockFlags();

		const afterClamp = getCaptureState();
		expect(afterClamp.batchMode).toBe('synthesize');
		expect(afterClamp.templateId).toBe('summary');
		expect(afterClamp.customTemplatePath).toBe('');
		expect(afterClamp.sources.map((s) => Boolean(s.lockedByFreeTier))).toEqual([false, false, true]);

		// 클램핑 이후 "무료 한도만 실행"이 잔류 Pro 옵션에 의해 차단되지 않고 정상 실행되어야 함
		await ctrl.generateDraft({ freeLimitOnly: true });
		expect(upgradeSpy).not.toHaveBeenCalled();
		expect(fetchWebSpy).toHaveBeenCalledTimes(2);
		expect(getCaptureState().phase).toBe('review');
	});

	it('setCustomTemplatePath는 무료 티어에서 비어 있지 않은 경로 설정을 차단하고 Pro에서는 허용한다', () => {
		const upgradeSpy = vi.spyOn(proUpgradeModal, 'requestProUpgrade').mockImplementation(() => {});
		const ctrl = new CaptureController(makePlugin());

		// 무료 상태에서 경로 입력 시 차단
		ctrl.setCustomTemplatePath('Templates/MyCapture.md');
		expect(upgradeSpy).toHaveBeenCalledTimes(1);
		expect(getCaptureState().customTemplatePath).toBe('');

		// 빈 문자열 초기화는 무료에서도 허용
		patchCaptureState({ customTemplatePath: 'Templates/Stale.md' });
		ctrl.setCustomTemplatePath('   ');
		expect(getCaptureState().customTemplatePath).toBe('');
		expect(upgradeSpy).toHaveBeenCalledTimes(1);

		// Pro 활성화 후에는 경로 설정 허용
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['source-capture']),
		});
		ctrl.setCustomTemplatePath('  Templates/ProCapture.md  ');
		expect(getCaptureState().customTemplatePath).toBe('Templates/ProCapture.md');
		expect(upgradeSpy).toHaveBeenCalledTimes(1);
	});

	it('커스텀 템플릿 경로 미입력 또는 파일 미존재 시 소스 추출 전에 즉시 실패(Fail-Fast)하고, 경로 수정 시 에러 배너가 해제된다', async () => {
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['source-capture']),
		});
		const fetchWebSpy = vi.spyOn(webExtractor, 'fetchAndExtractWebPage').mockResolvedValue({
			ok: true,
			needsManualInput: false,
			metadata: { title: 'Web 1' },
			markdownText: 'Content',
		});
		vi.spyOn(customTemplateResolver, 'loadVaultTemplateContent').mockResolvedValue(null);

		const ctrl = new CaptureController(makePlugin());
		patchCaptureState({
			templateId: 'custom',
			customTemplatePath: '',
			sources: [
				{
					id: 'w1',
					type: 'web',
					input: 'https://example.com/1',
					label: 'Web 1',
					status: 'ready',
					metadata: { title: 'Web 1' },
				},
			],
		});

		await ctrl.generateDraft();
		expect(fetchWebSpy).not.toHaveBeenCalled();
		expect(getCaptureState().phase).toBe('error');
		expect(getCaptureState().errorMessage).toBe(t('sourceCapture.errors.customTemplateMissing'));

		// 존재하지 않는 파일 경로일 때도 추출 전 즉시 실패
		patchCaptureState({ customTemplatePath: 'Templates/Missing.md', errorMessage: null, phase: 'idle' });
		await ctrl.generateDraft();
		expect(fetchWebSpy).not.toHaveBeenCalled();
		expect(getCaptureState().phase).toBe('error');
		expect(getCaptureState().errorMessage).toBe(
			t('sourceCapture.errors.customTemplateNotFound', { path: 'Templates/Missing.md' }),
		);

		// 경로 수정 시 에러 배너/상태 즉시 해제
		ctrl.setCustomTemplatePath('Templates/Valid.md');
		expect(getCaptureState().errorMessage).toBeNull();
		expect(getCaptureState().phase).toBe('idle');
	});

	it('배치 모드에서 커스텀 템플릿을 사용할 때 템플릿 파일을 1회만 로드한다', async () => {
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['source-capture']),
		});
		const loadTplSpy = vi
			.spyOn(customTemplateResolver, 'loadVaultTemplateContent')
			.mockResolvedValue('# {{title}}\n\n{{summary}}');
		vi.spyOn(linkSuggester, 'suggestSemanticRelatedNotesPro').mockResolvedValue([]);
		vi.spyOn(llmProviders, 'createProvider').mockReturnValue({
			stream: vi.fn(async (_messages, _opts, onChunk) => {
				onChunk('# Note\n\nSummary body');
			}),
		} as unknown as ReturnType<typeof llmProviders.createProvider>);

		const ctrl = new CaptureController(makePlugin());
		patchCaptureState({
			templateId: 'custom',
			customTemplatePath: 'Templates/Batch.md',
			batchMode: 'batch',
			autoWikiLink: false,
			sources: [
				{
					id: 's1',
					type: 'web',
					input: 'https://example.com/1',
					label: 'Source 1',
					status: 'ready',
					metadata: { title: 'Source 1' },
					manualText: 'First source text.',
				},
				{
					id: 's2',
					type: 'web',
					input: 'https://example.com/2',
					label: 'Source 2',
					status: 'ready',
					metadata: { title: 'Source 2' },
					manualText: 'Second source text.',
				},
			],
		});

		await ctrl.generateDraft();
		expect(getCaptureState().phase).toBe('review');
		expect(getCaptureState().batchDrafts).toHaveLength(2);
		expect(loadTplSpy).toHaveBeenCalledTimes(1);
	});

	it('retryPrefetchSource는 오류 상태를 초기화하고 실제 자막 본문 추출까지 검증한 뒤에만 ready로 복구한다', async () => {
		const prefetchSpy = vi.spyOn(youtubeExtractor, 'prefetchYouTubeMeta').mockResolvedValue({
			cached: {
				videoId: 'dQw4w9WgXcQ',
				title: 'Recovered Video',
				tracks: [{ baseUrl: 'https://example.com/cap', code: 'en', name: 'English', isAuto: false }],
			},
			hasCaptions: true,
			metadata: {
				title: 'Recovered Video',
				captionLanguages: [{ code: 'en', name: 'English', isAuto: false }],
				selectedCaptionLang: 'en:manual',
			},
		});
		const extractSpy = vi.spyOn(youtubeExtractor, 'extractYouTubeTranscript').mockResolvedValue({
			meta: {
				videoId: 'dQw4w9WgXcQ',
				title: 'Recovered Video',
				tracks: [{ baseUrl: 'https://example.com/cap', code: 'en', name: 'English', isAuto: false }],
			},
			segments: [{ startSec: 0, endSec: 5, text: 'Recovered line' }],
			formattedText: '[00:00] Recovered line',
			effectiveDurationSec: 120,
		});

		const ctrl = new CaptureController(makePlugin());
		patchCaptureState({
			sources: [
				{
					id: 'yt-retry',
					type: 'youtube',
					input: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
					label: 'Video',
					status: 'error',
					metadata: {
						title: 'Video',
						fallbackReason: 'fetch-error',
						fallbackHttpStatus: 429,
					},
					errorMessage: 'HTTP 429',
				},
			],
		});

		await ctrl.retryPrefetchSource('yt-retry');
		expect(prefetchSpy).toHaveBeenCalledWith(
			'dQw4w9WgXcQ',
			expect.objectContaining({ forceRefresh: true }),
		);
		expect(extractSpy).toHaveBeenCalledWith(
			'dQw4w9WgXcQ',
			expect.objectContaining({ skipTranscriptCache: true }),
		);
		const item = getCaptureState().sources[0];
		expect(item.status).toBe('ready');
		expect(item.errorMessage).toBeUndefined();
		expect(item.metadata.fallbackReason).toBeUndefined();
		expect(item.metadata.fallbackHttpStatus).toBeUndefined();
	});

	it('retryPrefetchSource에서 트랙 메타는 있으나 자막 본문 요청이 429로 실패하면 가짜 ready로 바꾸지 않고 error를 유지한다', async () => {
		vi.spyOn(youtubeExtractor, 'prefetchYouTubeMeta').mockResolvedValue({
			cached: {
				videoId: 'dQw4w9WgXcQ',
				title: 'Blocked Transcript Video',
				tracks: [{ baseUrl: 'https://example.com/cap', code: 'en', name: 'English', isAuto: false }],
			},
			hasCaptions: true,
			metadata: {
				title: 'Blocked Transcript Video',
				captionLanguages: [{ code: 'en', name: 'English', isAuto: false }],
				selectedCaptionLang: 'en:manual',
			},
		});
		vi.spyOn(youtubeExtractor, 'extractYouTubeTranscript').mockRejectedValue(
			new youtubeExtractor.YouTubeCaptionFetchError(429),
		);

		const ctrl = new CaptureController(makePlugin());
		patchCaptureState({
			sources: [
				{
					id: 'yt-retry-429',
					type: 'youtube',
					input: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
					label: 'Blocked Transcript Video',
					status: 'error',
					metadata: { title: 'Blocked Transcript Video', fallbackReason: 'fetch-error', fallbackHttpStatus: 429 },
					errorMessage: 'HTTP 429',
				},
			],
		});

		await ctrl.retryPrefetchSource('yt-retry-429');
		const item = getCaptureState().sources[0];
		expect(item.status).toBe('error');
		expect(item.metadata.fallbackReason).toBe('fetch-error');
		expect(item.metadata.fallbackHttpStatus).toBe(429);
		expect(item.errorMessage).toContain('429');
	});

	it('retryPrefetchSource에서 트랙 메타는 있으나 자막 본문이 비어 있으면 no-captions와 needs-manual-input으로 전환한다', async () => {
		vi.spyOn(youtubeExtractor, 'prefetchYouTubeMeta').mockResolvedValue({
			cached: {
				videoId: 'dQw4w9WgXcQ',
				title: 'Empty Transcript Video',
				tracks: [{ baseUrl: 'https://example.com/cap', code: 'en', name: 'English', isAuto: false }],
			},
			hasCaptions: true,
			metadata: {
				title: 'Empty Transcript Video',
				captionLanguages: [{ code: 'en', name: 'English', isAuto: false }],
				selectedCaptionLang: 'en:manual',
			},
		});
		vi.spyOn(youtubeExtractor, 'extractYouTubeTranscript').mockResolvedValue({
			meta: {
				videoId: 'dQw4w9WgXcQ',
				title: 'Empty Transcript Video',
				tracks: [{ baseUrl: 'https://example.com/cap', code: 'en', name: 'English', isAuto: false }],
			},
			segments: [],
			formattedText: '',
		});

		const ctrl = new CaptureController(makePlugin());
		patchCaptureState({
			sources: [
				{
					id: 'yt-retry-empty',
					type: 'youtube',
					input: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
					label: 'Empty Transcript Video',
					status: 'error',
					metadata: { title: 'Empty Transcript Video', fallbackReason: 'fetch-error' },
				},
			],
		});

		await ctrl.retryPrefetchSource('yt-retry-empty');
		const item = getCaptureState().sources[0];
		expect(item.status).toBe('needs-manual-input');
		expect(item.metadata.fallbackReason).toBe('no-captions');
		expect(item.errorMessage).toBe(t('sourceCapture.fallback.noCaptions'));
	});

	it('applyDescriptionFallback은 영상 설명란을 본문으로 채우고 LLM 프롬프트에 content_origin="video-description" 힌트를 전달한다', async () => {
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['source-capture']),
		});
		vi.spyOn(linkSuggester, 'suggestSemanticRelatedNotesPro').mockResolvedValue([]);
		const capturedMessages: Array<Array<{ role: string; content: unknown }>> = [];
		vi.spyOn(llmProviders, 'createProvider').mockReturnValue({
			stream: vi.fn(async (messages, _opts, onChunk) => {
				capturedMessages.push(messages);
				onChunk('# Summary\n\nBased on description.');
			}),
		} as unknown as ReturnType<typeof llmProviders.createProvider>);

		const ctrl = new CaptureController(makePlugin());
		patchCaptureState({
			templateId: 'summary',
			autoWikiLink: false,
			sources: [
				{
					id: 'yt-desc',
					type: 'youtube',
					input: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
					label: 'No Caption Talk',
					status: 'needs-manual-input',
					metadata: {
						title: 'No Caption Talk',
						fallbackReason: 'no-captions',
						description: '00:00 Overview\n05:00 Deep dive into retrieval augmented generation pipelines.',
					},
					errorMessage: t('sourceCapture.fallback.noCaptions'),
				},
			],
		});

		expect(ctrl.applyDescriptionFallback('yt-desc')).toBe(true);
		const item = getCaptureState().sources[0];
		expect(item.status).toBe('ready');
		expect(item.manualTextOrigin).toBe('description');
		expect(item.metadata.fallbackReason).toBe('no-captions');

		await ctrl.generateDraft();
		expect(getCaptureState().phase).toBe('review');
		expect(capturedMessages).toHaveLength(1);
		expect(String(capturedMessages[0][0].content)).toContain('content_origin="video-description"');
		expect(String(capturedMessages[0][1].content)).toContain('content_origin="video-description"');
	});

	it('generateDraft({ readyOnly: true })는 미해결 소스를 제외하고 준비된 소스만으로 초안을 생성한다', async () => {
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['source-capture']),
		});
		vi.spyOn(linkSuggester, 'suggestSemanticRelatedNotesPro').mockResolvedValue([]);
		const ctrl = new CaptureController(makePlugin());
		patchCaptureState({
			templateId: 'clipping',
			autoWikiLink: false,
			sources: [
				{
					id: 's-ready',
					type: 'web',
					input: 'https://example.com/ok',
					label: 'Ready Article',
					status: 'ready',
					metadata: { title: 'Ready Article' },
					manualText: 'Valid extracted content.',
				},
				{
					id: 's-failed',
					type: 'youtube',
					input: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
					label: 'Blocked Video',
					status: 'error',
					metadata: { title: 'Blocked Video', fallbackReason: 'fetch-error' },
					errorMessage: 'HTTP 429',
				},
			],
		});

		await ctrl.generateDraft({ readyOnly: true });
		const state = getCaptureState();
		expect(state.phase).toBe('review');
		expect(state.draft?.sources).toHaveLength(1);
		expect(state.draft?.sources[0]?.sourceId).toBe('s-ready');
	});

	it('생성 단계에서 YouTube 자막 추출 429 실패 시 해당 소스 카드를 error/fetch-error 상태로 갱신하고 전역 배너는 비운다', async () => {
		vi.spyOn(youtubeExtractor, 'extractYouTubeTranscript').mockRejectedValue(
			new youtubeExtractor.YouTubeCaptionFetchError(429),
		);

		const ctrl = new CaptureController(makePlugin());
		patchCaptureState({
			templateId: 'clipping',
			sources: [
				{
					id: 'yt-gen-429',
					type: 'youtube',
					input: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
					label: 'Video 429',
					status: 'ready',
					metadata: { title: 'Video 429' },
				},
			],
		});

		await ctrl.generateDraft();
		const state = getCaptureState();
		expect(state.phase).toBe('idle');
		expect(state.errorMessage).toBeNull();
		const item = state.sources[0];
		expect(item.status).toBe('error');
		expect(item.metadata.fallbackReason).toBe('fetch-error');
		expect(item.metadata.fallbackHttpStatus).toBe(429);
		expect(item.errorMessage).toContain('429');
	});

	it('생성 단계에서 YouTube 자막 본문이 비어 있으면 error가 아닌 needs-manual-input/no-captions 상태로 전환한다', async () => {
		vi.spyOn(youtubeExtractor, 'extractYouTubeTranscript').mockResolvedValue({
			meta: {
				videoId: 'dQw4w9WgXcQ',
				title: 'Empty Video',
				tracks: [],
			},
			segments: [],
			formattedText: '',
		});

		const ctrl = new CaptureController(makePlugin());
		patchCaptureState({
			templateId: 'clipping',
			sources: [
				{
					id: 'yt-gen-empty',
					type: 'youtube',
					input: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
					label: 'Empty Video',
					status: 'ready',
					metadata: { title: 'Empty Video' },
				},
			],
		});

		await ctrl.generateDraft();
		const state = getCaptureState();
		expect(state.phase).toBe('idle');
		expect(state.errorMessage).toBeNull();
		const item = state.sources[0];
		expect(item.status).toBe('needs-manual-input');
		expect(item.metadata.fallbackReason).toBe('no-captions');
		expect(item.errorMessage).toBe(t('sourceCapture.fallback.noCaptions'));
	});

	it('#1 saveAllBatchDrafts는 이미 저장 후 수정된 활성 탭의 스냅샷을 미저장 편집본으로 덮어쓰지 않는다', async () => {
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['source-capture']),
		});
		const saveSpy = vi
			.spyOn(captureNoteWriter, 'saveCaptureNote')
			.mockImplementation(async (params) => ({
				filePath: `Captured/${params.title}.md`,
				outputMode: params.outputMode,
				createdNewFile: true,
			}));

		const plugin = makePlugin();
		const ctrl = new CaptureController(plugin);
		const d0: CaptureDraftResult = {
			title: 'Tab 1 Saved',
			frontmatter: { title: 'Tab 1 Saved' },
			bodyMarkdown: 'Saved body',
			fullMarkdown: '---\ntitle: Tab 1 Saved\n---\n\nSaved body\n',
			autoLinkedCount: 0,
			ragHintCount: 0,
			usedLlm: false,
			sources: [],
			savedRecord: {
				filePath: 'Captured/Tab 1 Saved.md',
				outputMode: 'new-note',
				createdNewFile: true,
				savedTitle: 'Tab 1 Saved',
				savedFullMarkdown: '---\ntitle: Tab 1 Saved\n---\n\nSaved body\n',
			},
		};
		const d1: CaptureDraftResult = {
			title: 'Tab 2 Unsaved',
			frontmatter: { title: 'Tab 2 Unsaved' },
			bodyMarkdown: 'Body 2',
			fullMarkdown: '---\ntitle: Tab 2 Unsaved\n---\n\nBody 2\n',
			autoLinkedCount: 0,
			ragHintCount: 0,
			usedLlm: false,
			sources: [],
		};
		patchCaptureState({
			phase: 'review',
			batchMode: 'batch',
			batchDrafts: [d0, d1],
			activeBatchIndex: 0,
			draft: d0,
			lastSaved: d0.savedRecord ?? null,
		});

		// 탭 1을 수정한 상태에서 "남은 N개 저장" 실행
		ctrl.updateDraftBody('Edited unsaved body');
		await ctrl.saveAllBatchDrafts();

		expect(saveSpy).toHaveBeenCalledTimes(1);
		expect(saveSpy).toHaveBeenCalledWith(expect.objectContaining({ title: 'Tab 2 Unsaved' }));

		const after = getCaptureState();
		expect(after.lastSaved?.savedFullMarkdown).toBe('---\ntitle: Tab 1 Saved\n---\n\nSaved body\n');
		expect(after.draft?.savedRecord?.savedFullMarkdown).toBe(
			'---\ntitle: Tab 1 Saved\n---\n\nSaved body\n',
		);
		expect(isDraftDirtyAfterSave(after.draft, after.lastSaved)).toBe(true);
		expect(ctrl.isSessionCompletedIdle()).toBe(false);
	});

	it('#3 saveAllBatchDrafts는 outputMode(daily-note / save-only)와 dailyNoteHeading을 준수한다', async () => {
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['source-capture']),
		});
		const saveSpy = vi
			.spyOn(captureNoteWriter, 'saveCaptureNote')
			.mockImplementation(async (params) => ({
				filePath: params.outputMode === 'daily-note' ? 'Daily/2026-12-28.md' : `Captured/${params.title}.md`,
				outputMode: params.outputMode,
				createdNewFile: params.outputMode !== 'daily-note',
				insertedBlock: params.outputMode === 'daily-note' ? `### ${params.title}\n\n${params.bodyMarkdown}` : undefined,
			}));

		const plugin = makePlugin();
		plugin.settings.sourceCapture = {
			...plugin.settings.sourceCapture,
			dailyNoteHeading: '## Captures',
		};
		const ctrl = new CaptureController(plugin);
		const makeSimpleDraft = (title: string): CaptureDraftResult => ({
			title,
			frontmatter: { title },
			bodyMarkdown: `Body ${title}`,
			fullMarkdown: `---\ntitle: ${title}\n---\n\nBody ${title}\n`,
			autoLinkedCount: 0,
			ragHintCount: 0,
			usedLlm: false,
			sources: [],
		});

		// daily-note 모드: 모든 항목에 daily-note + dailyNoteHeading 전달
		patchCaptureState({
			phase: 'review',
			batchMode: 'batch',
			outputMode: 'daily-note',
			batchDrafts: [makeSimpleDraft('D1'), makeSimpleDraft('D2')],
			activeBatchIndex: 0,
			draft: makeSimpleDraft('D1'),
		});
		await ctrl.saveAllBatchDrafts();
		expect(saveSpy).toHaveBeenCalledTimes(2);
		expect(saveSpy).toHaveBeenNthCalledWith(
			1,
			expect.objectContaining({ outputMode: 'daily-note', dailyNoteHeading: '## Captures' }),
		);
		expect(saveSpy).toHaveBeenNthCalledWith(
			2,
			expect.objectContaining({ outputMode: 'daily-note', dailyNoteHeading: '## Captures' }),
		);

		// save-only 모드: 첫 번째 항목도 save-only로 저장
		saveSpy.mockClear();
		patchCaptureState({
			phase: 'review',
			batchMode: 'batch',
			outputMode: 'save-only',
			batchDrafts: [makeSimpleDraft('S1'), makeSimpleDraft('S2')],
			activeBatchIndex: 0,
			draft: makeSimpleDraft('S1'),
		});
		await ctrl.saveAllBatchDrafts();
		expect(saveSpy).toHaveBeenCalledTimes(2);
		expect(saveSpy).toHaveBeenNthCalledWith(1, expect.objectContaining({ outputMode: 'save-only' }));
		expect(saveSpy).toHaveBeenNthCalledWith(2, expect.objectContaining({ outputMode: 'save-only' }));
	});

	it('#3 daily-note 배치 저장 후 단일 Undo는 같은 파일의 다른 탭 savedRecord를 유지하고 MOC 역링크는 중복 제거한다', async () => {
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['source-capture']),
		});
		vi.spyOn(captureNoteWriter, 'undoSavedCapture').mockResolvedValue(true);
		const mocSpy = vi
			.spyOn(backlinkAppender, 'applyMocBacklinksWithApproval')
			.mockResolvedValue({ applied: ['MOC/Hub.md'], skipped: [], rejected: [] });

		const plugin = makePlugin();
		const ctrl = new CaptureController(plugin);
		const d0: CaptureDraftResult = {
			title: 'Item 1',
			frontmatter: { title: 'Item 1' },
			bodyMarkdown: 'Body 1',
			fullMarkdown: '---\ntitle: Item 1\n---\n\nBody 1\n',
			autoLinkedCount: 0,
			ragHintCount: 0,
			usedLlm: false,
			sources: [],
			savedRecord: {
				filePath: 'Daily/2026-12-28.md',
				outputMode: 'daily-note',
				createdNewFile: false,
				insertedBlock: '### Item 1\n\nBody 1',
			},
		};
		const d1: CaptureDraftResult = {
			title: 'Item 2',
			frontmatter: { title: 'Item 2' },
			bodyMarkdown: 'Body 2',
			fullMarkdown: '---\ntitle: Item 2\n---\n\nBody 2\n',
			autoLinkedCount: 0,
			ragHintCount: 0,
			usedLlm: false,
			sources: [],
			savedRecord: {
				filePath: 'Daily/2026-12-28.md',
				outputMode: 'daily-note',
				createdNewFile: false,
				insertedBlock: '### Item 2\n\nBody 2',
			},
		};
		patchCaptureState({
			phase: 'review',
			batchMode: 'batch',
			batchDrafts: [d0, d1],
			activeBatchIndex: 1,
			draft: d1,
			lastSaved: d1.savedRecord ?? null,
			mocTargets: [{ path: 'MOC/Hub.md', basename: 'Hub', sectionHeading: 'Sources' }],
		});

		// all-batch MOC 호출 시 동일 데일리노트 이름이 중복 전달되지 않음
		await ctrl.applySelectedMocBacklinks('all-batch');
		expect(mocSpy).toHaveBeenCalledTimes(1);
		expect(mocSpy.mock.calls[0]?.[2]).toEqual(['2026-12-28']);

		// 탭 2만 Undo -> 탭 1의 savedRecord는 유지됨
		await ctrl.undoLastSave();
		const after = getCaptureState();
		expect(after.batchDrafts[0]?.savedRecord).toBeDefined();
		expect(after.batchDrafts[1]?.savedRecord).toBeUndefined();
	});
});

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { TFile, type App, type WorkspaceLeaf } from 'obsidian';
import { get } from 'svelte/store';

vi.mock('svelte', async () => {
	const actual = await vi.importActual<typeof import('svelte')>('svelte');
	return {
		...actual,
		mount: vi.fn(() => ({})),
		unmount: vi.fn(async () => {}),
	};
});
import type LuminaPlugin from '../../../main';
import { DEFAULT_SETTINGS } from '../../../core/settings/defaultSettings';
import { renderCaptureSettingsSection } from '../../../core/settings/tabs/capture/CaptureSettingsSection';
import { renderMiscTab } from '../../../core/settings/tabs/MiscTab';
import type { LuminaSettingTab } from '../../../core/settings/settingTab';
import { approvalManager } from '../../../core/store/approvalStore';
import { getCaptureState, patchCaptureState, resetCaptureStore } from '../../../core/store/captureStore';
import { pendingAttachments } from '../../../core/store/chatStore';
import * as viewHelper from '../../../core/views/viewHelper';
import {
	resetEntitlementState,
	setEntitlementState,
	setReleasedFeatures,
} from '../../../core/store/entitlementStore';
import { settingsStore, syncSettingsStore } from '../../../core/store/settingsStore';
import * as localeHelpers from '../../../shared/locales/helpers';
import type { CaptureDraftResult, ExtractedSourcePayload } from '../../../shared/types/capture.types';
import { CaptureController } from '../captureController';
import { SourceCaptureManager } from '../captureManager';
import * as webExtractor from '../extractors/webExtractor';
import * as youtubeExtractor from '../extractors/youtubeExtractor';
import { applyMocBacklinksWithApproval } from '../../../core/vault/backlinkAppender';
import * as promptBuilder from '../synthesis/capturePromptBuilder';
import * as captureNoteWriter from '../writer/captureNoteWriter';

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

function makeDraft(title: string, sourceId = 's1'): CaptureDraftResult {
	const payload: ExtractedSourcePayload = {
		sourceId,
		type: 'web',
		title,
		sourceRef: `https://example.com/${sourceId}`,
		text: `Body for ${title}`,
	};
	return {
		title,
		frontmatter: { title },
		bodyMarkdown: `Body for ${title}`,
		fullMarkdown: `---\ntitle: ${title}\n---\n\nBody for ${title}\n`,
		autoLinkedCount: 0,
		ragHintCount: 0,
		usedLlm: false,
		sources: [payload],
		initialBodyMarkdown: `Body for ${title}`,
	};
}

describe('Source Capture UX 및 기능 개선 검증', () => {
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

	it('resetSession·마지막 소스 제거·외부 진입 시 유휴 완료 세션 자동 초기화를 올바르게 수행한다', async () => {
		vi.spyOn(webExtractor, 'fetchAndExtractWebPage').mockResolvedValue({
			ok: true,
			needsManualInput: false,
			metadata: { title: 'Web Title' },
			markdownText: 'Article content',
		});

		const plugin = makePlugin();
		const manager = new SourceCaptureManager(plugin);
		const ctrl = manager.getController();

		// 1) 진행 중이 아닌 완료 세션 상태 구성
		patchCaptureState({
			phase: 'review',
			sources: [
				{
					id: 'old-1',
					type: 'web',
					input: 'https://example.com/old',
					label: 'Old',
					status: 'ready',
					metadata: { title: 'Old' },
				},
			],
			draft: makeDraft('Old'),
			lastSaved: {
				filePath: 'Old.md',
				outputMode: 'new-note',
				createdNewFile: true,
			},
			mocTargets: [{ path: 'MOC.md', basename: 'MOC', sectionHeading: '자료' }],
		});
		expect(ctrl.isSessionCompletedIdle()).toBe(true);

		// 2) 옵션 없이 Studio 탭 열기 시 기존 세션 유지 (재오픈 보존)
		await manager.openStudioView();
		expect(getCaptureState().sources[0]?.id).toBe('old-1');
		expect(getCaptureState().draft?.title).toBe('Old');

		// 3) 외부 URL을 인자로 Studio 탭 열기 시 완료된 세션이면 자동 초기화 후 새 URL만 추가
		await manager.openStudioView({ initialUrl: 'https://example.com/new' });
		await vi.waitFor(() => {
			expect(getCaptureState().sources).toHaveLength(1);
		});
		expect(getCaptureState().sources[0]?.input).toBe('https://example.com/new');
		expect(getCaptureState().draft).toBeNull();
		expect(getCaptureState().lastSaved).toBeNull();
		expect(getCaptureState().mocTargets).toEqual([]);

		// 4) 마지막 소스 제거 시 잔여 초안·배너도 함께 정리
		patchCaptureState({
			draft: makeDraft('Temp'),
			lastSaved: { filePath: 'Temp.md', outputMode: 'new-note', createdNewFile: true },
		});
		const onlyId = getCaptureState().sources[0]!.id;
		ctrl.removeSource(onlyId);
		expect(getCaptureState().sources).toEqual([]);
		expect(getCaptureState().draft).toBeNull();
		expect(getCaptureState().lastSaved).toBeNull();
		expect(getCaptureState().phase).toBe('idle');

		// 5) resetSession 호출 시 모든 상태 초기화
		patchCaptureState({
			sources: [
				{
					id: 's1',
					type: 'web',
					input: 'https://example.com/1',
					label: 'One',
					status: 'ready',
					metadata: {},
				},
			],
			draft: makeDraft('One'),
		});
		ctrl.resetSession();
		expect(getCaptureState().sources).toEqual([]);
		expect(getCaptureState().draft).toBeNull();
		manager.destroy();
	});

	it('배치 모드에서 초안별 savedRecord를 보존하고 미저장 항목만 저장하며 Undo 시 기록을 지운다', async () => {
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
		const undoSpy = vi.spyOn(captureNoteWriter, 'undoSavedCapture').mockResolvedValue(true);
		const tSpy = vi.spyOn(localeHelpers, 't');

		const ctrl = new CaptureController(makePlugin());
		const d0 = makeDraft('First Note', 's0');
		const d1 = makeDraft('Second Note', 's1');
		patchCaptureState({
			phase: 'review',
			batchMode: 'batch',
			batchDrafts: [d0, d1],
			activeBatchIndex: 0,
			draft: d0,
		});

		// 1) 1번 초안만 개별 저장 -> 미저장인 2번 탭으로 자동 이동하되 직전 저장 배너(lastSaved)는 유지
		await ctrl.saveCurrentDraft();
		expect(getCaptureState().batchDrafts[0]?.savedRecord?.filePath).toBe('Captured/First Note.md');
		expect(getCaptureState().batchDrafts[1]?.savedRecord).toBeUndefined();
		expect(getCaptureState().activeBatchIndex).toBe(1);
		expect(getCaptureState().draft?.title).toBe('Second Note');
		expect(getCaptureState().lastSaved?.filePath).toBe('Captured/First Note.md');

		// 2) 2번 탭 직접 클릭 시 lastSaved는 null, 1번 탭 복귀 시 저장 상태 복원
		ctrl.setActiveBatchIndex(1);
		expect(getCaptureState().lastSaved).toBeNull();
		ctrl.setActiveBatchIndex(0);
		expect(getCaptureState().lastSaved?.filePath).toBe('Captured/First Note.md');

		// 2-1) 이미 저장된 1번 탭 수정 후 재저장(업데이트) 시에는 2번으로 튀지 않고 1번 탭에 머무름
		const updateSpy = vi
			.spyOn(captureNoteWriter, 'updateSavedCaptureNote')
			.mockResolvedValue({
				filePath: 'Captured/First Note.md',
				outputMode: 'save-only',
				createdNewFile: true,
			});
		ctrl.updateDraftBody('Updated First Body');
		await ctrl.saveCurrentDraft();
		expect(updateSpy).toHaveBeenCalledTimes(1);
		expect(getCaptureState().activeBatchIndex).toBe(0);
		expect(getCaptureState().draft?.title).toBe('First Note');

		// 3) 모두 저장(남은 항목 저장) 호출 시 미저장인 2번만 저장
		saveSpy.mockClear();
		await ctrl.saveAllBatchDrafts();
		expect(saveSpy).toHaveBeenCalledTimes(1);
		expect(saveSpy).toHaveBeenCalledWith(expect.objectContaining({ title: 'Second Note' }));
		expect(getCaptureState().batchDrafts[1]?.savedRecord?.filePath).toBe('Captured/Second Note.md');

		// 4) 이미 모두 저장된 상태에서 재호출 시 저장하지 않고 안내 토스트 호출
		saveSpy.mockClear();
		await ctrl.saveAllBatchDrafts();
		expect(saveSpy).not.toHaveBeenCalled();
		expect(tSpy).toHaveBeenCalledWith('sourceCapture.notices.allBatchAlreadySaved');

		// 5) Undo 시 해당 배치 초안의 savedRecord 제거
		await ctrl.undoLastSave();
		expect(undoSpy).toHaveBeenCalledTimes(1);
		expect(getCaptureState().lastSaved).toBeNull();
		expect(getCaptureState().batchDrafts.every((d) => !d.savedRecord)).toBe(true);
	});

	it('배치 개별 저장은 다음 미저장 탭으로 순환 이동하고, 마지막 항목 저장 시 현재 탭에 머무른다', async () => {
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['source-capture']),
		});
		vi.spyOn(captureNoteWriter, 'saveCaptureNote').mockImplementation(async (params) => ({
			filePath: `Captured/${params.title}.md`,
			outputMode: params.outputMode,
			createdNewFile: true,
		}));

		const ctrl = new CaptureController(makePlugin());
		const d0 = makeDraft('Note 1', 's0');
		const d1 = makeDraft('Note 2', 's1');
		const d2 = makeDraft('Note 3', 's2');
		patchCaptureState({
			phase: 'review',
			batchMode: 'batch',
			batchDrafts: [d0, d1, d2],
			activeBatchIndex: 2,
			draft: d2,
		});

		// 3번 저장 -> 뒤쪽 미저장 없으므로 앞쪽 1번(index 0)으로 순환 이동
		await ctrl.saveCurrentDraft();
		expect(getCaptureState().activeBatchIndex).toBe(0);
		expect(getCaptureState().draft?.title).toBe('Note 1');
		expect(getCaptureState().lastSaved?.filePath).toBe('Captured/Note 3.md');

		// 1번 저장 -> 2번(index 1)으로 이동
		await ctrl.saveCurrentDraft();
		expect(getCaptureState().activeBatchIndex).toBe(1);
		expect(getCaptureState().draft?.title).toBe('Note 2');
		expect(getCaptureState().lastSaved?.filePath).toBe('Captured/Note 1.md');

		// 마지막 남은 2번 저장 -> 더 이상 미저장 없으므로 2번(index 1)에 그대로 머무름
		await ctrl.saveCurrentDraft();
		expect(getCaptureState().activeBatchIndex).toBe(1);
		expect(getCaptureState().draft?.title).toBe('Note 2');
		expect(getCaptureState().lastSaved?.filePath).toBe('Captured/Note 2.md');
	});

	it('applyMocBacklinksWithApproval은 실제 승인이 필요한 대상이 있을 때만 onApprovalStart를 호출한다', async () => {
		const mocFile = new TFile();
		mocFile.path = 'MOC/AI.md';
		mocFile.basename = 'AI';

		const app = {
			vault: {
				getAbstractFileByPath: vi.fn(() => mocFile),
				read: vi.fn().mockResolvedValue('# AI\n## 자료\n- [[Already Linked]]\n'),
				modify: vi.fn(),
			},
		} as unknown as App;

		const reqSpy = vi
			.spyOn(approvalManager, 'requestApproval')
			.mockResolvedValue({ approved: true, content: '# AI\n## 자료\n- [[Already Linked]]\n- [[New Note]]\n' });

		// 1) 이미 링크되어 모두 스킵되는 경우 onApprovalStart 미호출
		const onStartSkipped = vi.fn();
		const resSkipped = await applyMocBacklinksWithApproval(
			app,
			[{ path: 'MOC/AI.md', basename: 'AI', sectionHeading: '자료' }],
			'Already Linked',
			undefined,
			{ onApprovalStart: onStartSkipped },
		);
		expect(resSkipped.skipped).toEqual(['MOC/AI.md']);
		expect(onStartSkipped).not.toHaveBeenCalled();
		expect(reqSpy).not.toHaveBeenCalled();

		// 2) 실제 Diff 승인이 열릴 때 1회 호출
		const onStartOpened = vi.fn();
		const resApplied = await applyMocBacklinksWithApproval(
			app,
			[{ path: 'MOC/AI.md', basename: 'AI', sectionHeading: '자료' }],
			'New Note',
			undefined,
			{ onApprovalStart: onStartOpened },
		);
		expect(resApplied.applied).toEqual(['MOC/AI.md']);
		expect(onStartOpened).toHaveBeenCalledTimes(1);
	});

	it('CaptureSettingsSection은 아코디언 카드로 렌더링되고 통합 리본 칩은 캡처 번역 키를 사용한다', () => {
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['source-capture']),
		});
		const plugin = makePlugin();
		const container = document.createElement('div');
		const tab = {
			plugin,
			app: plugin.app,
			sectionHeading: vi.fn(),
			saveAndSync: vi.fn().mockResolvedValue(undefined),
			refreshDisplay: vi.fn(),
			getSystemLocale: vi.fn(() => 'en'),
		} as unknown as LuminaSettingTab;

		renderCaptureSettingsSection(tab, container);
		const accordionTitle = container.querySelector('.lumina-capture-accordion .lumina-accordion-card__title')?.textContent ?? '';
		const firstSettingName = container.querySelector('.setting-item-name')?.textContent ?? '';
		expect(accordionTitle).toBe(localeHelpers.t('sourceCapture.settings.heading'));
		expect(firstSettingName).toBe(localeHelpers.t('sourceCapture.settings.defaultFolder.name'));

		const miscContainer = document.createElement('div');
		renderMiscTab(tab, miscContainer);
		const captureChip = miscContainer.querySelector('[data-ribbon-chip="capture"] .lumina-ribbon-chip__label')?.textContent ?? '';
		expect(captureChip).toBe(localeHelpers.t('settings.misc.ribbonIcons.capture'));
	});

	it('updateDraftFrontmatter는 프론트매터·제목·fullMarkdown을 동기화한다', () => {
		const ctrl = new CaptureController(makePlugin());
		patchCaptureState({
			phase: 'review',
			draft: makeDraft('Original Title'),
			batchDrafts: [makeDraft('Original Title')],
			activeBatchIndex: 0,
		});

		ctrl.updateDraftFrontmatter({
			title: 'Updated YAML Title',
			tags: ['source-capture', 'ai'],
		});

		const state = getCaptureState();
		expect(state.draft?.title).toBe('Updated YAML Title');
		expect(state.draft?.frontmatter.tags).toEqual(['source-capture', 'ai']);
		expect(state.draft?.fullMarkdown).toContain('Updated YAML Title');
		expect(state.batchDrafts[0]?.title).toBe('Updated YAML Title');
	});

	it('regenerateWithInstruction은 이전 초안 스냅샷을 저장하고 restorePreviousDraft로 복원한다', async () => {
		const ctrl = new CaptureController(makePlugin());
		const initial = makeDraft('Initial Title', 's1');
		initial.bodyMarkdown = 'User manually edited content';
		initial.fullMarkdown = '---\ntitle: Initial Title\n---\n\nUser manually edited content\n';

		const priv = ctrl as unknown as { lastPayloads: ExtractedSourcePayload[] };
		priv.lastPayloads = initial.sources;

		patchCaptureState({
			phase: 'review',
			templateId: 'clipping',
			draft: initial,
			batchDrafts: [initial],
			activeBatchIndex: 0,
		});

		vi.spyOn(promptBuilder, 'buildClippingMarkdownBody').mockReturnValue('Refined body');

		await ctrl.regenerateWithInstruction('Shorter');
		const afterRefine = getCaptureState();
		expect(afterRefine.draft?.bodyMarkdown).toBe('Refined body');
		expect(afterRefine.draft?.previousDraftSnapshot?.bodyMarkdown).toBe(
			'User manually edited content',
		);

		ctrl.restorePreviousDraft();
		const restored = getCaptureState();
		expect(restored.draft?.bodyMarkdown).toBe('User manually edited content');
		expect(restored.draft?.previousDraftSnapshot).toBeUndefined();
	});

	it('moveSource 순서 변경·중복 소스 Notice·재생목록 로딩 상태 및 취소가 동작한다', async () => {
		setEntitlementState({
			tier: 'free',
			status: 'active',
			enabledFeatures: new Set(['source-capture']),
		});
		const tSpy = vi.spyOn(localeHelpers, 't');
		const ctrl = new CaptureController(makePlugin());

		// 1) moveSource: 순서 변경 시 lastPayloads 무효화 및 Free 잠금 재계산
		const priv = ctrl as unknown as { lastPayloads: ExtractedSourcePayload[] };
		priv.lastPayloads = [{ sourceId: 's1', type: 'web', title: '1', sourceRef: 'a', text: 'x' }];
		patchCaptureState({
			sources: [
				{
					id: 's1',
					type: 'web',
					input: 'https://example.com/1',
					label: 'First',
					status: 'ready',
					metadata: {},
					lockedByFreeTier: false,
				},
				{
					id: 's2',
					type: 'web',
					input: 'https://example.com/2',
					label: 'Second',
					status: 'ready',
					metadata: {},
					lockedByFreeTier: false,
				},
				{
					id: 's3',
					type: 'web',
					input: 'https://example.com/3',
					label: 'Third',
					status: 'ready',
					metadata: {},
					lockedByFreeTier: true,
				},
			],
		});

		ctrl.moveSource('s3', -1);
		expect(priv.lastPayloads).toEqual([]);
		expect(getCaptureState().sources.map((s) => s.id)).toEqual(['s1', 's3', 's2']);
		expect(getCaptureState().sources.map((s) => Boolean(s.lockedByFreeTier))).toEqual([false, false, true]);

		// 2) 중복 URL/파일 추가 시 건너뜀 Notice 키 호출
		await ctrl.addUrlInput('https://example.com/1');
		expect(tSpy).toHaveBeenCalledWith('sourceCapture.notices.duplicateSkipped', { count: 1 });

		const dupVaultFile = new TFile();
		dupVaultFile.path = 'Docs/sample.pdf';
		dupVaultFile.basename = 'sample';
		dupVaultFile.extension = 'pdf';
		patchCaptureState({
			sources: [
				{
					id: 'pdf-1',
					type: 'pdf',
					input: 'Docs/sample.pdf',
					vaultPath: 'Docs/sample.pdf',
					label: 'sample',
					status: 'ready',
					metadata: {},
				},
			],
		});
		await ctrl.addVaultFile(dupVaultFile);
		expect(tSpy).toHaveBeenCalledWith('sourceCapture.notices.duplicateSkipped', { count: 1 });

		// 3) 재생목록 로딩 상태 토글 및 cancelPlaylistLoad
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['source-capture']),
		});
		let rejectPlaylist: ((reason?: unknown) => void) | undefined;
		vi.spyOn(youtubeExtractor, 'fetchYouTubePlaylistVideos').mockImplementation(
			(_id, opts) =>
				new Promise((_resolve, reject) => {
					rejectPlaylist = reject;
					opts?.signal?.addEventListener('abort', () => {
						reject(new Error('aborted'));
					});
				}),
		);

		const loadPromise = ctrl.addUrlInput('https://www.youtube.com/playlist?list=PLloading123');
		await vi.waitFor(() => {
			expect(getCaptureState().isLoadingPlaylist).toBe(true);
		});
		ctrl.cancelPlaylistLoad();
		expect(getCaptureState().isLoadingPlaylist).toBe(false);
		rejectPlaylist?.(new Error('aborted'));
		await loadPromise;
		expect(getCaptureState().isLoadingPlaylist).toBe(false);
	});

	it('syncSettingsStore는 sourceCapture 설정 변경을 스토어에 전파한다', () => {
		const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as LuminaPlugin['settings'];
		settings.sourceCapture = {
			defaultFolder: 'Captures',
			defaultTemplate: 'lecture',
			llmProviderId: 'openai',
			llmModelId: 'gpt-5-mini',
		};
		syncSettingsStore(settings);
		const synced = get(settingsStore);
		expect(synced?.sourceCapture?.defaultFolder).toBe('Captures');
		expect(synced?.sourceCapture?.llmModelId).toBe('gpt-5-mini');
	});

	it('addUrlInput(단일 URL 및 재생목록)은 normalizeSourceKey 기준으로 중복 소스를 건너뛴다', async () => {
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['source-capture']),
		});
		vi.spyOn(webExtractor, 'fetchAndExtractWebPage').mockResolvedValue({
			ok: true,
			needsManualInput: false,
			metadata: { title: 'Post' },
			markdownText: 'Body',
		});
		vi.spyOn(youtubeExtractor, 'prefetchYouTubeMeta').mockResolvedValue({
			cached: {
				videoId: 'abc12345678',
				title: 'Video',
				tracks: [],
			},
			hasCaptions: true,
			metadata: { title: 'Video', captionLanguages: [] },
		});
		const tSpy = vi.spyOn(localeHelpers, 't');

		const ctrl = new CaptureController(makePlugin());
		patchCaptureState({
			sources: [
				{
					id: 'yt-existing',
					type: 'youtube',
					input: 'https://youtu.be/dQw4w9WgXcQ',
					label: 'Existing YT',
					status: 'ready',
					metadata: {},
				},
				{
					id: 'web-existing',
					type: 'web',
					input: 'https://example.com/post',
					label: 'Existing Web',
					status: 'ready',
					metadata: {},
				},
			],
		});

		// 1) YouTube 다른 URL 형식 + 트래킹 파라미터
		await ctrl.addUrlInput('https://www.youtube.com/watch?v=dQw4w9WgXcQ&si=track123');
		expect(getCaptureState().sources).toHaveLength(2);
		expect(tSpy).toHaveBeenCalledWith('sourceCapture.notices.duplicateSkipped', { count: 1 });

		// 2) 일반 웹 URL 끝 슬래시·트래킹 파라미터·해시 차이
		await ctrl.addUrlInput('https://example.com/post/?utm_source=x#section');
		expect(getCaptureState().sources).toHaveLength(2);
		expect(tSpy).toHaveBeenCalledWith('sourceCapture.notices.duplicateSkipped', { count: 1 });

		// 3) 재생목록에 이미 대기열에 있는 영상이 포함된 경우 중복 항목만 제외하고 신규 항목만 추가
		vi.spyOn(youtubeExtractor, 'fetchYouTubePlaylistVideos').mockResolvedValue([
			{
				videoId: 'dQw4w9WgXcQ',
				title: 'Existing YT',
				url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
			},
			{
				videoId: 'abc12345678',
				title: 'New YT',
				url: 'https://www.youtube.com/watch?v=abc12345678',
			},
		]);
		await ctrl.addUrlInput('https://www.youtube.com/playlist?list=PLnormalize123');
		expect(getCaptureState().sources).toHaveLength(3);
		expect(getCaptureState().sources[2]?.input).toBe('https://www.youtube.com/watch?v=abc12345678');
		expect(tSpy).toHaveBeenCalledWith('sourceCapture.notices.duplicateSkipped', { count: 1 });
	});

	it('배치 저장 후 askSavedNoteInChat 호출 시 배치 전체 노트를 첨부하고 개별 탭 전환 시 해당 노트만 첨부한다', async () => {
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['source-capture']),
		});
		pendingAttachments.set([]);

		const file1 = new TFile();
		file1.path = 'Captured/Batch One.md';
		file1.name = 'Batch One.md';
		file1.extension = 'md';

		const file2 = new TFile();
		file2.path = 'Captured/Batch Two.md';
		file2.name = 'Batch Two.md';
		file2.extension = 'md';

		const plugin = makePlugin();
		(plugin.app.vault.getAbstractFileByPath as ReturnType<typeof vi.fn>) = vi.fn((p: string) => {
			if (p === file1.path) return file1;
			if (p === file2.path) return file2;
			return null;
		});

		vi.spyOn(viewHelper, 'activateView').mockResolvedValue(undefined);
		vi.spyOn(captureNoteWriter, 'saveCaptureNote').mockImplementation(async (params) => ({
			filePath: `Captured/${params.title}.md`,
			outputMode: params.outputMode,
			createdNewFile: true,
		}));

		const ctrl = new CaptureController(plugin);
		const d1 = makeDraft('Batch One', 's1');
		const d2 = makeDraft('Batch Two', 's2');
		patchCaptureState({
			phase: 'review',
			batchMode: 'batch',
			batchDrafts: [d1, d2],
			activeBatchIndex: 0,
			draft: d1,
		});

		await ctrl.saveAllBatchDrafts();
		await ctrl.askSavedNoteInChat();

		expect(get(pendingAttachments).map((a) => a.path)).toEqual([
			'Captured/Batch One.md',
			'Captured/Batch Two.md',
		]);

		pendingAttachments.set([]);
		ctrl.setActiveBatchIndex(1);
		await ctrl.askSavedNoteInChat();
		expect(get(pendingAttachments).map((a) => a.path)).toEqual(['Captured/Batch Two.md']);

		// #4 탭 전환 후에도 all-batch 스코프로 전체 배치 노트를 첨부할 수 있음
		pendingAttachments.set([]);
		await ctrl.askSavedNoteInChat('all-batch');
		expect(get(pendingAttachments).map((a) => a.path)).toEqual([
			'Captured/Batch One.md',
			'Captured/Batch Two.md',
		]);

		pendingAttachments.set([]);
	});

	it('#2 저장 후 재편집된 단일/배치 초안은 isSessionCompletedIdle이 false를 반환해 외부 진입 시 자동 초기화되지 않는다', async () => {
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['source-capture']),
		});
		const plugin = makePlugin();
		const manager = new SourceCaptureManager(plugin);
		const ctrl = manager.getController();
		vi.spyOn(viewHelper, 'activateMainView').mockResolvedValue(undefined);

		// 1) 단일 초안 저장 후 수정
		const single = makeDraft('Single', 's1');
		const savedSingle = {
			...single,
			savedRecord: {
				filePath: 'Single.md',
				outputMode: 'new-note' as const,
				createdNewFile: true,
				savedTitle: single.title,
				savedFullMarkdown: single.fullMarkdown,
			},
		};
		patchCaptureState({
			phase: 'review',
			sources: [
				{
					id: 's1',
					type: 'web',
					input: 'https://example.com/single',
					label: 'Single',
					status: 'ready',
					metadata: { title: 'Single' },
				},
			],
			draft: savedSingle,
			batchDrafts: [savedSingle],
			lastSaved: savedSingle.savedRecord,
		});
		expect(ctrl.isSessionCompletedIdle()).toBe(true);

		ctrl.updateDraftBody('Modified after save');
		expect(ctrl.isSessionCompletedIdle()).toBe(false);

		const resetSpy = vi.spyOn(ctrl, 'resetSession');
		vi.spyOn(ctrl, 'addUrlInput').mockResolvedValue(undefined);
		await manager.openStudioView({ initialUrl: 'https://example.com/incoming' });
		expect(resetSpy).not.toHaveBeenCalled();

		// 2) 배치 초안 모두 저장 후 탭 1 수정, 탭 2로 이동 -> 여전히 false
		const d0 = {
			...makeDraft('One', 's1'),
			savedRecord: {
				filePath: 'One.md',
				outputMode: 'new-note' as const,
				createdNewFile: true,
				savedTitle: 'One',
				savedFullMarkdown: makeDraft('One', 's1').fullMarkdown,
			},
		};
		const d1 = {
			...makeDraft('Two', 's2'),
			savedRecord: {
				filePath: 'Two.md',
				outputMode: 'save-only' as const,
				createdNewFile: true,
				savedTitle: 'Two',
				savedFullMarkdown: makeDraft('Two', 's2').fullMarkdown,
			},
		};
		patchCaptureState({
			batchMode: 'batch',
			batchDrafts: [d0, d1],
			activeBatchIndex: 0,
			draft: d0,
			lastSaved: d0.savedRecord,
		});
		expect(ctrl.isSessionCompletedIdle()).toBe(true);

		ctrl.updateDraftBody('Edited tab 1');
		ctrl.setActiveBatchIndex(1);
		expect(ctrl.isSessionCompletedIdle()).toBe(false);

		manager.destroy();
	});
});

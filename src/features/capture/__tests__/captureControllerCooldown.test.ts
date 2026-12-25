import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Modal, Notice, TFile, requestUrl, type App } from 'obsidian';
import type LuminaPlugin from '../../../main';
import { DEFAULT_SETTINGS } from '../../../core/settings/defaultSettings';
import { getCaptureState, patchCaptureState, resetCaptureStore } from '../../../core/store/captureStore';
import { resetEntitlementState, setEntitlementState, setReleasedFeatures } from '../../../core/store/entitlementStore';
import { sessionModelId, sessionProviderId } from '../../../core/store/chatStore';
import * as proUpgradeModal from '../../../shared/utils/proUpgradeModal';
import { CaptureController } from '../captureController';
import {
	resolveCaptureLlmProviderAndModel,
	resolveSourceCapturePreferences,
} from '../capturePreferences';
import * as backlinkAppender from '../../../core/vault/backlinkAppender';

describe('CaptureController Pro 쿨다운 및 토스트 UX', () => {
	beforeEach(() => {
		vi.useFakeTimers();
		resetEntitlementState();
		setReleasedFeatures(['source-capture']);
		resetCaptureStore();
		proUpgradeModal.resetProUpgradeModalCooldown();
	});

	afterEach(() => {
		vi.useRealTimers();
		proUpgradeModal.resetProUpgradeModalCooldown();
		resetCaptureStore();
		resetEntitlementState();
		vi.restoreAllMocks();
	});

	function createController(): CaptureController {
		const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as LuminaPlugin['settings'];
		const plugin = {
			app: {} as unknown as App,
			settings,
		} as unknown as LuminaPlugin;
		return new CaptureController(plugin);
	}

	it('무료 티어에서 setBatchMode("batch")는 첫 회에만 모달을 열고 닫은 뒤 5분 쿨다운 동안은 토스트로 전환된다', () => {
		const opened: Modal[] = [];
		const openSpy = vi.spyOn(Modal.prototype, 'open').mockImplementation(function (this: Modal) {
			opened.push(this);
			this.onOpen();
		});
		const origCreateFrag = globalThis.createFragment;
		const capturedFragments: DocumentFragment[] = [];
		vi.spyOn(globalThis, 'createFragment').mockImplementation((cb) => {
			const frag = origCreateFrag(cb);
			capturedFragments.push(frag);
			return frag;
		});

		const controller = createController();

		// 1) 첫 시도는 Pro 모달 오픈
		controller.setBatchMode('batch');
		expect(openSpy).toHaveBeenCalledTimes(1);
		expect(opened).toHaveLength(1);
		expect(capturedFragments).toHaveLength(0);

		// 모달 닫기 -> 5분 쿨다운 시작
		opened[0]?.close();

		// 2) 쿨다운 이내 재시도는 모달 대신 토스트 안내
		vi.advanceTimersByTime(60 * 1000);
		controller.setBatchMode('batch');
		expect(openSpy).toHaveBeenCalledTimes(1);
		expect(capturedFragments).toHaveLength(1);
		expect(capturedFragments[0].querySelector('.lumina-pro-notice-msg')?.textContent).toContain('✦');
	});

	it('무료 티어에서도 setPdfPageRange 입력 시 토스트 차단 없이 범위를 반영하고 10p 이하이면 잠금을 해제한다', () => {
		const openModalSpy = vi.spyOn(proUpgradeModal, 'openProUpgradeModal').mockImplementation(() => {});
		const notifySpy = vi.spyOn(proUpgradeModal, 'notifyProFeatureLocked').mockImplementation(() => {});

		patchCaptureState({
			sources: [
				{
					id: 'src-1',
					type: 'pdf',
					input: 'Docs/long.pdf',
					label: 'long',
					status: 'ready',
					metadata: { numPages: 100 },
					lockedByFreeTier: true,
				},
			],
		});

		const controller = createController();
		controller.setPdfPageRange('src-1', 1, 10);

		expect(openModalSpy).not.toHaveBeenCalled();
		expect(notifySpy).not.toHaveBeenCalled();
		expect(getCaptureState().sources[0]?.startPage).toBe(1);
		expect(getCaptureState().sources[0]?.endPage).toBe(10);
		expect(getCaptureState().sources[0]?.lockedByFreeTier).toBe(false);
		expect(Notice).toBeDefined();
	});

	it('소스 제거·수동 본문·자막 언어·PDF 페이지 범위 변경 시 lastPayloads 캐시를 무효화한다', () => {
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['source-capture']),
		});
		const controller = createController();
		const priv = controller as unknown as { lastPayloads: Array<{ sourceId: string }> };

		priv.lastPayloads = [{ sourceId: 's1' }];
		controller.removeSource('s1');
		expect(priv.lastPayloads).toEqual([]);

		priv.lastPayloads = [{ sourceId: 's1' }];
		controller.updateManualText('s1', 'updated text');
		expect(priv.lastPayloads).toEqual([]);

		priv.lastPayloads = [{ sourceId: 's1' }];
		controller.selectCaptionLang('s1', 'ko');
		expect(priv.lastPayloads).toEqual([]);

		priv.lastPayloads = [{ sourceId: 's1' }];
		controller.setPdfPageRange('s1', 1, 3);
		expect(priv.lastPayloads).toEqual([]);
	});

	it('YouTube 재생목록 조회 실패 시 Unhandled Rejection 없이 오류를 기록하고 정리한다', async () => {
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['source-capture']),
		});
		vi.mocked(requestUrl).mockImplementation(() => {
			return Promise.reject(new Error('Network down')) as unknown as ReturnType<typeof requestUrl>;
		});

		const controller = createController();
		await expect(
			controller.addUrlInput('https://www.youtube.com/playlist?list=PLfail123'),
		).resolves.toBeUndefined();
	});

	it('saveAllBatchDrafts 도중 중간 실패 시에도 이미 생성된 노트를 lastSaved에 남겨 Undo할 수 있다', async () => {
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['source-capture']),
		});

		const createdFile = new TFile();
		createdFile.path = 'First.md';
		createdFile.extension = 'md';

		let createCount = 0;
		const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as LuminaPlugin['settings'];
		const plugin = {
			app: {
				vault: {
					getAbstractFileByPath: vi.fn(() => null),
					createFolder: vi.fn().mockResolvedValue(undefined),
					create: vi.fn(async () => {
						createCount++;
						if (createCount === 1) return createdFile;
						throw new Error('Disk full');
					}),
				},
				workspace: {
					getLeaf: vi.fn(() => ({ openFile: vi.fn().mockResolvedValue(undefined) })),
				},
			} as unknown as App,
			settings,
		} as unknown as LuminaPlugin;

		const controller = new CaptureController(plugin);
		patchCaptureState({
			batchDrafts: [
				{
					title: 'First',
					frontmatter: { title: 'First' },
					bodyMarkdown: '# 1',
					fullMarkdown: '# 1',
					autoLinkedCount: 0,
					ragHintCount: 0,
					usedLlm: false,
					sources: [],
				},
				{
					title: 'Second',
					frontmatter: { title: 'Second' },
					bodyMarkdown: '# 2',
					fullMarkdown: '# 2',
					autoLinkedCount: 0,
					ragHintCount: 0,
					usedLlm: false,
					sources: [],
				},
			],
		});

		await controller.saveAllBatchDrafts();
		expect(getCaptureState().lastSaved?.filePath).toBe('First.md');
		expect(getCaptureState().errorMessage).toContain('Disk full');
	});

	it('addExternalFile은 동일한 외부 파일(이름·크기·수정시각)의 중복 추가를 무시한다', async () => {
		const controller = createController();
		const fakeFile = new File(['hello'], 'paper.docx', {
			type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
			lastModified: 123456789,
		});
		await controller.addExternalFile(fakeFile);
		await controller.addExternalFile(fakeFile);
		expect(getCaptureState().sources).toHaveLength(1);
	});

	it('applySelectedMocBacklinks는 중복 실행을 방지하고 AbortSignal을 전달해 destroy 시 즉시 중단한다', async () => {
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['source-capture']),
		});

		let receivedSignal: AbortSignal | undefined;
		const deferred: {
			resolve?: (v: { applied: string[]; skipped: string[]; rejected: string[] }) => void;
		} = {};
		const applySpy = vi.spyOn(backlinkAppender, 'applyMocBacklinksWithApproval').mockImplementation(
			(_app, _targets, _names, signal) => {
				receivedSignal = signal;
				return new Promise((resolve) => {
					deferred.resolve = resolve;
				});
			},
		);

		const controller = createController();
		patchCaptureState({
			lastSaved: { filePath: 'Note.md', outputMode: 'new-note', createdNewFile: true },
			mocTargets: [{ path: 'MOC.md', basename: 'MOC', sectionHeading: '자료' }],
		});

		const firstRun = controller.applySelectedMocBacklinks();
		await controller.applySelectedMocBacklinks();
		expect(applySpy).toHaveBeenCalledTimes(1);
		expect(getCaptureState().isApplyingMoc).toBe(true);
		expect(receivedSignal?.aborted).toBe(false);

		controller.destroy();
		expect(receivedSignal?.aborted).toBe(true);
		deferred.resolve?.({ applied: [], skipped: [], rejected: [] });
		await firstRun;
		expect(getCaptureState().isApplyingMoc).toBe(false);
	});

	it('resolveCaptureLlmProviderAndModel은 미지정 시 비-추론 활성 채팅 모델을 Task 모델보다 우선 선택한다', () => {
		const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as LuminaPlugin['settings'];
		settings.connections.providers = [
			{
				id: 'openai',
				name: 'OpenAI',
				type: 'openai',
				enabled: true,
				isVerified: true,
				apiKey: 'k',
				availableModels: ['gpt-5', 'gpt-5-mini'],
			} as unknown as LuminaPlugin['settings']['connections']['providers'][number],
		];
		settings.connections.taskProviderId = 'openai';
		settings.connections.taskModelId = 'gpt-5-mini';

		sessionProviderId.set('openai');
		sessionModelId.set('gpt-5');

		const plugin = { settings } as unknown as LuminaPlugin;
		const prefs = resolveSourceCapturePreferences(settings);
		const picked = resolveCaptureLlmProviderAndModel(plugin, prefs);
		expect(picked?.modelId).toBe('gpt-5');

		sessionProviderId.set(null);
		sessionModelId.set(null);
	});
});

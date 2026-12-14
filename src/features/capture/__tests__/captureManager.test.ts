import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { TFile, type Workspace } from 'obsidian';
import type LuminaPlugin from '../../../main';
import { DEFAULT_SETTINGS } from '../../../core/settings/defaultSettings';
import {
	getCaptureState,
	patchCaptureState,
	resetCaptureStore,
} from '../../../core/store/captureStore';
import {
	resetEntitlementState,
	setReleasedFeatures,
} from '../../../core/store/entitlementStore';
import * as viewHelper from '../../../core/views/viewHelper';
import { SOURCE_CAPTURE_VIEW_TYPE } from '../../../shared/constants/viewTypes';
import type { CaptureDraftResult } from '../../../shared/types/capture.types';
import { SourceCaptureManager } from '../captureManager';
import * as youtubeExtractor from '../extractors/youtubeExtractor';
import { SourceCaptureModal } from '../ui/SourceCaptureModal';

vi.mock('svelte', async () => {
	const actual = await vi.importActual<typeof import('svelte')>('svelte');
	return {
		...actual,
		mount: vi.fn(() => ({})),
		unmount: vi.fn(async () => {}),
	};
});

function createManagerPlugin(): LuminaPlugin {
	const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as LuminaPlugin['settings'];
	return {
		app: {
			vault: {
				getFiles: () => [],
				getMarkdownFiles: () => [],
				getAbstractFileByPath: () => null,
			},
			workspace: {
				getLeavesOfType: () => [],
				getLeaf: vi.fn(),
				revealLeaf: vi.fn(),
			} as unknown as Workspace,
		},
		settings,
	} as unknown as LuminaPlugin;
}

function makeDummyDraft(): CaptureDraftResult {
	return {
		title: 'Saved Draft',
		frontmatter: { title: 'Saved Draft' },
		bodyMarkdown: 'Body',
		fullMarkdown: '---\ntitle: Saved Draft\n---\n\nBody',
		autoLinkedCount: 0,
		ragHintCount: 0,
		usedLlm: false,
		sources: [],
	};
}

describe('SourceCaptureManager', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		resetCaptureStore();
		resetEntitlementState();
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	it('init과 getController는 단일 컨트롤러를 생성·재사용하고 destroy 후 init은 무시된다', () => {
		const manager = new SourceCaptureManager(createManagerPlugin());
		manager.init();
		const ctrl1 = manager.getController();
		manager.init();
		const ctrl2 = manager.getController();

		expect(ctrl1).toBe(ctrl2);
		expect(manager.hasActiveModal()).toBe(false);

		manager.destroy();
		// destroy 이후 init 재호출 시 컨트롤러를 재생성하지 않음
		const ctrlDestroySpy = vi.spyOn(ctrl1, 'destroy');
		manager.init();
		expect(ctrlDestroySpy).not.toHaveBeenCalled();
	});

	it('openCaptureModal은 권한이 없거나 파괴된 상태에서 모달을 열지 않는다', () => {
		const openSpy = vi.spyOn(SourceCaptureModal.prototype, 'open');
		const manager = new SourceCaptureManager(createManagerPlugin());

		setReleasedFeatures([]);
		manager.openCaptureModal({ initialUrl: 'https://example.com' });
		expect(openSpy).not.toHaveBeenCalled();
		expect(manager.hasActiveModal()).toBe(false);

		resetEntitlementState();
		manager.destroy();
		manager.openCaptureModal({ initialUrl: 'https://example.com' });
		expect(openSpy).not.toHaveBeenCalled();
	});

	it('openCaptureModal은 유휴 완료 세션 초기화, defaultOutputMode 조건부 반영, 초기 소스 추가를 처리한다', () => {
		const plugin = createManagerPlugin();
		const manager = new SourceCaptureManager(plugin);
		const ctrl = manager.getController();
		const resetSpy = vi.spyOn(ctrl, 'resetSession');
		const syncSpy = vi.spyOn(ctrl, 'syncInitialPreferences');
		const refreshSpy = vi.spyOn(ctrl, 'refreshFreeLockFlags');
		const addUrlSpy = vi.spyOn(ctrl, 'addUrlInput').mockResolvedValue();
		const addVaultSpy = vi.spyOn(ctrl, 'addVaultFile').mockResolvedValue();
		vi.spyOn(SourceCaptureModal.prototype, 'open').mockImplementation(function (this: SourceCaptureModal) {
			this.onOpen();
		});

		// 1) 유휴 완료 세션 + initialUrl -> resetSession 호출 + defaultOutputMode 반영
		vi.spyOn(ctrl, 'isSessionCompletedIdle').mockReturnValueOnce(true);
		const pdfFile = Object.assign(new TFile(), {
			path: 'Papers/a.pdf',
			name: 'a.pdf',
			extension: 'pdf',
		});
		manager.openCaptureModal({
			initialUrl: 'https://example.com/a',
			vaultFile: pdfFile,
			defaultOutputMode: 'cursor-insert',
		});

		expect(resetSpy).toHaveBeenCalledTimes(1);
		expect(addUrlSpy).toHaveBeenCalledWith('https://example.com/a');
		expect(addVaultSpy).toHaveBeenCalledWith(pdfFile);
		expect(getCaptureState().outputMode).toBe('cursor-insert');
		expect(manager.hasActiveModal()).toBe(true);

		// 2) phase가 generating이거나 draft가 있으면 defaultOutputMode를 덮어쓰지 않고 기존 모달을 닫는다
		syncSpy.mockClear();
		refreshSpy.mockClear();
		vi.spyOn(ctrl, 'isSessionCompletedIdle').mockReturnValueOnce(false);
		const closeSpy = vi.spyOn(SourceCaptureModal.prototype, 'close');
		patchCaptureState({
			phase: 'generating',
			outputMode: 'new-note',
			draft: makeDummyDraft(),
		});
		manager.openCaptureModal({ defaultOutputMode: 'save-only' });

		expect(syncSpy).toHaveBeenCalledTimes(1);
		expect(refreshSpy).toHaveBeenCalledTimes(1);
		expect(closeSpy).toHaveBeenCalledTimes(1);
		expect(getCaptureState().outputMode).toBe('new-note');
	});

	it('openCaptureModal의 Studio 확장 콜백은 openStudioView를 호출한다', async () => {
		const plugin = createManagerPlugin();
		const manager = new SourceCaptureManager(plugin);
		const openStudioSpy = vi.spyOn(manager, 'openStudioView').mockResolvedValue();

		let capturedOnExpand: (() => void) | undefined;
		vi.spyOn(SourceCaptureModal.prototype, 'open').mockImplementation(function (this: SourceCaptureModal) {
			capturedOnExpand = (this as unknown as { onExpandToStudioCallback?: () => void }).onExpandToStudioCallback;
		});

		manager.openCaptureModal();
		capturedOnExpand?.();
		expect(openStudioSpy).toHaveBeenCalledTimes(1);
	});

	it('openStudioView는 권한·파괴 여부를 확인하고 초기 소스를 추가한 뒤 메인 Studio 탭을 활성화한다', async () => {
		const plugin = createManagerPlugin();
		const activateSpy = vi.spyOn(viewHelper, 'activateMainView').mockResolvedValue();
		const manager = new SourceCaptureManager(plugin);
		const ctrl = manager.getController();
		const resetSpy = vi.spyOn(ctrl, 'resetSession');
		const syncSpy = vi.spyOn(ctrl, 'syncInitialPreferences');
		const refreshSpy = vi.spyOn(ctrl, 'refreshFreeLockFlags');
		const addUrlSpy = vi.spyOn(ctrl, 'addUrlInput').mockResolvedValue();
		const addVaultSpy = vi.spyOn(ctrl, 'addVaultFile').mockResolvedValue();

		// 권한 없음 -> 조기 반환
		setReleasedFeatures([]);
		await manager.openStudioView({ initialUrl: 'https://example.com' });
		expect(activateSpy).not.toHaveBeenCalled();

		// 유휴 완료 세션 + URL & 볼트 파일 전달
		resetEntitlementState();
		vi.spyOn(ctrl, 'isSessionCompletedIdle').mockReturnValueOnce(true);
		const docFile = Object.assign(new TFile(), {
			path: 'Docs/spec.docx',
			name: 'spec.docx',
			extension: 'docx',
		});
		await manager.openStudioView({
			initialUrl: 'https://example.com/studio',
			vaultFile: docFile,
		});

		expect(resetSpy).toHaveBeenCalledTimes(1);
		expect(addUrlSpy).toHaveBeenCalledWith('https://example.com/studio');
		expect(addVaultSpy).toHaveBeenCalledWith(docFile);
		expect(activateSpy).toHaveBeenCalledWith(plugin.app.workspace, SOURCE_CAPTURE_VIEW_TYPE);

		// 일반 유휴 상태 -> syncInitialPreferences + refreshFreeLockFlags 호출
		syncSpy.mockClear();
		refreshSpy.mockClear();
		vi.spyOn(ctrl, 'isSessionCompletedIdle').mockReturnValueOnce(false);
		await manager.openStudioView();
		expect(syncSpy).toHaveBeenCalledTimes(1);
		expect(refreshSpy).toHaveBeenCalledTimes(1);

		// destroy 이후 호출 -> 조기 반환
		manager.destroy();
		await manager.openStudioView();
		expect(activateSpy).toHaveBeenCalledTimes(2);
	});

	it('destroy는 활성 모달, 컨트롤러, YouTube 캐시, captureStore를 모두 정리한다', () => {
		const plugin = createManagerPlugin();
		const manager = new SourceCaptureManager(plugin);
		const ctrl = manager.getController();
		const ctrlDestroySpy = vi.spyOn(ctrl, 'destroy');
		const clearCacheSpy = vi.spyOn(youtubeExtractor, 'clearYouTubeExtractorCache');
		const closeSpy = vi.spyOn(SourceCaptureModal.prototype, 'close');
		vi.spyOn(SourceCaptureModal.prototype, 'open').mockImplementation(() => {});

		patchCaptureState({ targetFolder: 'Inbox/Temp' });
		manager.openCaptureModal();
		expect(manager.hasActiveModal()).toBe(true);

		manager.destroy();

		expect(closeSpy).toHaveBeenCalledTimes(1);
		expect(manager.hasActiveModal()).toBe(false);
		expect(ctrlDestroySpy).toHaveBeenCalledTimes(1);
		expect(clearCacheSpy).toHaveBeenCalledTimes(1);
		expect(getCaptureState().targetFolder).toBe('');
	});
});

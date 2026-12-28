import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { TFile, type Workspace, type WorkspaceLeaf } from 'obsidian';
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
import { SourceCaptureManager } from '../captureManager';
import * as youtubeExtractor from '../extractors/youtubeExtractor';

vi.mock('svelte', async () => {
	const actual = await vi.importActual<typeof import('svelte')>('svelte');
	return {
		...actual,
		mount: vi.fn(() => ({})),
		unmount: vi.fn(async () => {}),
	};
});

function createManagerPlugin(studioLeaves: WorkspaceLeaf[] = []): LuminaPlugin {
	const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as LuminaPlugin['settings'];
	return {
		app: {
			vault: {
				getFiles: () => [],
				getMarkdownFiles: () => [],
				getAbstractFileByPath: () => null,
			},
			workspace: {
				getLeavesOfType: (type: string) =>
					type === SOURCE_CAPTURE_VIEW_TYPE ? studioLeaves : [],
				getLeaf: vi.fn(),
				revealLeaf: vi.fn(),
			} as unknown as Workspace,
		},
		settings,
	} as unknown as LuminaPlugin;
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

		manager.destroy();
		// destroy 이후 init 재호출 시 컨트롤러를 재생성하지 않음
		const ctrlDestroySpy = vi.spyOn(ctrl1, 'destroy');
		manager.init();
		expect(ctrlDestroySpy).not.toHaveBeenCalled();
	});

	it('cancelActiveRunIfNoOtherViews는 다른 Studio 탭이 없을 때만 실행을 중단한다', () => {
		const leafA = {} as WorkspaceLeaf;
		const leafB = {} as WorkspaceLeaf;

		const singleManager = new SourceCaptureManager(createManagerPlugin([leafA]));
		const singleCancelSpy = vi.spyOn(singleManager.getController(), 'cancelActiveRun');
		singleManager.cancelActiveRunIfNoOtherViews(leafA);
		expect(singleCancelSpy).toHaveBeenCalledTimes(1);

		const multiManager = new SourceCaptureManager(createManagerPlugin([leafA, leafB]));
		const multiCancelSpy = vi.spyOn(multiManager.getController(), 'cancelActiveRun');
		multiManager.cancelActiveRunIfNoOtherViews(leafA);
		expect(multiCancelSpy).not.toHaveBeenCalled();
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

	it('destroy는 컨트롤러, YouTube 캐시, captureStore를 모두 정리한다', () => {
		const plugin = createManagerPlugin();
		const manager = new SourceCaptureManager(plugin);
		const ctrl = manager.getController();
		const ctrlDestroySpy = vi.spyOn(ctrl, 'destroy');
		const clearCacheSpy = vi.spyOn(youtubeExtractor, 'clearYouTubeExtractorCache');

		patchCaptureState({ targetFolder: 'Inbox/Temp' });

		manager.destroy();

		expect(ctrlDestroySpy).toHaveBeenCalledTimes(1);
		expect(clearCacheSpy).toHaveBeenCalledTimes(1);
		expect(getCaptureState().targetFolder).toBe('');
	});

	it('#6 생성·저장 진행 중 외부 진입 시 대기열을 변경하지 않고 현재 Studio 탭만 활성화한다', async () => {
		resetEntitlementState();
		const plugin = createManagerPlugin();
		const activateSpy = vi.spyOn(viewHelper, 'activateMainView').mockResolvedValue();
		const manager = new SourceCaptureManager(plugin);
		const ctrl = manager.getController();
		const addUrlSpy = vi.spyOn(ctrl, 'addUrlInput').mockResolvedValue();
		const addVaultSpy = vi.spyOn(ctrl, 'addVaultFile').mockResolvedValue();
		const resetSpy = vi.spyOn(ctrl, 'resetSession');

		patchCaptureState({ phase: 'generating' });
		await manager.openStudioView({ initialUrl: 'https://example.com/busy' });
		expect(addUrlSpy).not.toHaveBeenCalled();
		expect(resetSpy).not.toHaveBeenCalled();
		expect(activateSpy).toHaveBeenCalledWith(plugin.app.workspace, SOURCE_CAPTURE_VIEW_TYPE);

		activateSpy.mockClear();
		patchCaptureState({ phase: 'saving' });
		const docFile = Object.assign(new TFile(), {
			path: 'Docs/busy.pdf',
			name: 'busy.pdf',
			extension: 'pdf',
		});
		await manager.openStudioView({ vaultFile: docFile });
		expect(addVaultSpy).not.toHaveBeenCalled();
		expect(resetSpy).not.toHaveBeenCalled();
		expect(activateSpy).toHaveBeenCalledWith(plugin.app.workspace, SOURCE_CAPTURE_VIEW_TYPE);

		manager.destroy();
	});
});

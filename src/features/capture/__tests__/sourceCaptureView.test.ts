import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { TFile, type WorkspaceLeaf } from 'obsidian';
import type LuminaPlugin from '../../../main';
import { DEFAULT_SETTINGS } from '../../../core/settings/defaultSettings';
import { resetCaptureStore } from '../../../core/store/captureStore';
import { resetEntitlementState, setReleasedFeatures } from '../../../core/store/entitlementStore';
import { SOURCE_CAPTURE_VIEW_TYPE } from '../../../shared/constants/viewTypes';
import { debugLogger } from '../../../shared/debugLogger';
import { t } from '../../../shared/locales/helpers';
import { CaptureController } from '../captureController';

const mountMock = vi.fn((_comp: unknown, _opts: unknown) => ({ __mounted: true }));
const unmountMock = vi.fn(async (_instance: unknown) => {});

vi.mock('svelte', async () => {
	const actual = await vi.importActual<typeof import('svelte')>('svelte');
	return {
		...actual,
		mount: (comp: unknown, opts: unknown) => mountMock(comp, opts),
		unmount: (instance: unknown) => unmountMock(instance),
	};
});

import { SourceCaptureView } from '../ui/SourceCaptureView';
import SourceCapturePanel from '../ui/SourceCapturePanel.svelte';
import * as modalModule from '../ui/SourceCaptureModal';

interface MountedPanelProps {
	plugin: LuminaPlugin;
	controller: CaptureController;
	mode: 'modal' | 'studio';
	onOpenVaultPdfPicker: () => void;
	onPickCustomTemplate: () => void;
	onPickMocNote: () => void;
}

function createViewPlugin(overrides?: {
	ensureSourceCaptureManager?: () => Promise<unknown>;
	cancelActiveRunIfNoOtherViews?: (leaf?: WorkspaceLeaf) => void;
	files?: TFile[];
	mdFiles?: TFile[];
}): { plugin: LuminaPlugin; controller: CaptureController } {
	const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as LuminaPlugin['settings'];
	const files = overrides?.files ?? [];
	const mdFiles = overrides?.mdFiles ?? [];

	const plugin = {
		app: {
			vault: {
				getFiles: () => files,
				getMarkdownFiles: () => mdFiles,
				getAbstractFileByPath: () => null,
			},
			workspace: {
				getLeavesOfType: () => [],
			},
		},
		settings,
		sourceCaptureManager: overrides?.cancelActiveRunIfNoOtherViews
			? { cancelActiveRunIfNoOtherViews: overrides.cancelActiveRunIfNoOtherViews }
			: null,
		ensureSourceCaptureManager: overrides?.ensureSourceCaptureManager,
	} as unknown as LuminaPlugin;

	const controller = new CaptureController(plugin);
	if (!overrides?.ensureSourceCaptureManager) {
		(plugin as unknown as { ensureSourceCaptureManager: () => Promise<unknown> }).ensureSourceCaptureManager =
			vi.fn().mockResolvedValue({
				getController: () => controller,
			});
	}

	return { plugin, controller };
}

function createLeaf(): WorkspaceLeaf & { detach: ReturnType<typeof vi.fn> } {
	return {
		detach: vi.fn(),
	} as unknown as WorkspaceLeaf & { detach: ReturnType<typeof vi.fn> };
}

function attachViewFields(
	view: SourceCaptureView,
	leaf: WorkspaceLeaf,
	plugin: LuminaPlugin,
): HTMLDivElement {
	const contentEl = document.createElement('div');
	Object.assign(view, {
		leaf,
		app: plugin.app,
		contentEl,
	});
	return contentEl;
}

describe('SourceCaptureView', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		resetCaptureStore();
		resetEntitlementState();
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	it('뷰 타입, 표시 제목, 아이콘을 올바르게 반환한다', () => {
		const { plugin } = createViewPlugin();
		const leaf = createLeaf();
		const view = new SourceCaptureView(leaf, plugin);

		expect(view.getViewType()).toBe(SOURCE_CAPTURE_VIEW_TYPE);
		expect(view.getDisplayText()).toBe(t('sourceCapture.studioTitle'));
		expect(view.getIcon()).toBe('lumina-source-capture');
	});

	it('source-capture 권한이 없으면 onOpen 시 즉시 leaf.detach()하고 패널을 마운트하지 않는다', async () => {
		setReleasedFeatures([]);
		const ensureSpy = vi.fn();
		const { plugin } = createViewPlugin({ ensureSourceCaptureManager: ensureSpy });
		const leaf = createLeaf();
		const view = new SourceCaptureView(leaf, plugin);
		attachViewFields(view, leaf, plugin);

		await view.onOpen();

		expect(leaf.detach).toHaveBeenCalledTimes(1);
		expect(ensureSpy).not.toHaveBeenCalled();
		expect(mountMock).not.toHaveBeenCalled();
	});

	it('ensureSourceCaptureManager가 null을 반환하면 leaf.detach()하고 마운트하지 않는다', async () => {
		const ensureSpy = vi.fn().mockResolvedValue(null);
		const { plugin } = createViewPlugin({ ensureSourceCaptureManager: ensureSpy });
		const leaf = createLeaf();
		const view = new SourceCaptureView(leaf, plugin);
		attachViewFields(view, leaf, plugin);

		await view.onOpen();

		expect(ensureSpy).toHaveBeenCalledTimes(1);
		expect(leaf.detach).toHaveBeenCalledTimes(1);
		expect(mountMock).not.toHaveBeenCalled();
	});

	it('정상 onOpen 시 contentEl을 초기화하고 studio 모드로 SourceCapturePanel을 마운트하며 선택 모달 콜백을 연결한다', async () => {
		const pdfFile = Object.assign(new TFile(), {
			path: 'Papers/paper.pdf',
			name: 'paper.pdf',
			basename: 'paper',
			extension: 'pdf',
		});
		const mdFile = Object.assign(new TFile(), {
			path: 'Templates/tpl.md',
			name: 'tpl.md',
			basename: 'tpl',
			extension: 'md',
		});
		const { plugin, controller } = createViewPlugin({
			files: [pdfFile],
			mdFiles: [mdFile],
		});
		const syncSpy = vi.spyOn(controller, 'syncInitialPreferences');
		const refreshSpy = vi.spyOn(controller, 'refreshFreeLockFlags');
		const addVaultFileSpy = vi.spyOn(controller, 'addVaultFile').mockResolvedValue();
		const setCustomTplSpy = vi.spyOn(controller, 'setCustomTemplatePath').mockImplementation(() => {});
		const addMocSpy = vi.spyOn(controller, 'addMocTarget').mockImplementation(() => {});

		const leaf = createLeaf();
		const view = new SourceCaptureView(leaf, plugin);
		const contentEl = attachViewFields(view, leaf, plugin);
		contentEl.appendChild(document.createElement('span'));

		await view.onOpen();

		expect(contentEl.classList.contains('lumina-capture-view')).toBe(true);
		expect(contentEl.querySelector('span')).toBeNull();
		expect(syncSpy).toHaveBeenCalledTimes(1);
		expect(refreshSpy).toHaveBeenCalledTimes(1);
		expect(mountMock).toHaveBeenCalledTimes(1);

		const [mountedComponent, mountOptions] = mountMock.mock.calls[0] as [
			unknown,
			{ target: HTMLElement; props: MountedPanelProps },
		];
		expect(mountedComponent).toBe(SourceCapturePanel);
		expect(mountOptions.target).toBe(contentEl);
		expect(mountOptions.props.mode).toBe('studio');
		expect(mountOptions.props.controller).toBe(controller);

		// 볼트 문서 선택 모달 콜백 검증
		const pdfOpenSpy = vi
			.spyOn(modalModule.VaultPdfSuggestModal.prototype, 'open')
			.mockImplementation(function (this: modalModule.VaultPdfSuggestModal) {
				this.onChooseItem(pdfFile);
			});
		mountOptions.props.onOpenVaultPdfPicker();
		expect(pdfOpenSpy).toHaveBeenCalledTimes(1);
		expect(addVaultFileSpy).toHaveBeenCalledWith(pdfFile);

		// 커스텀 템플릿 및 MOC 노트 선택 모달 콜백 검증
		const mdOpenSpy = vi
			.spyOn(modalModule.VaultMarkdownSuggestModal.prototype, 'open')
			.mockImplementation(function (this: modalModule.VaultMarkdownSuggestModal) {
				this.onChooseItem(mdFile);
			});
		mountOptions.props.onPickCustomTemplate();
		expect(setCustomTplSpy).toHaveBeenCalledWith('Templates/tpl.md');

		mountOptions.props.onPickMocNote();
		expect(addMocSpy).toHaveBeenCalledWith(mdFile);
		expect(mdOpenSpy).toHaveBeenCalledTimes(2);
	});

	it('onOpen 중 예외가 발생해도 throw하지 않고 debugLogger.logError를 기록한다', async () => {
		const logErrorSpy = vi.spyOn(debugLogger, 'logError').mockImplementation(() => {});
		const { plugin } = createViewPlugin({
			ensureSourceCaptureManager: vi.fn().mockRejectedValue(new Error('manager init boom')),
		});
		const leaf = createLeaf();
		const view = new SourceCaptureView(leaf, plugin);
		attachViewFields(view, leaf, plugin);

		await expect(view.onOpen()).resolves.toBeUndefined();
		expect(logErrorSpy).toHaveBeenCalledWith(
			'capture',
			expect.objectContaining({ message: 'manager init boom' }),
		);
	});

	it('onClose 시 다른 뷰가 없으면 실행을 취소하고 마운트된 패널을 언마운트하며 contentEl을 비운다', async () => {
		const cancelSpy = vi.fn();
		const { plugin } = createViewPlugin({ cancelActiveRunIfNoOtherViews: cancelSpy });
		const leaf = createLeaf();
		const view = new SourceCaptureView(leaf, plugin);
		const contentEl = attachViewFields(view, leaf, plugin);

		await view.onOpen();
		contentEl.appendChild(document.createElement('p'));

		await view.onClose();

		expect(cancelSpy).toHaveBeenCalledWith(leaf);
		expect(unmountMock).toHaveBeenCalledTimes(1);
		expect(contentEl.childElementCount).toBe(0);

		// 이미 언마운트된 후 재호출 시 중복 unmount 방지
		await view.onClose();
		expect(unmountMock).toHaveBeenCalledTimes(1);
	});
});

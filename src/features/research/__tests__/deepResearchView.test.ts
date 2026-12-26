/** @vitest-environment jsdom */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
	FuzzySuggestModal,
	Scope,
	TFile,
	TFolder,
	type App,
	type WorkspaceLeaf,
} from 'obsidian';
import type LuminaPlugin from '../../../main';
import {
	resetEntitlementState,
	setReleasedFeatures,
} from '../../../core/store/entitlementStore';
import { resetResearchStore } from '../../../core/store/researchStore';
import { DEFAULT_SETTINGS } from '../../../core/settings/defaultSettings';
import { DEEP_RESEARCH_VIEW_TYPE } from '../../../shared/constants/viewTypes';
import { debugLogger } from '../../../shared/debugLogger';
import { t } from '../../../shared/locales/helpers';
import * as openSettingsTabModule from '../../../shared/utils/openSettingsTab';
import * as svelte from 'svelte';
import { DeepResearchView } from '../ui/DeepResearchView';

interface CapturedPanelProps {
	onPickFolder: () => void;
	onPickMocNote: () => void;
	onOpenWebSettings: () => void;
	onOpenRagSettings?: () => void;
	onOpenResearchSettings?: () => void;
	onOpenConnectionsSettings?: () => void;
	onPickCustomTemplate?: () => void;
}

function createMockLeaf(): { leaf: WorkspaceLeaf; detach: ReturnType<typeof vi.fn> } {
	const detach = vi.fn();
	const leaf = { detach } as unknown as WorkspaceLeaf;
	return { leaf, detach };
}

function createMockContext() {
	const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as LuminaPlugin['settings'];
	const rootFolder = Object.assign(new TFolder(), { path: '/', name: '/' });
	const researchFolder = Object.assign(new TFolder(), { path: 'Research', name: 'Research' });
	const alphaNote = Object.assign(new TFile(), { path: 'Notes/Alpha.md', basename: 'Alpha', extension: 'md' });
	const betaNote = Object.assign(new TFile(), { path: 'Archive/Beta.md', basename: 'Beta', extension: 'md' });
	const secretConfigNote = Object.assign(new TFile(), {
		path: '.obsidian/plugins/lumina/secret.md',
		basename: 'secret',
		extension: 'md',
	});

	const controller = {
		syncInitialPreferences: vi.fn(),
		refreshRecentSessions: vi.fn().mockResolvedValue(undefined),
		setVaultFilter: vi.fn(),
		addMocTarget: vi.fn(),
		setCustomTemplatePath: vi.fn(),
	};
	const manager = {
		getController: vi.fn(() => controller),
		cancelActiveRunIfNoOtherViews: vi.fn(),
	};
	const navigateTo = vi.fn();

	const app = {
		scope: {},
		vault: {
			configDir: '.obsidian',
			getAllLoadedFiles: vi.fn(() => [rootFolder, researchFolder, alphaNote]),
			getMarkdownFiles: vi.fn(() => [alphaNote, betaNote, secretConfigNote]),
			getAbstractFileByPath: vi.fn(() => null),
			on: vi.fn(() => ({})),
			offref: vi.fn(),
		},
		workspace: {
			getLeavesOfType: vi.fn(() => []),
		},
	} as unknown as App;

	const plugin = {
		app,
		manifest: { id: 'lumina' },
		settings,
		settingTab: { navigateTo },
		deepResearchManager: manager,
		ensureDeepResearchManager: vi.fn().mockResolvedValue(manager),
	} as unknown as LuminaPlugin;

	return {
		app,
		plugin,
		controller,
		manager,
		navigateTo,
		researchFolder,
		alphaNote,
		betaNote,
		secretConfigNote,
	};
}

function createView(leaf: WorkspaceLeaf, plugin: LuminaPlugin): DeepResearchView {
	const view = new DeepResearchView(leaf, plugin);
	const mutable = view as unknown as {
		leaf: WorkspaceLeaf;
		contentEl: HTMLDivElement;
		app: App;
	};
	mutable.leaf = leaf;
	mutable.app = plugin.app;
	mutable.contentEl = document.createElement('div');
	return view;
}

describe('DeepResearchView', () => {
	beforeEach(() => {
		vi.restoreAllMocks();
		resetEntitlementState();
		resetResearchStore();
		setReleasedFeatures(['deep-research']);
	});

	afterEach(() => {
		resetEntitlementState();
		resetResearchStore();
	});

	it('getViewType, getDisplayText, getIcon을 올바르게 반환한다', () => {
		const { leaf } = createMockLeaf();
		const { plugin } = createMockContext();
		const view = createView(leaf, plugin);

		expect(view.getViewType()).toBe(DEEP_RESEARCH_VIEW_TYPE);
		expect(view.getDisplayText()).toBe(t('deepResearch.studioTitle'));
		expect(view.getIcon()).toBe('lumina-deep-research');
	});

	it('deep-research 권한이 없으면 manager를 초기화하지 않고 leaf를 detach한다', async () => {
		setReleasedFeatures([]);
		const { leaf, detach } = createMockLeaf();
		const { plugin } = createMockContext();
		const view = createView(leaf, plugin);

		await view.onOpen();

		expect(detach).toHaveBeenCalledTimes(1);
		expect(plugin.ensureDeepResearchManager).not.toHaveBeenCalled();
	});

	it('ensureDeepResearchManager가 null을 반환하거나 예외를 던지면 leaf를 detach한다', async () => {
		const nullLeaf = createMockLeaf();
		const nullCtx = createMockContext();
		vi.mocked(nullCtx.plugin.ensureDeepResearchManager).mockResolvedValueOnce(null);
		await createView(nullLeaf.leaf, nullCtx.plugin).onOpen();
		expect(nullLeaf.detach).toHaveBeenCalledTimes(1);

		const errSpy = vi.spyOn(debugLogger, 'logError').mockImplementation(() => {});
		const errLeaf = createMockLeaf();
		const errCtx = createMockContext();
		vi.mocked(errCtx.plugin.ensureDeepResearchManager).mockRejectedValueOnce(new Error('init failed'));
		await createView(errLeaf.leaf, errCtx.plugin).onOpen();
		expect(errSpy).toHaveBeenCalledTimes(1);
		expect(errLeaf.detach).toHaveBeenCalledTimes(1);
	});

	it('Mod+Enter Scope 핸들러가 주제 입력칸 포커스 시에만 submit 이벤트를 발행한다', async () => {
		let registeredHandler: ((evt: KeyboardEvent) => unknown) | undefined;
		vi.spyOn(Scope.prototype, 'register').mockImplementation((_mods, _key, fn) => {
			registeredHandler = fn as (evt: KeyboardEvent) => unknown;
			return {} as never;
		});
		const fakeComponent = { __mounted: true };
		vi.spyOn(svelte, 'mount').mockReturnValue(fakeComponent);
		const unmountSpy = vi.spyOn(svelte, 'unmount').mockResolvedValue(undefined);

		const { leaf } = createMockLeaf();
		const { plugin, controller, manager } = createMockContext();
		const view = createView(leaf, plugin);
		await view.onOpen();

		expect(controller.syncInitialPreferences).toHaveBeenCalledTimes(1);
		expect(controller.refreshRecentSessions).toHaveBeenCalledTimes(1);
		expect(registeredHandler).toBeDefined();

		const topicInput = document.createElement('textarea');
		topicInput.className = 'lumina-research-topic-input';
		view.contentEl.appendChild(topicInput);
		document.body.appendChild(view.contentEl);

		const submitSpy = vi.fn();
		topicInput.addEventListener('lumina-research-submit', submitSpy);

		// 다른 요소에 포커스가 있으면 무시
		const otherEvt = new KeyboardEvent('keydown', { cancelable: true });
		Object.defineProperty(otherEvt, 'target', { value: document.body });
		registeredHandler?.(otherEvt);
		expect(submitSpy).not.toHaveBeenCalled();

		// topic 입력칸을 타겟으로 주면 preventDefault + 커스텀 이벤트 발행
		const topicEvt = new KeyboardEvent('keydown', { cancelable: true });
		Object.defineProperty(topicEvt, 'target', { value: topicInput });
		const ret = registeredHandler?.(topicEvt);
		expect(topicEvt.defaultPrevented).toBe(true);
		expect(submitSpy).toHaveBeenCalledTimes(1);
		expect(ret).toBe(false);

		// 이미 defaultPrevented인 이벤트는 재발행하지 않음
		const preventedEvt = new KeyboardEvent('keydown', { cancelable: true });
		preventedEvt.preventDefault();
		Object.defineProperty(preventedEvt, 'target', { value: topicInput });
		registeredHandler?.(preventedEvt);
		expect(submitSpy).toHaveBeenCalledTimes(1);

		await view.onClose();
		expect(unmountSpy).toHaveBeenCalledWith(fakeComponent);
		expect(manager.cancelActiveRunIfNoOtherViews).toHaveBeenCalledWith(leaf);
		view.contentEl.remove();
	});

	it('패널 콜백(폴더 선택·MOC 선택·웹 설정·커스텀 템플릿 선택)이 모달 필터와 컨트롤러를 올바르게 연결한다', async () => {
		let capturedProps: CapturedPanelProps | undefined;
		vi.spyOn(svelte, 'mount').mockImplementation((_comp, opts) => {
			capturedProps = opts.props as unknown as CapturedPanelProps;
			return { __mounted: true };
		});
		vi.spyOn(svelte, 'unmount').mockResolvedValue(undefined);
		const openSettingsSpy = vi
			.spyOn(openSettingsTabModule, 'openSettingsTab')
			.mockImplementation(() => undefined);

		const openedModals: Array<{
			getItems: () => unknown[];
			getItemText: (item: unknown) => string;
			onChooseItem: (item: unknown) => void;
		}> = [];
		vi.spyOn(FuzzySuggestModal.prototype, 'open').mockImplementation(function (this: unknown) {
			(this as { app?: App }).app = plugin.app;
			openedModals.push(
				this as {
					getItems: () => unknown[];
					getItemText: (item: unknown) => string;
					onChooseItem: (item: unknown) => void;
				},
			);
		});

		const { leaf } = createMockLeaf();
		const {
			plugin,
			controller,
			navigateTo,
			researchFolder,
			alphaNote,
			betaNote,
		} = createMockContext();
		const view = createView(leaf, plugin);
		await view.onOpen();

		expect(capturedProps).toBeDefined();

		// 1) 폴더 선택 모달: 루트 '/' 제외 및 setVaultFilter 호출
		capturedProps?.onPickFolder();
		const folderModal = openedModals[0];
		expect(folderModal.getItems()).toEqual([researchFolder]);
		expect(folderModal.getItemText(researchFolder)).toBe('Research');
		folderModal.onChooseItem(researchFolder);
		expect(controller.setVaultFilter).toHaveBeenCalledWith('folder', 'Research');

		// 2) MOC 노트 선택 모달: 경로 알파벳 정렬 및 addMocTarget 호출
		capturedProps?.onPickMocNote();
		const mocModal = openedModals[1];
		const mocItems = mocModal.getItems() as TFile[];
		expect(mocItems.map((f) => f.path)).toEqual([
			'.obsidian/plugins/lumina/secret.md',
			'Archive/Beta.md',
			'Notes/Alpha.md',
		]);
		expect(mocModal.getItemText(alphaNote)).toBe('Notes/Alpha.md');
		mocModal.onChooseItem(alphaNote);
		expect(controller.addMocTarget).toHaveBeenCalledWith({
			path: 'Notes/Alpha.md',
			basename: 'Alpha',
			sectionHeading: '',
		});

		// 3) 웹·RAG·딥리서치·연결 설정 이동
		capturedProps?.onOpenWebSettings();
		expect(navigateTo).toHaveBeenCalledWith('webSearch');
		expect(openSettingsSpy).toHaveBeenCalledWith(plugin.app, 'lumina');

		capturedProps?.onOpenRagSettings?.();
		expect(navigateTo).toHaveBeenCalledWith('rag');

		capturedProps?.onOpenResearchSettings?.();
		expect(navigateTo).toHaveBeenCalledWith('workflows', '.lumina-research-accordion');

		capturedProps?.onOpenConnectionsSettings?.();
		expect(navigateTo).toHaveBeenCalledWith('connections');
		expect(openSettingsSpy).toHaveBeenCalledTimes(4);

		// 4) 커스텀 템플릿 선택 모달: 민감 configDir 경로 제외 및 setCustomTemplatePath 호출
		capturedProps?.onPickCustomTemplate?.();
		const tplModal = openedModals[2];
		const tplItems = tplModal.getItems() as TFile[];
		expect(tplItems.map((f) => f.path)).toEqual(['Archive/Beta.md', 'Notes/Alpha.md']);
		tplModal.onChooseItem(betaNote);
		expect(controller.setCustomTemplatePath).toHaveBeenCalledWith('Archive/Beta.md');

		await view.onClose();
	});
});

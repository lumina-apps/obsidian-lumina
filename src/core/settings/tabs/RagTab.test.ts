import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Setting, type SliderComponent, type ToggleComponent } from 'obsidian';
import { t } from '../../../shared/locales/helpers';
import { renderRagTab } from './RagTab';
import { DEFAULT_SETTINGS } from '../defaultSettings';
import { createDefaultProject } from '../../../shared/types/project.types';
import type { LuminaSettingTab } from '../settingTab';

const { mockConfirmHandlers, mockCacheDelete, mockSwitchProjectIndex } = vi.hoisted(() => ({
	mockConfirmHandlers: [] as Array<() => void>,
	mockCacheDelete: vi.fn(),
	mockSwitchProjectIndex: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../../../shared/utils/modal', () => ({
	ConfirmModal: class MockConfirmModal {
		constructor(_app: unknown, _title: string, _desc: string, onConfirm: () => void) {
			mockConfirmHandlers.push(onConfirm);
		}
		open() {}
	},
}));

vi.mock('../../../features/rag/projectIndexCache', () => ({
	projectIndexCache: {
		delete: mockCacheDelete,
	},
}));

vi.mock('../../../features/rag/ragInitializer', () => ({
	switchProjectIndex: mockSwitchProjectIndex,
}));

describe('RagTab project history path display', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockConfirmHandlers.length = 0;
	});

	function createMockTab(historyPath: string, activeProjectId = 'default') {
		const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
		settings.chat.historyPath = historyPath;
		settings.connections.ragEnabled = true;
		const defaultProj = createDefaultProject();
		const workProj = { ...createDefaultProject(), id: 'work', name: 'Work', historySubfolder: 'Work' };
		settings.projects = { list: [defaultProj, workProj], activeProjectId };

		return {
			plugin: {
				settings,
				app: { vault: { configDir: '.obsidian' } },
				indexer: { indexedFileCount: 5, destroy: vi.fn() },
				watchManager: { clearWatchEvents: vi.fn(), registerWatchEvents: vi.fn() },
				refreshSettingTab: vi.fn(),
			},
			app: { vault: { configDir: '.obsidian' } },
			infoBox: vi.fn(),
			sectionHeading: vi.fn(),
			saveAndSync: vi.fn().mockResolvedValue(undefined),
			refreshDisplay: vi.fn(),
		} as unknown as LuminaSettingTab;
	}

	it('전역 historyPath가 공백이거나 비어 있을 때 Chat History가 아닌 chatHistory 기준으로 표시한다', () => {
		const el = document.createElement('div');
		renderRagTab(createMockTab('   '), el);

		const descs = Array.from(el.querySelectorAll('.lumina-feature-card .setting-item-description'))
			.map(node => node.textContent ?? '');
		expect(descs[1]).toContain('chatHistory/Work');
		expect(descs[1]).not.toContain('Chat History');
	});

	it('전역 historyPath 앞뒤 슬래시가 있어도 이중 슬래시 없이 정규화해 표시한다', () => {
		const el = document.createElement('div');
		renderRagTab(createMockTab('/MyChats/'), el);

		const descs = Array.from(el.querySelectorAll('.lumina-feature-card .setting-item-description'))
			.map(node => node.textContent ?? '');
		expect(descs[1]).toContain('MyChats/Work');
		expect(descs[1]).not.toContain('//');
		expect(descs[1]).not.toContain(': /MyChats');
	});

	it('활성 프로젝트 삭제 시 indexer를 비우고 default 프로젝트 인덱스로 전환한다', async () => {
		const tab = createMockTab('chatHistory', 'work');
		const el = document.createElement('div');
		renderRagTab(tab, el);

		const cards = el.querySelectorAll('.lumina-feature-card');
		const workButtons = cards[1]?.querySelectorAll('button');
		// 활성 프로젝트에는 설정 버튼(0), 삭제 버튼(1)
		const deleteBtn = workButtons?.[workButtons.length - 1];
		deleteBtn?.click();

		expect(mockConfirmHandlers).toHaveLength(1);
		mockConfirmHandlers[0]();
		await vi.waitFor(() => {
			expect(tab.plugin.watchManager.clearWatchEvents).toHaveBeenCalledTimes(1);
			expect(tab.plugin.indexer).toBeNull();
			expect(mockCacheDelete).toHaveBeenCalledWith('work');
			expect(mockSwitchProjectIndex).toHaveBeenCalledWith(tab.plugin, 'default');
		});
	});

	it('비활성 프로젝트 삭제 시 현재 indexer와 switchProjectIndex는 건드리지 않는다', async () => {
		const tab = createMockTab('chatHistory', 'default');
		const initialIndexer = tab.plugin.indexer;
		const el = document.createElement('div');
		renderRagTab(tab, el);

		const cards = el.querySelectorAll('.lumina-feature-card');
		const workButtons = cards[1]?.querySelectorAll('button');
		const deleteBtn = workButtons?.[workButtons.length - 1];
		deleteBtn?.click();

		expect(mockConfirmHandlers).toHaveLength(1);
		mockConfirmHandlers[0]();
		await vi.waitFor(() => {
			expect(mockCacheDelete).toHaveBeenCalledWith('work');
		});

		expect(tab.plugin.indexer).toBe(initialIndexer);
		expect(tab.plugin.watchManager.clearWatchEvents).not.toHaveBeenCalled();
		expect(mockSwitchProjectIndex).not.toHaveBeenCalled();
	});

	it('프로젝트 설정 버튼 툴팁이 하드코딩 문자열이 아닌 projects.settings.modalTitle 키를 사용한다', () => {
		const tooltips: string[] = [];
		const origAddButton = Setting.prototype.addButton;
		const spy = vi.spyOn(Setting.prototype, 'addButton').mockImplementation(function (this: Setting, cb) {
			return origAddButton.call(this, (btn) => {
				const origSetTooltip = btn.setTooltip.bind(btn);
				btn.setTooltip = ((tooltip: string) => {
					tooltips.push(tooltip);
					return origSetTooltip(tooltip);
				}) as typeof btn.setTooltip;
				cb(btn);
			});
		});

		try {
			const el = document.createElement('div');
			renderRagTab(createMockTab('chatHistory', 'default'), el);
			expect(tooltips).toContain(t('projects.settings.modalTitle'));
			expect(tooltips).not.toContain('프로젝트 설정');
		} finally {
			spy.mockRestore();
		}
	});

	it('ready 상태에서 부분 실패/청킹 불일치/manual 경로 변경 배너와 버튼을 렌더링한다', async () => {
		const { setIndexingStatus, resetIndexing } = await import('../../store/ragStore');
		resetIndexing();

		const updateIndex = vi.fn().mockResolvedValue(undefined);
		const resetIndex = vi.fn().mockResolvedValue(undefined);
		const indexVault = vi.fn().mockResolvedValue(undefined);
		const tab = createMockTab('chatHistory', 'default');
		tab.plugin.settings.rag.syncMode = 'manual';
		tab.plugin.indexer = {
			indexedFileCount: 5,
			failedFilesCount: 0,
			destroy: vi.fn(),
			updateIndex,
			resetIndex,
			indexVault,
			isChunkConfigOutdated: () => true,
		} as unknown as LuminaSettingTab['plugin']['indexer'];

		const el = document.createElement('div');
		renderRagTab(tab, el);
		setIndexingStatus('ready', {
			totalFiles: 5,
			processedFiles: 5,
			failedFilesCount: 2,
			needsReindexReason: 'paths-changed',
		});

		const banners = el.querySelectorAll('.lumina-rag-status .lumina-rag-notice-banner');
		expect(banners.length).toBe(3);

		const buttons = Array.from(el.querySelectorAll('.lumina-rag-status .lumina-rag-notice-banner button')) as HTMLButtonElement[];
		expect(buttons).toHaveLength(3);

		// 부분 실패 재시도 -> updateIndex()
		buttons[0].click();
		await vi.waitFor(() => {
			expect(updateIndex).toHaveBeenCalledTimes(1);
		});

		// 청킹 설정 변경 -> resetIndex() + indexVault()
		buttons[1].click();
		await vi.waitFor(() => {
			expect(resetIndex).toHaveBeenCalledTimes(1);
			expect(indexVault).toHaveBeenCalledTimes(1);
		});

		// manual 모드 경로 변경 -> updateIndex()
		buttons[2].click();
		await vi.waitFor(() => {
			expect(updateIndex).toHaveBeenCalledTimes(2);
		});

		resetIndexing();
	});
});

describe('RagTab RAG settings safeguards', () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	function createRagTabMock(ragOverrides: Record<string, unknown> = {}) {
		const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
		settings.connections.ragEnabled = true;
		settings.rag = { ...settings.rag, ...ragOverrides };
		settings.projects = { list: [createDefaultProject()], activeProjectId: 'default' };

		return {
			plugin: {
				settings,
				app: { vault: { configDir: '.obsidian' } },
				indexer: { indexedFileCount: 5, destroy: vi.fn(), getNeedsReindexReason: () => null },
				watchManager: { clearWatchEvents: vi.fn(), registerWatchEvents: vi.fn() },
				refreshSettingTab: vi.fn(),
			},
			app: { vault: { configDir: '.obsidian' } },
			infoBox: vi.fn(),
			sectionHeading: vi.fn(),
			saveAndSync: vi.fn().mockResolvedValue(undefined),
			refreshDisplay: vi.fn(),
		} as unknown as LuminaSettingTab;
	}

	function spySettingControls() {
		const sliders = new Map<string, {
			sliderEl: HTMLInputElement;
			inputEl?: HTMLInputElement;
			trigger: (val: number) => void;
		}>();
		const toggles = new Map<string, {
			value: boolean;
			disabled: boolean;
			trigger: (val: boolean) => void;
		}>();

		vi.spyOn(Setting.prototype, 'addSlider').mockImplementation(function (
			this: Setting,
			cb: (component: SliderComponent) => unknown,
		) {
			const name = this.nameEl.textContent ?? '';
			const sliderEl = document.createElement('input');
			sliderEl.type = 'range';
			let onChangeCb: ((val: number) => void) | undefined;
			const slider = {
				sliderEl,
				setLimits: vi.fn().mockImplementation((min: number, max: number, step: number) => {
					sliderEl.min = String(min);
					sliderEl.max = String(max);
					sliderEl.step = String(step);
					return slider;
				}),
				setValue: vi.fn().mockImplementation((val: number) => {
					sliderEl.value = String(val);
					return slider;
				}),
				setDynamicTooltip: vi.fn().mockReturnThis(),
				onChange: vi.fn().mockImplementation((fn: (val: number) => void) => {
					onChangeCb = fn;
					return slider;
				}),
				setDisabled: vi.fn().mockReturnThis(),
			};
			this.controlEl.appendChild(sliderEl);
			cb(slider as unknown as SliderComponent);
			sliders.set(name, {
				sliderEl,
				trigger: (val: number) => onChangeCb?.(val),
			});
			return this;
		});

		vi.spyOn(Setting.prototype, 'addToggle').mockImplementation(function (
			this: Setting,
			cb: (component: ToggleComponent) => unknown,
		) {
			const name = this.nameEl.textContent ?? '';
			const toggleEl = document.createElement('div');
			let onChangeCb: ((val: boolean) => void) | undefined;
			const entry = {
				value: false,
				disabled: false,
				trigger: (val: boolean) => {
					entry.value = val;
					onChangeCb?.(val);
				},
			};
			const toggle = {
				toggleEl,
				setValue: vi.fn().mockImplementation((val: boolean) => {
					entry.value = val;
					return toggle;
				}),
				onChange: vi.fn().mockImplementation((fn: (val: boolean) => void) => {
					onChangeCb = fn;
					return toggle;
				}),
				setTooltip: vi.fn().mockReturnThis(),
				setDisabled: vi.fn().mockImplementation((disabled: boolean) => {
					entry.disabled = disabled;
					return toggle;
				}),
			};
			this.controlEl.appendChild(toggleEl);
			cb(toggle as unknown as ToggleComponent);
			toggles.set(name, entry);
			return this;
		});

		return { sliders, toggles };
	}

	it('childChunkSize를 100으로 낮추면 childChunkOverlap 상한을 50으로 제한하고 기존 값(80)을 클램핑·저장한다', async () => {
		const { sliders } = spySettingControls();
		const tab = createRagTabMock({ childChunkSize: 200, childChunkOverlap: 80 });
		const el = document.createElement('div');
		renderRagTab(tab, el);

		const childSizeSlider = sliders.get(t('settings.rag.chunking.childSizeName'));
		const childOverlapSlider = sliders.get(t('settings.rag.chunking.childOverlapName'));
		expect(childSizeSlider).toBeDefined();
		expect(childOverlapSlider).toBeDefined();
		expect(childOverlapSlider?.sliderEl.max).toBe('100');

		childSizeSlider?.trigger(100);
		await vi.waitFor(() => {
			expect(childOverlapSlider?.sliderEl.max).toBe('50');
			expect(childOverlapSlider?.sliderEl.value).toBe('50');
			expect(tab.plugin.settings.rag.childChunkOverlap).toBe(50);
			expect(tab.saveAndSync).toHaveBeenCalled();
		});
	});

	it('topK × parentChunkSize가 20,000자를 초과할 때만 경고 배너를 노출한다', async () => {
		const { sliders } = spySettingControls();
		const tab = createRagTabMock({ topK: 15, parentChunkSize: 2000 });
		const el = document.createElement('div');
		renderRagTab(tab, el);

		const warningEl = el.querySelector('.lumina-rag-topk-limit-warning') as HTMLElement | null;
		expect(warningEl).not.toBeNull();
		expect(warningEl?.style.display).toBe('');

		const topKSlider = sliders.get(t('settings.rag.topK.name'));
		topKSlider?.trigger(5);
		await vi.waitFor(() => {
			expect(warningEl?.style.display).toBe('none');
		});
	});

	it('duplicateThreshold 자동 토글과 수동 슬라이더(0.50~0.99, step 0.01)가 0=자동 규약으로 동작한다', async () => {
		const { sliders, toggles } = spySettingControls();
		const tab = createRagTabMock({ duplicateThreshold: 0 });
		const el = document.createElement('div');
		renderRagTab(tab, el);

		const autoToggle = toggles.get(t('settings.rag.duplicateThreshold.name'));
		const manualSlider = sliders.get(t('settings.rag.duplicateThreshold.manualName'));
		const manualWrap = el.querySelector('.lumina-rag-duplicate-manual-wrap') as HTMLElement | null;

		expect(autoToggle?.value).toBe(true);
		expect(manualWrap?.style.display).toBe('none');
		expect(manualSlider?.sliderEl.min).toBe('0.5');
		expect(manualSlider?.sliderEl.max).toBe('0.99');
		expect(manualSlider?.sliderEl.step).toBe('0.01');

		// 자동 모드 해제 -> 기본값(내장 Granite 0.9) 저장 및 수동 슬라이더 표시
		autoToggle?.trigger(false);
		await vi.waitFor(() => {
			expect(manualWrap?.style.display).toBe('');
			expect(tab.plugin.settings.rag.duplicateThreshold).toBe(0.9);
		});

		// 수동 값 미세 조정(0.88)
		manualSlider?.trigger(0.88);
		await vi.waitFor(() => {
			expect(tab.plugin.settings.rag.duplicateThreshold).toBe(0.88);
		});

		// 다시 자동 모드 활성화 -> 0 저장 및 수동 슬라이더 숨김
		autoToggle?.trigger(true);
		await vi.waitFor(() => {
			expect(manualWrap?.style.display).toBe('none');
			expect(tab.plugin.settings.rag.duplicateThreshold).toBe(0);
		});
	});

	it('모바일에서 데스크탑 전용 Task 모델(Ollama)이 설정돼 있으면 queryOptimization/cragFallback 토글을 비활성화한다', async () => {
		const { Platform } = await import('obsidian');
		const origIsMobile = (Platform as { isMobile: boolean }).isMobile;
		(Platform as { isMobile: boolean }).isMobile = true;
		try {
			const { toggles } = spySettingControls();
			const tab = createRagTabMock({});
			tab.plugin.settings.connections.providers = [{
				id: 'ollama-task-1',
				type: 'ollama',
				baseUrl: 'http://localhost:11434',
				credential: '',
				isVerified: true,
				availableModels: ['llama3'],
			}];
			tab.plugin.settings.connections.taskProviderId = 'ollama-task-1';
			tab.plugin.settings.connections.taskModelId = 'llama3';

			const el = document.createElement('div');
			renderRagTab(tab, el);

			expect(toggles.get(t('settings.rag.queryOptimization.name'))?.disabled).toBe(true);
			expect(toggles.get(t('settings.rag.cragFallback.name'))?.disabled).toBe(true);
		} finally {
			(Platform as { isMobile: boolean }).isMobile = origIsMobile;
		}
	});
});

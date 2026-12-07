import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { App } from 'obsidian';
import type LuminaPlugin from '../../main';
import { debugLogger } from '../../shared/debugLogger';

const mockRealTabMethods = {
	navigateTo: vi.fn(),
	renderDisplay: vi.fn(),
	hide: vi.fn(),
	refreshDisplay: vi.fn(),
};

let shouldFailImport = false;
let resolveImportGate: (() => void) | null = null;

vi.mock('./settingTab', () => {
	return {
		LuminaSettingTab: class MockRealSettingTab {
			app: App;
			plugin: LuminaPlugin;
			containerEl!: HTMLElement;

			constructor(app: App, plugin: LuminaPlugin) {
				if (shouldFailImport) {
					throw new Error('Import failure');
				}
				this.app = app;
				this.plugin = plugin;
			}

			navigateTo = mockRealTabMethods.navigateTo;
			renderDisplay = mockRealTabMethods.renderDisplay;
			hide = mockRealTabMethods.hide;
			refreshDisplay = mockRealTabMethods.refreshDisplay;
		},
	};
});

import { LazyLuminaSettingTab } from './lazySettingTab';

describe('LazyLuminaSettingTab', () => {
	let mockApp: App;
	let mockPlugin: LuminaPlugin;
	let lazyTab: LazyLuminaSettingTab;

	beforeEach(() => {
		vi.clearAllMocks();
		shouldFailImport = false;
		resolveImportGate = null;

		mockApp = {} as App;
		mockPlugin = {
			app: mockApp,
		} as unknown as LuminaPlugin;

		lazyTab = new LazyLuminaSettingTab(mockApp, mockPlugin);
		lazyTab.containerEl = document.createElement('div');
	});

	afterEach(() => {
		if (resolveImportGate) {
			resolveImportGate();
			resolveImportGate = null;
		}
		vi.restoreAllMocks();
	});

	it('최초 display() 호출 시 로딩 표시 후 실제 설정 탭을 지연 로드하고 렌더링한다', async () => {
		lazyTab.display();

		expect(lazyTab.containerEl.querySelector('.setting-item-description')).not.toBeNull();

		// 동적 import 마이크로태스크 완료 대기
		await vi.waitFor(() => {
			expect(mockRealTabMethods.renderDisplay).toHaveBeenCalledTimes(1);
		});

		const realTab = (lazyTab as unknown as { realTab: { containerEl: HTMLElement } | null }).realTab;
		expect(realTab).not.toBeNull();
		expect(realTab?.containerEl).toBe(lazyTab.containerEl);
	});

	it('로드 전 navigateTo() 예약을 저장했다가 로드 완료 시 renderDisplay(false)와 함께 적용한다', async () => {
		lazyTab.navigateTo('misc', '.lumina-license-section', { requireAdvanced: true });
		expect(mockRealTabMethods.navigateTo).not.toHaveBeenCalled();

		lazyTab.display();

		await vi.waitFor(() => {
			expect(mockRealTabMethods.navigateTo).toHaveBeenCalledWith(
				'misc',
				'.lumina-license-section',
				{ requireAdvanced: true },
			);
			expect(mockRealTabMethods.renderDisplay).toHaveBeenCalledWith(false);
		});

		// 이후 재렌더에서는 예약된 navigateTo를 중복 호출하지 않아야 함
		lazyTab.display();
		expect(mockRealTabMethods.navigateTo).toHaveBeenCalledTimes(1);
		expect(mockRealTabMethods.renderDisplay).toHaveBeenCalledTimes(2);
		expect(mockRealTabMethods.renderDisplay).toHaveBeenLastCalledWith();
	});

	it('이미 로드된 상태에서 navigateTo(), display(), refreshDisplay(), hide()를 실제 탭에 위임한다', async () => {
		lazyTab.display();
		await vi.waitFor(() => {
			expect(mockRealTabMethods.renderDisplay).toHaveBeenCalledTimes(1);
		});

		lazyTab.navigateTo('chat', '.section');
		expect(mockRealTabMethods.navigateTo).toHaveBeenCalledWith('chat', '.section', undefined);

		lazyTab.display();
		expect(mockRealTabMethods.renderDisplay).toHaveBeenCalledTimes(2);
		expect(mockRealTabMethods.renderDisplay).toHaveBeenLastCalledWith();

		lazyTab.refreshDisplay();
		expect(mockRealTabMethods.refreshDisplay).toHaveBeenCalledTimes(1);

		lazyTab.hide();
		expect(mockRealTabMethods.hide).toHaveBeenCalledTimes(1);
	});

	it('hide()가 로드 완료 전에 호출되면 실제 탭 렌더링을 건너뛴다', async () => {
		lazyTab.display();
		lazyTab.hide();

		await vi.waitFor(() => {
			const realTab = (lazyTab as unknown as { realTab: unknown }).realTab;
			expect(realTab).not.toBeNull();
		});

		expect(mockRealTabMethods.renderDisplay).not.toHaveBeenCalled();
	});

	it('로드 실패 시 loadingPromise를 초기화하여 재시도가 가능하고 오류를 기록한다', async () => {
		const logErrorSpy = vi.spyOn(debugLogger, 'logError').mockImplementation(() => {});
		shouldFailImport = true;

		lazyTab.display();

		await vi.waitFor(() => {
			expect(logErrorSpy).toHaveBeenCalledWith('ui', expect.any(Error));
		});

		expect((lazyTab as unknown as { loadingPromise: unknown }).loadingPromise).toBeNull();

		// 복구 후 재시도 시 정상 로드
		shouldFailImport = false;
		lazyTab.display();
		await vi.waitFor(() => {
			expect(mockRealTabMethods.renderDisplay).toHaveBeenCalledTimes(1);
		});
	});

	it('getSettingDefinitions()는 빈 배열을 반환한다', () => {
		expect(lazyTab.getSettingDefinitions()).toEqual([]);
	});
});

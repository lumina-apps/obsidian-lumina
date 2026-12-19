import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import { DEFAULT_SETTINGS } from '../../../core/settings/defaultSettings';
import type { LuminaSettings } from '../../../core/settings/settings.types';
import { initSettingsStore, syncSettingsStore } from '../../../core/store/settingsStore';
import type LuminaPlugin from '../../../main';
import QuickSettings from './QuickSettings.svelte';

describe('QuickSettings.svelte', () => {
	let container: HTMLDivElement;
	let mounted: Record<string, unknown> | null = null;

	beforeEach(() => {
		container = document.createElement('div');
		document.body.appendChild(container);
	});

	afterEach(() => {
		if (mounted) {
			void unmount(mounted);
			mounted = null;
		}
		container.remove();
		vi.restoreAllMocks();
	});

	function createPlugin(customize?: (settings: LuminaSettings) => void) {
		const settings: LuminaSettings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
		customize?.(settings);
		initSettingsStore(settings);

		const destroyMock = vi.fn();
		const ensureMemoryManager = vi.fn(async () => ({ destroy: destroyMock }));
		const syncMemoryExcludedPathsToRag = vi.fn();
		const saveSettings = vi.fn(async () => {
			syncSettingsStore(settings);
		});

		const plugin = {
			app: {},
			settings,
			memoryManager: null as { destroy: () => void } | null,
			saveSettings,
			ensureMemoryManager,
			syncMemoryExcludedPathsToRag,
		} as unknown as LuminaPlugin;

		return {
			plugin,
			settings,
			saveSettings,
			ensureMemoryManager,
			syncMemoryExcludedPathsToRag,
			destroyMock,
		};
	}

	it('장기메모리 토글은 기본으로 표시되고, 웹 검색 프로바이더 미설정 시 웹 검색 토글은 숨겨진다', () => {
		const { plugin } = createPlugin();
		mounted = mount(QuickSettings, {
			target: container,
			props: { plugin, isOpen: true },
		});
		flushSync();

		const checkboxes = container.querySelectorAll<HTMLInputElement>('.lumina-qs__toggle-row input[type="checkbox"]');
		expect(checkboxes).toHaveLength(1);
		expect(checkboxes[0].checked).toBe(false);
	});

	it('장기메모리 토글 ON/OFF 시 설정 저장, 매니저 초기화/정리, RAG 제외 경로 동기화를 수행한다', async () => {
		const { plugin, settings, saveSettings, ensureMemoryManager, syncMemoryExcludedPathsToRag, destroyMock } =
			createPlugin();

		mounted = mount(QuickSettings, {
			target: container,
			props: { plugin, isOpen: true },
		});
		flushSync();

		const memoryCheckbox = container.querySelector<HTMLInputElement>('.lumina-qs__toggle-row input[type="checkbox"]')!;
		expect(memoryCheckbox).not.toBeNull();

		// ON 전환
		memoryCheckbox.checked = true;
		memoryCheckbox.dispatchEvent(new Event('change', { bubbles: true }));
		await vi.waitFor(() => {
			expect(ensureMemoryManager).toHaveBeenCalledTimes(1);
		});
		expect(settings.memory?.enabled).toBe(true);
		expect(saveSettings).toHaveBeenCalledTimes(1);
		expect(syncMemoryExcludedPathsToRag).toHaveBeenCalledTimes(1);

		// OFF 전환
		(plugin as unknown as { memoryManager: { destroy: () => void } | null }).memoryManager = {
			destroy: destroyMock,
		};
		memoryCheckbox.checked = false;
		memoryCheckbox.dispatchEvent(new Event('change', { bubbles: true }));
		await vi.waitFor(() => {
			expect(destroyMock).toHaveBeenCalledTimes(1);
		});
		expect(settings.memory?.enabled).toBe(false);
		expect(plugin.memoryManager).toBeNull();
		expect(syncMemoryExcludedPathsToRag).toHaveBeenCalledTimes(2);
	});

	it('웹 검색 프로바이더가 설정된 경우에만 웹 검색 토글을 표시하고 ON/OFF를 저장한다', async () => {
		const { plugin, settings, saveSettings } = createPlugin((s) => {
			s.webSearch.activeProviderId = 'tavily';
			const tavily = s.webSearch.providers.find((p) => p.type === 'tavily');
			if (tavily) tavily.apiKey = 'tvly-test-key';
			s.webSearch.enabled = false;
		});

		mounted = mount(QuickSettings, {
			target: container,
			props: { plugin, isOpen: true },
		});
		flushSync();

		const checkboxes = container.querySelectorAll<HTMLInputElement>('.lumina-qs__toggle-row input[type="checkbox"]');
		expect(checkboxes).toHaveLength(2);

		const webSearchCheckbox = checkboxes[1];
		expect(webSearchCheckbox.checked).toBe(false);

		webSearchCheckbox.checked = true;
		webSearchCheckbox.dispatchEvent(new Event('change', { bubbles: true }));
		await vi.waitFor(() => {
			expect(saveSettings).toHaveBeenCalledTimes(1);
		});
		expect(settings.webSearch.enabled).toBe(true);
	});

	it('설정 탭에서 웹 검색 API 키를 실시간 입력해 syncSettingsStore가 호출되면 재시작 없이 즉시 토글이 나타난다', () => {
		const { plugin, settings } = createPlugin();

		mounted = mount(QuickSettings, {
			target: container,
			props: { plugin, isOpen: true },
		});
		flushSync();

		expect(container.querySelectorAll('.lumina-qs__toggle-row input[type="checkbox"]')).toHaveLength(1);

		// WebSearchTab과 동일하게 기존 provider 객체의 apiKey를 in-place 변경 후 syncSettingsStore 호출
		const activeProvider = settings.webSearch.providers.find(
			(p) => p.type === settings.webSearch.activeProviderId,
		);
		if (activeProvider) {
			activeProvider.apiKey = 'tvly-live-key';
		}
		syncSettingsStore(settings);
		flushSync();

		expect(container.querySelectorAll('.lumina-qs__toggle-row input[type="checkbox"]')).toHaveLength(2);
	});
});

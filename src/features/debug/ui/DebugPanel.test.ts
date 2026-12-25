import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import type LuminaPlugin from '../../../main';
import { DEFAULT_SETTINGS } from '../../../core/settings/defaultSettings';
import { syncSettingsStore } from '../../../core/store/settingsStore';
import { debugLogger } from '../../../shared/debugLogger';
import { addDynamicLocale, getEnLocale, setLanguage } from '../../../shared/locales/helpers';
import DebugPanel from './DebugPanel.svelte';

/**
 * DebugPanel 컴포넌트 빈 상태, 실시간 로그 구독, 타입 필터/디바운스 검색, 엔트리 확장 단위 테스트.
 */
describe('DebugPanel.svelte', () => {
	let container: HTMLDivElement;
	let mounted: Record<string, unknown> | null = null;

	beforeEach(() => {
		debugLogger.clear();
		debugLogger.setEnabled(false);
		container = document.createElement('div');
		document.body.appendChild(container);
	});

	afterEach(() => {
		if (mounted) {
			void unmount(mounted);
			mounted = null;
		}
		debugLogger.clear();
		debugLogger.setEnabled(false);
		container.remove();
		vi.useRealTimers();
		vi.restoreAllMocks();
	});

	function createMockPlugin(): LuminaPlugin {
		const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as LuminaPlugin['settings'];
		settings.misc.debugMode = true;
		syncSettingsStore(settings);
		return {
			settings,
			app: {
				vault: {
					adapter: {
						exists: vi.fn(async () => false),
						mkdir: vi.fn(async () => undefined),
						write: vi.fn(async () => undefined),
					},
				},
			},
		} as unknown as LuminaPlugin;
	}

	it('로그가 비어 있으면 DebugEmptyState를 렌더링하고 실시간 로그 기록 시 목록에 반영한다', () => {
		const plugin = createMockPlugin();
		mounted = mount(DebugPanel, { target: container, props: { plugin } });
		flushSync();

		expect(container.querySelector('.lumina-debug__empty')).not.toBeNull();
		expect(container.querySelectorAll('.lumina-debug__entry')).toHaveLength(0);

		debugLogger.setEnabled(true);
		debugLogger.logSystem('init', 'Debug panel ready');
		const reqId = debugLogger.logRequest({
			provider: 'openai',
			model: 'gpt-4o-mini',
			temperature: 0.7,
			maxTokens: 1000,
			stream: true,
			systemPrompt: 'sys',
			messages: [{ role: 'user', content: 'hello' }],
		});
		debugLogger.logResponse(reqId, {
			model: 'gpt-4o-mini',
			content: 'world',
			durationMs: 120,
		});
		debugLogger.logRagSearch({
			query: 'obsidian',
			topK: 3,
			chunks: [],
			durationMs: 25,
		});
		debugLogger.logMcp('call', 'read_note');
		debugLogger.logError('llm', new Error('Simulated failure'));
		flushSync();

		expect(container.querySelector('.lumina-debug__empty')).toBeNull();
		expect(container.querySelectorAll('.lumina-debug__entry')).toHaveLength(6);
	});

	it('타입 필터와 디바운스 검색 하이라이트, 엔트리 펼치기/접기를 처리한다', () => {
		vi.useFakeTimers();
		const plugin = createMockPlugin();
		debugLogger.setEnabled(true);
		debugLogger.logSystem('boot', 'System boot ok');
		debugLogger.logError('network', new Error('UniqueTimeoutKeyword error'));

		mounted = mount(DebugPanel, { target: container, props: { plugin } });
		flushSync();

		expect(container.querySelectorAll('.lumina-debug__entry')).toHaveLength(2);

		// Error 필터 클릭
		const filterBtns = Array.from(container.querySelectorAll<HTMLButtonElement>('.lumina-debug__filter-btn'));
		const errorBtn = filterBtns.find((b) => b.textContent?.trim() === 'Error');
		const allBtn = filterBtns.find((b) => b.textContent?.trim() === 'All');
		expect(errorBtn).toBeDefined();
		errorBtn?.click();
		flushSync();
		expect(container.querySelectorAll('.lumina-debug__entry')).toHaveLength(1);
		expect(container.querySelector('.lumina-debug__entry--error')).not.toBeNull();

		// All 복원 후 검색어 입력 (150ms 디바운스)
		allBtn?.click();
		flushSync();
		const searchInput = container.querySelector('.lumina-debug__search-input') as HTMLInputElement;
		searchInput.value = 'UniqueTimeoutKeyword';
		searchInput.dispatchEvent(new Event('input', { bubbles: true }));
		vi.advanceTimersByTime(160);
		flushSync();

		expect(container.querySelectorAll('.lumina-debug__entry')).toHaveLength(1);
		expect(container.querySelector('mark.lumina-debug__highlight')?.textContent).toBe('UniqueTimeoutKeyword');
		expect(container.querySelector('.lumina-debug__match-count')?.textContent?.trim()).toContain('1 / 2');

		// 엔트리 클릭 시 확장(is-expanded) 및 상세 뷰 노출
		const entryEl = container.querySelector('.lumina-debug__entry') as HTMLElement;
		entryEl.click();
		flushSync();
		expect(entryEl.classList.contains('is-expanded')).toBe(true);
		expect(container.querySelector('.lumina-debug__entry-body')).not.toBeNull();
	});

	it('마운트된 상태에서 언어 전환 시 리마운트 없이 DOM 텍스트가 즉시 갱신된다', async () => {
		addDynamicLocale('en', {
			uiMessages: {
				debugNoLogs: 'No logs yet',
				debugWaitLlm: 'Waiting for LLM',
				debugTurnOn: 'Turn on debug',
				debugSearchPlaceholder: 'Search logs',
				debugExpandAll: 'Expand all',
				debugCollapseAll: 'Collapse all',
				debugAutoScroll: 'Auto scroll',
				debugExport: 'Export',
				debugDelAll: 'Clear all',
			},
		} as any);
		addDynamicLocale('ko', {
			uiMessages: {
				debugNoLogs: '기록된 로그가 없습니다',
				debugWaitLlm: 'LLM 응답 대기 중',
				debugTurnOn: '디버그 모드를 켜세요',
				debugSearchPlaceholder: '로그 검색',
				debugExpandAll: '모두 펼치기',
				debugCollapseAll: '모두 접기',
				debugAutoScroll: '자동 스크롤',
				debugExport: '내보내기',
				debugDelAll: '전체 삭제',
			},
		} as any);

		await setLanguage('en');
		const plugin = createMockPlugin();
		// debugMode가 켜져 있으면 setLanguage()의 debug 로그가 추가되어 빈 상태가 해제되므로 끔
		plugin.settings.misc.debugMode = false;
		syncSettingsStore(plugin.settings);
		debugLogger.clear();
		mounted = mount(DebugPanel, { target: container, props: { plugin } });
		flushSync();

		try {
			expect(container.querySelector('.lumina-debug__empty')?.textContent).toContain('No logs yet');
			expect(container.querySelector('.lumina-debug__empty')?.textContent).toContain('Turn on debug');
			expect(container.querySelector('.lumina-debug__search-input')?.getAttribute('placeholder')).toBe('Search logs');
			expect(container.querySelector('.lumina-debug__header .lumina-debug__action-btn')?.getAttribute('aria-label')).toContain('Auto scroll');

			await setLanguage('ko');
			flushSync();

			expect(container.querySelector('.lumina-debug__empty')?.textContent).toContain('기록된 로그가 없습니다');
			expect(container.querySelector('.lumina-debug__empty')?.textContent).toContain('디버그 모드를 켜세요');
			expect(container.querySelector('.lumina-debug__search-input')?.getAttribute('placeholder')).toBe('로그 검색');
			expect(container.querySelector('.lumina-debug__header .lumina-debug__action-btn')?.getAttribute('aria-label')).toContain('자동 스크롤');
		} finally {
			addDynamicLocale('en', getEnLocale());
			await setLanguage('en');
		}
	});
});

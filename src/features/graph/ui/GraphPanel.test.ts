import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import type LuminaPlugin from '../../../main';
import { DEFAULT_SETTINGS } from '../../../core/settings/defaultSettings';
import { indexingState } from '../../../core/store/ragStore';
import { syncSettingsStore } from '../../../core/store/settingsStore';
import * as graphDataBuilder from '../graphDataBuilder';
import { graphState, updateGraphState } from '../graphStore';
import GraphPanel from './GraphPanel.svelte';

vi.mock('./GraphCanvas.svelte', () => ({
	default: () => ({}),
}));

/**
 * GraphPanel 및 GraphControls 상태 전이(RAG 비활성, 준비, 모드 전환, IME 검색) 단위 테스트.
 */
describe('GraphPanel.svelte', () => {
	let container: HTMLDivElement;
	let mounted: Record<string, unknown> | null = null;

	beforeEach(() => {
		container = document.createElement('div');
		document.body.appendChild(container);
		updateGraphState({
			mode: 'local',
			minSimilarity: 0.65,
			maxK: 5,
			searchQuery: '',
			localDepth: 2,
			highlightedPaths: new Set(),
			focusedPath: null,
			isCalculating: false,
			errorMessage: null,
		});
		indexingState.set({
			status: 'idle',
			totalFiles: 0,
			processedFiles: 0,
		});
	});

	afterEach(() => {
		if (mounted) {
			void unmount(mounted);
			mounted = null;
		}
		container.remove();
		vi.restoreAllMocks();
	});

	function createMockPlugin(options?: { ragEnabled?: boolean; withChunks?: boolean }): LuminaPlugin {
		const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as LuminaPlugin['settings'];
		settings.connections.ragEnabled = options?.ragEnabled ?? true;
		syncSettingsStore(settings);

		return {
			settings,
			app: {
				workspace: {
					getActiveFile: vi.fn(() => ({ path: 'Notes/A.md' })),
					on: vi.fn(() => ({})),
					offref: vi.fn(),
				},
			},
			indexer: options?.withChunks
				? {
						indexedParentChunks: [{ filePath: 'Notes/A.md', chunkIndex: 0 }],
					}
				: {
						indexedParentChunks: [],
					},
		} as unknown as LuminaPlugin;
	}

	it('RAG 비활성화 및 인덱싱 미완료 상태에서 적절한 안내 UI를 렌더링한다', () => {
		const pluginDisabled = createMockPlugin({ ragEnabled: false });
		mounted = mount(GraphPanel, { target: container, props: { plugin: pluginDisabled } });
		flushSync();

		expect(container.querySelector('.lumina-graph-panel__empty')).not.toBeNull();
		expect(container.querySelector('.lumina-graph-controls')).toBeNull();
		void unmount(mounted);
		mounted = null;

		const pluginIndexing = createMockPlugin({ ragEnabled: true });
		indexingState.set({
			status: 'indexing',
			totalFiles: 10,
			processedFiles: 3,
		});
		mounted = mount(GraphPanel, { target: container, props: { plugin: pluginIndexing } });
		flushSync();

		expect(container.querySelector('.lumina-graph-panel__empty .spinner')).not.toBeNull();
	});

	it('GraphControls 패널 확장, Global/Local 모드 전환, 한글 IME 검색 및 Clear 동작을 처리한다', async () => {
		vi.spyOn(graphDataBuilder, 'buildGraphData').mockResolvedValue({
			nodes: [
				{ id: 'Notes/A.md', name: 'A', group: 'Notes', degree: 1 },
				{ id: 'Notes/B.md', name: 'B', group: 'Notes', degree: 1 },
			],
			links: [{ source: 'Notes/A.md', target: 'Notes/B.md', weight: 0.9 }],
		});

		const plugin = createMockPlugin({ ragEnabled: true, withChunks: true });
		indexingState.set({
			status: 'ready',
			totalFiles: 2,
			processedFiles: 2,
		});

		mounted = mount(GraphPanel, { target: container, props: { plugin } });
		flushSync();
		// 비동기 buildGraphData 해소 대기
		await Promise.resolve();
		await Promise.resolve();
		flushSync();

		const headerBtn = container.querySelector('.lumina-graph-controls__header') as HTMLElement | null;
		expect(headerBtn).not.toBeNull();
		headerBtn?.click();
		flushSync();

		// Global 모드 버튼 클릭
		const modeBtns = container.querySelectorAll<HTMLButtonElement>('.lumina-graph-controls__segment-btn');
		expect(modeBtns).toHaveLength(2);
		modeBtns[0].click();
		flushSync();

		let currentMode = '';
		const unsub = graphState.subscribe((s) => {
			currentMode = s.mode;
		});
		expect(currentMode).toBe('global');

		// 검색어 입력 및 IME 조합 중 Enter / 확정 Enter / Clear 버튼 검증
		const searchInput = container.querySelector('.lumina-graph-controls__search-input') as HTMLInputElement;
		const blurSpy = vi.spyOn(searchInput, 'blur');
		searchInput.value = '그래프';
		searchInput.dispatchEvent(new Event('input', { bubbles: true }));
		flushSync();

		let currentQuery = '';
		const unsubQ = graphState.subscribe((s) => {
			currentQuery = s.searchQuery;
		});
		expect(currentQuery).toBe('그래프');

		// IME 조합 중 Enter -> blur 미호출
		const composingEv = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true });
		Object.defineProperty(composingEv, 'isComposing', { value: true });
		searchInput.dispatchEvent(composingEv);
		expect(blurSpy).not.toHaveBeenCalled();

		// 확정 Enter -> blur 호출
		const committedEv = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true });
		Object.defineProperty(committedEv, 'isComposing', { value: false });
		searchInput.dispatchEvent(committedEv);
		expect(blurSpy).toHaveBeenCalledTimes(1);

		// Clear 버튼 클릭 -> searchQuery 초기화
		const clearBtn = container.querySelector('.lumina-graph-controls__clear-btn') as HTMLButtonElement | null;
		expect(clearBtn).not.toBeNull();
		clearBtn?.click();
		flushSync();
		expect(currentQuery).toBe('');

		unsub();
		unsubQ();
	});
});

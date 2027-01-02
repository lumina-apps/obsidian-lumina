import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, unmount, flushSync } from 'svelte';
import { fromStore, writable } from 'svelte/store';
import type { SearchResult } from '../../../shared/types/rag.types';

const mockSearchVault = vi.fn();

vi.mock('../search', () => ({
	searchVault: (...args: unknown[]) => mockSearchVault(...args),
}));

vi.mock('../../../core/store/discoveryStore', () => {
	const state = writable({
		activeFile: null,
		isSearching: false,
		similarNotes: [],
		duplicateNote: null,
		recommendedTags: [],
		lastSearchedFilePath: null,
		stagedItems: [],
	});
	return {
		discoveryState: state,
		updateDiscoveryState: (partial: Record<string, unknown>) =>
			state.update((prev) => ({ ...prev, ...partial })),
		addToStaging: vi.fn(),
		removeFromStaging: vi.fn(),
		clearStaging: vi.fn(),
	};
});

vi.mock('../../../core/store/settingsStore', () => ({
	isRagEnabled: writable(true),
	settingsStore: writable({ chat: {} }),
}));

vi.mock('../../../core/store/ragStore', () => ({
	indexingState: writable({ status: 'ready', progress: 100, errorMessage: null }),
	showIndexingIndicator: writable(false),
}));

vi.mock('../../../core/store/chatStore', () => ({
	addPendingAttachment: vi.fn(),
	activeSidebarTab: writable('discovery'),
	sessionModelId: writable(null),
	sessionProviderId: writable(null),
}));

vi.mock('../../../shared/locales/index', () => ({
	tStore: writable((key: string) => key),
}));

vi.mock('../../../shared/debugLogger', () => ({
	debugLogger: { logError: vi.fn(), logDebug: vi.fn() },
}));

vi.mock('../utils/discoveryContext', () => ({
	buildContextFromActiveFile: vi.fn().mockResolvedValue({
		similarNotes: [],
		duplicateNote: null,
		recommendedTags: [],
	}),
	applyContextResult: vi.fn(),
}));

import DiscoveryPanel from './DiscoveryPanel.svelte';
import type LuminaPlugin from '../../../main';
import { discoveryState } from '../../../core/store/discoveryStore';
import { settingsStore } from '../../../core/store/settingsStore';
import { buildContextFromActiveFile } from '../utils/discoveryContext';
import type { TFile } from 'obsidian';
import type { LuminaSettings } from '../../../core/settings/settings.types';

function createMockPlugin(): LuminaPlugin {
	return {
		app: {
			workspace: {
				getActiveFile: vi.fn(() => null),
				openLinkText: vi.fn(),
			},
			metadataCache: {
				getCache: vi.fn(() => null),
			},
		},
		settings: {
			connections: {
				providers: [],
				embedding: { mode: 'auto', providerId: '', modelId: '' },
			},
			projects: { list: [], activeProjectId: 'default' },
			rag: { minSimilarity: 0.0 },
			chat: {},
		},
		indexer: {
			indexedParentChunks: [
				{
					id: 'chunk-1',
					path: 'notes/world.md',
					text: '세계관 설명 노트',
					chunkIndex: 0,
				},
			],
			oramaDb: {},
			embed: vi.fn().mockResolvedValue([[0.1, 0.2]]),
		},
	} as unknown as LuminaPlugin;
}

describe('DiscoveryPanel 검색 빈 상태 및 오류 처리', () => {
	let target: HTMLDivElement;
	let comp: Record<string, unknown> | null = null;

	beforeEach(() => {
		vi.useFakeTimers();
		mockSearchVault.mockReset();
		vi.mocked(buildContextFromActiveFile).mockClear();
		discoveryState.set({
			activeFile: null,
			isSearching: false,
			similarNotes: [],
			duplicateNote: null,
			recommendedTags: [],
			lastSearchedFilePath: null,
			stagedItems: [],
		});
		settingsStore.set({ chat: {} } as unknown as LuminaSettings);
		target = document.createElement('div');
		document.body.appendChild(target);
	});

	afterEach(() => {
		if (comp) {
			unmount(comp);
			comp = null;
		}
		target.remove();
		vi.useRealTimers();
	});

	it('검색 결과가 0건이면 빈 결과 안내 UI를 렌더링한다', async () => {
		mockSearchVault.mockResolvedValue([]);
		comp = mount(DiscoveryPanel, {
			target,
			props: { plugin: createMockPlugin(), isActive: true },
		});

		const inputs = target.querySelectorAll<HTMLInputElement>('.lumina-discovery__search-input');
		expect(inputs.length).toBeGreaterThanOrEqual(1);

		inputs[0].value = '@@@@NOT_FOUND_QUERY@@@@';
		inputs[0].dispatchEvent(new Event('input', { bubbles: true }));
		flushSync();

		await vi.advanceTimersByTimeAsync(500);
		flushSync();

		expect(target.querySelectorAll('.lumina-discovery__card')).toHaveLength(0);
		expect(target.querySelector('.lumina-discovery__empty')).not.toBeNull();
		expect(target.querySelector('.lumina-discovery__empty')?.textContent).toContain('common.noResults');
	});

	it('후속 검색이 실패하면 이전 검색 결과 카드를 남기지 않고 초기화한다', async () => {
		const sampleResults: SearchResult[] = [
			{
				chunk: {
					id: 'chunk-1',
					path: 'notes/world.md',
					text: '세계관 설명 노트',
					chunkIndex: 0,
				},
				score: 0.9,
				rawVectorScore: 0.85,
			},
		];
		mockSearchVault
			.mockResolvedValueOnce(sampleResults)
			.mockRejectedValueOnce(new Error('Request failed, status 429'));

		comp = mount(DiscoveryPanel, {
			target,
			props: { plugin: createMockPlugin(), isActive: true },
		});

		const inputs = target.querySelectorAll<HTMLInputElement>('.lumina-discovery__search-input');

		// 1차 검색 성공: 카드 1개 표시
		inputs[0].value = '세계관';
		inputs[0].dispatchEvent(new Event('input', { bubbles: true }));
		flushSync();
		await vi.advanceTimersByTimeAsync(500);
		flushSync();
		expect(target.querySelectorAll('.lumina-discovery__card')).toHaveLength(1);

		// 2차 검색 실패(429): 이전 카드가 초기화되고 빈 상태 UI가 표시되어야 함
		inputs[0].value = '새검색어';
		inputs[0].dispatchEvent(new Event('input', { bubbles: true }));
		flushSync();
		await vi.advanceTimersByTimeAsync(500);
		flushSync();

		expect(target.querySelectorAll('.lumina-discovery__card')).toHaveLength(0);
		expect(target.querySelector('.lumina-discovery__empty')).not.toBeNull();
		expect(target.querySelector('.lumina-discovery__empty')?.textContent).toContain('common.noResults');
	});

	it('임계값 설정이 변경되면 동일 노트에 대해서도 연관 노트 컨텍스트를 즉시 재조회한다', async () => {
		const activeFile = { path: 'notes/active.md', extension: 'md', stat: { mtime: 100 } } as unknown as TFile;
		discoveryState.set({
			activeFile,
			isSearching: false,
			similarNotes: [],
			duplicateNote: null,
			recommendedTags: [],
			lastSearchedFilePath: null,
			stagedItems: [],
		});
		settingsStore.set({
			chat: {},
			rag: { minSimilarity: 0, relatedNotesMinSimilarity: 0, duplicateThreshold: 0 },
		} as unknown as LuminaSettings);

		comp = mount(DiscoveryPanel, {
			target,
			props: { plugin: createMockPlugin(), isActive: true },
		});
		flushSync();

		await vi.advanceTimersByTimeAsync(700);
		flushSync();
		expect(buildContextFromActiveFile).toHaveBeenCalledTimes(1);

		// 동일 파일/동일 mtime 상태에서 설정 스토어의 임계값 변경
		settingsStore.set({
			chat: {},
			rag: { minSimilarity: 0, relatedNotesMinSimilarity: 0.45, duplicateThreshold: 0.8 },
		} as unknown as LuminaSettings);
		flushSync();

		await vi.advanceTimersByTimeAsync(700);
		flushSync();
		expect(buildContextFromActiveFile).toHaveBeenCalledTimes(2);
	});

	it('vault-health 접근 권한이 있으면 최상단 건강 요약 바를 표시하고 클릭 시 볼트 건강검진 개요 탭을 연다', async () => {
		const { resetEntitlementState, setReleasedFeatures } = await import('../../../core/store/entitlementStore');
		const { getHealthState, resetHealthStore, setHealthActiveTab, setHealthReport } = await import('../../../core/store/healthStore');
		const { VAULT_HEALTH_VIEW_TYPE } = await import('../../../shared/constants/viewTypes');
		const viewHelper = await import('../../../core/views/viewHelper');
		const activateSpy = vi.spyOn(viewHelper, 'activateMainView').mockResolvedValue(undefined);

		resetHealthStore();
		setHealthActiveTab('history');
		setReleasedFeatures(['vault-health']);

		const mockPlugin = createMockPlugin();
		(mockPlugin.app as unknown as Record<string, unknown>).vault = {
			getMarkdownFiles: () => [
				{
					path: 'old-orphan.md',
					basename: 'old-orphan',
					extension: 'md',
					stat: { mtime: 0, size: 100 },
				},
			],
		};
		(mockPlugin.app.metadataCache as unknown as Record<string, unknown>).resolvedLinks = {};
		(mockPlugin.app.metadataCache as unknown as Record<string, unknown>).unresolvedLinks = {};

		try {
			comp = mount(DiscoveryPanel, {
				target,
				props: { plugin: mockPlugin, isActive: true },
			});
			flushSync();

			const bar = target.querySelector('.lumina-discovery__orphan-bar') as HTMLButtonElement | null;
			expect(bar).not.toBeNull();
			expect(bar?.textContent).toContain('discovery.healthBarQuick');

			// 캐시된 건강검진 리포트가 있으면 점수 + 총 이슈 수를 표시해야 함
			setHealthReport({
				scannedAt: 1000,
				totalMarkdown: 10,
				score: 78,
				totalIssues: 42,
				ragAvailable: true,
				duplicates: [],
				orphans: [],
				brokenLinks: [],
				tagFragments: [],
				missingFrontmatter: [],
				staleTasks: [],
				breakdown: {
					duplicates: { count: 0, penalty: 0, maxPenalty: 20 },
					orphans: { count: 0, penalty: 0, maxPenalty: 20 },
					brokenLinks: { count: 0, penalty: 0, maxPenalty: 20 },
					tagHygiene: { count: 0, penalty: 0, maxPenalty: 20 },
					staleTasks: { count: 0, penalty: 0, maxPenalty: 20 },
				},
			});
			flushSync();
			expect(bar?.textContent).toContain('discovery.healthBarScore');

			bar?.click();
			expect(getHealthState().activeTab).toBe('overview');
			expect(activateSpy).toHaveBeenCalledWith(mockPlugin.app.workspace, VAULT_HEALTH_VIEW_TYPE);
		} finally {
			resetEntitlementState();
			resetHealthStore();
			activateSpy.mockRestore();
		}
	});

	it('캐시된 건강 리포트가 있을 때 볼트 변경으로 고아 수가 줄면 DiscoveryHealthBar가 has-orphans 및 delta를 반영한다', async () => {
		const { resetEntitlementState, setReleasedFeatures } = await import('../../../core/store/entitlementStore');
		const { resetHealthStore, setHealthReport } = await import('../../../core/store/healthStore');

		resetHealthStore();
		setReleasedFeatures(['vault-health']);

		let vaultFiles = [
			{
				path: 'old-orphan.md',
				basename: 'old-orphan',
				extension: 'md',
				stat: { mtime: 0, size: 100 },
			},
		];
		const metaHolder: { cb: (() => void) | null } = { cb: null };
		const mockPlugin = createMockPlugin();
		(mockPlugin.app as unknown as Record<string, unknown>).vault = {
			getMarkdownFiles: () => vaultFiles,
		};
		(mockPlugin.app.metadataCache as unknown as Record<string, unknown>).resolvedLinks = {};
		(mockPlugin.app.metadataCache as unknown as Record<string, unknown>).unresolvedLinks = {};
		(mockPlugin.app.metadataCache as unknown as Record<string, unknown>).on = vi.fn(
			(ev: string, cb: () => void) => {
				if (ev === 'changed') metaHolder.cb = cb;
				return { ev };
			},
		);
		(mockPlugin.app.metadataCache as unknown as Record<string, unknown>).offref = vi.fn();

		try {
			comp = mount(DiscoveryPanel, {
				target,
				props: { plugin: mockPlugin, isActive: true },
			});
			flushSync();

			// 초기 quickSummary: orphanCount=1 -> 리포트 totalIssues=1 (orphan 1) 주입
			setHealthReport({
				scannedAt: 2000,
				totalMarkdown: 10,
				score: 90,
				totalIssues: 1,
				ragAvailable: false,
				duplicates: [],
				orphans: [
					{
						path: 'old-orphan.md',
						basename: 'old-orphan',
						folder: '',
						mtime: 0,
						size: 100,
						inlinkCount: 0,
						outlinkCount: 0,
						isEmpty: false,
						isIgnored: false,
						tags: [],
					},
				],
				brokenLinks: [],
				tagFragments: [],
				missingFrontmatter: [],
				staleTasks: [],
				breakdown: {
					duplicates: { count: 0, penalty: 0, maxPenalty: 0, skipped: true },
					orphans: { count: 1, penalty: 10, maxPenalty: 25 },
					brokenLinks: { count: 0, penalty: 0, maxPenalty: 25 },
					tagHygiene: { count: 0, penalty: 0, maxPenalty: 25 },
					staleTasks: { count: 0, penalty: 0, maxPenalty: 25 },
				},
			});
			flushSync();

			const bar = target.querySelector('.lumina-discovery__orphan-bar') as HTMLButtonElement | null;
			expect(bar?.classList.contains('has-orphans')).toBe(true);

			// 볼트에서 고아 노트가 제거되어 실시간 quickSummary가 0이 되면 delta(-1) 반영으로 이슈 0 상태
			vaultFiles = [];
			metaHolder.cb?.();
			await vi.advanceTimersByTimeAsync(350);
			flushSync();

			expect(bar?.classList.contains('has-orphans')).toBe(false);
		} finally {
			resetEntitlementState();
			resetHealthStore();
		}
	});

	it('초기 마운트 시 activeFile이 null이었다가 탭 활성화(isActive) 시 열린 노트를 감지해 컨텍스트 검색을 수행한다', async () => {
		const noteA = { path: 'notes/delayed.md', extension: 'md', stat: { mtime: 200 } } as unknown as TFile;
		let openedNote: TFile | null = null;
		const mockPlugin = createMockPlugin();
		(mockPlugin.app.workspace as unknown as Record<string, unknown>).getActiveFile = vi.fn(() => openedNote);

		const isActiveStore = writable(false);
		const isActiveRef = fromStore(isActiveStore);

		comp = mount(DiscoveryPanel, {
			target,
			props: {
				plugin: mockPlugin,
				get isActive() {
					return isActiveRef.current;
				},
			},
		});
		flushSync();

		expect(buildContextFromActiveFile).not.toHaveBeenCalled();

		// 지연 복원 등으로 뒤늦게 활성 노트가 존재하게 된 뒤 스마트 탐색 탭 활성화
		openedNote = noteA;
		isActiveStore.set(true);
		flushSync();

		await vi.advanceTimersByTimeAsync(700);
		flushSync();

		expect(buildContextFromActiveFile).toHaveBeenCalledTimes(1);
		expect(buildContextFromActiveFile).toHaveBeenCalledWith(
			mockPlugin,
			noteA,
			'',
			expect.any(AbortSignal),
		);
	});

	it('isActive 상태에서 activeFile이 null로 바뀌면 백그라운드 마크다운 리프가 있어도 되살리지 않는다', async () => {
		const bgNote = { path: 'notes/bg.md', extension: 'md', stat: { mtime: 300 } } as unknown as TFile;
		const activeNote = { path: 'notes/initial.md', extension: 'md', stat: { mtime: 100 } } as unknown as TFile;
		const mockPlugin = createMockPlugin();
		(mockPlugin.app.workspace as unknown as Record<string, unknown>).getActiveFile = vi.fn(() => null);
		(mockPlugin.app.workspace as unknown as Record<string, unknown>).getLeavesOfType = vi.fn((type: string) =>
			type === 'markdown' ? [{ view: { getViewType: () => 'markdown', file: bgNote } }] : [],
		);

		discoveryState.set({
			activeFile: activeNote,
			isSearching: false,
			similarNotes: [],
			duplicateNote: null,
			recommendedTags: [],
			lastSearchedFilePath: null,
			stagedItems: [],
		});

		comp = mount(DiscoveryPanel, {
			target,
			props: { plugin: mockPlugin, isActive: true },
		});
		flushSync();
		await vi.advanceTimersByTimeAsync(700);
		flushSync();
		expect(buildContextFromActiveFile).toHaveBeenCalledTimes(1);

		// 비마크다운 파일 열기 / 모든 노트 닫기 시뮬레이션
		discoveryState.update((prev) => ({ ...prev, activeFile: null }));
		flushSync();
		await vi.advanceTimersByTimeAsync(700);
		flushSync();

		let currentActive: TFile | null = null;
		const unsub = discoveryState.subscribe((s) => {
			currentActive = s.activeFile;
		});
		unsub();
		expect(currentActive).toBeNull();
		expect(buildContextFromActiveFile).toHaveBeenCalledTimes(1);
	});

	it('컨텍스트 검색 진행 중 activeFile이 null로 바뀌면 요청을 중단하고 로딩 상태를 해제한다', async () => {
		const activeNote = { path: 'notes/in-flight.md', extension: 'md', stat: { mtime: 400 } } as unknown as TFile;
		let capturedSignal: AbortSignal | undefined;
		const deferred: {
			resolve?: (val: { similarNotes: SearchResult[]; duplicateNote: null; recommendedTags: [] }) => void;
		} = {};

		vi.mocked(buildContextFromActiveFile).mockImplementationOnce(
			(_plugin, _file, _filter, signal) =>
				new Promise((resolve) => {
					capturedSignal = signal;
					deferred.resolve = resolve;
				}),
		);

		discoveryState.set({
			activeFile: activeNote,
			isSearching: false,
			similarNotes: [],
			duplicateNote: null,
			recommendedTags: [],
			lastSearchedFilePath: null,
			stagedItems: [],
		});

		comp = mount(DiscoveryPanel, {
			target,
			props: { plugin: createMockPlugin(), isActive: true },
		});
		flushSync();

		// 600ms 디바운스 후 컨텍스트 검색 시작 → 스피너 표시
		await vi.advanceTimersByTimeAsync(650);
		flushSync();
		expect(target.querySelector('.lumina-discovery__loading')).not.toBeNull();
		expect(target.querySelector('.lumina-discovery__context-view')).toBeNull();

		// 검색 완료 전에 활성 노트를 닫음(activeFile = null)
		discoveryState.update((prev) => ({ ...prev, activeFile: null }));
		flushSync();

		// 즉시 중단 및 로딩 해제되어 빈 컨텍스트 뷰로 복귀해야 함
		expect(capturedSignal?.aborted).toBe(true);
		expect(target.querySelector('.lumina-discovery__loading')).toBeNull();
		expect(target.querySelector('.lumina-discovery__context-view')).not.toBeNull();

		// 지연된 이전 프로미스가 뒤늦게 resolve되어도 로딩 상태가 재고착되지 않아야 함
		deferred.resolve?.({ similarNotes: [], duplicateNote: null, recommendedTags: [] });
		await Promise.resolve();
		flushSync();
		expect(target.querySelector('.lumina-discovery__loading')).toBeNull();
		expect(target.querySelector('.lumina-discovery__context-view')).not.toBeNull();
	});

	it('컨텍스트 검색 진행 중 컴포넌트가 언마운트되면 요청을 중단하고 isSearching을 해제한다', async () => {
		const activeNote = { path: 'notes/unmount.md', extension: 'md', stat: { mtime: 500 } } as unknown as TFile;
		let capturedSignal: AbortSignal | undefined;

		vi.mocked(buildContextFromActiveFile).mockImplementationOnce(
			(_plugin, _file, _filter, signal) =>
				new Promise(() => {
					capturedSignal = signal;
				}),
		);

		discoveryState.set({
			activeFile: activeNote,
			isSearching: false,
			similarNotes: [],
			duplicateNote: null,
			recommendedTags: [],
			lastSearchedFilePath: null,
			stagedItems: [],
		});

		comp = mount(DiscoveryPanel, {
			target,
			props: { plugin: createMockPlugin(), isActive: true },
		});
		flushSync();

		await vi.advanceTimersByTimeAsync(650);
		flushSync();
		expect(target.querySelector('.lumina-discovery__loading')).not.toBeNull();

		unmount(comp);
		comp = null;

		expect(capturedSignal?.aborted).toBe(true);
		let isSearchingAfterUnmount = true;
		const unsub = discoveryState.subscribe((s) => {
			isSearchingAfterUnmount = s.isSearching;
		});
		unsub();
		expect(isSearchingAfterUnmount).toBe(false);
	});

	it('moc 모드에서는 자동 채우기 툴바와 선택 체크박스를 표시하고 목록 일괄 삽입을 실행한다', () => {
		const activeMoc = { path: 'MOCs/AI MOC.md', extension: 'md', stat: { mtime: 600 } } as unknown as TFile;
		const mockEditor = {
			getCursor: vi.fn().mockReturnValue({ line: 0, ch: 0 }),
			getValue: vi.fn().mockReturnValue(''),
			getLine: vi.fn().mockReturnValue(''),
			replaceRange: vi.fn(),
		};
		const plugin = createMockPlugin();
		(plugin.app.workspace as unknown as { activeEditor: unknown }).activeEditor = { editor: mockEditor };
		(plugin.app.workspace as unknown as { getLeavesOfType: unknown }).getLeavesOfType = vi.fn().mockReturnValue([]);
		(plugin.app as unknown as { vault: unknown }).vault = { getAbstractFileByPath: vi.fn().mockReturnValue(null) };

		discoveryState.set({
			activeFile: activeMoc,
			isSearching: false,
			contextMode: 'moc',
			similarNotes: [
				{
					chunk: { id: 'p1', path: 'notes/a.md', text: 'Note A', chunkIndex: 0 },
					score: 0.85,
					rawVectorScore: 0.85,
				},
				{
					chunk: { id: 'p2', path: 'notes/b.md', text: 'Note B', chunkIndex: 0 },
					score: 0.72,
					rawVectorScore: 0.72,
				},
			] as SearchResult[],
			duplicateNote: null,
			recommendedTags: [],
			lastSearchedFilePath: activeMoc.path,
			stagedItems: [],
		});

		comp = mount(DiscoveryPanel, {
			target,
			props: { plugin, isActive: true },
		});
		flushSync();

		const badge = target.querySelector('.lumina-discovery__autofill-badge');
		expect(badge?.textContent).toContain('discovery.mocAutoFillBadge');
		const checkboxes = target.querySelectorAll<HTMLInputElement>('.lumina-discovery__card-checkbox');
		expect(checkboxes.length).toBe(2);

		const selectAllInput = target.querySelector<HTMLInputElement>('.lumina-discovery__select-all-input');
		expect(selectAllInput).not.toBeNull();
		expect(selectAllInput?.checked).toBe(true);
		expect(selectAllInput?.indeterminate).toBe(false);

		const formatBtns = target.querySelectorAll<HTMLButtonElement>('.lumina-discovery__format-btn');
		expect(formatBtns.length).toBe(2);
		expect(formatBtns[0].classList.contains('is-active')).toBe(true);
		expect(formatBtns[1].classList.contains('is-active')).toBe(false);

		const insertBtn = target.querySelector('.lumina-discovery__autofill-insert-btn') as HTMLButtonElement | null;
		expect(insertBtn).not.toBeNull();
		expect(insertBtn?.disabled).toBe(false);
		expect(insertBtn?.textContent?.trim()).toBe('discovery.insertSelectedLinks');
		insertBtn?.click();

		expect(mockEditor.replaceRange).toHaveBeenCalledWith('- [[a]]\n- [[b]]\n', { line: 0, ch: 0 });

		// 일부 선택 해제 시 마스터 체크박스가 indeterminate 상태로 전환
		checkboxes[0].click();
		flushSync();
		expect(selectAllInput?.checked).toBe(false);
		expect(selectAllInput?.indeterminate).toBe(true);

		// 할 일(체크리스트) 세그먼트로 전환 시 버튼 문구가 동적으로 변경되고 체크리스트 형식으로 삽입
		formatBtns[1].click();
		flushSync();
		expect(formatBtns[0].classList.contains('is-active')).toBe(false);
		expect(formatBtns[1].classList.contains('is-active')).toBe(true);
		expect(insertBtn?.textContent?.trim()).toBe('discovery.insertSelectedChecklist');
		insertBtn?.click();

		expect(mockEditor.replaceRange).toHaveBeenLastCalledWith('- [ ] [[b]]\n', { line: 0, ch: 0 });

		// 마스터 체크박스 클릭으로 전체 선택 → 재클릭으로 전체 해제 시 삽입 버튼 비활성화
		selectAllInput?.click();
		flushSync();
		expect(selectAllInput?.checked).toBe(true);
		expect(insertBtn?.disabled).toBe(false);

		selectAllInput?.click();
		flushSync();
		expect(selectAllInput?.checked).toBe(false);
		expect(insertBtn?.disabled).toBe(true);
	});

	it('중복 경고에서 건강검진 이동 버튼 클릭 시 활성 노트와 대상 경로를 함께 전달한다', async () => {
		const { resetEntitlementState, setReleasedFeatures } = await import('../../../core/store/entitlementStore');
		const { getHealthState, resetHealthStore } = await import('../../../core/store/healthStore');
		const { VAULT_HEALTH_VIEW_TYPE } = await import('../../../shared/constants/viewTypes');
		const viewHelper = await import('../../../core/views/viewHelper');
		const callOrder: string[] = [];
		const activateSpy = vi.spyOn(viewHelper, 'activateMainView').mockImplementation(async () => {
			callOrder.push('activate');
		});

		resetHealthStore();
		setReleasedFeatures(['vault-health']);

		const activeFile = { path: 'notes/active.md', extension: 'md', stat: { mtime: 700 } } as unknown as TFile;
		const plugin = createMockPlugin();
		const getLeavesSpy = vi.fn().mockReturnValue([]);
		(plugin.app.workspace as unknown as { getLeavesOfType: unknown }).getLeavesOfType = getLeavesSpy;
		(plugin.app as unknown as { vault: unknown }).vault = {
			getMarkdownFiles: () => [],
			getAbstractFileByPath: vi.fn().mockReturnValue(null),
		};
		(plugin.app.metadataCache as unknown as Record<string, unknown>).resolvedLinks = {};
		(plugin.app.metadataCache as unknown as Record<string, unknown>).unresolvedLinks = {};

		discoveryState.set({
			activeFile,
			isSearching: false,
			similarNotes: [],
			duplicateNote: {
				chunk: { id: 'dup-1', path: 'notes/duplicate.md', text: '중복 내용', chunkIndex: 0 },
				score: 0.95,
				rawVectorScore: 0.95,
			} as SearchResult,
			recommendedTags: [],
			lastSearchedFilePath: activeFile.path,
			stagedItems: [],
		});

		try {
			comp = mount(DiscoveryPanel, {
				target,
				props: { plugin, isActive: true },
			});
			flushSync();

			const btn = target.querySelector<HTMLButtonElement>('.lumina-discovery__warning-health-btn');
			expect(btn).not.toBeNull();
			btn?.click();
			await Promise.resolve();

			expect(activateSpy).toHaveBeenCalledWith(plugin.app.workspace, VAULT_HEALTH_VIEW_TYPE);
			expect(getHealthState().activeTab).toBe('duplicates');
			expect(getHealthState().focusedDuplicatePath).toBe('notes/duplicate.md');
			expect(getHealthState().focusedDuplicateSourcePath).toBe('notes/active.md');
			expect(getHealthState().focusedDuplicateSimilarity).toBe(0.95);
			expect(getHealthState().focusedDuplicateSeq).toBe(1);

			// 이미 열린 뷰가 있을 때는 뷰 활성화 후 포커스 시퀀스를 갱신
			getLeavesSpy.mockReturnValue([{}]);
			const prevSeq = getHealthState().focusedDuplicateSeq;
			btn?.click();
			await vi.advanceTimersByTimeAsync(0);
			expect(callOrder).toEqual(['activate', 'activate']);
			expect(getHealthState().focusedDuplicateSeq).toBe(prevSeq + 1);
		} finally {
			activateSpy.mockRestore();
			resetHealthStore();
			resetEntitlementState();
		}
	});

	it('검색 모드에서 볼트 검색 헤더를 표시하고 연관 노트로 돌아가기 버튼 클릭 시 컨텍스트 모드로 복귀한다', async () => {
		mockSearchVault.mockResolvedValueOnce([
			{
				chunk: { id: 'chunk-1', path: 'notes/world.md', text: '세계관 설명 노트', chunkIndex: 0 },
				score: 0.9,
				rawVectorScore: 0.85,
			},
		]);

		comp = mount(DiscoveryPanel, {
			target,
			props: { plugin: createMockPlugin(), isActive: true },
		});

		const searchInput = target.querySelector<HTMLInputElement>('.lumina-discovery__search-input');
		expect(searchInput).not.toBeNull();

		searchInput!.value = '세계관';
		searchInput!.dispatchEvent(new Event('input', { bubbles: true }));
		flushSync();
		await vi.advanceTimersByTimeAsync(500);
		flushSync();

		const modeBar = target.querySelector('.lumina-discovery__mode-bar');
		expect(modeBar).not.toBeNull();
		expect(modeBar?.textContent).toContain('discovery.searchResultsHeader');

		const backBtn = target.querySelector<HTMLButtonElement>('.lumina-discovery__mode-back-btn');
		expect(backBtn).not.toBeNull();
		backBtn?.click();
		flushSync();

		// 검색어 초기화 후 컨텍스트 뷰로 즉시 복귀
		expect(searchInput?.value).toBe('');
		expect(target.querySelector('.lumina-discovery__mode-bar')).toBeNull();
		expect(target.querySelector('.lumina-discovery__context-view')).not.toBeNull();
	});

	it('필터 입력창 포커스 시 볼트 폴더·태그 자동 목록 팝오버를 열고 선택 시 칩 및 필터 쿼리에 반영한다', async () => {
		const activeNote = { path: 'notes/active.md', extension: 'md', stat: { mtime: 800 } } as unknown as TFile;
		discoveryState.set({
			activeFile: activeNote,
			isSearching: false,
			similarNotes: [
				{
					chunk: { id: 'p1', path: '01 Projects/guide.md', text: 'Guide', chunkIndex: 0 },
					score: 0.8,
					rawVectorScore: 0.8,
				},
			] as SearchResult[],
			duplicateNote: null,
			recommendedTags: [],
			lastSearchedFilePath: activeNote.path,
			stagedItems: [],
		});

		const plugin = createMockPlugin();
		(plugin.app as unknown as Record<string, unknown>).vault = {
			getAllLoadedFiles: () => [
				{ path: '01 Projects', children: [] },
				{ path: 'Areas', children: [] },
			],
			getMarkdownFiles: () => [],
		};
		(plugin.app.metadataCache as unknown as Record<string, unknown>).getTags = () => ({
			'#rag': 4,
			'#obsidian': 2,
		});

		comp = mount(DiscoveryPanel, {
			target,
			props: { plugin, isActive: true },
		});
		flushSync();
		await vi.advanceTimersByTimeAsync(700);
		flushSync();
		vi.mocked(buildContextFromActiveFile).mockClear();

		const filterInput = target.querySelector<HTMLInputElement>('.lumina-discovery__filter-input');
		expect(filterInput).not.toBeNull();

		// 포커스 시 body 포털 팝오버에 폴더·태그 옵션 렌더링
		filterInput!.dispatchEvent(new FocusEvent('focus'));
		flushSync();

		const popover = document.body.querySelector('.lumina-discovery__filter-popover');
		expect(popover).not.toBeNull();
		const options = Array.from(popover!.querySelectorAll<HTMLButtonElement>('.lumina-discovery__filter-option'));
		expect(options.some(opt => opt.textContent?.includes('01 Projects'))).toBe(true);
		expect(options.some(opt => opt.textContent?.includes('rag'))).toBe(true);

		// 폴더 선택 -> 칩 생성 및 팝오버 닫힘 -> 컨텍스트 재조회 시 folder:"01 Projects" 전달
		const folderOption = options.find(opt => opt.textContent?.includes('01 Projects'));
		folderOption?.click();
		flushSync();

		expect(document.body.querySelector('.lumina-discovery__filter-popover')).toBeNull();
		const chips = target.querySelectorAll('.lumina-discovery__filter-chip');
		expect(chips).toHaveLength(1);
		expect(chips[0].textContent).toContain('01 Projects');
		expect(target.querySelector('.lumina-discovery__filter-badge')).not.toBeNull();

		await vi.advanceTimersByTimeAsync(700);
		flushSync();
		expect(buildContextFromActiveFile).toHaveBeenCalledWith(
			plugin,
			activeNote,
			'folder:"01 Projects"',
			expect.any(AbortSignal),
		);

		// 칩 제거 버튼 클릭 시 필터가 비워지고 필터 적용 뱃지가 사라짐
		const removeChipBtn = target.querySelector<HTMLButtonElement>('.lumina-discovery__filter-chip-remove');
		removeChipBtn?.click();
		flushSync();
		expect(target.querySelectorAll('.lumina-discovery__filter-chip')).toHaveLength(0);
		expect(target.querySelector('.lumina-discovery__filter-badge')).toBeNull();
	});

	it('empty-note 모드에서는 제목 기반 추천 배지와 보조 안내 문구를 함께 렌더링한다', () => {
		const emptyNote = { path: 'notes/새 주제.md', extension: 'md', stat: { mtime: 900 } } as unknown as TFile;
		discoveryState.set({
			activeFile: emptyNote,
			isSearching: false,
			contextMode: 'empty-note',
			similarNotes: [
				{
					chunk: { id: 'p1', path: 'notes/related.md', text: 'Related content', chunkIndex: 0 },
					score: 0.82,
					rawVectorScore: 0.82,
				},
			] as SearchResult[],
			duplicateNote: null,
			recommendedTags: [],
			lastSearchedFilePath: emptyNote.path,
			stagedItems: [],
		});

		comp = mount(DiscoveryPanel, {
			target,
			props: { plugin: createMockPlugin(), isActive: true },
		});
		flushSync();

		expect(target.querySelector('.lumina-discovery__autofill-badge')?.textContent).toContain(
			'discovery.emptyNoteTitleBadge',
		);
		expect(target.querySelector('.lumina-discovery__autofill-hint')?.textContent).toContain(
			'discovery.emptyNoteAutoFillHint',
		);
	});

	it('검색 모드에서 자유 텍스트 필터 입력 시 결과를 필터링하고 초기화 버튼으로 복원한다', async () => {
		const sampleResults: SearchResult[] = [
			{
				chunk: {
					id: 'chunk-1',
					path: 'notes/world.md',
					text: '세계관 설명 노트',
					chunkIndex: 0,
				},
				score: 0.9,
				rawVectorScore: 0.85,
			},
		];
		mockSearchVault.mockImplementation((_q: string, chunks: unknown[]) =>
			Promise.resolve(chunks.length > 0 ? sampleResults : []),
		);

		comp = mount(DiscoveryPanel, {
			target,
			props: { plugin: createMockPlugin(), isActive: true },
		});
		flushSync();

		const searchInput = target.querySelector<HTMLInputElement>('.lumina-discovery__search-input');
		const filterInput = target.querySelector<HTMLInputElement>('.lumina-discovery__filter-input');
		expect(searchInput).not.toBeNull();
		expect(filterInput).not.toBeNull();

		searchInput!.value = '세계관';
		searchInput!.dispatchEvent(new Event('input', { bubbles: true }));
		flushSync();
		await vi.advanceTimersByTimeAsync(500);
		flushSync();
		expect(target.querySelectorAll('.lumina-discovery__card')).toHaveLength(1);
		expect(target.querySelector('.lumina-discovery__mode-filter-badge')).toBeNull();

		// 일치하지 않는 자유 텍스트 필터 입력 시 0건 + 필터 적용 배지 표시
		filterInput!.value = 'nonexistent_filter_tag_query';
		filterInput!.dispatchEvent(new Event('input', { bubbles: true }));
		flushSync();
		expect(target.querySelector('.lumina-discovery__mode-filter-badge')).not.toBeNull();

		await vi.advanceTimersByTimeAsync(500);
		flushSync();
		expect(target.querySelectorAll('.lumina-discovery__card')).toHaveLength(0);
		expect(target.querySelector('.lumina-discovery__empty')).not.toBeNull();

		// 필터 초기화 버튼 클릭 시 필터 배지 제거 및 기존 검색 결과 복원
		const clearFilterBtn = target.querySelector<HTMLButtonElement>(
			'.lumina-discovery__field--filter .lumina-discovery__clear-btn',
		);
		expect(clearFilterBtn).not.toBeNull();
		clearFilterBtn!.click();
		flushSync();
		await vi.advanceTimersByTimeAsync(500);
		flushSync();

		expect(target.querySelector('.lumina-discovery__mode-filter-badge')).toBeNull();
		expect(target.querySelectorAll('.lumina-discovery__card')).toHaveLength(1);
	});
});

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { TFile, type App, type EventRef } from 'obsidian';
import type LuminaPlugin from '../../../../main';
import type {
	OrphanFilterConfig,
	OrphanLinkSuggestion,
	OrphanNoteItem,
} from '../../../../shared/types/orphan.types';
import * as orphanScanner from '../orphanScanner';
import * as orphanRecommender from '../orphanRecommender';
import {
	createOrphanScanCoordinator,
	type OrphanScanCoordinatorContext,
} from '../orphanScanCoordinator';

function makeFile(path: string): TFile {
	const name = path.split('/').pop() ?? path;
	const basename = name.replace(/\.md$/i, '');
	return Object.assign(new TFile(), {
		path,
		name,
		basename,
		extension: 'md',
		stat: { ctime: 0, mtime: 100, size: 100 },
	});
}

function makeItem(path: string): OrphanNoteItem {
	const basename = (path.split('/').pop() ?? path).replace(/\.md$/i, '');
	return {
		path,
		basename,
		folder: path.includes('/') ? path.split('/')[0] : '',
		mtime: 100,
		size: 100,
		inlinkCount: 0,
		outlinkCount: 0,
		isEmpty: false,
		isIgnored: false,
		tags: [],
	};
}

function makeDefaultScanOptions(): OrphanFilterConfig {
	return {
		mode: 'isolated',
		gracePeriodDays: 7,
		includeCanvasRefs: true,
		emptyOnly: false,
		folderFilter: '',
		searchQuery: '',
		showIgnored: false,
		sortBy: 'mtime-desc',
		ignoredPaths: [],
		ignoredFolders: [],
		ignoredTags: [],
		excludedPaths: [],
	};
}

describe('orphanScanCoordinator', () => {
	beforeEach(() => {
		vi.restoreAllMocks();
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	function createHarness(app: App) {
		let checkedPaths: string[] = [];
		let selectedPath: string | null = null;
		let items: OrphanNoteItem[] = [];
		let totalMarkdown = 0;
		let ignoredCount = 0;
		let isScanning = false;
		let previewText = '';
		let suggestions: OrphanLinkSuggestion[] = [];
		let isLoadingDetail = false;
		const clearAiProposal = vi.fn();

		const plugin = { app } as unknown as LuminaPlugin;
		const ctx: OrphanScanCoordinatorContext = {
			getPlugin: () => plugin,
			getScanOptions: makeDefaultScanOptions,
			getExcludedPaths: () => [],
			getCheckedPaths: () => checkedPaths,
			setCheckedPaths: (v) => {
				checkedPaths = v;
			},
			getSelectedPath: () => selectedPath,
			setSelectedPath: (v) => {
				selectedPath = v;
			},
			setItems: (v) => {
				items = v;
			},
			setTotalMarkdown: (v) => {
				totalMarkdown = v;
			},
			setIgnoredCount: (v) => {
				ignoredCount = v;
			},
			setIsScanning: (v) => {
				isScanning = v;
			},
			setPreviewText: (v) => {
				previewText = v;
			},
			setSuggestions: (v) => {
				suggestions = v;
			},
			setIsLoadingDetail: (v) => {
				isLoadingDetail = v;
			},
			clearAiProposal,
		};

		const coordinator = createOrphanScanCoordinator(ctx);
		return {
			coordinator,
			clearAiProposal,
			getState: () => ({
				checkedPaths,
				selectedPath,
				items,
				totalMarkdown,
				ignoredCount,
				isScanning,
				previewText,
				suggestions,
				isLoadingDetail,
			}),
			setInitialSelection: (checked: string[], selected: string | null) => {
				checkedPaths = checked;
				selectedPath = selected;
			},
		};
	}

	it('스캔 경합 시 오래된 스캔 결과가 최신 결과를 덮어쓰지 않고 체크·선택 상태를 보정한다', async () => {
		const mockApp = {
			vault: { on: vi.fn(), offref: vi.fn() },
			metadataCache: { on: vi.fn(), offref: vi.fn() },
		} as unknown as App;

		const harness = createHarness(mockApp);
		harness.setInitialSelection(['Orphan/a.md', 'Orphan/stale.md'], 'Orphan/stale.md');

		let resolveFirst!: (val: orphanScanner.OrphanScanResult) => void;
		const firstPromise = new Promise<orphanScanner.OrphanScanResult>((res) => {
			resolveFirst = res;
		});

		const scanSpy = vi
			.spyOn(orphanScanner, 'scanOrphanNotes')
			.mockReturnValueOnce(firstPromise)
			.mockResolvedValueOnce({
				items: [makeItem('Orphan/a.md'), makeItem('Orphan/b.md')],
				totalMarkdown: 10,
				ignoredCount: 1,
			});

		const p1 = harness.coordinator.runScan();
		const p2 = harness.coordinator.runScan();

		await p2;
		expect(harness.getState().items.map((i) => i.path)).toEqual(['Orphan/a.md', 'Orphan/b.md']);
		expect(harness.getState().checkedPaths).toEqual(['Orphan/a.md']);
		expect(harness.getState().selectedPath).toBe('Orphan/a.md');
		expect(harness.getState().isScanning).toBe(false);

		// 지연된 첫 번째 스캔이 뒤늦게 완료되어도 최신 상태를 덮어쓰지 않는다
		resolveFirst({
			items: [makeItem('Orphan/old.md')],
			totalMarkdown: 1,
			ignoredCount: 0,
		});
		await p1;

		expect(scanSpy).toHaveBeenCalledTimes(2);
		expect(harness.getState().items.map((i) => i.path)).toEqual(['Orphan/a.md', 'Orphan/b.md']);
		expect(harness.getState().totalMarkdown).toBe(10);
	});

	it('인스펙터 로딩 시 null/미존재 파일을 정리하고 연속 선택 시 이전 비동기 결과를 무시한다', async () => {
		const fileA = makeFile('Orphan/a.md');
		const fileB = makeFile('Orphan/b.md');
		const fileMap: Record<string, TFile> = {
			[fileA.path]: fileA,
			[fileB.path]: fileB,
		};

		let resolveReadA!: (v: string) => void;
		const readAPromise = new Promise<string>((res) => {
			resolveReadA = res;
		});

		const mockApp = {
			vault: {
				getAbstractFileByPath: (p: string) => fileMap[p] ?? null,
				read: vi.fn((f: TFile) =>
					f.path === fileA.path ? readAPromise : Promise.resolve('B'.repeat(1600)),
				),
				on: vi.fn(),
				offref: vi.fn(),
			},
			metadataCache: { on: vi.fn(), offref: vi.fn() },
		} as unknown as App;

		vi.spyOn(orphanRecommender, 'recommendLinksForOrphan').mockResolvedValue([
			{
				path: 'Notes/hub.md',
				basename: 'hub',
				folder: 'Notes',
				score: 0.9,
				reason: 'metadata',
				backlinkCount: 3,
			},
		]);

		const harness = createHarness(mockApp);

		const loadA = harness.coordinator.loadInspectorForPath(fileA.path);
		const loadB = harness.coordinator.loadInspectorForPath(fileB.path);

		await loadB;
		expect(harness.clearAiProposal).toHaveBeenCalledTimes(2);
		expect(harness.getState().previewText).toHaveLength(1500);
		expect(harness.getState().suggestions).toHaveLength(1);
		expect(harness.getState().isLoadingDetail).toBe(false);

		resolveReadA('A 본문');
		await loadA;
		expect(harness.getState().previewText).toHaveLength(1500);

		await harness.coordinator.loadInspectorForPath(null);
		expect(harness.getState().previewText).toBe('');
		expect(harness.getState().suggestions).toEqual([]);
	});

	it('볼트 이벤트 디바운스 재스캔과 destroy 시 타이머·리스너·캐시 정리를 수행한다', async () => {
		vi.useFakeTimers();

		const listeners: Record<string, Array<() => void>> = {};
		const vaultRefs = [{ id: 'v1' }, { id: 'v2' }, { id: 'v3' }] as unknown as EventRef[];
		const metaRef = { id: 'm1' } as unknown as EventRef;
		let vIdx = 0;

		const vaultOffref = vi.fn();
		const metaOffref = vi.fn();

		const mockApp = {
			vault: {
				on: vi.fn((evt: string, cb: () => void) => {
					listeners[evt] = listeners[evt] ?? [];
					listeners[evt].push(cb);
					return vaultRefs[vIdx++];
				}),
				offref: vaultOffref,
			},
			metadataCache: {
				on: vi.fn((evt: string, cb: () => void) => {
					listeners[`meta:${evt}`] = listeners[`meta:${evt}`] ?? [];
					listeners[`meta:${evt}`].push(cb);
					return metaRef;
				}),
				offref: metaOffref,
			},
		} as unknown as App;

		const scanSpy = vi.spyOn(orphanScanner, 'scanOrphanNotes').mockResolvedValue({
			items: [],
			totalMarkdown: 0,
			ignoredCount: 0,
		});
		const clearCacheSpy = vi.spyOn(orphanScanner, 'clearCanvasRefCache');

		const harness = createHarness(mockApp);
		harness.coordinator.subscribeVaultEvents();

		// 짧은 간격으로 여러 이벤트 발생 시 1회만 디바운스 실행
		listeners.create[0]();
		listeners.rename[0]();
		listeners['meta:changed'][0]();
		expect(scanSpy).not.toHaveBeenCalled();

		await vi.advanceTimersByTimeAsync(250);
		expect(scanSpy).toHaveBeenCalledTimes(1);

		// 예약된 타이머가 있는 상태에서 destroy 호출 시 재스캔 취소 및 리소스 해제
		listeners.delete[0]();
		harness.coordinator.destroy();
		await vi.advanceTimersByTimeAsync(300);

		expect(scanSpy).toHaveBeenCalledTimes(1);
		expect(vaultOffref).toHaveBeenCalledTimes(3);
		expect(metaOffref).toHaveBeenCalledTimes(1);
		expect(clearCacheSpy).toHaveBeenCalledTimes(1);
	});
});

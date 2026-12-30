import { describe, it, expect, beforeEach } from 'vitest';
import { TFile, type App } from 'obsidian';
import {
	DEVICE_WATCH_DAILY_USAGE_KEY,
	getBatchWatchState,
	getLocalDateKey,
	hydrateDailyUsage,
	hydrateWatchStagedAndLogs,
	readDeviceDailyUsage,
	resetBatchWatchStore,
	writeDeviceDailyUsage,
} from '../../../../core/store/batchWatchStore';
import type {
	WatchActivityLogEntry,
	WatchStagedItem,
} from '../../../../shared/types/batchWatch.types';
import {
	MAX_PERSISTED_BYTES,
	WATCH_STATE_CACHE_VERSION,
	getWatchStateCachePath,
	loadPersistedWatchState,
	savePersistedWatchState,
} from '../watchStatePersistence';

function makeFile(path: string): TFile {
	const name = path.split('/').pop() ?? path;
	const basename = name.replace(/\.md$/i, '');
	return Object.assign(new TFile(), {
		path,
		name,
		basename,
		extension: 'md',
		stat: { ctime: 0, mtime: 0, size: 100 },
	});
}

function createMemoryVaultApp(existingFiles: string[] = [], configDir = '.obsidian') {
	const files = new Map<string, string>();
	const dirs = new Set<string>();
	const fileObjs = new Map<string, TFile>();
	for (const p of existingFiles) {
		fileObjs.set(p, makeFile(p));
	}
	const localStore = new Map<string, unknown>();

	const app = {
		vault: {
			configDir,
			getAbstractFileByPath: (p: string) => fileObjs.get(p) ?? null,
			adapter: {
				exists: async (p: string) => files.has(p) || dirs.has(p),
				read: async (p: string) => {
					const val = files.get(p);
					if (val === undefined) throw new Error(`ENOENT: ${p}`);
					return val;
				},
				write: async (p: string, data: string) => {
					files.set(p, data);
				},
				mkdir: async (p: string) => {
					dirs.add(p);
				},
				rename: async (from: string, to: string) => {
					const data = files.get(from);
					if (data === undefined) throw new Error(`ENOENT: ${from}`);
					files.delete(from);
					files.set(to, data);
				},
				remove: async (p: string) => {
					files.delete(p);
				},
			},
		},
		loadLocalStorage: (key: string) => localStore.get(key),
		saveLocalStorage: (key: string, data: unknown) => {
			localStore.set(key, data);
		},
	} as unknown as App;

	return { app, files, dirs, fileObjs, localStore };
}

function makeStagedItem(id: string, path: string, rawContent = 'hello'): WatchStagedItem {
	const basename = (path.split('/').pop() ?? path).replace(/\.md$/i, '');
	return {
		id,
		ruleId: 'rule-1',
		ruleName: 'Inbox Rule',
		path,
		basename,
		createdAt: Date.now(),
		steps: [],
		stagedRawContent: rawContent,
		tokensUsed: 10,
	};
}

function makeLogEntry(id: string, path: string, timestamp = Date.now()): WatchActivityLogEntry {
	return {
		id,
		timestamp,
		ruleId: 'rule-1',
		ruleName: 'Inbox Rule',
		path,
		status: 'staged',
	};
}

describe('watchStatePersistence 및 일일 사용량 영속화 테스트', () => {
	beforeEach(() => {
		resetBatchWatchStore();
	});

	it('stagedItems와 activityLog를 저장·복원하고 존재하지 않는 파일(유령 항목)은 prune 한다', async () => {
		const { app } = createMemoryVaultApp(['00_Inbox/exists.md']);
		const staged = [
			makeStagedItem('s-1', '00_Inbox/exists.md'),
			makeStagedItem('s-2', '00_Inbox/deleted.md'),
		];
		const logs = [
			makeLogEntry('l-1', '00_Inbox/exists.md', 1000),
			makeLogEntry('l-2', '00_Inbox/deleted.md', 2000),
		];

		await savePersistedWatchState(app, staged, logs);
		const loaded = await loadPersistedWatchState(app);

		expect(loaded).not.toBeNull();
		expect(loaded!.prunedCount).toBe(1);
		expect(loaded!.stagedItems).toHaveLength(1);
		expect(loaded!.stagedItems[0].id).toBe('s-1');
		expect(loaded!.activityLog.map((l) => l.id)).toEqual(['l-2', 'l-1']);
	});

	it('손상된 JSON이나 잘못된 스키마 버전은 예외 없이 null을 반환한다', async () => {
		const { app, files } = createMemoryVaultApp(['00_Inbox/a.md']);
		const cachePath = getWatchStateCachePath(app);

		files.set(cachePath, '{not-valid-json');
		expect(await loadPersistedWatchState(app)).toBeNull();

		files.set(
			cachePath,
			JSON.stringify({
				version: WATCH_STATE_CACHE_VERSION + 99,
				savedAt: Date.now(),
				stagedItems: [],
				activityLog: [],
			}),
		);
		expect(await loadPersistedWatchState(app)).toBeNull();
	});

	it('직렬화 크기가 MAX_PERSISTED_BYTES를 초과하면 오래된 stagedItems부터 절삭한다', async () => {
		const { app, files } = createMemoryVaultApp(['00_Inbox/new.md', '00_Inbox/old.md']);
		const bigContent = 'x'.repeat(MAX_PERSISTED_BYTES + 1024);
		const newest = makeStagedItem('newest', '00_Inbox/new.md', 'small');
		const oldest = makeStagedItem('oldest', '00_Inbox/old.md', bigContent);

		await savePersistedWatchState(app, [newest, oldest], []);
		const raw = files.get(getWatchStateCachePath(app))!;
		expect(raw.length).toBeLessThanOrEqual(MAX_PERSISTED_BYTES);

		const loaded = await loadPersistedWatchState(app);
		expect(loaded!.stagedItems.map((s) => s.id)).toEqual(['newest']);
	});

	it('사용자 지정 Vault#configDir 경로를 그대로 사용해 캐시를 저장·복원한다', async () => {
		const { app, files } = createMemoryVaultApp(['00_Inbox/a.md'], '.custom-config');
		const cachePath = getWatchStateCachePath(app);
		expect(cachePath).toBe('.custom-config/plugins/lumina/storage/batch_watch_state.json');

		await savePersistedWatchState(app, [makeStagedItem('s-1', '00_Inbox/a.md')], []);
		expect(files.has(cachePath)).toBe(true);

		const loaded = await loadPersistedWatchState(app);
		expect(loaded!.stagedItems.map((s) => s.id)).toEqual(['s-1']);
	});

	it('기기별 일일 사용량(readDeviceDailyUsage/writeDeviceDailyUsage)과 날짜 롤오버가 정상 동작한다', () => {
		const { app, localStore } = createMemoryVaultApp();
		const today = getLocalDateKey();

		writeDeviceDailyUsage(today, 7, app);
		expect(readDeviceDailyUsage(app)).toEqual({ dateKey: today, count: 7 });

		hydrateDailyUsage(readDeviceDailyUsage(app));
		expect(getBatchWatchState().dailyDateKey).toBe(today);
		expect(getBatchWatchState().dailyProcessedCount).toBe(7);

		// 과거 날짜 데이터 복원 시 0으로 유지/초기화
		resetBatchWatchStore();
		localStore.set(DEVICE_WATCH_DAILY_USAGE_KEY, { dateKey: '2020-01-01', count: 25 });
		hydrateDailyUsage(readDeviceDailyUsage(app));
		expect(getBatchWatchState().dailyDateKey).toBe(today);
		expect(getBatchWatchState().dailyProcessedCount).toBe(0);

		// 손상된 값은 null 반환
		localStore.set(DEVICE_WATCH_DAILY_USAGE_KEY, 'invalid-json');
		expect(readDeviceDailyUsage(app)).toBeNull();
	});

	it('hydrateWatchStagedAndLogs는 메모리 최신 항목을 우선 유지하며 중복을 제거한다', () => {
		const memItem = makeStagedItem('mem-1', '00_Inbox/a.md', 'latest');
		hydrateWatchStagedAndLogs([memItem], [makeLogEntry('log-1', '00_Inbox/a.md', 500)]);

		const diskDup = makeStagedItem('disk-1', '00_Inbox/a.md', 'stale');
		const diskOther = makeStagedItem('disk-2', '00_Inbox/b.md', 'other');
		hydrateWatchStagedAndLogs(
			[diskDup, diskOther],
			[makeLogEntry('log-1', '00_Inbox/a.md', 100), makeLogEntry('log-2', '00_Inbox/b.md', 900)],
		);

		const state = getBatchWatchState();
		expect(state.stagedItems.map((s) => s.id)).toEqual(['mem-1', 'disk-2']);
		expect(state.activityLog.map((l) => l.id)).toEqual(['log-2', 'log-1']);
	});
});

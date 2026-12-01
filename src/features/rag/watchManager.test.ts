import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { TFile, TFolder, type EventRef } from 'obsidian';
import type LuminaPlugin from '../../main';
import { DEFAULT_SETTINGS } from '../../core/settings/defaultSettings';
import { initProjectStore } from '../../core/store/projectStore';
import { RagWatchManager } from './watchManager';

type VaultCallback = (...args: unknown[]) => void;

function createMockPlugin() {
	const handlers = new Map<string, VaultCallback>();
	const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as typeof DEFAULT_SETTINGS;
	settings.rag.maxFileSizeMB = 5;
	settings.chat.historyPath = 'ChatHistory';

	const updateIndex = vi.fn().mockResolvedValue(undefined);
	const offref = vi.fn();

	const indexer = {
		indexing: false,
		indexedPaths: new Set<string>(['Notes/indexed.md', 'FolderA/sub.md']),
		updateIndex,
	};

	const plugin = {
		app: {
			vault: {
				configDir: '.obsidian',
				on: vi.fn((event: string, cb: VaultCallback) => {
					handlers.set(event, cb);
					return { event } as unknown as EventRef;
				}),
				offref,
			},
		},
		settings,
		indexer,
	} as unknown as LuminaPlugin;

	return { plugin, handlers, indexer, updateIndex, offref };
}

function makeFile(filePath: string, ext = 'md', size = 100): TFile {
	return Object.assign(new TFile(), {
		path: filePath,
		name: filePath.split('/').pop() ?? filePath,
		extension: ext,
		stat: { ctime: 0, mtime: 0, size },
	});
}

describe('RagWatchManager', () => {
	beforeEach(() => {
		vi.useFakeTimers();
		vi.clearAllMocks();
		initProjectStore(
			[
				{
					id: 'default',
					name: 'Default',
					ragExcludedPaths: ['ExcludedDir'],
					ragIncludedPaths: [],
				} as never,
			],
			'default',
		);
	});

	afterEach(() => {
		vi.useRealTimers();
		vi.restoreAllMocks();
	});

	it('지원되는 일반 마크다운 수정 시 2초 디바운스 후 updateIndex를 1회 호출한다', async () => {
		const { plugin, handlers, updateIndex } = createMockPlugin();
		const mgr = new RagWatchManager(plugin);
		mgr.registerWatchEvents();

		const file = makeFile('Notes/hello.md');
		handlers.get('modify')?.(file);
		handlers.get('modify')?.(file);

		await vi.advanceTimersByTimeAsync(1999);
		expect(updateIndex).not.toHaveBeenCalled();

		await vi.advanceTimersByTimeAsync(1);
		expect(updateIndex).toHaveBeenCalledTimes(1);
	});

	it('숨김 경로, 미지원 확장자, 제외 폴더, 채팅 히스토리, 용량 초과 파일은 무시한다', async () => {
		const { plugin, handlers, updateIndex } = createMockPlugin();
		const mgr = new RagWatchManager(plugin);
		mgr.registerWatchEvents();

		handlers.get('create')?.(makeFile('.hidden/a.md'));
		handlers.get('create')?.(makeFile('Notes/img.png', 'png'));
		handlers.get('create')?.(makeFile('ExcludedDir/skip.md'));
		handlers.get('create')?.(makeFile('ChatHistory/log.md'));
		handlers.get('create')?.(makeFile('Notes/huge.md', 'md', 10 * 1024 * 1024));

		await vi.advanceTimersByTimeAsync(3000);
		expect(updateIndex).not.toHaveBeenCalled();
	});

	it('인덱싱 중인 경우 재예약하여 완료 후 updateIndex를 실행한다', async () => {
		const { plugin, handlers, indexer, updateIndex } = createMockPlugin();
		indexer.indexing = true;

		const mgr = new RagWatchManager(plugin);
		mgr.registerWatchEvents();

		handlers.get('modify')?.(makeFile('Notes/live.md'));
		await vi.advanceTimersByTimeAsync(2000);
		expect(updateIndex).not.toHaveBeenCalled();

		indexer.indexing = false;
		await vi.advanceTimersByTimeAsync(2000);
		expect(updateIndex).toHaveBeenCalledTimes(1);
	});

	it('폴더 삭제 및 rename 이벤트에서 인덱싱된 하위 파일이 있으면 업데이트를 예약한다', async () => {
		const { plugin, handlers, updateIndex } = createMockPlugin();
		const mgr = new RagWatchManager(plugin);
		mgr.registerWatchEvents();

		const folder = Object.assign(new TFolder(), { path: 'FolderA', name: 'FolderA' });
		handlers.get('delete')?.(folder);
		await vi.advanceTimersByTimeAsync(2000);
		expect(updateIndex).toHaveBeenCalledTimes(1);

		const renamedFile = makeFile('ExcludedDir/moved.md');
		handlers.get('rename')?.(renamedFile, 'Notes/indexed.md');
		await vi.advanceTimersByTimeAsync(2000);
		expect(updateIndex).toHaveBeenCalledTimes(2);
	});

	it('clearWatchEvents는 예약된 타이머를 취소하고 모든 vault 이벤트 리스너를 해제한다', async () => {
		const { plugin, handlers, updateIndex, offref } = createMockPlugin();
		const mgr = new RagWatchManager(plugin);
		mgr.registerWatchEvents();

		handlers.get('create')?.(makeFile('Notes/pending.md'));
		mgr.clearWatchEvents();

		await vi.advanceTimersByTimeAsync(3000);
		expect(updateIndex).not.toHaveBeenCalled();
		expect(offref).toHaveBeenCalledTimes(4);
	});
});

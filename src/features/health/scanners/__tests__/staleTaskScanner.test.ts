import { describe, it, expect, vi } from 'vitest';
import { TFile, TFolder, type App } from 'obsidian';
import { MS_PER_DAY } from '../../../../shared/utils/orphanUtils';
import { loadStaleTaskLines, scanStaleTasksAndInbox } from '../staleTaskScanner';

function makeFile(path: string, mtime: number): TFile {
	const name = path.split('/').pop() ?? path;
	return Object.assign(new TFile(), {
		path,
		name,
		basename: name.replace(/\.md$/i, ''),
		extension: 'md',
		stat: { ctime: mtime, mtime, size: 120 },
	});
}

describe('staleTaskScanner', () => {
	it('0-I/O로 30일 이상 방치된 미완료 할 일과 인박스 노트를 탐지하고 지연 로드한다', async () => {
		const now = 100 * MS_PER_DAY;
		const staleTaskFile = makeFile('Projects/old-tasks.md', now - 45 * MS_PER_DAY);
		const staleInboxFile = makeFile('00_Inbox/clip.md', now - 35 * MS_PER_DAY);
		const freshTaskFile = makeFile('Projects/recent.md', now - 5 * MS_PER_DAY);
		const doneTaskFile = makeFile('Projects/done.md', now - 60 * MS_PER_DAY);

		const inboxFolder = Object.assign(new TFolder(), { path: '00_Inbox', children: [] });
		const cachedRead = vi.fn(async () => '# Tasks\n- [ ] Write summary\n- [x] Done\n- [ ] Send email\n');

		const caches: Record<string, { listItems?: Array<{ task?: string; position: { start: { line: number } } }> }> = {
			'Projects/old-tasks.md': {
				listItems: [
					{ task: ' ', position: { start: { line: 1 } } },
					{ task: 'x', position: { start: { line: 2 } } },
					{ task: ' ', position: { start: { line: 3 } } },
				],
			},
			'Projects/recent.md': {
				listItems: [{ task: ' ', position: { start: { line: 0 } } }],
			},
			'Projects/done.md': {
				listItems: [{ task: 'x', position: { start: { line: 0 } } }],
			},
		};

		const app = {
			vault: {
				getMarkdownFiles: () => [staleTaskFile, staleInboxFile, freshTaskFile, doneTaskFile],
				getAllLoadedFiles: () => [inboxFolder, staleTaskFile, staleInboxFile, freshTaskFile, doneTaskFile],
				cachedRead,
			},
			metadataCache: {
				getFileCache: (f: TFile) => caches[f.path] ?? null,
			},
		} as unknown as App;

		const items = scanStaleTasksAndInbox(app, { staleTaskDays: 30, nowMs: now });
		// 스캔 단계에서는 cachedRead/read를 전혀 호출하지 않아야 함
		expect(cachedRead).not.toHaveBeenCalled();
		expect(items).toHaveLength(2);
		expect(items[0].path).toBe('Projects/old-tasks.md');
		expect(items[0].pendingTaskCount).toBe(2);
		expect(items[0].taskLines).toEqual([2, 4]);
		expect(items[0].ageDays).toBe(45);

		expect(items[1].path).toBe('00_Inbox/clip.md');
		expect(items[1].isInboxNote).toBe(true);

		const loaded = await loadStaleTaskLines(app, staleTaskFile, items[0].taskLines);
		expect(cachedRead).toHaveBeenCalledTimes(1);
		expect(loaded).toEqual([
			{ line: 2, text: 'Write summary' },
			{ line: 4, text: 'Send email' },
		]);
	});

	it('Archive 하위 인박스 폴더는 자동 감지에서 제외하고 명시적 inboxFolders 설정은 존중한다', () => {
		const now = 100 * MS_PER_DAY;
		const oldMtime = now - 45 * MS_PER_DAY;
		const realInboxFile = makeFile('Inbox/item.md', oldMtime);
		const archivedInboxFile = makeFile('Archive/Inbox/done.md', oldMtime);
		const processedFile = makeFile('Archive/Processed/done.md', oldMtime);
		const customArchivedInboxFile = makeFile('Archive/CustomInbox/keep.md', oldMtime);

		const folders = [
			Object.assign(new TFolder(), { path: 'Inbox', children: [] }),
			Object.assign(new TFolder(), { path: 'Archive/Inbox', children: [] }),
			Object.assign(new TFolder(), { path: 'Archive/Processed', children: [] }),
			Object.assign(new TFolder(), { path: 'Archive/CustomInbox', children: [] }),
			Object.assign(new TFolder(), { path: '_archive/old_inbox', children: [] }),
		];
		const app = {
			vault: {
				getMarkdownFiles: () => [
					realInboxFile,
					archivedInboxFile,
					processedFile,
					customArchivedInboxFile,
				],
				getAllLoadedFiles: () => [
					...folders,
					realInboxFile,
					archivedInboxFile,
					processedFile,
					customArchivedInboxFile,
				],
			},
			metadataCache: {
				getFileCache: () => null,
			},
		} as unknown as App;

		const autoOnly = scanStaleTasksAndInbox(app, { staleTaskDays: 30, nowMs: now });
		expect(autoOnly.map((item) => item.path)).toEqual(['Inbox/item.md']);

		const withExplicit = scanStaleTasksAndInbox(app, {
			staleTaskDays: 30,
			nowMs: now,
			inboxFolders: ['Archive/CustomInbox'],
		});
		expect(withExplicit.map((item) => item.path)).toEqual([
			'Archive/CustomInbox/keep.md',
			'Inbox/item.md',
		]);
	});
});

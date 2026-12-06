import { describe, it, expect, vi } from 'vitest';
import { TFile, type App } from 'obsidian';
import { t } from '../../../../shared/locales/helpers';
import { HealthPreviewStaleError, writePreviewsWithStaleCheck } from '../previewApplyGuard';

function makeFile(path: string): TFile {
	const name = path.split('/').pop() ?? path;
	return Object.assign(new TFile(), {
		path,
		name,
		basename: name.replace(/\.md$/i, ''),
		extension: 'md',
		stat: { ctime: 0, mtime: 0, size: 100 },
	});
}

describe('previewApplyGuard', () => {
	it('사전 검사에서 외부 수정이 감지되면 어떤 파일도 쓰지 않고 stalePaths를 반환한다', async () => {
		const f1 = makeFile('Notes/a.md');
		const f2 = makeFile('Notes/b.md');
		const fileMap: Record<string, TFile> = { [f1.path]: f1, [f2.path]: f2 };
		const contents: Record<string, string> = {
			[f1.path]: 'before-a',
			[f2.path]: 'externally-edited-b',
		};
		const processMock = vi.fn();
		const modifyMock = vi.fn();

		const app = {
			vault: {
				getAbstractFileByPath: (p: string) => fileMap[p] ?? null,
				read: vi.fn(async (f: TFile) => contents[f.path] ?? ''),
				process: processMock,
				modify: modifyMock,
			},
		} as unknown as App;

		const res = await writePreviewsWithStaleCheck(app, [
			{ path: f1.path, beforeContent: 'before-a', afterContent: 'after-a' },
			{ path: f2.path, beforeContent: 'before-b', afterContent: 'after-b' },
		]);

		expect(res.snapshots).toHaveLength(0);
		expect(res.stalePaths).toEqual([f2.path]);
		expect(processMock).not.toHaveBeenCalled();
		expect(modifyMock).not.toHaveBeenCalled();
		expect(contents[f1.path]).toBe('before-a');
	});

	it('vault.process가 있으면 process 경로로 안전하게 쓰고 스냅샷을 반환한다', async () => {
		const f1 = makeFile('Notes/a.md');
		const contents: Record<string, string> = { [f1.path]: 'before-a' };
		const processMock = vi.fn(async (f: TFile, fn: (data: string) => string) => {
			const next = fn(contents[f.path] ?? '');
			contents[f.path] = next;
			return next;
		});

		const app = {
			vault: {
				getAbstractFileByPath: (p: string) => (p === f1.path ? f1 : null),
				read: vi.fn(async (f: TFile) => contents[f.path] ?? ''),
				process: processMock,
			},
		} as unknown as App;

		const res = await writePreviewsWithStaleCheck(app, [
			{ path: f1.path, beforeContent: 'before-a', afterContent: 'after-a' },
		]);

		expect(processMock).toHaveBeenCalledTimes(1);
		expect(contents[f1.path]).toBe('after-a');
		expect(res.stalePaths).toEqual([]);
		expect(res.snapshots).toEqual([{ path: f1.path, originalRawContent: 'before-a' }]);
	});

	it('vault.process 도중 외부 변경이 감지되면 이후 파일을 중단하고 직전 파일 스냅샷과 stalePaths를 반환한다', async () => {
		const f1 = makeFile('Notes/a.md');
		const f2 = makeFile('Notes/b.md');
		const f3 = makeFile('Notes/c.md');
		const fileMap: Record<string, TFile> = { [f1.path]: f1, [f2.path]: f2, [f3.path]: f3 };
		const contents: Record<string, string> = {
			[f1.path]: 'before-a',
			[f2.path]: 'before-b',
			[f3.path]: 'before-c',
		};

		const processMock = vi.fn(async (f: TFile, fn: (data: string) => string) => {
			// f1 쓰기 이후 f2 진입 직전에 외부 변경 시뮬레이션
			if (f.path === f2.path) {
				contents[f2.path] = 'race-edited-b';
			}
			const next = fn(contents[f.path] ?? '');
			contents[f.path] = next;
			return next;
		});

		const app = {
			vault: {
				getAbstractFileByPath: (p: string) => fileMap[p] ?? null,
				read: vi.fn(async (f: TFile) => contents[f.path] ?? ''),
				process: processMock,
			},
		} as unknown as App;

		const res = await writePreviewsWithStaleCheck(app, [
			{ path: f1.path, beforeContent: 'before-a', afterContent: 'after-a' },
			{ path: f2.path, beforeContent: 'before-b', afterContent: 'after-b' },
			{ path: f3.path, beforeContent: 'before-c', afterContent: 'after-c' },
		]);

		expect(processMock).toHaveBeenCalledTimes(2);
		expect(contents[f1.path]).toBe('after-a');
		expect(contents[f2.path]).toBe('race-edited-b');
		expect(contents[f3.path]).toBe('before-c');
		expect(res.snapshots).toEqual([{ path: f1.path, originalRawContent: 'before-a' }]);
		expect(res.stalePaths).toEqual([f2.path]);
	});

	it('vault.process가 없으면 read+modify 폴백으로 동작한다', async () => {
		const f1 = makeFile('Notes/a.md');
		const contents: Record<string, string> = { [f1.path]: 'before-a' };
		const modifyMock = vi.fn(async (f: TFile, next: string) => {
			contents[f.path] = next;
		});

		const app = {
			vault: {
				getAbstractFileByPath: (p: string) => (p === f1.path ? f1 : null),
				read: vi.fn(async (f: TFile) => contents[f.path] ?? ''),
				modify: modifyMock,
			},
		} as unknown as App;

		const res = await writePreviewsWithStaleCheck(app, [
			{ path: f1.path, beforeContent: 'before-a', afterContent: 'after-a' },
		]);

		expect(modifyMock).toHaveBeenCalledTimes(1);
		expect(contents[f1.path]).toBe('after-a');
		expect(res.stalePaths).toEqual([]);
		expect(res.snapshots).toEqual([{ path: f1.path, originalRawContent: 'before-a' }]);
	});

	it('이미 afterContent와 일치하는 파일은 쓰기를 건너뛴다', async () => {
		const f1 = makeFile('Notes/a.md');
		const modifyMock = vi.fn();
		const processMock = vi.fn();

		const app = {
			vault: {
				getAbstractFileByPath: (p: string) => (p === f1.path ? f1 : null),
				read: vi.fn(async () => 'after-a'),
				process: processMock,
				modify: modifyMock,
			},
		} as unknown as App;

		const res = await writePreviewsWithStaleCheck(app, [
			{ path: f1.path, beforeContent: 'before-a', afterContent: 'after-a' },
		]);

		expect(res.snapshots).toEqual([]);
		expect(res.stalePaths).toEqual([]);
		expect(processMock).not.toHaveBeenCalled();
		expect(modifyMock).not.toHaveBeenCalled();
	});

	it('HealthPreviewStaleError는 다국어 충돌 메시지와 경로 요약(+N)을 생성한다', () => {
		const err = new HealthPreviewStaleError(['a.md', 'b.md', 'c.md', 'd.md']);
		expect(err.name).toBe('HealthPreviewStaleError');
		expect(err.stalePaths).toEqual(['a.md', 'b.md', 'c.md', 'd.md']);
		expect(err.message).toBe(
			t('vaultHealth.previewStaleConflictError', { paths: 'a.md, b.md, c.md (+1)' }),
		);
	});
});

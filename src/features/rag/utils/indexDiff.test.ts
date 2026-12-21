import { describe, it, expect } from 'vitest';
import type { App, TFile } from 'obsidian';
import { calculateIndexDiff } from './indexDiff';

describe('calculateIndexDiff', () => {
	const dummyApp = {} as App;

	it('현재 대상 목록에 없는 기존 인덱싱 경로(삭제·제외·대소문자 변경)를 pathsToDelete에 포함한다', async () => {
		const currentFiles = [
			{ path: 'a.md', stat: { mtime: 1000 } },
			{ path: 'README.md', stat: { mtime: 2000 } },
		] as TFile[];
		const indexedFileMtimes: Record<string, number> = {
			'a.md': 1000,
			'deleted.md': 500,
			'readme.md': 1500,
			'': 100,
		};

		const result = await calculateIndexDiff(dummyApp, currentFiles, indexedFileMtimes);

		expect(Array.from(result.pathsToDelete).sort()).toEqual(['deleted.md', 'readme.md']);
		expect(result.changedFiles.map(f => f.path)).toEqual(['README.md']);
	});

	it('mtime이 변경되었거나 신규 파일만 changedFiles에 포함한다', async () => {
		const currentFiles = [
			{ path: 'same.md', stat: { mtime: 1000 } },
			{ path: 'modified.md', stat: { mtime: 2000 } },
			{ path: 'added.md', stat: { mtime: 3000 } },
		] as TFile[];
		const indexedFileMtimes: Record<string, number> = {
			'same.md': 1000,
			'modified.md': 1500,
		};

		const result = await calculateIndexDiff(dummyApp, currentFiles, indexedFileMtimes);

		expect(result.pathsToDelete.size).toBe(0);
		expect(result.changedFiles.map(f => f.path)).toEqual(['modified.md', 'added.md']);
	});
});

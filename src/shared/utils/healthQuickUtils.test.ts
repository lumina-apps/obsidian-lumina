import { describe, it, expect } from 'vitest';
import { TFile, type App } from 'obsidian';
import { countBrokenLinksFast, countVaultHealthQuickIssues } from './healthQuickUtils';

function makeMdFile(path: string, mtime = 0): TFile {
	const name = path.split('/').pop() ?? path;
	return Object.assign(new TFile(), {
		path,
		name,
		basename: name.replace(/\.md$/i, ''),
		extension: 'md',
		stat: { ctime: mtime, mtime, size: 120 },
	});
}

describe('healthQuickUtils', () => {
	it('countBrokenLinksFast는 제외 경로를 빼고 고유 깨진 링크 수를 동기 집계한다', () => {
		const app = {
			metadataCache: {
				unresolvedLinks: {
					'Notes/a.md': { MissingOne: 2, MissingTwo: 1 },
					'Notes/b.md': { MissingOne: 1 },
					'backups/old.md': { IgnoredTarget: 3 },
					'Archive/x.md': { ArchiveTarget: 1 },
				},
			},
		} as unknown as App;

		expect(countBrokenLinksFast(app, ['backups'], ['Archive'])).toBe(2);
	});

	it('countVaultHealthQuickIssues는 고아노트와 깨진 링크를 합산한다', () => {
		const orphan = makeMdFile('Notes/orphan.md', 0);
		const connected = makeMdFile('Notes/connected.md', 0);
		const app = {
			vault: {
				getMarkdownFiles: () => [orphan, connected],
			},
			metadataCache: {
				resolvedLinks: {
					'Notes/connected.md': { 'Notes/other.md': 1 },
				},
				unresolvedLinks: {
					'Notes/connected.md': { MissingTarget: 1 },
				},
				getFileCache: () => null,
			},
		} as unknown as App;

		const summary = countVaultHealthQuickIssues(app, { gracePeriodDays: 0 });
		expect(summary).toEqual({
			orphanCount: 1,
			brokenLinkCount: 1,
			totalQuickIssues: 2,
		});
	});
});

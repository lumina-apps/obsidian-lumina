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

	it('ignoredTags가 전달되면 해당 태그를 가진 노트의 깨진 링크도 경량 집계에서 제외한다', () => {
		const tplNote = makeMdFile('Templates/tpl.md', 0);
		const activeNote = makeMdFile('Notes/active.md', 0);
		const app = {
			vault: {
				getMarkdownFiles: () => [tplNote, activeNote],
			},
			metadataCache: {
				resolvedLinks: {
					'Notes/active.md': { 'Notes/other.md': 1 },
				},
				unresolvedLinks: {
					'Templates/tpl.md': { TemplateGhost: 2 },
					'Notes/active.md': { MissingReal: 1 },
				},
				getFileCache: (f: TFile) =>
					f.path === 'Templates/tpl.md'
						? { frontmatter: { tags: ['template'] } }
						: null,
			},
		} as unknown as App;

		expect(countBrokenLinksFast(app, [], [], ['template'])).toBe(1);
		expect(
			countVaultHealthQuickIssues(app, {
				gracePeriodDays: 0,
				ignoredTags: ['template'],
			}),
		).toEqual({
			orphanCount: 0,
			brokenLinkCount: 1,
			totalQuickIssues: 1,
		});
	});

	it('countBrokenLinksFast는 getFirstLinkpathDest로 해석 가능한 링크와 삭제된 소스 파일을 제외한다', () => {
		const existing = makeMdFile('Notes/Existing.md', 0);
		const src = makeMdFile('Notes/src.md', 0);
		const app = {
			vault: {
				getMarkdownFiles: () => [existing, src],
				getAbstractFileByPath: (p: string) => (p === 'Notes/src.md' ? src : null),
			},
			metadataCache: {
				unresolvedLinks: {
					'Notes/src.md': {
						'Existing': 1,
						'Existing#Heading': 1,
						'RealBroken': 2,
					},
					'Notes/deleted.md': {
						'StaleBroken': 3,
					},
				},
				getFirstLinkpathDest: (linkpath: string) =>
					linkpath === 'Existing' ? existing : null,
			},
		} as unknown as App;

		expect(countBrokenLinksFast(app)).toBe(1);
	});
});

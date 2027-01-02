import { describe, it, expect } from 'vitest';
import { TFile, type App } from 'obsidian';
import { scanBrokenLinks } from '../brokenLinkScanner';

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

describe('brokenLinkScanner', () => {
	it('unresolvedLinks를 집계하고 aliases·유사 이름 기반 로컬 대체 후보를 제안한다', async () => {
		const targetNote = makeFile('Projects/Roadmap 2026.md');
		const aliasNote = makeFile('Reference/LLM Guide.md');
		const src1 = makeFile('Notes/daily.md');
		const src2 = makeFile('Notes/weekly.md');

		const app = {
			vault: {
				getMarkdownFiles: () => [targetNote, aliasNote, src1, src2],
			},
			metadataCache: {
				unresolvedLinks: {
					'Notes/daily.md': { 'Roadmp 2026': 2, 'AI Handbook': 1 },
					'Notes/weekly.md': { 'Roadmp 2026': 1 },
					'backups/ignored.md': { Ghost: 4 },
				},
				getFileCache: (f: TFile) => {
					if (f.path === 'Reference/LLM Guide.md') {
						return { frontmatter: { aliases: ['AI Handbook'] } };
					}
					return null;
				},
			},
		} as unknown as App;

		const issues = await scanBrokenLinks(app, { excludedPaths: ['backups'] });
		expect(issues).toHaveLength(2);

		expect(issues[0].targetLink).toBe('Roadmp 2026');
		expect(issues[0].count).toBe(3);
		expect(issues[0].sourcePaths).toEqual(['Notes/daily.md', 'Notes/weekly.md']);
		expect(issues[0].candidates[0].path).toBe('Projects/Roadmap 2026.md');
		expect(issues[0].candidates[0].reason).toBe('fuzzy-name');

		expect(issues[1].targetLink).toBe('AI Handbook');
		expect(issues[1].candidates[0]).toEqual({
			path: 'Reference/LLM Guide.md',
			basename: 'LLM Guide',
			score: 0.98,
			reason: 'exact-alias',
		});
	});

	it('ignoredTags가 지정되면 해당 태그를 가진 소스 노트의 깨진 링크를 제외한다', async () => {
		const tplNote = makeFile('Templates/daily-tpl.md');
		const normalNote = makeFile('Notes/normal.md');

		const app = {
			vault: {
				getMarkdownFiles: () => [tplNote, normalNote],
			},
			metadataCache: {
				unresolvedLinks: {
					'Templates/daily-tpl.md': { TemplatePlaceholder: 3 },
					'Notes/normal.md': { RealMissing: 1 },
				},
				getFileCache: (f: TFile) =>
					f.path === 'Templates/daily-tpl.md'
						? { frontmatter: { tags: ['template'] } }
						: null,
			},
		} as unknown as App;

		const issues = await scanBrokenLinks(app, { ignoredTags: ['template'] });
		expect(issues).toHaveLength(1);
		expect(issues[0].targetLink).toBe('RealMissing');
	});

	it('getFirstLinkpathDest로 이미 해석 가능한 링크와 삭제된 소스 파일의 잔여 엔트리를 제외한다', async () => {
		const existingTarget = makeFile('Notes/Existing.md');
		const srcNote = makeFile('Notes/source.md');

		const app = {
			vault: {
				getMarkdownFiles: () => [existingTarget, srcNote],
				getAbstractFileByPath: (p: string) =>
					p === 'Notes/source.md' ? srcNote : p === 'Notes/Existing.md' ? existingTarget : null,
			},
			metadataCache: {
				unresolvedLinks: {
					'Notes/source.md': {
						'Existing': 2,
						'Existing#Section|별칭': 1,
						'TrulyMissing': 1,
					},
					'Notes/deleted-stale.md': {
						'GhostFromDeletedFile': 5,
					},
				},
				getFileCache: () => null,
				getFirstLinkpathDest: (linkpath: string) =>
					linkpath === 'Existing' ? existingTarget : null,
			},
		} as unknown as App;

		const issues = await scanBrokenLinks(app);
		expect(issues).toHaveLength(1);
		expect(issues[0].targetLink).toBe('TrulyMissing');
		expect(issues[0].sourcePaths).toEqual(['Notes/source.md']);
	});

	it('사전 중단된 AbortSignal이 전달되면 즉시 AbortError를 던진다', async () => {
		const controller = new AbortController();
		controller.abort();
		const app = {
			vault: { getMarkdownFiles: () => [] },
			metadataCache: { unresolvedLinks: {}, getFileCache: () => null },
		} as unknown as App;

		await expect(scanBrokenLinks(app, { signal: controller.signal })).rejects.toMatchObject({
			name: 'AbortError',
		});
	});

	it('청크 처리 중 AbortSignal이 중단되면 AbortError를 던진다', async () => {
		const src = makeFile('Notes/source.md');
		const links: Record<string, number> = {};
		for (let i = 0; i < 40; i++) {
			links[`MissingLink_${i}`] = 1;
		}
		const controller = new AbortController();
		const app = {
			vault: { getMarkdownFiles: () => [src] },
			metadataCache: {
				unresolvedLinks: { 'Notes/source.md': links },
				getFileCache: () => null,
			},
		} as unknown as App;

		await expect(
			scanBrokenLinks(app, {
				signal: controller.signal,
				onProgress: (p) => {
					if (p > 0) controller.abort();
				},
			}),
		).rejects.toMatchObject({ name: 'AbortError' });
	});

	it('대량 이슈 스캔 시 진행률을 100까지 보고하고 MAX_FUZZY_ISSUES 초과 이슈에도 exact-alias 후보는 제공한다', async () => {
		const src = makeFile('Notes/source.md');
		const exactTarget = makeFile('TargetExact.md');
		const fuzzyTarget = makeFile('FuzzyItemXYZ.md');
		const links: Record<string, number> = {};
		for (let i = 0; i < 305; i++) {
			links[`Missing_${String(i).padStart(3, '0')}`] = 2;
		}
		// 참조 횟수 1로 정렬 순서상 300위 밖으로 배치
		links['TargetExact'] = 1;
		links['FuzzyItemXY'] = 1;

		const progressValues: number[] = [];
		const app = {
			vault: { getMarkdownFiles: () => [src, exactTarget, fuzzyTarget] },
			metadataCache: {
				unresolvedLinks: { 'Notes/source.md': links },
				getFileCache: () => null,
			},
		} as unknown as App;

		const issues = await scanBrokenLinks(app, {
			onProgress: (p) => progressValues.push(p),
		});

		expect(issues).toHaveLength(307);
		expect(progressValues.length).toBeGreaterThan(1);
		expect(progressValues[progressValues.length - 1]).toBe(100);

		const exactIssue = issues.find((x) => x.targetLink === 'TargetExact');
		expect(exactIssue?.candidates[0]).toEqual({
			path: 'TargetExact.md',
			basename: 'TargetExact',
			score: 0.98,
			reason: 'exact-alias',
		});

		const overCapFuzzyIssue = issues.find((x) => x.targetLink === 'FuzzyItemXY');
		expect(overCapFuzzyIssue?.candidates).toEqual([]);
	});
});

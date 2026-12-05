import { describe, it, expect } from 'vitest';
import { TFile, type App } from 'obsidian';
import { scanTagHygiene, toCanonicalTagKey } from '../tagHygieneScanner';

function makeFile(path: string, mtime = 100): TFile {
	const name = path.split('/').pop() ?? path;
	return Object.assign(new TFile(), {
		path,
		name,
		basename: name.replace(/\.md$/i, ''),
		extension: 'md',
		stat: { ctime: mtime, mtime, size: 100 },
	});
}

describe('tagHygieneScanner', () => {
	it('toCanonicalTagKey는 대소문자·하이픈/언더스코어·단순 복수형을 정규화한다', () => {
		expect(toCanonicalTagKey('#AI')).toBe('ai');
		expect(toCanonicalTagKey('meeting_notes')).toBe('meeting-note');
		expect(toCanonicalTagKey('Meeting-Note')).toBe('meeting-note');
		expect(toCanonicalTagKey('Process')).toBe('process');
	});

	it('원본 대소문자를 보존해 태그 파편화 그룹과 누락 프론트매터를 탐지한다', () => {
		const f1 = makeFile('Notes/a.md', 300);
		const f2 = makeFile('Notes/b.md', 200);
		const f3 = makeFile('Notes/c.md', 100);

		const caches: Record<string, { frontmatter?: Record<string, unknown>; tags?: Array<{ tag: string }> }> = {
			'Notes/a.md': {
				frontmatter: { tags: ['ai', 'meeting_notes'] },
				tags: [{ tag: '#ai' }],
			},
			'Notes/b.md': {
				frontmatter: { tags: ['AI', 'Meeting-Note'] },
			},
			'Notes/c.md': {
				frontmatter: {},
			},
		};

		const app = {
			vault: {
				getMarkdownFiles: () => [f1, f2, f3],
			},
			metadataCache: {
				getFileCache: (f: TFile) => caches[f.path] ?? null,
			},
		} as unknown as App;

		const res = scanTagHygiene(app, { requiredFrontmatterKeys: ['tags'] });
		expect(res.tagFragments).toHaveLength(2);

		const aiGroup = res.tagFragments.find((g) => g.canonicalKey === 'ai');
		expect(aiGroup).toBeDefined();
		expect(aiGroup?.recommendedTag).toBe('ai');
		expect(aiGroup?.variants.map((v) => v.tag)).toEqual(['ai', 'AI']);

		const meetingGroup = res.tagFragments.find((g) => g.canonicalKey === 'meeting-note');
		expect(meetingGroup).toBeDefined();
		expect(meetingGroup?.variants.map((v) => v.tag)).toContain('meeting_notes');
		expect(meetingGroup?.variants.map((v) => v.tag)).toContain('Meeting-Note');

		expect(res.missingFrontmatter).toHaveLength(1);
		expect(res.missingFrontmatter[0].path).toBe('Notes/c.md');
		expect(res.missingFrontmatter[0].missingKeys).toEqual(['tags']);
	});
});

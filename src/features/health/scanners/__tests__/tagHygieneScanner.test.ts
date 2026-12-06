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

	it('단수 tag: 키·인라인 #태그·커스텀 필수 키·ignoredTags·빈 필수 키 배열을 정확히 처리한다', () => {
		const singularTagFile = makeFile('Notes/singular.md', 400);
		const inlineOnlyFile = makeFile('Notes/inline.md', 300);
		const ignoredTemplate = makeFile('Templates/tpl.md', 200);
		const emptyFile = makeFile('Notes/empty.md', 100);

		const caches: Record<
			string,
			{ frontmatter?: Record<string, unknown>; tags?: Array<{ tag: string }> }
		> = {
			'Notes/singular.md': {
				frontmatter: { tag: 'AI research' },
			},
			'Notes/inline.md': {
				frontmatter: {},
				tags: [{ tag: '#ai' }],
			},
			'Templates/tpl.md': {
				frontmatter: { tags: ['template', 'Ai'] },
			},
			'Notes/empty.md': {
				frontmatter: {},
			},
		};

		const app = {
			vault: {
				getMarkdownFiles: () => [singularTagFile, inlineOnlyFile, ignoredTemplate, emptyFile],
			},
			metadataCache: {
				getFileCache: (f: TFile) => caches[f.path] ?? null,
			},
		} as unknown as App;

		// 1) ignoredTags: ['template'] 제외 + 단수 tag: 의 'AI'와 인라인 '#ai' 파편화 탐지 + 인라인 태그 보유 노트는 'tags' 충족
		const resDefault = scanTagHygiene(app, {
			ignoredTags: ['template'],
			requiredFrontmatterKeys: ['tags'],
		});
		expect(resDefault.tagFragments).toHaveLength(1);
		expect(resDefault.tagFragments[0].variants.map((v) => v.tag)).toEqual(['ai', 'AI']);
		expect(resDefault.tagFragments[0].affectedFiles).not.toContain('Templates/tpl.md');

		expect(resDefault.missingFrontmatter.map((m) => m.path)).toEqual(['Notes/empty.md']);

		// 2) 커스텀 필수 키('description')는 인라인 태그와 무관하게 YAML 기준으로 검사
		const resCustom = scanTagHygiene(app, {
			ignoredTags: ['template'],
			requiredFrontmatterKeys: ['tags', 'description'],
		});
		expect(resCustom.missingFrontmatter.find((m) => m.path === 'Notes/inline.md')?.missingKeys).toEqual([
			'description',
		]);

		// 3) 빈 필수 키 배열([]) 전달 시 누락 프론트매터 검사를 건너뜀
		const resDisabled = scanTagHygiene(app, {
			ignoredTags: ['template'],
			requiredFrontmatterKeys: [],
		});
		expect(resDisabled.missingFrontmatter).toHaveLength(0);
	});
});

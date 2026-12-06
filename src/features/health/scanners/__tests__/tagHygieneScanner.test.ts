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
	it('toCanonicalTagKey는 대소문자·하이픈/언더스코어·단순 복수형을 정규화하되 news·-us·-sis는 유지한다', () => {
		expect(toCanonicalTagKey('#AI')).toBe('ai');
		expect(toCanonicalTagKey('meeting_notes')).toBe('meeting-note');
		expect(toCanonicalTagKey('Meeting-Note')).toBe('meeting-note');
		expect(toCanonicalTagKey('Process')).toBe('process');
		expect(toCanonicalTagKey('news')).toBe('news');
		expect(toCanonicalTagKey('status')).toBe('status');
		expect(toCanonicalTagKey('analysis')).toBe('analysis');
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
		expect(res.tagFragments).toHaveLength(1);

		const aiGroup = res.tagFragments.find((g) => g.canonicalKey === 'ai');
		expect(aiGroup).toBeDefined();
		expect(aiGroup?.recommendedTag).toBe('ai');
		expect(aiGroup?.variants.map((v) => v.tag)).toEqual(['ai', 'AI']);

		// 단·복수 차이가 섞인 meeting_notes / Meeting-Note는 추정 그룹으로 분리됨
		expect(res.tagFragmentSuggestions).toHaveLength(1);
		const meetingGroup = res.tagFragmentSuggestions.find((g) => g.canonicalKey === 'meeting-note');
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

	it('new/news는 묶지 않고 note/notes는 추정 그룹으로 분리하며 Task/task/Tasks 공존 시 확정·추정 그룹을 모두 생성한다', () => {
		const f1 = makeFile('Notes/1.md', 300);
		const f2 = makeFile('Notes/2.md', 200);
		const f3 = makeFile('Notes/3.md', 100);

		const caches: Record<string, { frontmatter?: Record<string, unknown> }> = {
			'Notes/1.md': { frontmatter: { tags: ['new', 'note', 'Task'] } },
			'Notes/2.md': { frontmatter: { tags: ['news', 'notes', 'task'] } },
			'Notes/3.md': { frontmatter: { tags: ['Tasks'] } },
		};

		const app = {
			vault: { getMarkdownFiles: () => [f1, f2, f3] },
			metadataCache: { getFileCache: (f: TFile) => caches[f.path] ?? null },
		} as unknown as App;

		const res = scanTagHygiene(app, { requiredFrontmatterKeys: [] });

		// new/news는 어느 쪽에도 묶이지 않음
		expect(res.tagFragments.some((g) => g.variants.some((v) => v.tag === 'news'))).toBe(false);
		expect(
			res.tagFragmentSuggestions.some((g) => g.variants.some((v) => v.tag === 'news')),
		).toBe(false);

		// 확정 그룹: Task / task 만 포함 (Tasks 제외)
		expect(res.tagFragments).toHaveLength(1);
		expect(res.tagFragments[0].canonicalKey).toBe('task');
		expect(res.tagFragments[0].variants.map((v) => v.tag)).toEqual(['task', 'Task']);

		// 추정 그룹: note/notes (key='note') 와 Task/task/Tasks (key='task')
		expect(res.tagFragmentSuggestions).toHaveLength(2);
		const noteSuggestion = res.tagFragmentSuggestions.find((g) => g.canonicalKey === 'note');
		expect(noteSuggestion?.variants.map((v) => v.tag).sort()).toEqual(['note', 'notes']);
		const taskSuggestion = res.tagFragmentSuggestions.find((g) => g.canonicalKey === 'task');
		expect(taskSuggestion?.variants.map((v) => v.tag)).toEqual(['task', 'Task', 'Tasks']);
	});
});

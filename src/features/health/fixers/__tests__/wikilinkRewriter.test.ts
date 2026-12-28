import { describe, it, expect } from 'vitest';
import { TFile, type App } from 'obsidian';
import {
	replaceWikiLinkTargetInMarkdown,
	resolveSafeWikiLinkTarget,
} from '../wikilinkRewriter';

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

describe('wikilinkRewriter', () => {
	it('기본 위키링크, 헤딩, 별칭, 임베드를 안전 치환하고 코드블록과 인라인 코드는 건드리지 않는다', () => {
		const target = makeFile('Projects/Roadmap 2026.md');
		const app = {
			vault: {
				getMarkdownFiles: () => [target],
			},
		} as unknown as App;

		const raw = [
			'참고: [[Old Roadmap]], [[Old Roadmap#Q1]], [[Old Roadmap|로드맵]], ![[Old Roadmap#Diagram]]',
			'인라인 `[[Old Roadmap]]` 은 그대로 유지됩니다.',
			'```md',
			'[[Old Roadmap]]',
			'```',
		].join('\n');

		const out = replaceWikiLinkTargetInMarkdown(raw, ['Old Roadmap'], target, app);
		expect(out).toContain(
			'참고: [[Roadmap 2026]], [[Roadmap 2026#Q1]], [[Roadmap 2026|로드맵]], ![[Roadmap 2026#Diagram]]',
		);
		expect(out).toContain('인라인 `[[Old Roadmap]]` 은 그대로 유지됩니다.');
		expect(out).toContain('```md\n[[Old Roadmap]]\n```');
	});

	it('동일 basename 노트가 여러 개이면 [[전체경로|제목]] 형태로 충돌 없는 링크를 생성한다', () => {
		const target = makeFile('Area/Summary.md');
		const other = makeFile('Archive/Summary.md');
		const app = {
			vault: {
				getMarkdownFiles: () => [target, other],
			},
		} as unknown as App;

		expect(resolveSafeWikiLinkTarget(app, target)).toEqual({
			linkTarget: 'Area/Summary',
			needsAliasIfBare: true,
		});

		const out = replaceWikiLinkTargetInMarkdown(
			'[[OldNote]] and [[OldNote#Intro]]',
			['OldNote'],
			target,
			app,
		);
		expect(out).toBe('[[Area/Summary|Summary]] and [[Area/Summary#Intro|Summary]]');
	});

	it('로컬 마크다운 링크(공백 인코딩·해딩·상대경로·임베드·title)를 치환하고 외부 URL·코드블록은 보존한다', () => {
		const target = makeFile('Projects/Roadmap 2026.md');
		const app = {
			vault: {
				getMarkdownFiles: () => [target],
			},
		} as unknown as App;

		const raw = [
			'참고: [문서](Old%20Roadmap.md), [헤딩](./dir/Old%20Roadmap.md#Q1 "제목"), ![임베드](../Old%20Roadmap.md)',
			'외부: [구글](https://example.com/Old%20Roadmap.md), [메일](mailto:a@b.com), [내부앵커](#Q1)',
			'다른경로: [다른거](OtherDir/Missing.md)',
			'인라인 `[인라인](Old%20Roadmap.md)` 유지',
			'```md',
			'[코드](Old%20Roadmap.md)',
			'```',
		].join('\n');

		const out = replaceWikiLinkTargetInMarkdown(
			raw,
			['dir/Old Roadmap', 'Old Roadmap'],
			target,
			app,
			'Notes/sub/current.md',
		);

		expect(out).toContain(
			'참고: [문서](Projects/Roadmap%202026.md), [헤딩](Projects/Roadmap%202026.md#Q1 "제목"), ![임베드](Projects/Roadmap%202026.md)',
		);
		expect(out).toContain(
			'외부: [구글](https://example.com/Old%20Roadmap.md), [메일](mailto:a@b.com), [내부앵커](#Q1)',
		);
		expect(out).toContain('다른경로: [다른거](OtherDir/Missing.md)');
		expect(out).toContain('인라인 `[인라인](Old%20Roadmap.md)` 유지');
		expect(out).toContain('```md\n[코드](Old%20Roadmap.md)\n```');
	});

	it('경로가 명시된 oldTarget은 다른 폴더의 같은 basename 마크다운 링크를 오치환하지 않는다', () => {
		const target = makeFile('Projects/NewNote.md');
		const app = {
			vault: {
				getMarkdownFiles: () => [target],
			},
		} as unknown as App;

		const raw = '[정확](Area/OldNote.md) / [다른폴더](Archive/OldNote.md)';
		const out = replaceWikiLinkTargetInMarkdown(raw, ['Area/OldNote'], target, app, 'Notes/a.md');
		expect(out).toBe('[정확](Projects/NewNote.md) / [다른폴더](Archive/OldNote.md)');
	});
});

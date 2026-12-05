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
});

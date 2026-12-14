import { describe, it, expect, vi } from 'vitest';
import { TFile, type App } from 'obsidian';
import {
	buildCustomTemplatePromptInstruction,
	buildTemplateVarsFromPayloads,
	extractCustomTemplateFrontmatter,
	loadVaultTemplateContent,
	mergeCaptureFrontmatter,
	renderCustomTemplateVariables,
	validateVaultTemplatePath,
} from '../templates/customTemplateResolver';

describe('customTemplateResolver', () => {
	it('볼트 커스텀 .md 템플릿을 안전하게 로드하고 미존재/비-MD 파일은 null을 반환한다', async () => {
		const tplFile = new TFile();
		tplFile.path = 'Templates/Source.md';
		tplFile.extension = 'md';

		const pdfFile = new TFile();
		pdfFile.path = 'Files/doc.pdf';
		pdfFile.extension = 'pdf';

		const app = {
			vault: {
				getAbstractFileByPath: vi.fn((p: string) => {
					if (p === 'Templates/Source.md') return tplFile;
					if (p === 'Files/doc.pdf') return pdfFile;
					return null;
				}),
				read: vi.fn().mockResolvedValue('# {{title}}\n\n{{summary}}'),
			},
		} as unknown as App;

		expect(await loadVaultTemplateContent(app, 'Templates/Source.md')).toBe('# {{title}}\n\n{{summary}}');
		expect(await loadVaultTemplateContent(app, 'Files/doc.pdf')).toBeNull();
		expect(await loadVaultTemplateContent(app, 'Templates/Missing.md')).toBeNull();
	});

	it('변수 치환 및 LLM 출력 지시문 생성이 정상 동작한다', () => {
		const rendered = renderCustomTemplateVariables(
			'# {{ title }}\nSource: {{source}}\nBy: {{author}}\nDate: {{date}}\n\n{{summary}}',
			{
				title: 'Attention Paper',
				source: 'https://arxiv.org/abs/1706.03762',
				author: 'Vaswani',
				date: '2026-12-10',
				summary: 'Key insight.',
			},
		);
		expect(rendered).toBe(
			'# Attention Paper\nSource: https://arxiv.org/abs/1706.03762\nBy: Vaswani\nDate: 2026-12-10\n\nKey insight.',
		);

		const promptGuide = buildCustomTemplatePromptInstruction(
			'---\ntags: [template]\n---\n# {{title}}\n## Core\n{{summary}}',
		);
		expect(promptGuide).not.toContain('tags: [template]');
		expect(promptGuide).toContain('# {{title}}');
		expect(promptGuide).toContain('## Core');

		const vars = buildTemplateVarsFromPayloads(
			'Lecture 1',
			[
				{
					sourceId: 's1',
					type: 'youtube',
					title: 'Lecture 1',
					sourceRef: 'https://youtu.be/abc',
					author: 'Prof Lee',
					text: 'text',
					segments: [{ startSec: 65, endSec: 70, text: 'First point' }],
				},
			],
			new Date('2026-12-10T00:00:00Z'),
		);
		expect(vars.timeline).toContain('[01:05] First point');
		expect(vars.author).toBe('Prof Lee');
	});

	it('변수 값에 $&, $$, $\' 등 정규식 특수 치환 문자열이 포함되어도 손상 없이 그대로 유지한다', () => {
		const rendered = renderCustomTemplateVariables('# {{title}}\n{{summary}}', {
			title: '$100 $$ $& Price Drop',
			summary: 'Keep $\' and $` literally.',
		});
		expect(rendered).toBe('# $100 $$ $& Price Drop\nKeep $\' and $` literally.');
	});

	it('extractCustomTemplateFrontmatter는 따옴표 없는 변수·특수문자 포함 제목을 안전하게 파싱·치환하고 손상된 YAML은 null을 반환한다', () => {
		const template = [
			'---',
			'type: literature-note',
			'status: inbox',
			'title: {{title}}',
			'created: "{{date}}"',
			'author: {{author}}',
			'aliases: [{{title}}, reading]',
			'tags:',
			'  - literature',
			'  - {{author}}',
			'---',
			'# {{title}}',
			'{{summary}}',
		].join('\n');

		const fm = extractCustomTemplateFrontmatter(template, {
			title: 'Paper: Attention #1',
			date: '2026-12-11',
			author: '',
		});

		expect(fm).not.toBeNull();
		expect(fm?.type).toBe('literature-note');
		expect(fm?.status).toBe('inbox');
		expect(fm?.title).toBe('Paper: Attention #1');
		expect(fm?.created).toBe('2026-12-11');
		expect(fm?.aliases).toEqual(['Paper: Attention #1', 'reading']);
		expect(fm?.tags).toEqual(['literature']);

		expect(extractCustomTemplateFrontmatter('# No Frontmatter\nBody', { title: 'A' })).toBeNull();
		expect(
			extractCustomTemplateFrontmatter('---\ninvalid yaml line without colon\n---\nBody', {
				title: 'A',
			}),
		).toBeNull();
	});

	it('mergeCaptureFrontmatter는 커스텀 속성을 유지하면서 tags를 중복 제거 병합하고 빈 source로 덮어쓰지 않는다', () => {
		const base = {
			title: 'Original Title',
			created: '2026-12-11',
			source_type: 'web',
			source: 'https://example.com/article',
			tags: ['source-capture'],
		};
		const custom = {
			type: 'article-note',
			status: 'to-read',
			source: '',
			tags: ['#source-capture', 'ai', 'research'],
		};

		const merged = mergeCaptureFrontmatter(base, custom);
		expect(merged.type).toBe('article-note');
		expect(merged.status).toBe('to-read');
		expect(merged.source).toBe('https://example.com/article');
		expect(merged.tags).toEqual(['source-capture', 'ai', 'research']);
	});

	it('멀티소스에서 source: {{source}} 또는 [{{source}}] 커스텀 프론트매터는 배열(string[])을 유지하고 복합 문자열만 치환한다', () => {
		const multiVars = buildTemplateVarsFromPayloads('Multi Note', [
			{
				sourceId: 's1',
				type: 'web',
				title: 'Site A',
				sourceRef: 'https://a.example/1',
				text: 'body a',
			},
			{
				sourceId: 's2',
				type: 'youtube',
				title: 'Video B',
				sourceRef: 'https://youtu.be/abc12345678',
				text: 'body b',
			},
		]);

		const tplDirect = '---\nsource: {{source}}\n---\n# {{title}}\n';
		const fmDirect = extractCustomTemplateFrontmatter(tplDirect, multiVars);
		expect(fmDirect?.source).toEqual(['https://a.example/1', 'https://youtu.be/abc12345678']);

		const mergedDirect = mergeCaptureFrontmatter(
			{ title: 'Multi Note', source: multiVars.sourceList, tags: ['source-capture'] },
			fmDirect,
		);
		expect(mergedDirect.source).toEqual(['https://a.example/1', 'https://youtu.be/abc12345678']);

		const tplArray = '---\nsource: [{{source}}, "https://c.example/3"]\n---\n# {{title}}\n';
		const fmArray = extractCustomTemplateFrontmatter(tplArray, multiVars);
		expect(fmArray?.source).toEqual([
			'https://a.example/1',
			'https://youtu.be/abc12345678',
			'https://c.example/3',
		]);

		const tplMixed = '---\nsource: "Ref: {{source}}"\n---\n# {{title}}\n';
		const fmMixed = extractCustomTemplateFrontmatter(tplMixed, multiVars);
		expect(fmMixed?.source).toBe('Ref: https://a.example/1, https://youtu.be/abc12345678');

		const singleVars = buildTemplateVarsFromPayloads('Single Note', [
			{
				sourceId: 's1',
				type: 'web',
				title: 'Site A',
				sourceRef: 'https://a.example/1',
				text: 'body a',
			},
		]);
		const fmSingle = extractCustomTemplateFrontmatter(tplDirect, singleVars);
		expect(fmSingle?.source).toBe('https://a.example/1');
	});

	it('validateVaultTemplatePath는 빈 경로, 미존재 경로, 비-MD 파일, 정상 MD 파일을 정확히 판별한다', () => {
		const tplFile = new TFile();
		tplFile.path = 'Templates/Source.md';
		tplFile.extension = 'md';

		const txtFile = new TFile();
		txtFile.path = 'Templates/Note.txt';
		txtFile.extension = 'txt';

		const app = {
			vault: {
				getAbstractFileByPath: vi.fn((p: string) => {
					if (p === 'Templates/Source.md') return tplFile;
					if (p === 'Templates/Note.txt') return txtFile;
					return null;
				}),
			},
		} as unknown as App;

		expect(validateVaultTemplatePath(app, '')).toEqual({
			ok: false,
			reason: 'missing',
			normalizedPath: '',
		});
		expect(validateVaultTemplatePath(app, '   ')).toEqual({
			ok: false,
			reason: 'missing',
			normalizedPath: '',
		});
		expect(validateVaultTemplatePath(app, 'Templates/Missing.md')).toEqual({
			ok: false,
			reason: 'not-found',
			normalizedPath: 'Templates/Missing.md',
		});
		expect(validateVaultTemplatePath(app, 'Templates/Note.txt')).toEqual({
			ok: false,
			reason: 'not-found',
			normalizedPath: 'Templates/Note.txt',
		});
		expect(validateVaultTemplatePath(app, '  Templates/Source.md  ')).toEqual({
			ok: true,
			normalizedPath: 'Templates/Source.md',
		});
	});
});

import { describe, it, expect, vi } from 'vitest';
import { TFile, type App } from 'obsidian';
import {
	LUMINA_LINKS_END_MARKER,
	LUMINA_LINKS_START_MARKER,
	buildCustomTemplatePromptInstruction,
	buildStarterCustomTemplateMarkdown,
	buildTemplateVarsFromPayloads,
	createStarterCustomTemplateFile,
	extractCustomTemplateFrontmatter,
	extractCustomTemplateOverrides,
	injectCustomContentPlaceholder,
	injectCustomLinksPlaceholder,
	listCustomTemplatesInFolder,
	loadVaultTemplateContent,
	mergeCaptureFrontmatter,
	prepareCustomTemplateForLlm,
	renderCustomTemplateVariables,
	resolveStarterCustomTemplatePath,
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

	it('신규 7종 메타 변수, 클릭 가능한 YouTube 타임라인, 조건부 블록(#if) 및 빈 변수 라인 정리를 지원한다', () => {
		const vars = buildTemplateVarsFromPayloads(
			'Deep Learning Talk',
			[
				{
					sourceId: 'yt1',
					type: 'youtube',
					title: 'Deep Learning Talk',
					sourceRef: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
					author: 'AI Lab',
					publishedAt: '2026-11-01',
					durationSec: 125,
					thumbnailUrl: 'https://img.example.com/thumb.jpg',
					text: 'Line 1\nLine 2',
					segments: [{ startSec: 65, endSec: 70, text: 'Key idea' }],
				},
			],
			new Date(2026, 11, 14, 9, 5),
		);

		expect(vars.time).toBe('09:05');
		expect(vars.published).toBe('2026-11-01');
		expect(vars.duration).toBe('02:05');
		expect(vars.type).toBe('youtube');
		expect(vars.thumbnail).toBe('https://img.example.com/thumb.jpg');
		expect(vars.content).toBe('Line 1\nLine 2');
		expect(vars.timeline).toBe('- [01:05](https://youtu.be/dQw4w9WgXcQ?t=65) Key idea');

		const template = [
			'# {{title}}',
			'- Author: {{author}}',
			'- Pages: {{pages}}',
			'{{#if thumbnail}}![thumb]({{thumbnail}}){{/if}}',
			'{{#if pages}}Pages block: {{pages}}{{/if}}',
			'```',
			'- Keep inside code: {{pages}}',
			'```',
		].join('\n');

		const rendered = renderCustomTemplateVariables(template, vars, {
			applyConditionals: true,
			pruneEmptyLines: true,
		});
		expect(rendered).toContain('- Author: AI Lab');
		expect(rendered).not.toContain('- Pages:');
		expect(rendered).toContain('![thumb](https://img.example.com/thumb.jpg)');
		expect(rendered).not.toContain('Pages block');
		expect(rendered).toContain('- Keep inside code:');
	});

	it('prepareCustomTemplateForLlm은 {{content}}/{{links}}를 보존하고 무자막 소스의 {{timeline}} 리터럴 누출을 막으며 후처리 주입한다', () => {
		const webVars = buildTemplateVarsFromPayloads('Web Article', [
			{
				sourceId: 'w1',
				type: 'web',
				title: 'Web Article',
				sourceRef: 'https://example.com/post',
				text: 'First line\nSecond line',
			},
		]);

		const tpl = [
			'---',
			'type: article',
			'---',
			'# {{title}}',
			'{{#if timeline}}',
			'## Timeline',
			'{{timeline}}',
			'{{/if}}',
			'## Summary',
			'{{summary}}',
			'## Links',
			'{{links}}',
			'> [!quote]- Source',
			'> {{content}}',
		].join('\n');

		const prepared = prepareCustomTemplateForLlm(tpl, webVars);
		expect(prepared.hasContentSlot).toBe(true);
		expect(prepared.hasLinksSlot).toBe(true);
		expect(prepared.promptTemplate).not.toContain('{{timeline}}');
		expect(prepared.promptTemplate).not.toContain('## Timeline');
		expect(prepared.promptTemplate).toContain('{{links}}');
		expect(prepared.promptTemplate).toContain('{{content}}');

		const guide = buildCustomTemplatePromptInstruction(prepared.promptTemplate);
		expect(guide).toContain('Keep the exact placeholder `{{content}}`');
		expect(guide).toContain('Keep the exact placeholder `{{links}}`');

		const withContent = injectCustomContentPlaceholder(
			'# Web Article\n\n## Summary\nDone.\n\n## Links\n{{links}}\n\n> [!quote]- Source\n> {{content}}',
			webVars.content ?? '',
		);
		expect(withContent).toContain('> First line\n> Second line');

		const withLinks = injectCustomLinksPlaceholder(withContent, ['Note One', 'Note Two']);
		expect(withLinks.injected).toBe(true);
		expect(withLinks.bodyMarkdown).toContain(
			`${LUMINA_LINKS_START_MARKER}\n- [[Note One]]\n- [[Note Two]]\n${LUMINA_LINKS_END_MARKER}`,
		);
	});

	it('mergeCaptureFrontmatter는 null 키 제거 및 template-only 모드를 지원한다', () => {
		const base = {
			title: 'Title',
			created: '2026-12-14',
			source_type: 'web',
			source: 'https://example.com',
			tags: ['source-capture'],
		};
		const customWithNull = {
			source_type: null,
			custom_key: 'val',
			tags: ['my-tag'],
		};

		const merged = mergeCaptureFrontmatter(base, customWithNull);
		expect(merged.source_type).toBeUndefined();
		expect(merged.custom_key).toBe('val');
		expect(merged.tags).toEqual(['source-capture', 'my-tag']);

		const templateOnly = mergeCaptureFrontmatter(base, {
			custom_key: 'only',
			tags: ['#research'],
		}, { mode: 'template-only' });
		expect(templateOnly).toEqual({
			custom_key: 'only',
			tags: ['research'],
		});
	});

	it('createStarterCustomTemplateFile, listCustomTemplatesInFolder, extractCustomTemplateOverrides가 정상 동작한다', async () => {
		const existing = new TFile();
		existing.path = 'Templates/SourceCapture/Lumina Source Template.md';
		existing.extension = 'md';
		const tplA = new TFile();
		tplA.path = 'Templates/SourceCapture/Paper.md';
		tplA.extension = 'md';
		const tplResearch = new TFile();
		tplResearch.path = 'Templates/DeepResearch/Lumina Research Template.md';
		tplResearch.extension = 'md';
		const tplHidden = new TFile();
		tplHidden.path = '.obsidian/secret.md';
		tplHidden.extension = 'md';
		const createdFile = new TFile();
		createdFile.path = 'Templates/SourceCapture/Lumina Source Template_2.md';
		createdFile.extension = 'md';

		const createSpy = vi.fn().mockResolvedValue(createdFile);
		const createFolderSpy = vi.fn().mockResolvedValue(undefined);
		const app = {
			vault: {
				configDir: '.obsidian',
				getAbstractFileByPath: vi.fn((p: string) => (p === existing.path ? existing : null)),
				getMarkdownFiles: () => [tplHidden, tplA, tplResearch, existing],
				createFolder: createFolderSpy,
				create: createSpy,
			},
		} as unknown as App;

		const created = await createStarterCustomTemplateFile(app);
		expect(created.path).toBe('Templates/SourceCapture/Lumina Source Template_2.md');
		expect(createSpy).toHaveBeenCalledWith(
			'Templates/SourceCapture/Lumina Source Template_2.md',
			expect.stringContaining(buildStarterCustomTemplateMarkdown().slice(0, 40)),
		);
		expect(resolveStarterCustomTemplatePath('')).toBe(
			'Templates/SourceCapture/Lumina Source Template.md',
		);
		expect(resolveStarterCustomTemplatePath('Custom/Capture/')).toBe(
			'Custom/Capture/Lumina Source Template.md',
		);

		const folderList = listCustomTemplatesInFolder(app, 'Templates/SourceCapture');
		expect(folderList.map((f) => f.path)).toEqual([
			'Templates/SourceCapture/Lumina Source Template.md',
			'Templates/SourceCapture/Paper.md',
		]);
		const parentFolderList = listCustomTemplatesInFolder(app, 'Templates/', {
			excludeFolders: ['Templates/DeepResearch'],
			excludeStarterBasenames: ['Lumina Research Template'],
		});
		expect(parentFolderList.map((f) => f.path)).toEqual([
			'Templates/SourceCapture/Lumina Source Template.md',
			'Templates/SourceCapture/Paper.md',
		]);
		expect(listCustomTemplatesInFolder(app, '.obsidian')).toEqual([]);

		const overrides = extractCustomTemplateOverrides(
			{
				type: 'paper',
				lumina_folder: 'Research/Papers',
				lumina_filename: '{{year}} - {{title}}',
			},
			app,
		);
		expect(overrides.folderOverride).toBe('Research/Papers');
		expect(overrides.filenamePatternOverride).toBe('{{year}} - {{title}}');
		expect(overrides.cleanedFrontmatter).toEqual({ type: 'paper' });

		const blockedOverrides = extractCustomTemplateOverrides(
			{
				lumina_folder: '.obsidian/plugins',
			},
			app,
		);
		expect(blockedOverrides.folderOverride).toBeUndefined();
	});
});

import { describe, expect, it, vi } from 'vitest';
import * as obsidian from 'obsidian';
import { TFile, type App } from 'obsidian';
import {
	DEFAULT_CAPTURE_STARTER_BASENAME,
	DEFAULT_CAPTURE_TEMPLATE_FOLDER,
	DEFAULT_RESEARCH_STARTER_FILENAME,
	DEFAULT_RESEARCH_TEMPLATE_FOLDER,
	LEGACY_CAPTURE_STARTER_BASENAMES,
	extractRenderedTemplateFrontmatter,
	insertTemplateTokenAtSelection,
	listVaultTemplatesInFolder,
	loadVaultMarkdownTemplate,
	prependFrontmatterToMarkdown,
	renderTemplateVariables,
	resolveStarterTemplatePath,
	stripMarkdownFrontmatter,
} from './vaultTemplateUtils';

describe('vaultTemplateUtils', () => {
	it('loadVaultMarkdownTemplate는 유효한 .md 파일만 읽고 미존재/비-MD/빈 경로는 null을 반환한다', async () => {
		const tplFile = new TFile();
		tplFile.path = 'Templates/Voice.md';
		tplFile.extension = 'md';

		const wavFile = new TFile();
		wavFile.path = 'Audio/clip.wav';
		wavFile.extension = 'wav';

		const app = {
			vault: {
				getAbstractFileByPath: vi.fn((p: string) => {
					if (p === 'Templates/Voice.md') return tplFile;
					if (p === 'Audio/clip.wav') return wavFile;
					return null;
				}),
				read: vi.fn().mockResolvedValue('# {{title}}\n\n{{summary}}'),
			},
		} as unknown as App;

		expect(await loadVaultMarkdownTemplate(app, '  ')).toBeNull();
		expect(await loadVaultMarkdownTemplate(app, 'Templates/Voice.md')).toBe(
			'# {{title}}\n\n{{summary}}',
		);
		expect(await loadVaultMarkdownTemplate(app, 'Audio/clip.wav')).toBeNull();
		expect(await loadVaultMarkdownTemplate(app, 'Templates/Missing.md')).toBeNull();
	});

	it('stripMarkdownFrontmatter와 renderTemplateVariables는 $ 특수문자 포함 치환을 안전하게 처리한다', () => {
		const raw = '---\ntitle: "{{title}}"\n---\n# {{ title }}\nAmount: {{amount}}';
		const stripped = stripMarkdownFrontmatter(raw);
		expect(stripped).toBe('# {{ title }}\nAmount: {{amount}}');

		const rendered = renderTemplateVariables(stripped, {
			title: 'Q4 Budget',
			amount: '$100 $& $$ $1',
		});
		expect(rendered).toBe('# Q4 Budget\nAmount: $100 $& $$ $1');
	});

	it('extractRenderedTemplateFrontmatter는 따옴표 없는 {{var}}와 인라인 배열·프로토타입 오염을 안전하게 처리한다', () => {
		const content = [
			'---',
			'title: {{title}}',
			'tags: [voice, {{extraTag}}]',
			'items:',
			'  - {{itemA}}',
			'  - {{emptyVar}}',
			'constructor: bad',
			'prototype: bad',
			'---',
			'Body',
		].join('\n');

		const fm = extractRenderedTemplateFrontmatter(content, {
			title: 'Weekly Sync',
			extraTag: 'meeting',
			itemA: 'first',
			emptyVar: '',
		});

		expect(fm).not.toBeNull();
		expect(fm?.title).toBe('Weekly Sync');
		expect(fm?.tags).toEqual(['voice', 'meeting']);
		expect(fm?.items).toEqual(['first']);
		expect(Object.prototype.hasOwnProperty.call(fm, 'constructor')).toBe(false);
		expect(Object.prototype.hasOwnProperty.call(fm, 'prototype')).toBe(false);

		const parsedWithProto = JSON.parse('{"ok":"yes","__proto__":{"polluted":true}}') as Record<
			string,
			unknown
		>;
		vi.spyOn(obsidian, 'parseYaml').mockReturnValueOnce(parsedWithProto);
		const safeFm = extractRenderedTemplateFrontmatter('---\nok: yes\n---\nBody', {});
		expect(safeFm?.ok).toBe('yes');
		expect(Object.prototype.hasOwnProperty.call(safeFm, '__proto__')).toBe(false);

		expect(extractRenderedTemplateFrontmatter('No frontmatter', {})).toBeNull();
		expect(
			extractRenderedTemplateFrontmatter('---\ninvalid yaml line without colon\n---\nBody', {}),
		).toBeNull();
	});

	it('prependFrontmatterToMarkdown은 빈 객체나 stringifyYaml "{}" 반환 시 빈 YAML 블록을 생성하지 않는다', () => {
		expect(prependFrontmatterToMarkdown(null, '본문')).toBe('본문');
		expect(prependFrontmatterToMarkdown({}, '본문')).toBe('본문');

		const spy = vi.spyOn(obsidian, 'stringifyYaml').mockReturnValueOnce('{}\n');
		expect(prependFrontmatterToMarkdown({ a: 1 }, '본문')).toBe('본문');
		spy.mockRestore();

		const out = prependFrontmatterToMarkdown({ type: 'voice-note' }, '본문');
		expect(out).toContain('---\ntype: voice-note\n---\n\n본문');
	});

	it('resolveStarterTemplatePath는 사용자 지정 폴더를 우선 사용하고 비어있거나 민감 경로이면 기본 폴더를 사용한다', () => {
		const app = { vault: { configDir: '.obsidian' } } as unknown as App;
		expect(
			resolveStarterTemplatePath('', DEFAULT_RESEARCH_TEMPLATE_FOLDER, DEFAULT_RESEARCH_STARTER_FILENAME, app),
		).toBe('Templates/DeepResearch/lumina_research.md');
		expect(
			resolveStarterTemplatePath('MyTemplates/Research/', DEFAULT_RESEARCH_TEMPLATE_FOLDER, DEFAULT_RESEARCH_STARTER_FILENAME, app),
		).toBe('MyTemplates/Research/lumina_research.md');
		expect(
			resolveStarterTemplatePath('/', DEFAULT_RESEARCH_TEMPLATE_FOLDER, DEFAULT_RESEARCH_STARTER_FILENAME, app),
		).toBe('Templates/DeepResearch/lumina_research.md');
		expect(
			resolveStarterTemplatePath('.obsidian/templates', DEFAULT_RESEARCH_TEMPLATE_FOLDER, DEFAULT_RESEARCH_STARTER_FILENAME, app),
		).toBe('Templates/DeepResearch/lumina_research.md');
	});

	it('listVaultTemplatesInFolder는 공용 Templates/ 지정 시 타 워크플로 하위 폴더·지정 경로·스타터 파일을 제외하고 keepPaths는 유지한다', () => {
		const makeFile = (p: string): TFile => {
			const f = new TFile();
			f.path = p;
			f.extension = 'md';
			return f;
		};
		const files = [
			makeFile('Templates/DeepResearch/lumina_research.md'),
			makeFile('Templates/DeepResearch/Brief.md'),
			makeFile('Templates/SourceCapture/lumina_capture.md'),
			makeFile('Templates/SourceCapture/Clip.md'),
			makeFile('Templates/lumina_capture.md'),
			makeFile('Templates/lumina_capture_2.md'),
			makeFile('Templates/Lumina Source Template.md'),
			makeFile('Templates/My Capture Custom.md'),
			makeFile('Templates/Shared.md'),
			makeFile('Templates/General.md'),
			makeFile('Templates/.hidden.md'),
		];
		const app = {
			vault: {
				configDir: '.obsidian',
				getMarkdownFiles: vi.fn(() => files),
			},
		} as unknown as App;

		const result = listVaultTemplatesInFolder(app, 'Templates/', {
			excludeFolders: [DEFAULT_CAPTURE_TEMPLATE_FOLDER, 'Templates/'],
			excludePaths: ['Templates/My Capture Custom.md', 'Templates/Shared.md'],
			excludeStarterBasenames: [DEFAULT_CAPTURE_STARTER_BASENAME, ...LEGACY_CAPTURE_STARTER_BASENAMES],
			keepPaths: ['Templates/Shared.md'],
		});

		expect(result.map((f) => f.path)).toEqual([
			'Templates/DeepResearch/Brief.md',
			'Templates/DeepResearch/lumina_research.md',
			'Templates/General.md',
			'Templates/Shared.md',
		]);
	});

	it('insertTemplateTokenAtSelection은 선택 구간 치환·커서 삽입·선택 없음 끝 추가를 정확히 처리한다', () => {
		expect(
			insertTemplateTokenAtSelection('## 요약\n내용', '{{summary}}', { start: 6, end: 6 }),
		).toEqual({
			nextText: '## 요약\n{{summary}}내용',
			nextCursor: 17,
		});

		expect(
			insertTemplateTokenAtSelection('Hello world', '{{title}}', { start: 6, end: 11 }),
		).toEqual({
			nextText: 'Hello {{title}}',
			nextCursor: 15,
		});

		expect(insertTemplateTokenAtSelection('# 제목', '{{audio}}', null)).toEqual({
			nextText: '# 제목\n{{audio}}',
			nextCursor: 14,
		});

		expect(insertTemplateTokenAtSelection('# 제목\n', '{{audio}}', null)).toEqual({
			nextText: '# 제목\n{{audio}}',
			nextCursor: 14,
		});
	});
});

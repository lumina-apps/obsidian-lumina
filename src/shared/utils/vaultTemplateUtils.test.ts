import { describe, expect, it, vi } from 'vitest';
import * as obsidian from 'obsidian';
import { TFile, type App } from 'obsidian';
import {
	extractRenderedTemplateFrontmatter,
	loadVaultMarkdownTemplate,
	prependFrontmatterToMarkdown,
	renderTemplateVariables,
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
});

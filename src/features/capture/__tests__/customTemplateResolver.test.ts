import { describe, it, expect, vi } from 'vitest';
import { TFile, type App } from 'obsidian';
import {
	buildCustomTemplatePromptInstruction,
	buildTemplateVarsFromPayloads,
	loadVaultTemplateContent,
	renderCustomTemplateVariables,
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
});

import { describe, it, expect, vi } from 'vitest';
import { TFile, type App } from 'obsidian';
import { setLanguage } from '../../../shared/locales/helpers';
import type { ResearchTemplateId } from '../../../shared/types/research.types';
import {
	RESEARCH_TEMPLATES,
	buildStarterResearchTemplateMarkdown,
	createStarterResearchTemplateFile,
	extractCustomTemplateHeadings,
	getResearchTemplateDefinition,
	listCustomResearchTemplatesInFolder,
	loadCustomResearchTemplate,
	resolveStarterResearchTemplatePath,
	stripLeadingFrontmatter,
	validateCustomResearchTemplatePath,
} from '../templates/researchTemplates';

describe('researchTemplates', () => {
	it('템플릿 ID로 정의를 조회하고 알 수 없는 ID는 briefing으로 폴백한다', () => {
		expect(getResearchTemplateDefinition('comparison').isPro).toBe(true);
		expect(getResearchTemplateDefinition('briefing').isPro).toBe(false);
		expect(getResearchTemplateDefinition('unknown' as ResearchTemplateId).id).toBe('briefing');
	});

	it('loadCustomResearchTemplate는 빈 경로, 상위 경로 순회, 미존재 파일을 차단하고 정상 본문은 12,000자로 절단한다', async () => {
		const validFile = new TFile();
		validFile.path = 'Templates/custom.md';

		const readMock = vi.fn().mockResolvedValue('A'.repeat(13_500));
		const app = {
			vault: {
				getAbstractFileByPath: vi.fn((p: string) => (p === 'Templates/custom.md' ? validFile : null)),
				read: readMock,
			},
		} as unknown as App;

		expect(await loadCustomResearchTemplate(app, '   ')).toEqual({ content: '', error: 'empty-path' });
		expect(await loadCustomResearchTemplate(app, '../secret.md')).toEqual({ content: '', error: 'invalid-path' });
		expect(await loadCustomResearchTemplate(app, 'Templates/../secret.md')).toEqual({ content: '', error: 'invalid-path' });
		expect(await loadCustomResearchTemplate(app, 'Templates/missing.md')).toEqual({ content: '', error: 'not-found' });

		const loaded = await loadCustomResearchTemplate(app, 'Templates/custom.md');
		expect(loaded.error).toBeUndefined();
		expect(loaded.content).toHaveLength(12_000);
		expect(readMock).toHaveBeenCalledWith(validFile);
	});

	it('validateCustomResearchTemplatePath는 민감 설정 경로 및 비-마크다운 파일을 차단한다', () => {
		const txtFile = new TFile();
		txtFile.path = 'Templates/notes.txt';
		txtFile.extension = 'txt';

		const mdFile = new TFile();
		mdFile.path = 'Templates/ok.md';
		mdFile.extension = 'md';

		const app = {
			vault: {
				configDir: '.obsidian',
				getAbstractFileByPath: vi.fn((p: string) => {
					if (p === 'Templates/notes.txt') return txtFile;
					if (p === 'Templates/ok.md') return mdFile;
					return null;
				}),
			},
		} as unknown as App;

		expect(validateCustomResearchTemplatePath(app, '.obsidian/plugins/x/secret.md')).toEqual({
			ok: false,
			error: 'invalid-path',
			normalizedPath: '.obsidian/plugins/x/secret.md',
		});
		expect(validateCustomResearchTemplatePath(app, 'Templates/notes.txt')).toEqual({
			ok: false,
			error: 'not-found',
			normalizedPath: 'Templates/notes.txt',
		});
		expect(validateCustomResearchTemplatePath(app, 'Templates/ok.md')).toEqual({
			ok: true,
			normalizedPath: 'Templates/ok.md',
		});
	});

	it('stripLeadingFrontmatter는 선행 YAML 프론트매터만 제거하고 본문 구분선은 유지한다', () => {
		const md = '---\ntitle: Sample\ntags:\n  - a\n---\n\n## Section 1\n\n---\n\nBody';
		expect(stripLeadingFrontmatter(md)).toBe('\n## Section 1\n\n---\n\nBody');
		expect(stripLeadingFrontmatter('## Plain')).toBe('## Plain');
	});

	it('createStarterResearchTemplateFile는 전용 하위 폴더(Templates/DeepResearch/)에 생성하고 충돌 시 번호 접미사를 붙인다', async () => {
		const existing = new Set<string>(['Templates/DeepResearch/Lumina Research Template.md']);
		const createdFile = new TFile();
		createdFile.path = 'Templates/DeepResearch/Lumina Research Template_2.md';

		const createMock = vi.fn(async (p: string) => {
			createdFile.path = p;
			return createdFile;
		});
		const app = {
			vault: {
				getAbstractFileByPath: vi.fn((p: string) => (existing.has(p) ? createdFile : null)),
				createFolder: vi.fn().mockResolvedValue(undefined),
				create: createMock,
			},
		} as unknown as App;

		const file = await createStarterResearchTemplateFile(app);
		expect(file.path).toBe('Templates/DeepResearch/Lumina Research Template_2.md');
		expect(createMock).toHaveBeenCalledWith(
			'Templates/DeepResearch/Lumina Research Template_2.md',
			`${buildStarterResearchTemplateMarkdown()}\n`,
		);
		expect(buildStarterResearchTemplateMarkdown()).not.toContain('{{');
		expect(resolveStarterResearchTemplatePath('')).toBe(
			'Templates/DeepResearch/Lumina Research Template.md',
		);
		expect(resolveStarterResearchTemplatePath('Custom/Research/')).toBe(
			'Custom/Research/Lumina Research Template.md',
		);
	});

	it('buildStarterResearchTemplateMarkdown는 현재 UI 언어 설정에 맞춰 스타터 템플릿을 생성한다', async () => {
		try {
			await setLanguage('ko');
			const koStarter = buildStarterResearchTemplateMarkdown();
			expect(koStarter).toContain('## 핵심 요약 (TL;DR)');
			expect(koStarter).toContain('## 권장 실행 방안');
			expect(koStarter).not.toContain('## Executive Summary (TL;DR)');

			await setLanguage('en');
			const enStarter = buildStarterResearchTemplateMarkdown();
			expect(enStarter).toContain('## Executive Summary (TL;DR)');
			expect(enStarter).toContain('## Recommended Actions');
		} finally {
			await setLanguage('en');
		}
	});

	it('listCustomResearchTemplatesInFolder는 민감 경로를 제외하고 경로순으로 정렬해 반환한다', () => {
		const f1 = new TFile();
		f1.path = 'Templates/Research/b.md';
		const f2 = new TFile();
		f2.path = 'Templates/Research/a.md';
		const fHidden = new TFile();
		fHidden.path = 'Templates/Research/.secret.md';
		const fOther = new TFile();
		fOther.path = 'Notes/c.md';

		const app = {
			vault: {
				configDir: '.obsidian',
				getMarkdownFiles: vi.fn(() => [f1, fHidden, fOther, f2]),
			},
		} as unknown as App;

		expect(listCustomResearchTemplatesInFolder(app, 'Templates/Research').map((f) => f.path)).toEqual([
			'Templates/Research/a.md',
			'Templates/Research/b.md',
		]);
		expect(listCustomResearchTemplatesInFolder(app, '.obsidian')).toEqual([]);
	});

	it('listCustomResearchTemplatesInFolder는 공용 Templates/ 지정 시 Source-to-Note 템플릿을 제외할 수 있다', () => {
		const researchTpl = new TFile();
		researchTpl.path = 'Templates/DeepResearch/Lumina Research Template.md';
		const sourceSubTpl = new TFile();
		sourceSubTpl.path = 'Templates/SourceCapture/Lumina Source Template.md';
		const legacySourceTpl = new TFile();
		legacySourceTpl.path = 'Templates/Lumina Source Template.md';

		const app = {
			vault: {
				configDir: '.obsidian',
				getMarkdownFiles: vi.fn(() => [researchTpl, sourceSubTpl, legacySourceTpl]),
			},
		} as unknown as App;

		expect(
			listCustomResearchTemplatesInFolder(app, 'Templates/', {
				excludeFolders: ['Templates/SourceCapture'],
				excludeStarterBasenames: ['Lumina Source Template'],
			}).map((f) => f.path),
		).toEqual(['Templates/DeepResearch/Lumina Research Template.md']);
	});

	it('모든 템플릿이 파이프라인 가이드를 보유하고 extractCustomTemplateHeadings가 참고 자료 헤딩과 중복을 제거한다', () => {
		for (const tpl of RESEARCH_TEMPLATES) {
			expect(tpl.plannerGuidance.length).toBeGreaterThan(10);
			expect(tpl.gapGuidance.length).toBeGreaterThan(10);
			expect(tpl.mapGuidance.length).toBeGreaterThan(10);
			expect(tpl.insightGuidance.length).toBeGreaterThan(10);
			if (tpl.id !== 'custom') {
				expect(tpl.sectionSpecs).toHaveLength(tpl.sectionOutline.length);
			}
		}
		expect(getResearchTemplateDefinition('literature-review').bodyInsightOverlapRule).toBeTruthy();
		expect(getResearchTemplateDefinition('decision-memo').bodyInsightOverlapRule).toBeTruthy();

		const md = [
			'---',
			'title: Ignored',
			'---',
			'## Overview',
			'### Details',
			'## overview',
			'## 참고 자료',
			'## References',
			'## Recommendations',
		].join('\n');
		expect(extractCustomTemplateHeadings(md)).toEqual(['Overview', 'Details', 'Recommendations']);
		expect(extractCustomTemplateHeadings(md, 2)).toEqual(['Overview', 'Details']);
	});
});

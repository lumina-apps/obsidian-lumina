import { describe, it, expect, vi } from 'vitest';
import { TFile, type App } from 'obsidian';
import {
	buildBuiltinResearchTemplatePreview,
	resolveResearchTemplatePreviewModel,
} from '../templates/researchTemplatePreviewBuilder';

describe('researchTemplatePreviewBuilder', () => {
	it('내장 템플릿 5종의 구조와 스코프별 인용 형식([[...]] / [1] / ## References)을 조립한다', () => {
		const vaultModel = buildBuiltinResearchTemplatePreview('briefing', {
			scope: 'vault',
			depth: 'quick',
			isPro: false,
		});
		expect(vaultModel.sectionCount).toBe(4);
		expect(vaultModel.frontmatterChips).toContain('research_template: briefing');
		expect(vaultModel.frontmatterChips).toContain('research_scope: vault');
		expect(vaultModel.markdownBody).toContain('[[Sample Vault Note]]');
		expect(vaultModel.markdownBody).toContain('### Vault Notes');
		expect(vaultModel.markdownBody).not.toContain('### Web Sources');
		expect(vaultModel.markdownBody).not.toContain('[!warning] Potential Conflicts');

		const webModel = buildBuiltinResearchTemplatePreview('comparison', {
			scope: 'web',
			depth: 'standard',
			isPro: true,
		});
		expect(webModel.markdownBody).toContain('| Criterion | Option A | Option B |');
		expect(webModel.markdownBody).toContain('[1]');
		expect(webModel.markdownBody).toContain('### Web Sources');
		expect(webModel.markdownBody).not.toContain('### Vault Notes');
		expect(webModel.markdownBody).toContain('[!warning] Potential Conflicts');

		const hybridLit = buildBuiltinResearchTemplatePreview('literature-review', {
			scope: 'vault-web',
			depth: 'deep',
			isPro: true,
		});
		expect(hybridLit.markdownBody).toContain('### Vault Notes');
		expect(hybridLit.markdownBody).toContain('### Web Sources');

		const decMemo = buildBuiltinResearchTemplatePreview('decision-memo', {
			scope: 'vault',
			depth: 'quick',
			isPro: false,
		});
		expect(decMemo.markdownBody).toContain('## Recommended Decision & Next Steps');
		expect(decMemo.markdownBody).toContain('[!info] Knowledge Gaps & Unverified Items');
	});

	it('무료 사용자가 custom 템플릿을 미리볼 때는 볼트 파일을 읽지 않고 스타터 예시를 반환한다', async () => {
		const getAbstractFileByPath = vi.fn();
		const read = vi.fn();
		const app = { vault: { getAbstractFileByPath, read } } as unknown as App;

		const model = await resolveResearchTemplatePreviewModel(app, {
			templateId: 'custom',
			isPro: false,
			customTemplatePath: 'Templates/secret.md',
			scope: 'vault',
			depth: 'quick',
		});

		expect(model.isCustomVaultFile).toBe(false);
		expect(model.rawTemplateText).toContain('## Executive Summary (TL;DR)');
		expect(getAbstractFileByPath).not.toHaveBeenCalled();
		expect(read).not.toHaveBeenCalled();
	});

	it('Pro 사용자가 custom 템플릿을 미리볼 때 정상 로드·YAML 스트립 및 누락 오류 폴백을 처리한다', async () => {
		const tplFile = new TFile();
		tplFile.path = 'Templates/custom.md';
		tplFile.extension = 'md';

		const app = {
			vault: {
				configDir: '.obsidian',
				getAbstractFileByPath: vi.fn((p: string) => (p === 'Templates/custom.md' ? tplFile : null)),
				read: vi.fn().mockResolvedValue('---\ncustom: true\n---\n\n## Alpha\nGuide\n\n## Beta\nMore'),
			},
		} as unknown as App;

		const loaded = await resolveResearchTemplatePreviewModel(app, {
			templateId: 'custom',
			isPro: true,
			customTemplatePath: 'Templates/custom.md',
			scope: 'vault-web',
			depth: 'standard',
		});
		expect(loaded.isCustomVaultFile).toBe(true);
		expect(loaded.sectionCount).toBe(2);
		expect(loaded.rawTemplateText).toContain('custom: true');
		expect(loaded.markdownBody).not.toContain('custom: true');
		expect(loaded.markdownBody).toContain('## Alpha');

		const missing = await resolveResearchTemplatePreviewModel(app, {
			templateId: 'custom',
			isPro: true,
			customTemplatePath: 'Templates/missing.md',
		});
		expect(missing.isCustomVaultFile).toBe(false);
		expect(missing.customFileError).toContain('Templates/missing.md');
	});
});

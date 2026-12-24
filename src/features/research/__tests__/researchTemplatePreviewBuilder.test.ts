import { describe, it, expect, vi } from 'vitest';
import { TFile, type App } from 'obsidian';
import { setLanguage } from '../../../shared/locales/helpers';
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

	it('한국어 UI 설정 시 모든 내장 템플릿의 헤딩·표·콜아웃·참고자료가 한국어로 렌더링된다', async () => {
		try {
			await setLanguage('ko');

			const briefing = buildBuiltinResearchTemplatePreview('briefing', {
				scope: 'vault-web',
				depth: 'quick',
				isPro: true,
			});
			expect(briefing.markdownBody).toContain('## 핵심 요약');
			expect(briefing.markdownBody).toContain('## 주요 발견 사항');
			expect(briefing.markdownBody).toContain('[!warning] 상충 가능성');
			expect(briefing.markdownBody).toContain('[!info] 지식 빈틈 및 미검증 항목');
			expect(briefing.markdownBody).toContain('## 참고 자료');
			expect(briefing.markdownBody).toContain('### 볼트 노트');
			expect(briefing.markdownBody).toContain('### 웹 출처');
			expect(briefing.markdownBody).not.toContain('## Executive Summary');

			const comparison = buildBuiltinResearchTemplatePreview('comparison', {
				scope: 'web',
				depth: 'standard',
				isPro: true,
			});
			expect(comparison.markdownBody).toContain('## 비교 매트릭스');
			expect(comparison.markdownBody).toContain('| 평가 기준 | 선택지 A | 선택지 B |');
			expect(comparison.markdownBody).toContain('| 적합성 |');
			expect(comparison.markdownBody).not.toContain('| Criterion |');

			const decMemo = buildBuiltinResearchTemplatePreview('decision-memo', {
				scope: 'vault',
				depth: 'quick',
				isPro: false,
			});
			expect(decMemo.markdownBody).toContain('## 권고 결정 및 다음 단계');
			expect(decMemo.markdownBody).not.toContain('## Recommended Decision & Next Steps');
		} finally {
			await setLanguage('en');
		}
	});

	it('명시적 responseLanguage 오버라이드 및 커스텀 템플릿 프론트매터 칩 요약을 반영한다', async () => {
		const jaPreview = buildBuiltinResearchTemplatePreview('briefing', {
			scope: 'vault-web',
			depth: 'quick',
			isPro: true,
			responseLanguage: 'ja',
		});
		expect(jaPreview.markdownBody).toContain('## 参考文献');
		expect(jaPreview.markdownBody).toContain('### ボルトノート');
		expect(jaPreview.markdownBody).toContain('[!warning] 矛盾の可能性');

		const tplFile = new TFile();
		tplFile.path = 'Templates/fm.md';
		tplFile.extension = 'md';
		const app = {
			vault: {
				configDir: '.obsidian',
				getAbstractFileByPath: vi.fn((p: string) => (p === 'Templates/fm.md' ? tplFile : null)),
				read: vi.fn().mockResolvedValue('---\ncategory: rfc\ntags:\n  - custom-tag\n---\n\n## Alpha'),
			},
		} as unknown as App;

		const customModel = await resolveResearchTemplatePreviewModel(app, {
			templateId: 'custom',
			isPro: true,
			customTemplatePath: 'Templates/fm.md',
			scope: 'vault',
			depth: 'quick',
		});
		expect(customModel.frontmatterChips).toContain('category: rfc');
		expect(customModel.frontmatterChips).toContain('tags: #custom-tag');
	});
});

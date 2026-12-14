import { describe, it, expect, vi } from 'vitest';
import { TFile, type App } from 'obsidian';
import {
	buildBuiltinTemplatePreview,
	resolveTemplatePreviewModel,
} from '../templates/templatePreviewBuilder';

describe('templatePreviewBuilder', () => {
	it('내장 7종 템플릿과 커스텀 스타터 미리보기를 생성하고 유료 템플릿 전용 프론트매터 속성을 반영한다', () => {
		const paperPreview = buildBuiltinTemplatePreview('paper');
		expect(paperPreview.isPro).toBe(true);
		expect(paperPreview.usesLlm).toBe(true);
		expect(paperPreview.frontmatterPreview.type).toBe('paper-review');
		expect(paperPreview.frontmatterPreview.tags).toEqual(['source-capture', 'paper-review']);
		expect(paperPreview.markdownBody).toContain('## Methodology / Architecture');
		expect(paperPreview.markdownBody).toContain('## Open Questions & Future Work');

		const comparisonPreview = buildBuiltinTemplatePreview('comparison');
		expect(comparisonPreview.frontmatterPreview.type).toBe('comparison');
		expect(comparisonPreview.markdownBody).toContain('## Decision Criteria & Trade-offs');

		const atomicPreview = buildBuiltinTemplatePreview('atomic');
		expect(atomicPreview.frontmatterPreview.type).toBe('atomic-note');
		expect(atomicPreview.frontmatterPreview.tags).toEqual(['source-capture', 'evergreen']);
		expect(atomicPreview.markdownBody).toContain('## Counter-arguments & Boundaries');
		expect(atomicPreview.markdownBody).toContain('## Split Candidates');

		const clippingPreview = buildBuiltinTemplatePreview('clipping');
		expect(clippingPreview.isPro).toBe(false);
		expect(clippingPreview.usesLlm).toBe(false);

		const customPreview = buildBuiltinTemplatePreview('custom');
		expect(customPreview.rawTemplateText).toContain('{{content}}');
		expect(customPreview.rawTemplateText).toContain('{{links}}');
	});

	it('대기열 소스가 있으면 실제 소스 제목·작성자·출처를 미리보기에 대입한다', () => {
		const preview = buildBuiltinTemplatePreview('summary', {
			sampleSource: {
				id: 's1',
				type: 'youtube',
				input: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
				label: 'Transformer Explained',
				status: 'ready',
				metadata: {
					title: 'Transformer Explained',
					author: 'Karpathy',
					durationSec: 600,
				},
			},
		});

		expect(preview.markdownBody).toContain('# Transformer Explained');
		expect(preview.frontmatterPreview.title).toBe('Transformer Explained');
		expect(preview.frontmatterPreview.source).toBe('https://www.youtube.com/watch?v=dQw4w9WgXcQ');
	});

	it('resolveTemplatePreviewModel은 Free 티어에서 커스텀 템플릿 파일을 읽지 않고 Pro 티어에서는 실제 볼트 파일을 로드한다', async () => {
		const tplFile = new TFile();
		tplFile.path = 'Templates/MyNote.md';
		tplFile.extension = 'md';

		const readSpy = vi.fn().mockResolvedValue('---\ntype: custom-note\n---\n# {{title}}\n\n## My Section\n{{summary}}');
		const app = {
			vault: {
				getAbstractFileByPath: vi.fn((p: string) => (p === 'Templates/MyNote.md' ? tplFile : null)),
				read: readSpy,
			},
		} as unknown as App;

		// Free 티어: 볼트 파일을 절대 읽지 않고 스타터 예시만 반환
		const freeModel = await resolveTemplatePreviewModel(app, {
			templateId: 'custom',
			isPro: false,
			customTemplatePath: 'Templates/MyNote.md',
		});
		expect(readSpy).not.toHaveBeenCalled();
		expect(freeModel.isCustomVaultFile).toBe(false);

		// Pro 티어: 실제 볼트 파일 로드
		const proModel = await resolveTemplatePreviewModel(app, {
			templateId: 'custom',
			isPro: true,
			customTemplatePath: 'Templates/MyNote.md',
		});
		expect(readSpy).toHaveBeenCalledTimes(1);
		expect(proModel.isCustomVaultFile).toBe(true);
		expect(proModel.customFilePath).toBe('Templates/MyNote.md');
		expect(proModel.frontmatterPreview.type).toBe('custom-note');
		expect(proModel.markdownBody).toContain('## My Section');

		// Pro 티어 미존재 파일 -> 오류 메시지 반환
		const missingModel = await resolveTemplatePreviewModel(app, {
			templateId: 'custom',
			isPro: true,
			customTemplatePath: 'Templates/Missing.md',
		});
		expect(missingModel.isCustomVaultFile).toBe(false);
		expect(missingModel.customFileError).toContain('Templates/Missing.md');
	});
});

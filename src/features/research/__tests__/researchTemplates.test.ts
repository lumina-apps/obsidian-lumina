import { describe, it, expect, vi } from 'vitest';
import { TFile, type App } from 'obsidian';
import type { ResearchTemplateId } from '../../../shared/types/research.types';
import {
	getResearchTemplateDefinition,
	loadCustomResearchTemplate,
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
});

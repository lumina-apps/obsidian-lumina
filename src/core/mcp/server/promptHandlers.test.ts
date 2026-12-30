import { describe, expect, it, vi } from 'vitest';
import type LuminaPlugin from '../../../main';
import { handleGetPrompt, handleListPrompts } from './promptHandlers';

function createMockPlugin(options: {
	enabled: boolean;
	skills?: Array<{ name: string; description: string; skillDirPath: string }>;
	docs?: Record<string, { body: string; resources: string[]; description: string; skillDirPath: string }>;
}): LuminaPlugin {
	const skillManager = {
		getActiveSkills: vi.fn(async () => options.skills ?? []),
		loadSkill: vi.fn(async (name: string) => {
			const doc = options.docs?.[name];
			if (!doc) return null;
			return {
				meta: {
					name,
					description: doc.description,
					skillDirPath: doc.skillDirPath,
					skillFilePath: `${doc.skillDirPath}/SKILL.md`,
					sourceRootPath: 'Lumina/Skills',
				},
				body: doc.body,
				resources: doc.resources,
			};
		}),
	};

	return {
		settings: {
			skills: { enabled: options.enabled },
		},
		skillManager,
		ensureSkillManager: vi.fn(async () => skillManager),
	} as unknown as LuminaPlugin;
}

describe('promptHandlers', () => {
	it('스킬이 비활성화되어 있으면 빈 목록을 반환하고 getPrompt는 오류를 던진다', async () => {
		const plugin = createMockPlugin({ enabled: false });
		expect(await handleListPrompts(plugin)).toEqual({ prompts: [] });
		await expect(handleGetPrompt('summarize', undefined, plugin)).rejects.toThrow();
	});

	it('활성 스킬을 이름순 MCP Prompt 목록으로 반환한다', async () => {
		const plugin = createMockPlugin({
			enabled: true,
			skills: [
				{ name: 'zeta', description: 'Zeta skill', skillDirPath: 'Skills/zeta' },
				{ name: 'alpha', description: 'Alpha skill', skillDirPath: 'Skills/alpha' },
			],
		});

		const result = await handleListPrompts(plugin);
		expect(result.prompts.map((p) => p.name)).toEqual(['alpha', 'zeta']);
		expect(result.prompts[0].arguments).toEqual([
			expect.objectContaining({ name: 'input', required: false }),
		]);
	});

	it('getPrompt는 스킬 본문, 번들 리소스 목록, 사용자 input을 결합해 반환한다', async () => {
		const plugin = createMockPlugin({
			enabled: true,
			docs: {
				review: {
					description: 'Code review helper',
					skillDirPath: 'Skills/review',
					body: 'Review the target code carefully.',
					resources: ['references/checklist.md'],
				},
			},
		});

		const result = await handleGetPrompt('review', { input: 'src/main.ts' }, plugin);
		expect(result.description).toBe('Code review helper');
		const text = result.messages[0].content.type === 'text' ? result.messages[0].content.text : '';
		expect(text).toContain('Review the target code carefully.');
		expect(text).toContain('references/checklist.md');
		expect(text).toContain('[User Input]\nsrc/main.ts');
	});

	it('존재하지 않는 스킬을 요청하면 오류를 던진다', async () => {
		const plugin = createMockPlugin({ enabled: true, docs: {} });
		await expect(handleGetPrompt('missing', undefined, plugin)).rejects.toThrow();
	});
});

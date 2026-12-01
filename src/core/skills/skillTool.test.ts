import { describe, it, expect, vi } from 'vitest';
import { isDangerousTool } from '../../shared/utils/mcpUtils';
import type { SkillManager } from './skillManager';
import {
	LOAD_SKILL_TOOL_NAME,
	READ_SKILL_RESOURCE_TOOL_NAME,
	executeAgentSkillTool,
	getAgentSkillToolDefinitions,
} from './skillTool';

describe('skillTool', () => {
	it('내장 스킬 도구 이름은 Read 모드에서도 차단되지 않도록 읽기 전용 이름이어야 한다', () => {
		const defs = getAgentSkillToolDefinitions();
		expect(defs.map((d) => d.name)).toEqual([
			LOAD_SKILL_TOOL_NAME,
			READ_SKILL_RESOURCE_TOOL_NAME,
		]);
		for (const def of defs) {
			expect(isDangerousTool(def.name)).toBe(false);
		}
	});

	it('lumina_load_skill 호출 시 스킬 본문과 번들 리소스를 반환한다', async () => {
		const mockManager = {
			loadSkill: vi.fn().mockResolvedValue({
				meta: {
					name: 'meeting',
					description: 'desc',
					skillFilePath: 'Lumina/Skills/meeting/SKILL.md',
					skillDirPath: 'Lumina/Skills/meeting',
					sourceRootPath: 'Lumina/Skills',
					isHiddenPath: false,
					warnings: [],
				},
				body: '# Meeting Instructions',
				resources: ['references/checklist.md'],
			}),
		} as unknown as SkillManager;

		const out = await executeAgentSkillTool(
			LOAD_SKILL_TOOL_NAME,
			{ name: 'meeting' },
			mockManager,
		);
		expect(out).toContain('[Skill Loaded: meeting]');
		expect(out).toContain('# Meeting Instructions');
		expect(out).toContain('- references/checklist.md');
	});

	it('lumina_read_skill_resource 호출 시 리소스 내용을 반환한다', async () => {
		const mockManager = {
			readSkillResource: vi.fn().mockResolvedValue('Checklist item 1'),
		} as unknown as SkillManager;

		const out = await executeAgentSkillTool(
			READ_SKILL_RESOURCE_TOOL_NAME,
			{ name: 'meeting', path: 'references/checklist.md' },
			mockManager,
		);
		expect(mockManager.readSkillResource).toHaveBeenCalledWith('meeting', 'references/checklist.md');
		expect(out).toContain('Checklist item 1');
	});

	it('존재하지 않는 스킬 호출 시 사용 가능한 스킬 목록을 포함한 에러를 던진다', async () => {
		const mockManager = {
			loadSkill: vi.fn().mockResolvedValue(null),
			getActiveSkills: vi.fn().mockResolvedValue([{ name: 'alpha' }, { name: 'beta' }]),
		} as unknown as SkillManager;

		await expect(
			executeAgentSkillTool(LOAD_SKILL_TOOL_NAME, { name: 'unknown' }, mockManager),
		).rejects.toThrow(/alpha, beta/);
	});
});

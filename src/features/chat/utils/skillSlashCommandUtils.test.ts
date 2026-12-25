import { describe, it, expect, vi } from 'vitest';
import type { SkillMetadata } from '../../../shared/types/skill.types';
import { buildSkillSlashCommands } from './skillSlashCommandUtils';

const makeSkill = (name: string, description: string): SkillMetadata => ({
	name,
	description,
	skillFilePath: `Lumina/Skills/${name}/SKILL.md`,
	skillDirPath: `Lumina/Skills/${name}`,
	sourceRootPath: 'Lumina/Skills',
	isHiddenPath: false,
	warnings: [],
});

describe('skillSlashCommandUtils', () => {
	it('활성 스킬을 category="skill" 슬래시 명령어로 변환하고 선택 시 콜백을 호출한다', () => {
		const onSelect = vi.fn();
		const skill = makeSkill('meeting-notes', 'Summarize meeting transcripts cleanly.');
		const cmds = buildSkillSlashCommands([skill], onSelect);

		expect(cmds).toHaveLength(1);
		expect(cmds[0].id).toBe('meeting-notes');
		expect(cmds[0].category).toBe('skill');
		expect(cmds[0].icon).toBe('zap');

		cmds[0].action();
		expect(onSelect).toHaveBeenCalledWith(skill);
	});

	it('내장 명령어와 이름이 충돌하면 skill: 접두사로 회피한다', () => {
		const cmds = buildSkillSlashCommands(
			[
				makeSkill('clear', 'Custom clear skill'),
				makeSkill('skills', 'Custom skills helper'),
				makeSkill('daily', 'Custom daily helper'),
			],
			vi.fn(),
		);
		expect(cmds.map((c) => c.id)).toEqual(['skill:clear', 'skill:skills', 'skill:daily']);
	});
});

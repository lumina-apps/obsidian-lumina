/**
 * 활성 Agent Skills 목록을 채팅 입력창 슬래시(/) 명령어 배열로 변환합니다.
 */

import type { SlashCommand } from '../types/slashCommand.types';
import type { SkillMetadata } from '../../../shared/types/skill.types';
import {
	BUILTIN_SLASH_COMMAND_IDS,
	RESERVED_OPTIONAL_SLASH_IDS,
	toSlashCommandId,
} from '../../../shared/utils/slashCommandId';

const RESERVED_BUILTIN_IDS = new Set<string>([
	...BUILTIN_SLASH_COMMAND_IDS,
	...RESERVED_OPTIONAL_SLASH_IDS,
]);

const MAX_SKILL_DESC_LENGTH = 80;

function truncateDescription(desc: string): string {
	const oneLine = desc.replace(/\s+/g, ' ').trim();
	if (oneLine.length <= MAX_SKILL_DESC_LENGTH) return oneLine;
	return `${oneLine.slice(0, MAX_SKILL_DESC_LENGTH - 1)}…`;
}

/**
 * 활성 스킬 목록을 슬래시(/) 명령어 목록으로 변환합니다.
 * 내장 명령어 ID와 충돌하면 `skill:<slug>` 형태로 자동 회피합니다.
 */
export function buildSkillSlashCommands(
	skills: readonly SkillMetadata[],
	onSelectSkill: (skill: SkillMetadata) => void,
): SlashCommand[] {
	const usedIds = new Set<string>(RESERVED_BUILTIN_IDS);
	const commands: SlashCommand[] = [];

	for (const skill of skills) {
		const baseSlug = toSlashCommandId(skill.name) || 'skill';
		let cmdId = usedIds.has(baseSlug) ? `skill:${baseSlug}` : baseSlug;
		if (usedIds.has(cmdId)) {
			let suffix = 2;
			while (usedIds.has(`${cmdId}-${suffix}`)) {
				suffix++;
			}
			cmdId = `${cmdId}-${suffix}`;
		}
		usedIds.add(cmdId);

		commands.push({
			id: cmdId,
			name: skill.name,
			description: truncateDescription(skill.description),
			icon: 'zap',
			category: 'skill',
			action: () => onSelectSkill(skill),
		});
	}

	return commands;
}

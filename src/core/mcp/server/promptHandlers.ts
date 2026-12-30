/**
 * promptHandlers.ts
 * 사용자 Agent Skills(SKILL.md)를 Lumina 내장 MCP 서버의 Prompts로 노출합니다.
 */

import {
	ErrorCode,
	McpError,
	type GetPromptResult,
	type ListPromptsResult,
} from '@modelcontextprotocol/sdk/types.js';
import type LuminaPlugin from '../../../main';
import type { SkillManager } from '../../skills/skillManager';

/** skills 설정이 활성화된 경우 SkillManager 인스턴스를 확보합니다. */
async function resolveSkillManager(plugin: LuminaPlugin): Promise<SkillManager | null> {
	if (!plugin.settings?.skills?.enabled) {
		return null;
	}
	if (plugin.skillManager) {
		return plugin.skillManager;
	}
	if (typeof plugin.ensureSkillManager === 'function') {
		return await plugin.ensureSkillManager();
	}
	return null;
}

/** `prompts/list`: 활성화된 사용자 스킬을 이름순 MCP Prompt 목록으로 반환 */
export async function handleListPrompts(plugin: LuminaPlugin): Promise<ListPromptsResult> {
	const skillManager = await resolveSkillManager(plugin);
	if (!skillManager) {
		return { prompts: [] };
	}

	const activeSkills = await skillManager.getActiveSkills();
	const sorted = [...activeSkills].sort((a, b) => a.name.localeCompare(b.name));

	return {
		prompts: sorted.map((skill) => ({
			name: skill.name,
			description: skill.description,
			arguments: [
				{
					name: 'input',
					description: 'Optional user input, target note path, or topic for this skill.',
					required: false,
				},
			],
		})),
	};
}

/** `prompts/get`: 요청된 스킬의 SKILL.md 본문과 선택적 input 인자를 결합해 반환 */
export async function handleGetPrompt(
	name: string,
	args: Record<string, string> | undefined,
	plugin: LuminaPlugin,
): Promise<GetPromptResult> {
	const skillName = name.trim();
	if (!skillName) {
		throw new McpError(ErrorCode.InvalidParams, 'Prompt name is required.');
	}

	const skillManager = await resolveSkillManager(plugin);
	if (!skillManager) {
		throw new McpError(ErrorCode.InvalidRequest, 'Agent Skills are disabled.');
	}

	const doc = await skillManager.loadSkill(skillName);
	if (!doc) {
		throw new McpError(ErrorCode.InvalidParams, `Skill prompt not found: ${skillName}`);
	}

	const parts: string[] = [doc.body];
	if (doc.resources.length > 0) {
		parts.push(
			`[Bundled Resources in "${doc.meta.skillDirPath}"]\n${doc.resources.map((r) => `- ${r}`).join('\n')}`,
		);
	}
	const userInput = typeof args?.input === 'string' ? args.input.trim() : '';
	if (userInput) {
		parts.push(`[User Input]\n${userInput}`);
	}

	return {
		description: doc.meta.description,
		messages: [
			{
				role: 'user',
				content: {
					type: 'text',
					text: parts.join('\n\n'),
				},
			},
		],
	};
}

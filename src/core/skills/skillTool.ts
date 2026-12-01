/**
 * Agent Skills 온디맨드 로드 및 번들 리소스 읽기 내장 도구.
 * 두 도구 모두 순수 읽기 전용으로, isDangerousTool()에 걸리지 않아 Read/Edit 모드 모두 안전하게 동작합니다.
 */

import type { ToolDefinition } from '../../shared/types/llm.types';
import { withAbort } from '../../shared/utils/asyncUtils';
import type { SkillManager } from './skillManager';

/** toolServerMap 식별자 (webSearch의 '__web_search__'와 동일한 내장 도구 패턴) */
export const AGENT_SKILLS_SERVER_ID = '__agent_skills__';
export const LOAD_SKILL_TOOL_NAME = 'lumina_load_skill';
export const READ_SKILL_RESOURCE_TOOL_NAME = 'lumina_read_skill_resource';

/** Agent Skills 내장 도구 정의 목록 반환 */
export function getAgentSkillToolDefinitions(): ToolDefinition[] {
	return [
		{
			name: LOAD_SKILL_TOOL_NAME,
			description:
				'Load the full instructions (SKILL.md) and list of bundled resource files for an available Agent Skill. Call this when a skill matches the user task and is not already active in <active_skills>.',
			inputSchema: {
				type: 'object',
				properties: {
					name: {
						type: 'string',
						description: 'Exact skill name from <available_skills>.',
					},
				},
				required: ['name'],
			},
		},
		{
			name: READ_SKILL_RESOURCE_TOOL_NAME,
			description:
				'Read a bundled text resource file (e.g., references/guide.md) inside an active Agent Skill folder.',
			inputSchema: {
				type: 'object',
				properties: {
					name: {
						type: 'string',
						description: 'Exact skill name.',
					},
					path: {
						type: 'string',
						description: 'Relative path inside the skill folder (from bundled resources list).',
					},
				},
				required: ['name', 'path'],
			},
		},
	];
}

/** Agent Skills 내장 도구 실행기 */
export async function executeAgentSkillTool(
	toolName: string,
	args: Record<string, unknown>,
	skillManager: SkillManager | null,
	signal?: AbortSignal,
): Promise<string> {
	if (signal?.aborted) {
		await withAbort(Promise.resolve(), signal);
	}

	if (!skillManager) {
		throw new Error('Agent Skills manager is not initialized or disabled.');
	}

	if (toolName === LOAD_SKILL_TOOL_NAME) {
		const name = typeof args.name === 'string' ? args.name.trim() : '';
		if (!name) {
			throw new Error('Missing required argument: "name".');
		}

		const doc = await skillManager.loadSkill(name);
		if (!doc) {
			const available = await skillManager.getActiveSkills();
			const availableNames = available.map((s) => s.name).join(', ');
			throw new Error(
				availableNames
					? `Skill "${name}" not found. Available skills: ${availableNames}`
					: `Skill "${name}" not found. No active skills are currently available.`,
			);
		}

		const resourcesSection =
			doc.resources.length > 0
				? `\n\n[Bundled Resources in "${doc.meta.skillDirPath}"]\n${doc.resources.map((r) => `- ${r}`).join('\n')}`
				: '';

		return `[Skill Loaded: ${doc.meta.name}]\nSource: ${doc.meta.skillFilePath}\n\n${doc.body}${resourcesSection}`;
	}

	if (toolName === READ_SKILL_RESOURCE_TOOL_NAME) {
		const name = typeof args.name === 'string' ? args.name.trim() : '';
		const path = typeof args.path === 'string' ? args.path.trim() : '';
		if (!name) throw new Error('Missing required argument: "name".');
		if (!path) throw new Error('Missing required argument: "path".');

		const content = await skillManager.readSkillResource(name, path);
		return `[Skill Resource: ${name}/${path}]\n\n${content}`;
	}

	throw new Error(`Unknown Agent Skill tool: "${toolName}".`);
}

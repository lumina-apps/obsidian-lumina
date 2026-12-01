/**
 * Agent Skills 프롬프트 조립 및 시스템 메시지 주입 헬퍼.
 * 프롬프트 캐시 적중률 유지를 위해 이름순 결정적 정렬과 <context>/[이전 대화 요약] 직전 삽입을 보장합니다.
 */

import type { ChatMessage } from '../../shared/types/llm.types';
import type { SkillDocument, SkillMetadata } from '../../shared/types/skill.types';

/** 카탈로그에 포함할 최대 스킬 수 */
export const MAX_CATALOG_SKILLS = 50;
/** 직접 지정(`<active_skills>`) 본문 총합 최대 글자 수 */
export const MAX_EXPLICIT_SKILL_CHARS = 40_000;

/** XML 속성/텍스트 이스케이프 */
function escapeXml(value: string): string {
	return value
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;');
}

/**
 * 자동 탐색용 경량 스킬 카탈로그(`<available_skills>`) 프롬프트 블록을 생성합니다.
 */
export function buildAvailableSkillsPrompt(skills: readonly SkillMetadata[]): string {
	if (skills.length === 0) return '';

	const sorted = [...skills]
		.sort((a, b) => a.name.localeCompare(b.name))
		.slice(0, MAX_CATALOG_SKILLS);

	const entries = sorted
		.map(
			(s) =>
				`  <skill>\n` +
				`    <name>${escapeXml(s.name)}</name>\n` +
				`    <description>${escapeXml(s.description)}</description>\n` +
				`  </skill>`,
		)
		.join('\n');

	return [
		'<available_skills>',
		entries,
		'</available_skills>',
		'[Agent Skills Instruction]',
		'If a user request matches one of the available skills above (and it is not already loaded in <active_skills>), call `lumina_load_skill` with the skill `name` to read its full instructions before proceeding. When a loaded skill references bundled files (e.g., `references/...`), use `lumina_read_skill_resource` to inspect them as needed.',
	].join('\n');
}

/**
 * 사용자가 `/`로 직접 지정한 스킬의 전체 본문을 `<active_skills>` 블록으로 조립합니다.
 */
export function buildExplicitSkillsPrompt(docs: readonly SkillDocument[]): string {
	if (docs.length === 0) return '';

	const sorted = [...docs].sort((a, b) => a.meta.name.localeCompare(b.meta.name));
	const blocks: string[] = [];
	let totalChars = 0;

	for (const doc of sorted) {
		const resourcesText =
			doc.resources.length > 0
				? `\n<bundled_resources>\n${doc.resources.map((r) => `- ${r}`).join('\n')}\n</bundled_resources>`
				: '';
		let body = doc.body.trim();
		const remainingBudget = MAX_EXPLICIT_SKILL_CHARS - totalChars;
		if (remainingBudget <= 0) break;

		if (body.length > remainingBudget) {
			body = `${body.slice(0, Math.max(0, remainingBudget - 30))}\n\n... (skill body truncated)`;
		}

		const section =
			`<skill name="${escapeXml(doc.meta.name)}" path="${escapeXml(doc.meta.skillFilePath)}">\n` +
			`${body}${resourcesText}\n` +
			`</skill>`;
		blocks.push(section);
		totalChars += section.length;
	}

	if (blocks.length === 0) return '';

	return [
		'<active_skills>',
		'The user explicitly activated the following skill(s) for this turn. Follow their instructions carefully.',
		...blocks,
		'</active_skills>',
	].join('\n\n');
}

/**
 * 조립된 스킬 프롬프트 블록을 system 메시지의 동적 섹션(`<context>` / `[이전 대화 요약]`) 직전에 삽입합니다.
 */
export function injectSkillsIntoSystemMessages(
	llmMessages: ChatMessage[],
	skillsBlock: string,
): ChatMessage[] {
	const trimmedBlock = skillsBlock.trim();
	if (!trimmedBlock) return llmMessages;

	if (llmMessages.length === 0 || llmMessages[0].role !== 'system') {
		return [{ role: 'system', content: trimmedBlock }, ...llmMessages];
	}

	const systemContent =
		typeof llmMessages[0].content === 'string'
			? llmMessages[0].content
			: JSON.stringify(llmMessages[0].content);

	const contextIdx = systemContent.indexOf('<context>\n');
	const summaryIdx = systemContent.indexOf('[이전 대화 요약]\n');
	const candidates = [contextIdx, summaryIdx].filter((idx) => idx >= 0);

	let nextSystemContent: string;
	if (candidates.length === 0) {
		nextSystemContent = systemContent
			? `${systemContent.replace(/\n+$/, '')}\n\n${trimmedBlock}`
			: trimmedBlock;
	} else {
		const insertIdx = Math.min(...candidates);
		const before = systemContent.slice(0, insertIdx).replace(/\n+$/, '');
		const after = systemContent.slice(insertIdx);
		nextSystemContent = before
			? `${before}\n\n${trimmedBlock}\n\n${after}`
			: `${trimmedBlock}\n\n${after}`;
	}

	const updated = [...llmMessages];
	updated[0] = { ...updated[0], content: nextSystemContent };
	return updated;
}

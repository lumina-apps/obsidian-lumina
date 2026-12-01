import { describe, it, expect } from 'vitest';
import type { ChatMessage } from '../../shared/types/llm.types';
import type { SkillDocument, SkillMetadata } from '../../shared/types/skill.types';
import {
	buildAvailableSkillsPrompt,
	buildExplicitSkillsPrompt,
	injectSkillsIntoSystemMessages,
} from './skillPromptBuilder';

const makeSkill = (name: string, description: string): SkillMetadata => ({
	name,
	description,
	skillFilePath: `Lumina/Skills/${name}/SKILL.md`,
	skillDirPath: `Lumina/Skills/${name}`,
	sourceRootPath: 'Lumina/Skills',
	isHiddenPath: false,
	warnings: [],
});

describe('skillPromptBuilder', () => {
	it('빈 스킬 목록이면 빈 문자열을 반환한다', () => {
		expect(buildAvailableSkillsPrompt([])).toBe('');
		expect(buildExplicitSkillsPrompt([])).toBe('');
	});

	it('카탈로그 프롬프트를 이름순으로 결정적 정렬하고 XML 이스케이프한다', () => {
		const prompt = buildAvailableSkillsPrompt([
			makeSkill('zeta', 'Last & <special>'),
			makeSkill('alpha', 'First skill'),
		]);

		const alphaIdx = prompt.indexOf('<name>alpha</name>');
		const zetaIdx = prompt.indexOf('<name>zeta</name>');
		expect(alphaIdx).toBeGreaterThan(-1);
		expect(zetaIdx).toBeGreaterThan(alphaIdx);
		expect(prompt).toContain('Last &amp; &lt;special&gt;');
		expect(prompt).toContain('lumina_load_skill');
	});

	it('직접 지정 스킬 프롬프트에 본문과 번들 리소스를 포함한다', () => {
		const doc: SkillDocument = {
			meta: makeSkill('meeting', 'Meeting notes'),
			body: '## Steps\n1. Summarize',
			resources: ['references/template.md'],
		};
		const prompt = buildExplicitSkillsPrompt([doc]);
		expect(prompt).toContain('<active_skills>');
		expect(prompt).toContain('<skill name="meeting"');
		expect(prompt).toContain('## Steps');
		expect(prompt).toContain('- references/template.md');
	});

	it('프롬프트 캐시 유지를 위해 <context> 및 [이전 대화 요약] 직전에 스킬 블록을 삽입한다', () => {
		const baseMessages: ChatMessage[] = [
			{
				role: 'system',
				content: 'Base system prompt\n\n<context>\nNote body\n</context>',
			},
			{ role: 'user', content: 'Hello' },
		];

		const injected = injectSkillsIntoSystemMessages(
			baseMessages,
			'<available_skills>...</available_skills>',
		);
		const sys = injected[0].content as string;
		expect(sys.indexOf('<available_skills>')).toBeGreaterThan(sys.indexOf('Base system prompt'));
		expect(sys.indexOf('<available_skills>')).toBeLessThan(sys.indexOf('<context>'));
		// 원본 불변성 유지
		expect(baseMessages[0].content).not.toContain('<available_skills>');
	});
});

import { describe, it, expect } from 'vitest';
import {
	MAX_SKILL_DESCRIPTION_LENGTH,
	parseSkillMarkdown,
} from './skillParser';

describe('skillParser - parseSkillMarkdown', () => {
	it('표준 Agent Skills SKILL.md frontmatter와 본문을 정확히 파싱한다', () => {
		const raw = [
			'---',
			'name: meeting-notes',
			'description: "Summarize meeting transcripts into structured action items."',
			'license: MIT',
			'compatibility: obsidian-lumina',
			'allowed-tools: read_note search_notes',
			'metadata:',
			'  author: haein',
			'  version: "1.0"',
			'---',
			'',
			'# Meeting Notes',
			'',
			'Extract decisions and action items.',
		].join('\n');

		const result = parseSkillMarkdown(
			raw,
			'Lumina/Skills/meeting-notes/SKILL.md',
			'Lumina/Skills',
		);

		expect('error' in result).toBe(false);
		if ('error' in result) return;

		expect(result.meta.name).toBe('meeting-notes');
		expect(result.meta.description).toBe(
			'Summarize meeting transcripts into structured action items.',
		);
		expect(result.meta.license).toBe('MIT');
		expect(result.meta.compatibility).toBe('obsidian-lumina');
		expect(result.meta.allowedTools).toEqual(['read_note', 'search_notes']);
		expect(result.meta.metadata).toEqual({ author: 'haein', version: '1.0' });
		expect(result.meta.skillDirPath).toBe('Lumina/Skills/meeting-notes');
		expect(result.meta.isHiddenPath).toBe(false);
		expect(result.meta.warnings).toEqual([]);
		expect(result.body).toContain('# Meeting Notes');
	});

	it('다중행 블록 스칼라(>, |)와 배열 형식 allowed-tools를 파싱한다', () => {
		const raw = [
			'---',
			'name: paper-review',
			'description: >',
			'  Analyze academic PDFs',
			'  and produce concise notes.',
			'allowed-tools:',
			'  - read_note',
			'  - create_note',
			'---',
			'Body text here.',
		].join('\n');

		const result = parseSkillMarkdown(
			raw,
			'.agents/skills/paper-review/SKILL.md',
			'.agents/skills',
		);

		expect('error' in result).toBe(false);
		if ('error' in result) return;

		expect(result.meta.description).toBe('Analyze academic PDFs and produce concise notes.');
		expect(result.meta.allowedTools).toEqual(['read_note', 'create_note']);
		expect(result.meta.isHiddenPath).toBe(true);
	});

	it('name/description 누락 시 폴더명/본문으로 폴백하고 경고를 기록한다', () => {
		const raw = '# Weekly Digest\n\nCompile weekly highlights from daily notes.';
		const result = parseSkillMarkdown(
			raw,
			'Lumina/Skills/Weekly Digest/SKILL.md',
			'Lumina/Skills',
		);

		expect('error' in result).toBe(false);
		if ('error' in result) return;

		expect(result.meta.name).toBe('Weekly Digest');
		expect(result.meta.description).toBe('Weekly Digest');
		expect(result.meta.warnings.map((w) => w.code)).toEqual([
			'missing_name',
			'invalid_name_format',
			'missing_description',
		]);
	});

	it('설명이 1024자를 초과하면 자르고 description_too_long 경고를 추가한다', () => {
		const longDesc = 'a'.repeat(1200);
		const raw = `---\nname: long-desc\ndescription: ${longDesc}\n---\nBody`;
		const result = parseSkillMarkdown(
			raw,
			'Lumina/Skills/long-desc/SKILL.md',
			'Lumina/Skills',
		);

		expect('error' in result).toBe(false);
		if ('error' in result) return;

		expect(result.meta.description.length).toBe(MAX_SKILL_DESCRIPTION_LENGTH);
		expect(result.meta.warnings.some((w) => w.code === 'description_too_long')).toBe(true);
	});
});

import { describe, it, expect } from 'vitest';
import {
	DEFAULT_SKILL_ROOT_PATH,
	getEffectiveSkillExcludedPaths,
	isHiddenVaultPath,
	normalizeSkillRootPath,
	resolveAgentSkillsPreferences,
} from './skillSettings';

describe('skillSettings', () => {
	describe('normalizeSkillRootPath', () => {
		it('일반 상대 경로와 백슬래시를 정규화한다', () => {
			expect(normalizeSkillRootPath('Lumina/Skills')).toBe('Lumina/Skills');
			expect(normalizeSkillRootPath('  /Lumina\\Skills/  ')).toBe('Lumina/Skills');
		});

		it('숨김 폴더(.lumina/skills, .agents/skills)를 허용한다', () => {
			expect(normalizeSkillRootPath('.lumina/skills')).toBe('.lumina/skills');
			expect(normalizeSkillRootPath('/.agents/skills/')).toBe('.agents/skills');
		});

		it('볼트 루트, 상위 이동(..), 절대경로, 금지 문자를 차단한다', () => {
			expect(normalizeSkillRootPath('')).toBe('');
			expect(normalizeSkillRootPath('   ')).toBe('');
			expect(normalizeSkillRootPath('/')).toBe('');
			expect(normalizeSkillRootPath('.')).toBe('');
			expect(normalizeSkillRootPath('../outside')).toBe('');
			expect(normalizeSkillRootPath('Lumina/../Secrets')).toBe('');
			expect(normalizeSkillRootPath('C:\\Skills')).toBe('');
			expect(normalizeSkillRootPath('Lumina/Skills*')).toBe('');
		});
	});

	describe('isHiddenVaultPath', () => {
		it('점(.)으로 시작하는 세그먼트가 있으면 true를 반환한다', () => {
			expect(isHiddenVaultPath('.lumina/skills/foo/SKILL.md')).toBe(true);
			expect(isHiddenVaultPath('Lumina/.hidden/SKILL.md')).toBe(true);
			expect(isHiddenVaultPath('Lumina/Skills/foo/SKILL.md')).toBe(false);
		});
	});

	describe('resolveAgentSkillsPreferences', () => {
		it('미정의 입력 시 기본값을 반환한다', () => {
			expect(resolveAgentSkillsPreferences(undefined)).toEqual({
				enabled: false,
				paths: [DEFAULT_SKILL_ROOT_PATH],
				disabledSkills: [],
			});
		});

		it('경로를 정규화하고 중복 제거하며 모두 무효하면 기본 경로로 폴백한다', () => {
			const resolved = resolveAgentSkillsPreferences({
				enabled: true,
				paths: ['  Lumina/Skills/ ', '.lumina/skills', 'Lumina/Skills', '../bad', '/'],
				disabledSkills: [' alpha ', 'alpha', ''],
			});
			expect(resolved).toEqual({
				enabled: true,
				paths: ['Lumina/Skills', '.lumina/skills'],
				disabledSkills: ['alpha'],
			});

			const fallback = resolveAgentSkillsPreferences({
				enabled: true,
				paths: ['/', '..', ''],
			});
			expect(fallback.paths).toEqual([DEFAULT_SKILL_ROOT_PATH]);
		});
	});

	describe('getEffectiveSkillExcludedPaths', () => {
		it('비활성 상태에서는 빈 배열을 반환한다', () => {
			expect(getEffectiveSkillExcludedPaths(undefined)).toEqual([]);
			expect(
				getEffectiveSkillExcludedPaths({
					enabled: false,
					paths: ['Lumina/Skills', 'Custom/Skills'],
				}),
			).toEqual([]);
		});

		it('활성 상태에서는 유효한 스킬 경로 목록을 반환한다', () => {
			expect(
				getEffectiveSkillExcludedPaths({
					enabled: true,
					paths: ['Lumina/Skills', '.lumina/skills', 'My/Skills'],
				}),
			).toEqual(['Lumina/Skills', '.lumina/skills', 'My/Skills']);
		});
	});
});

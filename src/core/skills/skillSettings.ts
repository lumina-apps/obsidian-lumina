/**
 * Agent Skills 설정 정규화 및 RAG 제외 경로 계산 헬퍼.
 */

import { normalizePath } from 'obsidian';
import type { AgentSkillsPreferences } from '../../shared/types/skill.types';

/** 기본 스킬 루트 폴더 경로 */
export const DEFAULT_SKILL_ROOT_PATH = 'Lumina/Skills';

/** 기본 Agent Skills 설정 (Opt-In: 비활성 상태) */
export const DEFAULT_AGENT_SKILLS_PREFERENCES: AgentSkillsPreferences = {
	enabled: false,
	paths: [DEFAULT_SKILL_ROOT_PATH],
	disabledSkills: [],
};

/** 파일시스템 금지 문자 및 제어문자 패턴 */
const UNSAFE_PATH_CHARS_REGEX = /[:*?"<>|\r\n\t\p{Cc}]/u;

/**
 * 경로에 점(.)으로 시작하는 숨김 폴더/파일 세그먼트가 포함되어 있는지 확인합니다.
 */
export function isHiddenVaultPath(vaultPath: string): boolean {
	const segments = vaultPath.split('/').filter(Boolean);
	return segments.some((seg) => seg.startsWith('.'));
}

/**
 * 사용자 입력 스킬 루트 경로를 볼트 상대 경로로 안전하게 정규화합니다.
 * - 빈 문자열, 볼트 루트('.', '/'), 상위 경로 이동('..'), 금지 문자는 빈 문자열('')을 반환해 차단합니다.
 * - '.lumina/skills', '.agents/skills' 등 숨김 폴더 세그먼트는 허용합니다.
 */
export function normalizeSkillRootPath(raw: string): string {
	if (typeof raw !== 'string') return '';
	const trimmed = raw.trim().replace(/\\/g, '/');
	if (!trimmed) return '';
	if (UNSAFE_PATH_CHARS_REGEX.test(trimmed)) return '';
	// 드라이브 문자 또는 선행/후행 슬래시만 있는 경우 차단
	if (/^[a-zA-Z]:/.test(trimmed)) return '';

	const stripped = trimmed.replace(/^\/+|\/+$/g, '');
	if (!stripped || stripped === '.') return '';

	const rawSegments = stripped.split('/');
	if (rawSegments.some((seg) => seg === '' || seg === '.' || seg === '..')) {
		return '';
	}

	const normalized = normalizePath(stripped);
	if (!normalized || normalized === '.' || normalized === '/') {
		return '';
	}
	return normalized;
}

/**
 * 저장된 Agent Skills 설정을 기본값과 병합·정규화해 반환합니다.
 * 경로 목록이 비어 있으면 기본 경로('Lumina/Skills')로 폴백합니다.
 */
export function resolveAgentSkillsPreferences(
	raw?: Partial<AgentSkillsPreferences> | null,
): AgentSkillsPreferences {
	const enabled = Boolean(raw?.enabled);

	const dedupedPaths: string[] = [];
	const seenPaths = new Set<string>();
	if (Array.isArray(raw?.paths)) {
		for (const item of raw.paths) {
			if (typeof item !== 'string') continue;
			const norm = normalizeSkillRootPath(item);
			if (!norm || seenPaths.has(norm)) continue;
			seenPaths.add(norm);
			dedupedPaths.push(norm);
		}
	}

	if (dedupedPaths.length === 0) {
		dedupedPaths.push(DEFAULT_SKILL_ROOT_PATH);
	}

	const dedupedDisabled: string[] = [];
	const seenDisabled = new Set<string>();
	if (Array.isArray(raw?.disabledSkills)) {
		for (const name of raw.disabledSkills) {
			if (typeof name !== 'string') continue;
			const trimmed = name.trim();
			if (!trimmed || seenDisabled.has(trimmed)) continue;
			seenDisabled.add(trimmed);
			dedupedDisabled.push(trimmed);
		}
	}

	return {
		enabled,
		paths: dedupedPaths,
		disabledSkills: dedupedDisabled,
	};
}

/**
 * RAG 인덱서에서 제외해야 할 유효 스킬 폴더 목록을 반환합니다.
 * - Agent Skills 기능이 비활성화되어 있으면 빈 배열([])을 반환해 기존 RAG 동작에 영향을 주지 않습니다.
 * - 볼트 루트('', '.', '/')가 포함되는 사고를 원천 차단합니다.
 */
export function getEffectiveSkillExcludedPaths(
	raw?: Partial<AgentSkillsPreferences> | null,
): string[] {
	if (!raw?.enabled) return [];
	const resolved = resolveAgentSkillsPreferences(raw);
	return resolved.paths.filter((p) => p.length > 0 && p !== '.' && p !== '/');
}

/**
 * captureFrontmatterUtils.ts
 *
 * Source-to-Note 검수 화면의 YAML 프론트매터 직렬화 및 파싱 유틸리티.
 */

import { parseYaml, stringifyYaml } from 'obsidian';

/** 프론트매터 파싱 결과 */
export type FrontmatterParseResult =
	| { ok: true; frontmatter: Record<string, unknown>; normalizedSnapshot: string }
	| { ok: false };

/**
 * 프론트매터 객체가 비어 있거나 Obsidian `stringifyYaml`이 `"{}"`를 반환할 때 빈 문자열로 정규화합니다.
 */
export function serializeFrontmatter(fm: Record<string, unknown> | undefined): string {
	if (!fm || !Object.values(fm).some((v) => v !== undefined)) {
		return '';
	}
	const serialized = stringifyYaml(fm).trimEnd();
	return serialized === '{}' ? '' : serialized;
}

/**
 * 편집기에서 입력된 YAML 문자열을 파싱해 객체와 정규화 스냅샷을 반환합니다.
 */
export function parseFrontmatterYaml(raw: string): FrontmatterParseResult {
	if (!raw.trim()) {
		return { ok: true, frontmatter: {}, normalizedSnapshot: '' };
	}
	try {
		const parsed: unknown = parseYaml(raw);
		if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
			return { ok: false };
		}
		const frontmatter = parsed as Record<string, unknown>;
		return {
			ok: true,
			frontmatter,
			normalizedSnapshot: serializeFrontmatter(frontmatter),
		};
	} catch {
		return { ok: false };
	}
}

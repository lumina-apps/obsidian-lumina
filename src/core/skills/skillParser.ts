/**
 * Agent Skills (SKILL.md) YAML frontmatter 및 마크다운 본문 파서.
 * 테스트 환경(vitest) 호환성과 제로 의존성을 위해 순수 TypeScript로 구현합니다.
 */

import type { SkillMetadata, SkillValidationWarning } from '../../shared/types/skill.types';
import { isHiddenVaultPath } from './skillSettings';

/** Agent Skills 표준 description 최대 길이 */
export const MAX_SKILL_DESCRIPTION_LENGTH = 1024;
/** Agent Skills 표준 name 최대 길이 */
export const MAX_SKILL_NAME_LENGTH = 64;
/** 표준 소문자 kebab-case 패턴 */
const KEBAB_NAME_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

interface ParsedFrontmatter {
	fields: Record<string, string | string[] | Record<string, string>>;
	body: string;
	hasFrontmatter: boolean;
}

/** 따옴표로 감싼 YAML 스칼라 값 언래핑 */
function unquoteScalar(raw: string): string {
	const trimmed = raw.trim();
	if (trimmed.length >= 2) {
		if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
			return trimmed
				.slice(1, -1)
				.replace(/\\"/g, '"')
				.replace(/\\n/g, '\n')
				.replace(/\\\\/g, '\\');
		}
		if (trimmed.startsWith("'") && trimmed.endsWith("'")) {
			return trimmed.slice(1, -1).replace(/''/g, "'");
		}
	}
	return trimmed;
}

/** 인라인 YAML 배열(`[a, b, c]`) 파싱 */
function parseInlineArray(raw: string): string[] {
	const inner = raw.slice(1, -1).trim();
	if (!inner) return [];
	return inner
		.split(',')
		.map((item) => unquoteScalar(item))
		.filter((item) => item.length > 0);
}

/** 선행 frontmatter(`--- ... ---`)와 본문 분리 및 경량 YAML 파싱 */
function extractFrontmatter(rawContent: string): ParsedFrontmatter {
	const normalized = rawContent.replace(/\r\n/g, '\n');
	if (!normalized.startsWith('---\n') && normalized !== '---') {
		return { fields: {}, body: normalized.trim(), hasFrontmatter: false };
	}

	const lines = normalized.split('\n');
	let closeIdx = -1;
	for (let i = 1; i < lines.length; i++) {
		if (lines[i].trim() === '---') {
			closeIdx = i;
			break;
		}
	}

	if (closeIdx === -1) {
		return { fields: {}, body: normalized.trim(), hasFrontmatter: false };
	}

	const fmLines = lines.slice(1, closeIdx);
	const body = lines.slice(closeIdx + 1).join('\n').trim();
	const fields: Record<string, string | string[] | Record<string, string>> = {};

	let i = 0;
	while (i < fmLines.length) {
		const line = fmLines[i];
		const trimmed = line.trim();
		if (!trimmed || trimmed.startsWith('#')) {
			i++;
			continue;
		}

		const topMatch = line.match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
		if (!topMatch) {
			i++;
			continue;
		}

		const key = topMatch[1].trim();
		const rest = topMatch[2].trim();

		// 블록 스칼라 (`|` 또는 `>`)
		if (rest === '|' || rest === '|-' || rest === '>' || rest === '>-') {
			const isFolded = rest.startsWith('>');
			const blockLines: string[] = [];
			i++;
			while (i < fmLines.length) {
				const nextLine = fmLines[i];
				if (/^\s+/.test(nextLine) || nextLine.trim() === '') {
					blockLines.push(nextLine.replace(/^\s{2,}/, '').trimEnd());
					i++;
				} else {
					break;
				}
			}
			const joined = isFolded
				? blockLines.map((l) => l.trim()).filter(Boolean).join(' ')
				: blockLines.join('\n').trim();
			fields[key] = joined;
			continue;
		}

		// 인라인 배열 (`[a, b]`)
		if (rest.startsWith('[') && rest.endsWith(']')) {
			fields[key] = parseInlineArray(rest);
			i++;
			continue;
		}

		// 값이 비어 있는 경우 하위 블록(리스트 또는 1단계 맵) 파싱
		if (rest === '') {
			const listItems: string[] = [];
			const mapItems: Record<string, string> = {};
			let detectedMode: 'list' | 'map' | null = null;
			i++;
			while (i < fmLines.length) {
				const subLine = fmLines[i];
				if (subLine.trim() === '' || subLine.trim().startsWith('#')) {
					i++;
					continue;
				}
				if (!/^\s+/.test(subLine)) {
					break;
				}
				const subTrimmed = subLine.trim();
				if (subTrimmed.startsWith('- ')) {
					detectedMode = 'list';
					listItems.push(unquoteScalar(subTrimmed.slice(2)));
				} else {
					const mapMatch = subTrimmed.match(/^([A-Za-z0-9_.-]+)\s*:\s*(.*)$/);
					if (mapMatch) {
						detectedMode = 'map';
						mapItems[mapMatch[1].trim()] = unquoteScalar(mapMatch[2]);
					}
				}
				i++;
			}
			if (detectedMode === 'list') {
				fields[key] = listItems.filter(Boolean);
			} else if (detectedMode === 'map') {
				fields[key] = mapItems;
			} else {
				fields[key] = '';
			}
			continue;
		}

		fields[key] = unquoteScalar(rest);
		i++;
	}

	return { fields, body, hasFrontmatter: true };
}

/** 본문에서 description 폴백용 첫 의미 있는 줄 추출 */
function extractBodyFallbackDescription(body: string): string {
	const lines = body.split('\n');
	for (const line of lines) {
		const cleaned = line.replace(/^#+\s*/, '').trim();
		if (cleaned) {
			return cleaned.length > 160 ? `${cleaned.slice(0, 159)}…` : cleaned;
		}
	}
	return '';
}

/** `allowed-tools` 필드 파싱 (공백 구분 문자열 또는 문자열 배열 지원) */
function parseAllowedTools(raw: string | string[] | Record<string, string> | undefined): string[] | undefined {
	if (!raw) return undefined;
	if (Array.isArray(raw)) {
		const cleaned = raw.map((item) => item.trim()).filter(Boolean);
		return cleaned.length > 0 ? cleaned : undefined;
	}
	if (typeof raw === 'string') {
		const cleaned = raw
			.split(/[\s,]+/)
			.map((item) => item.trim())
			.filter(Boolean);
		return cleaned.length > 0 ? cleaned : undefined;
	}
	return undefined;
}

/**
 * SKILL.md 원문 텍스트를 파싱해 메타데이터와 본문을 반환합니다.
 * name/description 누락 등 스펙 경고가 있어도 호환성을 위해 폴백 처리하되,
 * 본문과 이름·설명이 모두 비어 유효하지 않은 파일은 error를 반환합니다.
 */
export function parseSkillMarkdown(
	rawContent: string,
	skillFilePath: string,
	sourceRootPath: string,
): { meta: SkillMetadata; body: string } | { error: string } {
	const { fields, body } = extractFrontmatter(rawContent);
	const warnings: SkillValidationWarning[] = [];

	const lastSlash = skillFilePath.lastIndexOf('/');
	const skillDirPath = lastSlash >= 0 ? skillFilePath.slice(0, lastSlash) : '';
	const parentDirName = skillDirPath.split('/').pop() ?? '';

	const rawName = typeof fields.name === 'string' ? fields.name.trim() : '';
	let name = rawName;
	if (!name) {
		name = parentDirName.trim();
		if (!name) {
			return { error: 'Missing skill name and parent folder name.' };
		}
		warnings.push({
			code: 'missing_name',
			message: 'Frontmatter "name" is missing; using folder name as fallback.',
		});
	}

	if (name.length > MAX_SKILL_NAME_LENGTH || !KEBAB_NAME_REGEX.test(name)) {
		warnings.push({
			code: 'invalid_name_format',
			message: `Skill name "${name}" does not match lowercase kebab-case (1-${MAX_SKILL_NAME_LENGTH} chars).`,
		});
	}

	const rawDesc = typeof fields.description === 'string' ? fields.description.trim() : '';
	let description = rawDesc;
	if (!description) {
		const fallback = extractBodyFallbackDescription(body);
		if (!fallback && !rawName) {
			return { error: 'Skill file has neither frontmatter metadata nor body content.' };
		}
		description = fallback || name;
		warnings.push({
			code: 'missing_description',
			message: 'Frontmatter "description" is missing; using fallback summary.',
		});
	}

	if (description.length > MAX_SKILL_DESCRIPTION_LENGTH) {
		description = description.slice(0, MAX_SKILL_DESCRIPTION_LENGTH);
		warnings.push({
			code: 'description_too_long',
			message: `Description exceeded ${MAX_SKILL_DESCRIPTION_LENGTH} characters and was truncated.`,
		});
	}

	const license = typeof fields.license === 'string' && fields.license.trim()
		? fields.license.trim()
		: undefined;
	const compatibility = typeof fields.compatibility === 'string' && fields.compatibility.trim()
		? fields.compatibility.trim()
		: undefined;
	const allowedTools = parseAllowedTools(fields['allowed-tools'] ?? fields.allowedTools);
	const metadata = fields.metadata && typeof fields.metadata === 'object' && !Array.isArray(fields.metadata)
		? fields.metadata
		: undefined;

	return {
		meta: {
			name,
			description,
			skillFilePath,
			skillDirPath,
			sourceRootPath,
			isHiddenPath: isHiddenVaultPath(skillFilePath),
			...(license ? { license } : {}),
			...(compatibility ? { compatibility } : {}),
			...(allowedTools ? { allowedTools } : {}),
			...(metadata ? { metadata } : {}),
			warnings,
		},
		body,
	};
}

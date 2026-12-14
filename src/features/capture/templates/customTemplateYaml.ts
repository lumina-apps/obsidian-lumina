/**
 * customTemplateYaml.ts
 *
 * 커스텀 템플릿 YAML 프론트매터의 토큰 쿼팅, 파싱, 변수 치환,
 * 기본 프론트매터와의 병합 및 제어 키(`lumina_folder`, `lumina_filename`) 추출을 담당합니다.
 */

import { parseYaml, type App } from 'obsidian';
import { isSensitiveConfigPath } from '../../../shared/utils/exclusions';
import { sanitizeFilePath } from '../../../shared/utils/fileUtils';
import {
	FRONTMATTER_BLOCK_RE,
	renderCustomTemplateVariables,
	type CustomTemplateVars,
} from './customTemplateVars';

const PURE_TEMPLATE_VAR_RE =
	/^\s*\{\{\s*(title|source|author|date|time|published|duration|pages|type|thumbnail|content|summary|timeline|quotes|tags|links)\s*\}\}\s*$/i;
const PURE_SOURCE_VAR_RE = /^\s*\{\{\s*source\s*\}\}\s*$/i;
const FORBIDDEN_FRONTMATTER_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function quoteYamlScalar(value: string): string {
	return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

function quoteInlineArrayTokens(rawArray: string): string {
	const inner = rawArray.slice(1, -1);
	const items: string[] = [];
	let cur = '';
	let quote: string | null = null;

	for (let i = 0; i < inner.length; i++) {
		const ch = inner[i];
		if (quote) {
			cur += ch;
			if (ch === quote && inner[i - 1] !== '\\') {
				quote = null;
			}
		} else if (ch === '"' || ch === "'") {
			quote = ch;
			cur += ch;
		} else if (ch === ',') {
			items.push(cur);
			cur = '';
		} else {
			cur += ch;
		}
	}
	items.push(cur);

	const normalized = items.map((item) => {
		const trimmed = item.trim();
		if (
			trimmed &&
			!trimmed.startsWith('"') &&
			!trimmed.startsWith("'") &&
			/\{\{[\s\S]*?\}\}/.test(trimmed)
		) {
			return quoteYamlScalar(trimmed);
		}
		return trimmed;
	});

	return `[${normalized.join(', ')}]`;
}

/**
 * 따옴표 없는 `{{변수}}` 토큰이 YAML flow mapping(`{...}`)으로 오인되어 파싱 실패하는 것을 방지합니다.
 */
function quoteUnquotedTemplateTokensInYaml(rawYaml: string): string {
	const lines = rawYaml.replace(/\r\n/g, '\n').split('\n');
	return lines
		.map((line) => {
			if (!line.trim() || /^\s*#/.test(line)) {
				return line;
			}
			const kvMatch = line.match(/^(\s*[A-Za-z0-9_.-]+\s*:\s*)(.+)$/);
			if (kvMatch) {
				const [, prefix, rest] = kvMatch;
				const trimmed = rest.trim();
				if (trimmed.startsWith('"') || trimmed.startsWith("'")) {
					return line;
				}
				if (trimmed.startsWith('[') && trimmed.endsWith(']') && trimmed.includes('{{')) {
					return `${prefix}${quoteInlineArrayTokens(trimmed)}`;
				}
				if (trimmed.startsWith('{{')) {
					return `${prefix}${quoteYamlScalar(trimmed)}`;
				}
				return line;
			}
			const listMatch = line.match(/^(\s*-\s+)(.+)$/);
			if (listMatch) {
				const [, prefix, rest] = listMatch;
				const trimmed = rest.trim();
				if (trimmed.startsWith('"') || trimmed.startsWith("'")) {
					return line;
				}
				if (trimmed.startsWith('[') && trimmed.endsWith(']') && trimmed.includes('{{')) {
					return `${prefix}${quoteInlineArrayTokens(trimmed)}`;
				}
				if (trimmed.startsWith('{{')) {
					return `${prefix}${quoteYamlScalar(trimmed)}`;
				}
			}
			return line;
		})
		.join('\n');
}

function substituteVarsInYamlValue(
	value: unknown,
	vars: Partial<CustomTemplateVars>,
): unknown {
	if (typeof value === 'string') {
		if (
			PURE_SOURCE_VAR_RE.test(value) &&
			Array.isArray(vars.sourceList) &&
			vars.sourceList.length > 1
		) {
			return [...vars.sourceList];
		}
		return renderCustomTemplateVariables(value, vars);
	}
	if (Array.isArray(value)) {
		const next: unknown[] = [];
		for (const item of value) {
			if (
				typeof item === 'string' &&
				PURE_SOURCE_VAR_RE.test(item) &&
				Array.isArray(vars.sourceList) &&
				vars.sourceList.length > 1
			) {
				next.push(...vars.sourceList);
			} else if (typeof item === 'string' && PURE_TEMPLATE_VAR_RE.test(item)) {
				const replaced = renderCustomTemplateVariables(item, vars);
				if (!replaced) continue;
				next.push(replaced);
			} else {
				next.push(substituteVarsInYamlValue(item, vars));
			}
		}
		return next;
	}
	if (value && typeof value === 'object') {
		const next: Record<string, unknown> = {};
		for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
			if (FORBIDDEN_FRONTMATTER_KEYS.has(k)) continue;
			next[k] = substituteVarsInYamlValue(v, vars);
		}
		return next;
	}
	return value;
}

function normalizeTagList(raw: unknown): string[] {
	if (Array.isArray(raw)) {
		return raw
			.filter((item): item is string | number => typeof item === 'string' || typeof item === 'number')
			.map((item) => String(item).trim().replace(/^#/, ''))
			.filter(Boolean);
	}
	if (typeof raw === 'string') {
		return raw
			.split(/[\s,]+/)
			.map((token) => token.trim().replace(/^#/, ''))
			.filter(Boolean);
	}
	return [];
}

/**
 * 커스텀 템플릿 상단의 YAML 프론트매터를 추출·파싱하고 템플릿 변수를 안전하게 치환합니다.
 */
export function extractCustomTemplateFrontmatter(
	templateContent: string,
	vars: Partial<CustomTemplateVars>,
): Record<string, unknown> | null {
	const match = templateContent.match(FRONTMATTER_BLOCK_RE);
	if (!match) {
		return null;
	}
	const rawYaml = match[1];
	if (!rawYaml.trim()) {
		return null;
	}

	const sanitizedYaml = quoteUnquotedTemplateTokensInYaml(rawYaml);
	let parsed: unknown;
	try {
		parsed = parseYaml(sanitizedYaml);
	} catch {
		return null;
	}
	if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
		return null;
	}

	const substituted = substituteVarsInYamlValue(parsed, vars);
	if (!substituted || typeof substituted !== 'object' || Array.isArray(substituted)) {
		return null;
	}
	return substituted as Record<string, unknown>;
}

/**
 * 기본 캡처 프론트매터와 커스텀 템플릿 프론트매터를 병합합니다.
 * 태그는 중복 제거하여 합치고, source/title 등 필수 속성이 빈 값으로 덮어쓰이지 않도록 보호합니다.
 */
export function mergeCaptureFrontmatter(
	base: Record<string, unknown>,
	custom: Record<string, unknown> | null,
	options?: { mode?: 'merge' | 'template-only' },
): Record<string, unknown> {
	if (!custom) {
		return { ...base };
	}

	if (options?.mode === 'template-only') {
		const templateOnly: Record<string, unknown> = {};
		for (const [key, val] of Object.entries(custom)) {
			if (FORBIDDEN_FRONTMATTER_KEYS.has(key) || val === undefined || val === null) {
				continue;
			}
			if (key === 'tags') {
				const normalizedTags = normalizeTagList(val);
				if (normalizedTags.length > 0) {
					templateOnly.tags = Array.from(new Set(normalizedTags));
				}
				continue;
			}
			templateOnly[key] = val;
		}
		return templateOnly;
	}

	const merged: Record<string, unknown> = { ...base };
	const baseTags = normalizeTagList(base.tags);
	const customTags = normalizeTagList(custom.tags);
	const seenTags = new Set<string>();
	const mergedTags: string[] = [];
	for (const tag of [...baseTags, ...customTags]) {
		if (!seenTags.has(tag)) {
			seenTags.add(tag);
			mergedTags.push(tag);
		}
	}

	for (const [key, val] of Object.entries(custom)) {
		if (FORBIDDEN_FRONTMATTER_KEYS.has(key) || key === 'tags' || val === undefined) {
			continue;
		}
		// 커스텀 프론트매터에서 특정 기본 속성을 명시적 null로 비활성화한 경우 제거 (source/title 제외)
		if (val === null) {
			if (key !== 'source' && key !== 'title') {
				delete merged[key];
			}
			continue;
		}
		if (key === 'source' || key === 'title') {
			const isEmptyString = typeof val === 'string' && !val.trim();
			const isEmptyArray = Array.isArray(val) && val.length === 0;
			if (isEmptyString || isEmptyArray) {
				continue;
			}
		}
		if (val === '' && merged[key] !== undefined && merged[key] !== '') {
			continue;
		}
		merged[key] = val;
	}

	if (custom.tags === null) {
		delete merged.tags;
	} else {
		merged.tags = mergedTags;
	}
	return merged;
}

/**
 * 커스텀 템플릿 YAML 프론트매터의 특수 제어 키(`lumina_folder`, `lumina_filename`)를 추출하고
 * 최종 노트 프론트매터에서 해당 제어 키를 제거합니다.
 */
export function extractCustomTemplateOverrides(
	frontmatter: Record<string, unknown> | null,
	app?: App,
): {
	folderOverride?: string;
	filenamePatternOverride?: string;
	cleanedFrontmatter: Record<string, unknown> | null;
} {
	if (!frontmatter) {
		return { cleanedFrontmatter: null };
	}

	const cleaned: Record<string, unknown> = { ...frontmatter };
	let folderOverride: string | undefined;
	let filenamePatternOverride: string | undefined;

	if (typeof frontmatter.lumina_folder === 'string') {
		const rawFolder = frontmatter.lumina_folder.trim();
		if (rawFolder) {
			const safeFolder = sanitizeFilePath(rawFolder, false, app);
			if (safeFolder && !isSensitiveConfigPath(safeFolder, app?.vault?.configDir)) {
				folderOverride = safeFolder;
			}
		}
	}
	if (typeof frontmatter.lumina_filename === 'string') {
		const rawPattern = frontmatter.lumina_filename.trim();
		if (rawPattern) {
			filenamePatternOverride = rawPattern;
		}
	}

	delete cleaned.lumina_folder;
	delete cleaned.lumina_filename;

	return {
		folderOverride,
		filenamePatternOverride,
		cleanedFrontmatter: cleaned,
	};
}

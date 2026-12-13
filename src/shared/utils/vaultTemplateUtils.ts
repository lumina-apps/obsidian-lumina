/**
 * vaultTemplateUtils.ts
 *
 * 볼트 내 커스텀 마크다운(`.md`) 템플릿 로드, 프론트매터 스트립·안전 파싱·직렬화,
 * `{{변수}}` 치환을 제공하는 공용 순수 유틸리티입니다.
 */

import { TFile, normalizePath, parseYaml, stringifyYaml, type App } from 'obsidian';

const FRONTMATTER_BLOCK_RE = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;
const FORBIDDEN_FRONTMATTER_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function escapeRegExp(raw: string): string {
	return raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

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

function isPureTemplateVarToken(
	raw: string,
	vars: Readonly<Record<string, string | undefined>>,
): boolean {
	const match = raw.match(/^\s*\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}\s*$/);
	if (!match) return false;
	const targetKey = match[1].toLowerCase();
	return Object.keys(vars).some((k) => k.toLowerCase() === targetKey);
}

function substituteVarsInYamlValue(
	value: unknown,
	vars: Readonly<Record<string, string | undefined>>,
): unknown {
	if (typeof value === 'string') {
		return renderTemplateVariables(value, vars);
	}
	if (Array.isArray(value)) {
		const next: unknown[] = [];
		for (const item of value) {
			if (typeof item === 'string' && isPureTemplateVarToken(item, vars)) {
				const replaced = renderTemplateVariables(item, vars).trim();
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

/**
 * 볼트 내 커스텀 템플릿 `.md` 파일의 본문을 읽어옵니다 (존재하지 않거나 `.md`가 아니면 `null`).
 */
export async function loadVaultMarkdownTemplate(
	app: App,
	templatePath: string,
): Promise<string | null> {
	const trimmed = templatePath.trim();
	if (!trimmed) return null;
	const normalized = normalizePath(trimmed);
	const file = app.vault.getAbstractFileByPath(normalized);
	if (!(file instanceof TFile) || file.extension.toLowerCase() !== 'md') {
		return null;
	}
	return await app.vault.read(file);
}

/**
 * 마크다운 문자열 상단의 YAML 프론트매터 블록(`---\n...\n---`)을 제거한 본문을 반환합니다.
 */
export function stripMarkdownFrontmatter(content: string): string {
	return content.replace(FRONTMATTER_BLOCK_RE, '').trim();
}

/**
 * 템플릿 문자열 내 `{{변수}}` 플레이스홀더를 실제 값으로 안전하게 치환합니다.
 */
export function renderTemplateVariables(
	content: string,
	vars: Readonly<Record<string, string | undefined>>,
): string {
	let output = content;
	for (const [key, value] of Object.entries(vars)) {
		if (value === undefined) continue;
		const pattern = new RegExp(`\\{\\{\\s*${escapeRegExp(key)}\\s*\\}\\}`, 'gi');
		output = output.replace(pattern, () => value);
	}
	return output.trim();
}

/**
 * 커스텀 템플릿 상단의 YAML 프론트매터를 안전하게 파싱하고 템플릿 변수를 치환합니다.
 */
export function extractRenderedTemplateFrontmatter(
	templateContent: string,
	vars: Readonly<Record<string, string | undefined>>,
): Record<string, unknown> | null {
	const match = templateContent.match(FRONTMATTER_BLOCK_RE);
	if (!match) return null;

	const rawYaml = match[1];
	if (!rawYaml.trim()) return null;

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
 * 프론트매터 객체가 비어 있지 않은 경우에만 마크다운 본문 최상단에 YAML 블록으로 직렬화해 결합합니다.
 */
export function prependFrontmatterToMarkdown(
	frontmatter: Record<string, unknown> | null,
	body: string,
): string {
	if (!frontmatter || Object.keys(frontmatter).length === 0) {
		return body;
	}
	const yaml = stringifyYaml(frontmatter).trimEnd();
	if (!yaml || yaml === '{}') {
		return body;
	}
	const block = `---\n${yaml}\n---`;
	return body ? `${block}\n\n${body}` : block;
}

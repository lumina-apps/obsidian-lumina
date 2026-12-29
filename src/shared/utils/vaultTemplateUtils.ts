/**
 * vaultTemplateUtils.ts
 *
 * 볼트 내 커스텀 마크다운(`.md`) 템플릿 로드, 프론트매터 스트립·안전 파싱·직렬화,
 * `{{변수}}` 치환을 제공하는 공용 순수 유틸리티입니다.
 */

import { TFile, normalizePath, parseYaml, stringifyYaml, type App } from 'obsidian';
import { isSensitiveConfigPath } from './exclusions';
import { extractFileName, sanitizeFilePath } from './fileUtils';

/** 딥리서치 기본 커스텀 템플릿 폴더 및 스타터 파일 상수 */
export const DEFAULT_RESEARCH_TEMPLATE_FOLDER = 'Templates/DeepResearch';
export const DEFAULT_RESEARCH_STARTER_BASENAME = 'lumina_research';
export const DEFAULT_RESEARCH_STARTER_FILENAME = `${DEFAULT_RESEARCH_STARTER_BASENAME}.md`;
export const DEFAULT_RESEARCH_STARTER_PATH = `${DEFAULT_RESEARCH_TEMPLATE_FOLDER}/${DEFAULT_RESEARCH_STARTER_FILENAME}`;

/** Source-to-Note 기본 커스텀 템플릿 폴더 및 스타터 파일 상수 */
export const DEFAULT_CAPTURE_TEMPLATE_FOLDER = 'Templates/SourceCapture';
export const DEFAULT_CAPTURE_STARTER_BASENAME = 'lumina_capture';
export const DEFAULT_CAPTURE_STARTER_FILENAME = `${DEFAULT_CAPTURE_STARTER_BASENAME}.md`;
export const DEFAULT_CAPTURE_STARTER_PATH = `${DEFAULT_CAPTURE_TEMPLATE_FOLDER}/${DEFAULT_CAPTURE_STARTER_FILENAME}`;

/** 데일리노트 AI 기본 커스텀 템플릿 폴더 및 스타터 파일 상수 */
export const DEFAULT_DAILY_TEMPLATE_FOLDER = 'Templates/DailyNote';
export const DEFAULT_DAILY_MORNING_STARTER_BASENAME = 'lumina_briefing';
export const DEFAULT_DAILY_EVENING_STARTER_BASENAME = 'lumina_wrapup';
export const DEFAULT_DAILY_ROLLUP_STARTER_BASENAME = 'lumina_review';

/** Voice-to-Note 기본 커스텀 템플릿 폴더 및 스타터 파일 상수 */
export const DEFAULT_VOICE_TEMPLATE_FOLDER = 'Templates/VoiceNote';
export const DEFAULT_VOICE_STARTER_BASENAME = 'lumina_voice';
export const DEFAULT_VOICE_STARTER_FILENAME = `${DEFAULT_VOICE_STARTER_BASENAME}.md`;
export const DEFAULT_VOICE_STARTER_PATH = `${DEFAULT_VOICE_TEMPLATE_FOLDER}/${DEFAULT_VOICE_STARTER_FILENAME}`;

/** 이전 버전에서 생성된 워크플로별 레거시 스타터 파일명(확장자 제외, 타 기능 폴더 필터 제외용) */
export const LEGACY_RESEARCH_STARTER_BASENAMES = ['Lumina Research Template'] as const;
export const LEGACY_CAPTURE_STARTER_BASENAMES = ['Lumina Source Template'] as const;
export const LEGACY_DAILY_STARTER_BASENAMES = [
	'Lumina Morning Briefing Template',
	'Lumina Evening Wrap-up Template',
	'Lumina Periodic Rollup Template',
] as const;
export const LEGACY_VOICE_STARTER_BASENAMES = ['Lumina Voice Template'] as const;

/** 볼트 커스텀 템플릿 폴더 목록 조회 시 타 워크플로 템플릿 제외 옵션 */
export interface ListVaultTemplatesOptions {
	/** 현재 폴더의 하위 폴더일 경우 목록에서 제외할 타 워크플로 전용 폴더 경로 목록 */
	excludeFolders?: readonly (string | null | undefined)[];
	/** 목록에서 제외할 타 워크플로 전용 개별 템플릿 파일 경로 목록 */
	excludePaths?: readonly (string | null | undefined)[];
	/** 목록에서 제외할 타 워크플로 스타터 파일명(확장자 제외, 번호 접미사 `_2` 등 포함 매칭) */
	excludeStarterBasenames?: readonly string[];
	/** 현재 워크플로에서 명시적으로 사용 중인 템플릿 경로 (제외 규칙보다 우선 유지) */
	keepPaths?: readonly (string | null | undefined)[];
}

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

/**
 * 폴더 경로를 볼트 상대 경로로 정규화하고 선행/후행 슬래시를 제거합니다.
 */
function normalizeVaultFolderPath(rawFolder: string | null | undefined, app?: App): string {
	const trimmed = rawFolder?.trim() ?? '';
	if (!trimmed) return '';
	const safe = sanitizeFilePath(trimmed, false, app).replace(/^\/+|\/+$/g, '');
	if (!safe || isSensitiveConfigPath(safe, app?.vault?.configDir)) {
		return '';
	}
	return safe;
}

/**
 * 사용자가 지정한 커스텀 템플릿 폴더가 있으면 해당 폴더 아래에,
 * 없으면 워크플로 전용 기본 하위 폴더 아래에 스타터 템플릿 생성 경로를 계산합니다.
 */
export function resolveStarterTemplatePath(
	customTemplateFolder: string | undefined,
	defaultFolder: string,
	filename: string,
	app?: App,
): string {
	const resolvedFolder = normalizeVaultFolderPath(customTemplateFolder, app) || defaultFolder;
	return normalizePath(`${resolvedFolder}/${filename}`);
}

/**
 * 지정된 볼트 폴더 내의 마크다운(`.md`) 커스텀 템플릿 파일 목록을 경로순으로 조회합니다.
 * 상위 공용 폴더(`Templates/` 등)를 지정한 경우에도 타 워크플로 전용 하위 폴더·파일이 섞이지 않도록 제외할 수 있습니다.
 */
export function listVaultTemplatesInFolder(
	app: App,
	folderPath: string,
	options?: ListVaultTemplatesOptions,
): TFile[] {
	const normalizedFolder = normalizeVaultFolderPath(folderPath, app);
	if (!normalizedFolder) return [];

	const folderLower = normalizedFolder.toLowerCase();
	const prefix = `${folderLower}/`;

	const keepPathSet = new Set<string>();
	for (const rawKeep of options?.keepPaths ?? []) {
		const trimmed = rawKeep?.trim();
		if (!trimmed) continue;
		keepPathSet.add(normalizePath(trimmed).toLowerCase());
	}

	const excludedFolderPrefixes: string[] = [];
	for (const rawExcludeFolder of options?.excludeFolders ?? []) {
		const normExclude = normalizeVaultFolderPath(rawExcludeFolder, app).toLowerCase();
		// 사용자가 명시적으로 선택한 폴더 자체와 동일한 경로는 제외하지 않고, 엄격한 하위 폴더만 제외한다
		if (!normExclude || normExclude === folderLower || !normExclude.startsWith(prefix)) {
			continue;
		}
		excludedFolderPrefixes.push(`${normExclude}/`);
	}

	const excludedPathSet = new Set<string>();
	for (const rawExcludePath of options?.excludePaths ?? []) {
		const trimmed = rawExcludePath?.trim();
		if (!trimmed) continue;
		excludedPathSet.add(normalizePath(trimmed).toLowerCase());
	}

	const excludedStarterRegexes = (options?.excludeStarterBasenames ?? [])
		.map((stem) => stem.trim())
		.filter(Boolean)
		.map((stem) => new RegExp(`^${escapeRegExp(stem)}(?:_\\d+)?$`, 'i'));

	const files = app.vault?.getMarkdownFiles?.() ?? [];
	return files
		.filter((file) => {
			const norm = normalizePath(file.path).toLowerCase();
			if (!norm.startsWith(prefix) || isSensitiveConfigPath(file.path, app?.vault?.configDir)) {
				return false;
			}
			if (keepPathSet.has(norm)) {
				return true;
			}
			if (excludedPathSet.has(norm)) {
				return false;
			}
			if (excludedFolderPrefixes.some((exPrefix) => norm.startsWith(exPrefix))) {
				return false;
			}
			if (excludedStarterRegexes.length > 0) {
				const basename = extractFileName(file.path);
				if (excludedStarterRegexes.some((re) => re.test(basename))) {
					return false;
				}
			}
			return true;
		})
		.sort((a, b) => a.path.localeCompare(b.path));
}

/**
 * 템플릿 원문 문자열의 지정된 선택 구간(또는 커서 위치)에 변수 토큰을 삽입하고
 * 갱신된 텍스트와 삽입 직후 커서 오프셋을 반환합니다.
 * 선택 구간이 없으면 문서 끝(비어 있지 않고 개행으로 끝나지 않으면 줄바꿈 추가)에 안전하게 붙입니다.
 */
export function insertTemplateTokenAtSelection(
	text: string,
	token: string,
	selection?: { start: number; end: number } | null,
): { nextText: string; nextCursor: number } {
	if (selection) {
		const safeStart = Math.max(0, Math.min(text.length, selection.start));
		const safeEnd = Math.max(safeStart, Math.min(text.length, selection.end));
		const nextText = text.slice(0, safeStart) + token + text.slice(safeEnd);
		return {
			nextText,
			nextCursor: safeStart + token.length,
		};
	}
	const prefix = text.length > 0 && !text.endsWith('\n') ? '\n' : '';
	const nextText = `${text}${prefix}${token}`;
	return {
		nextText,
		nextCursor: nextText.length,
	};
}

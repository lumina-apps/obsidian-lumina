/**
 * customTemplateResolver.ts
 *
 * 볼트 내 사용자가 지정한 마크다운(`.md`) 템플릿 파일을 로드하고
 * `{{title}}`, `{{source}}`, `{{summary}}` 등 표준 변수를 치환하거나 LLM 출력 가이드를 생성합니다.
 */

import { TFile, normalizePath, parseYaml, type App } from 'obsidian';
import type { ExtractedSourcePayload } from '../../../shared/types/capture.types';
import { formatTimestampSec } from '../extractors/youtubeExtractor';

/** 커스텀 템플릿에서 지원하는 치환 변수 맵 */
export interface CustomTemplateVars {
	/** 노트 제목 */
	title: string;
	/** 출처 URL 또는 경로 */
	source: string;
	/** 멀티소스 개별 출처 목록 (프론트매터 순수 {{source}} 배열 유지용) */
	sourceList?: string[];
	/** 작성자 / 채널 */
	author: string;
	/** 생성일 (`YYYY-MM-DD`) */
	date: string;
	/** AI 요약 본문 */
	summary: string;
	/** YouTube 타임라인 요약 또는 인용 */
	timeline: string;
	/** 주요 인용문 */
	quotes: string;
	/** 태그 문자열 */
	tags: string;
	/** 관련 위키링크 목록 */
	links: string;
}

/** 볼트 커스텀 템플릿 경로 검증 결과 */
export type VaultTemplateValidationResult =
	| { ok: true; normalizedPath: string }
	| { ok: false; reason: 'missing' | 'not-found'; normalizedPath: string };

/**
 * 볼트 내 커스텀 마크다운(`.md`) 템플릿 경로의 유효성을 동기적으로 검사합니다.
 */
export function validateVaultTemplatePath(
	app: App,
	templatePath: string,
): VaultTemplateValidationResult {
	const trimmed = templatePath.trim();
	if (!trimmed) {
		return { ok: false, reason: 'missing', normalizedPath: '' };
	}
	const normalizedPath = normalizePath(trimmed);
	const file = app?.vault?.getAbstractFileByPath?.(normalizedPath);
	if (!(file instanceof TFile) || file.extension.toLowerCase() !== 'md') {
		return { ok: false, reason: 'not-found', normalizedPath };
	}
	return { ok: true, normalizedPath };
}

/**
 * 볼트 내 커스텀 템플릿 `.md` 파일의 본문을 읽어옵니다 (존재하지 않으면 null).
 */
export async function loadVaultTemplateContent(
	app: App,
	templatePath: string,
): Promise<string | null> {
	const validation = validateVaultTemplatePath(app, templatePath);
	if (!validation.ok) return null;
	const file = app.vault.getAbstractFileByPath(validation.normalizedPath);
	if (!(file instanceof TFile)) return null;
	return await app.vault.read(file);
}

/**
 * 커스텀 템플릿 문자열의 `{{변수}}` 플레이스홀더를 실제 값으로 치환합니다.
 */
export function renderCustomTemplateVariables(
	templateContent: string,
	vars: Partial<CustomTemplateVars>,
): string {
	const replacements: Record<Exclude<keyof CustomTemplateVars, 'sourceList'>, string> = {
		title: vars.title ?? '',
		source: vars.source ?? '',
		author: vars.author ?? '',
		date: vars.date ?? '',
		summary: vars.summary ?? '',
		timeline: vars.timeline ?? '',
		quotes: vars.quotes ?? '',
		tags: vars.tags ?? '',
		links: vars.links ?? '',
	};

	let output = templateContent;
	for (const [key, value] of Object.entries(replacements)) {
		const pattern = new RegExp(`\\{\\{\\s*${key}\\s*\\}\\}`, 'gi');
		output = output.replace(pattern, () => value);
	}
	return output.trim();
}

const FRONTMATTER_BLOCK_RE = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;
const PURE_TEMPLATE_VAR_RE =
	/^\s*\{\{\s*(title|source|author|date|summary|timeline|quotes|tags|links)\s*\}\}\s*$/i;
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
): Record<string, unknown> {
	if (!custom) {
		return { ...base };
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
		if (key === 'source' || key === 'title') {
			const isEmptyString = typeof val === 'string' && !val.trim();
			const isEmptyArray = Array.isArray(val) && val.length === 0;
			if (val === null || isEmptyString || isEmptyArray) {
				continue;
			}
		}
		if (val === '' && merged[key] !== undefined && merged[key] !== '') {
			continue;
		}
		merged[key] = val;
	}

	merged.tags = mergedTags;
	return merged;
}

/**
 * 볼트 커스텀 템플릿을 LLM에 전달할 구조화 지시문으로 변환합니다.
 */
export function buildCustomTemplatePromptInstruction(templateContent: string): string {
	const withoutFrontmatter = templateContent
		.replace(FRONTMATTER_BLOCK_RE, '')
		.trim();

	return [
		'Output template: Follow the user-provided Markdown template structure below strictly.',
		'Replace any placeholder tokens such as {{title}}, {{summary}}, {{quotes}}, {{timeline}}, {{links}}, {{tags}} with rich, accurate content derived strictly from the sources.',
		'Keep the heading hierarchy, callouts, and section order from the user template.',
		'--- USER TEMPLATE START ---',
		withoutFrontmatter || templateContent.trim(),
		'--- USER TEMPLATE END ---',
	].join('\n');
}

/**
 * 추출된 소스 페이로드로부터 커스텀 템플릿용 타임라인/메타 변수를 조립합니다.
 */
export function buildTemplateVarsFromPayloads(
	title: string,
	sources: readonly ExtractedSourcePayload[],
	now: Date = new Date(),
): CustomTemplateVars {
	const yyyy = now.getFullYear();
	const mm = String(now.getMonth() + 1).padStart(2, '0');
	const dd = String(now.getDate()).padStart(2, '0');
	const date = `${yyyy}-${mm}-${dd}`;

	const first = sources[0];
	const timelineLines: string[] = [];
	for (const src of sources) {
		if (src.segments && src.segments.length > 0) {
			const step = Math.max(1, Math.floor(src.segments.length / 8));
			for (let i = 0; i < src.segments.length; i += step) {
				const seg = src.segments[i];
				timelineLines.push(`- [${formatTimestampSec(seg.startSec)}] ${seg.text}`);
			}
		}
	}

	return {
		title,
		source: sources.map((s) => s.sourceRef).join(', '),
		sourceList: sources.map((s) => s.sourceRef),
		author: first?.author ?? '',
		date,
		summary: '',
		timeline: timelineLines.join('\n'),
		quotes: '',
		tags: '#source-capture',
		links: '',
	};
}

/**
 * customTemplateVars.ts
 *
 * 커스텀 템플릿에서 지원하는 변수 타입·상수, 조건부 블록(`{{#if}}`) 평가,
 * 변수 치환 및 빈 라벨 행 정리를 담당합니다.
 */

import type { TranslationKeys } from '../../../shared/locales/locale.types';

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
	/** 생성 시각 (`HH:mm`) */
	time?: string;
	/** 원문 발행일 */
	published?: string;
	/** 영상 길이 (`MM:SS` 또는 `H:MM:SS`) */
	duration?: string;
	/** PDF 페이지 수 */
	pages?: string;
	/** 소스 유형 (`youtube`, `web`, `pdf`, `document`, `multi-source`) */
	type?: string;
	/** 썸네일 이미지 URL */
	thumbnail?: string;
	/** 원문/자막 전체 텍스트 */
	content?: string;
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

/** 커스텀 템플릿 변수 메타데이터 (UI 칩·설정 안내용) */
export interface CustomTemplateVariableSpec {
	/** 치환 키 이름 */
	key: keyof Omit<CustomTemplateVars, 'sourceList'>;
	/** 사용자 복사/표시용 토큰 문자열 */
	token: string;
	/** i18n 설명 키 */
	descKey: TranslationKeys;
}

/** Source-to-Note 커스텀 템플릿에서 지원하는 전체 변수 목록 */
export const CUSTOM_TEMPLATE_VARIABLE_SPECS: readonly CustomTemplateVariableSpec[] = [
	{ key: 'title', token: '{{title}}', descKey: 'sourceCapture.customVars.title' },
	{ key: 'source', token: '{{source}}', descKey: 'sourceCapture.customVars.source' },
	{ key: 'author', token: '{{author}}', descKey: 'sourceCapture.customVars.author' },
	{ key: 'date', token: '{{date}}', descKey: 'sourceCapture.customVars.date' },
	{ key: 'time', token: '{{time}}', descKey: 'sourceCapture.customVars.time' },
	{ key: 'published', token: '{{published}}', descKey: 'sourceCapture.customVars.published' },
	{ key: 'duration', token: '{{duration}}', descKey: 'sourceCapture.customVars.duration' },
	{ key: 'pages', token: '{{pages}}', descKey: 'sourceCapture.customVars.pages' },
	{ key: 'type', token: '{{type}}', descKey: 'sourceCapture.customVars.type' },
	{ key: 'thumbnail', token: '{{thumbnail}}', descKey: 'sourceCapture.customVars.thumbnail' },
	{ key: 'summary', token: '{{summary}}', descKey: 'sourceCapture.customVars.summary' },
	{ key: 'timeline', token: '{{timeline}}', descKey: 'sourceCapture.customVars.timeline' },
	{ key: 'quotes', token: '{{quotes}}', descKey: 'sourceCapture.customVars.quotes' },
	{ key: 'tags', token: '{{tags}}', descKey: 'sourceCapture.customVars.tags' },
	{ key: 'links', token: '{{links}}', descKey: 'sourceCapture.customVars.links' },
	{ key: 'content', token: '{{content}}', descKey: 'sourceCapture.customVars.content' },
];

/** 커스텀 `{{links}}` 슬롯의 제자리 갱신용 HTML 주석 시작 마커 */
export const LUMINA_LINKS_START_MARKER = '<!-- lumina:links:start -->';
/** 커스텀 `{{links}}` 슬롯의 제자리 갱신용 HTML 주석 종료 마커 */
export const LUMINA_LINKS_END_MARKER = '<!-- lumina:links:end -->';

/** 마크다운 문서 상단 YAML 프론트매터 블록 매칭 정규식 */
export const FRONTMATTER_BLOCK_RE = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;

type CustomTemplateVarKey = Exclude<keyof CustomTemplateVars, 'sourceList'>;

function buildReplacementMap(vars: Partial<CustomTemplateVars>): Record<CustomTemplateVarKey, string> {
	return {
		title: vars.title ?? '',
		source: vars.source ?? '',
		author: vars.author ?? '',
		date: vars.date ?? '',
		time: vars.time ?? '',
		published: vars.published ?? '',
		duration: vars.duration ?? '',
		pages: vars.pages ?? '',
		type: vars.type ?? '',
		thumbnail: vars.thumbnail ?? '',
		content: vars.content ?? '',
		summary: vars.summary ?? '',
		timeline: vars.timeline ?? '',
		quotes: vars.quotes ?? '',
		tags: vars.tags ?? '',
		links: vars.links ?? '',
	};
}

/**
 * 경량 조건부 블록(`{{#if key}}...{{/if}}`)을 평가합니다 (중첩 없는 단일 레벨).
 */
export function applyConditionalTemplateBlocks(
	templateContent: string,
	vars: Partial<CustomTemplateVars>,
	alwaysTruthyKeys?: ReadonlySet<string>,
): string {
	const replacements = buildReplacementMap(vars);
	const IF_BLOCK_RE = /\{\{\s*#if\s+([a-z0-9_]+)\s*\}\}([\s\S]*?)\{\{\s*\/if\s*\}\}/gi;

	let output = templateContent.replace(
		IF_BLOCK_RE,
		(_match, rawKey: string, inner: string) => {
			const key = rawKey.toLowerCase() as CustomTemplateVarKey;
			if (alwaysTruthyKeys?.has(key)) {
				return inner;
			}
			const val = Object.prototype.hasOwnProperty.call(replacements, key)
				? replacements[key]
				: '';
			if (!val.trim()) {
				return '';
			}
			return inner;
		},
	);

	// 연속 빈 줄을 최대 2줄로 정리
	output = output.replace(/\n{3,}/g, '\n\n');
	return output;
}

const TEMPLATE_TOKEN_IN_LINE_RE =
	/\{\{\s*(title|source|author|date|time|published|duration|pages|type|thumbnail|content|summary|timeline|quotes|tags|links)\s*\}\}/gi;

function isEmptyLabelOnlyLine(rawLine: string, renderedLine: string): boolean {
	if (rawLine === renderedLine) return false;
	const tokens = Array.from(rawLine.matchAll(TEMPLATE_TOKEN_IN_LINE_RE));
	if (tokens.length === 0) return false;

	const stripped = renderedLine
		.replace(/^\s*(?:>\s*)*(?:[-*+]\s+)?/, '')
		.trim();
	if (!stripped) {
		return true;
	}
	// 빈 마크다운 이미지/링크(`![]()`, `[]()`)만 남은 경우 제거
	if (/^!?\[[^\]]*\]\(\s*\)$/.test(stripped)) {
		return true;
	}
	// `Author:`, `**Published**:`, `Pages:` 처럼 라벨 접두어 뒤 값이 비어 있는 경우 제거
	if (/^(?:\*\*[^*]+\*\*|__[^_]+__|[^:]{1,40})\s*:\s*$/.test(stripped)) {
		return true;
	}
	return false;
}

/**
 * 커스텀 템플릿 문자열의 `{{변수}}` 플레이스홀더를 실제 값으로 치환합니다.
 */
export function renderCustomTemplateVariables(
	templateContent: string,
	vars: Partial<CustomTemplateVars>,
	options?: {
		applyConditionals?: boolean;
		pruneEmptyLines?: boolean;
		alwaysTruthyKeys?: ReadonlySet<string>;
	},
): string {
	const preprocessed = options?.applyConditionals
		? applyConditionalTemplateBlocks(templateContent, vars, options.alwaysTruthyKeys)
		: templateContent;

	const replacements = buildReplacementMap(vars);
	const replaceLine = (text: string): string => {
		let result = text;
		for (const [key, value] of Object.entries(replacements)) {
			const pattern = new RegExp(`\\{\\{\\s*${key}\\s*\\}\\}`, 'gi');
			result = result.replace(pattern, () => value);
		}
		return result;
	};

	if (!options?.pruneEmptyLines) {
		return replaceLine(preprocessed).trim();
	}

	const rawLines = preprocessed.replace(/\r\n/g, '\n').split('\n');
	const keptLines: string[] = [];
	let inFrontmatter = false;
	let inCodeFence = false;

	for (let i = 0; i < rawLines.length; i++) {
		const rawLine = rawLines[i];
		const trimmedLine = rawLine.trim();

		if (i === 0 && trimmedLine === '---') {
			inFrontmatter = true;
			keptLines.push(replaceLine(rawLine));
			continue;
		}
		if (inFrontmatter) {
			keptLines.push(replaceLine(rawLine));
			if (trimmedLine === '---') {
				inFrontmatter = false;
			}
			continue;
		}
		if (/^(?:```|~~~)/.test(trimmedLine)) {
			inCodeFence = !inCodeFence;
			keptLines.push(replaceLine(rawLine));
			continue;
		}
		if (inCodeFence) {
			keptLines.push(replaceLine(rawLine));
			continue;
		}

		const renderedLine = replaceLine(rawLine);
		if (isEmptyLabelOnlyLine(rawLine, renderedLine)) {
			continue;
		}
		keptLines.push(renderedLine);
	}

	return keptLines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

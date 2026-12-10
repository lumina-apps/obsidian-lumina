/**
 * customTemplateResolver.ts
 *
 * 볼트 내 사용자가 지정한 마크다운(`.md`) 템플릿 파일을 로드하고
 * `{{title}}`, `{{source}}`, `{{summary}}` 등 표준 변수를 치환하거나 LLM 출력 가이드를 생성합니다.
 */

import { TFile, normalizePath, type App } from 'obsidian';
import type { ExtractedSourcePayload } from '../../../shared/types/capture.types';
import { formatTimestampSec } from '../extractors/youtubeExtractor';

/** 커스텀 템플릿에서 지원하는 치환 변수 맵 */
export interface CustomTemplateVars {
	/** 노트 제목 */
	title: string;
	/** 출처 URL 또는 경로 */
	source: string;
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

/**
 * 볼트 내 커스텀 템플릿 `.md` 파일의 본문을 읽어옵니다 (존재하지 않으면 null).
 */
export async function loadVaultTemplateContent(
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
 * 커스텀 템플릿 문자열의 `{{변수}}` 플레이스홀더를 실제 값으로 치환합니다.
 */
export function renderCustomTemplateVariables(
	templateContent: string,
	vars: Partial<CustomTemplateVars>,
): string {
	const replacements: Record<keyof CustomTemplateVars, string> = {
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

/**
 * 볼트 커스텀 템플릿을 LLM에 전달할 구조화 지시문으로 변환합니다.
 */
export function buildCustomTemplatePromptInstruction(templateContent: string): string {
	const withoutFrontmatter = templateContent
		.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '')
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
		author: first?.author ?? '',
		date,
		summary: '',
		timeline: timelineLines.join('\n'),
		quotes: '',
		tags: '#source-capture',
		links: '',
	};
}

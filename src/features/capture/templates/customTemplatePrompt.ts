/**
 * customTemplatePrompt.ts
 *
 * 커스텀 템플릿의 LLM 전달용 전처리, `{{content}}`/`{{links}}` 슬롯 결정론적 주입,
 * LLM 출력 지시문 생성 및 추출 페이로드 기반 템플릿 변수 조립을 담당합니다.
 */

import type { ExtractedSourcePayload } from '../../../shared/types/capture.types';
import { detectUrlSourceType } from '../extractors/sourceDetector';
import { formatTimestampSec } from '../extractors/youtubeExtractor';
import {
	FRONTMATTER_BLOCK_RE,
	LUMINA_LINKS_END_MARKER,
	LUMINA_LINKS_START_MARKER,
	applyConditionalTemplateBlocks,
	renderCustomTemplateVariables,
	type CustomTemplateVars,
} from './customTemplateVars';

const LLM_ALWAYS_TRUTHY_KEYS = new Set(['summary', 'quotes', 'tags', 'links']);

/**
 * 커스텀 템플릿을 LLM 전달용 본문과 후처리 슬롯 여부로 분리·전처리합니다.
 * - `{{content}}`, `{{links}}`는 LLM이 임의로 확장/변조하지 않도록 그대로 보존합니다.
 * - `{{timeline}}`은 자막이 없을 때 빈 값으로 치환·정리해 리터럴 누출을 방지합니다.
 */
export function prepareCustomTemplateForLlm(
	templateContent: string,
	vars: Partial<CustomTemplateVars>,
): {
	promptTemplate: string;
	hasContentSlot: boolean;
	hasLinksSlot: boolean;
} {
	const withoutFrontmatter = templateContent
		.replace(FRONTMATTER_BLOCK_RE, '')
		.trim();
	const sourceBody = withoutFrontmatter || templateContent.trim();

	const afterConditionals = applyConditionalTemplateBlocks(
		sourceBody,
		vars,
		LLM_ALWAYS_TRUTHY_KEYS,
	);
	const hasContentSlot = /\{\{\s*content\s*\}\}/i.test(afterConditionals);
	const hasLinksSlot = /\{\{\s*links\s*\}\}/i.test(afterConditionals);

	const promptTemplate = renderCustomTemplateVariables(
		afterConditionals,
		{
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
			timeline: vars.timeline ?? '',
			summary: '{{summary}}',
			quotes: '{{quotes}}',
			tags: '{{tags}}',
			links: '{{links}}',
			content: '{{content}}',
		},
		{ pruneEmptyLines: true },
	);

	return {
		promptTemplate,
		hasContentSlot,
		hasLinksSlot,
	};
}

/**
 * LLM 생성 결과의 `{{content}}` 슬롯에 원문을 결정론적으로 주입합니다.
 * 옵시디언 인용구/콜아웃(`> {{content}}`) 내부에 배치된 경우 각 줄에 동일한 `> ` 접두사를 유지합니다.
 */
export function injectCustomContentPlaceholder(
	bodyMarkdown: string,
	rawContent: string,
): string {
	const contentTokenRe = /\{\{\s*content\s*\}\}/gi;
	if (!contentTokenRe.test(bodyMarkdown)) {
		return bodyMarkdown;
	}
	const cleanRaw = rawContent.trim();
	const lines = bodyMarkdown.replace(/\r\n/g, '\n').split('\n');
	const nextLines = lines.map((line) => {
		if (!/\{\{\s*content\s*\}\}/i.test(line)) {
			return line;
		}
		const quotePrefixMatch = line.match(/^(\s*(?:>\s*)+)\{\{\s*content\s*\}\}\s*$/i);
		if (quotePrefixMatch) {
			if (!cleanRaw) {
				return quotePrefixMatch[1].trimEnd();
			}
			const prefix = quotePrefixMatch[1];
			return cleanRaw
				.split('\n')
				.map((contentLine) => (contentLine ? `${prefix}${contentLine}` : prefix.trimEnd()))
				.join('\n');
		}
		return line.replace(/\{\{\s*content\s*\}\}/gi, () => cleanRaw);
	});
	return nextLines.join('\n').trim();
}

/**
 * LLM 생성 결과의 `{{links}}` 슬롯에 RAG/연관 위키링크 목록을 마커와 함께 주입합니다.
 */
export function injectCustomLinksPlaceholder(
	bodyMarkdown: string,
	selectedBasenames: readonly string[],
): { bodyMarkdown: string; injected: boolean } {
	if (!/\{\{\s*links\s*\}\}/i.test(bodyMarkdown)) {
		return { bodyMarkdown, injected: false };
	}
	const unique = Array.from(new Set(selectedBasenames.map((b) => b.trim()).filter(Boolean)));
	const innerBlock = unique.map((name) => `- [[${name}]]`).join('\n');
	const replacementBlock = innerBlock
		? `${LUMINA_LINKS_START_MARKER}\n${innerBlock}\n${LUMINA_LINKS_END_MARKER}`
		: `${LUMINA_LINKS_START_MARKER}\n${LUMINA_LINKS_END_MARKER}`;

	const lines = bodyMarkdown.replace(/\r\n/g, '\n').split('\n');
	const nextLines = lines.map((line) => {
		if (!/\{\{\s*links\s*\}\}/i.test(line)) {
			return line;
		}
		if (/^\s*(?:[-*+]\s+)?\{\{\s*links\s*\}\}\s*$/i.test(line)) {
			return replacementBlock;
		}
		return line.replace(/\{\{\s*links\s*\}\}/gi, () => replacementBlock);
	});
	return {
		bodyMarkdown: nextLines.join('\n').trim(),
		injected: true,
	};
}

/**
 * 볼트 커스텀 템플릿을 LLM에 전달할 구조화 지시문으로 변환합니다.
 */
export function buildCustomTemplatePromptInstruction(templateContent: string): string {
	const withoutFrontmatter = templateContent
		.replace(FRONTMATTER_BLOCK_RE, '')
		.trim();
	const effective = withoutFrontmatter || templateContent.trim();
	const keepSlotsRule = [
		/\{\{\s*content\s*\}\}/i.test(effective)
			? 'IMPORTANT: Keep the exact placeholder `{{content}}` verbatim in place without expanding or rewriting raw source text; the app will inject the full source text there after generation.'
			: '',
		/\{\{\s*links\s*\}\}/i.test(effective)
			? 'IMPORTANT: Keep the exact placeholder `{{links}}` verbatim in place; the app will inject semantic vault links there after generation.'
			: '',
	].filter(Boolean);

	return [
		'Output template: Follow the user-provided Markdown template structure below strictly.',
		'Replace placeholder tokens such as {{title}}, {{summary}}, {{quotes}}, {{timeline}}, {{tags}} with rich, accurate content derived strictly from the sources.',
		...keepSlotsRule,
		'Keep the heading hierarchy, callouts, and section order from the user template.',
		'--- USER TEMPLATE START ---',
		effective,
		'--- USER TEMPLATE END ---',
	].join('\n');
}

function formatTimeHhMm(now: Date): string {
	const hh = String(now.getHours()).padStart(2, '0');
	const min = String(now.getMinutes()).padStart(2, '0');
	return `${hh}:${min}`;
}

function buildRawContentBlock(sources: readonly ExtractedSourcePayload[]): string {
	if (sources.length === 0) return '';
	if (sources.length === 1) {
		return sources[0].text.trim();
	}
	return sources
		.map((src) => `### ${src.title}\n\n${src.text.trim()}`)
		.join('\n\n---\n\n');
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
	const time = formatTimeHhMm(now);

	const first = sources[0];
	const timelineLines: string[] = [];
	for (const src of sources) {
		if (src.segments && src.segments.length > 0) {
			const detectedYt = src.type === 'youtube' ? detectUrlSourceType(src.sourceRef) : null;
			const videoId = detectedYt?.kind === 'youtube' ? detectedYt.videoId : undefined;
			const step = Math.max(1, Math.floor(src.segments.length / 8));
			for (let i = 0; i < src.segments.length; i += step) {
				const seg = src.segments[i];
				const label = formatTimestampSec(seg.startSec);
				if (videoId) {
					const sec = Math.max(0, Math.floor(seg.startSec));
					timelineLines.push(`- [${label}](https://youtu.be/${videoId}?t=${sec}) ${seg.text}`);
				} else {
					timelineLines.push(`- [${label}] ${seg.text}`);
				}
			}
		}
	}

	const duration =
		typeof first?.durationSec === 'number' && first.durationSec > 0
			? formatTimestampSec(first.durationSec)
			: '';
	const pages =
		typeof first?.numPages === 'number' && first.numPages > 0
			? String(first.numPages)
			: '';
	const sourceType = sources.length > 1 ? 'multi-source' : (first?.type ?? 'web');

	return {
		title,
		source: sources.map((s) => s.sourceRef).join(', '),
		sourceList: sources.map((s) => s.sourceRef),
		author: first?.author ?? '',
		date,
		time,
		published: first?.publishedAt ?? '',
		duration,
		pages,
		type: sourceType,
		thumbnail: first?.thumbnailUrl ?? '',
		content: buildRawContentBlock(sources),
		summary: '',
		timeline: timelineLines.join('\n'),
		quotes: '',
		tags: '#source-capture',
		links: '',
	};
}

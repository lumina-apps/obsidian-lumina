/**
 * captureTemplates.ts
 *
 * Source-to-Note 내장 출력 템플릿 정의 (무료 4종 + Pro 3종 + Pro 커스텀).
 */

import type { TranslationKeys } from '../../../shared/locales/locale.types';
import type { CaptureTemplateId } from '../../../shared/types/capture.types';

/** 내장 템플릿 메타데이터 및 프롬프트 지시문 */
export interface CaptureTemplateDefinition {
	/** 템플릿 식별자 */
	id: CaptureTemplateId;
	/** Pro 전용 여부 */
	isPro: boolean;
	/** LLM 호출 필요 여부 (false면 원문 클리핑 즉시 조립) */
	usesLlm: boolean;
	/** i18n 이름 키 */
	labelKey: TranslationKeys;
	/** i18n 설명 키 */
	descKey: TranslationKeys;
	/** LLM 시스템 프롬프트에 전달할 구조화 지시문 */
	promptInstruction: string;
}

/** 내장 템플릿 목록 (무료 4종 + Pro 3종 + Pro 커스텀) */
export const CAPTURE_TEMPLATES: readonly CaptureTemplateDefinition[] = [
	{
		id: 'clipping',
		isPro: false,
		usesLlm: false,
		labelKey: 'sourceCapture.templates.clipping',
		descKey: 'sourceCapture.templates.clippingDesc',
		promptInstruction: '',
	},
	{
		id: 'summary',
		isPro: false,
		usesLlm: true,
		labelKey: 'sourceCapture.templates.summary',
		descKey: 'sourceCapture.templates.summaryDesc',
		promptInstruction: [
			'Template: Core Summary Note.',
			'1. Begin with a `> [!summary]` callout containing 2-4 crisp bullet points.',
			'2. Add a `## Key Takeaways` section with well-structured bullet points.',
			'3. Add a `## Detailed Notes` section organizing key arguments, facts, and examples under clear subheadings.',
			'4. Include exact numbers, names, and technical terms faithfully without inventing information.',
		].join('\n'),
	},
	{
		id: 'lecture',
		isPro: false,
		usesLlm: true,
		labelKey: 'sourceCapture.templates.lecture',
		descKey: 'sourceCapture.templates.lectureDesc',
		promptInstruction: [
			'Template: Lecture & Video Study Note.',
			'1. Begin with a `> [!summary]` callout summarizing the core thesis.',
			'2. Break down the content chronologically by topic under `##` sections.',
			'3. Whenever timestamp markers `[MM:SS]` or `[H:MM:SS]` appear in the source, embed clickable timestamp links if a YouTube URL is provided, or preserve `[MM:SS]` markers cleanly.',
			'4. End with `## Key Concepts` and `## Review Questions` (2-3 self-test questions).',
		].join('\n'),
	},
	{
		id: 'action-items',
		isPro: false,
		usesLlm: true,
		labelKey: 'sourceCapture.templates.actionItems',
		descKey: 'sourceCapture.templates.actionItemsDesc',
		promptInstruction: [
			'Template: Actionable Playbook & Checklist.',
			'1. Begin with a brief `> [!tip]` callout stating the goal.',
			'2. Extract concrete step-by-step action items as Markdown checkboxes `- [ ] ...` grouped by phase or priority.',
			'3. Include `## Key Decisions & Rationale` and `## Risks / Prerequisites`.',
		].join('\n'),
	},
	{
		id: 'paper',
		isPro: true,
		usesLlm: true,
		labelKey: 'sourceCapture.templates.paper',
		descKey: 'sourceCapture.templates.paperDesc',
		promptInstruction: [
			'Template: Research Paper / Technical Document Review.',
			'1. At the top right under `# Title`, include a concise bibliographic metadata block (`Authors`, `Year`, `Venue / Journal`, `DOI / arXiv`, `Code / Repo`) strictly using facts present in the source; omit any field not explicitly found.',
			'2. Begin with a `> [!abstract]` callout summarizing Problem, Method, and Main Result.',
			'3. Organize into `## Problem & Motivation`, `## Methodology / Architecture`, `## Key Findings & Evidence`, `## Limitations & Critique`, `## Open Questions & Future Work`, and `## Takeaways & Permanent Note Candidates`.',
			'4. Highlight quantitative metrics, benchmarks, and baselines accurately, and cite source locations (e.g., Section, Table, Figure, or page number) whenever identifiable in the source.',
		].join('\n'),
	},
	{
		id: 'comparison',
		isPro: true,
		usesLlm: true,
		labelKey: 'sourceCapture.templates.comparison',
		descKey: 'sourceCapture.templates.comparisonDesc',
		promptInstruction: [
			'Template: Multi-Source Cross-Comparison Synthesis.',
			'1. Begin with `> [!summary]` highlighting the overarching consensus and key disagreements across sources.',
			'2. Provide a Markdown comparison table comparing perspectives, evidence, or approaches across the sources.',
			'3. Organize `## Shared Insights`, `## Differences & Contrasts`, `## Decision Criteria & Trade-offs` (explicitly detailing when to choose A vs B), and `## Synthesis & Conclusion`.',
			'4. Explicitly attribute every claim, metric, or position to its originating source (e.g., `[Source 1: Title]` or source name) throughout both the table and body sections.',
		].join('\n'),
	},
	{
		id: 'atomic',
		isPro: true,
		usesLlm: true,
		labelKey: 'sourceCapture.templates.atomic',
		descKey: 'sourceCapture.templates.atomicDesc',
		promptInstruction: [
			'Template: Zettelkasten Atomic Note.',
			'1. Start with a level-1 heading `# <Concept or Claim Title>` phrasing ONE core evergreen idea as a reusable, concept-level claim (do NOT simply copy the video/article title).',
			'2. Focus on one core evergreen idea in clear, self-contained prose.',
			'3. Include `## Core Claim`, `## Supporting Evidence`, `## Counter-arguments & Boundaries`, `## Connections & Implications`, and `## Split Candidates` (propose 2-3 additional atomic note candidates from the same source, each with a claim-style title and 1-line summary).',
			'4. Keep paragraphs concise and link-friendly for a personal knowledge graph.',
		].join('\n'),
	},
	{
		id: 'custom',
		isPro: true,
		usesLlm: true,
		labelKey: 'sourceCapture.templates.custom',
		descKey: 'sourceCapture.templates.customDesc',
		promptInstruction: 'Template: Follow the provided custom vault Markdown template.',
	},
];

/** ID로 내장 템플릿 정의를 조회합니다. */
export function getCaptureTemplateDefinition(id: CaptureTemplateId): CaptureTemplateDefinition {
	return CAPTURE_TEMPLATES.find((tpl) => tpl.id === id) ?? CAPTURE_TEMPLATES[1];
}

export {
	CUSTOM_TEMPLATE_VARIABLE_SPECS,
	resolveStarterCustomTemplatePath,
	createStarterCustomTemplateFile,
} from './customTemplateResolver';

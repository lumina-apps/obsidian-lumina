/**
 * researchTemplates.ts
 *
 * 딥리서치 내장 리포트 템플릿 5종(Free 2종 + Pro 3종)과 볼트 커스텀 `.md` 템플릿 로더입니다.
 */

import { TFile, normalizePath, type App } from 'obsidian';
import type { TranslationKeys } from '../../../shared/locales/locale.types';
import type { ResearchTemplateId } from '../../../shared/types/research.types';

/** 리서치 템플릿 정의 */
export interface ResearchTemplateDefinition {
	id: ResearchTemplateId;
	labelKey: TranslationKeys;
	descKey: TranslationKeys;
	isPro: boolean;
	systemGuidance: string;
	sectionOutline: readonly string[];
}

/** 내장 + 커스텀 리서치 템플릿 단일 진실 공급원 */
export const RESEARCH_TEMPLATES: readonly ResearchTemplateDefinition[] = [
	{
		id: 'briefing',
		labelKey: 'deepResearch.templates.briefing.label',
		descKey: 'deepResearch.templates.briefing.desc',
		isPro: false,
		systemGuidance:
			'Write a crisp, high-signal executive briefing. Lead with the answer, keep paragraphs tight, and cite every factual claim inline with its [Ek] evidence ID.',
		sectionOutline: [
			'Executive Summary',
			'Key Findings',
			'Supporting Details & Nuances',
			'Conclusion',
		],
	},
	{
		id: 'comprehensive',
		labelKey: 'deepResearch.templates.comprehensive.label',
		descKey: 'deepResearch.templates.comprehensive.desc',
		isPro: false,
		systemGuidance:
			'Write a thorough, well-organized research report covering background context, each sub-question in depth, cross-source synthesis, and practical takeaways. Cite every factual claim with [Ek].',
		sectionOutline: [
			'Executive Summary',
			'Background & Context',
			'Detailed Analysis by Sub-Question',
			'Synthesis & Takeaways',
		],
	},
	{
		id: 'comparison',
		labelKey: 'deepResearch.templates.comparison.label',
		descKey: 'deepResearch.templates.comparison.desc',
		isPro: true,
		systemGuidance:
			'Produce a structured comparative analysis. Include a concise Markdown comparison table across explicit criteria, pros/cons for each option, trade-offs, and scenario-based recommendations. Cite every cell/claim with [Ek].',
		sectionOutline: [
			'Overview & Comparison Criteria',
			'Comparison Matrix',
			'Detailed Option Breakdown (Pros & Cons)',
			'Recommendations by Scenario',
		],
	},
	{
		id: 'literature-review',
		labelKey: 'deepResearch.templates.literatureReview.label',
		descKey: 'deepResearch.templates.literatureReview.desc',
		isPro: true,
		systemGuidance:
			'Write an academic-style literature and note review. Map out the landscape, highlight consensus across sources, explicitly surface contradictions or methodological limitations, and identify open questions for future study. Cite every claim with [Ek].',
		sectionOutline: [
			'Scope & Landscape',
			'Major Themes & Consensus',
			'Debates, Contrasts & Limitations',
			'Open Questions & Next Directions',
		],
	},
	{
		id: 'decision-memo',
		labelKey: 'deepResearch.templates.decisionMemo.label',
		descKey: 'deepResearch.templates.decisionMemo.desc',
		isPro: true,
		systemGuidance:
			'Write a pragmatic decision memo. Clearly frame the decision, evaluate concrete options against evidence, list risks and unverified assumptions, and finish with a clear recommendation and next actions. Cite every claim with [Ek].',
		sectionOutline: [
			'Decision Context & Goal',
			'Options Evaluated',
			'Risks & Unverified Assumptions',
			'Recommended Decision & Next Steps',
		],
	},
	{
		id: 'custom',
		labelKey: 'deepResearch.templates.custom.label',
		descKey: 'deepResearch.templates.custom.desc',
		isPro: true,
		systemGuidance:
			'Follow the user-provided custom vault template structure strictly while grounding every factual claim in the provided evidence with inline [Ek] IDs.',
		sectionOutline: [],
	},
];

const MAX_CUSTOM_TEMPLATE_CHARS = 12_000;

/**
 * 템플릿 ID로 정의를 조회합니다. 알 수 없는 ID는 `'briefing'`으로 폴백합니다.
 */
export function getResearchTemplateDefinition(id: ResearchTemplateId): ResearchTemplateDefinition {
	return RESEARCH_TEMPLATES.find((tpl) => tpl.id === id) ?? RESEARCH_TEMPLATES[0];
}

/**
 * 볼트 내 커스텀 마크다운 템플릿 파일을 안전하게 읽습니다.
 */
export async function loadCustomResearchTemplate(
	app: App,
	rawPath: string,
): Promise<{ content: string; error?: string }> {
	const cleaned = rawPath.trim();
	if (!cleaned) {
		return { content: '', error: 'empty-path' };
	}

	const normalized = normalizePath(cleaned);
	if (normalized.startsWith('..') || normalized.includes('/../')) {
		return { content: '', error: 'invalid-path' };
	}

	const file = app.vault.getAbstractFileByPath(normalized);
	if (!(file instanceof TFile)) {
		return { content: '', error: 'not-found' };
	}

	const raw = await app.vault.read(file);
	return {
		content: raw.length > MAX_CUSTOM_TEMPLATE_CHARS ? raw.slice(0, MAX_CUSTOM_TEMPLATE_CHARS) : raw,
	};
}

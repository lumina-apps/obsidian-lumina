/**
 * researchTemplates.ts
 *
 * 딥리서치 내장 리포트 템플릿 5종(Free 2종 + Pro 3종)과 볼트 커스텀 `.md` 템플릿 로더입니다.
 */

import { TFile, normalizePath, type App } from 'obsidian';
import { t } from '../../../shared/locales/helpers';
import type { TranslationKeys } from '../../../shared/locales/locale.types';
import type { ResearchTemplateId } from '../../../shared/types/research.types';
import { isSensitiveConfigPath } from '../../../shared/utils/exclusions';
import { ensureFolderExists, hasVaultPathCollision, sanitizeFilePath } from '../../../shared/utils/fileUtils';
import {
	DEFAULT_RESEARCH_STARTER_FILENAME,
	DEFAULT_RESEARCH_STARTER_PATH,
	DEFAULT_RESEARCH_TEMPLATE_FOLDER,
	type ListVaultTemplatesOptions,
	listVaultTemplatesInFolder,
	resolveStarterTemplatePath,
} from '../../../shared/utils/vaultTemplateUtils';
import { hasExistingReferencesHeading } from '../writer/researchHeadingLabels';

/** 리서치 보고서 섹션 상세 명세 */
export interface ResearchSectionSpec {
	/** 기본 섹션 헤딩(보고서 언어로 자연스럽게 현지화하여 사용) */
	heading: string;
	/** 해당 섹션의 역할·필수 포함 내용·분량 기준 */
	guidance: string;
}

/** 리서치 템플릿 정의 */
export interface ResearchTemplateDefinition {
	id: ResearchTemplateId;
	labelKey: TranslationKeys;
	descKey: TranslationKeys;
	isPro: boolean;
	systemGuidance: string;
	sectionOutline: readonly string[];
	/** 섹션별 역할·분량·구성 명세 */
	sectionSpecs: readonly ResearchSectionSpec[];
	/** 플래너(하위 질문 분해) 단계 템플릿 지침 */
	plannerGuidance: string;
	/** 갭 분석 단계 템플릿 지침 */
	gapGuidance: string;
	/** Map-Reduce 배치 요약 단계 추출 관점 지침 */
	mapGuidance: string;
	/** Pro 인사이트(상충·지식 빈틈) 추출 단계 템플릿 지침 */
	insightGuidance: string;
	/** 본문 섹션과 하단 인사이트 콜아웃 간 중복 방지 지침 */
	bodyInsightOverlapRule?: string;
}

/** 내장 + 커스텀 리서치 템플릿 단일 진실 공급원 */
export const RESEARCH_TEMPLATES: readonly ResearchTemplateDefinition[] = [
	{
		id: 'briefing',
		labelKey: 'deepResearch.templates.briefing.label',
		descKey: 'deepResearch.templates.briefing.desc',
		isPro: false,
		systemGuidance:
			'Write a crisp, high-signal executive briefing. Lead with the answer and enforce strict brevity regardless of research depth: Executive Summary must be 3-5 tight bullets max, and each remaining section must stay within 1-2 short paragraphs or 3-5 concise bullets with zero padding or repetition. Cite every factual claim inline with its [Ek] evidence ID.',
		sectionOutline: [
			'Executive Summary',
			'Key Findings',
			'Supporting Details & Nuances',
			'Conclusion',
		],
		sectionSpecs: [
			{
				heading: 'Executive Summary',
				guidance: 'Direct answer and decision-relevant bottom line in 3-5 crisp bullet points.',
			},
			{
				heading: 'Key Findings',
				guidance: 'Most important evidence-backed takeaways in 3-5 tight bullets, prioritized by impact.',
			},
			{
				heading: 'Supporting Details & Nuances',
				guidance: 'Essential metrics, constraints, or caveats in 1-2 short paragraphs (skip minor tangents).',
			},
			{
				heading: 'Conclusion',
				guidance: 'Brief closing takeaway in 1 short paragraph or 2-3 action-oriented bullets.',
			},
		],
		plannerGuidance:
			'Prioritize high-signal sub-questions that directly answer the core question, decisive evidence/metrics, and key caveats or exceptions.',
		gapGuidance:
			'Only request follow-ups for missing headline facts, critical numbers, or decisive caveats; ignore minor background trivia.',
		mapGuidance:
			'Extract only headline answers, decisive facts/metrics, and critical caveats relevant to the briefing.',
		insightGuidance:
			'Surface only high-impact contradictions or missing facts that could change the executive bottom line.',
	},
	{
		id: 'comprehensive',
		labelKey: 'deepResearch.templates.comprehensive.label',
		descKey: 'deepResearch.templates.comprehensive.desc',
		isPro: false,
		systemGuidance:
			'Write a thorough, well-organized research report covering background context, every enabled sub-question in depth, cross-source synthesis, and practical takeaways. MANDATORY: Under the Detailed Analysis by Sub-Question section, create one dedicated ### Q{n}. <sub-question> subsection for EVERY enabled sub-question (do not skip or silently merge any); if a sub-question lacks sufficient evidence, explicitly state that evidence is insufficient rather than speculating. Cite every factual claim with [Ek].',
		sectionOutline: [
			'Executive Summary',
			'Background & Context',
			'Detailed Analysis by Sub-Question',
			'Synthesis & Takeaways',
		],
		sectionSpecs: [
			{
				heading: 'Executive Summary',
				guidance: 'Concise overview of the topic, key conclusions, and scope in 1-2 paragraphs or 4-6 bullets.',
			},
			{
				heading: 'Background & Context',
				guidance: 'Definitions, foundational context, and why the topic matters right now.',
			},
			{
				heading: 'Detailed Analysis by Sub-Question',
				guidance: 'Dedicated ### Q{n}. ... subsection for every enabled sub-question; explicitly note insufficient evidence instead of guessing.',
			},
			{
				heading: 'Synthesis & Takeaways',
				guidance: 'Cross-source synthesis connecting the sub-questions into practical takeaways.',
			},
		],
		plannerGuidance:
			'Decompose the topic into mutually exclusive, collectively exhaustive (MECE) sub-questions spanning context, mechanisms/evidence, and practical implications.',
		gapGuidance:
			'Identify which specific enabled sub-questions have thin, single-source, or missing evidence and target follow-up queries directly at them.',
		mapGuidance:
			'Extract detailed facts, statistics, examples, and definitions, explicitly tagging which sub-question each point supports.',
		insightGuidance:
			'Identify meaningful disagreements across sources and sub-questions that remain weakly supported or unanswered.',
	},
	{
		id: 'comparison',
		labelKey: 'deepResearch.templates.comparison.label',
		descKey: 'deepResearch.templates.comparison.desc',
		isPro: true,
		systemGuidance:
			'Produce a structured comparative analysis. Include a concise Markdown comparison table across explicit criteria, pros/cons for each option, trade-offs, and scenario-based recommendations. TABLE RULES: Keep the table compact for narrow Obsidian panes and mobile (at most 5 columns, concise phrases of ~15 words max per cell). NEVER guess or fabricate unsupported cells — explicitly mark missing evidence as "Unverified" (localized into the report language, e.g. "미확인"). Cite every factual cell/claim with [Ek].',
		sectionOutline: [
			'Overview & Comparison Criteria',
			'Comparison Matrix',
			'Detailed Option Breakdown (Pros & Cons)',
			'Recommendations by Scenario',
		],
		sectionSpecs: [
			{
				heading: 'Overview & Comparison Criteria',
				guidance: 'Define the candidate options and explicit evaluation criteria used for comparison.',
			},
			{
				heading: 'Comparison Matrix',
				guidance: 'Compact Markdown table (<= 5 columns, concise cell phrases, [Ek] per factual cell, localized "Unverified" when unsupported).',
			},
			{
				heading: 'Detailed Option Breakdown (Pros & Cons)',
				guidance: 'Per-option strengths, drawbacks, notable limitations, and core trade-offs.',
			},
			{
				heading: 'Recommendations by Scenario',
				guidance: 'Concrete "choose X when..." guidance mapped to distinct user needs or constraints.',
			},
		],
		plannerGuidance:
			'Structure sub-questions along candidate options multiplied by explicit comparison criteria (e.g., capability, performance, cost, maturity, ecosystem, and trade-offs).',
		gapGuidance:
			'Check for asymmetric coverage where an evaluation criterion is supported for one option but missing for another, and generate targeted queries to fill those matrix cells.',
		mapGuidance:
			'Extract comparable attributes, benchmarks, pricing/costs, strengths, weaknesses, and constraints per option so matrix cells stay accurate.',
		insightGuidance:
			'Flag conflicting benchmarks/claims between options and list comparison criteria or cells that lack verified evidence.',
	},
	{
		id: 'literature-review',
		labelKey: 'deepResearch.templates.literatureReview.label',
		descKey: 'deepResearch.templates.literatureReview.desc',
		isPro: true,
		systemGuidance:
			'Write an academic-style literature and note review. Map out the landscape, highlight consensus across sources, explicitly surface contradictions or methodological limitations, and identify open questions for future study. SOURCE CREDIBILITY: Use source `type` and `domain` metadata to clearly distinguish primary/authoritative sources (peer-reviewed papers, official documentation/specs, primary datasets) from secondary commentary, blogs, or personal vault notes, and weigh claims accordingly. Cite every claim with [Ek].',
		sectionOutline: [
			'Scope & Landscape',
			'Major Themes & Consensus',
			'Debates, Contrasts & Limitations',
			'Open Questions & Next Directions',
		],
		sectionSpecs: [
			{
				heading: 'Scope & Landscape',
				guidance: 'Summarize the source pool (primary vs secondary/vault notes) and map the research landscape.',
			},
			{
				heading: 'Major Themes & Consensus',
				guidance: 'Synthesize recurring themes supported across multiple credible sources.',
			},
			{
				heading: 'Debates, Contrasts & Limitations',
				guidance: 'Analyze differing assumptions, methodological limits, and source credibility differences in narrative form.',
			},
			{
				heading: 'Open Questions & Next Directions',
				guidance: 'Frame substantive unanswered research questions and promising next investigation angles.',
			},
		],
		plannerGuidance:
			'Decompose into foundational landscape/definitions, areas of empirical consensus, active debates/limitations, and open research questions.',
		gapGuidance:
			'Prioritize missing primary sources, peer-reviewed or official documentation, counter-arguments, and methodological critiques.',
		mapGuidance:
			'Extract core theses, empirical findings, methodology limits, source-type/authority cues, and explicit agreements or disagreements.',
		insightGuidance:
			'Focus on substantive theoretical/empirical disagreements (citing source titles) and under-researched methodological or primary-source gaps.',
		bodyInsightOverlapRule:
			'NOTE ON INSIGHT CALLOUTS: A compact structured summary callout of source conflicts and knowledge gaps may be appended below the report. Do NOT repeat a bare checklist; in "Debates, Contrasts & Limitations" and "Open Questions & Next Directions", provide deeper narrative synthesis, methodological context, and source-credibility weighting.',
	},
	{
		id: 'decision-memo',
		labelKey: 'deepResearch.templates.decisionMemo.label',
		descKey: 'deepResearch.templates.decisionMemo.desc',
		isPro: true,
		systemGuidance:
			'Write a pragmatic RFC/ADR-style decision memo. Clearly frame the decision goal, hard constraints, and explicit evaluation criteria; evaluate concrete options including a Status Quo / Do Nothing baseline where applicable; assess risks, reversibility (one-way vs two-way door), and unverified assumptions; and finish with a clear recommendation, prioritized next steps, and concrete revisit triggers (conditions that warrant reconsidering the decision). Cite every claim with [Ek].',
		sectionOutline: [
			'Decision Context & Goal',
			'Options Evaluated',
			'Risks & Unverified Assumptions',
			'Recommended Decision & Next Steps',
		],
		sectionSpecs: [
			{
				heading: 'Decision Context & Goal',
				guidance: 'Decision statement, hard constraints, explicit evaluation criteria, and stakeholders/impact.',
			},
			{
				heading: 'Options Evaluated',
				guidance: 'Concrete options scored against criteria, explicitly including a Status Quo / Do Nothing baseline where applicable.',
			},
			{
				heading: 'Risks & Unverified Assumptions',
				guidance: 'Key risks with impact/mitigation, reversibility (one-way vs two-way door), and unverified assumptions.',
			},
			{
				heading: 'Recommended Decision & Next Steps',
				guidance: 'Recommended option, prioritized action steps, and concrete revisit triggers (signals to re-evaluate).',
			},
		],
		plannerGuidance:
			'Decompose into decision constraints/criteria, viable options including status-quo/do-nothing costs, risks/reversibility, and validation of critical assumptions.',
		gapGuidance:
			'Target decision-blocking unknowns: hidden costs, implementation risks, reversibility limits, and consequences of doing nothing.',
		mapGuidance:
			'Extract facts on constraints, option costs/benefits, status-quo baselines, risks, reversibility, and evidence validating or invalidating assumptions.',
		insightGuidance:
			'Highlight conflicting risk/benefit evidence and decision-blocking unverified assumptions.',
		bodyInsightOverlapRule:
			'NOTE ON INSIGHT CALLOUTS: A compact structured summary callout of source conflicts and knowledge gaps may be appended below the report. Do NOT duplicate a bare checklist; in "Risks & Unverified Assumptions", focus on impact severity, mitigation options, and reversibility.',
	},
	{
		id: 'custom',
		labelKey: 'deepResearch.templates.custom.label',
		descKey: 'deepResearch.templates.custom.desc',
		isPro: true,
		systemGuidance:
			'Follow the user-provided custom vault template structure strictly while grounding every factual claim in the provided evidence with inline [Ek] IDs.',
		sectionOutline: [],
		sectionSpecs: [],
		plannerGuidance:
			'Design distinct sub-questions so that every major section in the user custom template has dedicated, concrete evidence to draw from.',
		gapGuidance:
			'Check whether every major section in the user custom template has sufficient supporting evidence, and propose follow-up queries for uncovered sections.',
		mapGuidance:
			'Extract key facts, statistics, quotes, and disagreements mapped to the sections requested by the user custom template.',
		insightGuidance:
			'Identify genuine contradictions across sources and gaps relevant to the sections of the user custom template.',
	},
];

const MAX_CUSTOM_TEMPLATE_CHARS = 12_000;
const FRONTMATTER_BLOCK_RE = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;

/** 커스텀 리서치 템플릿 경로 검증 오류 코드 */
export type CustomResearchTemplateError = 'empty-path' | 'invalid-path' | 'not-found';

/** 커스텀 리서치 템플릿 경로 검증 결과 */
export type ResearchTemplateValidationResult =
	| { ok: true; normalizedPath: string }
	| { ok: false; error: CustomResearchTemplateError; normalizedPath: string };

/**
 * 템플릿 ID로 정의를 조회합니다. 알 수 없는 ID는 `'briefing'`으로 폴백합니다.
 */
export function getResearchTemplateDefinition(id: ResearchTemplateId): ResearchTemplateDefinition {
	return RESEARCH_TEMPLATES.find((tpl) => tpl.id === id) ?? RESEARCH_TEMPLATES[0];
}

/**
 * 볼트 내 커스텀 마크다운(`.md`) 템플릿 경로의 유효성과 보안을 동기적으로 검사합니다.
 */
export function validateCustomResearchTemplatePath(
	app: App,
	rawPath: string,
): ResearchTemplateValidationResult {
	const cleaned = rawPath.trim();
	if (!cleaned) {
		return { ok: false, error: 'empty-path', normalizedPath: '' };
	}

	const normalized = normalizePath(cleaned);
	if (
		normalized.startsWith('..') ||
		normalized.includes('/../') ||
		isSensitiveConfigPath(normalized, app?.vault?.configDir)
	) {
		return { ok: false, error: 'invalid-path', normalizedPath: normalized };
	}

	const file = app?.vault?.getAbstractFileByPath?.(normalized);
	if (!(file instanceof TFile) || (file.extension ?? '').toLowerCase() !== 'md') {
		return { ok: false, error: 'not-found', normalizedPath: normalized };
	}

	return { ok: true, normalizedPath: normalized };
}

/**
 * 볼트 내 커스텀 마크다운 템플릿 파일을 안전하게 읽습니다.
 */
export async function loadCustomResearchTemplate(
	app: App,
	rawPath: string,
): Promise<{ content: string; error?: CustomResearchTemplateError }> {
	const validation = validateCustomResearchTemplatePath(app, rawPath);
	if (!validation.ok) {
		return { content: '', error: validation.error };
	}

	const file = app.vault.getAbstractFileByPath(validation.normalizedPath);
	if (!(file instanceof TFile)) {
		return { content: '', error: 'not-found' };
	}

	const raw = await app.vault.read(file);
	return {
		content: raw.length > MAX_CUSTOM_TEMPLATE_CHARS ? raw.slice(0, MAX_CUSTOM_TEMPLATE_CHARS) : raw,
	};
}

/**
 * 마크다운 본문 선행 YAML 프론트매터(`--- ... ---`)를 제거합니다.
 */
export function stripLeadingFrontmatter(markdown: string): string {
	return markdown.replace(FRONTMATTER_BLOCK_RE, '');
}

const CUSTOM_HEADING_RE = /^#{2,3}\s+(.+?)\s*#*$/gm;

/**
 * 커스텀 리서치 템플릿 본문에서 H2/H3 섹션 헤딩 목록을 추출합니다.
 * 선행 YAML 프론트매터와 참고 자료 계열 헤딩은 제외하고 중복을 제거합니다.
 */
export function extractCustomTemplateHeadings(
	markdown: string,
	maxHeadings: number = 10,
): string[] {
	const body = stripLeadingFrontmatter(markdown);
	const seen = new Set<string>();
	const headings: string[] = [];

	CUSTOM_HEADING_RE.lastIndex = 0;
	let match: RegExpExecArray | null;
	while ((match = CUSTOM_HEADING_RE.exec(body)) !== null) {
		const heading = match[1].trim();
		if (!heading) continue;
		if (hasExistingReferencesHeading(`## ${heading}`)) continue;
		const key = heading.toLowerCase();
		if (seen.has(key)) continue;
		seen.add(key);
		headings.push(heading);
		if (headings.length >= maxHeadings) break;
	}

	return headings;
}

/**
 * 딥리서치용 스타터 커스텀 `.md` 템플릿 문자열을 현재 언어 설정에 맞춰 생성합니다.
 * `{{var}}` 치환 문법 대신 섹션 헤딩과 간결한 LLM 작성 가이드로 구성합니다.
 */
export function buildStarterResearchTemplateMarkdown(): string {
	return [
		`## ${t('deepResearch.templates.starter.summaryHeading')}`,
		t('deepResearch.templates.starter.summaryGuide'),
		'',
		`## ${t('deepResearch.templates.starter.backgroundHeading')}`,
		t('deepResearch.templates.starter.backgroundGuide'),
		'',
		`## ${t('deepResearch.templates.starter.comparisonHeading')}`,
		t('deepResearch.templates.starter.comparisonGuide'),
		'',
		`## ${t('deepResearch.templates.starter.findingsHeading')}`,
		t('deepResearch.templates.starter.findingsGuide'),
		'',
		`## ${t('deepResearch.templates.starter.risksHeading')}`,
		t('deepResearch.templates.starter.risksGuide'),
		'',
		`## ${t('deepResearch.templates.starter.actionsHeading')}`,
		t('deepResearch.templates.starter.actionsGuide'),
	].join('\n');
}

/**
 * 딥리서치 커스텀 템플릿 폴더 설정을 반영한 스타터 템플릿 생성 경로를 계산합니다.
 * 폴더가 비어 있으면 전용 하위 폴더(`Templates/DeepResearch/`)를 기본으로 사용합니다.
 */
export function resolveStarterResearchTemplatePath(
	customTemplateFolder?: string,
	app?: App,
): string {
	return resolveStarterTemplatePath(
		customTemplateFolder,
		DEFAULT_RESEARCH_TEMPLATE_FOLDER,
		DEFAULT_RESEARCH_STARTER_FILENAME,
		app,
	);
}

/**
 * 볼트에 딥리서치 스타터 커스텀 템플릿 `.md` 파일을 생성합니다 (경로 충돌 시 `_2.md` 등으로 안전 생성).
 */
export async function createStarterResearchTemplateFile(
	app: App,
	preferredPath = DEFAULT_RESEARCH_STARTER_PATH,
): Promise<TFile> {
	const rawSafe =
		sanitizeFilePath(preferredPath, true, app) || DEFAULT_RESEARCH_STARTER_PATH;
	const safePath = rawSafe.toLowerCase().endsWith('.md') ? rawSafe : `${rawSafe}.md`;
	const dotIdx = safePath.lastIndexOf('.');
	const stem = dotIdx > 0 ? safePath.slice(0, dotIdx) : safePath;

	let candidate = normalizePath(safePath);
	let counter = 2;
	while (hasVaultPathCollision(app, candidate) && counter <= 100) {
		candidate = normalizePath(`${stem}_${counter}.md`);
		counter++;
	}

	await ensureFolderExists(app, candidate);
	return await app.vault.create(candidate, `${buildStarterResearchTemplateMarkdown()}\n`);
}

/**
 * 지정된 볼트 폴더 내의 마크다운(`.md`) 커스텀 템플릿 파일 목록을 경로순으로 조회합니다.
 */
export function listCustomResearchTemplatesInFolder(
	app: App,
	folderPath: string,
	options?: ListVaultTemplatesOptions,
): TFile[] {
	return listVaultTemplatesInFolder(app, folderPath, options);
}

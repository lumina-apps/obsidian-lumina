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
import { ensureFolderExists, sanitizeFilePath } from '../../../shared/utils/fileUtils';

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
 * 볼트에 딥리서치 스타터 커스텀 템플릿 `.md` 파일을 생성합니다 (경로 충돌 시 `_2.md` 등으로 안전 생성).
 */
export async function createStarterResearchTemplateFile(
	app: App,
	preferredPath = 'Templates/Lumina Research Template.md',
): Promise<TFile> {
	const rawSafe =
		sanitizeFilePath(preferredPath, true, app) || 'Templates/Lumina Research Template.md';
	const safePath = rawSafe.toLowerCase().endsWith('.md') ? rawSafe : `${rawSafe}.md`;
	const dotIdx = safePath.lastIndexOf('.');
	const stem = dotIdx > 0 ? safePath.slice(0, dotIdx) : safePath;

	let candidate = normalizePath(safePath);
	let counter = 2;
	while (app.vault.getAbstractFileByPath(candidate) !== null && counter <= 100) {
		candidate = normalizePath(`${stem}_${counter}.md`);
		counter++;
	}

	await ensureFolderExists(app, candidate);
	return await app.vault.create(candidate, `${buildStarterResearchTemplateMarkdown()}\n`);
}

/**
 * 지정된 볼트 폴더 내의 마크다운(`.md`) 커스텀 템플릿 파일 목록을 경로순으로 조회합니다.
 */
export function listCustomResearchTemplatesInFolder(app: App, folderPath: string): TFile[] {
	const trimmed = folderPath.trim();
	if (!trimmed) return [];
	const normalizedFolder = sanitizeFilePath(trimmed, false, app);
	if (!normalizedFolder || isSensitiveConfigPath(normalizedFolder, app?.vault?.configDir)) {
		return [];
	}

	const prefix = `${normalizedFolder.toLowerCase()}/`;
	const files = app.vault?.getMarkdownFiles?.() ?? [];
	return files
		.filter((file) => {
			const norm = normalizePath(file.path).toLowerCase();
			return norm.startsWith(prefix) && !isSensitiveConfigPath(file.path, app?.vault?.configDir);
		})
		.sort((a, b) => a.path.localeCompare(b.path));
}

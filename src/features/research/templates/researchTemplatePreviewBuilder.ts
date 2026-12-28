/**
 * researchTemplatePreviewBuilder.ts
 *
 * 딥리서치 템플릿 선택 시 LLM·웹 검색 호출 전에 예상 보고서 구조, 프론트매터 칩,
 * 실제 citationVerifier 출력과 일치하는 인용(`[[노트명]]` / `[1]`) 및 커스텀 `.md` 템플릿 원문을
 * 미리보기 모델로 조립합니다.
 */

import type { App } from 'obsidian';
import { t } from '../../../shared/locales/helpers';
import type {
	ResearchDepth,
	ResearchScope,
	ResearchTemplateId,
} from '../../../shared/types/research.types';
import { extractRenderedTemplateFrontmatter } from '../../../shared/utils/vaultTemplateUtils';
import { resolveResearchHeadingLabels } from '../writer/researchHeadingLabels';
import {
	type CustomResearchTemplateError,
	buildStarterResearchTemplateMarkdown,
	getResearchTemplateDefinition,
	loadCustomResearchTemplate,
	stripLeadingFrontmatter,
	validateCustomResearchTemplatePath,
} from './researchTemplates';

/** 딥리서치 템플릿 구조 미리보기 모델 */
export interface ResearchTemplatePreviewModel {
	/** 대상 템플릿 ID */
	templateId: ResearchTemplateId;
	/** Pro 전용 템플릿 여부 */
	isPro: boolean;
	/** 주요 H2 섹션 개수 */
	sectionCount: number;
	/** 저장 시 자동 삽입되는 YAML 프론트매터 칩 요약 */
	frontmatterChips: string[];
	/** 렌더링 미리보기용 마크다운 본문 */
	markdownBody: string;
	/** 커스텀 템플릿 원문 (프론트매터 포함) */
	rawTemplateText?: string;
	/** 볼트 내 실제 커스텀 템플릿 파일을 로드했는지 여부 */
	isCustomVaultFile: boolean;
	/** 로드된/지정된 커스텀 템플릿 경로 */
	customFilePath?: string;
	/** 커스텀 템플릿 경로 검증 오류 메시지 */
	customFileError?: string;
}

const H2_HEADING_RE = /^##\s+\S/gm;

function countH2Sections(markdown: string): number {
	const matches = markdown.match(H2_HEADING_RE);
	return matches ? matches.length : 0;
}

function buildFrontmatterChips(
	templateId: ResearchTemplateId,
	scope: ResearchScope,
	depth: ResearchDepth,
): string[] {
	return [
		`research_template: ${templateId}`,
		`research_scope: ${scope}`,
		`research_depth: ${depth}`,
		'tags: #deep-research',
	];
}

function buildCitationExample(scope: ResearchScope, responseLanguage?: string): {
	inlineCitation: string;
	vaultCite: string;
	webCite: string;
	referencesBlock: string;
} {
	const vaultNote = t('deepResearch.preview.sampleVaultNote');
	const webSource = t('deepResearch.preview.sampleWebSource');
	const vaultCite = `[[${vaultNote}]]`;
	const webCite = '[1]';

	const labels = resolveResearchHeadingLabels(responseLanguage);
	const referencesHeading = `## ${labels.references}`;
	const vaultNotesHeading = `### ${labels.vaultNotes}`;
	const webSourcesHeading = `### ${labels.webSources}`;

	if (scope === 'vault') {
		return {
			inlineCitation: vaultCite,
			vaultCite,
			webCite: vaultCite,
			referencesBlock: [
				referencesHeading,
				vaultNotesHeading,
				`- ${vaultCite}`,
			].join('\n'),
		};
	}

	if (scope === 'web') {
		return {
			inlineCitation: webCite,
			vaultCite: webCite,
			webCite,
			referencesBlock: [
				referencesHeading,
				webSourcesHeading,
				`1. [${webSource}](https://example.com) — example.com`,
			].join('\n'),
		};
	}

	return {
		inlineCitation: `${vaultCite} ${webCite}`,
		vaultCite,
		webCite,
		referencesBlock: [
			referencesHeading,
			vaultNotesHeading,
			`- ${vaultCite}`,
			webSourcesHeading,
			`1. [${webSource}](https://example.com) — example.com`,
		].join('\n'),
	};
}

function buildInsightCalloutsPreview(responseLanguage?: string): string {
	const labels = resolveResearchHeadingLabels(responseLanguage);
	return [
		`> [!warning] ${labels.potentialConflicts}`,
		`> - ${t('deepResearch.preview.sampleConflict')}`,
		'',
		`> [!info] ${labels.knowledgeGaps}`,
		`> - ${t('deepResearch.preview.sampleGap')}`,
	].join('\n');
}

function buildCustomFrontmatterChips(
	baseChips: string[],
	rawContent: string,
	scope: ResearchScope,
	depth: ResearchDepth,
): string[] {
	const customFm = extractRenderedTemplateFrontmatter(rawContent, {
		title: 'Sample Report',
		topic: 'Sample Topic',
		date: new Date().toISOString().slice(0, 10),
		scope,
		depth,
		template: 'custom',
	});
	if (!customFm) return baseChips;

	const chips = [...baseChips];
	const existing = new Set(chips);
	for (const [key, val] of Object.entries(customFm)) {
		if (val === undefined || val === null) continue;
		if (key === 'tags') {
			const tagList = Array.isArray(val) ? val : String(val).split(/[\s,]+/);
			for (const rawTag of tagList) {
				const tag = String(rawTag).trim().replace(/^#/, '');
				if (!tag || tag === 'deep-research') continue;
				const chip = `tags: #${tag}`;
				if (!existing.has(chip)) {
					existing.add(chip);
					chips.push(chip);
				}
			}
			continue;
		}
		if (key === 'research_template' || key === 'research_scope' || key === 'research_depth') {
			continue;
		}
		const summary = Array.isArray(val)
			? `${key}: [${val.length}]`
			: typeof val === 'object'
				? `${key}: {...}`
				: `${key}: ${String(val)}`;
		if (!existing.has(summary)) {
			existing.add(summary);
			chips.push(summary);
		}
	}
	return chips;
}

/**
 * 커스텀 리서치 템플릿 경로 검증 오류 코드를 사용자 표시 문구로 변환합니다.
 */
export function formatCustomResearchTemplateError(
	error: CustomResearchTemplateError,
	normalizedPath?: string,
): string {
	if (error === 'empty-path') {
		return t('deepResearch.errors.customTemplateMissing');
	}
	if (error === 'invalid-path') {
		return t('deepResearch.errors.customTemplateInvalid', {
			path: normalizedPath ?? '',
		});
	}
	return t('deepResearch.errors.customTemplateNotFound', {
		path: normalizedPath ?? '',
	});
}

/**
 * 내장 딥리서치 템플릿 5종(또는 커스텀 스타터 샘플)의 미리보기 모델을 동기적으로 생성합니다.
 */
export function buildBuiltinResearchTemplatePreview(
	templateId: ResearchTemplateId,
	options?: {
		scope?: ResearchScope;
		depth?: ResearchDepth;
		isPro?: boolean;
		responseLanguage?: string;
	},
): ResearchTemplatePreviewModel {
	const def = getResearchTemplateDefinition(templateId);
	const scope: ResearchScope = options?.scope ?? 'vault';
	const depth: ResearchDepth = options?.depth ?? 'quick';
	const includeInsights = Boolean(options?.isPro || def.isPro);
	const frontmatterChips = buildFrontmatterChips(templateId, scope, depth);
	const cite = buildCitationExample(scope, options?.responseLanguage);

	let markdownBody: string;
	let rawTemplateText: string | undefined;
	let sectionCount = def.sectionOutline.length;

	switch (templateId) {
		case 'briefing':
			markdownBody = [
				`## ${t('deepResearch.preview.headings.executiveSummary')}`,
				`${t('deepResearch.preview.sampleBriefingSummary')} ${cite.inlineCitation}`,
				'',
				`## ${t('deepResearch.preview.headings.keyFindings')}`,
				`- ${t('deepResearch.preview.sampleBriefingFinding')} ${cite.vaultCite}`,
				'',
				`## ${t('deepResearch.preview.headings.supportingDetails')}`,
				`${t('deepResearch.preview.sampleBriefingDetail')} ${cite.webCite}`,
				'',
				`## ${t('deepResearch.preview.headings.conclusion')}`,
				t('deepResearch.preview.sampleBriefingConclusion'),
			].join('\n');
			break;

		case 'comprehensive':
			markdownBody = [
				`## ${t('deepResearch.preview.headings.executiveSummary')}`,
				`${t('deepResearch.preview.sampleBriefingSummary')} ${cite.inlineCitation}`,
				'',
				`## ${t('deepResearch.preview.headings.backgroundContext')}`,
				`${t('deepResearch.preview.sampleBriefingDetail')} ${cite.vaultCite}`,
				'',
				`## ${t('deepResearch.preview.headings.detailedAnalysis')}`,
				`### Q1. ${t('deepResearch.preview.sampleBriefingFinding')}`,
				`${t('deepResearch.preview.sampleBriefingDetail')} ${cite.webCite}`,
				'',
				`## ${t('deepResearch.preview.headings.synthesisTakeaways')}`,
				t('deepResearch.preview.sampleBriefingConclusion'),
			].join('\n');
			break;

		case 'comparison':
			markdownBody = [
				`## ${t('deepResearch.preview.headings.compOverview')}`,
				`${t('deepResearch.preview.sampleCompOverview')} ${cite.inlineCitation}`,
				'',
				`## ${t('deepResearch.preview.headings.compMatrix')}`,
				`| ${t('deepResearch.preview.tableCriterion')} | ${t('deepResearch.preview.tableOptionA')} | ${t('deepResearch.preview.tableOptionB')} |`,
				'| --- | --- | --- |',
				`| ${t('deepResearch.preview.tableFit')} | ${t('deepResearch.preview.sampleCompOptionA')} ${cite.vaultCite} | ${t('deepResearch.preview.sampleCompOptionB')} ${cite.webCite} |`,
				'',
				`## ${t('deepResearch.preview.headings.compBreakdown')}`,
				`- ${t('deepResearch.preview.sampleCompTradeoff')} ${cite.inlineCitation}`,
				'',
				`## ${t('deepResearch.preview.headings.compRecommendations')}`,
				t('deepResearch.preview.sampleCompRec'),
			].join('\n');
			break;

		case 'literature-review':
			markdownBody = [
				`## ${t('deepResearch.preview.headings.litScope')}`,
				`${t('deepResearch.preview.sampleLitScope')} ${cite.inlineCitation}`,
				'',
				`## ${t('deepResearch.preview.headings.litConsensus')}`,
				`- ${t('deepResearch.preview.sampleLitConsensus')} ${cite.vaultCite}`,
				'',
				`## ${t('deepResearch.preview.headings.litDebates')}`,
				`- ${t('deepResearch.preview.sampleLitDebate')} ${cite.webCite}`,
				'',
				`## ${t('deepResearch.preview.headings.litOpenQuestions')}`,
				`- ${t('deepResearch.preview.sampleLitOpen')}`,
			].join('\n');
			break;

		case 'decision-memo':
			markdownBody = [
				`## ${t('deepResearch.preview.headings.decContext')}`,
				`${t('deepResearch.preview.sampleDecContext')} ${cite.inlineCitation}`,
				'',
				`## ${t('deepResearch.preview.headings.decOptions')}`,
				`- ${t('deepResearch.preview.sampleDecOptions')} ${cite.vaultCite}`,
				'',
				`## ${t('deepResearch.preview.headings.decRisks')}`,
				`- ${t('deepResearch.preview.sampleDecRisks')} ${cite.webCite}`,
				'',
				`## ${t('deepResearch.preview.headings.decRecommendation')}`,
				`- ${t('deepResearch.preview.sampleDecRec')}`,
			].join('\n');
			break;

		case 'custom':
		default: {
			rawTemplateText = buildStarterResearchTemplateMarkdown();
			markdownBody = rawTemplateText;
			sectionCount = countH2Sections(rawTemplateText);
			break;
		}
	}

	const sections: string[] = [markdownBody];
	if (templateId !== 'custom') {
		if (includeInsights) {
			sections.push(buildInsightCalloutsPreview(options?.responseLanguage));
		}
		sections.push(cite.referencesBlock);
	}

	return {
		templateId,
		isPro: def.isPro,
		sectionCount,
		frontmatterChips,
		markdownBody: sections.join('\n\n'),
		rawTemplateText,
		isCustomVaultFile: false,
	};
}

/**
 * 커스텀 딥리서치 템플릿 원문 문자열로부터 실시간 미리보기용 본문·프론트매터 칩·섹션 개수를 계산합니다.
 */
export function buildRenderedResearchCustomTemplatePreview(
	rawContent: string,
	options: {
		baseFrontmatterChips: string[];
		scope: ResearchScope;
		depth: ResearchDepth;
	},
): {
	markdownBody: string;
	frontmatterChips: string[];
	sectionCount: number;
} {
	const bodyOnly = stripLeadingFrontmatter(rawContent).trim() || rawContent.trim();
	const frontmatterChips = buildCustomFrontmatterChips(
		options.baseFrontmatterChips,
		rawContent,
		options.scope,
		options.depth,
	);
	return {
		markdownBody: bodyOnly,
		frontmatterChips,
		sectionCount: countH2Sections(bodyOnly),
	};
}

/**
 * 권한 및 커스텀 템플릿 경로를 반영해 비동기 미리보기 모델을 생성합니다.
 * 무료 사용자는 커스텀 템플릿 미리보기 시 볼트 파일을 읽지 않고 스타터 예시만 반환합니다.
 */
export async function resolveResearchTemplatePreviewModel(
	app: App,
	params: {
		templateId: ResearchTemplateId;
		isPro: boolean;
		customTemplatePath?: string;
		scope?: ResearchScope;
		depth?: ResearchDepth;
		responseLanguage?: string;
	},
): Promise<ResearchTemplatePreviewModel> {
	const fallback = buildBuiltinResearchTemplatePreview(params.templateId, {
		scope: params.scope,
		depth: params.depth,
		isPro: params.isPro,
		responseLanguage: params.responseLanguage,
	});

	if (params.templateId !== 'custom' || !params.isPro) {
		return fallback;
	}

	const rawPath = (params.customTemplatePath ?? '').trim();
	const validation = validateCustomResearchTemplatePath(app, rawPath);
	if (!validation.ok) {
		return {
			...fallback,
			customFilePath: validation.normalizedPath || undefined,
			customFileError: formatCustomResearchTemplateError(
				validation.error,
				validation.normalizedPath,
			),
		};
	}

	const loaded = await loadCustomResearchTemplate(app, validation.normalizedPath);
	if (loaded.error) {
		return {
			...fallback,
			customFilePath: validation.normalizedPath,
			customFileError: formatCustomResearchTemplateError(loaded.error, validation.normalizedPath),
		};
	}

	const rendered = buildRenderedResearchCustomTemplatePreview(loaded.content, {
		baseFrontmatterChips: fallback.frontmatterChips,
		scope: params.scope ?? 'vault',
		depth: params.depth ?? 'quick',
	});
	return {
		templateId: 'custom',
		isPro: true,
		sectionCount: rendered.sectionCount,
		frontmatterChips: rendered.frontmatterChips,
		markdownBody: rendered.markdownBody,
		rawTemplateText: loaded.content,
		isCustomVaultFile: true,
		customFilePath: validation.normalizedPath,
	};
}

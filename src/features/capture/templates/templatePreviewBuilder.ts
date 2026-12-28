/**
 * templatePreviewBuilder.ts
 *
 * Source-to-Note 출력 템플릿 선택 시 LLM 호출 전에 예상 노트 구조와
 * 프론트매터 속성, 커스텀 볼트 `.md` 템플릿 원문을 미리보기 모델로 조립합니다.
 */

import type { App } from 'obsidian';
import { t } from '../../../shared/locales/helpers';
import type { CaptureSourceItem, CaptureTemplateId } from '../../../shared/types/capture.types';
import { formatTimestampSec } from '../extractors/youtubeExtractor';
import { getCaptureTemplateDefinition } from './captureTemplates';
import {
	buildStarterCustomTemplateMarkdown,
	extractCustomTemplateFrontmatter,
	loadVaultTemplateContent,
	validateVaultTemplatePath,
} from './customTemplateResolver';

/** 템플릿 구조 미리보기 모델 */
export interface TemplatePreviewModel {
	/** 대상 템플릿 ID */
	templateId: CaptureTemplateId;
	/** Pro 전용 템플릿 여부 */
	isPro: boolean;
	/** LLM 호출 여부 */
	usesLlm: boolean;
	/** 예상 YAML 프론트매터 속성 맵 */
	frontmatterPreview: Record<string, unknown>;
	/** 미리보기용 마크다운 본문 */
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

const FRONTMATTER_BLOCK_RE = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;

function formatTodayDate(now: Date = new Date()): string {
	const yyyy = now.getFullYear();
	const mm = String(now.getMonth() + 1).padStart(2, '0');
	const dd = String(now.getDate()).padStart(2, '0');
	return `${yyyy}-${mm}-${dd}`;
}

function resolveSampleMeta(
	sampleSource?: CaptureSourceItem,
	secondarySource?: CaptureSourceItem,
): {
	title: string;
	author: string;
	sourceRef: string;
	sourceType: string;
	secondaryTitle: string;
	durationLabel: string;
	pagesLabel: string;
} {
	const title = sampleSource?.metadata?.title?.trim() || sampleSource?.label?.trim() || t('sourceCapture.preview.sampleTitle');
	const author = sampleSource?.metadata?.author?.trim() || t('sourceCapture.preview.sampleAuthor');
	const sourceRef = sampleSource?.vaultPath || sampleSource?.input || 'https://example.com/source';
	const sourceType = secondarySource ? 'multi-source' : (sampleSource?.type ?? 'web');
	const secondaryTitle =
		secondarySource?.metadata?.title?.trim() ||
		secondarySource?.label?.trim() ||
		t('sourceCapture.preview.sampleSecondTitle');
	const durationLabel =
		typeof sampleSource?.metadata?.durationSec === 'number' && sampleSource.metadata.durationSec > 0
			? formatTimestampSec(sampleSource.metadata.durationSec)
			: '12:30';
	const pagesLabel =
		typeof sampleSource?.metadata?.numPages === 'number' && sampleSource.metadata.numPages > 0
			? `${sampleSource.metadata.numPages}`
			: '18';

	return {
		title,
		author,
		sourceRef,
		sourceType,
		secondaryTitle,
		durationLabel,
		pagesLabel,
	};
}

function buildFrontmatterPreviewForTemplate(
	templateId: CaptureTemplateId,
	meta: ReturnType<typeof resolveSampleMeta>,
): Record<string, unknown> {
	const base: Record<string, unknown> = {
		title: templateId === 'atomic' ? t('sourceCapture.preview.atomicClaimTitle') : meta.title,
		created: formatTodayDate(),
		source_type: meta.sourceType,
		source: meta.sourceRef,
		tags: ['source-capture'],
	};

	if (templateId === 'paper') {
		base.type = 'paper-review';
		base.tags = ['source-capture', 'paper-review'];
	} else if (templateId === 'comparison') {
		base.type = 'comparison';
		base.tags = ['source-capture', 'comparison'];
	} else if (templateId === 'atomic') {
		base.type = 'atomic-note';
		base.tags = ['source-capture', 'evergreen'];
	}
	return base;
}

/**
 * 내장 템플릿(또는 커스텀 스타터 샘플)의 구조 미리보기 모델을 동기적으로 생성합니다.
 */
export function buildBuiltinTemplatePreview(
	templateId: CaptureTemplateId,
	options?: {
		sampleSource?: CaptureSourceItem;
		secondarySource?: CaptureSourceItem;
	},
): TemplatePreviewModel {
	const def = getCaptureTemplateDefinition(templateId);
	const meta = resolveSampleMeta(options?.sampleSource, options?.secondarySource);
	const frontmatterPreview = buildFrontmatterPreviewForTemplate(templateId, meta);

	let markdownBody: string;
	let rawTemplateText: string | undefined;

	switch (templateId) {
		case 'clipping':
			markdownBody = [
				`# ${meta.title}`,
				'',
				`> [!info] ${meta.title}`,
				`> - Source: ${meta.sourceRef}`,
				`> - Author: ${meta.author}`,
				`> - Duration / Pages: ${meta.durationLabel} / ${meta.pagesLabel}p`,
				'',
				t('sourceCapture.preview.bodyClipping'),
			].join('\n');
			break;

		case 'summary':
			markdownBody = [
				`# ${meta.title}`,
				'',
				'> [!summary]',
				`> - ${t('sourceCapture.preview.summaryPoint1')}`,
				`> - ${t('sourceCapture.preview.summaryPoint2')}`,
				'',
				'## Key Takeaways',
				`- ${t('sourceCapture.preview.bodyBullet')}`,
				'',
				'## Detailed Notes',
				`### ${t('sourceCapture.preview.subTopic')}`,
				t('sourceCapture.preview.bodyDetail'),
			].join('\n');
			break;

		case 'lecture':
			markdownBody = [
				`# ${meta.title}`,
				'',
				'> [!summary]',
				`> ${t('sourceCapture.preview.lectureThesis')}`,
				'',
				`## [00:00] ${t('sourceCapture.preview.lectureChapter1')}`,
				`- ${t('sourceCapture.preview.bodyBullet')}`,
				'',
				`## [12:30] ${t('sourceCapture.preview.lectureChapter2')}`,
				`- ${t('sourceCapture.preview.bodyDetail')}`,
				'',
				'## Key Concepts',
				`- **Concept**: ${t('sourceCapture.preview.bodyBullet')}`,
				'',
				'## Review Questions',
				`1. ${t('sourceCapture.preview.reviewQuestion')}`,
			].join('\n');
			break;

		case 'action-items':
			markdownBody = [
				`# ${meta.title}`,
				'',
				'> [!tip]',
				`> ${t('sourceCapture.preview.actionGoal')}`,
				'',
				'## Action Checklist',
				`- [ ] ${t('sourceCapture.preview.actionStep1')}`,
				`- [ ] ${t('sourceCapture.preview.actionStep2')}`,
				'',
				'## Key Decisions & Rationale',
				`- ${t('sourceCapture.preview.bodyBullet')}`,
				'',
				'## Risks / Prerequisites',
				`- ${t('sourceCapture.preview.bodyDetail')}`,
			].join('\n');
			break;

		case 'paper':
			markdownBody = [
				`# ${meta.title}`,
				'',
				`- **Authors**: ${meta.author} | **Year / Venue**: 2026 | **DOI / arXiv**: ...`,
				'',
				'> [!abstract]',
				`> - **Problem**: ${t('sourceCapture.preview.paperProblem')}`,
				`> - **Method**: ${t('sourceCapture.preview.paperMethod')}`,
				`> - **Result**: ${t('sourceCapture.preview.paperResult')}`,
				'',
				'## Problem & Motivation',
				t('sourceCapture.preview.bodyBullet'),
				'',
				'## Methodology / Architecture',
				t('sourceCapture.preview.bodyDetail'),
				'',
				'## Key Findings & Evidence',
				`- ${t('sourceCapture.preview.paperEvidence')}`,
				'',
				'## Limitations & Critique',
				`- ${t('sourceCapture.preview.paperLimitation')}`,
				'',
				'## Open Questions & Future Work',
				`- ${t('sourceCapture.preview.paperFuture')}`,
				'',
				'## Takeaways & Permanent Note Candidates',
				`- [[${t('sourceCapture.preview.atomicClaimTitle')}]]`,
			].join('\n');
			break;

		case 'comparison':
			markdownBody = [
				`# ${meta.title} vs ${meta.secondaryTitle}`,
				'',
				'> [!summary]',
				`> ${t('sourceCapture.preview.comparisonConsensus')}`,
				'',
				'| Dimension | Source 1 | Source 2 |',
				'| --- | --- | --- |',
				`| Approach | ${meta.title} | ${meta.secondaryTitle} |`,
				`| Trade-off | ${t('sourceCapture.preview.comparisonCellA')} | ${t('sourceCapture.preview.comparisonCellB')} |`,
				'',
				'## Shared Insights',
				`- ${t('sourceCapture.preview.bodyBullet')}`,
				'',
				'## Differences & Contrasts',
				`- **[Source 1]** vs **[Source 2]**: ${t('sourceCapture.preview.bodyDetail')}`,
				'',
				'## Decision Criteria & Trade-offs',
				`- ${t('sourceCapture.preview.comparisonDecision')}`,
				'',
				'## Synthesis & Conclusion',
				t('sourceCapture.preview.bodyBullet'),
			].join('\n');
			break;

		case 'atomic':
			markdownBody = [
				`# ${t('sourceCapture.preview.atomicClaimTitle')}`,
				'',
				'## Core Claim',
				t('sourceCapture.preview.atomicClaimBody'),
				'',
				'## Supporting Evidence',
				`- ${t('sourceCapture.preview.bodyBullet')} (${meta.title})`,
				'',
				'## Counter-arguments & Boundaries',
				`- ${t('sourceCapture.preview.atomicBoundary')}`,
				'',
				'## Connections & Implications',
				'- [[Related Concept]]',
				'',
				'## Split Candidates',
				`- **${t('sourceCapture.preview.atomicSplitCandidate')}**: ${t('sourceCapture.preview.bodyDetail')}`,
			].join('\n');
			break;

		case 'custom':
		default: {
			rawTemplateText = buildStarterCustomTemplateMarkdown();
			markdownBody = rawTemplateText.replace(FRONTMATTER_BLOCK_RE, '').trim();
			break;
		}
	}

	return {
		templateId,
		isPro: def.isPro,
		usesLlm: def.usesLlm,
		frontmatterPreview,
		markdownBody,
		rawTemplateText,
		isCustomVaultFile: false,
	};
}

/**
 * 커스텀 Source-to-Note 템플릿 원문 문자열로부터 미리보기용 프론트매터와 마크다운 본문을 즉시 계산합니다.
 */
export function buildRenderedCaptureCustomTemplatePreview(
	rawContent: string,
	options?: {
		sampleSource?: CaptureSourceItem;
		secondarySource?: CaptureSourceItem;
		fallbackFrontmatter?: Record<string, unknown>;
	},
): {
	frontmatterPreview: Record<string, unknown>;
	markdownBody: string;
} {
	const meta = resolveSampleMeta(options?.sampleSource, options?.secondarySource);
	const customFm = extractCustomTemplateFrontmatter(rawContent, {
		title: meta.title,
		source: meta.sourceRef,
		author: meta.author,
		date: formatTodayDate(),
		tags: 'source-capture',
	});
	const bodyOnly = rawContent.replace(FRONTMATTER_BLOCK_RE, '').trim();
	return {
		frontmatterPreview:
			customFm ??
			options?.fallbackFrontmatter ??
			buildFrontmatterPreviewForTemplate('custom', meta),
		markdownBody: bodyOnly || rawContent.trim(),
	};
}

/**
 * 현재 권한 및 커스텀 템플릿 파일 경로를 반영해 비동기 템플릿 미리보기 모델을 생성합니다.
 * 무료(Free) 사용자는 Pro 커스텀 템플릿 미리보기 시 볼트 파일을 읽지 않고 스타터 예시만 반환합니다.
 */
export async function resolveTemplatePreviewModel(
	app: App,
	params: {
		templateId: CaptureTemplateId;
		isPro: boolean;
		customTemplatePath?: string;
		sampleSource?: CaptureSourceItem;
		secondarySource?: CaptureSourceItem;
	},
): Promise<TemplatePreviewModel> {
	const fallback = buildBuiltinTemplatePreview(params.templateId, {
		sampleSource: params.sampleSource,
		secondarySource: params.secondarySource,
	});

	if (params.templateId !== 'custom' || !params.isPro) {
		return fallback;
	}

	const rawPath = (params.customTemplatePath ?? '').trim();
	const validation = validateVaultTemplatePath(app, rawPath);
	if (!validation.ok) {
		return {
			...fallback,
			customFilePath: validation.normalizedPath || undefined,
			customFileError:
				validation.reason === 'missing'
					? t('sourceCapture.errors.customTemplateMissing')
					: t('sourceCapture.errors.customTemplateNotFound', {
							path: validation.normalizedPath,
						}),
		};
	}

	const loaded = await loadVaultTemplateContent(app, validation.normalizedPath);
	if (loaded === null) {
		return {
			...fallback,
			customFilePath: validation.normalizedPath,
			customFileError: t('sourceCapture.errors.customTemplateNotFound', {
				path: validation.normalizedPath,
			}),
		};
	}

	const rendered = buildRenderedCaptureCustomTemplatePreview(loaded, {
		sampleSource: params.sampleSource,
		secondarySource: params.secondarySource,
		fallbackFrontmatter: fallback.frontmatterPreview,
	});

	return {
		templateId: 'custom',
		isPro: true,
		usesLlm: true,
		frontmatterPreview: rendered.frontmatterPreview,
		markdownBody: rendered.markdownBody,
		rawTemplateText: loaded,
		isCustomVaultFile: true,
		customFilePath: validation.normalizedPath,
	};
}

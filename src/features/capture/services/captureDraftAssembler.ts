/**
 * captureDraftAssembler.ts
 *
 * 커스텀 템플릿 메타/슬롯 해석, 위키링크·시맨틱 연관 노트 보강,
 * 프론트매터 병합 및 최종 마크다운 초안 조립을 담당하는 헤드리스 공용 모듈.
 */

import type { App } from 'obsidian';
import type LuminaPlugin from '../../../main';
import { t } from '../../../shared/locales/helpers';
import type {
	CaptureTemplateId,
	ExtractedSourcePayload,
	SemanticLinkSuggestion,
} from '../../../shared/types/capture.types';
import { resolveSourceCapturePreferences } from '../capturePreferences';
import { CaptureAbortError } from '../extractors/sourceDetector';
import {
	applyDeterministicWikiLinks,
	estimateRelatedNotesHintFree,
	suggestSemanticRelatedNotesPro,
	syncRelatedNotesSection,
} from '../linking/captureLinkSuggester';
import {
	buildTemplateVarsFromPayloads,
	extractCustomTemplateFrontmatter,
	extractCustomTemplateOverrides,
	injectCustomContentPlaceholder,
	injectCustomLinksPlaceholder,
	mergeCaptureFrontmatter,
	prepareCustomTemplateForLlm,
} from '../templates/customTemplateResolver';
import {
	assembleCaptureMarkdown,
	buildCaptureFrontmatter,
	extractLeadingH1Title,
} from '../writer/captureNoteWriter';

/** 로드된 커스텀 템플릿의 해석 결과 */
export interface ResolvedCustomTemplateContext {
	customTemplateContent?: string;
	customTemplateFrontmatter: Record<string, unknown> | null;
	templateFolderOverride?: string;
	templateFilenamePatternOverride?: string;
	hasContentSlot: boolean;
	hasLinksSlot: boolean;
	rawContent: string;
}

/** 빈 커스텀 템플릿 컨텍스트 기본값 */
export function createEmptyCustomTemplateContext(): ResolvedCustomTemplateContext {
	return {
		customTemplateContent: undefined,
		customTemplateFrontmatter: null,
		hasContentSlot: false,
		hasLinksSlot: false,
		rawContent: '',
	};
}

/**
 * 이미 로드된 볼트 커스텀 템플릿 문자열로부터 프론트매터 오버라이드·LLM 프롬프트·슬롯 정보를 해석합니다.
 */
export function resolveLoadedCustomTemplate(
	app: App,
	rawTemplateContent: string,
	primaryTitle: string,
	payloads: readonly ExtractedSourcePayload[],
): ResolvedCustomTemplateContext {
	const preVars = buildTemplateVarsFromPayloads(primaryTitle, payloads);
	const rawCustomFrontmatter = extractCustomTemplateFrontmatter(rawTemplateContent, {
		...preVars,
		tags: 'source-capture',
	});
	const overrides = extractCustomTemplateOverrides(rawCustomFrontmatter, app);
	const prepared = prepareCustomTemplateForLlm(rawTemplateContent, preVars);
	return {
		customTemplateContent: prepared.promptTemplate,
		customTemplateFrontmatter: overrides.cleanedFrontmatter,
		templateFolderOverride: overrides.folderOverride,
		templateFilenamePatternOverride: overrides.filenamePatternOverride,
		hasContentSlot: prepared.hasContentSlot,
		hasLinksSlot: prepared.hasLinksSlot,
		rawContent: preVars.content ?? '',
	};
}

/** 초안 보강 및 최종 마크다운 조립 입력 파라미터 */
export interface EnrichAndAssembleDraftParams {
	app: App;
	plugin: LuminaPlugin;
	isPro: boolean;
	templateId: CaptureTemplateId;
	autoWikiLink: boolean;
	primaryTitle: string;
	/** 명시적 제목 오버라이드 (설정 시 atomic H1 자동 승격보다 우선) */
	titleOverride?: string;
	payloads: readonly ExtractedSourcePayload[];
	bodyMarkdown: string;
	customTemplateFrontmatter: Record<string, unknown> | null;
	hasContentSlot: boolean;
	hasLinksSlot: boolean;
	rawContent?: string;
	signal?: AbortSignal;
	/** autoWikiLink가 꺼져 있어도 Pro 시맨틱 추천 목록을 계산해 둘지 여부 (UI 검수 탭용) */
	suggestSemanticWhenAutoWikiLinkDisabled?: boolean;
	/** 시맨틱 추천 경로 필터 (MCP pathGuard 적용용) */
	filterSuggestionPath?: (path: string) => boolean;
	now?: Date;
}

/** 초안 보강 및 조립 결과 */
export interface EnrichedCaptureDraft {
	title: string;
	frontmatter: Record<string, unknown>;
	bodyMarkdown: string;
	fullMarkdown: string;
	autoLinkedCount: number;
	ragHintCount: number;
	relatedLinksCount: number;
	semanticSuggestions?: SemanticLinkSuggestion[];
	customLinksInjected: boolean;
}

/**
 * 생성된 본문에 `{{content}}`/위키링크/연관 노트(`{{links}}`)를 반영하고 프론트매터와 최종 마크다운을 조립합니다.
 */
export async function enrichAndAssembleCaptureDraft(
	params: EnrichAndAssembleDraftParams,
): Promise<EnrichedCaptureDraft> {
	const {
		app,
		plugin,
		isPro,
		templateId,
		autoWikiLink,
		primaryTitle,
		titleOverride,
		payloads,
		customTemplateFrontmatter,
		hasContentSlot,
		hasLinksSlot,
		rawContent,
		signal,
		suggestSemanticWhenAutoWikiLinkDisabled = false,
		filterSuggestionPath,
		now,
	} = params;

	let bodyMarkdown = params.bodyMarkdown;

	if (hasContentSlot && bodyMarkdown) {
		bodyMarkdown = injectCustomContentPlaceholder(bodyMarkdown, rawContent ?? '');
	}

	let autoLinkedCount = 0;
	if (autoWikiLink && bodyMarkdown) {
		const linked = applyDeterministicWikiLinks(app, plugin, bodyMarkdown, primaryTitle);
		bodyMarkdown = linked.newContent;
		autoLinkedCount = linked.linksAdded;
	}

	let ragHintCount = 0;
	let relatedLinksCount = 0;
	let semanticSuggestions: SemanticLinkSuggestion[] | undefined;
	let customLinksInjected = false;

	if (isPro) {
		if (autoWikiLink || suggestSemanticWhenAutoWikiLinkDisabled) {
			const rawSuggestions = await suggestSemanticRelatedNotesPro(
				app,
				plugin,
				primaryTitle,
				bodyMarkdown,
				{ topK: 6, signal },
			);
			const filteredSuggestions = filterSuggestionPath
				? rawSuggestions.filter((item) => filterSuggestionPath(item.path))
				: rawSuggestions;
			// 자동 위키링크가 꺼져 있으면 체크박스와 본문 상태가 일치하도록 초기 선택을 모두 해제
			semanticSuggestions = autoWikiLink
				? filteredSuggestions
				: filteredSuggestions.map((item) => ({ ...item, selected: false }));
			const preselected = semanticSuggestions
				.filter((item) => item.selected)
				.map((item) => item.basename);
			relatedLinksCount = autoWikiLink ? preselected.length : 0;

			if (hasLinksSlot) {
				const injectedRes = injectCustomLinksPlaceholder(
					bodyMarkdown,
					autoWikiLink ? preselected : [],
				);
				bodyMarkdown = injectedRes.bodyMarkdown;
				customLinksInjected = injectedRes.injected;
			}
			if (!customLinksInjected && preselected.length > 0 && autoWikiLink) {
				bodyMarkdown = syncRelatedNotesSection(
					bodyMarkdown,
					preselected,
					t('sourceCapture.review.relatedNotesHeading'),
				);
			}
		} else if (hasLinksSlot && bodyMarkdown) {
			const injectedRes = injectCustomLinksPlaceholder(bodyMarkdown, []);
			bodyMarkdown = injectedRes.bodyMarkdown;
			customLinksInjected = injectedRes.injected;
		}
	} else {
		if (hasLinksSlot) {
			const injectedRes = injectCustomLinksPlaceholder(bodyMarkdown, []);
			bodyMarkdown = injectedRes.bodyMarkdown;
			customLinksInjected = injectedRes.injected;
		}
		ragHintCount = await estimateRelatedNotesHintFree(
			app,
			plugin,
			primaryTitle,
			bodyMarkdown,
		);
	}

	if (signal?.aborted) {
		throw new CaptureAbortError();
	}

	const prefs = resolveSourceCapturePreferences(plugin.settings);
	const promotedTitle =
		!titleOverride && templateId === 'atomic'
			? (extractLeadingH1Title(bodyMarkdown) ?? primaryTitle)
			: primaryTitle;
	const baseFrontmatter = buildCaptureFrontmatter(promotedTitle, payloads, now ?? new Date(), {
		templateId,
	});
	const frontmatter = mergeCaptureFrontmatter(baseFrontmatter, customTemplateFrontmatter, {
		mode: prefs.customFrontmatterMode,
	});
	const draftTitle =
		titleOverride ||
		(typeof frontmatter.title === 'string' && frontmatter.title.trim()
			? frontmatter.title.trim()
			: promotedTitle);
	const fullMarkdown = assembleCaptureMarkdown(frontmatter, bodyMarkdown);

	return {
		title: draftTitle,
		frontmatter,
		bodyMarkdown,
		fullMarkdown,
		autoLinkedCount,
		ragHintCount,
		relatedLinksCount,
		semanticSuggestions,
		customLinksInjected,
	};
}

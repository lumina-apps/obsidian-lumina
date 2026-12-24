/**
 * researchProGuard.ts
 *
 * Deep Research 실행 직전 무료(Free) 한도 및 Pro 전용 기능 권한을 재검증합니다.
 * - 무료: Quick 깊이(단일 라운드, 하위 질문 최대 3개), 볼트 8개·웹 5개(스니펫), 기본 템플릿 2종(briefing/comprehensive)
 * - Pro: Standard(2라운드, 5개)·Deep(3라운드, 8개), 볼트 40개·웹 20개+전문 추출, 전문/커스텀 템플릿, 인사이트 콜아웃, MOC 역링크
 */

import {
	FREE_MAX_RESEARCH_SUBQUESTIONS,
	FREE_MAX_RESEARCH_VAULT_SOURCES,
	FREE_MAX_RESEARCH_WEB_SOURCES,
	PRO_MAX_RESEARCH_SUBQUESTIONS_DEEP,
	PRO_MAX_RESEARCH_SUBQUESTIONS_STANDARD,
	PRO_MAX_RESEARCH_VAULT_SOURCES,
	PRO_MAX_RESEARCH_WEB_SOURCES,
	canUseProFeature,
} from '../../core/store/entitlementStore';
import { t } from '../../shared/locales/helpers';
import type {
	EffectiveResearchLimits,
	ResearchDepth,
	ResearchTemplateId,
} from '../../shared/types/research.types';
import { RESEARCH_TEMPLATES } from './templates/researchTemplates';

/** 무료 티어에서 허용되는 기본 템플릿 목록 (단일 진실 공급원 파생) */
export const FREE_RESEARCH_TEMPLATES: ReadonlySet<ResearchTemplateId> = new Set(
	RESEARCH_TEMPLATES.filter((tpl) => !tpl.isPro).map((tpl) => tpl.id),
);

/** 실행 옵션 검증 입력 */
export interface ResearchRunValidationInput {
	depth: ResearchDepth;
	templateId: ResearchTemplateId;
	subQuestionsCount: number;
	enableMoc?: boolean;
	isPro?: boolean;
}

/** 실행 옵션 검증 결과 */
export interface ResearchRunValidationResult {
	allowed: boolean;
	reason?: string;
	lockedFeature?: 'depth' | 'template' | 'subquestions' | 'moc';
}

/**
 * 깊이 프리셋과 Pro 여부에 따른 유효 실행 한도·플래그를 반환합니다.
 */
export function getEffectiveResearchLimits(
	depth: ResearchDepth,
	isPro: boolean = canUseProFeature('deep-research'),
): EffectiveResearchLimits {
	if (!isPro) {
		return {
			maxSubQuestions: FREE_MAX_RESEARCH_SUBQUESTIONS,
			maxVaultSources: FREE_MAX_RESEARCH_VAULT_SOURCES,
			maxWebSources: FREE_MAX_RESEARCH_WEB_SOURCES,
			maxRounds: 1,
			enableWebFullExtract: false,
			enableInsightCallouts: false,
		};
	}

	if (depth === 'deep') {
		return {
			maxSubQuestions: PRO_MAX_RESEARCH_SUBQUESTIONS_DEEP,
			maxVaultSources: PRO_MAX_RESEARCH_VAULT_SOURCES,
			maxWebSources: PRO_MAX_RESEARCH_WEB_SOURCES,
			maxRounds: 3,
			enableWebFullExtract: true,
			enableInsightCallouts: true,
		};
	}

	if (depth === 'standard') {
		return {
			maxSubQuestions: PRO_MAX_RESEARCH_SUBQUESTIONS_STANDARD,
			maxVaultSources: Math.round(PRO_MAX_RESEARCH_VAULT_SOURCES * 0.6),
			maxWebSources: Math.round(PRO_MAX_RESEARCH_WEB_SOURCES * 0.6),
			maxRounds: 2,
			enableWebFullExtract: true,
			enableInsightCallouts: true,
		};
	}

	// Pro 사용자가 Quick 깊이를 명시적으로 선택한 경우
	return {
		maxSubQuestions: FREE_MAX_RESEARCH_SUBQUESTIONS + 1,
		maxVaultSources: 16,
		maxWebSources: 10,
		maxRounds: 1,
		enableWebFullExtract: true,
		enableInsightCallouts: true,
	};
}

/**
 * 템플릿이 Pro 전용인지 확인합니다.
 */
export function isProResearchTemplate(templateId: ResearchTemplateId): boolean {
	return !FREE_RESEARCH_TEMPLATES.has(templateId);
}

/**
 * 리서치 실행 직전 무료/Pro 제한을 재검증합니다.
 */
export function validateResearchRunOptions(
	input: ResearchRunValidationInput,
): ResearchRunValidationResult {
	const isPro = input.isPro ?? canUseProFeature('deep-research');
	if (isPro) {
		return { allowed: true };
	}

	if (input.depth !== 'quick') {
		return {
			allowed: false,
			lockedFeature: 'depth',
			reason: t('deepResearch.pro.depthLocked'),
		};
	}

	if (isProResearchTemplate(input.templateId)) {
		return {
			allowed: false,
			lockedFeature: 'template',
			reason: t('deepResearch.pro.templateLocked'),
		};
	}

	if (input.subQuestionsCount > FREE_MAX_RESEARCH_SUBQUESTIONS) {
		return {
			allowed: false,
			lockedFeature: 'subquestions',
			reason: t('deepResearch.pro.subQuestionsLocked', {
				max: FREE_MAX_RESEARCH_SUBQUESTIONS,
			}),
		};
	}

	if (input.enableMoc) {
		return {
			allowed: false,
			lockedFeature: 'moc',
			reason: t('deepResearch.pro.mocLocked'),
		};
	}

	return { allowed: true };
}

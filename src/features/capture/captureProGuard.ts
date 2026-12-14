/**
 * captureProGuard.ts
 *
 * Source-to-Note 실행 직전 무료(Free) 한도 및 Pro 전용 기능 권한을 재검증합니다.
 * - 무료: 최대 2개 소스 통합 합성, YouTube 15분(900초) 이하, PDF 유효 추출 10페이지 이하(범위 지정 포함), 기본 템플릿 4종(clipping/summary/lecture/action-items)
 */

import {
	FREE_MAX_CAPTURE_PDF_PAGES,
	FREE_MAX_CAPTURE_SOURCES,
	FREE_MAX_CAPTURE_YOUTUBE_SEC,
	PRO_MAX_CAPTURE_SOURCES,
	canUseProFeature,
} from '../../core/store/entitlementStore';
import { t } from '../../shared/locales/helpers';
import type {
	CaptureBatchMode,
	CaptureSourceItem,
	CaptureTemplateId,
} from '../../shared/types/capture.types';
import { CAPTURE_TEMPLATES } from './templates/captureTemplates';

/** 무료 티어에서 허용되는 기본 템플릿 목록 (CAPTURE_TEMPLATES 단일 진실 공급원에서 파생) */
export const FREE_CAPTURE_TEMPLATES: ReadonlySet<CaptureTemplateId> = new Set(
	CAPTURE_TEMPLATES.filter((tpl) => !tpl.isPro).map((tpl) => tpl.id),
);

/** PDF 페이지 범위 유효성 검사 결과 */
export type PdfPageRangeValidation =
	| {
			valid: true;
			effectiveStart?: number;
			effectiveEnd?: number;
			effectiveCount?: number;
			numPages?: number;
	  }
	| {
			valid: false;
			startPage: number;
			effectiveEnd: number;
			numPages?: number;
	  };

/**
 * PDF 소스의 페이지 범위 입력이 유효한지 검사합니다.
 * - 끝 페이지(`endPage`)가 총 페이지 수를 초과하면 총 페이지 수로 보정해 평가합니다.
 * - 시작 페이지(`startPage`)가 실효 끝 페이지(또는 총 페이지 수)보다 크면 유효하지 않은 범위로 판정합니다.
 */
export function validatePdfPageRange(item: CaptureSourceItem): PdfPageRangeValidation {
	if (item.type !== 'pdf') {
		return { valid: true };
	}
	const numPages =
		typeof item.metadata.numPages === 'number' && item.metadata.numPages > 0
			? Math.floor(item.metadata.numPages)
			: undefined;
	const rawStart =
		typeof item.startPage === 'number' && item.startPage > 0
			? Math.floor(item.startPage)
			: undefined;
	const rawEnd =
		typeof item.endPage === 'number' && item.endPage > 0 ? Math.floor(item.endPage) : undefined;

	const effectiveEnd =
		numPages !== undefined
			? rawEnd !== undefined
				? Math.min(numPages, rawEnd)
				: numPages
			: rawEnd;

	if (rawStart !== undefined && effectiveEnd !== undefined && rawStart > effectiveEnd) {
		return {
			valid: false,
			startPage: rawStart,
			effectiveEnd,
			numPages,
		};
	}

	const effectiveStart = rawStart ?? (effectiveEnd !== undefined ? 1 : undefined);
	const effectiveCount =
		effectiveStart !== undefined && effectiveEnd !== undefined
			? effectiveEnd - effectiveStart + 1
			: undefined;

	return {
		valid: true,
		effectiveStart,
		effectiveEnd,
		effectiveCount,
		numPages,
	};
}

/**
 * PDF 소스의 실제 추출 대상 페이지 수를 `PdfParser.parseWithMeta` 클램핑 규칙과 동일하게 계산합니다.
 * 총 페이지 수(`numPages`)가 없더라도 시작/종료 페이지가 모두 지정된 경우 해당 범위 길이를 반환합니다.
 */
export function getEffectivePdfPageCount(item: CaptureSourceItem): number | undefined {
	if (item.type !== 'pdf') {
		return undefined;
	}
	const numPages = item.metadata.numPages;
	if (typeof numPages === 'number' && numPages > 0) {
		const start = Math.max(1, Math.min(numPages, Math.floor(item.startPage ?? 1)));
		const end = Math.max(start, Math.min(numPages, Math.floor(item.endPage ?? numPages)));
		return end - start + 1;
	}
	if (
		typeof item.startPage === 'number' &&
		item.startPage > 0 &&
		typeof item.endPage === 'number' &&
		item.endPage > 0
	) {
		const start = Math.floor(item.startPage);
		const end = Math.max(start, Math.floor(item.endPage));
		return end - start + 1;
	}
	return undefined;
}

/** 권한 검사 결과 */
export type CaptureEntitlementCheck =
	| { allowed: true }
	| { allowed: false; reasonKey: string; reasonMessage: string; isHardCap?: boolean };

/**
 * 실행하려는 캡처 설정과 소스 목록이 현재 라이선스 티어에서 허용되는지 검증합니다.
 */
export function validateCaptureEntitlement(params: {
	sources: readonly CaptureSourceItem[];
	templateId: CaptureTemplateId;
	batchMode?: CaptureBatchMode;
	isPro?: boolean;
}): CaptureEntitlementCheck {
	const isPro = params.isPro ?? canUseProFeature('source-capture');
	if (isPro) {
		if (params.sources.length > PRO_MAX_CAPTURE_SOURCES) {
			return {
				allowed: false,
				isHardCap: true,
				reasonKey: 'sourceCapture.errors.maxProSources',
				reasonMessage: t('sourceCapture.errors.maxProSources', {
					max: PRO_MAX_CAPTURE_SOURCES,
				}),
			};
		}
		return { allowed: true };
	}

	if (params.sources.length > FREE_MAX_CAPTURE_SOURCES || params.batchMode === 'batch') {
		return {
			allowed: false,
			reasonKey: 'proUpgrade.contextCaptureMultiSource',
			reasonMessage: t('proUpgrade.contextCaptureMultiSource', {
				count: Math.min(PRO_MAX_CAPTURE_SOURCES, Math.max(2, params.sources.length)),
			}),
		};
	}

	if (!FREE_CAPTURE_TEMPLATES.has(params.templateId)) {
		return {
			allowed: false,
			reasonKey: 'proUpgrade.contextCaptureTemplate',
			reasonMessage: t('proUpgrade.contextCaptureTemplate'),
		};
	}

	for (const src of params.sources) {
		if (src.type === 'document') {
			return {
				allowed: false,
				reasonKey: 'proUpgrade.contextCaptureDocument',
				reasonMessage: t('proUpgrade.contextCaptureDocument'),
			};
		}

		if (
			src.type === 'youtube' &&
			typeof src.metadata.durationSec === 'number' &&
			src.metadata.durationSec > FREE_MAX_CAPTURE_YOUTUBE_SEC
		) {
			const mins = Math.ceil(src.metadata.durationSec / 60);
			return {
				allowed: false,
				reasonKey: 'proUpgrade.contextCaptureYoutubeLength',
				reasonMessage: t('proUpgrade.contextCaptureYoutubeLength', {
					minutes: mins,
				}),
			};
		}

		const effectivePages = getEffectivePdfPageCount(src);
		if (typeof effectivePages === 'number' && effectivePages > FREE_MAX_CAPTURE_PDF_PAGES) {
			return {
				allowed: false,
				reasonKey: 'proUpgrade.contextCapturePdfPages',
				reasonMessage: t('proUpgrade.contextCapturePdfPages', {
					pages: effectivePages,
				}),
			};
		}
	}

	return { allowed: true };
}

/** 소스 항목별 Free 티어 잠금 평가 결과 */
export interface SourceFreeTierLockInfo {
	locked: boolean;
	badgeHintKey?: string;
	reasonKey?: string;
	reasonParams?: Record<string, string | number>;
}

/**
 * 단일 소스 항목이 현재 티어(Free/Pro)에서 잠겨 있는지와 배지/업그레이드 안내 키를 계산합니다.
 */
export function evaluateSourceFreeTierLock(
	item: CaptureSourceItem,
	idx: number,
	totalCount: number,
	isPro?: boolean,
): SourceFreeTierLockInfo {
	const pro = isPro ?? canUseProFeature('source-capture');
	if (pro) {
		return { locked: false };
	}

	if (idx >= FREE_MAX_CAPTURE_SOURCES) {
		return {
			locked: true,
			badgeHintKey: 'sourceCapture.freeLimit.multiSourceBadge',
			reasonKey: 'proUpgrade.contextCaptureMultiSource',
			reasonParams: { count: Math.min(PRO_MAX_CAPTURE_SOURCES, Math.max(2, totalCount)) },
		};
	}

	if (item.type === 'document') {
		return {
			locked: true,
			reasonKey: 'proUpgrade.contextCaptureDocument',
		};
	}

	if (
		item.type === 'youtube' &&
		typeof item.metadata.durationSec === 'number' &&
		item.metadata.durationSec > FREE_MAX_CAPTURE_YOUTUBE_SEC
	) {
		return {
			locked: true,
			badgeHintKey: 'sourceCapture.freeLimit.youtubeDurationBadge',
			reasonKey: 'proUpgrade.contextCaptureYoutubeLength',
			reasonParams: { minutes: Math.ceil(item.metadata.durationSec / 60) },
		};
	}

	const effectivePages = getEffectivePdfPageCount(item);
	if (typeof effectivePages === 'number' && effectivePages > FREE_MAX_CAPTURE_PDF_PAGES) {
		return {
			locked: true,
			badgeHintKey: 'sourceCapture.freeLimit.pdfPagesBadge',
			reasonKey: 'proUpgrade.contextCapturePdfPages',
			reasonParams: { pages: effectivePages },
		};
	}

	return { locked: false };
}

/**
 * 대기열의 모든 소스 항목에 대해 `lockedByFreeTier` 플래그를 재계산합니다.
 */
export function recomputeFreeTierLocks(
	items: readonly CaptureSourceItem[],
	isPro?: boolean,
): CaptureSourceItem[] {
	const pro = isPro ?? canUseProFeature('source-capture');
	return items.map((item, idx) => {
		if (pro) {
			return item.lockedByFreeTier ? { ...item, lockedByFreeTier: false } : item;
		}
		const { locked } = evaluateSourceFreeTierLock(item, idx, items.length, false);
		return { ...item, lockedByFreeTier: locked };
	});
}

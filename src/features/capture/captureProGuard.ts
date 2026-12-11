/**
 * captureProGuard.ts
 *
 * Source-to-Note 실행 직전 무료(Free) 한도 및 Pro 전용 기능 권한을 재검증합니다.
 * - 무료: 단일 소스 1개, YouTube 30분(1800초) 이하, PDF 20페이지 이하, 기본 템플릿 2종(clipping/summary)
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

/** 무료 티어에서 허용되는 기본 템플릿 목록 */
export const FREE_CAPTURE_TEMPLATES: ReadonlySet<CaptureTemplateId> = new Set([
	'clipping',
	'summary',
]);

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
				count: Math.max(2, params.sources.length),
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
			src.type === 'pdf' &&
			(typeof src.startPage === 'number' || typeof src.endPage === 'number')
		) {
			return {
				allowed: false,
				reasonKey: 'proUpgrade.contextCapturePdfRange',
				reasonMessage: t('proUpgrade.contextCapturePdfRange'),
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

		if (
			src.type === 'pdf' &&
			typeof src.metadata.numPages === 'number' &&
			src.metadata.numPages > FREE_MAX_CAPTURE_PDF_PAGES
		) {
			return {
				allowed: false,
				reasonKey: 'proUpgrade.contextCapturePdfPages',
				reasonMessage: t('proUpgrade.contextCapturePdfPages', {
					pages: src.metadata.numPages,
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
			reasonParams: { count: totalCount },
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

	if (
		item.type === 'pdf' &&
		typeof item.metadata.numPages === 'number' &&
		item.metadata.numPages > FREE_MAX_CAPTURE_PDF_PAGES
	) {
		return {
			locked: true,
			badgeHintKey: 'sourceCapture.freeLimit.pdfPagesBadge',
			reasonKey: 'proUpgrade.contextCapturePdfPages',
			reasonParams: { pages: item.metadata.numPages },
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

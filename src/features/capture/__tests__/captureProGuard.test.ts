import { describe, it, expect } from 'vitest';
import type { CaptureSourceItem } from '../../../shared/types/capture.types';
import {
	evaluateSourceFreeTierLock,
	getEffectivePdfPageCount,
	recomputeFreeTierLocks,
	validateCaptureEntitlement,
	validatePdfPageRange,
} from '../captureProGuard';

function makeSource(overrides: Partial<CaptureSourceItem> = {}): CaptureSourceItem {
	return {
		id: 'src-1',
		type: 'web',
		input: 'https://example.com/post',
		label: 'Post',
		status: 'ready',
		metadata: {},
		...overrides,
	};
}

describe('captureProGuard', () => {
	it('무료(Free) 티어는 최대 2개 소스, 기본 템플릿 4종(clipping/summary/lecture/action-items), YouTube 15분 이하, PDF 10페이지 이하만 허용한다', () => {
		expect(
			validateCaptureEntitlement({
				sources: [makeSource()],
				templateId: 'clipping',
				isPro: false,
			}),
		).toEqual({ allowed: true });

		expect(
			validateCaptureEntitlement({
				sources: [makeSource({ id: '1' }), makeSource({ id: '2' })],
				templateId: 'lecture',
				isPro: false,
			}),
		).toEqual({ allowed: true });

		expect(
			validateCaptureEntitlement({
				sources: [makeSource()],
				templateId: 'action-items',
				isPro: false,
			}),
		).toEqual({ allowed: true });

		expect(
			validateCaptureEntitlement({
				sources: [makeSource({ type: 'youtube', metadata: { durationSec: 900 } })],
				templateId: 'summary',
				isPro: false,
			}),
		).toEqual({ allowed: true });

		expect(
			validateCaptureEntitlement({
				sources: [makeSource({ type: 'pdf', metadata: { numPages: 10 } })],
				templateId: 'summary',
				isPro: false,
			}),
		).toEqual({ allowed: true });
	});

	it('무료(Free) 한도를 초과하면 각각 알맞은 Pro 사유 키를 반환한다', () => {
		const multi = validateCaptureEntitlement({
			sources: [makeSource({ id: '1' }), makeSource({ id: '2' }), makeSource({ id: '3' })],
			templateId: 'summary',
			isPro: false,
		});
		expect(multi.allowed).toBe(false);
		if (!multi.allowed) expect(multi.reasonKey).toBe('proUpgrade.contextCaptureMultiSource');

		for (const proTemplateId of ['paper', 'comparison', 'atomic', 'custom'] as const) {
			const proTpl = validateCaptureEntitlement({
				sources: [makeSource()],
				templateId: proTemplateId,
				isPro: false,
			});
			expect(proTpl.allowed).toBe(false);
			if (!proTpl.allowed) expect(proTpl.reasonKey).toBe('proUpgrade.contextCaptureTemplate');
		}

		const longYt = validateCaptureEntitlement({
			sources: [makeSource({ type: 'youtube', metadata: { durationSec: 901 } })],
			templateId: 'summary',
			isPro: false,
		});
		expect(longYt.allowed).toBe(false);
		if (!longYt.allowed) expect(longYt.reasonKey).toBe('proUpgrade.contextCaptureYoutubeLength');

		const longPdf = validateCaptureEntitlement({
			sources: [makeSource({ type: 'pdf', metadata: { numPages: 11 } })],
			templateId: 'summary',
			isPro: false,
		});
		expect(longPdf.allowed).toBe(false);
		if (!longPdf.allowed) expect(longPdf.reasonKey).toBe('proUpgrade.contextCapturePdfPages');

		const doc = validateCaptureEntitlement({
			sources: [makeSource({ type: 'document' })],
			templateId: 'summary',
			isPro: false,
		});
		expect(doc.allowed).toBe(false);
		if (!doc.allowed) expect(doc.reasonKey).toBe('proUpgrade.contextCaptureDocument');
	});

	it('Pro 티어는 모든 멀티소스·길이·템플릿·배치 조합을 허용하되 최대 소스 상한(10개)을 초과하면 거부한다', () => {
		const result = validateCaptureEntitlement({
			sources: [
				makeSource({ id: '1', type: 'youtube', metadata: { durationSec: 7200 } }),
				makeSource({ id: '2', type: 'pdf', metadata: { numPages: 150 }, startPage: 1, endPage: 20 }),
				makeSource({ id: '3', type: 'document' }),
			],
			templateId: 'custom',
			batchMode: 'batch',
			isPro: true,
		});
		expect(result).toEqual({ allowed: true });

		const tooMany = Array.from({ length: 11 }, (_, idx) => makeSource({ id: String(idx) }));
		const overCap = validateCaptureEntitlement({
			sources: tooMany,
			templateId: 'summary',
			isPro: true,
		});
		expect(overCap.allowed).toBe(false);
		if (!overCap.allowed) expect(overCap.isHardCap).toBe(true);
	});

	it('무료(Free) 티어는 batch 모드를 차단하고, PDF 페이지 범위는 유효 추출 페이지가 10페이지 이하일 때만 허용한다', () => {
		const batch = validateCaptureEntitlement({
			sources: [makeSource()],
			templateId: 'summary',
			batchMode: 'batch',
			isPro: false,
		});
		expect(batch.allowed).toBe(false);

		// 100페이지 PDF라도 1~10페이지 범위 지정 시 무료 허용
		const rangeAllowed = validateCaptureEntitlement({
			sources: [makeSource({ type: 'pdf', metadata: { numPages: 100 }, startPage: 1, endPage: 10 })],
			templateId: 'summary',
			isPro: false,
		});
		expect(rangeAllowed).toEqual({ allowed: true });
		expect(
			evaluateSourceFreeTierLock(
				makeSource({ type: 'pdf', metadata: { numPages: 100 }, startPage: 1, endPage: 10 }),
				0,
				1,
				false,
			),
		).toEqual({ locked: false });

		// 1~11페이지 범위 지정 시 차단 (유효 페이지 11)
		const rangeOver = validateCaptureEntitlement({
			sources: [makeSource({ type: 'pdf', metadata: { numPages: 100 }, startPage: 1, endPage: 11 })],
			templateId: 'summary',
			isPro: false,
		});
		expect(rangeOver.allowed).toBe(false);
		if (!rangeOver.allowed) expect(rangeOver.reasonKey).toBe('proUpgrade.contextCapturePdfPages');

		// startPage만 지정: 91~100 -> 10p 허용, 90~100 -> 11p 차단
		expect(
			validateCaptureEntitlement({
				sources: [makeSource({ type: 'pdf', metadata: { numPages: 100 }, startPage: 91 })],
				templateId: 'summary',
				isPro: false,
			}),
		).toEqual({ allowed: true });
		expect(
			validateCaptureEntitlement({
				sources: [makeSource({ type: 'pdf', metadata: { numPages: 100 }, startPage: 90 })],
				templateId: 'summary',
				isPro: false,
			}).allowed,
		).toBe(false);

		// endPage만 지정: 1~10 -> 10p 허용
		expect(
			validateCaptureEntitlement({
				sources: [makeSource({ type: 'pdf', metadata: { numPages: 100 }, endPage: 10 })],
				templateId: 'summary',
				isPro: false,
			}),
		).toEqual({ allowed: true });

		// 역전 범위(20~10)는 PdfParser 클램핑 규칙과 동일하게 1페이지로 계산해 허용
		const reversed = makeSource({ type: 'pdf', metadata: { numPages: 100 }, startPage: 20, endPage: 10 });
		expect(getEffectivePdfPageCount(reversed)).toBe(1);
		expect(
			validateCaptureEntitlement({
				sources: [reversed],
				templateId: 'summary',
				isPro: false,
			}),
		).toEqual({ allowed: true });

		// numPages 미확인 상태에서도 startPage/endPage로 12페이지면 차단
		const unknownMetaOver = validateCaptureEntitlement({
			sources: [makeSource({ type: 'pdf', metadata: {}, startPage: 1, endPage: 12 })],
			templateId: 'summary',
			isPro: false,
		});
		expect(unknownMetaOver.allowed).toBe(false);
	});

	it('evaluateSourceFreeTierLock은 무료 한도 초과 사유·배지 키를 반환하고 Pro에서는 잠금을 해제한다', () => {
		const sources: CaptureSourceItem[] = [
			makeSource({ id: '1', type: 'youtube', metadata: { durationSec: 900 } }),
			makeSource({ id: '2', type: 'web' }),
			makeSource({ id: '3', type: 'web' }),
			makeSource({ id: '4', type: 'document' }),
			makeSource({ id: '5', type: 'youtube', metadata: { durationSec: 2400 } }),
			makeSource({ id: '6', type: 'pdf', metadata: { numPages: 35 } }),
		];

		expect(evaluateSourceFreeTierLock(sources[0], 0, sources.length, false)).toEqual({
			locked: false,
		});
		expect(evaluateSourceFreeTierLock(sources[1], 1, sources.length, false)).toEqual({
			locked: false,
		});
		expect(evaluateSourceFreeTierLock(sources[2], 2, sources.length, false)).toEqual({
			locked: true,
			badgeHintKey: 'sourceCapture.freeLimit.multiSourceBadge',
			reasonKey: 'proUpgrade.contextCaptureMultiSource',
			reasonParams: { count: 6 },
		});
		expect(evaluateSourceFreeTierLock(sources[3], 0, 1, false)).toEqual({
			locked: true,
			reasonKey: 'proUpgrade.contextCaptureDocument',
		});
		expect(evaluateSourceFreeTierLock(sources[4], 0, 1, false)).toEqual({
			locked: true,
			badgeHintKey: 'sourceCapture.freeLimit.youtubeDurationBadge',
			reasonKey: 'proUpgrade.contextCaptureYoutubeLength',
			reasonParams: { minutes: 40 },
		});
		expect(evaluateSourceFreeTierLock(sources[5], 0, 1, false)).toEqual({
			locked: true,
			badgeHintKey: 'sourceCapture.freeLimit.pdfPagesBadge',
			reasonKey: 'proUpgrade.contextCapturePdfPages',
			reasonParams: { pages: 35 },
		});
		expect(evaluateSourceFreeTierLock(sources[5], 5, sources.length, true)).toEqual({
			locked: false,
		});
	});

	it('recomputeFreeTierLocks는 Free/Pro 전환에 따라 lockedByFreeTier를 일관되게 갱신한다', () => {
		const items: CaptureSourceItem[] = [
			makeSource({ id: 'a', type: 'web' }),
			makeSource({ id: 'b', type: 'web' }),
			makeSource({ id: 'c', type: 'web' }),
		];
		const freeLocked = recomputeFreeTierLocks(items, false);
		expect(freeLocked.map((s) => s.lockedByFreeTier)).toEqual([false, false, true]);

		const proUnlocked = recomputeFreeTierLocks(freeLocked, true);
		expect(proUnlocked.map((s) => s.lockedByFreeTier)).toEqual([false, false, false]);
	});

	it('validatePdfPageRange는 끝 페이지 초과를 최종 페이지로 보정하고 시작 > 끝(또는 총 페이지 초과)을 오류로 판정한다', () => {
		// 12페이지 PDF: 6~19 -> 6~12 (7p 유효)
		expect(
			validatePdfPageRange(
				makeSource({ type: 'pdf', metadata: { numPages: 12 }, startPage: 6, endPage: 19 }),
			),
		).toEqual({
			valid: true,
			effectiveStart: 6,
			effectiveEnd: 12,
			effectiveCount: 7,
			numPages: 12,
		});

		// 12페이지 PDF: 26~19 -> 끝 페이지 12 보정 후 26 > 12 오류
		expect(
			validatePdfPageRange(
				makeSource({ type: 'pdf', metadata: { numPages: 12 }, startPage: 26, endPage: 19 }),
			),
		).toEqual({
			valid: false,
			startPage: 26,
			effectiveEnd: 12,
			numPages: 12,
		});

		// 12페이지 PDF: 8~5 -> 역전 범위 오류
		expect(
			validatePdfPageRange(
				makeSource({ type: 'pdf', metadata: { numPages: 12 }, startPage: 8, endPage: 5 }),
			),
		).toEqual({
			valid: false,
			startPage: 8,
			effectiveEnd: 5,
			numPages: 12,
		});

		// 12페이지 PDF: 26~미지정 -> 실효 끝 12 기준 26 > 12 오류
		expect(
			validatePdfPageRange(
				makeSource({ type: 'pdf', metadata: { numPages: 12 }, startPage: 26 }),
			),
		).toEqual({
			valid: false,
			startPage: 26,
			effectiveEnd: 12,
			numPages: 12,
		});
	});

	it('무료 티어 다중 소스 업그레이드 안내 숫자는 Pro 최대 상한(10개)을 넘지 않는다', () => {
		const eleven = Array.from({ length: 11 }, (_, i) => makeSource({ id: `s-${i}` }));
		const check = validateCaptureEntitlement({
			sources: eleven,
			templateId: 'summary',
			isPro: false,
		});
		expect(check.allowed).toBe(false);
		if (!check.allowed) {
			expect(check.reasonMessage).toContain('10');
			expect(check.reasonMessage).not.toContain('11');
		}
		expect(evaluateSourceFreeTierLock(eleven[2], 2, eleven.length, false).reasonParams).toEqual({
			count: 10,
		});
	});
});

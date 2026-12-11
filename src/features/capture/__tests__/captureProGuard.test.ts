import { describe, it, expect } from 'vitest';
import type { CaptureSourceItem } from '../../../shared/types/capture.types';
import {
	evaluateSourceFreeTierLock,
	recomputeFreeTierLocks,
	validateCaptureEntitlement,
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
	it('무료(Free) 티어는 단일 소스, 기본 템플릿(clipping/summary), YouTube 30분 이하, PDF 20페이지 이하만 허용한다', () => {
		expect(
			validateCaptureEntitlement({
				sources: [makeSource()],
				templateId: 'clipping',
				isPro: false,
			}),
		).toEqual({ allowed: true });

		expect(
			validateCaptureEntitlement({
				sources: [makeSource({ type: 'youtube', metadata: { durationSec: 1800 } })],
				templateId: 'summary',
				isPro: false,
			}),
		).toEqual({ allowed: true });

		expect(
			validateCaptureEntitlement({
				sources: [makeSource({ type: 'pdf', metadata: { numPages: 20 } })],
				templateId: 'summary',
				isPro: false,
			}),
		).toEqual({ allowed: true });
	});

	it('무료(Free) 한도를 초과하면 각각 알맞은 Pro 사유 키를 반환한다', () => {
		const multi = validateCaptureEntitlement({
			sources: [makeSource({ id: '1' }), makeSource({ id: '2' })],
			templateId: 'summary',
			isPro: false,
		});
		expect(multi.allowed).toBe(false);
		if (!multi.allowed) expect(multi.reasonKey).toBe('proUpgrade.contextCaptureMultiSource');

		const proTpl = validateCaptureEntitlement({
			sources: [makeSource()],
			templateId: 'lecture',
			isPro: false,
		});
		expect(proTpl.allowed).toBe(false);
		if (!proTpl.allowed) expect(proTpl.reasonKey).toBe('proUpgrade.contextCaptureTemplate');

		const longYt = validateCaptureEntitlement({
			sources: [makeSource({ type: 'youtube', metadata: { durationSec: 1801 } })],
			templateId: 'summary',
			isPro: false,
		});
		expect(longYt.allowed).toBe(false);
		if (!longYt.allowed) expect(longYt.reasonKey).toBe('proUpgrade.contextCaptureYoutubeLength');

		const longPdf = validateCaptureEntitlement({
			sources: [makeSource({ type: 'pdf', metadata: { numPages: 21 } })],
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

	it('무료(Free) 티어는 custom 템플릿, batch 모드, PDF 페이지 범위 지정을 차단한다', () => {
		const customTpl = validateCaptureEntitlement({
			sources: [makeSource()],
			templateId: 'custom',
			isPro: false,
		});
		expect(customTpl.allowed).toBe(false);

		const batch = validateCaptureEntitlement({
			sources: [makeSource()],
			templateId: 'summary',
			batchMode: 'batch',
			isPro: false,
		});
		expect(batch.allowed).toBe(false);

		const pdfRange = validateCaptureEntitlement({
			sources: [makeSource({ type: 'pdf', metadata: { numPages: 10 }, startPage: 1, endPage: 5 })],
			templateId: 'summary',
			isPro: false,
		});
		expect(pdfRange.allowed).toBe(false);
	});

	it('evaluateSourceFreeTierLock은 무료 한도 초과 사유·배지 키를 반환하고 Pro에서는 잠금을 해제한다', () => {
		const sources: CaptureSourceItem[] = [
			makeSource({ id: '1', type: 'youtube', metadata: { durationSec: 1800 } }),
			makeSource({ id: '2', type: 'web' }),
			makeSource({ id: '3', type: 'document' }),
			makeSource({ id: '4', type: 'youtube', metadata: { durationSec: 2400 } }),
			makeSource({ id: '5', type: 'pdf', metadata: { numPages: 35 } }),
		];

		expect(evaluateSourceFreeTierLock(sources[0], 0, sources.length, false)).toEqual({
			locked: false,
		});
		expect(evaluateSourceFreeTierLock(sources[1], 1, sources.length, false)).toEqual({
			locked: true,
			badgeHintKey: 'sourceCapture.freeLimit.multiSourceBadge',
			reasonKey: 'proUpgrade.contextCaptureMultiSource',
			reasonParams: { count: 5 },
		});
		expect(evaluateSourceFreeTierLock(sources[2], 0, 1, false)).toEqual({
			locked: true,
			reasonKey: 'proUpgrade.contextCaptureDocument',
		});
		expect(evaluateSourceFreeTierLock(sources[3], 0, 1, false)).toEqual({
			locked: true,
			badgeHintKey: 'sourceCapture.freeLimit.youtubeDurationBadge',
			reasonKey: 'proUpgrade.contextCaptureYoutubeLength',
			reasonParams: { minutes: 40 },
		});
		expect(evaluateSourceFreeTierLock(sources[4], 0, 1, false)).toEqual({
			locked: true,
			badgeHintKey: 'sourceCapture.freeLimit.pdfPagesBadge',
			reasonKey: 'proUpgrade.contextCapturePdfPages',
			reasonParams: { pages: 35 },
		});
		expect(evaluateSourceFreeTierLock(sources[4], 4, sources.length, true)).toEqual({
			locked: false,
		});
	});

	it('recomputeFreeTierLocks는 Free/Pro 전환에 따라 lockedByFreeTier를 일관되게 갱신한다', () => {
		const items: CaptureSourceItem[] = [
			makeSource({ id: 'a', type: 'web' }),
			makeSource({ id: 'b', type: 'web' }),
		];
		const freeLocked = recomputeFreeTierLocks(items, false);
		expect(freeLocked.map((s) => s.lockedByFreeTier)).toEqual([false, true]);

		const proUnlocked = recomputeFreeTierLocks(freeLocked, true);
		expect(proUnlocked.map((s) => s.lockedByFreeTier)).toEqual([false, false]);
	});
});

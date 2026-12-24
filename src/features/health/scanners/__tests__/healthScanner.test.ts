import { describe, it, expect } from 'vitest';
import type { App } from 'obsidian';
import { calculateHealthScore, isMetadataCacheReady } from '../healthScanner';

describe('healthScanner calculateHealthScore', () => {
	it('이슈가 0건이면 100점을 반환한다', () => {
		const res = calculateHealthScore(
			100,
			{ duplicates: 0, orphans: 0, brokenLinks: 0, tagHygiene: 0, staleTasks: 0 },
			true,
		);
		expect(res.score).toBe(100);
	});

	it('RAG 비활성 시 중복 항목을 제외하고 4개 항목(각 최대 25점)으로 정규화한다', () => {
		const res = calculateHealthScore(
			10,
			{ duplicates: 0, orphans: 10, brokenLinks: 10, tagHygiene: 10, staleTasks: 10 },
			false,
		);
		expect(res.breakdown.duplicates.skipped).toBe(true);
		expect(res.breakdown.duplicates.maxPenalty).toBe(0);
		expect(res.breakdown.orphans.maxPenalty).toBe(25);
		expect(res.score).toBe(0);
	});
});

describe('isMetadataCacheReady', () => {
	it('initialized가 명시적으로 false일 때만 미완료로 판정한다', () => {
		expect(isMetadataCacheReady({ metadataCache: { initialized: false } } as unknown as App)).toBe(
			false,
		);
		expect(isMetadataCacheReady({ metadataCache: { initialized: true } } as unknown as App)).toBe(
			true,
		);
		expect(isMetadataCacheReady({ metadataCache: {} } as unknown as App)).toBe(true);
		expect(isMetadataCacheReady(null)).toBe(true);
	});
});

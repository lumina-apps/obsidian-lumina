import { describe, it, expect } from 'vitest';
import { calculateHealthScore } from '../healthScanner';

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

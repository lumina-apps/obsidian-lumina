/**
 * batchRunUtils.test.ts
 *
 * batchRunUtils 순수 유틸리티(다음 staged 탐색, 429 카운트다운/재시도) 단위 테스트.
 */

import { describe, it, expect, vi } from 'vitest';
import type { BatchQueueItem } from '../../../shared/types/batch.types';
import {
	executeWithRateLimitRetry,
	findNextStagedPath,
	waitWithRateLimitCountdown,
} from '../batchRunUtils';

function makeItem(path: string, status: BatchQueueItem['status']): BatchQueueItem {
	return {
		path,
		basename: path.replace(/\.md$/, ''),
		status,
		selected: status === 'staged',
	};
}

describe('batchRunUtils', () => {
	it('findNextStagedPath는 현재 항목 이후에서 찾고 끝에 도달하면 앞에서 순환 탐색한다', () => {
		const queue: BatchQueueItem[] = [
			makeItem('a.md', 'staged'),
			makeItem('b.md', 'applied'),
			makeItem('c.md', 'staged'),
			makeItem('d.md', 'skipped'),
		];

		expect(findNextStagedPath(queue, 'b.md')).toBe('c.md');
		expect(findNextStagedPath(queue, 'c.md')).toBe('a.md');
		expect(findNextStagedPath(queue, 'missing.md')).toBe('a.md');
		expect(findNextStagedPath([makeItem('b.md', 'applied')], 'b.md')).toBeNull();
	});

	it('waitWithRateLimitCountdown은 AbortSignal 발생 시 즉시 종료한다', async () => {
		const ac = new AbortController();
		const ticks: Array<number | null> = [];
		const promise = waitWithRateLimitCountdown(3000, ac.signal, (v) => ticks.push(v));

		ac.abort();
		await promise;

		expect(ticks).toEqual([3]);
	});

	it('executeWithRateLimitRetry는 429 오류 시 재시도하고 maxRetries 초과 시 예외를 전파한다', async () => {
		const ac = new AbortController();
		const ticks: Array<number | null> = [];
		const task = vi
			.fn<() => Promise<string>>()
			.mockRejectedValueOnce(new Error('HTTP 429 Too Many Requests'))
			.mockResolvedValueOnce('ok');

		const result = await executeWithRateLimitRetry(task, {
			signal: ac.signal,
			waitMs: 0,
			maxRetries: 2,
			onCountdownTick: (v) => ticks.push(v),
		});

		expect(result).toBe('ok');
		expect(task).toHaveBeenCalledTimes(2);

		const alwaysFail = vi.fn<() => Promise<string>>().mockRejectedValue(new Error('429 rate limit'));
		await expect(
			executeWithRateLimitRetry(alwaysFail, {
				signal: ac.signal,
				waitMs: 0,
				maxRetries: 1,
				onCountdownTick: (v) => ticks.push(v),
			}),
		).rejects.toThrow('429');
		expect(alwaysFail).toHaveBeenCalledTimes(2);
	});
});

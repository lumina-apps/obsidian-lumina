/**
 * batchRunUtils.ts
 *
 * Batch Studio 실행 루프 보조 유틸리티 모음.
 * - 모바일 화면 꺼짐 방지(Wake Lock) 획득/해제
 * - AbortSignal 연동 429 Rate Limit 카운트다운 대기 및 자동 재시도
 * - 다음 staged 항목 순환 탐색(Auto-advance)
 */

import type { BatchQueueItem } from '../../shared/types/batch.types';
import { isRateLimitError } from './recipes/batchRecipes';

/** 기본 Rate Limit 재시도 대기 시간 (초) */
export const DEFAULT_RATE_LIMIT_WAIT_SEC = 10;
/** Rate Limit 최대 자동 재시도 횟수 */
export const MAX_RATE_LIMIT_RETRIES = 2;

export interface WakeLockSentinelLike {
	release: () => Promise<void>;
}

type NavigatorWithWakeLock = Navigator & {
	wakeLock?: { request: (type: 'screen') => Promise<WakeLockSentinelLike> };
};

/**
 * 배치 실행 중 모바일 화면 꺼짐을 방지하기 위해 Wake Lock을 요청합니다.
 * 미지원 환경 또는 권한 거부 시 조용히 null을 반환합니다.
 */
export async function acquireScreenWakeLock(): Promise<WakeLockSentinelLike | null> {
	try {
		if (typeof navigator !== 'undefined') {
			return (await (navigator as NavigatorWithWakeLock).wakeLock?.request('screen')) ?? null;
		}
	} catch {
		// Wake Lock 미지원 환경 또는 권한 거부 시 무시
	}
	return null;
}

/**
 * 획득한 Wake Lock을 안전하게 해제합니다.
 */
export async function releaseScreenWakeLock(
	sentinel: WakeLockSentinelLike | null,
): Promise<void> {
	if (!sentinel) return;
	try {
		await sentinel.release();
	} catch {
		// Wake Lock 해제 오류 무시
	}
}

/**
 * 중단 신호(AbortSignal)에 즉시 반응하는 대기 카운트다운을 수행합니다.
 */
export async function waitWithRateLimitCountdown(
	totalMs: number,
	signal: AbortSignal,
	onTick: (remainSec: number | null) => void,
): Promise<void> {
	if (totalMs <= 0) return;
	const totalSec = Math.max(1, Math.ceil(totalMs / 1000));
	const stepMs = Math.min(1000, totalMs);

	for (let remain = totalSec; remain > 0; remain--) {
		if (signal.aborted) return;
		onTick(remain);
		await new Promise<void>((resolve) => {
			const onAbort = () => {
				window.clearTimeout(timer);
				resolve();
			};
			const timer = window.setTimeout(() => {
				signal.removeEventListener('abort', onAbort);
				resolve();
			}, stepMs);
			signal.addEventListener('abort', onAbort, { once: true });
		});
	}
	onTick(null);
}

/**
 * 429 Rate Limit 발생 시 카운트다운 대기 후 최대 횟수까지 자동 재시도합니다.
 */
export async function executeWithRateLimitRetry<T>(
	task: () => Promise<T>,
	opts: {
		signal: AbortSignal;
		waitMs: number;
		maxRetries?: number;
		onCountdownTick: (remainSec: number | null) => void;
	},
): Promise<T> {
	const maxRetries = opts.maxRetries ?? MAX_RATE_LIMIT_RETRIES;
	let attempt = 0;
	while (true) {
		try {
			return await task();
		} catch (err) {
			if (opts.signal.aborted || !isRateLimitError(err) || attempt >= maxRetries) {
				throw err;
			}
			attempt++;
			await waitWithRateLimitCountdown(opts.waitMs, opts.signal, opts.onCountdownTick);
		}
	}
}

/**
 * 현재 파일 이후의 다음 'staged' 상태 파일 경로를 탐색합니다. (끝에 도달하면 앞에서부터 순환 탐색)
 */
export function findNextStagedPath(
	queue: readonly BatchQueueItem[],
	currentPath: string,
): string | null {
	const idx = queue.findIndex((q) => q.path === currentPath);
	if (idx === -1) {
		return queue.find((q) => q.status === 'staged')?.path ?? null;
	}

	for (let i = idx + 1; i < queue.length; i++) {
		if (queue[i].status === 'staged') return queue[i].path;
	}
	for (let i = 0; i < idx; i++) {
		if (queue[i].status === 'staged') return queue[i].path;
	}
	return null;
}

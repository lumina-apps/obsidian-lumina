/**
 * (providerId, modelId) 단위로 연속 실패를 감지해 일시 차단하는 세션 서킷 브레이커.
 */

const FAILURE_THRESHOLD = 3;
const COOLDOWN_MS = 2 * 60 * 1000;

interface CircuitEntry {
	consecutiveFailures: number;
	openUntil: number;
	lastReason?: string;
}

/**
 * 경량 태스크 모델의 연속 오류 시 일정 쿨다운 동안 0ms 바이패스를 수행하는 서킷 브레이커.
 */
export class TaskModelCircuitBreaker {
	private readonly entries = new Map<string, CircuitEntry>();

	private buildKey(providerId: string, modelId: string): string {
		return `${providerId}::${modelId}`;
	}

	/** 현재 차단 상태인지 확인합니다. 쿨다운 만료 시 자동으로 닫힙니다. */
	public isOpen(providerId: string, modelId: string, now: number = Date.now()): boolean {
		const key = this.buildKey(providerId, modelId);
		const entry = this.entries.get(key);
		if (!entry) return false;
		if (entry.openUntil > now) {
			return true;
		}
		if (entry.openUntil > 0 && entry.openUntil <= now) {
			this.entries.delete(key);
		}
		return false;
	}

	/** 마지막 실패 사유를 반환합니다 (디버그 진단용). */
	public getLastReason(providerId: string, modelId: string): string | undefined {
		return this.entries.get(this.buildKey(providerId, modelId))?.lastReason;
	}

	/** 성공 시 실패 카운터를 초기화합니다. */
	public recordSuccess(providerId: string, modelId: string): void {
		this.entries.delete(this.buildKey(providerId, modelId));
	}

	/** 실패를 기록하고 임계치 도달 시 쿨다운 동안 서킷을 엽니다. */
	public recordFailure(
		providerId: string,
		modelId: string,
		now: number = Date.now(),
		reason?: string,
	): void {
		const key = this.buildKey(providerId, modelId);
		const prev = this.entries.get(key) ?? { consecutiveFailures: 0, openUntil: 0 };
		const nextCount = prev.consecutiveFailures + 1;
		const openUntil = nextCount >= FAILURE_THRESHOLD ? now + COOLDOWN_MS : 0;
		this.entries.set(key, {
			consecutiveFailures: nextCount,
			openUntil,
			lastReason: reason ?? prev.lastReason,
		});
	}

	/** 테스트 및 모델 설정 변경 시 상태를 초기화합니다. */
	public reset(): void {
		this.entries.clear();
	}
}

export const taskModelCircuitBreaker = new TaskModelCircuitBreaker();

/** 서킷 브레이커 상태를 수동 초기화합니다 (테스트 및 설정 변경 시 사용). */
export function resetQueryOptimizerCircuitBreaker(): void {
	taskModelCircuitBreaker.reset();
}

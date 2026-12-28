/**
 * useConfirmState.svelte.ts
 *
 * 위험 작업의 2단계 확인(Confirm-on-second-click) 상태와 선택적 자동 해제 타이머를
 * 관리하는 공용 Svelte 5 composable입니다.
 */

/** 2단계 확인 상태 옵션 */
export interface UseConfirmOptions {
	/** 지정 시 확인 대기 상태가 해당 시간(ms) 후 자동 해제. 미지정이면 수동 reset 전까지 유지 */
	timeoutMs?: number;
}

/**
 * 단일 대상에 대한 2단계 확인 상태를 반환합니다.
 * 컴포넌트 언마운트 시 예약된 타이머를 자동으로 정리합니다.
 */
export function useConfirmState(options?: UseConfirmOptions) {
	const timeoutMs = options?.timeoutMs ?? 0;
	let confirming = $state(false);
	let timer: number | null = null;

	function clearTimer(): void {
		if (timer !== null) {
			window.clearTimeout(timer);
			timer = null;
		}
	}

	function arm(): void {
		clearTimer();
		confirming = true;
		if (timeoutMs > 0) {
			timer = window.setTimeout(() => {
				timer = null;
				confirming = false;
			}, timeoutMs);
		}
	}

	function reset(): void {
		clearTimer();
		confirming = false;
	}

	/**
	 * `needsConfirm`이 false이거나 이미 확인 대기 중이면 즉시 `onConfirm`을 실행하고 상태를 해제합니다.
	 * 그렇지 않으면 확인 대기 상태로 전환합니다.
	 */
	function confirmOrArm(onConfirm: () => void, needsConfirm = true): void {
		if (!needsConfirm || confirming) {
			reset();
			onConfirm();
			return;
		}
		arm();
	}

	function destroy(): void {
		clearTimer();
	}

	$effect(() => () => {
		clearTimer();
	});

	return {
		get confirming() {
			return confirming;
		},
		arm,
		reset,
		confirmOrArm,
		destroy,
	};
}

/**
 * 목록 항목 ID별 2단계 확인 상태를 반환합니다.
 * 컴포넌트 언마운트 시 예약된 타이머를 자동으로 정리합니다.
 */
export function useConfirmKey<T extends string>(options?: UseConfirmOptions) {
	const timeoutMs = options?.timeoutMs ?? 0;
	let confirmingKey = $state<T | null>(null);
	let timer: number | null = null;

	function clearTimer(): void {
		if (timer !== null) {
			window.clearTimeout(timer);
			timer = null;
		}
	}

	function isConfirming(key: T): boolean {
		return confirmingKey === key;
	}

	function arm(key: T): void {
		clearTimer();
		confirmingKey = key;
		if (timeoutMs > 0) {
			timer = window.setTimeout(() => {
				timer = null;
				if (confirmingKey === key) {
					confirmingKey = null;
				}
			}, timeoutMs);
		}
	}

	function reset(): void {
		clearTimer();
		confirmingKey = null;
	}

	/** 이미 동일 키가 확인 대기 중이면 `onConfirm`을 실행하고 해제, 아니면 해당 키를 확인 대기 상태로 전환합니다. */
	function confirmOrArm(key: T, onConfirm: () => void): void {
		if (confirmingKey === key) {
			reset();
			onConfirm();
			return;
		}
		arm(key);
	}

	function destroy(): void {
		clearTimer();
	}

	$effect(() => () => {
		clearTimer();
	});

	return {
		get confirmingKey() {
			return confirmingKey;
		},
		isConfirming,
		arm,
		reset,
		confirmOrArm,
		destroy,
	};
}

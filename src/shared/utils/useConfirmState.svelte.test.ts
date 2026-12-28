import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync } from 'svelte';
import { useConfirmKey, useConfirmState } from './useConfirmState.svelte.ts';

describe('useConfirmState', () => {
	afterEach(() => {
		vi.useRealTimers();
	});

	it('confirmOrArm은 첫 호출에서 대기 상태로 전환하고 두 번째 호출에서 실행 후 해제한다', () => {
		const onConfirm = vi.fn();
		let state!: ReturnType<typeof useConfirmState>;

		const dispose = $effect.root(() => {
			state = useConfirmState();
		});
		flushSync();

		expect(state.confirming).toBe(false);
		state.confirmOrArm(onConfirm);
		expect(state.confirming).toBe(true);
		expect(onConfirm).not.toHaveBeenCalled();

		state.confirmOrArm(onConfirm);
		expect(state.confirming).toBe(false);
		expect(onConfirm).toHaveBeenCalledTimes(1);

		dispose();
	});

	it('needsConfirm=false이면 즉시 실행하고 대기 상태를 해제한다', () => {
		const onConfirm = vi.fn();
		let state!: ReturnType<typeof useConfirmState>;

		const dispose = $effect.root(() => {
			state = useConfirmState();
		});
		flushSync();

		state.arm();
		expect(state.confirming).toBe(true);
		state.confirmOrArm(onConfirm, false);
		expect(state.confirming).toBe(false);
		expect(onConfirm).toHaveBeenCalledTimes(1);

		dispose();
	});

	it('timeoutMs 지정 시 자동 해제되고 재호출 시 타이머가 리셋된다', () => {
		vi.useFakeTimers();
		let state!: ReturnType<typeof useConfirmState>;

		const dispose = $effect.root(() => {
			state = useConfirmState({ timeoutMs: 3000 });
		});
		flushSync();

		state.arm();
		vi.advanceTimersByTime(2000);
		expect(state.confirming).toBe(true);

		state.arm();
		vi.advanceTimersByTime(2000);
		expect(state.confirming).toBe(true);

		vi.advanceTimersByTime(1000);
		expect(state.confirming).toBe(false);

		dispose();
	});

	it('언마운트 시 예약된 타이머를 정리한다', () => {
		vi.useFakeTimers();
		const clearSpy = vi.spyOn(window, 'clearTimeout');
		let state!: ReturnType<typeof useConfirmState>;

		const dispose = $effect.root(() => {
			state = useConfirmState({ timeoutMs: 5000 });
		});
		flushSync();

		state.arm();
		dispose();
		expect(clearSpy).toHaveBeenCalled();
	});
});

describe('useConfirmKey', () => {
	afterEach(() => {
		vi.useRealTimers();
	});

	it('동일 키 두 번째 호출 시 실행하고, 다른 키 호출 시 확인 대상을 전환한다', () => {
		const onConfirm = vi.fn();
		let state!: ReturnType<typeof useConfirmKey<string>>;

		const dispose = $effect.root(() => {
			state = useConfirmKey<string>();
		});
		flushSync();

		state.confirmOrArm('a', onConfirm);
		expect(state.isConfirming('a')).toBe(true);
		expect(state.isConfirming('b')).toBe(false);

		state.confirmOrArm('b', onConfirm);
		expect(state.isConfirming('a')).toBe(false);
		expect(state.isConfirming('b')).toBe(true);
		expect(onConfirm).not.toHaveBeenCalled();

		state.confirmOrArm('b', onConfirm);
		expect(state.confirmingKey).toBeNull();
		expect(onConfirm).toHaveBeenCalledTimes(1);

		dispose();
	});

	it('timeoutMs 경과 시 confirmingKey를 자동 해제한다', () => {
		vi.useFakeTimers();
		let state!: ReturnType<typeof useConfirmKey<string>>;

		const dispose = $effect.root(() => {
			state = useConfirmKey<string>({ timeoutMs: 3000 });
		});
		flushSync();

		state.arm('x');
		vi.advanceTimersByTime(2999);
		expect(state.isConfirming('x')).toBe(true);

		vi.advanceTimersByTime(1);
		expect(state.confirmingKey).toBeNull();

		dispose();
	});
});

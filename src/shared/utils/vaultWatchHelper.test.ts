import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from 'obsidian';
import { subscribeVaultEvents } from './vaultWatchHelper';

describe('vaultWatchHelper', () => {
	afterEach(() => {
		vi.useRealTimers();
	});

	it('vault.on 또는 offref가 없으면 안전한 no-op cleanup을 반환한다', () => {
		expect(() => subscribeVaultEvents(undefined, ['create'], vi.fn())()).not.toThrow();
		const appWithoutOffref = { vault: { on: vi.fn() } } as unknown as App;
		expect(() => subscribeVaultEvents(appWithoutOffref, ['modify'], vi.fn())()).not.toThrow();
	});

	it('create/modify/delete/rename 이벤트를 모두 구독하고 cleanup 시 offref로 해제한다', () => {
		const onChange = vi.fn();
		const refs = [{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }];
		let idx = 0;
		const on = vi.fn(() => refs[idx++]);
		const offref = vi.fn();
		const app = { vault: { on, offref } } as unknown as App;

		const cleanup = subscribeVaultEvents(app, ['create', 'modify', 'delete', 'rename'], onChange);
		expect(on).toHaveBeenCalledTimes(4);
		expect(on).toHaveBeenNthCalledWith(1, 'create', onChange);
		expect(on).toHaveBeenNthCalledWith(2, 'modify', onChange);
		expect(on).toHaveBeenNthCalledWith(3, 'delete', onChange);
		expect(on).toHaveBeenNthCalledWith(4, 'rename', onChange);

		cleanup();
		expect(offref).toHaveBeenCalledTimes(4);
		for (const ref of refs) {
			expect(offref).toHaveBeenCalledWith(ref);
		}
	});

	it('vault.on이 falsy ref를 반환해도 안전하게 무시하고 cleanup한다', () => {
		const validRef = { id: 1 };
		const on = vi.fn().mockReturnValueOnce(undefined).mockReturnValueOnce(validRef);
		const offref = vi.fn();
		const app = { vault: { on, offref } } as unknown as App;

		const cleanup = subscribeVaultEvents(app, ['create', 'delete'], vi.fn());
		cleanup();
		expect(offref).toHaveBeenCalledTimes(1);
		expect(offref).toHaveBeenCalledWith(validRef);
	});

	it('debounceMs 옵션 지정 시 연속 이벤트를 1회로 병합한다', () => {
		vi.useFakeTimers();
		const onChange = vi.fn();
		const handlers: Array<() => void> = [];
		const on = vi.fn((_event: string, cb: () => void) => {
			handlers.push(cb);
			return { id: handlers.length };
		});
		const offref = vi.fn();
		const app = { vault: { on, offref } } as unknown as App;

		const cleanup = subscribeVaultEvents(app, ['create', 'delete'], onChange, {
			debounceMs: 200,
		});

		handlers[0]();
		vi.advanceTimersByTime(100);
		handlers[1]();
		vi.advanceTimersByTime(199);
		expect(onChange).not.toHaveBeenCalled();

		vi.advanceTimersByTime(1);
		expect(onChange).toHaveBeenCalledTimes(1);

		cleanup();
		expect(offref).toHaveBeenCalledTimes(2);
	});

	it('cleanup 시 대기 중인 debounce 타이머를 취소한다', () => {
		vi.useFakeTimers();
		const onChange = vi.fn();
		const handlers: Array<() => void> = [];
		const on = vi.fn((_event: string, cb: () => void) => {
			handlers.push(cb);
			return { id: 1 };
		});
		const offref = vi.fn();
		const app = { vault: { on, offref } } as unknown as App;

		const cleanup = subscribeVaultEvents(app, ['create'], onChange, { debounceMs: 200 });
		handlers[0]();
		vi.advanceTimersByTime(100);
		cleanup();
		vi.advanceTimersByTime(500);

		expect(onChange).not.toHaveBeenCalled();
		expect(offref).toHaveBeenCalledTimes(1);
	});
});

import { describe, it, expect, vi } from 'vitest';
import type { App } from 'obsidian';
import { subscribeVaultEvents } from '../ui/vaultWatchHelper';

describe('vaultWatchHelper', () => {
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
});

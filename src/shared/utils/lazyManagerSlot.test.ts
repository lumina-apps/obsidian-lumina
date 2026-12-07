import { describe, it, expect, vi } from 'vitest';
import { LazyManagerSlot, type Destroyable } from './lazyManagerSlot';

interface MockManager extends Destroyable {
	id: string;
	destroy: ReturnType<typeof vi.fn<() => void>>;
}

function createDeferred<T>() {
	let resolve!: (value: T) => void;
	let reject!: (reason?: unknown) => void;
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

describe('LazyManagerSlot', () => {
	it('동시 ensure() 호출 시 importFactory와 생성자를 1회만 실행하고 동일 인스턴스를 반환한다', async () => {
		let instance: MockManager | null = null;
		const deferred = createDeferred<() => MockManager>();
		const initSpy = vi.fn().mockResolvedValue(undefined);
		const createSpy = vi.fn((): MockManager => ({
			id: 'mgr-1',
			destroy: vi.fn(),
		}));
		const importSpy = vi.fn(() => deferred.promise);

		const slot = new LazyManagerSlot<MockManager>({
			canLoad: () => true,
			getInstance: () => instance,
			setInstance: (v) => {
				instance = v;
			},
			importFactory: importSpy,
			init: initSpy,
		});

		const p1 = slot.ensure();
		const p2 = slot.ensure();

		expect(importSpy).toHaveBeenCalledTimes(1);

		deferred.resolve(createSpy);
		const [r1, r2] = await Promise.all([p1, p2]);

		expect(r1).toBe(instance);
		expect(r2).toBe(instance);
		expect(createSpy).toHaveBeenCalledTimes(1);
		expect(initSpy).toHaveBeenCalledTimes(1);
	});

	it('canLoad()가 false이면 로드를 시도하지 않고 null을 반환한다', async () => {
		let instance: MockManager | null = null;
		const importSpy = vi.fn();

		const slot = new LazyManagerSlot<MockManager>({
			canLoad: () => false,
			getInstance: () => instance,
			setInstance: (v) => {
				instance = v;
			},
			importFactory: importSpy,
		});

		const res = await slot.ensure();
		expect(res).toBeNull();
		expect(importSpy).not.toHaveBeenCalled();
	});

	it('importFactory 완료 직후 canLoad()가 false로 바뀌면 생성자를 호출하지 않는다', async () => {
		let allowed = true;
		let instance: MockManager | null = null;
		const deferred = createDeferred<() => MockManager>();
		const createSpy = vi.fn((): MockManager => ({
			id: 'mgr',
			destroy: vi.fn(),
		}));

		const slot = new LazyManagerSlot<MockManager>({
			canLoad: () => allowed,
			getInstance: () => instance,
			setInstance: (v) => {
				instance = v;
			},
			importFactory: () => deferred.promise,
		});

		const p = slot.ensure();
		allowed = false;
		deferred.resolve(createSpy);

		const res = await p;
		expect(res).toBeNull();
		expect(createSpy).not.toHaveBeenCalled();
		expect(instance).toBeNull();
	});

	it('init() 완료 후 canLoad()가 false로 바뀌면 생성된 인스턴스를 즉시 destroy()하고 null을 반환한다', async () => {
		let allowed = true;
		let instance: MockManager | null = null;
		const initDeferred = createDeferred<void>();
		const manager: MockManager = {
			id: 'mgr-init',
			destroy: vi.fn(),
		};

		const slot = new LazyManagerSlot<MockManager>({
			canLoad: () => allowed,
			getInstance: () => instance,
			setInstance: (v) => {
				instance = v;
			},
			importFactory: async () => () => manager,
			init: () => initDeferred.promise,
		});

		const p = slot.ensure();
		await vi.waitFor(() => {
			expect(manager.destroy).not.toHaveBeenCalled();
		});

		allowed = false;
		initDeferred.resolve();

		const res = await p;
		expect(res).toBeNull();
		expect(manager.destroy).toHaveBeenCalledTimes(1);
		expect(instance).toBeNull();
	});

	it('외부에서 인스턴스 필드를 null로 초기화한 뒤 ensure()를 호출하면 새로 로드한다', async () => {
		let instance: MockManager | null = null;
		let seq = 0;

		const slot = new LazyManagerSlot<MockManager>({
			canLoad: () => true,
			getInstance: () => instance,
			setInstance: (v) => {
				instance = v;
			},
			importFactory: async () => () => ({
				id: `mgr-${++seq}`,
				destroy: vi.fn(),
			}),
		});

		const first = await slot.ensure();
		expect(first?.id).toBe('mgr-1');

		// 외부 코드(예: 설정 UI/E2E)에서 필드를 직접 비운 상황 시뮬레이션
		instance = null;

		const second = await slot.ensure();
		expect(second?.id).toBe('mgr-2');
		expect(instance).toBe(second);
	});

	it('destroy()는 보관 중인 인스턴스의 destroy()를 호출하고 필드를 null로 만든다', async () => {
		let instance: MockManager | null = null;
		const manager: MockManager = {
			id: 'mgr-destroy',
			destroy: vi.fn(),
		};

		const slot = new LazyManagerSlot<MockManager>({
			canLoad: () => true,
			getInstance: () => instance,
			setInstance: (v) => {
				instance = v;
			},
			importFactory: async () => () => manager,
		});

		await slot.ensure();
		slot.destroy();

		expect(manager.destroy).toHaveBeenCalledTimes(1);
		expect(instance).toBeNull();
	});

	it('importFactory 또는 init 실패 시 loadingPromise를 정리하여 이후 재시도가 가능하다', async () => {
		let instance: MockManager | null = null;
		let shouldFail = true;

		const slot = new LazyManagerSlot<MockManager>({
			canLoad: () => true,
			getInstance: () => instance,
			setInstance: (v) => {
				instance = v;
			},
			importFactory: async () => {
				if (shouldFail) throw new Error('boom');
				return () => ({ id: 'recovered', destroy: vi.fn() });
			},
		});

		await expect(slot.ensure()).rejects.toThrow('boom');
		expect(instance).toBeNull();

		shouldFail = false;
		const recovered = await slot.ensure();
		expect(recovered?.id).toBe('recovered');
	});
});

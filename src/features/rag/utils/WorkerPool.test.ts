import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { WorkerPool } from './WorkerPool';
import type { WorkerResponse } from '../../../shared/types/rag.types';
import { WebGpuFallbackRequiredError } from '../../../shared/utils/webgpuUtils';

/** 테스트용 가상 Web Worker 구현 */
class FakeWorker {
	private listeners = new Map<string, Set<(ev: Event) => void>>();
	public postedMessages: unknown[] = [];
	public terminated = false;

	addEventListener(type: string, cb: (ev: Event) => void): void {
		if (!this.listeners.has(type)) {
			this.listeners.set(type, new Set());
		}
		this.listeners.get(type)?.add(cb);
	}

	removeEventListener(type: string, cb: (ev: Event) => void): void {
		this.listeners.get(type)?.delete(cb);
	}

	postMessage(msg: unknown): void {
		this.postedMessages.push(msg);
	}

	terminate(): void {
		this.terminated = true;
	}

	emitMessage(data: WorkerResponse): void {
		const ev = { data } as MessageEvent<WorkerResponse>;
		for (const cb of this.listeners.get('message') ?? []) {
			cb(ev);
		}
	}

	emitError(message: string): void {
		const ev = new ErrorEvent('error', { message });
		for (const cb of this.listeners.get('error') ?? []) {
			cb(ev);
		}
	}
}

describe('WorkerPool', () => {
	let spawnedWorkers: FakeWorker[];
	let origWorker: typeof window.Worker;

	beforeEach(() => {
		vi.clearAllMocks();
		spawnedWorkers = [];
		origWorker = window.Worker;
		const MockWorkerCtor = vi.fn().mockImplementation(function () {
			const w = new FakeWorker();
			spawnedWorkers.push(w);
			return w;
		});
		window.Worker = MockWorkerCtor as unknown as typeof window.Worker;
	});

	afterEach(() => {
		vi.useRealTimers();
		window.Worker = origWorker;
	});

	it('init은 워커들을 순차 초기화하고 progress, 실제 장치 및 폴백 사유를 반영한다', async () => {
		const pool = new WorkerPool();
		const onProgress = vi.fn();

		const initPromise = pool.init(
			2,
			'blob:worker',
			{ cacheDir: '/cache', modelName: 'bge-m3', pluginDir: '/plugin', device: 'webgpu' },
			onProgress,
		);

		// 첫 번째 워커 progress & ready
		expect(spawnedWorkers).toHaveLength(1);
		spawnedWorkers[0].emitMessage({ type: 'progress', progress: 0.5, status: 'downloading' });
		expect(onProgress).toHaveBeenCalledWith(0.5, 'downloading');
		spawnedWorkers[0].emitMessage({
			type: 'ready',
			actualDevice: 'wasm',
			fallbackReason: 'adapter-unavailable',
		});

		await Promise.resolve();
		await Promise.resolve();
		expect(spawnedWorkers).toHaveLength(2);
		spawnedWorkers[1].emitMessage({ type: 'ready', actualDevice: 'wasm' });

		await initPromise;

		expect(pool.ready).toBe(true);
		expect(pool.activeWorkerCount).toBe(2);
		expect(pool.actualDevice).toBe('wasm');
		expect(pool.fallbackReason).toBe('adapter-unavailable');
	});

	it('getNextWorker는 라운드로빈으로 준비된 워커를 반환하고 없으면 예외를 반환한다', async () => {
		const pool = new WorkerPool();
		expect(() => pool.getNextWorker()).toThrow('사용 가능한 Worker가 없습니다.');

		const initPromise = pool.init(2, 'blob:w', { cacheDir: '/c', modelName: 'm' });
		spawnedWorkers[0].emitMessage({ type: 'ready' });
		await Promise.resolve();
		await Promise.resolve();
		spawnedWorkers[1].emitMessage({ type: 'ready' });
		await initPromise;

		const w1 = pool.getNextWorker();
		const w2 = pool.getNextWorker();
		const w3 = pool.getNextWorker();
		expect(w1).not.toBe(w2);
		expect(w3).toBe(w1);
	});

	it('result 및 error(일반/WebGPU 폴백) 메시지를 대응 요청에 전달한다', async () => {
		const pool = new WorkerPool();
		const initPromise = pool.init(1, 'blob:w', { cacheDir: '/c', modelName: 'm' });
		spawnedWorkers[0].emitMessage({ type: 'ready', actualDevice: 'webgpu' });
		await initPromise;

		const inst = pool.getNextWorker();
		const embedReq = new Promise<number[][]>((resolve, reject) => {
			inst.embedRequests.add('req-embed', resolve, reject);
		});
		spawnedWorkers[0].emitMessage({ type: 'result', requestId: 'req-embed', embeddings: [[1, 2]] });
		await expect(embedReq).resolves.toEqual([[1, 2]]);

		const fallbackReq = new Promise<number[][]>((resolve, reject) => {
			inst.embedRequests.add('req-fb', resolve, reject);
		});
		spawnedWorkers[0].emitMessage({
			type: 'error',
			requestId: 'req-fb',
			message: 'device lost',
			webgpuFallbackRequired: true,
		});
		await expect(fallbackReq).rejects.toBeInstanceOf(WebGpuFallbackRequiredError);
	});

	it('init 중 error 메시지 또는 worker error 이벤트 발생 시 초기화를 중단하고 자원을 정리한다', async () => {
		const pool = new WorkerPool();
		const p1 = pool.init(1, 'blob:w', { cacheDir: '/c', modelName: 'm', device: 'webgpu' });
		spawnedWorkers[0].emitMessage({
			type: 'error',
			requestId: 'init',
			message: 'webgpu init crash',
			webgpuFallbackRequired: true,
		});
		await expect(p1).rejects.toBeInstanceOf(WebGpuFallbackRequiredError);
		expect(pool.ready).toBe(false);

		const p2 = pool.init(1, 'blob:w', { cacheDir: '/c', modelName: 'm' });
		spawnedWorkers[1].emitError('uncaught syntax error');
		await expect(p2).rejects.toThrow('Worker 오류: uncaught syntax error');
		expect(spawnedWorkers[1].terminated).toBe(true);
	});

	it('WebGPU 모드 graceful terminate는 유예 타이머·terminated 응답·immediate 종료를 올바르게 처리한다', async () => {
		vi.useFakeTimers();
		const pool = new WorkerPool();
		const p = pool.init(2, 'blob:w', { cacheDir: '/c', modelName: 'm', device: 'webgpu' });
		spawnedWorkers[0].emitMessage({ type: 'ready', actualDevice: 'webgpu' });
		await Promise.resolve();
		await Promise.resolve();
		spawnedWorkers[1].emitMessage({ type: 'ready', actualDevice: 'webgpu' });
		await p;

		pool.terminate(false);
		expect(pool.ready).toBe(false);
		expect(spawnedWorkers[0].terminated).toBe(false);

		// 첫 번째 워커가 terminated 응답을 보내면 즉시 terminate
		spawnedWorkers[0].emitMessage({ type: 'terminated' });
		expect(spawnedWorkers[0].terminated).toBe(true);

		// 두 번째 워커는 300ms 타임아웃 경과 시 강제 terminate
		expect(spawnedWorkers[1].terminated).toBe(false);
		vi.advanceTimersByTime(300);
		expect(spawnedWorkers[1].terminated).toBe(true);
	});

	it('setFallbackReason은 실제 장치와 폴백 사유를 외부에서 갱신한다', () => {
		const pool = new WorkerPool();
		pool.setFallbackReason('manual-fallback');
		expect(pool.actualDevice).toBe('wasm');
		expect(pool.fallbackReason).toBe('manual-fallback');
	});

	it('terminateWorker는 응답 없는 워커를 즉시 종료·제거하고 pending 요청을 reject한다', async () => {
		const pool = new WorkerPool();
		const p = pool.init(2, 'blob:w', { cacheDir: '/c', modelName: 'm' });
		spawnedWorkers[0].emitMessage({ type: 'ready' });
		await Promise.resolve();
		await Promise.resolve();
		spawnedWorkers[1].emitMessage({ type: 'ready' });
		await p;

		const stalledWorker = pool.getNextWorker();
		const pendingReq = new Promise<number[][]>((resolve, reject) => {
			stalledWorker.embedRequests.add('req-stalled', resolve, reject);
		});

		pool.terminateWorker(stalledWorker, new Error('Worker embed request timed out'));

		await expect(pendingReq).rejects.toThrow('Worker embed request timed out');
		expect(stalledWorker.isReady).toBe(false);
		expect(spawnedWorkers[0].terminated).toBe(true);
		expect(pool.activeWorkerCount).toBe(1);
		expect(pool.getNextWorker()).not.toBe(stalledWorker);
	});

	it('replenishWorkers는 제거된 워커 슬롯을 새 워커로 재생성해 목표 수를 복구한다', async () => {
		const pool = new WorkerPool();
		const p = pool.init(2, 'blob:w', { cacheDir: '/c', modelName: 'm' });
		spawnedWorkers[0].emitMessage({ type: 'ready' });
		await Promise.resolve();
		await Promise.resolve();
		spawnedWorkers[1].emitMessage({ type: 'ready' });
		await p;

		const stalledWorker = pool.getNextWorker();
		pool.terminateWorker(stalledWorker, new Error('timeout'));
		expect(pool.activeWorkerCount).toBe(1);

		const replenishPromise = pool.replenishWorkers();
		expect(spawnedWorkers).toHaveLength(3);
		spawnedWorkers[2].emitMessage({ type: 'ready' });
		await replenishPromise;

		expect(pool.activeWorkerCount).toBe(2);
	});
});

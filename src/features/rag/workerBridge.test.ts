import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EmbeddingWorkerBridge } from './workerBridge';
import { DocumentParserRouter } from './parsers/DocumentParserRouter';
import { WebGpuFallbackRequiredError } from '../../shared/utils/webgpuUtils';

const mockWorkerPoolInit = vi.fn().mockResolvedValue(undefined);
const mockWorkerPoolTerminate = vi.fn();
const mockWorkerPoolTerminateWorker = vi.fn();
const mockWorkerPoolSetFallbackReason = vi.fn();
let mockWorkerPoolReady = true;
let mockWorkerPoolActiveCount = 2;
let mockWorkerPoolDevice: 'wasm' | 'webgpu' = 'wasm';

const mockWorkerInstance = {
	worker: { postMessage: vi.fn() },
	embedRequests: {
		add: vi.fn((_requestId: string, resolve: (vecs: number[][]) => void, _reject?: (err: Error) => void) => {
			resolve([[0.1, 0.2]]);
		}),
	},
};

vi.mock('./utils/WorkerPool', () => ({
	WorkerPool: class {
		init = mockWorkerPoolInit;
		terminate = mockWorkerPoolTerminate;
		terminateWorker = mockWorkerPoolTerminateWorker;
		setFallbackReason = mockWorkerPoolSetFallbackReason;
		getNextWorker = vi.fn().mockReturnValue(mockWorkerInstance);
		get ready() { return mockWorkerPoolReady; }
		get activeWorkerCount() { return mockWorkerPoolActiveCount; }
		get actualDevice() { return mockWorkerPoolDevice; }
	}
}));

vi.mock('./utils/EmbeddingCacheManager', () => ({
	EmbeddingCacheManager: class {
		init = vi.fn();
		ensureLoaded = vi.fn().mockResolvedValue(undefined);
		get = vi.fn();
		set = vi.fn();
		trimCacheIfNecessary = vi.fn();
		persistCache = vi.fn().mockResolvedValue(undefined);
	}
}));

vi.mock('./utils/workerCodec', () => ({
	decompressWorkerCode: vi.fn().mockResolvedValue('console.log("worker");')
}));

vi.mock('../../shared/debugLogger', () => ({
	debugLogger: {
		logWarn: vi.fn(),
		logInfo: vi.fn(),
		logError: vi.fn(),
		logSystem: vi.fn(),
	}
}));

vi.mock('../../shared/locales/helpers', () => ({
	t: (key: string) => key
}));

describe('EmbeddingWorkerBridge', () => {
	let bridge: EmbeddingWorkerBridge;
	let createdUrls: string[] = [];
	let revokedUrls: string[] = [];

	beforeEach(() => {
		vi.clearAllMocks();
		mockWorkerPoolReady = true;
		mockWorkerPoolActiveCount = 2;
		mockWorkerPoolDevice = 'wasm';
		createdUrls = [];
		revokedUrls = [];

		let counter = 0;
		vi.stubGlobal('URL', {
			createObjectURL: vi.fn((_blob: Blob) => {
				const url = `blob:test-url-${++counter}`;
				createdUrls.push(url);
				return url;
			}),
			revokeObjectURL: vi.fn((url: string) => {
				revokedUrls.push(url);
			}),
		});

		bridge = new EmbeddingWorkerBridge();
	});

	afterEach(() => {
		bridge.terminate();
		vi.unstubAllGlobals();
	});

	it('should create a Blob URL on init and pass to workerPool', async () => {
		await bridge.init('test-model', '/mock/cache');

		expect(URL.createObjectURL).toHaveBeenCalledTimes(1);
		expect(mockWorkerPoolInit).toHaveBeenCalledWith(
			expect.any(Number),
			createdUrls[0],
			expect.objectContaining({ modelName: 'test-model', cacheDir: '/mock/cache' }),
			undefined
		);
		expect(bridge.ready).toBe(true);
	});

	it('should revoke Blob URL on terminate', async () => {
		await bridge.init('test-model', '/mock/cache');
		const url = createdUrls[0];

		bridge.terminate();

		expect(URL.revokeObjectURL).toHaveBeenCalledWith(url);
		expect(revokedUrls).toContain(url);
		expect(mockWorkerPoolTerminate).toHaveBeenCalled();
		expect(bridge.ready).toBe(false);
	});

	it('should revoke previous Blob URL when reinitialized', async () => {
		await bridge.init('model-1', '/mock/cache');
		const firstUrl = createdUrls[0];

		await bridge.init('model-2', '/mock/cache');
		const secondUrl = createdUrls[1];

		expect(revokedUrls).toContain(firstUrl);
		expect(URL.revokeObjectURL).toHaveBeenCalledWith(firstUrl);
		expect(firstUrl).not.toBe(secondUrl);
	});

	it('should deduplicate concurrent ensureReady calls via reinitPromise', async () => {
		await bridge.init('test-model', '/mock/cache');
		bridge.terminate();

		// Simulate bridge is idle/not ready
		mockWorkerPoolReady = false;

		// Trigger multiple concurrent embed calls while not ready
		let initCallCount = 0;
		mockWorkerPoolInit.mockImplementation(async () => {
			initCallCount++;
			await new Promise(resolve => setTimeout(resolve, 50));
			mockWorkerPoolReady = true;
		mockWorkerPoolActiveCount = 2;
		mockWorkerPoolDevice = 'wasm';
		});

		const p1 = bridge.embed(['text 1']);
		const p2 = bridge.embed(['text 2']);

		await Promise.all([p1, p2]);

		// workerPool.init should only have been called once despite 2 concurrent requests
		expect(initCallCount).toBe(1);
	});

	it('should not pass onProgress callback when reviving workers from idle state', async () => {
		const onProgress = vi.fn();
		await bridge.init('test-model', '/mock/cache', '/mock/plugin', onProgress);
		expect(mockWorkerPoolInit).toHaveBeenLastCalledWith(
			expect.any(Number),
			expect.any(String),
			expect.objectContaining({ modelName: 'test-model', cacheDir: '/mock/cache', pluginDir: '/mock/plugin' }),
			onProgress
		);

		bridge.terminate();
		mockWorkerPoolReady = false;
		mockWorkerPoolInit.mockImplementationOnce(async () => {
			mockWorkerPoolReady = true;
		mockWorkerPoolActiveCount = 2;
		mockWorkerPoolDevice = 'wasm';
		});

		await bridge.embed(['query text']);

		expect(mockWorkerPoolInit).toHaveBeenLastCalledWith(
			expect.any(Number),
			expect.any(String),
			expect.objectContaining({ modelName: 'test-model', cacheDir: '/mock/cache', pluginDir: '/mock/plugin' }),
			undefined
		);
	});

	it('should delegate parse() to DocumentParserRouter.parseBinary', async () => {
		const spy = vi.spyOn(DocumentParserRouter, 'parseBinary').mockResolvedValue('parsed binary text');
		const buf = new ArrayBuffer(8);

		const result = await bridge.parse(buf, 'docx');

		expect(spy).toHaveBeenCalledWith(buf, 'docx');
		expect(result).toBe('parsed binary text');
		spy.mockRestore();
	});

	it('webgpu 장치 지정 시 워커 수를 1로 고정하고 ensureReady 재초기화에서도 device를 유지한다', async () => {
		await bridge.init('test-model', '/mock/cache', '/mock/plugin', undefined, 'webgpu');

		expect(mockWorkerPoolInit).toHaveBeenLastCalledWith(
			1,
			expect.any(String),
			expect.objectContaining({
				modelName: 'test-model',
				cacheDir: '/mock/cache',
				pluginDir: '/mock/plugin',
				device: 'webgpu',
			}),
			undefined,
		);

		bridge.terminate();
		mockWorkerPoolReady = false;
		mockWorkerPoolInit.mockImplementationOnce(async () => {
			mockWorkerPoolReady = true;
		mockWorkerPoolActiveCount = 2;
		mockWorkerPoolDevice = 'wasm';
		});

		await bridge.embed(['hello']);

		expect(mockWorkerPoolInit).toHaveBeenLastCalledWith(
			1,
			expect.any(String),
			expect.objectContaining({
				modelName: 'test-model',
				cacheDir: '/mock/cache',
				pluginDir: '/mock/plugin',
				device: 'webgpu',
			}),
			undefined,
		);
	});

	it('WebGPU 초기화가 WebGpuFallbackRequiredError로 실패하면 새 WASM 워커 풀로 재생성한다', async () => {
		mockWorkerPoolInit
			.mockRejectedValueOnce(new WebGpuFallbackRequiredError('shader failed'))
			.mockResolvedValueOnce(undefined);

		await bridge.init('test-model', '/mock/cache', undefined, undefined, 'webgpu');

		expect(mockWorkerPoolTerminate).toHaveBeenCalledWith(true);
		expect(mockWorkerPoolInit).toHaveBeenCalledTimes(2);
		expect(mockWorkerPoolInit).toHaveBeenLastCalledWith(
			expect.any(Number),
			expect.any(String),
			expect.objectContaining({ device: 'wasm' }),
			undefined,
		);
		expect(mockWorkerPoolSetFallbackReason).toHaveBeenCalledWith('shader failed');
	});

	it('WebGPU 런타임 추론이 WebGpuFallbackRequiredError로 실패하면 새 WASM 워커 풀로 복구하고 재시도한다', async () => {
		const onRuntimeFallback = vi.fn();
		await bridge.init('test-model', '/mock/cache', undefined, undefined, 'webgpu', onRuntimeFallback);
		mockWorkerInstance.embedRequests.add
			.mockImplementationOnce((_requestId: string, _resolve: (vecs: number[][]) => void, reject?: (err: Error) => void) => {
				reject?.(new WebGpuFallbackRequiredError('WebGPU device lost'));
			})
			.mockImplementationOnce((_requestId: string, resolve: (vecs: number[][]) => void) => {
				resolve([[0.5, 0.6]]);
			});

		const vecs = await bridge.embed(['hello']);

		expect(vecs).toEqual([[0.5, 0.6]]);
		expect(onRuntimeFallback).toHaveBeenCalledWith('WebGPU device lost');
		expect(mockWorkerPoolInit).toHaveBeenLastCalledWith(
			expect.any(Number),
			expect.any(String),
			expect.objectContaining({ device: 'wasm' }),
			undefined,
		);
		expect(mockWorkerPoolSetFallbackReason).toHaveBeenCalledWith('WebGPU device lost');
	});

	it('유휴 종료 후 워커 재기동 이후에도 WebGPU 런타임 폴백 콜백이 유지되어 호출된다', async () => {
		const onRuntimeFallback = vi.fn();
		await bridge.init('test-model', '/mock/cache', undefined, undefined, 'webgpu', onRuntimeFallback);

		// 5분 유휴 종료 시뮬레이션
		bridge.terminate();
		mockWorkerPoolReady = false;
		mockWorkerPoolInit.mockImplementationOnce(async () => {
			mockWorkerPoolReady = true;
		mockWorkerPoolActiveCount = 2;
		mockWorkerPoolDevice = 'wasm';
		});

		mockWorkerInstance.embedRequests.add
			.mockImplementationOnce((_requestId: string, _resolve: (vecs: number[][]) => void, reject?: (err: Error) => void) => {
				reject?.(new WebGpuFallbackRequiredError('WebGPU lost after revive'));
			})
			.mockImplementationOnce((_requestId: string, resolve: (vecs: number[][]) => void) => {
				resolve([[0.7, 0.8]]);
			});

		const vecs = await bridge.embed(['hello after idle']);

		expect(vecs).toEqual([[0.7, 0.8]]);
		expect(onRuntimeFallback).toHaveBeenCalledWith('WebGPU lost after revive');
	});

	it('진행 중인 embed()가 있을 때 이전 유휴 타이머가 발화해도 워커를 종료하지 않는다', async () => {
		vi.useFakeTimers();
		mockWorkerPoolInit.mockResolvedValue(undefined);
		try {
			await bridge.init('test-model', '/mock/cache');
			mockWorkerPoolTerminate.mockClear();

			// 마지막 작업 후 4분 50초 경과
			await vi.advanceTimersByTimeAsync(290_000);

			let resolveEmbed: ((vecs: number[][]) => void) | undefined;
			mockWorkerInstance.embedRequests.add.mockImplementationOnce(
				(_requestId: string, resolve: (vecs: number[][]) => void) => {
					resolveEmbed = resolve;
				},
			);

			const embedPromise = bridge.embed(['long running text']);
			// 유휴 타이머 만료 시점(300초)을 넘겨 20초 추가 경과
			await vi.advanceTimersByTimeAsync(20_000);
			expect(mockWorkerPoolTerminate).not.toHaveBeenCalled();
			expect(resolveEmbed).toBeDefined();

			resolveEmbed?.([[0.2, 0.3]]);
			const result = await embedPromise;
			expect(result).toEqual([[0.2, 0.3]]);

			// 완료 후 다시 5분이 지나야 종료되어야 함
			await vi.advanceTimersByTimeAsync(299_000);
			expect(mockWorkerPoolTerminate).not.toHaveBeenCalled();
			await vi.advanceTimersByTimeAsync(1_000);
			expect(mockWorkerPoolTerminate).toHaveBeenCalledTimes(1);
		} finally {
			vi.useRealTimers();
		}
	});

	it('WebGPU 런타임 폴백 중 동시에 호출된 embed()는 webgpuFallbackPromise를 대기하고 init()을 중복 실행하지 않는다', async () => {
		const flush = async (n = 12) => {
			for (let i = 0; i < n; i++) await Promise.resolve();
		};
		mockWorkerPoolInit.mockResolvedValue(undefined);
		await bridge.init('test-model', '/mock/cache', undefined, undefined, 'webgpu');
		mockWorkerPoolInit.mockClear();

		let resolveFallbackInit: (() => void) | undefined;
		mockWorkerPoolInit.mockImplementationOnce(async () => {
			await new Promise<void>(resolve => {
				resolveFallbackInit = resolve;
			});
			mockWorkerPoolReady = true;
		mockWorkerPoolActiveCount = 2;
		mockWorkerPoolDevice = 'wasm';
		});

		let resolveFirstRetry: ((vecs: number[][]) => void) | undefined;
		let resolveSecond: ((vecs: number[][]) => void) | undefined;
		mockWorkerInstance.embedRequests.add
			.mockImplementationOnce((_requestId: string, _resolve: (vecs: number[][]) => void, reject?: (err: Error) => void) => {
				mockWorkerPoolReady = false;
				reject?.(new WebGpuFallbackRequiredError('WebGPU lost'));
			})
			.mockImplementationOnce((_requestId: string, resolve: (vecs: number[][]) => void) => {
				resolveFirstRetry = resolve;
			})
			.mockImplementationOnce((_requestId: string, resolve: (vecs: number[][]) => void) => {
				resolveSecond = resolve;
			});

		const p1 = bridge.embed(['first']);
		await flush();
		expect(resolveFallbackInit).toBeDefined();

		// 폴백 init 진행 중 두 번째 요청 진입
		const p2 = bridge.embed(['second']);
		await flush();

		expect(mockWorkerPoolInit).toHaveBeenCalledTimes(1);

		resolveFallbackInit?.();
		await flush(20);

		// 두 번째 요청까지 init 중복 없이 완료
		expect(mockWorkerPoolInit).toHaveBeenCalledTimes(1);
		expect(resolveFirstRetry).toBeDefined();
		expect(resolveSecond).toBeDefined();

		resolveFirstRetry?.([[0.1, 0.1]]);
		resolveSecond?.([[0.2, 0.2]]);
		const [r1, r2] = await Promise.all([p1, p2]);
		expect([r1, r2]).toContainEqual([[0.1, 0.1]]);
		expect([r1, r2]).toContainEqual([[0.2, 0.2]]);
	});

	it('120초 타임아웃 발생 시 해당 워커를 terminateWorker로 강제 종료하고 풀이 비면 재초기화 가능 상태로 전환한다', async () => {
		vi.useFakeTimers();
		mockWorkerPoolInit.mockResolvedValue(undefined);
		try {
			await bridge.init('test-model', '/mock/cache');
			let rejectPending: ((err: Error) => void) | undefined;
			mockWorkerInstance.embedRequests.add.mockImplementationOnce(
				(_requestId: string, _resolve: (vecs: number[][]) => void, reject?: (err: Error) => void) => {
					rejectPending = reject;
				},
			);
			mockWorkerPoolTerminateWorker.mockImplementationOnce((_inst: unknown, reason: Error) => {
				mockWorkerPoolActiveCount = 0;
				mockWorkerPoolReady = false;
				rejectPending?.(reason);
			});

			const embedPromise = bridge.embed(['hung text']);
			const assertion = expect(embedPromise).rejects.toThrow('Worker embed request timed out');
			await vi.advanceTimersByTimeAsync(120_000);
			await assertion;

			expect(mockWorkerPoolTerminateWorker).toHaveBeenCalledTimes(1);
			expect(bridge.ready).toBe(false);
		} finally {
			vi.useRealTimers();
		}
	});
});

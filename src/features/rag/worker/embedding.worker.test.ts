import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { WorkerRequest, WorkerResponse } from '../../../shared/types/rag.types';

const mockPipelineFn = vi.fn();
const mockProbeWebGpu = vi.fn();
const mockIsWebGpuRuntimeError = vi.fn();
const mockResolveOrtWasmPaths = vi.fn();
const mockRevokeWasmBlobUrls = vi.fn();

vi.mock('@huggingface/transformers', () => ({
	env: {
		cacheDir: '',
		allowRemoteModels: true,
		allowLocalModels: false,
		backends: { onnx: {} },
	},
	pipeline: (...args: unknown[]) => mockPipelineFn(...args),
}));

vi.mock('../../../shared/utils/webgpuUtils', async () => {
	const actual = await vi.importActual<typeof import('../../../shared/utils/webgpuUtils')>('../../../shared/utils/webgpuUtils');
	return {
		...actual,
		probeWebGpuCapability: (...args: unknown[]) => mockProbeWebGpu(...args),
		isWebGpuRuntimeError: (...args: unknown[]) => mockIsWebGpuRuntimeError(...args),
	};
});

vi.mock('./wasmPathResolver', () => ({
	resolveOrtWasmPaths: (...args: unknown[]) => mockResolveOrtWasmPaths(...args),
	revokeWasmBlobUrls: (...args: unknown[]) => mockRevokeWasmBlobUrls(...args),
}));

/** 워커의 순차 메시지 큐 처리가 완료될 때까지 마이크로태스크와 매크로태스크를 소진 */
async function flushWorkerQueue(): Promise<void> {
	for (let i = 0; i < 40; i++) {
		await Promise.resolve();
	}
	await new Promise((resolve) => setTimeout(resolve, 0));
}

describe('embedding.worker', () => {
	let messageHandler: ((ev: MessageEvent<WorkerRequest>) => void) | null = null;
	let sentMessages: WorkerResponse[] = [];
	let origPostMessage: typeof globalThis.postMessage;
	let origClose: ((...args: unknown[]) => void) | undefined;
	let addListenerSpy: ReturnType<typeof vi.spyOn>;
	let closeMock: ReturnType<typeof vi.fn<() => void>>;

	beforeEach(async () => {
		vi.resetModules();
		vi.clearAllMocks();
		sentMessages = [];
		messageHandler = null;

		origPostMessage = globalThis.postMessage;
		const selfObj = globalThis as unknown as {
			postMessage: (msg: WorkerResponse) => void;
			close?: () => void;
		};
		origClose = selfObj.close;
		selfObj.postMessage = vi.fn((msg: WorkerResponse) => {
			sentMessages.push(msg);
		});
		closeMock = vi.fn<() => void>();
		selfObj.close = closeMock;

		const origAdd = globalThis.addEventListener.bind(globalThis);
		addListenerSpy = vi.spyOn(globalThis, 'addEventListener').mockImplementation(((
			type: string,
			listener: EventListenerOrEventListenerObject,
		) => {
			if (type === 'message' && typeof listener === 'function') {
				messageHandler = listener as (ev: MessageEvent<WorkerRequest>) => void;
				return;
			}
			origAdd(type, listener);
		}) as typeof globalThis.addEventListener);

		mockResolveOrtWasmPaths.mockResolvedValue({
			wasmPaths: { mjs: 'blob:mjs', wasm: 'blob:wasm' },
			blobUrls: ['blob:mjs', 'blob:wasm'],
			source: 'plugin-dir',
		});
		mockProbeWebGpu.mockResolvedValue({ available: false, fp16Supported: false, reason: 'no-gpu' });
		mockIsWebGpuRuntimeError.mockReturnValue(false);

		await import('./embedding.worker');
	});

	afterEach(() => {
		addListenerSpy.mockRestore();
		const selfObj = globalThis as unknown as {
			postMessage: typeof globalThis.postMessage;
			close?: () => void;
		};
		selfObj.postMessage = origPostMessage;
		if (origClose) {
			selfObj.close = origClose;
		} else {
			delete selfObj.close;
		}
	});

	function dispatch(msg: WorkerRequest): void {
		messageHandler?.({ data: msg } as MessageEvent<WorkerRequest>);
	}

	it('초기화 전 embed/whisper-transcribe 요청 시 에러 메시지를 반환한다', async () => {
		dispatch({ type: 'embed', requestId: 'e1', texts: ['hello'] });
		dispatch({ type: 'whisper-transcribe', requestId: 'w1', audioData: new Float32Array([0.1]) });
		await flushWorkerQueue();

		expect(sentMessages).toEqual([
			{ type: 'error', requestId: 'e1', message: 'Model is not initialized. Send init message first.' },
			{ type: 'error', requestId: 'w1', message: 'Whisper model is not initialized.' },
		]);
	});

	it('init -> embed -> terminate 전체 수명주기와 진행률/WASM Blob 정리를 수행한다', async () => {
		const tensorDispose = vi.fn();
		const pipeDispose = vi.fn().mockResolvedValue(undefined);
		const fakeExtractor = Object.assign(
			vi.fn().mockResolvedValue({
				dims: [2, 2],
				data: new Float32Array([0.1, 0.2, 0.3, 0.4]),
				dispose: tensorDispose,
			}),
			{ dispose: pipeDispose },
		);

		mockPipelineFn.mockImplementation(async (_task: string, _model: string, opts?: { progress_callback?: (info: { status: string; file?: string; progress?: number }) => void }) => {
			opts?.progress_callback?.({ status: 'initiate', file: 'model.onnx' });
			opts?.progress_callback?.({ status: 'progress', file: 'model.onnx', progress: 50 });
			opts?.progress_callback?.({ status: 'done', file: 'model.onnx' });
			return fakeExtractor;
		});

		dispatch({ type: 'init', modelName: 'bge-m3', cacheDir: '/cache', pluginDir: '/plugin', device: 'wasm' });
		dispatch({ type: 'embed', requestId: 'emb-1', texts: ['a', 'b'] });
		dispatch({ type: 'terminate' });
		await flushWorkerQueue();

		expect(sentMessages.some((m) => m.type === 'progress')).toBe(true);
		expect(sentMessages).toContainEqual({ type: 'ready', actualDevice: 'wasm' });
		const resultMsg = sentMessages.find((m) => m.type === 'result');
		expect(resultMsg).toBeDefined();
		if (resultMsg?.type === 'result') {
			expect(resultMsg.requestId).toBe('emb-1');
			expect(resultMsg.embeddings[0][0]).toBeCloseTo(0.1, 5);
			expect(resultMsg.embeddings[1][1]).toBeCloseTo(0.4, 5);
		}
		expect(tensorDispose).toHaveBeenCalledTimes(1);
		expect(pipeDispose).toHaveBeenCalledTimes(1);
		expect(mockRevokeWasmBlobUrls).toHaveBeenCalledWith(['blob:mjs', 'blob:wasm']);
		expect(sentMessages).toContainEqual({ type: 'terminated' });
		expect(closeMock).toHaveBeenCalledTimes(1);
	});

	it('WebGPU 프로브 실패 시 WASM 폴백 및 fallbackReason을 전달하고, WebGPU 런타임 에러 시 폴백 플래그를 반환한다', async () => {
		mockProbeWebGpu.mockResolvedValueOnce({ available: false, fp16Supported: false, reason: 'blocklisted' });
		const fakeWasmPipe = vi.fn();
		mockPipelineFn.mockResolvedValueOnce(fakeWasmPipe);

		dispatch({ type: 'init', modelName: 'm', cacheDir: '/c', device: 'webgpu' });
		await flushWorkerQueue();
		expect(sentMessages).toContainEqual({
			type: 'ready',
			actualDevice: 'wasm',
			fallbackReason: 'blocklisted',
		});

		// WebGPU 초기화 성공 후 추론 런타임 오류 시 webgpuFallbackRequired=true 반환
		sentMessages = [];
		mockProbeWebGpu.mockResolvedValueOnce({ available: true, fp16Supported: true });
		const pipeDispose = vi.fn().mockResolvedValue(undefined);
		const failingGpuPipe = Object.assign(
			vi.fn().mockRejectedValue(new Error('GPU device lost')),
			{ dispose: pipeDispose },
		);
		mockPipelineFn.mockResolvedValueOnce(failingGpuPipe);
		mockIsWebGpuRuntimeError.mockReturnValue(true);

		dispatch({ type: 'init', modelName: 'm', cacheDir: '/c', device: 'webgpu' });
		dispatch({ type: 'embed', requestId: 'gpu-err', texts: Array.from({ length: 35 }, (_, i) => `t${i}`) });
		await flushWorkerQueue();

		expect(sentMessages).toContainEqual({
			type: 'error',
			requestId: 'gpu-err',
			message: 'GPU device lost',
			webgpuFallbackRequired: true,
		});
		expect(pipeDispose).toHaveBeenCalledTimes(1);
	});

	it('WebGPU 파이프라인 생성 자체가 실패하면 init 에러에 webgpuFallbackRequired=true를 담아 반환한다', async () => {
		mockProbeWebGpu.mockResolvedValueOnce({ available: true, fp16Supported: false });
		mockPipelineFn.mockRejectedValueOnce(new Error('webgpu shader compile error'));

		dispatch({ type: 'init', modelName: 'm', cacheDir: '/c', device: 'webgpu' });
		await flushWorkerQueue();

		expect(sentMessages).toContainEqual({
			type: 'error',
			requestId: 'init',
			message: 'webgpu shader compile error',
			webgpuFallbackRequired: true,
		});
	});

	it('whisper-init 및 whisper-transcribe 요청으로 온디바이스 STT 결과를 반환한다', async () => {
		const fakeWhisper = Object.assign(
			vi.fn().mockResolvedValue({
				text: 'Hello Lumina',
				chunks: [{ timestamp: [0, 1.5], text: 'Hello Lumina' }],
			}),
			{ dispose: vi.fn().mockResolvedValue(undefined) },
		);
		mockPipelineFn.mockResolvedValueOnce(fakeWhisper);

		dispatch({ type: 'whisper-init', modelName: 'Xenova/whisper-small', cacheDir: '/c', device: 'wasm' });
		dispatch({ type: 'whisper-transcribe', requestId: 'stt-1', audioData: new Float32Array([0.2, -0.2]), language: 'ko' });
		await flushWorkerQueue();

		expect(sentMessages).toContainEqual({ type: 'whisper-ready', actualDevice: 'wasm' });
		expect(sentMessages).toContainEqual({
			type: 'whisper-result',
			requestId: 'stt-1',
			text: 'Hello Lumina',
			chunks: [{ timestamp: [0, 1.5], text: 'Hello Lumina' }],
		});
	});

	it('whisper-transcribe 마지막 청크의 timestamp[0]이 null이면 0으로 덮어쓰지 않고 null을 보존한다', async () => {
		const fakeWhisper = Object.assign(
			vi.fn().mockResolvedValue({
				text: '첫 문장 마지막 문장',
				chunks: [
					{ timestamp: [0, 5.2], text: '첫 문장' },
					{ timestamp: [null, null], text: '마지막 문장' },
				],
			}),
			{ dispose: vi.fn().mockResolvedValue(undefined) },
		);
		mockPipelineFn.mockResolvedValueOnce(fakeWhisper);

		dispatch({ type: 'whisper-init', modelName: 'Xenova/whisper-small', cacheDir: '/c', device: 'wasm' });
		dispatch({ type: 'whisper-transcribe', requestId: 'stt-null-ts', audioData: new Float32Array([0.2, -0.2]), language: 'ko' });
		await flushWorkerQueue();

		expect(sentMessages).toContainEqual({
			type: 'whisper-result',
			requestId: 'stt-null-ts',
			text: '첫 문장 마지막 문장',
			chunks: [
				{ timestamp: [0, 5.2], text: '첫 문장' },
				{ timestamp: [null, null], text: '마지막 문장' },
			],
		});
	});
});

/**
 * embedding.worker.ts
 *
 * ESM 포맷으로 별도 번들됩니다 (esbuild 이중 빌드).
 * - import.meta.url 보존 → @xenova/transformers ONNX WASM 로드 정상 동작
 * - 메인 스레드에서 PostMessage로 통신
 *
 * ⚠️ 이 파일에서는 Obsidian API, Node.js fs 등 절대 사용 금지.
 *    순수 Web Worker + transformers.js 만 사용.
 */

import {
	env,
	pipeline,
	type AutomaticSpeechRecognitionPipeline,
	type FeatureExtractionPipeline,
} from '@huggingface/transformers';
import type { WorkerRequest, WorkerResponse } from '../../../shared/types/rag.types';
import type { LocalInferenceDevice } from '../../../shared/types/settings.types';
import {
	isWebGpuRuntimeError,
	probeWebGpuCapability,
	WebGpuFallbackRequiredError,
} from '../../../shared/utils/webgpuUtils';
import {
	resolveOrtWasmPaths,
	revokeWasmBlobUrls,
	type ResolvedWasmPaths,
	type WasmResolutionResult,
} from './wasmPathResolver';

interface EnvWasmConfig {
	numThreads?: number;
	simd?: boolean;
	proxy?: boolean;
	wasmPaths?: ResolvedWasmPaths;
}
interface BackendsOnnxConfig {
	wasm?: EnvWasmConfig;
	executionProviders?: string[];
}
interface HuggingFaceEnv {
	wasm?: EnvWasmConfig;
	backends?: {
		onnx?: BackendsOnnxConfig;
	};
}
const customEnv = env as unknown as HuggingFaceEnv;

// ─── ONNX Runtime WASM 설정 ───────────────────────────────────────────────────────────────
//
// [SIMD] Obsidian(Electron) 환경에서 SIMD WASM은 정상 동작합니다.
//   simd=true 시 ONNX는 자동으로 `ort-wasm-simd-threaded.jsep.wasm`을 선택하며,
//   SIMD 명령어를 활용해 임베딩 속도가 크게 빨라집니다.
//
// [Multi-threading] SharedArrayBuffer 가용 여부를 런타임에서 체크합니다.
//   Obsidian 1.x는 COOP/COEP 헤더를 설정하므로 SharedArrayBuffer가 지원됩니다.
//   지원되지 않는 환경에서는 numThreads=1로 자동 폴백합니다.
//
// [proxy=false] Blob URL Worker는 proxy가 아니므로 false로 고정합니다.

// 다중 Worker 풀 구조에서는 각 Worker가 numThreads=1로 동작하고,
// Worker 풀이 병렬 처리를 담당합니다.
// SharedArrayBuffer가 없는 환경에서도 싱글스레드 WASM은 정상 동작합니다.
const numThreads = 1;

// [proxy=false] Blob URL Worker는 proxy가 아니므로 false로 고정합니다.
// 주의: transformers.js v3에서 proxy=false인 경우 ONNX 런타임이 Worker 내에서 직접
// WASM 파일을 로드합니다. import.meta.url이 "app://obsidian.md/"로 치환되어 있으므로
// wasmPaths를 CDN으로 명시 지정하지 않으면 WASM 파일을 찾을 수 없어 "Failed to fetch" 에러가 발생합니다.
// transformers.js의 backends/onnx.js 모듈은 ONNX_ENV.wasm.wasmPaths가 없을 때
// 자동으로 CDN URL을 설정하므로 여기서는 wasmPaths를 설정하지 않습니다.
// (wasmPaths 설정은 initModel()에서 env.wasm에 전달됩니다)

const wasmConfig: EnvWasmConfig = {
	numThreads,
	simd: true,
	proxy: false,
};

customEnv.wasm = wasmConfig;

/** WebGPU 환경에서 VRAM OOM 및 GPU 타임아웃(TDR)을 방지하기 위한 임베딩 미니배치 크기 */
const WEBGPU_EMBED_MINI_BATCH = 32;
/** WebGPU 전용 경량 양자화(fp16/q4) 가중치를 제공하는 Whisper 모델 저장소 */
const WEBGPU_WHISPER_MODEL = 'onnx-community/whisper-small';

/** 워커 수명주기 동안 재사용할 WASM 경로 해석 결과 */
let cachedWasmResolution: WasmResolutionResult | null = null;

/**
 * transformers.js v3의 env.wasm과 실제 ONNX 런타임 설정(backends.onnx.wasm)을 동기화합니다.
 * 로컬 pluginDir → Web Cache API → CDN(캐시 적재) 순으로 WASM 경로를 확보합니다.
 */
async function configureWasmEnvironment(cacheDir: string, pluginDir?: string): Promise<void> {
	env.cacheDir = cacheDir;
	env.allowRemoteModels = true;
	env.allowLocalModels = false;

	if (!cachedWasmResolution || (pluginDir && cachedWasmResolution.source === 'cdn-fallback')) {
		if (cachedWasmResolution?.blobUrls.length) {
			revokeWasmBlobUrls(cachedWasmResolution.blobUrls);
		}
		cachedWasmResolution = await resolveOrtWasmPaths(pluginDir);
	}

	const targetWasm: EnvWasmConfig = {
		numThreads,
		simd: true,
		proxy: false,
		wasmPaths: cachedWasmResolution.wasmPaths,
	};
	customEnv.wasm = { ...(customEnv.wasm ?? {}), ...targetWasm };
	if (customEnv.backends?.onnx) {
		customEnv.backends.onnx.wasm = {
			...(customEnv.backends.onnx.wasm ?? {}),
			...targetWasm,
		};
	}
}

// ─── Tokenizer Hotfix ─────────────────────────────────────────────────────────
// ibm-granite 97m-r2 모델의 tokenizer.json 내 merges가 배열의 배열 형식으로 되어 있어
// transformers.js v2의 BPE 토크나이저 초기화 시 (x.split is not a function) 에러가 발생합니다.
// 이를 배열의 문자열 형식("A B")으로 변환해주기 위해 JSON.parse를 가로챕니다.
interface TokenizerJson {
	model?: {
		merges?: unknown;
	};
}

const originalJSONParse = JSON.parse;

/**
 * 토크나이저 로드 구간 동안만 JSON.parse 핫픽스를 적용하고 종료 시 원본으로 복원합니다.
 */
async function withTokenizerParseHotfix<T>(fn: () => Promise<T>): Promise<T> {
	JSON.parse = function(text: string, reviver?: Parameters<typeof originalJSONParse>[1]): unknown {
		const parsed = originalJSONParse(text, reviver) as TokenizerJson | null;
		if (parsed && parsed.model && typeof parsed.model === 'object') {
			const model = parsed.model;
			const merges = model.merges;
			if (Array.isArray(merges) && merges.length > 0) {
				const first: unknown = merges[0];
				if (Array.isArray(first)) {
					model.merges = (merges as unknown[][]).map((x) => {
						if (Array.isArray(x)) {
							return x.join(' ');
						}
						return '';
					});
				}
			}
		}
		return parsed;
	};

	try {
		return await fn();
	} finally {
		JSON.parse = originalJSONParse;
	}
}

// ─── State ────────────────────────────────────────────────────────────────────

let extractor: FeatureExtractionPipeline | null = null;
let activeEmbedDevice: LocalInferenceDevice = 'wasm';

let transcriber: AutomaticSpeechRecognitionPipeline | null = null;
let activeWhisperDevice: LocalInferenceDevice = 'wasm';

// ─── Helpers ──────────────────────────────────────────────────────────────────

function send(msg: WorkerResponse): void {
	self.postMessage(msg);
}

interface ProgressInfo {
	status: string;
	file?: string;
	progress?: number;
}

/**
 * 모델 다운로드 진행률을 파일 단위로 집계해 메인 스레드로 전달하는 콜백을 생성합니다.
 */
function createProgressCallback(emitFallbackWithoutFiles: boolean): (info: ProgressInfo) => void {
	const fileProgressMap = new Map<string, number>();
	let maxOverallPct = 0;

	return (info: ProgressInfo) => {
		if (info.status === 'ready') return;

		if (info.file) {
			if (info.status === 'initiate') {
				fileProgressMap.set(info.file, 0);
			} else if (info.status === 'progress') {
				fileProgressMap.set(info.file, info.progress ?? 0);
			} else if (info.status === 'done' || info.status === 'download') {
				fileProgressMap.set(info.file, 100);
			}
		}

		if (fileProgressMap.size > 0) {
			let total = 0;
			for (const pct of fileProgressMap.values()) {
				total += pct;
			}
			const overallPct = total / fileProgressMap.size;
			if (overallPct > maxOverallPct) {
				maxOverallPct = overallPct;
			}
			send({
				type: 'progress',
				progress: maxOverallPct / 100,
				status: info.status === 'progress' ? 'downloading' : info.status,
			});
		} else if (emitFallbackWithoutFiles) {
			send({
				type: 'progress',
				progress: info.progress != null ? info.progress / 100 : 0,
				status: info.status === 'progress' ? 'downloading' : info.status,
			});
		}
	};
}

/**
 * ONNX 추론 세션 및 WebGPU 버퍼를 안전하게 해제합니다.
 */
async function disposePipeline(
	pipe: { dispose?: () => Promise<void> } | null,
): Promise<void> {
	if (!pipe || typeof pipe.dispose !== 'function') return;
	try {
		await pipe.dispose();
	} catch {
		// 이미 해제된 세션 정리 실패는 무시
	}
}

interface LoadedPipelineResult<T> {
	pipe: T;
	actualDevice: LocalInferenceDevice;
	fallbackReason?: string;
}

/**
 * WebGPU 프로브 → WebGPU 파이프라인 생성 시도 → 실패 시 `WebGpuFallbackRequiredError` 전파 또는 WASM 폴백을 공통 처리합니다.
 */
async function loadPipelineWithWebGpuFallback<T>(params: {
	requestedDevice: LocalInferenceDevice;
	createWebGpu: (capability: { fp16Supported: boolean }) => Promise<T>;
	createWasm: () => Promise<T>;
}): Promise<LoadedPipelineResult<T>> {
	if (params.requestedDevice === 'webgpu') {
		const capability = await probeWebGpuCapability();
		if (capability.available) {
			try {
				const webgpuPipe = await params.createWebGpu({ fp16Supported: capability.fp16Supported });
				return { pipe: webgpuPipe, actualDevice: 'webgpu' };
			} catch (webgpuErr) {
				// @huggingface/transformers 내부 wasmInitPromise 오염 회피: 메인 스레드에서 새 WASM 워커 생성 요청
				const reason = webgpuErr instanceof Error ? webgpuErr.message : String(webgpuErr);
				throw new WebGpuFallbackRequiredError(reason);
			}
		}

		const wasmPipe = await params.createWasm();
		return {
			pipe: wasmPipe,
			actualDevice: 'wasm',
			fallbackReason: capability.reason ?? 'webgpu-unavailable',
		};
	}

	const wasmPipe = await params.createWasm();
	return { pipe: wasmPipe, actualDevice: 'wasm' };
}

/**
 * 추론 중 발생한 런타임 오류를 공통 처리합니다.
 * WebGPU 런타임 에러인 경우 파이프라인을 정리하고 `webgpuFallbackRequired` 플래그를 전달합니다.
 */
async function handleInferenceRuntimeError<T extends { dispose?: () => Promise<void> }>(
	requestId: string,
	err: unknown,
	activeDevice: LocalInferenceDevice,
	pipe: T | null,
	clearPipe: () => void,
): Promise<void> {
	if (activeDevice === 'webgpu' && isWebGpuRuntimeError(err)) {
		await disposePipeline(pipe);
		clearPipe();
		send({
			type: 'error',
			requestId,
			message: err instanceof Error ? err.message : String(err),
			webgpuFallbackRequired: true,
		});
		return;
	}
	send({
		type: 'error',
		requestId,
		message: err instanceof Error ? err.message : String(err),
	});
}

// ─── Init (Embedding) ─────────────────────────────────────────────────────────

/**
 * 지정된 백엔드('wasm' | 'webgpu')로 임베딩 파이프라인을 생성합니다.
 * WebGPU 요청 시 프로브 또는 초기화가 실패하면 WASM으로 자동 폴백합니다.
 */
async function loadEmbeddingPipeline(
	modelName: string,
	cacheDir: string,
	pluginDir: string | undefined,
	requestedDevice: LocalInferenceDevice,
	withProgress: boolean,
): Promise<LoadedPipelineResult<FeatureExtractionPipeline>> {
	await configureWasmEnvironment(cacheDir, pluginDir);
	const progressCallback = withProgress ? createProgressCallback(true) : undefined;

	return await withTokenizerParseHotfix(async () => {
		return await loadPipelineWithWebGpuFallback<FeatureExtractionPipeline>({
			requestedDevice,
			createWebGpu: async (): Promise<FeatureExtractionPipeline> => {
				const webgpuPipe = await pipeline('feature-extraction', modelName, {
					device: 'webgpu',
					// 기존 WASM 인덱스 벡터와 수치 일치성을 유지하기 위해 fp32 고정
					dtype: 'fp32',
					...(progressCallback ? { progress_callback: progressCallback } : {}),
				});
				return webgpuPipe;
			},
			createWasm: async (): Promise<FeatureExtractionPipeline> => {
				const wasmPipe = await pipeline('feature-extraction', modelName, {
					device: 'wasm',
					dtype: 'fp32',
					...(progressCallback ? { progress_callback: progressCallback } : {}),
				});
				return wasmPipe;
			},
		});
	});
}

async function initModel(
	modelName: string,
	cacheDir: string,
	pluginDir?: string,
	requestedDevice: LocalInferenceDevice = 'wasm',
): Promise<void> {
	await disposePipeline(extractor);
	extractor = null;

	const loaded = await loadEmbeddingPipeline(modelName, cacheDir, pluginDir, requestedDevice, true);
	extractor = loaded.pipe;
	activeEmbedDevice = loaded.actualDevice;

	send({
		type: 'ready',
		actualDevice: loaded.actualDevice,
		...(loaded.fallbackReason ? { fallbackReason: loaded.fallbackReason } : {}),
	});
}

// ─── Embed ────────────────────────────────────────────────────────────────────

/**
 * 단일 배치 텐서를 추출하고 GPU 텐서 리소스를 즉시 해제합니다.
 */
async function runSingleEmbedBatch(
	pipe: FeatureExtractionPipeline,
	batch: string[],
): Promise<number[][]> {
	const output = await pipe(batch, {
		pooling: 'mean',
		normalize: true,
	});
	try {
		const embeddings: number[][] = [];
		const dims = output.dims; // [batchSize, hiddenSize]

		for (let i = 0; i < dims[0]; i++) {
			const vec: number[] = [];
			for (let j = 0; j < dims[1]; j++) {
				vec.push(output.data[i * dims[1] + j] as number);
			}
			embeddings.push(vec);
		}
		return embeddings;
	} finally {
		const disposable = output as { dispose?: () => void };
		disposable.dispose?.();
	}
}

/**
 * 실행 장치에 맞춰 배치 크기(WebGPU 미니배치 / WASM 일괄)로 임베딩을 수행합니다.
 */
async function runEmbedForDevice(
	pipe: FeatureExtractionPipeline,
	texts: string[],
	device: LocalInferenceDevice,
): Promise<number[][]> {
	if (device !== 'webgpu' || texts.length <= WEBGPU_EMBED_MINI_BATCH) {
		return await runSingleEmbedBatch(pipe, texts);
	}

	const allEmbeddings: number[][] = [];
	for (let i = 0; i < texts.length; i += WEBGPU_EMBED_MINI_BATCH) {
		const subBatch = texts.slice(i, i + WEBGPU_EMBED_MINI_BATCH);
		const subEmbeddings = await runSingleEmbedBatch(pipe, subBatch);
		allEmbeddings.push(...subEmbeddings);
	}
	return allEmbeddings;
}

async function embedTexts(requestId: string, texts: string[]): Promise<void> {
	if (!extractor) {
		send({ type: 'error', requestId, message: 'Model is not initialized. Send init message first.' });
		return;
	}

	try {
		const embeddings = await runEmbedForDevice(extractor, texts, activeEmbedDevice);
		send({ type: 'result', requestId, embeddings });
	} catch (err) {
		await handleInferenceRuntimeError(requestId, err, activeEmbedDevice, extractor, () => {
			extractor = null;
		});
	}
}

// ─── Whisper (Voice-to-Note 온디바이스 STT) ──────────────────────────────────

/**
 * 지정된 백엔드로 Whisper 파이프라인을 생성합니다.
 * WebGPU 요청 시 fp16/q4 경량 모델(onnx-community/whisper-small)을 우선 시도하고,
 * 실패하면 기존 Xenova WASM 모델로 자동 폴백합니다.
 */
async function loadWhisperPipeline(
	modelName: string,
	cacheDir: string,
	pluginDir: string | undefined,
	requestedDevice: LocalInferenceDevice,
	withProgress: boolean,
): Promise<LoadedPipelineResult<AutomaticSpeechRecognitionPipeline>> {
	await configureWasmEnvironment(cacheDir, pluginDir);
	const progressCallback = withProgress ? createProgressCallback(false) : undefined;

	return await loadPipelineWithWebGpuFallback<AutomaticSpeechRecognitionPipeline>({
		requestedDevice,
		createWebGpu: async (capability): Promise<AutomaticSpeechRecognitionPipeline> => {
			const webgpuPipe = await pipeline('automatic-speech-recognition', WEBGPU_WHISPER_MODEL, {
				device: 'webgpu',
				dtype: {
					encoder_model: capability.fp16Supported ? 'fp16' : 'fp32',
					decoder_model_merged: 'q4',
				},
				...(progressCallback ? { progress_callback: progressCallback } : {}),
			});
			return webgpuPipe;
		},
		createWasm: async (): Promise<AutomaticSpeechRecognitionPipeline> => {
			const wasmPipe = await pipeline('automatic-speech-recognition', modelName, {
				device: 'wasm',
				...(progressCallback ? { progress_callback: progressCallback } : {}),
			});
			return wasmPipe;
		},
	});
}

async function initWhisperModel(
	modelName: string,
	cacheDir: string,
	pluginDir?: string,
	requestedDevice: LocalInferenceDevice = 'wasm',
): Promise<void> {
	await disposePipeline(transcriber);
	transcriber = null;

	const loaded = await loadWhisperPipeline(modelName, cacheDir, pluginDir, requestedDevice, true);
	transcriber = loaded.pipe;
	activeWhisperDevice = loaded.actualDevice;

	send({
		type: 'whisper-ready',
		actualDevice: loaded.actualDevice,
		...(loaded.fallbackReason ? { fallbackReason: loaded.fallbackReason } : {}),
	});
}

async function runWhisperInference(
	pipe: AutomaticSpeechRecognitionPipeline,
	audioData: Float32Array,
	language?: string,
) {
	const langOption = language && language !== 'auto' ? language : undefined;
	return await pipe(audioData, {
		return_timestamps: true,
		chunk_length_s: 30,
		stride_length_s: 5,
		task: 'transcribe',
		// 온디바이스 양자화 Whisper의 무한 반복·환각 루프 억제
		no_repeat_ngram_size: 4,
		repetition_penalty: 1.15,
		...(langOption ? { language: langOption } : {}),
	});
}

async function transcribeWithWhisper(
	requestId: string,
	audioData: Float32Array,
	language?: string,
): Promise<void> {
	if (!transcriber) {
		send({ type: 'error', requestId, message: 'Whisper model is not initialized.' });
		return;
	}
	try {
		const output = await runWhisperInference(transcriber, audioData, language);

		const single = Array.isArray(output) ? output[0] : output;
		send({
			type: 'whisper-result',
			requestId,
			text: single?.text ?? '',
			chunks: (single?.chunks ?? []).map((c) => ({
				timestamp: [
					typeof c.timestamp?.[0] === 'number' && Number.isFinite(c.timestamp[0])
						? c.timestamp[0]
						: null,
					typeof c.timestamp?.[1] === 'number' && Number.isFinite(c.timestamp[1])
						? c.timestamp[1]
						: null,
				] as [number | null, number | null],
				text: c.text ?? '',
			})),
		});
	} catch (err) {
		await handleInferenceRuntimeError(requestId, err, activeWhisperDevice, transcriber, () => {
			transcriber = null;
		});
	}
}

// ─── Message Handler ─────────────────────────────────────────────────────────

// 워커 메시지 처리를 순차 큐로 직렬화하여 파이프라인 상태 및 JSON.parse 핫픽스 경합을 방지
let messageQueue: Promise<void> = Promise.resolve();

self.addEventListener('message', (event: MessageEvent<WorkerRequest>) => {
	const msg = event.data;
	messageQueue = messageQueue.then(async () => {
		switch (msg.type) {
			case 'init':
				await initModel(msg.modelName, msg.cacheDir, msg.pluginDir, msg.device).catch((err) => {
					const fallbackRequired = err instanceof WebGpuFallbackRequiredError;
					send({
						type: 'error',
						requestId: 'init',
						message: fallbackRequired
							? err.message
							: `Model load failed: ${err instanceof Error ? err.message : String(err)}`,
						...(fallbackRequired ? { webgpuFallbackRequired: true } : {}),
					});
				});
				break;

			case 'embed':
				await embedTexts(msg.requestId, msg.texts);
				break;

			case 'whisper-init':
				await initWhisperModel(msg.modelName, msg.cacheDir, msg.pluginDir, msg.device).catch((err) => {
					const fallbackRequired = err instanceof WebGpuFallbackRequiredError;
					send({
						type: 'error',
						requestId: 'whisper-init',
						message: fallbackRequired
							? err.message
							: `Whisper load failed: ${err instanceof Error ? err.message : String(err)}`,
						...(fallbackRequired ? { webgpuFallbackRequired: true } : {}),
					});
				});
				break;

			case 'whisper-transcribe':
				await transcribeWithWhisper(msg.requestId, msg.audioData, msg.language);
				break;

			case 'terminate':
				await disposePipeline(extractor);
				await disposePipeline(transcriber);
				extractor = null;
				transcriber = null;
				if (cachedWasmResolution?.blobUrls.length) {
					revokeWasmBlobUrls(cachedWasmResolution.blobUrls);
					cachedWasmResolution = null;
				}
				send({ type: 'terminated' });
				self.close();
				break;
		}
	}).catch(() => {
		// 개별 메시지 처리 오류는 내부에서 send()로 전달되므로 큐 체인 중단을 방지
	});
});

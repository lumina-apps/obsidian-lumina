/**
 * 메인 스레드 ↔ embedding.worker.js 통신 브릿지.
 * 다중 Worker 풀 관리, Promise 기반 embed() API, 라운드로빈 분배, 캐시 공유를 담당합니다.
 */

import { generateUUID } from '../../shared/utils/uuid';
import { t } from '../../shared/locales/helpers';
import { WORKER_COMPRESSED_BASE64 } from './worker/workerCode';
import { decompressWorkerCode } from './utils/workerCodec';
import { EmbeddingCacheManager } from './utils/EmbeddingCacheManager';
import { WorkerPool, type EmbeddingProgressCallback, type WorkerInstance } from './utils/WorkerPool';
import { DocumentParserRouter } from './parsers/DocumentParserRouter';
import { debugLogger } from '../../shared/debugLogger';
import type { LocalInferenceDevice } from '../../shared/types/settings.types';
import { WebGpuFallbackRequiredError } from '../../shared/utils/webgpuUtils';

export class EmbeddingWorkerBridge {
	private workerPool = new WorkerPool();
	private cacheManager = new EmbeddingCacheManager();
	private isReady = false;

	private idleTimer: number | null = null;
	/** 현재 워커 추론이 진행 중인 요청 수 (유휴 타이머 조기 발화 방지용) */
	private inFlightCount = 0;
	private initArgs: {
		modelName: string;
		cacheDir: string;
		pluginDir?: string;
		device: LocalInferenceDevice;
		onWebGpuRuntimeFallback?: (reason: string) => void;
	} | null = null;
	private workerCodeUrl: string | null = null;
	private reinitPromise: Promise<void> | null = null;
	private replenishPromise: Promise<void> | null = null;
	private webgpuFallbackPromise: Promise<void> | null = null;
	private consecutiveWebGpuTimeouts = 0;
	private onWebGpuRuntimeFallback?: (reason: string) => void;

	constructor() {}

	// ─── Lifecycle ────────────────────────────────────────────────────────────

	/** Worker 풀 생성 및 모든 Worker에 모델 로드 */
	async init(
		modelName: string,
		cacheDir: string,
		pluginDir?: string,
		onProgress?: EmbeddingProgressCallback,
		device: LocalInferenceDevice = 'wasm',
		onWebGpuRuntimeFallback?: (reason: string) => void,
	): Promise<void> {
		this.initArgs = { modelName, cacheDir, pluginDir, device, onWebGpuRuntimeFallback };
		this.onWebGpuRuntimeFallback = onWebGpuRuntimeFallback;
		this.terminate();

		this.cacheManager.init(cacheDir, modelName);

		let workerCode: string;
		try {
			workerCode = await decompressWorkerCode(WORKER_COMPRESSED_BASE64);
		} catch (decompErr: unknown) {
			const errMsg = decompErr instanceof Error ? decompErr.message : String(decompErr);
			debugLogger.logError('rag', new Error(`[EmbeddingWorker] decompression failed: ${errMsg}`));
			throw new Error(`워커 코드 압축 해제 실패: ${errMsg}`);
		}

		// WebGPU 모드에서는 GPU 디바이스 경합·VRAM 중복 점유를 막기 위해 단일 워커로 고정
		// CPU(WASM) 모드에서는 논리 코어 절반, 최소 1, 최대 2 유지
		const hwConcurrency = typeof navigator !== 'undefined' && navigator.hardwareConcurrency
			? navigator.hardwareConcurrency
			: 4;
		const workerCount = device === 'webgpu' ? 1 : Math.max(1, Math.min(2, Math.floor(hwConcurrency / 2)));

		if (this.workerCodeUrl) {
			URL.revokeObjectURL(this.workerCodeUrl);
			this.workerCodeUrl = null;
		}
		const blob = new Blob([workerCode], { type: 'application/javascript' });
		this.workerCodeUrl = URL.createObjectURL(blob);

		try {
			await this.workerPool.init(
				workerCount,
				this.workerCodeUrl,
				{ cacheDir, modelName, pluginDir, device },
				onProgress,
			);
		} catch (e) {
			if (e instanceof WebGpuFallbackRequiredError && device === 'webgpu') {
				debugLogger.logWarn(
					'rag',
					`[EmbeddingWorkerBridge] WebGPU init failed; recreating worker pool in WASM mode (${e.message})`,
				);
				this.workerPool.terminate(true);
				const wasmWorkerCount = Math.max(1, Math.min(2, Math.floor(hwConcurrency / 2)));
				this.initArgs = { modelName, cacheDir, pluginDir, device: 'wasm', onWebGpuRuntimeFallback };
				try {
					await this.workerPool.init(
						wasmWorkerCount,
						this.workerCodeUrl,
						{ cacheDir, modelName, pluginDir, device: 'wasm' },
						onProgress,
					);
					this.workerPool.setFallbackReason?.(e.message);
				} catch (wasmErr) {
					this.terminate();
					throw wasmErr;
				}
			} else {
				this.terminate();
				throw e;
			}
		}

		if (device === 'webgpu' && this.workerPool.actualDevice === 'wasm') {
			debugLogger.logWarn(
				'rag',
				`[EmbeddingWorkerBridge] WebGPU unavailable, fell back to WASM (${this.workerPool.fallbackReason ?? 'unknown'})`,
			);
		}

		this.isReady = true;
		this.resetIdleTimer();
	}

	/** 모든 Worker 종료 */
	terminate(persistCache: boolean = true): void {
		this.clearIdleTimer();
		this.workerPool.terminate();
		this.isReady = false;
		this.consecutiveWebGpuTimeouts = 0;

		if (this.workerCodeUrl) {
			URL.revokeObjectURL(this.workerCodeUrl);
			this.workerCodeUrl = null;
		}

		if (persistCache) {
			void this.cacheManager.persistCache().catch(() => {
				// 종료 중 캐시 저장 실패는 무시
			});
		} else {
			this.cacheManager.clear();
		}
	}

	get ready(): boolean {
		return this.isReady && this.workerPool.ready;
	}

	/** 활성 Worker 수 */
	get activeWorkerCount(): number {
		return this.workerPool.activeWorkerCount;
	}

	/** 현재 워커에서 실제로 사용 중인 추론 백엔드 장치 */
	get actualDevice(): LocalInferenceDevice {
		return this.workerPool.actualDevice;
	}

	/** WebGPU 요청이 WASM으로 폴백된 경우의 사유 */
	get fallbackReason(): string | undefined {
		return this.workerPool.fallbackReason;
	}

	private clearIdleTimer(): void {
		if (this.idleTimer !== null) {
			window.clearTimeout(this.idleTimer);
			this.idleTimer = null;
		}
	}

	private resetIdleTimer(): void {
		this.clearIdleTimer();
		// 5분(300,000ms) 미사용 시 워커 종료 (진행 중인 요청이 있으면 종료하지 않음)
		this.idleTimer = window.setTimeout(() => {
			if (this.inFlightCount > 0) return;
			debugLogger.logSystem('rag', '[EmbeddingWorkerBridge] Idle timeout reached. Terminating workers to free memory.');
			this.terminate();
		}, 300000);
	}

	private async ensureReady(): Promise<void> {
		// WebGPU 런타임 폴백이 진행 중이면 중복 init() 방지를 위해 완료를 먼저 대기
		if (this.webgpuFallbackPromise) {
			await this.webgpuFallbackPromise;
		}
		if (!this.ready && this.initArgs) {
			if (!this.reinitPromise) {
				debugLogger.logSystem('rag', '[EmbeddingWorkerBridge] Reviving workers from idle state...');
				this.reinitPromise = this.init(
					this.initArgs.modelName,
					this.initArgs.cacheDir,
					this.initArgs.pluginDir,
					undefined,
					this.initArgs.device,
					this.initArgs.onWebGpuRuntimeFallback,
				).finally(() => {
					this.reinitPromise = null;
				});
			}
			await this.reinitPromise;
			return;
		}
		if (
			this.ready &&
			typeof this.workerPool.replenishWorkers === 'function' &&
			(this.workerPool.targetWorkerCount ?? 0) > this.workerPool.activeWorkerCount
		) {
			if (!this.replenishPromise) {
				this.replenishPromise = this.workerPool.replenishWorkers().finally(() => {
					this.replenishPromise = null;
				});
			}
			await this.replenishPromise;
		}
	}

	private async recoverFromWebGpuRuntimeFallback(reason: string): Promise<void> {
		if (!this.initArgs) return;
		if (!this.webgpuFallbackPromise) {
			const args = { ...this.initArgs, device: 'wasm' as const };
			this.initArgs = args;
			this.onWebGpuRuntimeFallback?.(reason);
			debugLogger.logWarn(
				'rag',
				`[EmbeddingWorkerBridge] WebGPU runtime failure; switching to new WASM worker pool (${reason})`,
			);
			this.webgpuFallbackPromise = (async () => {
				this.workerPool.terminate(true);
				await this.init(args.modelName, args.cacheDir, args.pluginDir, undefined, 'wasm');
				this.workerPool.setFallbackReason?.(reason);
			})().finally(() => {
				this.webgpuFallbackPromise = null;
			});
		}
		await this.webgpuFallbackPromise;
	}

	// ─── Public API ───────────────────────────────────────────────────────────

	/** 텍스트 배열 → 임베딩 벡터 변환 (라운드로빈 병렬 처리) */
	async embed(texts: string[]): Promise<number[][]> {
		return await this.embedInternal(texts, true);
	}

	private async embedInternal(texts: string[], allowWebGpuFallback: boolean): Promise<number[][]> {
		if (!this.ready && !this.initArgs) {
			throw new Error(t('uiMessages.ragWorkerNotReady'));
		}
		if (texts.length === 0) return [];

		// 초기 디스크 캐시 로드가 끝나기 전 조회로 인한 불필요한 캐시 미스 방지
		await this.cacheManager.ensureLoaded?.();

		const results: Array<number[] | null> = new Array<number[] | null>(texts.length).fill(null);
		const toRequestTexts: string[] = [];
		const toRequestIndices: number[] = [];

		for (let i = 0; i < texts.length; i++) {
			const tstr = texts[i];
			const cached = this.cacheManager.get(tstr);
			if (cached !== undefined) {
				results[i] = cached;
			} else {
				toRequestTexts.push(tstr);
				toRequestIndices.push(i);
			}
		}

		if (toRequestTexts.length === 0) {
			return results as number[][];
		}

		let shouldRetryAfterFallback = false;
		// 진행 중인 요청 카운터 증가 및 유휴 타이머 해제 (추론 중 강제 종료 방지)
		this.inFlightCount++;
		this.clearIdleTimer();

		try {
			await this.ensureReady();
			if (!this.workerPool.ready || !this.isReady) {
				throw new Error(t('uiMessages.ragWorkerNotReady'));
			}

			const workerCount = this.workerPool.activeWorkerCount;

			if (toRequestTexts.length <= 8 || workerCount === 1) {
				const embeddings = await this.sendEmbedToWorker(
					this.workerPool.getNextWorker(),
					toRequestTexts,
				);
				for (let k = 0; k < toRequestIndices.length; k++) {
					results[toRequestIndices[k]] = embeddings[k];
					this.cacheManager.set(toRequestTexts[k], embeddings[k]);
				}
			} else {
				const chunkSize = Math.ceil(toRequestTexts.length / workerCount);
				const subTasks: Promise<{ offset: number; embeddings: number[][] }>[] = [];

				for (let w = 0; w < workerCount; w++) {
					const start = w * chunkSize;
					const end = Math.min(start + chunkSize, toRequestTexts.length);
					if (start >= end) break;

					const subTexts = toRequestTexts.slice(start, end);
					const worker = this.workerPool.getNextWorker();
					subTasks.push(
						this.sendEmbedToWorker(worker, subTexts).then((embs) => ({
							offset: start,
							embeddings: embs,
						})),
					);
				}

				const subResults = await Promise.all(subTasks);
				for (const { offset, embeddings } of subResults) {
					for (let k = 0; k < embeddings.length; k++) {
						const idx = toRequestIndices[offset + k];
						results[idx] = embeddings[k];
						this.cacheManager.set(toRequestTexts[offset + k], embeddings[k]);
					}
				}
			}
		} catch (err) {
			if (err instanceof WebGpuFallbackRequiredError && allowWebGpuFallback && this.initArgs) {
				await this.recoverFromWebGpuRuntimeFallback(err.message);
				shouldRetryAfterFallback = true;
			} else {
				throw err;
			}
		} finally {
			this.inFlightCount = Math.max(0, this.inFlightCount - 1);
			if (this.inFlightCount === 0 && this.ready && !shouldRetryAfterFallback) {
				this.resetIdleTimer();
			}
		}

		if (shouldRetryAfterFallback) {
			return await this.embedInternal(texts, false);
		}

		this.cacheManager.trimCacheIfNecessary();
		return results as number[][];
	}

	/** 특정 Worker에 embed 요청 전송 (120초 타임아웃 시 멈춘 워커 강제 종료로 데드락 방지) */
	private async sendEmbedToWorker(inst: WorkerInstance, texts: string[]): Promise<number[][]> {
		const requestId = generateUUID();
		let timeoutId: number | null = null;
		try {
			const embeddings = await new Promise<number[][]>((resolve, reject) => {
				timeoutId = window.setTimeout(() => {
					let timeoutErr: Error = new Error('Worker embed request timed out');
					if (this.workerPool.actualDevice === 'webgpu') {
						this.consecutiveWebGpuTimeouts++;
						if (this.consecutiveWebGpuTimeouts >= 2) {
							this.consecutiveWebGpuTimeouts = 0;
							timeoutErr = new WebGpuFallbackRequiredError('WebGPU worker timed out repeatedly');
						}
					}
					if (typeof this.workerPool.terminateWorker === 'function') {
						this.workerPool.terminateWorker(inst, timeoutErr);
					} else {
						inst.embedRequests.reject(requestId, timeoutErr);
					}
					if (this.workerPool.activeWorkerCount === 0) {
						this.isReady = false;
					}
				}, 120_000);
				inst.embedRequests.add(requestId, resolve, reject);
				inst.worker.postMessage({ type: 'embed', requestId, texts });
			});
			this.consecutiveWebGpuTimeouts = 0;
			return embeddings;
		} finally {
			if (timeoutId) window.clearTimeout(timeoutId);
		}
	}

	/** 메모리 캐시 → 디스크 영속화 */
	public async persistCache(): Promise<void> {
		await this.cacheManager.persistCache();
	}

	/** ArrayBuffer 문서를 비동기 파싱합니다. */
	async parse(buffer: ArrayBuffer, ext: string): Promise<string> {
		return await DocumentParserRouter.parseBinary(buffer, ext);
	}
}
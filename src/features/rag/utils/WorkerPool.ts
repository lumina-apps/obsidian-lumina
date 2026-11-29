import type { IWorker, WorkerResponse } from '../../../shared/types/rag.types';
import type { LocalInferenceDevice } from '../../../shared/types/settings.types';
import { PendingRequestManager } from './PendingRequestManager';
import { withTimeout } from '../../../shared/utils/asyncUtils';
import { t } from '../../../shared/locales/helpers';
import { debugLogger } from '../../../shared/debugLogger';
import { WebGpuFallbackRequiredError } from '../../../shared/utils/webgpuUtils';

export interface WorkerInstance {
	worker: IWorker;
	url: string;
	isReady: boolean;
	isTerminating?: boolean;
	terminateTimer?: number;
	readyResolve?: () => void;
	readyReject?: (err: Error) => void;
	embedRequests: PendingRequestManager<number[][]>;
	parseRequests: PendingRequestManager<string>;
}

export type EmbeddingProgressCallback = (progress: number, status: string) => void;

const INIT_TIMEOUT_MS = 600_000;

export class WorkerPool {
	private workers: WorkerInstance[] = [];
	private terminatingWorkers = new Set<WorkerInstance>();
	private workerCount = 0;
	private roundRobinIndex = 0;
	private isReady = false;
	private lastActualDevice: LocalInferenceDevice = 'wasm';
	private lastFallbackReason: string | undefined = undefined;

	public async init(
		workerCount: number,
		workerCodeUrl: string,
		initParams: { cacheDir: string; modelName: string; pluginDir?: string; device?: LocalInferenceDevice },
		onProgress?: EmbeddingProgressCallback,
	): Promise<void> {
		this.terminate(true);
		this.workerCount = workerCount;
		this.lastActualDevice = initParams.device ?? 'wasm';
		this.lastFallbackReason = undefined;

		const WorkerCtor = window.Worker as unknown as new (url: string) => IWorker;

		try {
			for (let i = 0; i < this.workerCount; i++) {
				const worker = new WorkerCtor(workerCodeUrl);
				const instance: WorkerInstance = {
					worker,
					url: workerCodeUrl, // reusing same URL
					isReady: false,
					embedRequests: new PendingRequestManager<number[][]>(),
					parseRequests: new PendingRequestManager<string>(),
				};

				worker.addEventListener('message', (event: MessageEvent<WorkerResponse>) => {
					this.handleMessage(event, instance, onProgress);
				});
				worker.addEventListener('error', (e: Event) => {
					const msg = e instanceof ErrorEvent ? e.message : t('uiMessages.ragWorkerInitErr');
					debugLogger.logError('rag', new Error(`[EmbeddingWorker] worker #${i} uncaught error: ${msg}`));
					instance.isReady = false;
					const err = new Error(`Worker 오류: ${msg}`);
					instance.readyReject?.(err);
					instance.embedRequests.rejectAll(err);
					instance.parseRequests.rejectAll(err);
				});

				this.workers.push(instance);

				const workerReady = new Promise<void>((resolve, reject) => {
					instance.readyResolve = resolve;
					instance.readyReject = reject;
				});

				worker.postMessage({
					type: 'init',
					cacheDir: initParams.cacheDir,
					modelName: initParams.modelName,
					pluginDir: initParams.pluginDir,
					device: initParams.device,
				});

				await withTimeout(workerReady, INIT_TIMEOUT_MS, `Worker #${i} 초기화 타임아웃`);
			}
		} catch (e) {
			this.terminate(true);
			throw e;
		}

		this.isReady = true;
	}

	public terminate(immediate = false): void {
		if (immediate) {
			for (const inst of this.terminatingWorkers) {
				if (inst.terminateTimer !== undefined) {
					window.clearTimeout(inst.terminateTimer);
					inst.terminateTimer = undefined;
				}
				try {
					inst.worker.terminate();
				} catch {
					// 이미 종료된 경우 무시
				}
			}
			this.terminatingWorkers.clear();
		}

		for (const inst of this.workers) {
			inst.embedRequests.rejectAll(new Error(t('uiMessages.ragWorkerTerm')));
			inst.parseRequests.rejectAll(new Error(t('uiMessages.ragWorkerTerm')));

			if (immediate || this.lastActualDevice !== 'webgpu') {
				try {
					inst.worker.postMessage({ type: 'terminate' });
					inst.worker.terminate();
				} catch {
					// Worker가 이미 종료된 경우 무시
				}
				continue;
			}

			// WebGPU 모드 정상 종료 시에는 워커 내부 disposePipeline()이 실행될 수 있도록 짧은 유예 시간 부여
			inst.isTerminating = true;
			this.terminatingWorkers.add(inst);
			inst.terminateTimer = window.setTimeout(() => {
				inst.terminateTimer = undefined;
				this.terminatingWorkers.delete(inst);
				try {
					inst.worker.terminate();
				} catch {
					// 이미 종료된 경우 무시
				}
			}, 300);

			try {
				inst.worker.postMessage({ type: 'terminate' });
			} catch {
				window.clearTimeout(inst.terminateTimer);
				inst.terminateTimer = undefined;
				this.terminatingWorkers.delete(inst);
				try {
					inst.worker.terminate();
				} catch {
					// 이미 종료된 경우 무시
				}
			}
		}
		this.workers = [];
		this.workerCount = 0;
		this.isReady = false;
	}

	public get ready(): boolean {
		return this.isReady && this.activeWorkerCount > 0;
	}

	public get activeWorkerCount(): number {
		return this.workers.filter((w) => w.isReady).length;
	}

	/** 워커 초기화 시 실제로 선택된 추론 백엔드 장치 */
	public get actualDevice(): LocalInferenceDevice {
		return this.lastActualDevice;
	}

	/** WebGPU 요청이 WASM으로 폴백된 경우의 원인 문자열 */
	public get fallbackReason(): string | undefined {
		return this.lastFallbackReason;
	}

	/** 외부(브릿지)에서 새 Worker 재생성으로 WASM 폴백을 완료한 경우 폴백 사유를 기록합니다. */
	public setFallbackReason(reason: string): void {
		this.lastActualDevice = 'wasm';
		this.lastFallbackReason = reason;
	}

	public getNextWorker(): WorkerInstance {
		const ready = this.workers.filter((w) => w.isReady);
		if (ready.length === 0) {
			throw new Error('사용 가능한 Worker가 없습니다.');
		}
		const inst = ready[this.roundRobinIndex % ready.length];
		this.roundRobinIndex++;
		return inst;
	}

	public getAnyReadyWorker(): WorkerInstance | undefined {
		const ready = this.workers.filter((w) => w.isReady);
		if (ready.length === 0) return undefined;
		const inst = ready[this.roundRobinIndex % ready.length];
		this.roundRobinIndex++;
		return inst;
	}

	private handleMessage(
		event: MessageEvent<WorkerResponse>,
		inst: WorkerInstance,
		onProgress?: EmbeddingProgressCallback,
	): void {
		const msg = event.data;

		switch (msg.type) {
			case 'ready':
				if (msg.actualDevice) {
					this.lastActualDevice = msg.actualDevice;
				}
				if (msg.fallbackReason) {
					this.lastFallbackReason = msg.fallbackReason;
				}
				inst.isReady = true;
				inst.readyResolve?.();
				break;

			case 'progress':
				if (!this.isReady && !inst.isReady) {
					onProgress?.(msg.progress, msg.status);
				}
				break;

			case 'result':
				inst.embedRequests.resolve(msg.requestId, msg.embeddings);
				break;

			case 'parseResult':
				inst.parseRequests.resolve(msg.requestId, msg.text);
				break;

			case 'error':
				this.handleError(msg.requestId, msg.message, inst, msg.webgpuFallbackRequired);
				break;

			case 'terminated':
				if (inst.terminateTimer !== undefined) {
					window.clearTimeout(inst.terminateTimer);
					inst.terminateTimer = undefined;
				}
				this.terminatingWorkers.delete(inst);
				try {
					inst.worker.terminate();
				} catch {
					// 이미 종료된 경우 무시
				}
				break;
		}
	}

	private handleError(
		requestId: string,
		message: string,
		inst: WorkerInstance,
		webgpuFallbackRequired?: boolean,
	): void {
		const err = webgpuFallbackRequired
			? new WebGpuFallbackRequiredError(message)
			: new Error(message);

		if (requestId === 'init') {
			inst.isReady = false;
			inst.readyReject?.(err);
		} else {
			const handledByEmbed = inst.embedRequests.reject(requestId, err);
			if (!handledByEmbed) {
				inst.parseRequests.reject(requestId, err);
			}
		}

		debugLogger.logError('rag', new Error(`[EmbeddingWorker] error: ${message}`));
	}
}

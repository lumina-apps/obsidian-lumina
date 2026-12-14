/**
 * localWhisperEngine.ts
 *
 * 데스크톱 환경에서 외부 API 키나 비용 없이 완전히 무료/오프라인으로 동작하는
 * 온디바이스 Whisper STT 엔진입니다.
 * 기존 RAG 임베딩 워커와 메모리·스레드 충돌을 피하기 위해 독립 전용 Worker 인스턴스를 생성하고,
 * 일정 시간 유휴 상태가 지속되거나 destroy() 호출 시 즉시 종료합니다.
 */

import { App, Notice, Platform } from 'obsidian';
import { WORKER_COMPRESSED_BASE64 } from '../../../core/worker/workerCode';
import { debugLogger } from '../../../shared/debugLogger';
import { getLanguage, t } from '../../../shared/locales/helpers';
import type { IWorker, WorkerResponse } from '../../../shared/types/rag.types';
import type { LocalInferenceDevice, LocalInferenceDevicePreference } from '../../../shared/types/settings.types';
import type { SttTranscriptionResult, TranscriptSegment } from '../../../shared/types/voice.types';
import { getVaultBasePath, joinSystemPath } from '../../../shared/utils/fileUtils';
import { generateUUID } from '../../../shared/utils/uuid';
import {
	isWebGpuRuntimeError,
	normalizeLocalInferencePreference,
	WebGpuFallbackRequiredError,
} from '../../../shared/utils/webgpuUtils';
import {
	markWebGpuHealthy,
	markWebGpuPending,
	markWebGpuTripped,
	resolveLocalInferenceDevice,
	rollbackWebGpuPending,
} from '../../../core/inference/webgpuGuard';
import { decompressWorkerCode } from '../../../shared/utils/workerCodec';
import { decodeBlobToMono16k, TARGET_SAMPLE_RATE, trimSilenceFromSamples } from '../audio/audioChunker';
import type { ISttEngine, SttTranscribeOptions } from './sttTypes';

const IDLE_TERMINATE_MS = 3 * 60 * 1000;
const INIT_TIMEOUT_MS = 10 * 60 * 1000;

/**
 * 로컬 Whisper에 전달할 ISO-639-1 언어 코드를 정규화합니다.
 * Transformers.js v3 Whisper 파이프라인은 언어 미지정 시 자동 감지가 아닌 영어(en)로 고정되므로,
 * 'auto' 또는 빈 값일 때 현재 UI 언어를 폴백으로 사용합니다.
 */
export function resolveWhisperLanguage(languageHint?: string): string {
	const raw = (languageHint ?? '').trim().toLowerCase();
	const candidate = !raw || raw === 'auto' ? getLanguage().trim().toLowerCase() : raw;
	const base = candidate.split(/[-_]/)[0];
	return base || 'en';
}

interface PendingWhisperJob {
	resolve: (res: { text: string; chunks: Array<{ timestamp: [number, number | null]; text: string }> }) => void;
	reject: (err: Error) => void;
}

/**
 * 독립 Web Worker 기반 무료 온디바이스 Whisper STT 엔진 (데스크톱 전용)
 */
export class LocalWhisperSttEngine implements ISttEngine {
	readonly id = 'stt-local-whisper';

	private app: App;
	private modelName: string;
	private devicePreference: LocalInferenceDevicePreference;
	private device: LocalInferenceDevice;
	private actualDevice: LocalInferenceDevice = 'wasm';
	private deviceResolved = false;
	private resolvedFingerprint: string | undefined;
	private worker: IWorker | null = null;
	private workerUrl: string | null = null;
	private terminatingWorker: IWorker | null = null;
	private terminatingUrl: string | null = null;
	private terminateTimer: number | null = null;
	private initPromise: Promise<void> | null = null;
	private fallbackPromise: Promise<void> | null = null;
	private isReady = false;
	private idleTimer: number | null = null;
	private pendingJobs = new Map<string, PendingWhisperJob>();
	private initResolve: (() => void) | null = null;
	private initReject: ((err: Error) => void) | null = null;
	private onInitProgress?: (pct: number, status: string) => void;

	constructor(
		app: App,
		modelName: string = 'Xenova/whisper-small',
		device: LocalInferenceDevicePreference = 'auto',
	) {
		this.app = app;
		this.modelName = modelName || 'Xenova/whisper-small';
		this.devicePreference = normalizeLocalInferencePreference(device);
		this.device = this.devicePreference === 'webgpu' ? 'webgpu' : 'wasm';
	}

	/** 사용자 표시용 엔진 레이블 */
	get label(): string {
		const shortName = this.modelName.split('/').pop() ?? this.modelName;
		const isWebGpu =
			this.devicePreference === 'webgpu' ||
			this.device === 'webgpu' ||
			this.actualDevice === 'webgpu';
		return isWebGpu
			? `Local Whisper (${shortName}, WebGPU)`
			: `Local Whisper (${shortName})`;
	}

	async transcribe(
		blob: Blob,
		_filename: string,
		options: SttTranscribeOptions = {},
	): Promise<SttTranscriptionResult> {
		if (Platform.isMobile) {
			throw new Error(t('voiceNote.notices.localWhisperMobileUnsupported'));
		}
		if (options.signal?.aborted) {
			const abortErr = new Error('Aborted');
			abortErr.name = 'AbortError';
			throw abortErr;
		}

		this.clearIdleTimer();
		this.onInitProgress = options.onProgress;

		await this.ensureWorkerReady(options.signal);

		const { samples, durationSec } = await decodeBlobToMono16k(blob);
		const trimmed = trimSilenceFromSamples(samples, TARGET_SAMPLE_RATE);
		if (trimmed.samples.length === 0) {
			this.resetIdleTimer();
			return { text: '', segments: [], engineLabel: this.label, durationSec };
		}

		const baseOffsetSec = options.offsetSec ?? 0;
		const effectiveOffsetSec = baseOffsetSec + trimmed.leadingTrimSec;
		const whisperLanguage = resolveWhisperLanguage(options.language);
		// WebGPU 모드에서 런타임 폴백 시 재전송할 수 있도록 transfer 전에 복사본을 보관
		const retrySamples = this.actualDevice === 'webgpu' || this.device === 'webgpu'
			? new Float32Array(trimmed.samples)
			: null;

		let rawResult: {
			text: string;
			chunks: Array<{ timestamp: [number, number | null]; text: string }>;
		};
		try {
			rawResult = await this.runTranscribeJob(trimmed.samples, whisperLanguage, options.signal);
			if (this.actualDevice === 'webgpu' && this.resolvedFingerprint) {
				markWebGpuHealthy(this.app, 'whisper', this.resolvedFingerprint);
			}
		} catch (err) {
			if (err instanceof WebGpuFallbackRequiredError && retrySamples) {
				await this.recoverFromWebGpuRuntimeFallback(err.message, options.signal);
				rawResult = await this.runTranscribeJob(retrySamples, whisperLanguage, options.signal);
			} else {
				if (this.actualDevice === 'webgpu' && this.resolvedFingerprint) {
					if (isWebGpuRuntimeError(err)) {
						markWebGpuTripped(
							this.app,
							'whisper',
							this.resolvedFingerprint,
							err instanceof Error ? err.message : String(err),
						);
					} else {
						rollbackWebGpuPending(this.app, 'whisper');
					}
				}
				throw err;
			}
		}

		this.resetIdleTimer();

		const segments: TranscriptSegment[] = [];
		for (const chunk of rawResult.chunks) {
			const chunkText = chunk.text.trim();
			if (!chunkText) continue;
			const start = Math.max(0, (chunk.timestamp?.[0] ?? 0) + effectiveOffsetSec);
			const rawEnd = chunk.timestamp?.[1];
			const end = Math.max(start, (typeof rawEnd === 'number' ? rawEnd : start) + effectiveOffsetSec);
			segments.push({ startSec: start, endSec: end, text: chunkText });
		}

		const fullText = rawResult.text.trim() || segments.map((s) => s.text).join(' ');
		if (segments.length === 0 && fullText) {
			segments.push({
				startSec: baseOffsetSec,
				endSec: baseOffsetSec + durationSec,
				text: fullText,
			});
		}

		return {
			text: fullText,
			segments,
			engineLabel: this.label,
			durationSec,
		};
	}

	private async runTranscribeJob(
		samples: Float32Array,
		language: string,
		signal?: AbortSignal,
	): Promise<{
		text: string;
		chunks: Array<{ timestamp: [number, number | null]; text: string }>;
	}> {
		const requestId = generateUUID();
		return await new Promise((resolve, reject) => {
			if (!this.worker) {
				reject(new Error('Local Whisper worker is not active.'));
				return;
			}

			const abortHandler = () => {
				this.pendingJobs.delete(requestId);
				const err = new Error('Aborted');
				err.name = 'AbortError';
				reject(err);
			};

			if (signal) {
				if (signal.aborted) {
					abortHandler();
					return;
				}
				signal.addEventListener('abort', abortHandler, { once: true });
			}

			this.pendingJobs.set(requestId, {
				resolve: (res) => {
					signal?.removeEventListener('abort', abortHandler);
					resolve(res);
				},
				reject: (err) => {
					signal?.removeEventListener('abort', abortHandler);
					reject(err);
				},
			});

			// 메인 스레드에서 앞뒤 무음을 제거한 16kHz Float32Array를 zero-copy로 워커에 전달
			const transferable = samples.buffer;
			this.worker.postMessage(
				{
					type: 'whisper-transcribe',
					requestId,
					audioData: samples,
					language,
				},
				[transferable],
			);
		});
	}

	private async recoverFromWebGpuRuntimeFallback(reason: string, signal?: AbortSignal): Promise<void> {
		if (!this.fallbackPromise) {
			if (this.resolvedFingerprint) {
				markWebGpuTripped(this.app, 'whisper', this.resolvedFingerprint, reason);
			}
			debugLogger.logWarn('voice', `WebGPU Whisper runtime failure; recreating worker in WASM mode (${reason})`);
			new Notice(t('voiceNote.settings.localWhisperWebgpu.fallbackNotice'), 5000);
			this.fallbackPromise = (async () => {
				this.destroy(true);
				this.device = 'wasm';
				this.actualDevice = 'wasm';
				await this.ensureWorkerReady(signal);
			})().finally(() => {
				this.fallbackPromise = null;
			});
		}
		await this.fallbackPromise;
	}

	/**
	 * 전용 Whisper Worker와 Blob URL, 진행 중인 요청을 즉시 해제합니다.
	 */
	destroy(immediate = false): void {
		rollbackWebGpuPending(this.app, 'whisper');
		this.clearIdleTimer();
		const termErr = new Error('Local Whisper worker terminated.');
		for (const [, job] of this.pendingJobs) {
			job.reject(termErr);
		}
		this.pendingJobs.clear();
		this.initReject?.(termErr);
		this.initResolve = null;
		this.initReject = null;

		if (immediate && this.terminatingWorker) {
			this.finalizeTerminatingWorker();
		}

		if (this.worker) {
			if (immediate || this.actualDevice !== 'webgpu') {
				try {
					this.worker.postMessage({ type: 'terminate' });
					this.worker.terminate();
				} catch {
					// 이미 종료된 워커 무시
				}
				this.worker = null;
				if (this.workerUrl) {
					URL.revokeObjectURL(this.workerUrl);
					this.workerUrl = null;
				}
			} else {
				// WebGPU 모드 정상 종료 시에는 워커 내부 disposePipeline()이 실행될 수 있도록 짧은 유예 부여
				const workerToClose = this.worker;
				const urlToRevoke = this.workerUrl;
				this.worker = null;
				this.workerUrl = null;
				this.terminatingWorker = workerToClose;
				this.terminatingUrl = urlToRevoke;
				this.terminateTimer = window.setTimeout(() => {
					this.finalizeTerminatingWorker();
				}, 300);
				try {
					workerToClose.postMessage({ type: 'terminate' });
				} catch {
					this.finalizeTerminatingWorker();
				}
			}
		} else if (this.workerUrl) {
			URL.revokeObjectURL(this.workerUrl);
			this.workerUrl = null;
		}

		this.isReady = false;
		this.initPromise = null;
	}

	private finalizeTerminatingWorker(): void {
		if (this.terminateTimer !== null) {
			window.clearTimeout(this.terminateTimer);
			this.terminateTimer = null;
		}
		if (this.terminatingWorker) {
			try {
				this.terminatingWorker.terminate();
			} catch {
				// 이미 종료된 워커 무시
			}
			this.terminatingWorker = null;
		}
		if (this.terminatingUrl) {
			URL.revokeObjectURL(this.terminatingUrl);
			this.terminatingUrl = null;
		}
	}

	private async ensureWorkerReady(signal?: AbortSignal): Promise<void> {
		if (this.isReady && this.worker) return;
		if (this.initPromise) {
			await this.initPromise;
			return;
		}

		if (!this.deviceResolved) {
			const resolved = await resolveLocalInferenceDevice(this.app, this.devicePreference, 'whisper');
			this.device = resolved.device;
			this.resolvedFingerprint = resolved.fingerprint;
			this.deviceResolved = true;
		}
		if (this.device === 'webgpu' && this.resolvedFingerprint) {
			markWebGpuPending(this.app, 'whisper', this.resolvedFingerprint);
		}

		this.initPromise = this.spawnAndInitWorker(signal);
		try {
			await this.initPromise;
		} catch (err) {
			if (err instanceof WebGpuFallbackRequiredError && this.device === 'webgpu') {
				if (this.resolvedFingerprint) {
					markWebGpuTripped(this.app, 'whisper', this.resolvedFingerprint, err.message);
				}
				debugLogger.logWarn('voice', `WebGPU Whisper init failed; recreating worker in WASM mode (${err.message})`);
				new Notice(t('voiceNote.settings.localWhisperWebgpu.fallbackNotice'), 5000);
				this.destroy(true);
				this.device = 'wasm';
				this.actualDevice = 'wasm';
				this.initPromise = this.spawnAndInitWorker(signal);
				try {
					await this.initPromise;
					return;
				} catch (wasmErr) {
					this.destroy(true);
					throw wasmErr;
				}
			}
			if (this.device === 'webgpu' && this.resolvedFingerprint && isWebGpuRuntimeError(err)) {
				markWebGpuTripped(
					this.app,
					'whisper',
					this.resolvedFingerprint,
					err instanceof Error ? err.message : String(err),
				);
			} else {
				rollbackWebGpuPending(this.app, 'whisper');
			}
			this.destroy(true);
			throw err;
		} finally {
			this.initPromise = null;
		}
	}

	private async spawnAndInitWorker(signal?: AbortSignal): Promise<void> {
		const workerCode = await decompressWorkerCode(WORKER_COMPRESSED_BASE64);
		if (signal?.aborted) {
			const abortErr = new Error('Aborted');
			abortErr.name = 'AbortError';
			throw abortErr;
		}

		const blob = new Blob([workerCode], { type: 'application/javascript' });
		this.workerUrl = URL.createObjectURL(blob);

		const WorkerCtor = window.Worker as unknown as new (url: string) => IWorker;
		const worker = new WorkerCtor(this.workerUrl);
		this.worker = worker;

		const readyPromise = new Promise<void>((resolve, reject) => {
			const timeout = window.setTimeout(() => {
				reject(new Error('Local Whisper initialization timed out.'));
			}, INIT_TIMEOUT_MS);

			this.initResolve = () => {
				window.clearTimeout(timeout);
				resolve();
			};
			this.initReject = (err: Error) => {
				window.clearTimeout(timeout);
				reject(err);
			};

			if (signal) {
				const onAbort = () => {
					const err = new Error('Aborted');
					err.name = 'AbortError';
					this.initReject?.(err);
				};
				if (signal.aborted) {
					onAbort();
					return;
				}
				signal.addEventListener('abort', onAbort, { once: true });
			}
		});

		worker.addEventListener('message', (event: MessageEvent<WorkerResponse>) => {
			this.handleWorkerMessage(event.data);
		});

		worker.addEventListener('error', (ev: Event) => {
			const msg = ev instanceof ErrorEvent ? ev.message : 'Whisper worker error';
			debugLogger.logError('voice', new Error(msg));
			const err = new Error(msg);
			this.initReject?.(err);
			for (const [, job] of this.pendingJobs) {
				job.reject(err);
			}
			this.pendingJobs.clear();
		});

		const basePath = getVaultBasePath(this.app);
		const configDir = this.app.vault.configDir;
		const cacheDir = joinSystemPath(basePath, configDir, 'plugins', 'lumina', 'storage', 'models');
		const adapter = this.app.vault.adapter as unknown as { getResourcePath?: (p: string) => string };
		const pluginRelDir = `${configDir}/plugins/lumina`;
		const pluginDir = typeof adapter.getResourcePath === 'function' ? adapter.getResourcePath(pluginRelDir) : undefined;

		worker.postMessage({
			type: 'whisper-init',
			cacheDir,
			modelName: this.modelName,
			...(pluginDir ? { pluginDir } : {}),
			device: this.device,
		});

		await readyPromise;
		this.isReady = true;
	}

	private handleWorkerMessage(msg: WorkerResponse): void {
		switch (msg.type) {
			case 'progress':
				this.onInitProgress?.(msg.progress, msg.status);
				break;
			case 'whisper-ready':
				this.actualDevice = msg.actualDevice ?? this.device;
				if (this.device === 'webgpu' && msg.actualDevice === 'wasm') {
					if (this.resolvedFingerprint) {
						markWebGpuTripped(
							this.app,
							'whisper',
							this.resolvedFingerprint,
							msg.fallbackReason ?? 'whisper-init-fallback',
						);
					}
					// 미지원 환경으로 판명되면 이후 유휴 재기동 시 동일 WebGPU 재시도 및 중복 안내 토스트를 방지
					this.device = 'wasm';
					debugLogger.logWarn(
						'voice',
						`WebGPU Whisper unavailable; using CPU(WASM) fallback (${msg.fallbackReason ?? 'unknown'})`,
					);
					new Notice(t('voiceNote.settings.localWhisperWebgpu.fallbackNotice'), 5000);
				}
				this.initResolve?.();
				this.initResolve = null;
				this.initReject = null;
				break;
			case 'whisper-result': {
				const job = this.pendingJobs.get(msg.requestId);
				if (job) {
					this.pendingJobs.delete(msg.requestId);
					job.resolve({ text: msg.text, chunks: msg.chunks });
				}
				break;
			}
			case 'error': {
				const err = msg.webgpuFallbackRequired
					? new WebGpuFallbackRequiredError(msg.message)
					: new Error(msg.message);
				if (msg.requestId === 'whisper-init') {
					this.initReject?.(err);
					this.initResolve = null;
					this.initReject = null;
					break;
				}
				const job = this.pendingJobs.get(msg.requestId);
				if (job) {
					this.pendingJobs.delete(msg.requestId);
					job.reject(err);
				}
				break;
			}
			case 'terminated':
				this.finalizeTerminatingWorker();
				break;
		}
	}

	private clearIdleTimer(): void {
		if (this.idleTimer !== null) {
			window.clearTimeout(this.idleTimer);
			this.idleTimer = null;
		}
	}

	private resetIdleTimer(): void {
		this.clearIdleTimer();
		this.idleTimer = window.setTimeout(() => {
			debugLogger.logDebug('voice', 'Terminating idle local Whisper worker.');
			this.destroy();
		}, IDLE_TERMINATE_MS);
	}
}

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Platform } from 'obsidian';
import { VoiceAudioRecorder } from '../audio/audioRecorder';
import {
	clearBackupSession,
	loadBackupSession,
	saveBackupSession,
} from '../audio/audioRecoveryStore';

interface MockWorkletInstance {
	port: {
		postMessage: ReturnType<typeof vi.fn>;
		close: ReturnType<typeof vi.fn>;
		onmessage: ((ev: MessageEvent<unknown>) => void) | null;
	};
	connect: ReturnType<typeof vi.fn>;
	disconnect: ReturnType<typeof vi.fn>;
}

describe('VoiceAudioRecorder', () => {
	const origMediaDevices = navigator.mediaDevices;
	const origWebkitAudioContext = (
		window as unknown as { webkitAudioContext?: typeof AudioContext }
	).webkitAudioContext;
	const origCreateObjectURL = URL.createObjectURL;
	const origRevokeObjectURL = URL.revokeObjectURL;

	let trackStopMock: ReturnType<typeof vi.fn>;
	let addModuleMock: ReturnType<typeof vi.fn>;
	let sourceConnectMock: ReturnType<typeof vi.fn>;
	let sourceDisconnectMock: ReturnType<typeof vi.fn>;
	let analyserDisconnectMock: ReturnType<typeof vi.fn>;
	let gainDisconnectMock: ReturnType<typeof vi.fn>;
	let contextCloseMock: ReturnType<typeof vi.fn>;
	let createdWorkletNodes: MockWorkletInstance[];
	let audioCtxConstructSpy: ReturnType<typeof vi.fn<() => void>>;

	beforeEach(() => {
		trackStopMock = vi.fn();
		addModuleMock = vi.fn().mockResolvedValue(undefined);
		sourceConnectMock = vi.fn();
		sourceDisconnectMock = vi.fn();
		analyserDisconnectMock = vi.fn();
		gainDisconnectMock = vi.fn();
		contextCloseMock = vi.fn().mockResolvedValue(undefined);
		createdWorkletNodes = [];
		audioCtxConstructSpy = vi.fn<() => void>();

		Object.defineProperty(navigator, 'mediaDevices', {
			configurable: true,
			value: {
				getUserMedia: vi.fn().mockResolvedValue({
					getTracks: () => [{ stop: trackStopMock }],
				}),
			},
		});

		class MockMediaRecorder {
			static isTypeSupported = vi.fn().mockReturnValue(true);
			mimeType = 'audio/webm';
			state: 'inactive' | 'recording' | 'paused' = 'inactive';
			ondataavailable: ((ev: { data: Blob }) => void) | null = null;
			onstop: (() => void) | null = null;
			start() {
				this.state = 'recording';
				this.ondataavailable?.({
					data: new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'audio/webm' }),
				});
			}
			pause() {
				this.state = 'paused';
			}
			resume() {
				this.state = 'recording';
			}
			stop() {
				this.state = 'inactive';
				this.onstop?.();
			}
		}

		class MockAudioContext {
			sampleRate = 16000;
			destination = {};
			audioWorklet = {
				addModule: addModuleMock,
			};
			createMediaStreamSource = vi.fn().mockReturnValue({
				connect: sourceConnectMock,
				disconnect: sourceDisconnectMock,
			});
			createAnalyser = vi.fn().mockReturnValue({
				fftSize: 256,
				frequencyBinCount: 128,
				getByteTimeDomainData: vi.fn(),
				disconnect: analyserDisconnectMock,
			});
			createGain = vi.fn().mockReturnValue({
				gain: { value: 1 },
				connect: vi.fn(),
				disconnect: gainDisconnectMock,
			});
			close = contextCloseMock;
			constructor() {
				audioCtxConstructSpy();
			}
		}

		class MockAudioWorkletNode implements MockWorkletInstance {
			port = {
				postMessage: vi.fn(),
				close: vi.fn(),
				onmessage: null as ((ev: MessageEvent<unknown>) => void) | null,
			};
			connect = vi.fn();
			disconnect = vi.fn();
			constructor() {
				createdWorkletNodes.push(this);
			}
		}

		vi.stubGlobal('MediaRecorder', MockMediaRecorder);
		vi.stubGlobal('AudioContext', MockAudioContext);
		vi.stubGlobal('AudioWorkletNode', MockAudioWorkletNode);

		URL.createObjectURL = vi.fn().mockReturnValue('blob:lumina-worklet-test');
		URL.revokeObjectURL = vi.fn();
	});

	afterEach(() => {
		Object.defineProperty(navigator, 'mediaDevices', {
			configurable: true,
			value: origMediaDevices,
		});
		(
			window as unknown as { webkitAudioContext?: typeof AudioContext }
		).webkitAudioContext = origWebkitAudioContext;
		URL.createObjectURL = origCreateObjectURL;
		URL.revokeObjectURL = origRevokeObjectURL;
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
	});

	it('start() 시 AudioWorklet 모듈 등록 및 연결과 window.requestAnimationFrame 호출을 수행한다', async () => {
		const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockReturnValue(42);
		const cancelRafSpy = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});

		const recorder = new VoiceAudioRecorder({
			onSpeechChunk: vi.fn(),
		});

		await recorder.start();

		await vi.waitFor(() => {
			expect(createdWorkletNodes).toHaveLength(1);
		});

		expect(URL.createObjectURL).toHaveBeenCalledTimes(1);
		expect(addModuleMock).toHaveBeenCalledWith('blob:lumina-worklet-test');
		expect(sourceConnectMock).toHaveBeenCalledWith(createdWorkletNodes[0]);
		expect(createdWorkletNodes[0].connect).toHaveBeenCalledTimes(1);
		expect(rafSpy).toHaveBeenCalledTimes(1);
		expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:lumina-worklet-test');

		recorder.cancel();

		expect(cancelRafSpy).toHaveBeenCalledWith(42);
		expect(createdWorkletNodes[0].port.postMessage).toHaveBeenCalledWith('stop');
		expect(createdWorkletNodes[0].port.close).toHaveBeenCalledTimes(1);
		expect(createdWorkletNodes[0].disconnect).toHaveBeenCalledTimes(1);
		expect(trackStopMock).toHaveBeenCalledTimes(1);
	});

	it('AudioWorklet 포트에서 유성 PCM 프레임을 수신하면 pause()/stop() 시 WAV 청크를 방출한다', async () => {
		vi.spyOn(window, 'requestAnimationFrame').mockReturnValue(7);
		vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});

		const onSpeechChunk = vi.fn();
		const recorder = new VoiceAudioRecorder({ onSpeechChunk });

		await recorder.start();
		await vi.waitFor(() => {
			expect(createdWorkletNodes).toHaveLength(1);
		});

		const worklet = createdWorkletNodes[0];
		expect(worklet.port.onmessage).not.toBeNull();

		// 16kHz 기준 4096샘플 x 2회 = 8192샘플(0.512초 >= 최소 발화 길이 0.4초)
		const voicedFrame1 = new Float32Array(4096).fill(0.2);
		const voicedFrame2 = new Float32Array(4096).fill(0.2);
		worklet.port.onmessage?.({ data: voicedFrame1 } as MessageEvent<unknown>);
		worklet.port.onmessage?.({ data: voicedFrame2 } as MessageEvent<unknown>);

		recorder.pause();

		expect(onSpeechChunk).toHaveBeenCalledTimes(1);
		const emitted = onSpeechChunk.mock.calls[0][0] as {
			wavBlob: Blob;
			offsetSec: number;
			durationSec: number;
		};
		expect(emitted.wavBlob.type).toBe('audio/wav');
		expect(emitted.durationSec).toBeCloseTo(8192 / 16000, 3);

		const res = await recorder.stop();
		expect(res.fullBlob.size).toBeGreaterThan(0);
		expect(worklet.port.postMessage).toHaveBeenCalledWith('stop');
		expect(worklet.disconnect).toHaveBeenCalledTimes(1);
		expect(trackStopMock).toHaveBeenCalledTimes(1);
	});

	it('비동기 addModule 대기 중 cancel() 호출 시 보류 중인 Blob URL을 즉시 해제한다', async () => {
		vi.spyOn(window, 'requestAnimationFrame').mockReturnValue(11);
		vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});

		let resolveAddModule: () => void = () => {};
		addModuleMock.mockImplementation(
			() =>
				new Promise<void>((resolve) => {
					resolveAddModule = resolve;
				}),
		);

		const recorder = new VoiceAudioRecorder({
			onSpeechChunk: vi.fn(),
		});

		await recorder.start();
		recorder.cancel();

		expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:lumina-worklet-test');
		expect(createdWorkletNodes).toHaveLength(0);

		resolveAddModule();
		await Promise.resolve();
		expect(createdWorkletNodes).toHaveLength(0);
	});

	it('AudioContext가 없을 때 window.webkitAudioContext 폴백을 사용한다', async () => {
		vi.spyOn(window, 'requestAnimationFrame').mockReturnValue(3);
		vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});

		const ActiveAudioCtx = window.AudioContext;
		vi.stubGlobal('AudioContext', undefined);
		(
			window as unknown as { webkitAudioContext?: typeof AudioContext }
		).webkitAudioContext = ActiveAudioCtx;

		const recorder = new VoiceAudioRecorder({
			onSpeechChunk: vi.fn(),
		});

		await recorder.start();
		await vi.waitFor(() => {
			expect(createdWorkletNodes).toHaveLength(1);
		});

		expect(audioCtxConstructSpy).toHaveBeenCalledTimes(1);
		recorder.cancel();
	});

	it('iOS WKWebView 등에서 AudioContext가 suspended 상태로 생성되면 resume()을 호출한다', async () => {
		vi.spyOn(window, 'requestAnimationFrame').mockReturnValue(9);
		vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});

		const resumeMock = vi.fn().mockResolvedValue(undefined);
		const SuspendedBase = window.AudioContext;
		class SuspendedAudioContext extends SuspendedBase {
			state: AudioContextState = 'suspended';
			resume = resumeMock;
		}
		vi.stubGlobal('AudioContext', SuspendedAudioContext);

		const recorder = new VoiceAudioRecorder({
			onSpeechChunk: vi.fn(),
		});

		await recorder.start();
		expect(resumeMock).toHaveBeenCalledTimes(1);
		recorder.cancel();
	});

	it('iOS 등에서 MediaRecorder.pause가 예외를 던지면 false를 반환하고 녹음 상태와 버퍼를 유지한다', async () => {
		vi.spyOn(window, 'requestAnimationFrame').mockReturnValue(15);
		vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});

		const BaseRecorder = globalThis.MediaRecorder;
		class ThrowingPauseResumeRecorder extends BaseRecorder {
			override pause() {
				throw new Error('InvalidStateError: pause not supported');
			}
			override resume() {
				throw new Error('InvalidStateError: resume not supported');
			}
		}
		vi.stubGlobal('MediaRecorder', ThrowingPauseResumeRecorder);

		const onSpeechChunk = vi.fn();
		const recorder = new VoiceAudioRecorder({ onSpeechChunk });
		await recorder.start();
		await vi.waitFor(() => {
			expect(createdWorkletNodes).toHaveLength(1);
		});

		const voicedFrame1 = new Float32Array(4096).fill(0.2);
		const voicedFrame2 = new Float32Array(4096).fill(0.2);
		createdWorkletNodes[0].port.onmessage?.({ data: voicedFrame1 } as MessageEvent<unknown>);
		createdWorkletNodes[0].port.onmessage?.({ data: voicedFrame2 } as MessageEvent<unknown>);

		expect(recorder.pause()).toBe(false);
		// 가짜 일시정지가 아니므로 버퍼를 즉시 플러시하지 않고 녹음을 계속 진행
		expect(onSpeechChunk).not.toHaveBeenCalled();
		expect(recorder.resume()).toBe(false);

		const res = await recorder.stop();
		expect(onSpeechChunk).toHaveBeenCalledTimes(1);
		expect(res.fullBlob.size).toBeGreaterThan(0);
	});

	it('MediaRecorder.pause 호출 후에도 state가 recording 그대로면 false를 반환한다', async () => {
		vi.spyOn(window, 'requestAnimationFrame').mockReturnValue(17);
		vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});

		const BaseRecorder = globalThis.MediaRecorder;
		class NoopPauseRecorder extends BaseRecorder {
			override pause() {
				// state를 paused로 바꾸지 않고 조용히 무시하는 WebView 시뮬레이션
			}
		}
		vi.stubGlobal('MediaRecorder', NoopPauseRecorder);

		const recorder = new VoiceAudioRecorder();
		await recorder.start();

		expect(recorder.pause()).toBe(false);

		const res = await recorder.stop();
		expect(res.fullBlob.size).toBeGreaterThan(0);
	});

	it('초기 mimeType과 isTypeSupported가 비어 있어도 첫 청크의 audio/mp4 타입으로 MIME과 확장자를 확정한다', async () => {
		vi.spyOn(window, 'requestAnimationFrame').mockReturnValue(18);
		vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});

		class DelayedMimeRecorder {
			static isTypeSupported = vi.fn().mockReturnValue(false);
			mimeType = '';
			state: 'inactive' | 'recording' | 'paused' = 'inactive';
			ondataavailable: ((ev: { data: Blob }) => void) | null = null;
			onstop: (() => void) | null = null;
			start() {
				this.state = 'recording';
				this.ondataavailable?.({
					data: new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'audio/mp4' }),
				});
			}
			pause() {
				this.state = 'paused';
			}
			resume() {
				this.state = 'recording';
			}
			stop() {
				this.state = 'inactive';
				this.onstop?.();
			}
		}
		vi.stubGlobal('MediaRecorder', DelayedMimeRecorder);

		const recorder = new VoiceAudioRecorder();
		await recorder.start();
		const res = await recorder.stop();

		expect(res.mimeType).toBe('audio/mp4');
		expect(res.extension).toBe('m4a');
		expect(res.fullBlob.type).toBe('audio/mp4');
	});

	it('모든 MIME 출처가 비어 있을 때 iOS 앱에서는 audio/mp4(m4a)로 폴백한다', async () => {
		vi.spyOn(window, 'requestAnimationFrame').mockReturnValue(19);
		vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});

		const mutablePlatform = Platform as { isIosApp: boolean };
		const origIsIosApp = mutablePlatform.isIosApp;
		mutablePlatform.isIosApp = true;
		try {
			class EmptyMimeRecorder {
				static isTypeSupported = vi.fn().mockReturnValue(false);
				mimeType = '';
				state: 'inactive' | 'recording' | 'paused' = 'inactive';
				ondataavailable: ((ev: { data: Blob }) => void) | null = null;
				onstop: (() => void) | null = null;
				start() {
					this.state = 'recording';
					this.ondataavailable?.({
						data: new Blob([new Uint8Array([5, 6, 7, 8])], { type: '' }),
					});
				}
				pause() {
					this.state = 'paused';
				}
				resume() {
					this.state = 'recording';
				}
				stop() {
					this.state = 'inactive';
					this.onstop?.();
				}
			}
			vi.stubGlobal('MediaRecorder', EmptyMimeRecorder);

			const recorder = new VoiceAudioRecorder();
			await recorder.start();
			const res = await recorder.stop();

			expect(res.mimeType).toBe('audio/mp4');
			expect(res.extension).toBe('m4a');
			expect(res.fullBlob.type).toBe('audio/mp4');
		} finally {
			mutablePlatform.isIosApp = origIsIosApp;
		}
	});

	it('트랙 ended 이벤트 발생 시 녹음 중이면 onInterrupted를 호출하고 stop() 중에는 무시한다', async () => {
		vi.spyOn(window, 'requestAnimationFrame').mockReturnValue(21);
		vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});

		const endedHolder: { cb: (() => void) | null } = { cb: null };
		const addTrackListenerMock = vi.fn((event: string, cb: () => void) => {
			if (event === 'ended') {
				endedHolder.cb = cb;
			}
		});
		const removeTrackListenerMock = vi.fn();

		Object.defineProperty(navigator, 'mediaDevices', {
			configurable: true,
			value: {
				getUserMedia: vi.fn().mockResolvedValue({
					getTracks: () => [
						{
							stop: () => {
								(trackStopMock as () => void)();
								endedHolder.cb?.();
							},
							addEventListener: addTrackListenerMock,
							removeEventListener: removeTrackListenerMock,
						},
					],
				}),
			},
		});

		const onInterrupted = vi.fn();
		const recorder = new VoiceAudioRecorder({
			onSpeechChunk: vi.fn(),
			onInterrupted,
		});

		await recorder.start();
		expect(addTrackListenerMock).toHaveBeenCalledWith('ended', expect.any(Function));

		// 녹음 중 예기치 않은 트랙 종료 시 onInterrupted 호출
		endedHolder.cb?.();
		expect(onInterrupted).toHaveBeenCalledTimes(1);

		// 정상 stop() 과정에서 track.stop()으로 발생한 ended는 무시
		await recorder.stop();
		expect(onInterrupted).toHaveBeenCalledTimes(1);
		expect(removeTrackListenerMock).toHaveBeenCalledWith('ended', expect.any(Function));
	});

	it('트랙 ended 이후 resume()은 false를 반환하고 경과 시간을 올리지 않으며, 지연 도착 청크를 즉시 백업한다', async () => {
		vi.useFakeTimers();
		try {
			vi.spyOn(window, 'requestAnimationFrame').mockReturnValue(25);
			vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});

			const endedHolder: { cb: (() => void) | null } = { cb: null };
			const mockTrack = {
				readyState: 'live' as MediaStreamTrackState,
				stop: vi.fn(),
				addEventListener: vi.fn((event: string, cb: () => void) => {
					if (event === 'ended') endedHolder.cb = cb;
				}),
				removeEventListener: vi.fn(),
			};
			Object.defineProperty(navigator, 'mediaDevices', {
				configurable: true,
				value: {
					getUserMedia: vi.fn().mockResolvedValue({
						getTracks: () => [mockTrack],
					}),
				},
			});

			const recorderHolder: {
				current: {
					ondataavailable: ((ev: { data: Blob }) => void) | null;
					state: 'inactive' | 'recording' | 'paused';
				} | null;
			} = { current: null };
			const BaseRecorder = globalThis.MediaRecorder;
			class CapturingRecorder extends BaseRecorder {
				constructor(stream: MediaStream, opts?: MediaRecorderOptions) {
					super(stream, opts);
					recorderHolder.current = this as unknown as {
						ondataavailable: ((ev: { data: Blob }) => void) | null;
						state: 'inactive' | 'recording' | 'paused';
					};
				}
			}
			vi.stubGlobal('MediaRecorder', CapturingRecorder);

			const onElapsed = vi.fn();
			const onBackupTick = vi.fn();
			const onInterrupted = vi.fn();
			const recorder = new VoiceAudioRecorder({ onElapsed, onBackupTick, onInterrupted });

			await recorder.start();
			const initialBackups = onBackupTick.mock.calls.length;

			// 트랙 종료 시뮬레이션
			mockTrack.readyState = 'ended';
			if (recorderHolder.current) {
				recorderHolder.current.state = 'inactive';
			}
			endedHolder.cb?.();
			expect(onInterrupted).toHaveBeenCalledTimes(1);
			const backupsAfterEnd = onBackupTick.mock.calls.length;
			expect(backupsAfterEnd).toBeGreaterThan(initialBackups);

			// 트랙 종료 직후 비동기 도착한 마지막 청크 즉시 백업 확인
			recorderHolder.current?.ondataavailable?.({
				data: new Blob([new Uint8Array([9, 9, 9])], { type: 'audio/webm' }),
			});
			expect(onBackupTick).toHaveBeenCalledTimes(backupsAfterEnd + 1);

			// 재개 시도 -> false 반환 + 타이머 미증가
			const resumed = recorder.resume();
			expect(resumed).toBe(false);
			await vi.advanceTimersByTimeAsync(3000);
			expect(onElapsed).not.toHaveBeenCalled();

			await recorder.stop();
		} finally {
			vi.useRealTimers();
		}
	});

	it('정상 resume() 시 AudioContext가 suspended 상태면 resume()을 호출해 파형/VAD를 복구한다', async () => {
		vi.spyOn(window, 'requestAnimationFrame').mockReturnValue(29);
		vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});

		const resumeMock = vi.fn().mockResolvedValue(undefined);
		const BaseAudioCtx = window.AudioContext;
		class ResumableAudioContext extends BaseAudioCtx {
			state: AudioContextState = 'running';
			resume = resumeMock;
		}
		let ctxInstance: ResumableAudioContext | null = null;
		class TrackingAudioContext extends ResumableAudioContext {
			constructor() {
				super();
				ctxInstance = this;
			}
		}
		vi.stubGlobal('AudioContext', TrackingAudioContext);

		const recorder = new VoiceAudioRecorder({ onSpeechChunk: vi.fn() });
		await recorder.start();
		recorder.pause();
		if (ctxInstance) {
			(ctxInstance as { state: AudioContextState }).state = 'suspended';
		}

		expect(recorder.resume()).toBe(true);
		expect(resumeMock).toHaveBeenCalledTimes(1);
		recorder.cancel();
	});
});

describe('audioRecoveryStore - iOS IndexedDB ArrayBuffer 직렬화', () => {
	afterEach(() => {
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
	});

	it('Blob 청크를 ArrayBuffer 배열로 직렬화하여 저장하고 복구 시 Blob 배열로 복원한다', async () => {
		const storedRows = new Map<string, Record<string, unknown>>();
		const mockObjectStore = {
			put: vi.fn((val: Record<string, unknown>) => {
				storedRows.set(String(val.id), val);
			}),
			get: vi.fn((id: string) => {
				const req: { result?: unknown; onsuccess: (() => void) | null; onerror: (() => void) | null } = {
					result: undefined,
					onsuccess: null,
					onerror: null,
				};
				queueMicrotask(() => {
					req.result = storedRows.get(id);
					req.onsuccess?.();
				});
				return req;
			}),
			delete: vi.fn((id: string) => {
				storedRows.delete(id);
			}),
		};
		const mockDb = {
			objectStoreNames: { contains: () => true },
			createObjectStore: vi.fn(),
			transaction: vi.fn(() => {
				const tx: {
					objectStore: () => typeof mockObjectStore;
					oncomplete: (() => void) | null;
					onerror: (() => void) | null;
					error: null;
				} = {
					objectStore: () => mockObjectStore,
					oncomplete: null,
					onerror: null,
					error: null,
				};
				queueMicrotask(() => {
					tx.oncomplete?.();
				});
				return tx;
			}),
			close: vi.fn(),
		};
		vi.stubGlobal('indexedDB', {
			open: vi.fn(() => {
				const req: {
					result: typeof mockDb;
					onupgradeneeded: (() => void) | null;
					onsuccess: (() => void) | null;
					onerror: (() => void) | null;
					error: null;
				} = {
					result: mockDb,
					onupgradeneeded: null,
					onsuccess: null,
					onerror: null,
					error: null,
				};
				queueMicrotask(() => {
					req.onsuccess?.();
				});
				return req;
			}),
		});

		const bytes = new Uint8Array([10, 20, 30, 40]);
		const sourceChunk = {
			size: bytes.byteLength,
			type: 'audio/mp4',
			arrayBuffer: async () => bytes.buffer.slice(0),
		} as unknown as Blob;

		await saveBackupSession({
			chunks: [sourceChunk],
			mimeType: 'audio/mp4',
			elapsedSec: 12,
			targetFilePath: 'Note.md',
			templateId: 'clean',
		});

		const saved = storedRows.get('active');
		expect(saved).toBeDefined();
		expect(saved?.chunks).toBeUndefined();
		expect(Array.isArray(saved?.chunkBuffers)).toBe(true);
		expect((saved?.chunkBuffers as unknown[])[0]).toBeInstanceOf(ArrayBuffer);

		const restored = await loadBackupSession();
		expect(restored).not.toBeNull();
		expect(restored!.mimeType).toBe('audio/mp4');
		expect(restored!.chunks).toHaveLength(1);
		expect(restored!.chunks[0]).toBeInstanceOf(Blob);
		expect(restored!.chunks[0].size).toBe(4);

		await clearBackupSession();
		expect(storedRows.has('active')).toBe(false);
	});
});

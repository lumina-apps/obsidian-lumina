/**
 * webgpuUtils.ts
 *
 * WebGPU 가용성 감지, 보수적 하드웨어 화이트리스트 평가 및 런타임 GPU 오류 판별 유틸리티.
 * embedding.worker.ts(Web Worker)와 메인 스레드 설정 UI 양쪽에서 안전하게 공유할 수 있도록
 * Obsidian/DOM 의존성 없이 동작합니다.
 */

import type { LocalInferenceDevicePreference } from '../types/settings.types';

/** 최소 WebGPU 어댑터 정보 구조 */
interface MinimalGpuAdapterInfo {
	vendor?: string;
	architecture?: string;
	description?: string;
	isFallbackAdapter?: boolean;
}

/** 최소 WebGPU 어댑터 한계치 구조 */
interface MinimalGpuAdapterLimits {
	maxStorageBufferBindingSize?: number;
	maxBufferSize?: number;
}

/** 최소 WebGPU 디바이스 구조 */
interface MinimalGpuDevice {
	destroy?: () => void;
}

/** 최소 WebGPU 어댑터 구조 */
interface MinimalGpuAdapter {
	isFallbackAdapter?: boolean;
	features?: {
		has?: (feature: string) => boolean;
	};
	info?: MinimalGpuAdapterInfo;
	limits?: MinimalGpuAdapterLimits;
	requestDevice?: () => Promise<MinimalGpuDevice>;
}

/** 최소 navigator.gpu 진입점 구조 */
interface MinimalNavigatorGpu {
	requestAdapter?: (options?: { powerPreference?: 'low-power' | 'high-performance' }) => Promise<MinimalGpuAdapter | null>;
}

/** WebGPU 프로브 옵션 */
export interface ProbeWebGpuOptions {
	/**
	 * 어댑터 요청 전력 선호도.
	 * 'default'는 옵션을 넘기지 않고 기본 어댑터만 조회해 듀얼 GPU 노트북의 외장 GPU 웨이크업을 방지합니다.
	 * 'high-performance'(기본값)는 고성능 어댑터를 우선 요청한 뒤 기본 어댑터로 폴백합니다.
	 */
	powerPreference?: 'default' | 'high-performance';
	/** 드라이버 멈춤 방지를 위한 프로브 타임아웃 (ms, 0 이하이면 타임아웃 미적용, 기본 3000) */
	timeoutMs?: number;
}

/** 현재 런타임의 WebGPU 지원 및 하드웨어 프로브 결과 */
export interface WebGpuCapability {
	/** 하드웨어 WebGPU 어댑터 및 디바이스 사용 가능 여부 */
	available: boolean;
	/** shader-f16 확장 지원 여부 */
	fp16Supported: boolean;
	/** 소문자로 정규화된 GPU 벤더 식별자 (예: 'apple', 'nvidia', 'amd', 'intel') */
	vendor?: string;
	/** 소문자로 정규화된 GPU 아키텍처 식별자 */
	architecture?: string;
	/** 어댑터 최대 Storage Buffer 바인딩 크기 (bytes) */
	maxStorageBufferBindingSize?: number;
	/** 감지된 어댑터 표시 이름 */
	adapterLabel?: string;
	/** 미지원 또는 실패 사유 코드/메시지 */
	reason?: string;
}

/** 자동 화이트리스트 평가용 플랫폼 OS 구분 */
export type WebGpuPlatformOs = 'macos' | 'windows' | 'linux' | 'other';

/** 보수적 WebGPU 자동 활성화 정책 판별 사유 */
export type WebGpuAutoPolicyReason =
	| 'apple-silicon'
	| 'windows-discrete-gpu'
	| 'unsupported-os'
	| 'webgpu-unavailable'
	| 'missing-fp16'
	| 'insufficient-storage-buffer'
	| 'unlisted-vendor';

/** 보수적 WebGPU 자동 활성화 정책 판별 결과 */
export interface WebGpuAutoPolicyDecision {
	eligible: boolean;
	reason: WebGpuAutoPolicyReason;
}

/** Apple Silicon 자동 활성화 최소 Storage Buffer 크기 (128 MiB) */
export const MIN_APPLE_STORAGE_BUFFER_BYTES = 128 * 1024 * 1024;
/** Windows 외장 GPU(NVIDIA/AMD) 자동 활성화 최소 Storage Buffer 크기 (256 MiB) */
export const MIN_WINDOWS_STORAGE_BUFFER_BYTES = 256 * 1024 * 1024;
/** 기본 WebGPU 프로브 타임아웃 (ms) */
const DEFAULT_PROBE_TIMEOUT_MS = 3000;

/**
 * navigator 객체에서 WebGPU 진입점(gpu)을 안전하게 추출합니다.
 */
function getNavigatorGpu(): MinimalNavigatorGpu | null {
	const nav = typeof navigator !== 'undefined'
		? (navigator as { gpu?: MinimalNavigatorGpu })
		: undefined;
	if (!nav || !nav.gpu || typeof nav.gpu.requestAdapter !== 'function') {
		return null;
	}
	return nav.gpu;
}

/**
 * 어댑터 메타데이터 문자열을 소문자로 정규화합니다. 빈 값이면 undefined를 반환합니다.
 */
function normalizeAdapterToken(raw: unknown): string | undefined {
	if (typeof raw !== 'string') return undefined;
	const trimmed = raw.trim().toLowerCase();
	return trimmed.length > 0 ? trimmed : undefined;
}

/**
 * 어댑터 정보에서 사람이 읽을 수 있는 라벨을 생성합니다.
 */
function formatAdapterLabel(info?: MinimalGpuAdapterInfo): string | undefined {
	if (!info) return undefined;
	const parts = [info.description, info.architecture, info.vendor]
		.map((v) => (typeof v === 'string' ? v.trim() : ''))
		.filter((v, idx, arr) => v.length > 0 && arr.indexOf(v) === idx);
	return parts.length > 0 ? parts.join(' · ') : undefined;
}

/**
 * 실제 어댑터 요청 및 디바이스 프로브를 수행합니다.
 */
async function probeWebGpuCapabilityCore(
	powerPreference: 'default' | 'high-performance',
): Promise<WebGpuCapability> {
	const gpu = getNavigatorGpu();
	if (!gpu || typeof gpu.requestAdapter !== 'function') {
		return {
			available: false,
			fp16Supported: false,
			reason: 'navigator-gpu-unavailable',
		};
	}

	let adapter: MinimalGpuAdapter | null;
	if (powerPreference === 'default') {
		try {
			adapter = await gpu.requestAdapter();
		} catch (err) {
			return {
				available: false,
				fp16Supported: false,
				reason: err instanceof Error ? err.message : String(err),
			};
		}
	} else {
		try {
			adapter = await gpu.requestAdapter({ powerPreference: 'high-performance' });
		} catch {
			adapter = null;
		}

		if (!adapter) {
			try {
				adapter = await gpu.requestAdapter();
			} catch (err) {
				return {
					available: false,
					fp16Supported: false,
					reason: err instanceof Error ? err.message : String(err),
				};
			}
		}
	}

	if (!adapter) {
		return {
			available: false,
			fp16Supported: false,
			reason: 'no-adapter',
		};
	}

	if (adapter.isFallbackAdapter === true || adapter.info?.isFallbackAdapter === true) {
		return {
			available: false,
			fp16Supported: false,
			reason: 'software-fallback',
		};
	}

	const fp16Supported = Boolean(adapter.features?.has?.('shader-f16'));
	const adapterLabel = formatAdapterLabel(adapter.info);
	const vendor = normalizeAdapterToken(adapter.info?.vendor);
	const architecture = normalizeAdapterToken(adapter.info?.architecture);
	const rawStorageLimit = adapter.limits?.maxStorageBufferBindingSize;
	const maxStorageBufferBindingSize =
		typeof rawStorageLimit === 'number' && Number.isFinite(rawStorageLimit) && rawStorageLimit > 0
			? rawStorageLimit
			: undefined;

	const metadata: Pick<
		WebGpuCapability,
		'vendor' | 'architecture' | 'maxStorageBufferBindingSize' | 'adapterLabel'
	> = {
		...(vendor !== undefined ? { vendor } : {}),
		...(architecture !== undefined ? { architecture } : {}),
		...(maxStorageBufferBindingSize !== undefined ? { maxStorageBufferBindingSize } : {}),
		...(adapterLabel !== undefined ? { adapterLabel } : {}),
	};

	if (typeof adapter.requestDevice === 'function') {
		try {
			const device = await adapter.requestDevice();
			device?.destroy?.();
		} catch (err) {
			return {
				available: false,
				fp16Supported,
				...metadata,
				reason: err instanceof Error ? err.message : String(err),
			};
		}
	}

	return {
		available: true,
		fp16Supported,
		...metadata,
	};
}

/**
 * 현재 실행 컨텍스트(메인 스레드 또는 Web Worker)에서 하드웨어 WebGPU를
 * 실제로 사용할 수 있는지 비동기로 프로브합니다.
 * 소프트웨어 폴백 어댑터는 CPU(WASM)보다 느릴 수 있으므로 미지원으로 간주합니다.
 */
export async function probeWebGpuCapability(
	options?: ProbeWebGpuOptions,
): Promise<WebGpuCapability> {
	const powerPreference = options?.powerPreference ?? 'high-performance';
	const timeoutMs = options?.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;

	if (timeoutMs <= 0) {
		return await probeWebGpuCapabilityCore(powerPreference);
	}

	let timerId: number | undefined;
	const timeoutPromise = new Promise<WebGpuCapability>((resolve) => {
		const onTimeout = () => {
			resolve({
				available: false,
				fp16Supported: false,
				reason: 'probe-timeout',
			});
		};
		if (typeof window !== 'undefined') {
			timerId = window.setTimeout(onTimeout, timeoutMs);
		} else if (typeof self !== 'undefined') {
			timerId = self.setTimeout(onTimeout, timeoutMs);
		}
	});

	try {
		return await Promise.race([
			probeWebGpuCapabilityCore(powerPreference),
			timeoutPromise,
		]);
	} finally {
		if (timerId !== undefined) {
			if (typeof window !== 'undefined') {
				window.clearTimeout(timerId);
			} else if (typeof self !== 'undefined') {
				self.clearTimeout(timerId);
			}
		}
	}
}

/**
 * 보수적 하드웨어 화이트리스트 정책에 따라 'auto' 모드에서 WebGPU 자동 활성화 여부를 판별합니다.
 * - macOS: vendor === 'apple' + shader-f16 + 충분한 storage buffer
 * - Windows: vendor === 'nvidia' | 'amd' + shader-f16 + >= 256 MiB storage buffer
 * - Linux, Intel 내장 그래픽, 빈 vendor, shader-f16 미지원 GPU는 제외(WASM 유지)
 */
export function evaluateWebGpuAutoEligibility(
	capability: WebGpuCapability,
	os: WebGpuPlatformOs,
): WebGpuAutoPolicyDecision {
	if (os !== 'macos' && os !== 'windows') {
		return { eligible: false, reason: 'unsupported-os' };
	}
	if (!capability.available) {
		return { eligible: false, reason: 'webgpu-unavailable' };
	}
	if (!capability.fp16Supported) {
		return { eligible: false, reason: 'missing-fp16' };
	}

	const vendor = (capability.vendor ?? '').trim().toLowerCase();
	if (os === 'macos' && vendor === 'apple') {
		if (
			capability.maxStorageBufferBindingSize !== undefined &&
			capability.maxStorageBufferBindingSize < MIN_APPLE_STORAGE_BUFFER_BYTES
		) {
			return { eligible: false, reason: 'insufficient-storage-buffer' };
		}
		return { eligible: true, reason: 'apple-silicon' };
	}

	if (os === 'windows' && (vendor === 'nvidia' || vendor === 'amd')) {
		if (
			capability.maxStorageBufferBindingSize === undefined ||
			capability.maxStorageBufferBindingSize < MIN_WINDOWS_STORAGE_BUFFER_BYTES
		) {
			return { eligible: false, reason: 'insufficient-storage-buffer' };
		}
		return { eligible: true, reason: 'windows-discrete-gpu' };
	}

	return { eligible: false, reason: 'unlisted-vendor' };
}

/**
 * Electron 런타임의 Chromium(또는 Electron) 메이저 버전 토큰을 추출합니다.
 * Obsidian(Electron/Dawn) 업그레이드 시 크래시 가드를 안전하게 재평가하기 위한 지문 요소로 사용합니다.
 */
export function extractChromiumMajorVersion(rawVersion?: string): string {
	if (typeof rawVersion === 'string' && rawVersion.trim()) {
		const chromeMatch = /Chrome\/(\d+)/i.exec(rawVersion) ?? /^(\d+)(?:\.|$)/.exec(rawVersion.trim());
		if (chromeMatch?.[1]) {
			return `chrome-${chromeMatch[1]}`;
		}
		return 'chrome-unknown';
	}

	const versions =
		typeof process !== 'undefined' && process.versions
			? (process.versions as { chrome?: string; electron?: string })
			: undefined;
	if (typeof versions?.chrome === 'string') {
		const match = /^(\d+)(?:\.|$)/.exec(versions.chrome.trim());
		if (match?.[1]) {
			return `chrome-${match[1]}`;
		}
	}
	if (typeof versions?.electron === 'string') {
		const match = /^(\d+)(?:\.|$)/.exec(versions.electron.trim());
		if (match?.[1]) {
			return `electron-${match[1]}`;
		}
	}
	return 'chrome-unknown';
}

/**
 * 로컬 추론 백엔드 설정 값을 'auto' | 'wasm' | 'webgpu'로 정규화합니다.
 */
export function normalizeLocalInferencePreference(value: unknown): LocalInferenceDevicePreference {
	if (value === 'wasm' || value === 'webgpu' || value === 'auto') {
		return value;
	}
	return 'auto';
}

/** WebGPU 런타임 오류 메시지 판별 패턴 */
const WEBGPU_ERROR_PATTERNS: readonly string[] = [
	'webgpu',
	'wgpu',
	'device lost',
	'device is lost',
	'gpubuffer',
	'gpucommand',
	'out of memory',
	'oom',
	'dawn',
	'vkerror',
	'vulkan',
	'mesa',
	'spirv',
	'dxgi',
	'd3d12',
	'direct3d',
	'0x887a',
	'execution provider',
	'ortrun',
	'shader',
];

/**
 * 추론 중 발생한 오류가 WebGPU 디바이스 손실·VRAM 부족 등 GPU 런타임 오류인지 판별합니다.
 * 해당 오류 감지 시 CPU(WASM) 백엔드로 자동 폴백하는 트리거로 사용합니다.
 */
export function isWebGpuRuntimeError(err: unknown): boolean {
	const raw = err instanceof Error ? `${err.name} ${err.message}` : String(err ?? '');
	const msg = raw.toLowerCase();
	if (!msg.trim()) return false;
	return WEBGPU_ERROR_PATTERNS.some((pattern) => msg.includes(pattern));
}

/**
 * WebGPU 초기화·추론 실패 후 동일 Worker 오염(@huggingface/transformers 전역 상태)을 피하기 위해
 * 새 WASM Worker로 재생성 폴백이 필요함을 나타내는 오류입니다.
 */
export class WebGpuFallbackRequiredError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'WebGpuFallbackRequiredError';
	}
}

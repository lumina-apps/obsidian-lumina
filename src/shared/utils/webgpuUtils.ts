/**
 * webgpuUtils.ts
 *
 * WebGPU 가용성 감지 및 런타임 GPU 오류 판별을 위한 순수 유틸리티.
 * embedding.worker.ts(Web Worker)와 메인 스레드 설정 UI 양쪽에서 안전하게 공유할 수 있도록
 * Obsidian/Node/window 의존성 없이 navigator 기반으로 동작합니다.
 */

/** 최소 WebGPU 어댑터 정보 구조 */
interface MinimalGpuAdapterInfo {
	vendor?: string;
	architecture?: string;
	description?: string;
	isFallbackAdapter?: boolean;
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
	requestDevice?: () => Promise<MinimalGpuDevice>;
}

/** 최소 navigator.gpu 진입점 구조 */
interface MinimalNavigatorGpu {
	requestAdapter?: (options?: { powerPreference?: 'low-power' | 'high-performance' }) => Promise<MinimalGpuAdapter | null>;
}

/** 현재 런타임의 WebGPU 지원 및 하드웨어 프로브 결과 */
export interface WebGpuCapability {
	/** 하드웨어 WebGPU 어댑터 및 디바이스 사용 가능 여부 */
	available: boolean;
	/** shader-f16 확장 지원 여부 */
	fp16Supported: boolean;
	/** 감지된 어댑터 표시 이름 */
	adapterLabel?: string;
	/** 미지원 또는 실패 사유 코드/메시지 */
	reason?: string;
}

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
 * 현재 실행 컨텍스트(메인 스레드 또는 Web Worker)에서 하드웨어 WebGPU를
 * 실제로 사용할 수 있는지 비동기로 프로브합니다.
 * 소프트웨어 폴백 어댑터는 CPU(WASM)보다 느릴 수 있으므로 미지원으로 간주합니다.
 */
export async function probeWebGpuCapability(): Promise<WebGpuCapability> {
	const gpu = getNavigatorGpu();
	if (!gpu || typeof gpu.requestAdapter !== 'function') {
		return {
			available: false,
			fp16Supported: false,
			reason: 'navigator-gpu-unavailable',
		};
	}

	let adapter: MinimalGpuAdapter | null = null;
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

	if (typeof adapter.requestDevice === 'function') {
		try {
			const device = await adapter.requestDevice();
			device?.destroy?.();
		} catch (err) {
			return {
				available: false,
				fp16Supported,
				adapterLabel,
				reason: err instanceof Error ? err.message : String(err),
			};
		}
	}

	return {
		available: true,
		fp16Supported,
		adapterLabel,
	};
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

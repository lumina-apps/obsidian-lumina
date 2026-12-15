/**
 * webgpuUtils.test.ts
 *
 * WebGPU 하드웨어 프로브 및 런타임 오류 판별 유틸리티 단위 테스트.
 */

import { describe, it, expect, vi, afterEach } from 'vitest';
import {
	evaluateWebGpuAutoEligibility,
	extractChromiumMajorVersion,
	isWebGpuRuntimeError,
	MIN_APPLE_STORAGE_BUFFER_BYTES,
	MIN_WINDOWS_STORAGE_BUFFER_BYTES,
	normalizeLocalInferencePreference,
	probeWebGpuCapability,
} from './webgpuUtils';

describe('webgpuUtils', () => {
	const originalNavigatorDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator');

	function setMockNavigator(navValue: unknown): void {
		Object.defineProperty(globalThis, 'navigator', {
			value: navValue,
			configurable: true,
			writable: true,
		});
	}

	afterEach(() => {
		if (originalNavigatorDescriptor) {
			Object.defineProperty(globalThis, 'navigator', originalNavigatorDescriptor);
		}
		vi.restoreAllMocks();
	});

	it('navigator.gpu가 없으면 available=false를 반환한다', async () => {
		setMockNavigator({});
		const res = await probeWebGpuCapability();
		expect(res).toEqual({
			available: false,
			fp16Supported: false,
			reason: 'navigator-gpu-unavailable',
		});
	});

	it('requestAdapter가 null을 반환하면 no-adapter로 판정한다', async () => {
		const requestAdapter = vi.fn().mockResolvedValue(null);
		setMockNavigator({ gpu: { requestAdapter } });

		const res = await probeWebGpuCapability();
		expect(requestAdapter).toHaveBeenCalledTimes(2);
		expect(res).toEqual({
			available: false,
			fp16Supported: false,
			reason: 'no-adapter',
		});
	});

	it('소프트웨어 폴백 어댑터(isFallbackAdapter=true)는 제외한다', async () => {
		const requestAdapter = vi.fn().mockResolvedValue({
			isFallbackAdapter: true,
			features: { has: () => true },
		});
		setMockNavigator({ gpu: { requestAdapter } });

		const res = await probeWebGpuCapability();
		expect(res).toEqual({
			available: false,
			fp16Supported: false,
			reason: 'software-fallback',
		});
	});

	it('Chromium 136+의 adapter.info.isFallbackAdapter=true도 소프트웨어 폴백으로 제외한다', async () => {
		const requestAdapter = vi.fn().mockResolvedValue({
			features: { has: () => true },
			info: { isFallbackAdapter: true, description: 'SwiftShader' },
		});
		setMockNavigator({ gpu: { requestAdapter } });

		const res = await probeWebGpuCapability();
		expect(res).toEqual({
			available: false,
			fp16Supported: false,
			reason: 'software-fallback',
		});
	});

	it('정상 어댑터에서 shader-f16 지원 여부, 벤더, 버퍼 한계치와 라벨을 감지하고 디바이스를 정리한다', async () => {
		const destroy = vi.fn();
		const requestDevice = vi.fn().mockResolvedValue({ destroy });
		const requestAdapter = vi.fn().mockResolvedValue({
			isFallbackAdapter: false,
			features: { has: (feat: string) => feat === 'shader-f16' },
			info: { description: 'Apple M3 Max', vendor: 'Apple', architecture: 'common-3' },
			limits: { maxStorageBufferBindingSize: 512 * 1024 * 1024 },
			requestDevice,
		});
		setMockNavigator({ gpu: { requestAdapter } });

		const res = await probeWebGpuCapability();
		expect(res).toEqual({
			available: true,
			fp16Supported: true,
			vendor: 'apple',
			architecture: 'common-3',
			maxStorageBufferBindingSize: 512 * 1024 * 1024,
			adapterLabel: 'Apple M3 Max · common-3 · Apple',
		});
		expect(requestDevice).toHaveBeenCalledTimes(1);
		expect(destroy).toHaveBeenCalledTimes(1);
	});

	it('shader-f16 미지원 정상 어댑터도 fp16Supported=false로 사용 가능 판정한다', async () => {
		const requestAdapter = vi.fn().mockResolvedValue({
			isFallbackAdapter: false,
			features: { has: () => false },
			requestDevice: vi.fn().mockResolvedValue({}),
		});
		setMockNavigator({ gpu: { requestAdapter } });

		const res = await probeWebGpuCapability();
		expect(res).toEqual({
			available: true,
			fp16Supported: false,
			adapterLabel: undefined,
		});
	});

	it('requestDevice가 실패하면 available=false와 실패 사유를 반환한다', async () => {
		const requestAdapter = vi.fn().mockResolvedValue({
			isFallbackAdapter: false,
			features: { has: () => false },
			info: { vendor: 'nvidia' },
			requestDevice: vi.fn().mockRejectedValue(new Error('Device creation failed')),
		});
		setMockNavigator({ gpu: { requestAdapter } });

		const res = await probeWebGpuCapability();
		expect(res).toEqual({
			available: false,
			fp16Supported: false,
			vendor: 'nvidia',
			adapterLabel: 'nvidia',
			reason: 'Device creation failed',
		});
	});

	it('powerPreference="default" 옵션이면 high-performance 인자 없이 기본 어댑터만 요청한다', async () => {
		const requestAdapter = vi.fn().mockResolvedValue({
			isFallbackAdapter: false,
			features: { has: () => true },
			info: { vendor: 'intel' },
			requestDevice: vi.fn().mockResolvedValue({}),
		});
		setMockNavigator({ gpu: { requestAdapter } });

		const res = await probeWebGpuCapability({ powerPreference: 'default' });
		expect(requestAdapter).toHaveBeenCalledTimes(1);
		expect(requestAdapter).toHaveBeenCalledWith();
		expect(res.vendor).toBe('intel');
	});

	it('프로브가 timeoutMs를 초과하면 probe-timeout 사유로 안전 종료한다', async () => {
		vi.useFakeTimers();
		try {
			const requestAdapter = vi.fn().mockReturnValue(new Promise(() => {}));
			setMockNavigator({ gpu: { requestAdapter } });

			const promise = probeWebGpuCapability({ timeoutMs: 500 });
			await vi.advanceTimersByTimeAsync(500);
			const res = await promise;
			expect(res).toEqual({
				available: false,
				fp16Supported: false,
				reason: 'probe-timeout',
			});
		} finally {
			vi.useRealTimers();
		}
	});

	it('evaluateWebGpuAutoEligibility는 Apple Silicon 및 Windows NVIDIA/AMD(fp16+256MiB+)만 허용한다', () => {
		// 1) macOS Apple Silicon (fp16 지원 + 충분한 버퍼) -> 통과
		expect(
			evaluateWebGpuAutoEligibility(
				{
					available: true,
					fp16Supported: true,
					vendor: 'apple',
					maxStorageBufferBindingSize: MIN_APPLE_STORAGE_BUFFER_BYTES,
				},
				'macos',
			),
		).toEqual({ eligible: true, reason: 'apple-silicon' });

		// 2) Windows NVIDIA/AMD (fp16 + 256MiB 이상) -> 통과
		expect(
			evaluateWebGpuAutoEligibility(
				{
					available: true,
					fp16Supported: true,
					vendor: 'nvidia',
					maxStorageBufferBindingSize: MIN_WINDOWS_STORAGE_BUFFER_BYTES,
				},
				'windows',
			),
		).toEqual({ eligible: true, reason: 'windows-discrete-gpu' });
		expect(
			evaluateWebGpuAutoEligibility(
				{
					available: true,
					fp16Supported: true,
					vendor: 'amd',
					maxStorageBufferBindingSize: 512 * 1024 * 1024,
				},
				'windows',
			),
		).toEqual({ eligible: true, reason: 'windows-discrete-gpu' });

		// 3) Windows NVIDIA/AMD 버퍼 크기 부족 또는 누락 -> 제외
		expect(
			evaluateWebGpuAutoEligibility(
				{
					available: true,
					fp16Supported: true,
					vendor: 'nvidia',
					maxStorageBufferBindingSize: MIN_WINDOWS_STORAGE_BUFFER_BYTES - 1,
				},
				'windows',
			),
		).toEqual({ eligible: false, reason: 'insufficient-storage-buffer' });
		expect(
			evaluateWebGpuAutoEligibility(
				{
					available: true,
					fp16Supported: true,
					vendor: 'amd',
				},
				'windows',
			),
		).toEqual({ eligible: false, reason: 'insufficient-storage-buffer' });

		// 4) Intel 내장 그래픽, 빈 vendor, Linux, shader-f16 미지원 -> 제외
		expect(
			evaluateWebGpuAutoEligibility(
				{
					available: true,
					fp16Supported: true,
					vendor: 'intel',
					maxStorageBufferBindingSize: MIN_WINDOWS_STORAGE_BUFFER_BYTES,
				},
				'windows',
			),
		).toEqual({ eligible: false, reason: 'unlisted-vendor' });
		expect(
			evaluateWebGpuAutoEligibility(
				{
					available: true,
					fp16Supported: true,
					maxStorageBufferBindingSize: MIN_WINDOWS_STORAGE_BUFFER_BYTES,
				},
				'windows',
			),
		).toEqual({ eligible: false, reason: 'unlisted-vendor' });
		expect(
			evaluateWebGpuAutoEligibility(
				{
					available: true,
					fp16Supported: true,
					vendor: 'nvidia',
					maxStorageBufferBindingSize: MIN_WINDOWS_STORAGE_BUFFER_BYTES,
				},
				'linux',
			),
		).toEqual({ eligible: false, reason: 'unsupported-os' });
		expect(
			evaluateWebGpuAutoEligibility(
				{
					available: true,
					fp16Supported: false,
					vendor: 'apple',
				},
				'macos',
			),
		).toEqual({ eligible: false, reason: 'missing-fp16' });
	});

	it('extractChromiumMajorVersion과 normalizeLocalInferencePreference가 안전하게 정규화한다', () => {
		expect(extractChromiumMajorVersion('134.0.6998.89')).toBe('chrome-134');
		expect(extractChromiumMajorVersion('Mozilla/5.0 Chrome/134.0.6998.89 Electron/35.0.0')).toBe('chrome-134');
		expect(extractChromiumMajorVersion('UnknownAgent')).toBe('chrome-unknown');

		expect(normalizeLocalInferencePreference('auto')).toBe('auto');
		expect(normalizeLocalInferencePreference('webgpu')).toBe('webgpu');
		expect(normalizeLocalInferencePreference('wasm')).toBe('wasm');
		expect(normalizeLocalInferencePreference('cuda')).toBe('auto');
		expect(normalizeLocalInferencePreference(undefined)).toBe('auto');
	});

	it('isWebGpuRuntimeError는 GPU 관련 오류만 true로 판별한다', () => {
		expect(isWebGpuRuntimeError(new Error('WebGPU device is lost'))).toBe(true);
		expect(isWebGpuRuntimeError(new Error('DXGI_ERROR_DEVICE_REMOVED'))).toBe(true);
		expect(isWebGpuRuntimeError(new Error('D3D12 error 0x887A0005 during ORT run'))).toBe(true);
		expect(isWebGpuRuntimeError(new Error('Failed to load WebGPU execution provider'))).toBe(true);
		expect(isWebGpuRuntimeError(new Error('Vulkan Mesa SPIRV compilation failed'))).toBe(true);
		expect(isWebGpuRuntimeError('GPU out of memory while allocating GPUBuffer')).toBe(true);
		expect(isWebGpuRuntimeError(new Error('Dawn WGSL shader compilation failed'))).toBe(true);

		expect(isWebGpuRuntimeError(new Error('Network timeout fetching tokenizer.json'))).toBe(false);
		expect(isWebGpuRuntimeError('')).toBe(false);
	});
});

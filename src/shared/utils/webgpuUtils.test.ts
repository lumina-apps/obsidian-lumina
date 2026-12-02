/**
 * webgpuUtils.test.ts
 *
 * WebGPU 하드웨어 프로브 및 런타임 오류 판별 유틸리티 단위 테스트.
 */

import { describe, it, expect, vi, afterEach } from 'vitest';
import { isWebGpuRuntimeError, probeWebGpuCapability } from './webgpuUtils';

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

	it('정상 어댑터에서 shader-f16 지원 여부와 라벨을 감지하고 디바이스를 정리한다', async () => {
		const destroy = vi.fn();
		const requestDevice = vi.fn().mockResolvedValue({ destroy });
		const requestAdapter = vi.fn().mockResolvedValue({
			isFallbackAdapter: false,
			features: { has: (feat: string) => feat === 'shader-f16' },
			info: { description: 'Apple M3 Max', vendor: 'apple' },
			requestDevice,
		});
		setMockNavigator({ gpu: { requestAdapter } });

		const res = await probeWebGpuCapability();
		expect(res).toEqual({
			available: true,
			fp16Supported: true,
			adapterLabel: 'Apple M3 Max · apple',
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
			adapterLabel: 'nvidia',
			reason: 'Device creation failed',
		});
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

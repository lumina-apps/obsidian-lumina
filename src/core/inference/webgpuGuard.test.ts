/**
 * webgpuGuard.test.ts
 *
 * 보수적 하드웨어 화이트리스트('auto') 및 기기별 WebGPU 크래시 루프 가드 단위 테스트.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Platform } from 'obsidian';
import * as webgpuUtils from '../../shared/utils/webgpuUtils';
import {
	clearPendingWebGpuGuards,
	getWebGpuGuardEntry,
	markWebGpuHealthy,
	markWebGpuPending,
	markWebGpuTripped,
	resetActivePendingWorkloadsForTest,
	resetWebGpuGuard,
	resolveLocalInferenceDevice,
	rollbackWebGpuPending,
	WEBGPU_GUARD_EPOCH,
	WEBGPU_GUARD_STORAGE_KEY,
	type WebGpuGuardStorageHost,
} from './webgpuGuard';

function createStorageMockApp(): {
	app: WebGpuGuardStorageHost;
	storage: Map<string, unknown>;
} {
	const storage = new Map<string, unknown>();
	const app: WebGpuGuardStorageHost = {
		loadLocalStorage: vi.fn((key: string) => storage.get(key) ?? null),
		saveLocalStorage: vi.fn((key: string, data: unknown) => {
			if (data === null || data === undefined) {
				storage.delete(key);
			} else {
				storage.set(key, JSON.parse(JSON.stringify(data)));
			}
		}),
	};
	return { app, storage };
}

describe('webgpuGuard', () => {
	const origIsMobile = Platform.isMobile;
	const origIsMacOS = Platform.isMacOS;
	const origIsWin = Platform.isWin;
	const origIsLinux = Platform.isLinux;
	const origVersionsDescriptor = Object.getOwnPropertyDescriptor(process, 'versions');
	const origProcessVersions = process.versions;

	function setChromeVersion(chromeVersion: string): void {
		Object.defineProperty(process, 'versions', {
			value: { ...origProcessVersions, chrome: chromeVersion },
			configurable: true,
		});
	}

	beforeEach(() => {
		resetActivePendingWorkloadsForTest();
		(Platform as { isMobile: boolean }).isMobile = false;
		(Platform as { isMacOS: boolean }).isMacOS = false;
		(Platform as { isWin: boolean }).isWin = false;
		(Platform as { isLinux: boolean }).isLinux = false;
		setChromeVersion('134.0.0.0');
	});

	afterEach(() => {
		resetActivePendingWorkloadsForTest();
		(Platform as { isMobile: boolean }).isMobile = origIsMobile;
		(Platform as { isMacOS: boolean }).isMacOS = origIsMacOS;
		(Platform as { isWin: boolean }).isWin = origIsWin;
		(Platform as { isLinux: boolean }).isLinux = origIsLinux;
		if (origVersionsDescriptor) {
			Object.defineProperty(process, 'versions', origVersionsDescriptor);
		}
		vi.restoreAllMocks();
	});

	it('auto 모드에서 macOS Apple Silicon과 Windows NVIDIA/AMD만 WebGPU를 활성화하고 Intel/Linux는 건너뛴다', async () => {
		const { app } = createStorageMockApp();

		// 1) macOS Apple Silicon -> WebGPU
		(Platform as { isMacOS: boolean }).isMacOS = true;
		const probeSpy = vi.spyOn(webgpuUtils, 'probeWebGpuCapability').mockResolvedValue({
			available: true,
			fp16Supported: true,
			vendor: 'apple',
			architecture: 'common-3',
			adapterLabel: 'Apple M3 Pro',
			maxStorageBufferBindingSize: 256 * 1024 * 1024,
		});

		const macRes = await resolveLocalInferenceDevice(app, 'auto', 'embedding');
		expect(macRes.device).toBe('webgpu');
		expect(macRes.source).toBe('auto-whitelisted');
		expect(probeSpy).toHaveBeenCalledWith({ powerPreference: 'default' });

		// 2) Windows NVIDIA (256 MiB+) -> WebGPU
		(Platform as { isMacOS: boolean }).isMacOS = false;
		(Platform as { isWin: boolean }).isWin = true;
		probeSpy.mockResolvedValue({
			available: true,
			fp16Supported: true,
			vendor: 'nvidia',
			adapterLabel: 'NVIDIA GeForce RTX 4070',
			maxStorageBufferBindingSize: 512 * 1024 * 1024,
		});
		const winNvidiaRes = await resolveLocalInferenceDevice(app, 'auto', 'embedding');
		expect(winNvidiaRes.device).toBe('webgpu');
		expect(winNvidiaRes.source).toBe('auto-whitelisted');

		// 3) Windows Intel 내장 GPU -> WASM 유지
		probeSpy.mockResolvedValue({
			available: true,
			fp16Supported: true,
			vendor: 'intel',
			adapterLabel: 'Intel Iris Xe',
			maxStorageBufferBindingSize: 512 * 1024 * 1024,
		});
		const winIntelRes = await resolveLocalInferenceDevice(app, 'auto', 'embedding');
		expect(winIntelRes.device).toBe('wasm');
		expect(winIntelRes.source).toBe('auto-skipped');

		// 4) Linux -> 프로브 호출 없이 즉시 WASM
		(Platform as { isWin: boolean }).isWin = false;
		(Platform as { isLinux: boolean }).isLinux = true;
		const callsBeforeLinux = probeSpy.mock.calls.length;
		const linuxRes = await resolveLocalInferenceDevice(app, 'auto', 'embedding');
		expect(linuxRes.device).toBe('wasm');
		expect(linuxRes.source).toBe('auto-skipped');
		expect(linuxRes.reason).toBe('unsupported-os');
		expect(probeSpy).toHaveBeenCalledTimes(callsBeforeLinux);
	});

	it('pending 마커가 남은 채 새 세션이 시작되면(하드 크래시) tripped로 승격하고 WebGPU를 차단한다', async () => {
		const { app } = createStorageMockApp();
		(Platform as { isMacOS: boolean }).isMacOS = true;
		const probeSpy = vi.spyOn(webgpuUtils, 'probeWebGpuCapability').mockResolvedValue({
			available: true,
			fp16Supported: true,
			vendor: 'apple',
			adapterLabel: 'Apple M2',
		});

		const first = await resolveLocalInferenceDevice(app, 'auto', 'embedding');
		expect(first.device).toBe('webgpu');
		expect(first.fingerprint).toBeDefined();

		// 워커 초기화 직전 pending 저장 후, healthy 전환 없이 프로세스 크래시 시뮬레이션
		expect(markWebGpuPending(app, 'embedding', first.fingerprint!)).toBe(true);
		expect(getWebGpuGuardEntry(app, 'embedding')?.status).toBe('pending');

		resetActivePendingWorkloadsForTest();
		const callsBeforeCrashCheck = probeSpy.mock.calls.length;

		// 다음 실행: GPU 프로브 없이 즉시 crash-guard로 차단 + tripped 기록
		const afterCrash = await resolveLocalInferenceDevice(app, 'auto', 'embedding');
		expect(afterCrash.device).toBe('wasm');
		expect(afterCrash.source).toBe('crash-guard');
		expect(getWebGpuGuardEntry(app, 'embedding')?.status).toBe('tripped');
		expect(probeSpy).toHaveBeenCalledTimes(callsBeforeCrashCheck);

		// 수동 'webgpu' 강제 설정도 크래시 마커가 있으면 크래시 루프로부터 보호됨
		const forcedAfterCrash = await resolveLocalInferenceDevice(app, 'webgpu', 'embedding');
		expect(forcedAfterCrash.device).toBe('wasm');
		expect(forcedAfterCrash.source).toBe('crash-guard');

		// 반면 whisper 워크로드는 독립적이므로 영향 받지 않음
		const whisperRes = await resolveLocalInferenceDevice(app, 'auto', 'whisper');
		expect(whisperRes.device).toBe('webgpu');
	});

	it('healthy 확정 후에는 재실행 시 markWebGpuPending이 워밍업을 생략하고, 정상 종료 롤백은 오탐 강등을 막는다', async () => {
		const { app, storage } = createStorageMockApp();
		(Platform as { isMacOS: boolean }).isMacOS = true;
		vi.spyOn(webgpuUtils, 'probeWebGpuCapability').mockResolvedValue({
			available: true,
			fp16Supported: true,
			vendor: 'apple',
			adapterLabel: 'Apple M3',
		});

		const resolved = await resolveLocalInferenceDevice(app, 'auto', 'embedding');
		const fp = resolved.fingerprint!;

		// pending -> 정상 종료(onunload / clearPendingWebGpuGuards) 시 pending 제거
		expect(markWebGpuPending(app, 'embedding', fp)).toBe(true);
		clearPendingWebGpuGuards(app);
		expect(getWebGpuGuardEntry(app, 'embedding')).toBeUndefined();
		expect(storage.has(WEBGPU_GUARD_STORAGE_KEY)).toBe(false);

		// pending -> healthy 확정 후 재시작해도 healthy 유지 및 needsWarmup=false
		expect(markWebGpuPending(app, 'embedding', fp)).toBe(true);
		markWebGpuHealthy(app, 'embedding', fp);
		resetActivePendingWorkloadsForTest();

		const nextRun = await resolveLocalInferenceDevice(app, 'auto', 'embedding');
		expect(nextRun.device).toBe('webgpu');
		expect(nextRun.alreadyHealthy).toBe(true);
		expect(markWebGpuPending(app, 'embedding', fp)).toBe(false);

		// healthy가 확정된 워크로드에는 rollbackWebGpuPending이 영향을 주지 않음
		rollbackWebGpuPending(app, 'embedding');
		expect(getWebGpuGuardEntry(app, 'embedding')?.status).toBe('healthy');
	});

	it('Chromium 메이저 버전 업그레이드 또는 resetWebGpuGuard 호출 시 tripped 상태가 재평가된다', async () => {
		const { app } = createStorageMockApp();
		(Platform as { isMacOS: boolean }).isMacOS = true;
		vi.spyOn(webgpuUtils, 'probeWebGpuCapability').mockResolvedValue({
			available: true,
			fp16Supported: true,
			vendor: 'apple',
			adapterLabel: 'Apple M3',
		});

		const oldFp = `${WEBGPU_GUARD_EPOCH}|chrome-134|apple||Apple M3`;
		markWebGpuTripped(app, 'embedding', oldFp, 'oom');

		const blocked = await resolveLocalInferenceDevice(app, 'auto', 'embedding');
		expect(blocked.device).toBe('wasm');
		expect(blocked.source).toBe('crash-guard');

		// 1) 설정 UI 다시 시도(resetWebGpuGuard) -> 즉시 재시도 허용
		resetWebGpuGuard(app, 'embedding');
		const retried = await resolveLocalInferenceDevice(app, 'auto', 'embedding');
		expect(retried.device).toBe('webgpu');

		// 2) 다시 tripped 후 Chromium 메이저 버전 업그레이드 -> 새 환경에서 재평가
		markWebGpuTripped(app, 'embedding', oldFp, 'oom');
		setChromeVersion('136.0.0.0');
		const afterUpgrade = await resolveLocalInferenceDevice(app, 'auto', 'embedding');
		expect(afterUpgrade.device).toBe('webgpu');
		expect(afterUpgrade.source).toBe('auto-whitelisted');
	});
});

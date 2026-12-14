/**
 * webgpuGuard.ts
 *
 * 보수적 하드웨어 화이트리스트('auto') 판별 및 기기별 WebGPU 크래시 루프 가드(Crash-loop Guard).
 * - 크래시 마커는 Obsidian의 기기별 로컬 스토리지(app.loadLocalStorage / app.saveLocalStorage)에 저장해
 *   Obsidian Sync 등을 통해 다른 기기로 전파되지 않도록 격리합니다.
 * - 워크로드('embedding' | 'whisper')별로 상태를 분리해 한쪽의 OOM/드라이버 오류가 다른 쪽을 차단하지 않습니다.
 */

import { Platform, type App } from 'obsidian';
import type {
	LocalInferenceDevice,
	LocalInferenceDevicePreference,
	LocalInferenceWorkload,
} from '../../shared/types/settings.types';
import {
	evaluateWebGpuAutoEligibility,
	extractChromiumMajorVersion,
	normalizeLocalInferencePreference,
	probeWebGpuCapability,
	type WebGpuAutoPolicyReason,
	type WebGpuCapability,
	type WebGpuPlatformOs,
} from '../../shared/utils/webgpuUtils';

/** 기기별 WebGPU 크래시 가드 상태를 저장하는 Obsidian 로컬 스토리지 키 */
export const WEBGPU_GUARD_STORAGE_KEY = 'lumina-webgpu-guard-v1';

/**
 * transformers.js / ONNX Runtime / 워커 번들 변경 시 크래시 강등을 재평가하기 위한 세대(Epoch) 번호.
 * UI 패치 수준 업데이트에서는 유지하고, 추론 런타임 변경 시에만 수동 증가합니다.
 */
export const WEBGPU_GUARD_EPOCH = 1;

/** 기기별 로컬 스토리지 접근 인터페이스 */
export interface WebGpuGuardStorageHost {
	loadLocalStorage?: (key: string) => unknown;
	saveLocalStorage?: (key: string, data: unknown) => void;
}

export type WebGpuGuardStorageTarget = App | WebGpuGuardStorageHost | null | undefined;

/** 크래시 루프 가드 상태 */
export type WebGpuGuardStatus = 'pending' | 'healthy' | 'tripped';

/** 워크로드별 크래시 가드 저장 레코드 */
export interface WebGpuGuardEntry {
	status: WebGpuGuardStatus;
	fingerprint: string;
	updatedAt: number;
	reason?: string;
}

/** 로컬 스토리지에 영속화되는 워크로드별 가드 맵 */
export type WebGpuGuardStore = Partial<Record<LocalInferenceWorkload, WebGpuGuardEntry>>;

/** 최종 실행 장치 판별 출처 */
export type WebGpuResolutionSource =
	| 'mobile'
	| 'forced-wasm'
	| 'forced-webgpu'
	| 'crash-guard'
	| 'auto-whitelisted'
	| 'auto-skipped';

/** 로컬 추론 장치 판별 결과 */
export interface ResolvedLocalInferenceDevice {
	device: LocalInferenceDevice;
	source: WebGpuResolutionSource;
	reason?: WebGpuAutoPolicyReason | 'previous-crash' | string;
	capability?: WebGpuCapability;
	fingerprint?: string;
	alreadyHealthy?: boolean;
}

export interface ResolveLocalInferenceOptions {
	/** UI 상태 표시용 조회 여부 (true면 pending→tripped 승격 등 상태 변경을 수행하지 않음) */
	dryRun?: boolean;
}

/** 현재 프로세스(세션)에서 WebGPU 초기화/추론을 진행 중인 워크로드 집합 */
const activePendingWorkloads = new Set<LocalInferenceWorkload>();

/**
 * 테스트에서 프로세스 재시작(크래시 직후 상태)을 시뮬레이션하기 위해 세션 내 pending 추적을 초기화합니다.
 */
export function resetActivePendingWorkloadsForTest(): void {
	activePendingWorkloads.clear();
}

function asStorageHost(app: WebGpuGuardStorageTarget): WebGpuGuardStorageHost | null {
	if (!app || typeof app !== 'object') return null;
	return app as unknown as WebGpuGuardStorageHost;
}

function isValidGuardEntry(raw: unknown): raw is WebGpuGuardEntry {
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
	const rec = raw as Record<string, unknown>;
	const validStatus =
		rec.status === 'pending' || rec.status === 'healthy' || rec.status === 'tripped';
	return (
		validStatus &&
		typeof rec.fingerprint === 'string' &&
		rec.fingerprint.length > 0 &&
		typeof rec.updatedAt === 'number'
	);
}

function readGuardStore(app: WebGpuGuardStorageTarget): WebGpuGuardStore {
	const host = asStorageHost(app);
	if (!host || typeof host.loadLocalStorage !== 'function') {
		return {};
	}
	try {
		const raw = host.loadLocalStorage(WEBGPU_GUARD_STORAGE_KEY);
		let parsed: unknown = raw;
		if (typeof raw === 'string') {
			try {
				parsed = JSON.parse(raw);
			} catch {
				return {};
			}
		}
		if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
			return {};
		}
		const rec = parsed as Record<string, unknown>;
		const store: WebGpuGuardStore = {};
		if (isValidGuardEntry(rec.embedding)) {
			store.embedding = rec.embedding;
		}
		if (isValidGuardEntry(rec.whisper)) {
			store.whisper = rec.whisper;
		}
		return store;
	} catch {
		return {};
	}
}

function writeGuardStore(app: WebGpuGuardStorageTarget, store: WebGpuGuardStore): void {
	const host = asStorageHost(app);
	if (!host || typeof host.saveLocalStorage !== 'function') {
		return;
	}
	try {
		const hasEntries = Boolean(store.embedding || store.whisper);
		host.saveLocalStorage(WEBGPU_GUARD_STORAGE_KEY, hasEntries ? store : null);
	} catch {
		// 로컬 스토리지 접근 불가 환경 무시
	}
}

/**
 * 현재 플랫폼 OS를 화이트리스트 평가용 구분자로 반환합니다.
 */
export function getCurrentPlatformOs(): WebGpuPlatformOs {
	if (Platform.isMacOS) return 'macos';
	if (Platform.isWin) return 'windows';
	if (Platform.isLinux) return 'linux';
	return 'other';
}

/**
 * 지정 워크로드의 현재 크래시 가드 엔트리를 조회합니다.
 */
export function getWebGpuGuardEntry(
	app: WebGpuGuardStorageTarget,
	workload: LocalInferenceWorkload,
): WebGpuGuardEntry | undefined {
	return readGuardStore(app)[workload];
}

/**
 * WebGPU 워커 초기화 직전에 상태를 'pending'으로 기록합니다.
 * 동일 지문으로 이미 'healthy'가 확정되어 있으면 덮어쓰지 않고 false(워밍업 불필요)를 반환합니다.
 */
export function markWebGpuPending(
	app: WebGpuGuardStorageTarget,
	workload: LocalInferenceWorkload,
	fingerprint: string,
): boolean {
	const store = readGuardStore(app);
	const existing = store[workload];
	if (existing && existing.status === 'healthy' && existing.fingerprint === fingerprint) {
		return false;
	}

	store[workload] = {
		status: 'pending',
		fingerprint,
		updatedAt: Date.now(),
	};
	writeGuardStore(app, store);
	activePendingWorkloads.add(workload);
	return true;
}

/**
 * 첫 추론(또는 워밍업 추론) 성공 시 상태를 'healthy'로 확정합니다.
 */
export function markWebGpuHealthy(
	app: WebGpuGuardStorageTarget,
	workload: LocalInferenceWorkload,
	fingerprint: string,
): void {
	const store = readGuardStore(app);
	store[workload] = {
		status: 'healthy',
		fingerprint,
		updatedAt: Date.now(),
	};
	writeGuardStore(app, store);
	activePendingWorkloads.delete(workload);
}

/**
 * 하드 크래시 감지 또는 GPU 런타임/초기화 오류 시 상태를 'tripped'(강등)로 영구 기록합니다.
 */
export function markWebGpuTripped(
	app: WebGpuGuardStorageTarget,
	workload: LocalInferenceWorkload,
	fingerprint: string,
	reason: string,
): void {
	const store = readGuardStore(app);
	store[workload] = {
		status: 'tripped',
		fingerprint,
		updatedAt: Date.now(),
		reason,
	};
	writeGuardStore(app, store);
	activePendingWorkloads.delete(workload);
}

/**
 * 현재 세션에서 'pending' 상태로 진행 중이던 워크로드가 정상 종료(onunload)되거나
 * 네트워크/사용자 취소 등 비-GPU 오류로 중단된 경우 오탐 강등을 막기 위해 pending 마커를 롤백합니다.
 * 이미 'healthy' 또는 'tripped'로 확정된 엔트리는 건드리지 않습니다.
 */
export function rollbackWebGpuPending(
	app: WebGpuGuardStorageTarget,
	workload: LocalInferenceWorkload,
): void {
	if (!activePendingWorkloads.has(workload)) {
		return;
	}
	activePendingWorkloads.delete(workload);
	const store = readGuardStore(app);
	if (store[workload]?.status === 'pending') {
		delete store[workload];
		writeGuardStore(app, store);
	}
}

/**
 * 플러그인 정상 언로드(onunload) 시 현재 세션의 모든 미확정 pending 마커를 롤백합니다.
 */
export function clearPendingWebGpuGuards(app: WebGpuGuardStorageTarget): void {
	for (const workload of Array.from(activePendingWorkloads)) {
		rollbackWebGpuPending(app, workload);
	}
}

/**
 * 사용자가 설정 UI에서 '다시 시도'하거나 'GPU (WebGPU)'를 명시적으로 다시 선택할 때
 * 해당 워크로드의 크래시 가드 상태를 초기화합니다.
 */
export function resetWebGpuGuard(
	app: WebGpuGuardStorageTarget,
	workload: LocalInferenceWorkload,
): void {
	activePendingWorkloads.delete(workload);
	const store = readGuardStore(app);
	if (store[workload]) {
		delete store[workload];
		writeGuardStore(app, store);
	}
}

/**
 * 사용자 설정('auto' | 'webgpu' | 'wasm'), 크래시 루프 가드, 보수적 하드웨어 화이트리스트를
 * 종합해 실제 워커가 사용할 실행 백엔드('webgpu' | 'wasm')를 결정합니다.
 */
export async function resolveLocalInferenceDevice(
	app: WebGpuGuardStorageTarget,
	preference: LocalInferenceDevicePreference | undefined,
	workload: LocalInferenceWorkload,
	options?: ResolveLocalInferenceOptions,
): Promise<ResolvedLocalInferenceDevice> {
	if (Platform.isMobile) {
		return { device: 'wasm', source: 'mobile' };
	}

	const pref = normalizeLocalInferencePreference(preference);
	if (pref === 'wasm') {
		return { device: 'wasm', source: 'forced-wasm' };
	}

	const envPrefix = `${WEBGPU_GUARD_EPOCH}|${extractChromiumMajorVersion()}`;
	const entry = getWebGpuGuardEntry(app, workload);

	// 1. 크래시 마커 사전 체크 ('auto' 및 수동 'webgpu' 강제 모두 크래시 루프로부터 보호)
	if (entry && entry.fingerprint.startsWith(`${envPrefix}|`)) {
		if (entry.status === 'pending' && !activePendingWorkloads.has(workload)) {
			// 직전 세션이 onunload() 없이 비정상 종료됨 → GPU 프로브 없이 즉시 영구 강등
			if (!options?.dryRun) {
				markWebGpuTripped(app, workload, entry.fingerprint, 'previous-crash');
			}
			return {
				device: 'wasm',
				source: 'crash-guard',
				reason: 'previous-crash',
			};
		}
		if (entry.status === 'tripped') {
			return {
				device: 'wasm',
				source: 'crash-guard',
				reason: entry.reason ?? 'previous-crash',
			};
		}
	}

	// 2. 사용자가 명시적으로 'webgpu'를 선택한 경우
	if (pref === 'webgpu') {
		const fingerprint = `${envPrefix}|forced`;
		const alreadyHealthy =
			entry?.status === 'healthy' && entry.fingerprint === fingerprint;
		if (options?.dryRun) {
			const capability = await probeWebGpuCapability({ powerPreference: 'high-performance' });
			return {
				device: 'webgpu',
				source: 'forced-webgpu',
				capability,
				fingerprint,
				alreadyHealthy,
			};
		}
		return {
			device: 'webgpu',
			source: 'forced-webgpu',
			fingerprint,
			alreadyHealthy,
		};
	}

	// 3. 'auto' 모드: 보수적 OS 사전 필터 + 기본 어댑터(dGPU 웨이크업 방지) 프로브
	const os = getCurrentPlatformOs();
	if (os !== 'macos' && os !== 'windows') {
		return {
			device: 'wasm',
			source: 'auto-skipped',
			reason: 'unsupported-os',
		};
	}

	const capability = await probeWebGpuCapability({ powerPreference: 'default' });
	const decision = evaluateWebGpuAutoEligibility(capability, os);
	if (!decision.eligible) {
		return {
			device: 'wasm',
			source: 'auto-skipped',
			reason: decision.reason,
			capability,
		};
	}

	const adapterSig = `${capability.vendor ?? 'unknown'}|${capability.architecture ?? ''}|${capability.adapterLabel ?? ''}`;
	const fingerprint = `${envPrefix}|${adapterSig}`;
	const alreadyHealthy =
		entry?.status === 'healthy' && entry.fingerprint === fingerprint;

	return {
		device: 'webgpu',
		source: 'auto-whitelisted',
		reason: decision.reason,
		capability,
		fingerprint,
		alreadyHealthy,
	};
}

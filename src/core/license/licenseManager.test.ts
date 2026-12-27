import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { App, Platform } from 'obsidian';
import { get } from 'svelte/store';
import {
	canUseProFeature,
	entitlementStore,
	isProActive,
	resetEntitlementState,
} from '../store/entitlementStore';
import {
	LICENSE_SECRET_KEY,
	LICENSE_STORAGE_KEY,
	OFFLINE_GRACE_MS,
	POLAR_PROD_CONFIG,
	REVALIDATE_COOLDOWN_MS,
	getPolarConfig,
	type PolarLicenseConfig,
} from './polarConfig';
import { PolarLicenseClient } from './polarLicenseClient';
import { LicenseManager, formatDeviceLabel, maskLicenseKey } from './licenseManager';
import { t } from '../../shared/locales/helpers';

const TEST_CONFIG: PolarLicenseConfig = {
	apiBaseUrl: 'https://sandbox-api.polar.sh',
	organizationId: 'org-test',
	checkoutUrl: 'https://sandbox.polar.sh/buy',
	portalUrl: 'https://sandbox.polar.sh/portal',
	isSandbox: true,
};

function createTestHarness(options?: {
	secretMap?: Map<string, string>;
	localMap?: Map<string, unknown>;
}) {
	const secretMap = options?.secretMap ?? new Map<string, string>();
	const localMap = options?.localMap ?? new Map<string, unknown>();

	const mockApp = new App() as App & {
		loadLocalStorage: (k: string) => unknown;
		saveLocalStorage: (k: string, v: unknown) => void;
	};

	mockApp.secretStorage = {
		getSecret: vi.fn((k: string) => secretMap.get(k) ?? null),
		setSecret: vi.fn((k: string, v: string) => {
			secretMap.set(k, v);
		}),
		listSecrets: vi.fn(() => Array.from(secretMap.keys())),
	} as unknown as App['secretStorage'];
	mockApp.loadLocalStorage = vi.fn((k: string) => localMap.get(k) ?? null);
	mockApp.saveLocalStorage = vi.fn((k: string, v: unknown) => {
		if (v === null) localMap.delete(k);
		else localMap.set(k, v);
	});

	const client = new PolarLicenseClient(() => TEST_CONFIG);
	const manager = new LicenseManager(mockApp, client, () => TEST_CONFIG);

	return { mockApp, secretMap, localMap, client, manager };
}

function createMemoryStorage(): Storage {
	const store = new Map<string, string>();
	return {
		get length() {
			return store.size;
		},
		clear() {
			store.clear();
		},
		getItem(key: string) {
			return store.has(key) ? (store.get(key) ?? null) : null;
		},
		key(index: number) {
			return Array.from(store.keys())[index] ?? null;
		},
		removeItem(key: string) {
			store.delete(key);
		},
		setItem(key: string, value: string) {
			store.set(key, String(value));
		},
	};
}

describe('LicenseManager', () => {
	let origLocalStorageDescriptor: PropertyDescriptor | undefined;

	beforeEach(() => {
		resetEntitlementState();
		origLocalStorageDescriptor = Object.getOwnPropertyDescriptor(window, 'localStorage');
		if (!window.localStorage) {
			// Node 26 + jsdom 환경에서 --localstorage-file 미지정 시 undefined가 되므로 인메모리 Storage 목 사용
			Object.defineProperty(window, 'localStorage', {
				configurable: true,
				value: createMemoryStorage(),
			});
		}
		window.localStorage.removeItem(LICENSE_STORAGE_KEY);
	});

	afterEach(() => {
		resetEntitlementState();
		if (window.localStorage) {
			window.localStorage.removeItem(LICENSE_STORAGE_KEY);
		}
		if (origLocalStorageDescriptor) {
			Object.defineProperty(window, 'localStorage', origLocalStorageDescriptor);
		} else {
			Reflect.deleteProperty(window, 'localStorage');
		}
		vi.restoreAllMocks();
	});

	it('maskLicenseKey는 키 길이에 따라 안전하게 마스킹한다', () => {
		expect(maskLicenseKey('')).toBe('');
		expect(maskLicenseKey('SHORT')).toBe('••••');
		expect(maskLicenseKey('LUMI-1234-5678-ABCD')).toBe('LUMI••••ABCD');
	});

	it('formatDeviceLabel은 데스크톱 PC명(.local 제거) 및 모바일 폼팩터(Phone/Tablet)에 맞춰 기기 라벨을 생성한다', () => {
		const origPlatform = {
			isMobile: Platform.isMobile,
			isPhone: Platform.isPhone,
			isTablet: Platform.isTablet,
			isMacOS: Platform.isMacOS,
			isIosApp: Platform.isIosApp,
		};

		try {
			Object.assign(Platform, { isMobile: false, isPhone: false, isTablet: false, isMacOS: true, isIosApp: false });
			expect(formatDeviceLabel('abcdef123456', 'Haeins-MacBook-Pro.local')).toBe('Haeins-MacBook-Pro (macOS)');
			expect(formatDeviceLabel('abcdef123456', '')).toBe('Obsidian Desktop (macOS) · abcdef');

			Object.assign(Platform, { isMobile: true, isPhone: true, isTablet: false, isMacOS: false, isIosApp: true });
			expect(formatDeviceLabel('1234567890')).toBe('Obsidian Phone (iOS) · 123456');

			Object.assign(Platform, { isMobile: true, isPhone: false, isTablet: true, isMacOS: false, isIosApp: true });
			expect(formatDeviceLabel('9876543210')).toBe('Obsidian Tablet (iOS) · 987654');
		} finally {
			Object.assign(Platform, origPlatform);
		}
	});

	it('activate 성공 시 SecretStorage와 localStorage에 분리 저장하고 모든 Pro 기능을 활성화한다', async () => {
		const { secretMap, localMap, client, manager } = createTestHarness();
		const activateSpy = vi.spyOn(client, 'activate').mockResolvedValueOnce({
			ok: true,
			data: {
				activationId: 'act-1',
				status: 'granted',
				expiresAt: null,
				activationsCount: 1,
				limitActivations: 3,
			},
		});

		const res = await manager.activate('  LUMI-1234-5678-9999  ');
		expect(res).toEqual({ ok: true });
		expect(activateSpy).toHaveBeenCalledTimes(1);
		expect(secretMap.get(LICENSE_SECRET_KEY)).toBe('LUMI-1234-5678-9999');
		const rawDeviceCache = window.localStorage.getItem(LICENSE_STORAGE_KEY);
		expect(rawDeviceCache).not.toBeNull();
		expect(JSON.parse(rawDeviceCache!)).toMatchObject({
			activationId: 'act-1',
			status: 'active',
			activationsCount: 1,
			limitActivations: 3,
		});
		expect(localMap.has(LICENSE_STORAGE_KEY)).toBe(false);
		expect(get(isProActive)).toBe(true);
		expect(canUseProFeature('split-chat')).toBe(true);
		expect(canUseProFeature('batch-studio')).toBe(true);
		expect(canUseProFeature('voice-note')).toBe(true);
		expect(get(entitlementStore).maskedKey).toBe('LUMI••••9999');

		manager.destroy();
	});

	it('hydrateFromCache는 30일 오프라인 유예 이내에는 Pro를 즉시 복원하고 30일 초과 또는 미래 시계 조작은 차단한다', async () => {
		const { client, manager } = createTestHarness();
		vi.spyOn(client, 'activate').mockResolvedValueOnce({
			ok: true,
			data: {
				activationId: 'act-1',
				status: 'granted',
				expiresAt: null,
				activationsCount: 1,
				limitActivations: 5,
			},
		});

		const t0 = 1_700_000_000_000;
		vi.spyOn(Date, 'now').mockReturnValue(t0);
		await manager.activate('LUMI-OFFLINE-TEST-KEY');

		// 1) 29일 경과: 오프라인 캐시 즉시 Pro 활성
		resetEntitlementState();
		manager.hydrateFromCache(t0 + OFFLINE_GRACE_MS - 60_000);
		expect(get(isProActive)).toBe(true);
		expect(get(entitlementStore).graceDaysRemaining).toBe(1);

		// 2) 30일 초과: 만료 상태로 전환 (오프라인 유예 만료 코드는 network_error)
		resetEntitlementState();
		manager.hydrateFromCache(t0 + OFFLINE_GRACE_MS + 60_000);
		expect(get(isProActive)).toBe(false);
		expect(get(entitlementStore).status).toBe('expired');
		expect(get(entitlementStore).lastErrorCode).toBe('network_error');

		// 3) 미래 시계 조작 방어: verifiedAt이 현재보다 1시간 미래면 inactive
		resetEntitlementState();
		manager.hydrateFromCache(t0 - 60 * 60 * 1000);
		expect(get(isProActive)).toBe(false);
		expect(get(entitlementStore).status).toBe('inactive');

		manager.destroy();
	});

	it('revalidate 중 네트워크 오류 시 30일 이내면 Pro를 유지하고 오프라인 유예 배지 상태를 설정한다', async () => {
		const { client, manager } = createTestHarness();
		const t0 = 1_700_000_000_000;
		const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(t0);

		vi.spyOn(client, 'activate').mockResolvedValueOnce({
			ok: true,
			data: {
				activationId: 'act-1',
				status: 'granted',
				expiresAt: null,
				activationsCount: 1,
				limitActivations: 3,
			},
		});
		await manager.activate('LUMI-GRACE-KEY-1234');

		// 10일 후 네트워크 장애
		nowSpy.mockReturnValue(t0 + 10 * 24 * 60 * 60 * 1000);
		vi.spyOn(client, 'validate').mockResolvedValueOnce({
			ok: false,
			code: 'network_error',
			detail: 'Offline',
		});

		const res = await manager.revalidate();
		expect(res.ok).toBe(false);
		expect(res.code).toBe('network_error');
		expect(get(isProActive)).toBe(true);
		expect(get(entitlementStore).isOfflineGrace).toBe(true);
		expect(get(entitlementStore).graceDaysRemaining).toBe(20);

		// 반면 서버가 revoked_or_expired를 명확히 응답하면 즉시 비활성화
		vi.spyOn(client, 'validate').mockResolvedValueOnce({
			ok: false,
			code: 'revoked_or_expired',
			detail: 'Revoked',
		});
		const revokedRes = await manager.revalidate();
		expect(revokedRes.ok).toBe(false);
		expect(get(isProActive)).toBe(false);
		expect(get(entitlementStore).status).toBe('expired');
		expect(get(entitlementStore).lastErrorCode).toBe('revoked_or_expired');

		manager.destroy();
	});

	it('startBackgroundValidation은 24시간 쿨다운 미만에서는 호출하지 않고 24시간 경과 및 online 이벤트 시 재검증한다', async () => {
		const { client, manager } = createTestHarness();
		const t0 = 1_700_000_000_000;
		const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(t0);

		vi.spyOn(client, 'activate').mockResolvedValueOnce({
			ok: true,
			data: {
				activationId: 'act-bg',
				status: 'granted',
				expiresAt: null,
				activationsCount: 1,
				limitActivations: 3,
			},
		});
		await manager.activate('LUMI-BG-KEY-9999');

		const validateSpy = vi.spyOn(client, 'validate').mockResolvedValue({
			ok: true,
			data: {
				activationId: 'act-bg',
				status: 'granted',
				expiresAt: null,
				activationsCount: 1,
				limitActivations: 3,
			},
		});

		// 1시간 경과: 쿨다운 내이므로 호출 안 됨
		nowSpy.mockReturnValue(t0 + 60 * 60 * 1000);
		manager.startBackgroundValidation();
		await new Promise((r) => setTimeout(r, 0));
		expect(validateSpy).not.toHaveBeenCalled();

		// 24시간 경과 + online 이벤트: 재검증 호출
		nowSpy.mockReturnValue(t0 + REVALIDATE_COOLDOWN_MS + 1000);
		window.dispatchEvent(new Event('online'));
		await new Promise((r) => setTimeout(r, 0));
		expect(validateSpy).toHaveBeenCalledTimes(1);

		// destroy 이후에는 online 이벤트에 반응하지 않음
		manager.destroy();
		nowSpy.mockReturnValue(t0 + REVALIDATE_COOLDOWN_MS * 3);
		window.dispatchEvent(new Event('online'));
		await new Promise((r) => setTimeout(r, 0));
		expect(validateSpy).toHaveBeenCalledTimes(1);
	});

	it('deactivate는 서버 해제 성공 시 키·캐시를 삭제하고, 실패 시 forceLocalOnError로 로컬 강제 해제를 지원한다', async () => {
		const { secretMap, localMap, client, manager } = createTestHarness();
		vi.spyOn(client, 'activate').mockResolvedValueOnce({
			ok: true,
			data: {
				activationId: 'act-del',
				status: 'granted',
				expiresAt: null,
				activationsCount: 1,
				limitActivations: 3,
			},
		});
		await manager.activate('LUMI-DEACT-KEY-1234');

		// 1) 서버 해제 실패 시 로컬 키 유지
		vi.spyOn(client, 'deactivate').mockResolvedValueOnce({
			ok: false,
			code: 'network_error',
		});
		const failedDeact = await manager.deactivate();
		expect(failedDeact.ok).toBe(false);
		expect(secretMap.get(LICENSE_SECRET_KEY)).toBe('LUMI-DEACT-KEY-1234');
		expect(get(isProActive)).toBe(true);

		// 2) forceLocalOnError=true면 로컬 강제 해제
		vi.spyOn(client, 'deactivate').mockResolvedValueOnce({
			ok: false,
			code: 'network_error',
		});
		const forcedDeact = await manager.deactivate({ forceLocalOnError: true });
		expect(forcedDeact.ok).toBe(true);
		expect(secretMap.get(LICENSE_SECRET_KEY)).toBe('');
		expect(window.localStorage.getItem(LICENSE_STORAGE_KEY)).toBeNull();
		expect(localMap.has(LICENSE_STORAGE_KEY)).toBe(false);
		expect(get(isProActive)).toBe(false);

		manager.destroy();
	});

	it('SecretStorage가 비어 있으면 서버 활성화 호출 없이 storage_error를 반환한다', async () => {
		const { mockApp, client, manager } = createTestHarness();
		(mockApp as { secretStorage?: App['secretStorage'] }).secretStorage = undefined;
		const activateSpy = vi.spyOn(client, 'activate');

		const res = await manager.activate('LUMI-NO-KEYRING-1234');
		expect(res.ok).toBe(false);
		expect(res.code).toBe('storage_error');
		expect(activateSpy).not.toHaveBeenCalled();
		expect(get(isProActive)).toBe(false);

		manager.destroy();
	});

	it('SecretStorage 저장 또는 재조회 검증이 실패하면 Polar 활성화를 롤백하고 storage_error를 반환한다', async () => {
		const { mockApp, client, manager } = createTestHarness();
		vi.spyOn(client, 'activate').mockResolvedValue({
			ok: true,
			data: {
				activationId: 'act-rollback-1',
				status: 'granted',
				expiresAt: null,
				activationsCount: 1,
				limitActivations: 3,
			},
		});
		const deactivateSpy = vi.spyOn(client, 'deactivate').mockResolvedValue({ ok: true });

		// 1) setSecret 예외 (잠긴 Linux Keyring 등)
		vi.mocked(mockApp.secretStorage!.setSecret).mockImplementationOnce(() => {
			throw new Error('Keyring locked');
		});
		const resThrow = await manager.activate('LUMI-LOCKED-1111');
		expect(resThrow.ok).toBe(false);
		expect(resThrow.code).toBe('storage_error');
		expect(deactivateSpy).toHaveBeenCalledWith('LUMI-LOCKED-1111', 'act-rollback-1');
		expect(get(isProActive)).toBe(false);

		// 2) setSecret은 예외 없지만 getSecret 재조회 불일치
		vi.mocked(mockApp.secretStorage!.getSecret).mockReturnValue('');
		const resMismatch = await manager.activate('LUMI-MISMATCH-2222');
		expect(resMismatch.ok).toBe(false);
		expect(resMismatch.code).toBe('storage_error');
		expect(deactivateSpy).toHaveBeenCalledWith('LUMI-MISMATCH-2222', 'act-rollback-1');
		expect(get(isProActive)).toBe(false);

		manager.destroy();
	});

	it('동일 키 재활성화 시 client.validate를 먼저 시도해 중복 슬롯 소모를 방지하고, invalid_key일 때만 activate로 폴백한다', async () => {
		const { client, manager } = createTestHarness();
		const activateSpy = vi.spyOn(client, 'activate').mockResolvedValueOnce({
			ok: true,
			data: {
				activationId: 'act-first',
				status: 'granted',
				expiresAt: null,
				activationsCount: 1,
				limitActivations: 3,
			},
		});

		await manager.activate('LUMI-REUSE-KEY-0001');
		expect(activateSpy).toHaveBeenCalledTimes(1);

		// 1) 동일 키 재활성화 -> validate 성공 시 activate 재호출 없음
		const validateSpy = vi.spyOn(client, 'validate').mockResolvedValueOnce({
			ok: true,
			data: {
				activationId: 'act-first',
				status: 'granted',
				expiresAt: null,
				activationsCount: 1,
				limitActivations: 3,
			},
		});
		const reuseRes = await manager.activate('LUMI-REUSE-KEY-0001');
		expect(reuseRes).toEqual({ ok: true });
		expect(validateSpy).toHaveBeenCalledWith('LUMI-REUSE-KEY-0001', 'act-first');
		expect(activateSpy).toHaveBeenCalledTimes(1);

		// 2) 기존 activationId가 서버에서 삭제되어 invalid_key 또는 unknown이면 activate로 폴백해 새 ID 저장
		validateSpy.mockResolvedValueOnce({ ok: false, code: 'invalid_key', detail: 'Activation deleted' });
		activateSpy.mockResolvedValueOnce({
			ok: true,
			data: {
				activationId: 'act-second',
				status: 'granted',
				expiresAt: null,
				activationsCount: 1,
				limitActivations: 3,
			},
		});
		const fallbackRes = await manager.activate('LUMI-REUSE-KEY-0001');
		expect(fallbackRes).toEqual({ ok: true });
		expect(activateSpy).toHaveBeenCalledTimes(2);
		expect(manager.readCache()?.activationId).toBe('act-second');

		// 3) 포털에서 기기가 해제되어 validate가 unknown(422 등)을 반환해도 activate로 재활성화 폴백
		validateSpy.mockResolvedValueOnce({ ok: false, code: 'unknown', detail: 'Activation missing' });
		activateSpy.mockResolvedValueOnce({
			ok: true,
			data: {
				activationId: 'act-third',
				status: 'granted',
				expiresAt: null,
				activationsCount: 1,
				limitActivations: 3,
			},
		});
		const unknownFallbackRes = await manager.activate('LUMI-REUSE-KEY-0001');
		expect(unknownFallbackRes).toEqual({ ok: true });
		expect(activateSpy).toHaveBeenCalledTimes(3);
		expect(manager.readCache()?.activationId).toBe('act-third');

		manager.destroy();
	});

	it('진행 중인 작업(isBusy) 중 동시 activate/revalidate/deactivate 호출을 차단한다', async () => {
		const { secretMap, client, manager } = createTestHarness();
		secretMap.set(LICENSE_SECRET_KEY, 'LUMI-EXISTING-KEY-0000');
		let resolveActivate!: (val: Awaited<ReturnType<PolarLicenseClient['activate']>>) => void;
		const pendingPromise = new Promise<Awaited<ReturnType<PolarLicenseClient['activate']>>>((resolve) => {
			resolveActivate = resolve;
		});
		const activateSpy = vi.spyOn(client, 'activate').mockReturnValueOnce(pendingPromise);
		const validateSpy = vi.spyOn(client, 'validate');
		const deactivateSpy = vi.spyOn(client, 'deactivate');

		const firstCall = manager.activate('LUMI-BUSY-KEY-1111');
		const concurrentActivate = await manager.activate('LUMI-BUSY-KEY-2222');
		const concurrentRevalidate = await manager.revalidate();
		const concurrentDeactivate = await manager.deactivate();

		expect(concurrentActivate.ok).toBe(false);
		expect(concurrentActivate.code).toBe('unknown');
		expect(concurrentRevalidate.ok).toBe(false);
		expect(concurrentRevalidate.code).toBe('unknown');
		expect(concurrentDeactivate.ok).toBe(false);
		expect(concurrentDeactivate.code).toBe('unknown');
		expect(activateSpy).toHaveBeenCalledTimes(1);
		expect(validateSpy).not.toHaveBeenCalled();
		expect(deactivateSpy).not.toHaveBeenCalled();

		resolveActivate({
			ok: true,
			data: {
				activationId: 'act-busy',
				status: 'granted',
				expiresAt: null,
				activationsCount: 1,
				limitActivations: 3,
			},
		});
		const firstRes = await firstCall;
		expect(firstRes).toEqual({ ok: true });

		manager.destroy();
	});

	it('hydrateFromCache는 expiresAt 경과 및 keyFingerprint 불일치를 안전하게 차단한다', async () => {
		const { secretMap, client, manager } = createTestHarness();
		const t0 = 1_700_000_000_000;
		const expiresAt = t0 + 10_000;
		vi.spyOn(client, 'activate').mockResolvedValueOnce({
			ok: true,
			data: {
				activationId: 'act-exp',
				status: 'granted',
				expiresAt,
				activationsCount: 1,
				limitActivations: 3,
			},
		});

		vi.spyOn(Date, 'now').mockReturnValue(t0);
		await manager.activate('LUMI-EXPIRES-KEY-1111');

		// 1) expiresAt 경과 시 만료 처리
		resetEntitlementState();
		manager.hydrateFromCache(expiresAt);
		expect(get(isProActive)).toBe(false);
		expect(get(entitlementStore).status).toBe('expired');
		expect(get(entitlementStore).lastErrorCode).toBe('revoked_or_expired');

		// 2) SecretStorage 키만 교체되어 캐시 지문(keyFingerprint)과 불일치하면 inactive로 강등
		secretMap.set(LICENSE_SECRET_KEY, 'LUMI-ANOTHER-KEY-9999');
		resetEntitlementState();
		manager.hydrateFromCache(t0 + 1000);
		expect(get(isProActive)).toBe(false);
		expect(get(entitlementStore).status).toBe('inactive');
		expect(get(entitlementStore).maskedKey).toBe('LUMI••••9999');

		manager.destroy();
	});

	it('공유 SecretStorage에 키가 있고 로컬 캐시가 없는 볼트에서는 activation_id 누락 실패 시 캐시를 오염시키지 않고 inactive를 유지한다', async () => {
		const { secretMap, localMap, client, manager } = createTestHarness();
		secretMap.set(LICENSE_SECRET_KEY, 'LUMI-SHARED-VAULT-KEY');
		expect(window.localStorage.getItem(LICENSE_STORAGE_KEY)).toBeNull();
		expect(localMap.has(LICENSE_STORAGE_KEY)).toBe(false);

		const validateSpy = vi.spyOn(client, 'validate').mockResolvedValueOnce({
			ok: false,
			code: 'unknown',
			detail: 'License key requires an activation.',
		});

		manager.hydrateFromCache();
		expect(get(entitlementStore).status).toBe('inactive');

		// 백그라운드 재검증이 validate(key, null) 실패를 받아도 invalid/expired로 기록하지 않음
		manager.startBackgroundValidation();
		await new Promise((r) => setTimeout(r, 0));
		expect(validateSpy).toHaveBeenCalledTimes(1);
		expect(validateSpy).toHaveBeenCalledWith('LUMI-SHARED-VAULT-KEY', null);
		expect(window.localStorage.getItem(LICENSE_STORAGE_KEY)).toBeNull();
		expect(localMap.has(LICENSE_STORAGE_KEY)).toBe(false);
		expect(get(entitlementStore).status).toBe('inactive');
		expect(get(entitlementStore).lastErrorCode).toBeNull();

		// 후속 online 이벤트에서도 동일 키에 대한 중복 validate 호출을 건너뜀
		window.dispatchEvent(new Event('online'));
		await new Promise((r) => setTimeout(r, 0));
		expect(validateSpy).toHaveBeenCalledTimes(1);

		// 캐시 없는 상태에서 오프라인 network_error 시에도 가짜 expired 배너를 띄우지 않음
		validateSpy.mockResolvedValueOnce({
			ok: false,
			code: 'network_error',
			detail: 'Offline',
		});
		const netRes = await manager.revalidate();
		expect(netRes.ok).toBe(false);
		expect(netRes.code).toBe('network_error');
		expect(get(entitlementStore).status).toBe('inactive');
		expect(get(entitlementStore).lastErrorCode).toBeNull();

		manager.destroy();
	});

	it('getPolarConfig는 기본 환경에서 POLAR_PROD_CONFIG를 반환한다', () => {
		const config = getPolarConfig();
		expect(config).toEqual(POLAR_PROD_CONFIG);
		expect(config.apiBaseUrl).toBe('https://api.polar.sh');
		expect(config.isSandbox).toBe(false);
		expect(config.organizationId.trim().length).toBeGreaterThan(0);
		expect(config.checkoutUrl.startsWith('https://')).toBe(true);
		expect(config.portalUrl.startsWith('https://')).toBe(true);
	});

	it('새 키로 교체 활성화 성공 시 이전 키의 activationId를 best-effort로 해제하고, 실패 시 이전 키를 유지한다', async () => {
		const { secretMap, client, manager } = createTestHarness();
		const activateSpy = vi.spyOn(client, 'activate').mockResolvedValueOnce({
			ok: true,
			data: {
				activationId: 'act-key-a',
				status: 'granted',
				expiresAt: null,
				activationsCount: 1,
				limitActivations: 3,
			},
		});
		const deactivateSpy = vi.spyOn(client, 'deactivate').mockResolvedValue({ ok: true });

		await manager.activate('LUMI-KEY-AAAA-1111');
		expect(secretMap.get(LICENSE_SECRET_KEY)).toBe('LUMI-KEY-AAAA-1111');

		// 1) 새 키 B 활성화 실패 시 이전 키 A를 해제하지 않음
		activateSpy.mockResolvedValueOnce({
			ok: false,
			code: 'invalid_key',
			detail: 'Bad key',
		});
		const failReplace = await manager.activate('LUMI-KEY-BBBB-2222');
		expect(failReplace.ok).toBe(false);
		expect(deactivateSpy).not.toHaveBeenCalled();
		expect(secretMap.get(LICENSE_SECRET_KEY)).toBe('LUMI-KEY-AAAA-1111');

		// 2) 새 키 B 활성화 성공 후 이전 키 A의 activationId를 해제함
		activateSpy.mockResolvedValueOnce({
			ok: true,
			data: {
				activationId: 'act-key-b',
				status: 'granted',
				expiresAt: null,
				activationsCount: 1,
				limitActivations: 3,
			},
		});
		const okReplace = await manager.activate('LUMI-KEY-BBBB-2222');
		expect(okReplace).toEqual({ ok: true });
		expect(deactivateSpy).toHaveBeenCalledTimes(1);
		expect(deactivateSpy).toHaveBeenCalledWith('LUMI-KEY-AAAA-1111', 'act-key-a');
		expect(secretMap.get(LICENSE_SECRET_KEY)).toBe('LUMI-KEY-BBBB-2222');
		expect(manager.readCache()?.activationId).toBe('act-key-b');

		manager.destroy();
	});

	it('revalidate 중 unknown 또는 config_missing 오류가 내려와도 30일 오프라인 유예 내에서는 캐시를 덮어쓰지 않고 Pro를 유지한다', async () => {
		const { client, manager } = createTestHarness();
		const t0 = 1_700_000_000_000;
		const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(t0);

		vi.spyOn(client, 'activate').mockResolvedValueOnce({
			ok: true,
			data: {
				activationId: 'act-grace-protect',
				status: 'granted',
				expiresAt: null,
				activationsCount: 1,
				limitActivations: 3,
			},
		});
		await manager.activate('LUMI-GRACE-PROTECT-1');

		nowSpy.mockReturnValue(t0 + 5 * 24 * 60 * 60 * 1000);
		vi.spyOn(client, 'validate').mockResolvedValueOnce({
			ok: false,
			code: 'unknown',
			detail: 'Unexpected 422 response',
		});
		const resUnknown = await manager.revalidate();
		expect(resUnknown.ok).toBe(false);
		expect(resUnknown.code).toBe('unknown');
		expect(get(isProActive)).toBe(true);
		expect(get(entitlementStore).isOfflineGrace).toBe(true);
		expect(get(entitlementStore).graceDaysRemaining).toBe(25);
		expect(manager.readCache()?.status).toBe('active');

		vi.spyOn(client, 'validate').mockResolvedValueOnce({
			ok: false,
			code: 'config_missing',
			detail: 'Missing organization_id',
		});
		const resConfig = await manager.revalidate();
		expect(resConfig.ok).toBe(false);
		expect(resConfig.code).toBe('config_missing');
		expect(get(isProActive)).toBe(true);
		expect(manager.readCache()?.status).toBe('active');

		manager.destroy();
	});

	it('동기화 키만 있는 2번째 기기에서 needsDeviceActivation과 activateStoredKey가 동작하고, 활성화 미지원 상품은 false를 유지한다', async () => {
		const { secretMap, client, manager } = createTestHarness();
		expect(manager.needsDeviceActivation()).toBe(false);
		expect(await manager.activateStoredKey()).toEqual({
			ok: false,
			code: 'empty_key',
			message: t('proUpgrade.licenseEmptyNotice'),
		});

		// 1) 키체인 동기화 직후(로컬 캐시 없음): needsDeviceActivation() === true
		secretMap.set(LICENSE_SECRET_KEY, 'LUMI-SECOND-DEVICE-KEY');
		expect(manager.needsDeviceActivation()).toBe(true);

		const activateSpy = vi.spyOn(client, 'activate').mockResolvedValueOnce({
			ok: true,
			data: {
				activationId: 'act-device-2',
				status: 'granted',
				expiresAt: null,
				activationsCount: 2,
				limitActivations: 3,
			},
		});
		const res = await manager.activateStoredKey();
		expect(res).toEqual({ ok: true });
		expect(activateSpy).toHaveBeenCalledTimes(1);
		expect(manager.needsDeviceActivation()).toBe(false);
		expect(get(isProActive)).toBe(true);

		// 2) 기기 수 제한이 없는 Polar 상품(activationId: null, verifiedAt != null)은 false 유지
		activateSpy.mockResolvedValueOnce({
			ok: true,
			data: {
				activationId: null,
				status: 'granted',
				expiresAt: null,
				activationsCount: null,
				limitActivations: null,
			},
		});
		await manager.activate('LUMI-UNLIMITED-KEY');
		expect(manager.readCache()?.activationId).toBeNull();
		expect(manager.needsDeviceActivation()).toBe(false);

		manager.destroy();
	});

	it('다중 볼트에서 기기 전역 window.localStorage를 공유해 즉시 복원하고 어느 볼트에서 해제해도 Polar 슬롯을 반납한다', async () => {
		const sharedSecrets = new Map<string, string>();
		const vaultA = createTestHarness({ secretMap: sharedSecrets });
		const vaultB = createTestHarness({ secretMap: sharedSecrets });

		vi.spyOn(vaultA.client, 'activate').mockResolvedValueOnce({
			ok: true,
			data: {
				activationId: 'act-vault-a',
				status: 'granted',
				expiresAt: null,
				activationsCount: 1,
				limitActivations: 5,
			},
		});

		const activateRes = await vaultA.manager.activate('LUMI-MULTIVAULT-0001');
		expect(activateRes).toEqual({ ok: true });

		// 볼트 B는 별도 app.loadLocalStorage를 갖지만 같은 window.localStorage와 SecretStorage로 즉시 Pro 복원
		resetEntitlementState();
		vaultB.manager.hydrateFromCache();
		expect(get(isProActive)).toBe(true);
		expect(vaultB.manager.needsDeviceActivation()).toBe(false);

		// 볼트 B에서 해제 시 볼트 A가 저장한 activationId로 Polar /deactivate 호출
		const deactivateSpy = vi.spyOn(vaultB.client, 'deactivate').mockResolvedValueOnce({ ok: true });
		const deactRes = await vaultB.manager.deactivate();
		expect(deactRes).toEqual({ ok: true });
		expect(deactivateSpy).toHaveBeenCalledWith('LUMI-MULTIVAULT-0001', 'act-vault-a');
		expect(window.localStorage.getItem(LICENSE_STORAGE_KEY)).toBeNull();
		expect(get(isProActive)).toBe(false);

		vaultA.manager.destroy();
		vaultB.manager.destroy();
	});

	it('레거시 볼트 캐시(app.loadLocalStorage)를 기기 전역으로 마이그레이션하고 원본을 삭제해 타 볼트 해제 후 부활을 막는다', async () => {
		const sharedSecrets = new Map<string, string>();
		const vaultA = createTestHarness({ secretMap: sharedSecrets });
		const vaultB = createTestHarness({ secretMap: sharedSecrets });

		const key = 'LUMI-LEGACY-MIGRATE-1';
		sharedSecrets.set(LICENSE_SECRET_KEY, key);

		// 볼트 A에서 활성화 후 레거시 볼트 캐시에만 남아 있는 상황 시뮬레이션
		vi.spyOn(vaultA.client, 'activate').mockResolvedValueOnce({
			ok: true,
			data: {
				activationId: 'act-legacy-1',
				status: 'granted',
				expiresAt: null,
				activationsCount: 1,
				limitActivations: 5,
			},
		});
		await vaultA.manager.activate(key);
		const seededCache = vaultA.manager.readCache()!;
		window.localStorage.removeItem(LICENSE_STORAGE_KEY);
		vaultA.localMap.set(LICENSE_STORAGE_KEY, seededCache);

		// readCache()가 레거시 캐시를 window.localStorage로 이관하고 볼트 A 원본을 즉시 삭제
		const migrated = vaultA.manager.readCache();
		expect(migrated).toEqual(seededCache);
		expect(JSON.parse(window.localStorage.getItem(LICENSE_STORAGE_KEY)!)).toEqual(seededCache);
		expect(vaultA.localMap.has(LICENSE_STORAGE_KEY)).toBe(false);
		expect(vaultA.mockApp.saveLocalStorage).toHaveBeenCalledWith(LICENSE_STORAGE_KEY, null);

		// 이후 볼트 B에서 해제하면 볼트 A에서 다시 읽어도 레거시 캐시가 부활하지 않음
		vi.spyOn(vaultB.client, 'deactivate').mockResolvedValueOnce({ ok: true });
		await vaultB.manager.deactivate();
		expect(vaultA.manager.readCache()).toBeNull();

		vaultA.manager.destroy();
		vaultB.manager.destroy();
	});

	it('limitActivations가 양수인데 activationId 없이 /validate가 ok:true를 반환해도 Pro 활성화를 차단하고 중복 재검증을 막는다', async () => {
		const { secretMap, client, manager } = createTestHarness();
		secretMap.set(LICENSE_SECRET_KEY, 'LUMI-LIMIT-BYPASS-5');

		const validateSpy = vi.spyOn(client, 'validate').mockResolvedValue({
			ok: true,
			data: {
				activationId: null,
				status: 'granted',
				expiresAt: null,
				activationsCount: 1,
				limitActivations: 5,
			},
		});

		manager.hydrateFromCache();
		expect(get(isProActive)).toBe(false);
		expect(manager.needsDeviceActivation()).toBe(true);

		const res = await manager.revalidate();
		expect(res.ok).toBe(false);
		expect(res.code).toBe('unknown');
		expect(res.message).toBe(t('settings.misc.license.deviceActivationNeededHint'));
		expect(get(isProActive)).toBe(false);
		expect(get(entitlementStore).status).toBe('inactive');
		expect(manager.needsDeviceActivation()).toBe(true);
		expect(window.localStorage.getItem(LICENSE_STORAGE_KEY)).toBeNull();

		// 후속 startBackgroundValidation 및 online 이벤트에서 동일 키 중복 재검증 차단
		manager.startBackgroundValidation();
		window.dispatchEvent(new Event('online'));
		await new Promise((r) => setTimeout(r, 0));
		expect(validateSpy).toHaveBeenCalledTimes(1);

		manager.destroy();
	});

	it('패치 전 버그로 저장된 activationId:null & limitActivations:5 오염 캐시는 복원을 차단하고 revalidate 시 정리한다', async () => {
		const { secretMap, client, manager } = createTestHarness();
		const key = 'LUMI-POLLUTED-CACHE-1';
		const t0 = 1_700_000_000_000;
		vi.spyOn(Date, 'now').mockReturnValue(t0);

		// 정상 활성화로 정확한 keyFingerprint가 포함된 캐시 구조를 확보한 뒤 activationId만 null로 오염
		vi.spyOn(client, 'activate').mockResolvedValueOnce({
			ok: true,
			data: {
				activationId: 'act-temp',
				status: 'granted',
				expiresAt: null,
				activationsCount: 1,
				limitActivations: 5,
			},
		});
		await manager.activate(key);
		const polluted = { ...manager.readCache()!, activationId: null, status: 'active' as const, verifiedAt: t0 };
		window.localStorage.setItem(LICENSE_STORAGE_KEY, JSON.stringify(polluted));
		secretMap.set(LICENSE_SECRET_KEY, key);

		// hydrateFromCache가 Pro 복원을 차단하고 needsDeviceActivation() === true를 반환
		resetEntitlementState();
		manager.hydrateFromCache(t0 + 1000);
		expect(get(isProActive)).toBe(false);
		expect(get(entitlementStore).status).toBe('inactive');
		expect(manager.needsDeviceActivation()).toBe(true);

		// 백그라운드 재검증이 1회 호출되어 오염 캐시를 제거
		const validateSpy = vi.spyOn(client, 'validate').mockResolvedValueOnce({
			ok: true,
			data: {
				activationId: null,
				status: 'granted',
				expiresAt: null,
				activationsCount: 1,
				limitActivations: 5,
			},
		});
		manager.startBackgroundValidation();
		await new Promise((r) => setTimeout(r, 0));
		expect(validateSpy).toHaveBeenCalledTimes(1);
		expect(window.localStorage.getItem(LICENSE_STORAGE_KEY)).toBeNull();
		expect(get(isProActive)).toBe(false);

		manager.destroy();
	});

	it('무제한 상품(limitActivations: null)은 activationId가 null이어도 /validate로 정상 활성화되고 needsDeviceActivation은 false를 유지한다', async () => {
		const { secretMap, client, manager } = createTestHarness();
		secretMap.set(LICENSE_SECRET_KEY, 'LUMI-UNLIMITED-VAL-1');

		vi.spyOn(client, 'validate').mockResolvedValueOnce({
			ok: true,
			data: {
				activationId: null,
				status: 'granted',
				expiresAt: null,
				activationsCount: null,
				limitActivations: null,
			},
		});

		const res = await manager.revalidate();
		expect(res).toEqual({ ok: true });
		expect(get(isProActive)).toBe(true);
		expect(manager.needsDeviceActivation()).toBe(false);

		manager.destroy();
	});

	it('SecretStorage가 볼트별로 격리된 환경에서 새 볼트에 같은 키를 입력해도 기기 캐시의 activationId로 validate를 우선 사용해 중복 슬롯 소모를 방지한다', async () => {
		const vaultA = createTestHarness();
		const vaultB = createTestHarness();
		const key = 'LUMI-ISOLATED-SECRET-1';

		vi.spyOn(vaultA.client, 'activate').mockResolvedValueOnce({
			ok: true,
			data: {
				activationId: 'act-shared-device',
				status: 'granted',
				expiresAt: null,
				activationsCount: 1,
				limitActivations: 5,
			},
		});
		await vaultA.manager.activate(key);

		// 볼트 B는 SecretStorage가 비어 있으나 window.localStorage에 볼트 A의 activationId가 존재
		expect(vaultB.secretMap.size).toBe(0);
		const validateSpy = vi.spyOn(vaultB.client, 'validate').mockResolvedValueOnce({
			ok: true,
			data: {
				activationId: 'act-shared-device',
				status: 'granted',
				expiresAt: null,
				activationsCount: 1,
				limitActivations: 5,
			},
		});
		const activateSpyB = vi.spyOn(vaultB.client, 'activate');

		const res = await vaultB.manager.activate(key);
		expect(res).toEqual({ ok: true });
		expect(validateSpy).toHaveBeenCalledWith(key, 'act-shared-device');
		expect(activateSpyB).not.toHaveBeenCalled();
		expect(vaultB.secretMap.get(LICENSE_SECRET_KEY)).toBe(key);

		vaultA.manager.destroy();
		vaultB.manager.destroy();
	});
});

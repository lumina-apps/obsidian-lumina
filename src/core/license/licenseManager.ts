import { Platform, type App } from 'obsidian';
import { get } from 'svelte/store';
import type {
	LicenseActionResult,
	LicenseErrorCode,
	LicenseStatus,
	ProFeatureId,
} from '../../shared/types/entitlement.types';
import { t } from '../../shared/locales/helpers';
import { debugLogger } from '../../shared/debugLogger';
import {
	ALL_PRO_FEATURES,
	PRODUCTION_RELEASED_FEATURES,
	entitlementStore,
	resetEntitlementState,
	setEntitlementState,
} from '../store/entitlementStore';
import {
	BACKGROUND_CHECK_TICK_MS,
	CLOCK_SKEW_TOLERANCE_MS,
	LICENSE_SECRET_KEY,
	LICENSE_STORAGE_KEY,
	OFFLINE_GRACE_MS,
	PRO_DISPLAY_PRICE,
	REVALIDATE_COOLDOWN_MS,
	getPolarConfig,
	type PolarLicenseConfig,
} from './polarConfig';
import { PolarLicenseClient, type PolarLicenseApiData } from './polarLicenseClient';

const DAY_MS = 24 * 60 * 60 * 1000;

/** 기기 로컬 스토리지에 저장되는 라이선스 검증 캐시 */
export interface StoredLicenseCache {
	/** 익명화된 기기 식별자 (UUID) */
	deviceId: string;
	/** Polar 활성화 인스턴스 ID (없으면 null) */
	activationId: string | null;
	/** SecretStorage에 저장된 키와의 일치 확인용 해시 */
	keyFingerprint: string;
	/** 마지막으로 확인된 라이선스 상태 */
	status: LicenseStatus;
	/** 마지막 온라인 검증 성공 시각 (Unix ms) */
	verifiedAt: number | null;
	/** 만료 시각 (Unix ms, 무기한이면 null) */
	expiresAt: number | null;
	/** 활성 기기 수 */
	activationsCount: number | null;
	/** 최대 허용 기기 수 */
	limitActivations: number | null;
}

interface AppWithLocalStorage {
	loadLocalStorage?: (key: string) => unknown;
	saveLocalStorage?: (key: string, data: unknown) => void;
}

/**
 * UI 표시를 위해 라이선스 키 중간 부분을 마스킹합니다.
 */
export function maskLicenseKey(rawKey: string): string {
	const trimmed = rawKey.trim();
	if (!trimmed) return '';
	if (trimmed.length <= 8) return '••••';
	return `${trimmed.slice(0, 4)}••••${trimmed.slice(-4)}`;
}

/**
 * 키 문자열의 비가역 FNV-1a 해시 지문을 계산합니다.
 */
function computeKeyFingerprint(key: string): string {
	let hash = 0x811c9dc5;
	for (let i = 0; i < key.length; i++) {
		hash ^= key.charCodeAt(i);
		hash = Math.imul(hash, 0x01000193);
	}
	return (hash >>> 0).toString(16).padStart(8, '0');
}

function generateDeviceId(): string {
	if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
		return crypto.randomUUID();
	}
	return `dev-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function getPlatformLabel(): string {
	if (Platform.isIosApp) return 'iOS';
	if (Platform.isAndroidApp) return 'Android';
	if (Platform.isMacOS) return 'macOS';
	if (Platform.isWin) return 'Windows';
	if (Platform.isLinux) return 'Linux';
	return Platform.isMobile ? 'Mobile' : 'Desktop';
}

/**
 * 데스크톱 환경에서 OS 호스트명(PC 이름)을 안전하게 조회합니다.
 * 모바일 번들 안전성을 위해 최상위 import 대신 런타임에 지연 조회합니다.
 */
function getDesktopHostname(): string {
	if (Platform.isMobile) return '';
	try {
		const win =
			typeof window !== 'undefined'
				? (window as unknown as { require?: (id: string) => unknown })
				: undefined;
		const nodeRequire = win?.require;
		if (typeof nodeRequire !== 'function') return '';
		const osMod = nodeRequire('os') as { hostname?: () => string } | undefined;
		const raw = typeof osMod?.hostname === 'function' ? osMod.hostname() : '';
		return raw
			.trim()
			.replace(/\.local$/i, '')
			.slice(0, 40);
	} catch {
		return '';
	}
}

/**
 * Polar 고객 포털 기기 목록에 표시할 읽기 쉬운 기기 라벨을 생성합니다.
 * - 데스크톱: `PC명 (OS)` (호스트명 조회 불가 시 `Obsidian Desktop (OS) · id`)
 * - 모바일: `Obsidian Phone/Tablet (OS) · id`
 */
export function formatDeviceLabel(deviceId: string, hostnameOverride?: string): string {
	const osLabel = getPlatformLabel();
	const shortId = deviceId.slice(0, 6);

	if (Platform.isMobile) {
		const formFactor = Platform.isTablet ? 'Tablet' : Platform.isPhone ? 'Phone' : 'Mobile';
		return `Obsidian ${formFactor} (${osLabel}) · ${shortId}`;
	}

	const hostname = (hostnameOverride ?? getDesktopHostname())
		.trim()
		.replace(/\.local$/i, '')
		.slice(0, 40);
	if (hostname) {
		return `${hostname} (${osLabel})`;
	}
	return `Obsidian Desktop (${osLabel}) · ${shortId}`;
}

function calculateGraceDaysRemaining(verifiedAt: number, now: number): number {
	const remainingMs = OFFLINE_GRACE_MS - Math.max(0, now - verifiedAt);
	if (remainingMs <= 0) return 0;
	return Math.ceil(remainingMs / DAY_MS);
}

function getLocalizedErrorMessage(code: LicenseErrorCode): string {
	switch (code) {
		case 'empty_key':
			return t('proUpgrade.licenseEmptyNotice');
		case 'invalid_key':
			return t('proUpgrade.errorInvalidKey');
		case 'activation_limit':
			return t('proUpgrade.errorActivationLimit');
		case 'revoked_or_expired':
			return t('proUpgrade.errorRevokedOrExpired');
		case 'network_error':
			return t('proUpgrade.errorNetwork');
		case 'config_missing':
			return t('proUpgrade.errorConfigMissing');
		case 'storage_error':
			return t('proUpgrade.errorStorageUnavailable');
		case 'unknown':
		default:
			return t('proUpgrade.errorUnknown');
	}
}

/**
 * Polar.sh 라이선스 키 저장, 오프라인 30일 유예, 24시간 쿨다운 백그라운드 재검증을 관리합니다.
 */
export class LicenseManager {
	private readonly app: App;
	private readonly client: PolarLicenseClient;
	private readonly configProvider: () => PolarLicenseConfig;
	private isBusy = false;
	private backgroundTimer: number | null = null;
	private onlineHandler: (() => void) | null = null;
	private destroyed = false;
	/** 이 볼트에서 activation_id 없이 검증이 거부된 키 지문 (백그라운드 중복 재검증 방지) */
	private activationRequiredForFingerprint: string | null = null;

	constructor(
		app: App,
		client?: PolarLicenseClient,
		configProvider: () => PolarLicenseConfig = getPolarConfig,
	) {
		this.app = app;
		this.configProvider = configProvider;
		this.client = client ?? new PolarLicenseClient(configProvider);
	}

	private isDevProOverride(): boolean {
		return typeof __LUMINA_DEV_PRO__ !== 'undefined' && __LUMINA_DEV_PRO__;
	}

	/** Polar Checkout(구매) 페이지 URL을 반환합니다. */
	getCheckoutUrl(): string {
		return this.configProvider().checkoutUrl;
	}

	/** Polar Customer Portal(키·기기 관리) URL을 반환합니다. */
	getPortalUrl(): string {
		return this.configProvider().portalUrl;
	}

	/** 업그레이드 모달 CTA에 표시할 가격 문자열을 반환합니다. */
	getDisplayPrice(): string {
		return PRO_DISPLAY_PRICE;
	}

	/** 현재 샌드박스 모드 여부를 반환합니다. */
	isSandboxMode(): boolean {
		return this.configProvider().isSandbox;
	}

	/** SecretStorage에 라이선스 키가 저장되어 있는지 확인합니다. */
	hasStoredKey(): boolean {
		return this.getStoredKey().length > 0;
	}

	/** SecretStorage에 키가 있으나 이 기기에서 아직 활성화(또는 캐시 검증)되지 않은 상태인지 반환합니다. */
	needsDeviceActivation(): boolean {
		if (this.isDevProOverride()) return false;
		const storedKey = this.getStoredKey();
		if (!storedKey) return false;
		const fingerprint = computeKeyFingerprint(storedKey);
		if (this.isActivationRequiredForKey(storedKey)) return true;
		const cache = this.readCache();
		if (!cache || cache.keyFingerprint !== fingerprint) return true;
		return !cache.activationId && cache.verifiedAt === null;
	}

	/** SecretStorage에 동기화된 기존 라이선스 키로 현재 기기를 활성화합니다. */
	async activateStoredKey(): Promise<LicenseActionResult> {
		const key = this.getStoredKey();
		if (!key) {
			return {
				ok: false,
				code: 'empty_key',
				message: getLocalizedErrorMessage('empty_key'),
			};
		}
		return this.activate(key);
	}

	/** SecretStorage에서 저장된 라이선스 키를 읽습니다. */
	getStoredKey(): string {
		if (!this.app.secretStorage) {
			return '';
		}
		try {
			return (this.app.secretStorage.getSecret(LICENSE_SECRET_KEY) ?? '').trim();
		} catch (err: unknown) {
			debugLogger.logWarn('license', `Failed to read license key from SecretStorage: ${err}`);
			return '';
		}
	}

	private saveStoredKey(key: string): boolean {
		if (!this.app.secretStorage) {
			debugLogger.logWarn('license', 'SecretStorage is unavailable; cannot persist license key.');
			return false;
		}
		try {
			this.app.secretStorage.setSecret(LICENSE_SECRET_KEY, key);
			if (key.trim().length > 0 && typeof this.app.secretStorage.getSecret === 'function') {
				const verified = (this.app.secretStorage.getSecret(LICENSE_SECRET_KEY) ?? '').trim();
				if (verified !== key.trim()) {
					debugLogger.logWarn('license', 'SecretStorage read-back verification failed for license key.');
					return false;
				}
			}
			return true;
		} catch (err: unknown) {
			debugLogger.logWarn('license', `Failed to save license key to SecretStorage: ${err}`);
			return false;
		}
	}

	readCache(): StoredLicenseCache | null {
		const storageApp = this.app as unknown as AppWithLocalStorage;
		if (typeof storageApp?.loadLocalStorage !== 'function') {
			return null;
		}
		try {
			const raw = storageApp.loadLocalStorage(LICENSE_STORAGE_KEY);
			if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
				return null;
			}
			const rec = raw as Record<string, unknown>;
			if (typeof rec.deviceId !== 'string' || typeof rec.keyFingerprint !== 'string') {
				return null;
			}
			const status: LicenseStatus =
				rec.status === 'active' || rec.status === 'expired' || rec.status === 'invalid'
					? rec.status
					: 'inactive';
			return {
				deviceId: rec.deviceId,
				activationId: typeof rec.activationId === 'string' ? rec.activationId : null,
				keyFingerprint: rec.keyFingerprint,
				status,
				verifiedAt: typeof rec.verifiedAt === 'number' && Number.isFinite(rec.verifiedAt) ? rec.verifiedAt : null,
				expiresAt: typeof rec.expiresAt === 'number' && Number.isFinite(rec.expiresAt) ? rec.expiresAt : null,
				activationsCount:
					typeof rec.activationsCount === 'number' && Number.isFinite(rec.activationsCount)
						? rec.activationsCount
						: null,
				limitActivations:
					typeof rec.limitActivations === 'number' && Number.isFinite(rec.limitActivations)
						? rec.limitActivations
						: null,
			};
		} catch (err: unknown) {
			debugLogger.logWarn('license', `Failed to read local license cache: ${err}`);
			return null;
		}
	}

	private writeCache(cache: StoredLicenseCache): void {
		const storageApp = this.app as unknown as AppWithLocalStorage;
		if (typeof storageApp?.saveLocalStorage !== 'function') {
			return;
		}
		try {
			storageApp.saveLocalStorage(LICENSE_STORAGE_KEY, cache);
		} catch (err: unknown) {
			debugLogger.logWarn('license', `Failed to write local license cache: ${err}`);
		}
	}

	private clearCache(): void {
		const storageApp = this.app as unknown as AppWithLocalStorage;
		if (typeof storageApp?.saveLocalStorage !== 'function') {
			return;
		}
		try {
			storageApp.saveLocalStorage(LICENSE_STORAGE_KEY, null);
		} catch (err: unknown) {
			debugLogger.logWarn('license', `Failed to clear local license cache: ${err}`);
		}
	}

	private getOrCreateDeviceId(): string {
		const existing = this.readCache()?.deviceId;
		return existing && existing.trim().length > 0 ? existing : generateDeviceId();
	}

	private buildDeviceLabel(deviceId: string): string {
		return formatDeviceLabel(deviceId);
	}

	/**
	 * 플러그인 시작 시 네트워크 대기 없이 로컬 캐시로부터 권한 상태를 즉시 복원합니다.
	 * 마지막 검증 후 30일 이내면 오프라인 상태에서도 Pro 권한을 즉시 활성화합니다.
	 */
	hydrateFromCache(now: number = Date.now()): void {
		if (this.isDevProOverride()) {
			return;
		}

		const storedKey = this.getStoredKey();
		if (!storedKey) {
			resetEntitlementState();
			return;
		}

		const maskedKey = maskLicenseKey(storedKey);
		const cache = this.readCache();
		const fingerprint = computeKeyFingerprint(storedKey);

		if (!cache || cache.keyFingerprint !== fingerprint) {
			setEntitlementState({
				tier: 'free',
				status: 'inactive',
				enabledFeatures: new Set<ProFeatureId>(),
				releasedFeatures: new Set<ProFeatureId>(PRODUCTION_RELEASED_FEATURES),
				expiresAt: null,
				verifiedAt: null,
				maskedKey,
				isOfflineGrace: false,
				graceDaysRemaining: null,
				lastErrorCode: null,
			});
			return;
		}

		// 미래 시각 조작/시계 이상치 방어
		if (cache.verifiedAt !== null && cache.verifiedAt > now + CLOCK_SKEW_TOLERANCE_MS) {
			setEntitlementState({
				tier: 'free',
				status: 'inactive',
				enabledFeatures: new Set<ProFeatureId>(),
				releasedFeatures: new Set<ProFeatureId>(PRODUCTION_RELEASED_FEATURES),
				expiresAt: cache.expiresAt,
				verifiedAt: null,
				maskedKey,
				isOfflineGrace: false,
				graceDaysRemaining: null,
				activationsCount: cache.activationsCount,
				limitActivations: cache.limitActivations,
				lastErrorCode: null,
			});
			return;
		}

		// 만료 시각이 명시되어 있고 이미 지났으면 만료 처리
		if (cache.expiresAt !== null && cache.expiresAt <= now) {
			setEntitlementState({
				tier: 'free',
				status: 'expired',
				enabledFeatures: new Set<ProFeatureId>(),
				releasedFeatures: new Set<ProFeatureId>(PRODUCTION_RELEASED_FEATURES),
				expiresAt: cache.expiresAt,
				verifiedAt: cache.verifiedAt,
				maskedKey,
				isOfflineGrace: false,
				graceDaysRemaining: 0,
				activationsCount: cache.activationsCount,
				limitActivations: cache.limitActivations,
				lastErrorCode: 'revoked_or_expired',
			});
			return;
		}

		// 30일 오프라인 유예 기간 내 정상 캐시
		if (
			cache.status === 'active' &&
			cache.verifiedAt !== null &&
			now - cache.verifiedAt <= OFFLINE_GRACE_MS
		) {
			setEntitlementState({
				tier: 'pro',
				status: 'active',
				enabledFeatures: new Set<ProFeatureId>(ALL_PRO_FEATURES),
				releasedFeatures: new Set<ProFeatureId>(PRODUCTION_RELEASED_FEATURES),
				expiresAt: cache.expiresAt,
				verifiedAt: cache.verifiedAt,
				maskedKey,
				isOfflineGrace: false,
				graceDaysRemaining: calculateGraceDaysRemaining(cache.verifiedAt, now),
				activationsCount: cache.activationsCount,
				limitActivations: cache.limitActivations,
				lastErrorCode: null,
			});
			return;
		}

		// 유예 기간(30일) 초과 또는 무효 상태
		const nextStatus: LicenseStatus =
			cache.status === 'invalid' ? 'invalid' : 'expired';
		const nextErrorCode: LicenseErrorCode =
			nextStatus === 'invalid'
				? 'invalid_key'
				: cache.status === 'active'
					? 'network_error'
					: 'revoked_or_expired';
		setEntitlementState({
			tier: 'free',
			status: nextStatus,
			enabledFeatures: new Set<ProFeatureId>(),
			releasedFeatures: new Set<ProFeatureId>(PRODUCTION_RELEASED_FEATURES),
			expiresAt: cache.expiresAt,
			verifiedAt: cache.verifiedAt,
			maskedKey,
			isOfflineGrace: false,
			graceDaysRemaining: 0,
			activationsCount: cache.activationsCount,
			limitActivations: cache.limitActivations,
			lastErrorCode: nextErrorCode,
		});
	}

	/**
	 * 24시간 쿨다운이 경과한 경우에만 백그라운드 재검증을 실행하고 주기 체크를 등록합니다.
	 */
	startBackgroundValidation(): void {
		if (this.destroyed || this.isDevProOverride()) {
			return;
		}

		if (this.hasStoredKey() && this.shouldRevalidateNow()) {
			void this.revalidate({ silent: true });
		}

		if (typeof window !== 'undefined' && this.backgroundTimer === null) {
			this.backgroundTimer = window.setInterval(() => {
				if (this.destroyed || this.isDevProOverride()) return;
				if (this.hasStoredKey() && this.shouldRevalidateNow()) {
					void this.revalidate({ silent: true });
				}
			}, BACKGROUND_CHECK_TICK_MS);
		}

		if (typeof window !== 'undefined' && !this.onlineHandler) {
			this.onlineHandler = () => {
				if (this.destroyed || this.isDevProOverride()) return;
				const storedKey = this.getStoredKey();
				if (!storedKey || this.isActivationRequiredForKey(storedKey)) return;
				const current = get(entitlementStore);
				if (
					current.isOfflineGrace ||
					current.status === 'expired' ||
					current.status === 'inactive' ||
					this.shouldRevalidateNow()
				) {
					void this.revalidate({ silent: true });
				}
			};
			window.addEventListener('online', this.onlineHandler);
		}
	}

	private isActivationRequiredForKey(key: string): boolean {
		return Boolean(key && this.activationRequiredForFingerprint === computeKeyFingerprint(key));
	}

	private shouldRevalidateNow(now: number = Date.now()): boolean {
		const storedKey = this.getStoredKey();
		if (this.isActivationRequiredForKey(storedKey)) {
			return false;
		}
		const cache = this.readCache();
		if (!cache || cache.verifiedAt === null) return true;
		if (cache.verifiedAt > now + CLOCK_SKEW_TOLERANCE_MS) return true;
		if (cache.status !== 'active') return true;
		return now - cache.verifiedAt >= REVALIDATE_COOLDOWN_MS;
	}

	/**
	 * 사용자가 입력한 라이선스 키를 Polar.sh에 활성화하고 저장합니다.
	 */
	async activate(rawKey: string): Promise<LicenseActionResult> {
		const key = rawKey.trim();
		if (!key) {
			return {
				ok: false,
				code: 'empty_key',
				message: getLocalizedErrorMessage('empty_key'),
			};
		}

		if (this.isBusy) {
			return {
				ok: false,
				code: 'unknown',
				message: t('proUpgrade.activatingBtn'),
			};
		}

		if (!this.app.secretStorage) {
			return {
				ok: false,
				code: 'storage_error',
				message: getLocalizedErrorMessage('storage_error'),
			};
		}

		this.isBusy = true;
		try {
			const now = Date.now();
			const deviceId = this.getOrCreateDeviceId();
			const fingerprint = computeKeyFingerprint(key);
			const existingKey = this.getStoredKey();
			const existingCache = this.readCache();
			const prevKey = existingKey && existingKey !== key ? existingKey : '';
			const prevActivationId =
				prevKey &&
				existingCache?.keyFingerprint === computeKeyFingerprint(prevKey) &&
				existingCache.activationId
					? existingCache.activationId
					: null;

			// 동일 키가 이미 이 기기에 활성 ID를 갖고 있으면 중복 슬롯 소모를 피하기 위해 먼저 validate 시도
			let result =
				existingKey === key &&
				existingCache?.keyFingerprint === fingerprint &&
				existingCache.activationId
					? await this.client.validate(key, existingCache.activationId)
					: null;

			let createdNewActivation = false;
			if (!result || (!result.ok && (result.code === 'invalid_key' || result.code === 'unknown'))) {
				result = await this.client.activate(key, this.buildDeviceLabel(deviceId), {
					platform: getPlatformLabel(),
				});
				if (result.ok) {
					createdNewActivation = true;
				}
			}

			if (!result.ok) {
				return {
					ok: false,
					code: result.code,
					message: getLocalizedErrorMessage(result.code),
				};
			}

			if (!this.saveStoredKey(key)) {
				// Linux 키링 미동작 등 저장 실패 시 방금 소모한 활성화 슬롯을 즉시 반환
				if (createdNewActivation && result.data.activationId) {
					await this.client.deactivate(key, result.data.activationId).catch(() => {});
				}
				return {
					ok: false,
					code: 'storage_error',
					message: getLocalizedErrorMessage('storage_error'),
				};
			}
			this.applyActiveVerification(key, deviceId, result.data, now);

			// 새 키 교체 활성화 및 저장 성공 이후에만 이전 키의 기기 슬롯을 best-effort로 해제
			if (prevKey && prevActivationId) {
				await this.client.deactivate(prevKey, prevActivationId).catch(() => {
					// 이전 키가 이미 만료·해제되었거나 오프라인이어도 새 키 활성화를 유지
				});
			}

			return { ok: true };
		} finally {
			this.isBusy = false;
		}
	}

	/**
	 * 저장된 라이선스 키의 상태를 Polar.sh에서 다시 검증합니다.
	 */
	async revalidate(options?: { silent?: boolean }): Promise<LicenseActionResult> {
		const key = this.getStoredKey();
		if (!key) {
			return {
				ok: false,
				code: 'empty_key',
				message: getLocalizedErrorMessage('empty_key'),
			};
		}

		if (this.isBusy) {
			return {
				ok: false,
				code: 'unknown',
				message: options?.silent ? undefined : t('settings.misc.license.refreshingBtn'),
			};
		}

		this.isBusy = true;
		try {
			const now = Date.now();
			const existingCache = this.readCache();
			const deviceId = this.getOrCreateDeviceId();
			const fingerprint = computeKeyFingerprint(key);
			const hasMatchingCache = Boolean(existingCache && existingCache.keyFingerprint === fingerprint);
			const activationId = hasMatchingCache ? existingCache!.activationId : null;

			const result = await this.client.validate(key, activationId);

			if (result.ok) {
				this.applyActiveVerification(key, deviceId, result.data, now);
				return { ok: true };
			}

			// 명확한 종결 오류(invalid_key, revoked_or_expired)가 아닌 일시 오류·네트워크 장애는 30일 오프라인 유예 보호
			const isTerminalError =
				result.code === 'invalid_key' || result.code === 'revoked_or_expired';

			if (!isTerminalError) {
				// 이 볼트에서 활성화한 적 없는 공유 키가 캐시·activation_id 누락으로 거절되면 캐시를 오염시키지 않고 inactive 유지
				if (!hasMatchingCache && !activationId) {
					const lowerDetail = (result.detail ?? '').toLowerCase();
					const isActivationRequired =
						result.code === 'unknown' ||
						result.code === 'activation_limit' ||
						lowerDetail.includes('activation');
					if (isActivationRequired) {
						this.activationRequiredForFingerprint = fingerprint;
					}
					setEntitlementState({
						tier: 'free',
						status: 'inactive',
						enabledFeatures: new Set<ProFeatureId>(),
						releasedFeatures: new Set<ProFeatureId>(PRODUCTION_RELEASED_FEATURES),
						expiresAt: null,
						verifiedAt: null,
						maskedKey: maskLicenseKey(key),
						isOfflineGrace: false,
						graceDaysRemaining: null,
						activationsCount: null,
						limitActivations: null,
						lastErrorCode: null,
					});
					return {
						ok: false,
						code: result.code,
						message: getLocalizedErrorMessage(result.code),
					};
				}

				const canUseGrace =
					hasMatchingCache &&
					existingCache &&
					existingCache.status === 'active' &&
					existingCache.verifiedAt !== null &&
					existingCache.verifiedAt <= now + CLOCK_SKEW_TOLERANCE_MS &&
					(existingCache.expiresAt === null || existingCache.expiresAt > now) &&
					now - existingCache.verifiedAt <= OFFLINE_GRACE_MS;

				if (canUseGrace && existingCache && existingCache.verifiedAt !== null) {
					setEntitlementState({
						tier: 'pro',
						status: 'active',
						enabledFeatures: new Set<ProFeatureId>(ALL_PRO_FEATURES),
						releasedFeatures: new Set<ProFeatureId>(PRODUCTION_RELEASED_FEATURES),
						expiresAt: existingCache.expiresAt,
						verifiedAt: existingCache.verifiedAt,
						maskedKey: maskLicenseKey(key),
						isOfflineGrace: true,
						graceDaysRemaining: calculateGraceDaysRemaining(existingCache.verifiedAt, now),
						activationsCount: existingCache.activationsCount,
						limitActivations: existingCache.limitActivations,
						lastErrorCode: result.code,
					});
				} else {
					setEntitlementState({
						tier: 'free',
						status: 'expired',
						enabledFeatures: new Set<ProFeatureId>(),
						releasedFeatures: new Set<ProFeatureId>(PRODUCTION_RELEASED_FEATURES),
						expiresAt: existingCache?.expiresAt ?? null,
						verifiedAt: existingCache?.verifiedAt ?? null,
						maskedKey: maskLicenseKey(key),
						isOfflineGrace: false,
						graceDaysRemaining: 0,
						activationsCount: existingCache?.activationsCount ?? null,
						limitActivations: existingCache?.limitActivations ?? null,
						lastErrorCode: result.code,
					});
				}

				return {
					ok: false,
					code: result.code,
					message: getLocalizedErrorMessage(result.code),
				};
			}

			// 명확한 무효/취소/만료 응답 시 즉시 비활성화
			const nextStatus: LicenseStatus =
				result.code === 'revoked_or_expired' ? 'expired' : 'invalid';
			const prevVerifiedAt = hasMatchingCache ? (existingCache?.verifiedAt ?? null) : null;
			const prevExpiresAt = hasMatchingCache ? (existingCache?.expiresAt ?? null) : null;
			const prevActivationsCount = hasMatchingCache ? (existingCache?.activationsCount ?? null) : null;
			const prevLimitActivations = hasMatchingCache ? (existingCache?.limitActivations ?? null) : null;
			this.writeCache({
				deviceId,
				activationId,
				keyFingerprint: fingerprint,
				status: nextStatus,
				verifiedAt: prevVerifiedAt,
				expiresAt: prevExpiresAt,
				activationsCount: prevActivationsCount,
				limitActivations: prevLimitActivations,
			});

			setEntitlementState({
				tier: 'free',
				status: nextStatus,
				enabledFeatures: new Set<ProFeatureId>(),
				releasedFeatures: new Set<ProFeatureId>(PRODUCTION_RELEASED_FEATURES),
				expiresAt: prevExpiresAt,
				verifiedAt: prevVerifiedAt,
				maskedKey: maskLicenseKey(key),
				isOfflineGrace: false,
				graceDaysRemaining: 0,
				activationsCount: prevActivationsCount,
				limitActivations: prevLimitActivations,
				lastErrorCode: result.code,
			});

			return {
				ok: false,
				code: result.code,
				message: getLocalizedErrorMessage(result.code),
			};
		} finally {
			this.isBusy = false;
		}
	}

	/**
	 * 현재 기기의 라이선스 인증을 해제하고 저장된 키와 로컬 캐시를 제거합니다.
	 * 서버 해제 실패 시 forceLocalOnError=true로 로컬만 강제 해제할 수 있습니다.
	 */
	async deactivate(options?: { forceLocalOnError?: boolean }): Promise<LicenseActionResult> {
		if (this.isBusy) {
			return { ok: false, code: 'unknown', message: t('proUpgrade.errorUnknown') };
		}

		this.isBusy = true;
		try {
			const key = this.getStoredKey();
			const cache = this.readCache();
			const fingerprint = key ? computeKeyFingerprint(key) : '';
			const activationId =
				key && cache && cache.keyFingerprint === fingerprint ? cache.activationId : null;

			if (key && activationId) {
				const res = await this.client.deactivate(key, activationId);
				if (!res.ok && !options?.forceLocalOnError) {
					const errorCode = res.code ?? 'unknown';
					return {
						ok: false,
						code: errorCode,
						message: getLocalizedErrorMessage(errorCode),
					};
				}
			}

			this.activationRequiredForFingerprint = null;
			this.saveStoredKey('');
			this.clearCache();
			resetEntitlementState();
			return { ok: true };
		} finally {
			this.isBusy = false;
		}
	}

	/** 타이머 및 전역 이벤트 리스너를 정리합니다. */
	destroy(): void {
		this.destroyed = true;
		if (this.backgroundTimer !== null && typeof window !== 'undefined') {
			window.clearInterval(this.backgroundTimer);
			this.backgroundTimer = null;
		}
		if (this.onlineHandler && typeof window !== 'undefined') {
			window.removeEventListener('online', this.onlineHandler);
			this.onlineHandler = null;
		}
	}

	private applyActiveVerification(
		key: string,
		deviceId: string,
		data: PolarLicenseApiData,
		now: number,
	): void {
		this.activationRequiredForFingerprint = null;
		const fingerprint = computeKeyFingerprint(key);
		this.writeCache({
			deviceId,
			activationId: data.activationId,
			keyFingerprint: fingerprint,
			status: 'active',
			verifiedAt: now,
			expiresAt: data.expiresAt,
			activationsCount: data.activationsCount,
			limitActivations: data.limitActivations,
		});

		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set<ProFeatureId>(ALL_PRO_FEATURES),
			releasedFeatures: new Set<ProFeatureId>(PRODUCTION_RELEASED_FEATURES),
			expiresAt: data.expiresAt,
			verifiedAt: now,
			maskedKey: maskLicenseKey(key),
			isOfflineGrace: false,
			graceDaysRemaining: calculateGraceDaysRemaining(now, now),
			activationsCount: data.activationsCount,
			limitActivations: data.limitActivations,
			lastErrorCode: null,
		});
	}
}

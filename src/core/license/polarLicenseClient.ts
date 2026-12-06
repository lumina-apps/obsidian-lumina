import { requestUrl, type RequestUrlResponse } from 'obsidian';
import type { LicenseErrorCode } from '../../shared/types/entitlement.types';
import { debugLogger } from '../../shared/debugLogger';
import { normalizeError } from '../../shared/utils/errorUtils';
import { getPolarConfig, type PolarLicenseConfig } from './polarConfig';

/** Polar.sh 라이선스 키 검증/활성화 API 응답 데이터 */
export interface PolarLicenseApiData {
	/** 활성화 인스턴스 ID (활성화 엔드포인트 또는 activation 객체에서 추출) */
	activationId: string | null;
	/** Polar 라이선스 상태 ('granted' | 'disabled' | 'revoked' 등) */
	status: string;
	/** 만료 시각 (Unix ms, 무기한이면 null) */
	expiresAt: number | null;
	/** 현재 활성화된 기기 수 */
	activationsCount: number | null;
	/** 허용된 최대 기기 수 */
	limitActivations: number | null;
}

/** Polar.sh 라이선스 클라이언트 호출 결과 */
export type PolarLicenseApiResult =
	| { ok: true; data: PolarLicenseApiData }
	| { ok: false; code: LicenseErrorCode; detail?: string; status?: number };

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readString(obj: Record<string, unknown>, key: string): string | null {
	const value = obj[key];
	return typeof value === 'string' && value.length > 0 ? value : null;
}

function readNumber(obj: Record<string, unknown>, key: string): number | null {
	const value = obj[key];
	return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function parseTimestamp(raw: string | null): number | null {
	if (!raw) return null;
	const parsed = Date.parse(raw);
	return Number.isFinite(parsed) ? parsed : null;
}

function safeParseResponseJson(response: RequestUrlResponse): Record<string, unknown> | null {
	try {
		if (typeof response.text === 'string' && response.text.trim().length > 0) {
			const parsed: unknown = JSON.parse(response.text);
			return isRecord(parsed) ? parsed : null;
		}
	} catch {
		// text가 JSON이 아닌 경우 response.json 폴백 시도
	}
	try {
		const jsonVal: unknown = response.json;
		return isRecord(jsonVal) ? jsonVal : null;
	} catch {
		return null;
	}
}

function extractErrorDetail(payload: Record<string, unknown> | null): string {
	if (!payload) return '';
	const detail = payload.detail;
	if (typeof detail === 'string') return detail;
	if (Array.isArray(detail) && detail.length > 0) {
		const first: unknown = detail[0];
		if (isRecord(first) && typeof first.msg === 'string') {
			return first.msg;
		}
	}
	const message = payload.message ?? payload.error_description ?? payload.error;
	return typeof message === 'string' ? message : '';
}

function mapHttpError(status: number, detail: string): LicenseErrorCode {
	const lower = detail.toLowerCase();
	if (status === 403) {
		// Polar /activate 및 /validate의 403은 기기 수 초과 외에도 취소·비활성화·만료·활성화 누락 등 다양한 사유로 반환됨
		if (
			lower.includes('revoked') ||
			lower.includes('disabled') ||
			lower.includes('expired') ||
			lower.includes('not granted') ||
			lower.includes('usage')
		) {
			return 'revoked_or_expired';
		}
		if (lower.includes('invalid') || lower.includes('not valid') || lower.includes('not found')) {
			return 'invalid_key';
		}
		if (
			lower.includes('activation limit') ||
			lower.includes('limit reached') ||
			lower.includes('maximum') ||
			lower.includes('too many') ||
			lower.includes('limit')
		) {
			return 'activation_limit';
		}
		return 'unknown';
	}
	if (status === 404) return 'invalid_key';
	if (status === 422 || status === 400) {
		if (lower.includes('organization_id')) return 'config_missing';
		if (
			lower.includes('activation_id') ||
			lower.includes('requires an activation') ||
			lower.includes('activation required') ||
			lower.includes('must be activated')
		) {
			return 'unknown';
		}
		if (
			lower.includes('revoked') ||
			lower.includes('disabled') ||
			lower.includes('expired') ||
			lower.includes('not granted') ||
			lower.includes('usage')
		) {
			return 'revoked_or_expired';
		}
		if (
			lower.includes('invalid') ||
			lower.includes('not valid') ||
			lower.includes('not found') ||
			lower.includes('license key')
		) {
			return 'invalid_key';
		}
		return 'unknown';
	}
	if (status >= 500 || status === 429 || status === 408) return 'network_error';
	return 'unknown';
}

function parseLicensePayload(
	payload: Record<string, unknown> | null,
	fallbackActivationId: string | null = null,
): PolarLicenseApiData {
	if (!payload) {
		return {
			activationId: fallbackActivationId,
			status: 'granted',
			expiresAt: null,
			activationsCount: null,
			limitActivations: null,
		};
	}

	const nestedLicenseKey = isRecord(payload.license_key) ? payload.license_key : null;
	const nestedActivation = isRecord(payload.activation) ? payload.activation : null;

	// activate 응답은 루트 id가 activation ID이고 license_key 하위에 키 정보가 포함됨
	const activationId =
		readString(payload, 'activation_id') ??
		(nestedActivation ? readString(nestedActivation, 'id') : null) ??
		(nestedLicenseKey ? readString(payload, 'id') : null) ??
		fallbackActivationId;

	const source = nestedLicenseKey ?? payload;
	const status = readString(source, 'status') ?? 'granted';
	const expiresAt = parseTimestamp(readString(source, 'expires_at'));
	const activationsCount =
		readNumber(source, 'activations_count') ??
		(Array.isArray(source.activations) ? source.activations.length : null);
	const limitActivations = readNumber(source, 'limit_activations');

	return {
		activationId,
		status,
		expiresAt,
		activationsCount,
		limitActivations,
	};
}

/**
 * Polar.sh Public Customer Portal API 경량 클라이언트.
 * Secret Access Token 없이 organization_id만 사용하여 클라이언트에서 안전하게 호출합니다.
 */
export class PolarLicenseClient {
	private readonly configProvider: () => PolarLicenseConfig;

	constructor(configProvider: () => PolarLicenseConfig = getPolarConfig) {
		this.configProvider = configProvider;
	}

	/**
	 * 라이선스 키를 현재 기기에 활성화합니다.
	 * Polar 측에 기기 수 제한이 미설정(403 does not support activations)인 경우 validate로 자동 폴백합니다.
	 */
	async activate(
		key: string,
		label: string,
		meta?: Record<string, string>,
	): Promise<PolarLicenseApiResult> {
		const config = this.configProvider();
		if (!config.organizationId.trim()) {
			return { ok: false, code: 'config_missing', detail: 'Missing Polar organization_id' };
		}

		const body: Record<string, unknown> = {
			key,
			organization_id: config.organizationId,
			label,
		};
		if (meta && Object.keys(meta).length > 0) {
			body.meta = meta;
		}

		const result = await this.postJson(
			`${config.apiBaseUrl}/v1/customer-portal/license-keys/activate`,
			body,
		);

		// 활성화 한도가 없는 상품은 activate 대신 validate로 검증
		if (
			!result.ok &&
			result.status === 403 &&
			result.detail?.toLowerCase().includes('does not support activations')
		) {
			return this.validate(key, null);
		}

		return result;
	}

	/**
	 * 라이선스 키(및 선택적 activation_id)의 유효성을 검증합니다.
	 */
	async validate(key: string, activationId?: string | null): Promise<PolarLicenseApiResult> {
		const config = this.configProvider();
		if (!config.organizationId.trim()) {
			return { ok: false, code: 'config_missing', detail: 'Missing Polar organization_id' };
		}

		const body: Record<string, unknown> = {
			key,
			organization_id: config.organizationId,
		};
		if (activationId) {
			body.activation_id = activationId;
		}

		return this.postJson(
			`${config.apiBaseUrl}/v1/customer-portal/license-keys/validate`,
			body,
			activationId ?? null,
		);
	}

	/**
	 * 현재 기기의 라이선스 활성화 슬롯을 해제합니다.
	 */
	async deactivate(
		key: string,
		activationId: string,
	): Promise<{ ok: boolean; code?: LicenseErrorCode; detail?: string }> {
		const config = this.configProvider();
		if (!config.organizationId.trim()) {
			return { ok: false, code: 'config_missing', detail: 'Missing Polar organization_id' };
		}

		try {
			const response = await requestUrl({
				url: `${config.apiBaseUrl}/v1/customer-portal/license-keys/deactivate`,
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					key,
					organization_id: config.organizationId,
					activation_id: activationId,
				}),
				throw: false,
			});

			if (response.status >= 200 && response.status < 300) {
				return { ok: true };
			}

			const payload = safeParseResponseJson(response);
			const detail = extractErrorDetail(payload);
			return {
				ok: false,
				code: mapHttpError(response.status, detail),
				detail,
			};
		} catch (err: unknown) {
			debugLogger.logWarn('license', `Polar deactivate request failed: ${normalizeError(err).message}`);
			return { ok: false, code: 'network_error', detail: normalizeError(err).message };
		}
	}

	private async postJson(
		url: string,
		body: Record<string, unknown>,
		fallbackActivationId: string | null = null,
	): Promise<PolarLicenseApiResult> {
		try {
			const response = await requestUrl({
				url,
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify(body),
				throw: false,
			});

			const payload = safeParseResponseJson(response);

			if (response.status >= 200 && response.status < 300) {
				const data = parseLicensePayload(payload, fallbackActivationId);
				if (data.status !== 'granted') {
					return {
						ok: false,
						code: 'revoked_or_expired',
						detail: `License status is ${data.status}`,
						status: response.status,
					};
				}
				if (data.expiresAt !== null && data.expiresAt <= Date.now()) {
					return {
						ok: false,
						code: 'revoked_or_expired',
						detail: 'License key has expired',
						status: response.status,
					};
				}
				return { ok: true, data };
			}

			const detail = extractErrorDetail(payload);
			return {
				ok: false,
				code: mapHttpError(response.status, detail),
				detail,
				status: response.status,
			};
		} catch (err: unknown) {
			debugLogger.logWarn('license', `Polar request failed: ${normalizeError(err).message}`);
			return {
				ok: false,
				code: 'network_error',
				detail: normalizeError(err).message,
			};
		}
	}
}

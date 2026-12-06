/**
 * polarConfig.test.ts
 *
 * 프로덕션 및 개발 샌드박스 환경에서의 Polar.sh 연동 설정(getPolarConfig) 분기를 검증합니다.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { getPolarConfig, POLAR_PROD_CONFIG } from './polarConfig';

const SANDBOX_KEYS = [
	'__LUMINA_POLAR_SANDBOX__',
	'__LUMINA_POLAR_SANDBOX_ORG_ID__',
	'__LUMINA_POLAR_SANDBOX_CHECKOUT_URL__',
	'__LUMINA_POLAR_SANDBOX_PORTAL_URL__',
] as const;

describe('getPolarConfig', () => {
	afterEach(() => {
		const g = globalThis as Record<string, unknown>;
		for (const key of SANDBOX_KEYS) {
			delete g[key];
		}
	});

	it('기본 프로덕션 빌드에서는 POLAR_PROD_CONFIG를 반환한다', () => {
		const config = getPolarConfig();
		expect(config).toEqual(POLAR_PROD_CONFIG);
		expect(config.isSandbox).toBe(false);
		expect(config.apiBaseUrl).toBe('https://api.polar.sh');
	});

	it('샌드박스 플래그 활성 시 기본 폴백 URL 및 지정된 샌드박스 URL·조직 ID를 반환한다', () => {
		const g = globalThis as Record<string, unknown>;
		g.__LUMINA_POLAR_SANDBOX__ = true;

		// 1) 조직 ID·URL 미지정 시 기본 샌드박스 폴백 URL 사용
		const fallbackCfg = getPolarConfig();
		expect(fallbackCfg).toEqual({
			apiBaseUrl: 'https://sandbox-api.polar.sh',
			organizationId: '',
			checkoutUrl: 'https://sandbox.polar.sh',
			portalUrl: 'https://sandbox.polar.sh',
			isSandbox: true,
		});

		// 2) 커스텀 샌드박스 조직 ID 및 결제·포털 URL 지정 시 해당 값 반영
		g.__LUMINA_POLAR_SANDBOX_ORG_ID__ = 'sandbox-org-123';
		g.__LUMINA_POLAR_SANDBOX_CHECKOUT_URL__ = 'https://sandbox.polar.sh/checkout/test';
		g.__LUMINA_POLAR_SANDBOX_PORTAL_URL__ = 'https://sandbox.polar.sh/portal/test';

		const customCfg = getPolarConfig();
		expect(customCfg).toEqual({
			apiBaseUrl: 'https://sandbox-api.polar.sh',
			organizationId: 'sandbox-org-123',
			checkoutUrl: 'https://sandbox.polar.sh/checkout/test',
			portalUrl: 'https://sandbox.polar.sh/portal/test',
			isSandbox: true,
		});
	});
});

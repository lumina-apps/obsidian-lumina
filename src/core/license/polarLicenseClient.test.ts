import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { requestUrl } from 'obsidian';
import { PolarLicenseClient } from './polarLicenseClient';
import type { PolarLicenseConfig } from './polarConfig';

const TEST_CONFIG: PolarLicenseConfig = {
	apiBaseUrl: 'https://sandbox-api.polar.sh',
	organizationId: 'org-uuid-1234',
	checkoutUrl: 'https://sandbox.polar.sh/buy/pro',
	portalUrl: 'https://sandbox.polar.sh/org/portal',
	isSandbox: true,
};

function makeResponse(status: number, body: unknown) {
	const text = body === null || body === undefined ? '' : JSON.stringify(body);
	return {
		status,
		headers: {},
		text,
		json: body,
		arrayBuffer: new ArrayBuffer(0),
	};
}

describe('PolarLicenseClient', () => {
	let client: PolarLicenseClient;

	beforeEach(() => {
		vi.clearAllMocks();
		client = new PolarLicenseClient(() => TEST_CONFIG);
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	it('organizationId가 비어 있으면 네트워크 호출 없이 config_missing을 반환한다', async () => {
		const reqSpy = vi.mocked(requestUrl);
		const emptyClient = new PolarLicenseClient(() => ({ ...TEST_CONFIG, organizationId: '  ' }));

		const res = await emptyClient.activate('LUMI-1234', 'Desktop');
		expect(res).toEqual({ ok: false, code: 'config_missing', detail: 'Missing Polar organization_id' });
		expect(reqSpy).not.toHaveBeenCalled();
	});

	it('activate 성공 시 중첩 license_key 응답을 파싱해 activationId와 기기 수를 반환한다', async () => {
		vi.mocked(requestUrl).mockResolvedValueOnce(
			makeResponse(200, {
				id: 'act_999',
				label: 'Obsidian Desktop (macOS)',
				license_key: {
					status: 'granted',
					expires_at: null,
					activations_count: 1,
					limit_activations: 3,
				},
			}),
		);

		const res = await client.activate('LUMI-KEY-1', 'Obsidian Desktop (macOS)', { platform: 'macOS' });
		expect(res.ok).toBe(true);
		if (res.ok) {
			expect(res.data).toEqual({
				activationId: 'act_999',
				status: 'granted',
				expiresAt: null,
				activationsCount: 1,
				limitActivations: 3,
			});
		}
	});

	it('activate에서 403 활성화 미지원 응답을 받으면 validate로 자동 폴백한다', async () => {
		const reqSpy = vi.mocked(requestUrl);
		reqSpy
			.mockResolvedValueOnce(
				makeResponse(403, { detail: 'This license key does not support activations.' }),
			)
			.mockResolvedValueOnce(
				makeResponse(200, {
					id: 'lic_111',
					status: 'granted',
					expires_at: null,
					activations_count: 0,
					limit_activations: null,
				}),
			);

		const res = await client.activate('LUMI-UNBOUNDED', 'Desktop');
		expect(reqSpy).toHaveBeenCalledTimes(2);
		expect(res.ok).toBe(true);
		if (res.ok) {
			expect(res.data.activationId).toBeNull();
			expect(res.data.status).toBe('granted');
		}
	});

	it('403 한도 초과, 404 키 없음, 422 만료/취소, 500 및 네트워크 예외를 정확히 매핑한다', async () => {
		const reqSpy = vi.mocked(requestUrl);

		reqSpy.mockResolvedValueOnce(makeResponse(403, { detail: 'Activation limit reached' }));
		expect(await client.activate('K', 'L')).toMatchObject({ ok: false, code: 'activation_limit' });

		reqSpy.mockResolvedValueOnce(makeResponse(403, { detail: 'License key has been revoked' }));
		expect(await client.activate('K', 'L')).toMatchObject({ ok: false, code: 'revoked_or_expired' });

		reqSpy.mockResolvedValueOnce(makeResponse(403, { detail: 'License key is disabled' }));
		expect(await client.activate('K', 'L')).toMatchObject({ ok: false, code: 'revoked_or_expired' });

		reqSpy.mockResolvedValueOnce(makeResponse(403, { detail: 'License key has expired' }));
		expect(await client.activate('K', 'L')).toMatchObject({ ok: false, code: 'revoked_or_expired' });

		reqSpy.mockResolvedValueOnce(makeResponse(403, { detail: 'License key requires an activation.' }));
		expect(await client.validate('K')).toMatchObject({ ok: false, code: 'unknown' });

		reqSpy.mockResolvedValueOnce(makeResponse(422, { detail: 'activation_id is required' }));
		expect(await client.validate('K')).toMatchObject({ ok: false, code: 'unknown' });

		reqSpy.mockResolvedValueOnce(makeResponse(404, { detail: 'Not found' }));
		expect(await client.validate('K')).toMatchObject({ ok: false, code: 'invalid_key' });

		reqSpy.mockResolvedValueOnce(makeResponse(422, { detail: 'Revoked' }));
		expect(await client.validate('K')).toMatchObject({ ok: false, code: 'revoked_or_expired' });

		reqSpy.mockResolvedValueOnce(
			makeResponse(422, { detail: [{ msg: 'Invalid license key format' }] }),
		);
		expect(await client.activate('BAD', 'L')).toMatchObject({ ok: false, code: 'invalid_key' });

		reqSpy.mockResolvedValueOnce(makeResponse(422, { detail: 'Field required' }));
		expect(await client.validate('K')).toMatchObject({ ok: false, code: 'unknown' });

		reqSpy.mockResolvedValueOnce(makeResponse(503, { detail: 'Upstream error' }));
		expect(await client.validate('K')).toMatchObject({ ok: false, code: 'network_error' });

		reqSpy.mockRejectedValueOnce(new Error('ERR_INTERNET_DISCONNECTED'));
		expect(await client.validate('K')).toMatchObject({ ok: false, code: 'network_error' });
	});

	it('activations_count가 누락되거나 activations 배열만 반환되는 응답을 안전하게 파싱한다', async () => {
		const reqSpy = vi.mocked(requestUrl);

		reqSpy.mockResolvedValueOnce(
			makeResponse(200, {
				status: 'granted',
				expires_at: null,
				limit_activations: 3,
			}),
		);
		const missingCountRes = await client.validate('K', 'act_1');
		expect(missingCountRes.ok).toBe(true);
		if (missingCountRes.ok) {
			expect(missingCountRes.data.activationsCount).toBeNull();
			expect(missingCountRes.data.limitActivations).toBe(3);
		}

		reqSpy.mockResolvedValueOnce(
			makeResponse(200, {
				status: 'granted',
				expires_at: null,
				limit_activations: 5,
				activations: [{ id: 'a1' }, { id: 'a2' }],
			}),
		);
		const arrayFallbackRes = await client.validate('K', 'act_1');
		expect(arrayFallbackRes.ok).toBe(true);
		if (arrayFallbackRes.ok) {
			expect(arrayFallbackRes.data.activationsCount).toBe(2);
			expect(arrayFallbackRes.data.limitActivations).toBe(5);
		}
	});

	it('validate가 200이어도 status가 revoked이거나 expires_at이 지났으면 revoked_or_expired를 반환한다', async () => {
		const reqSpy = vi.mocked(requestUrl);

		reqSpy.mockResolvedValueOnce(makeResponse(200, { status: 'revoked', expires_at: null }));
		expect(await client.validate('K')).toMatchObject({ ok: false, code: 'revoked_or_expired' });

		reqSpy.mockResolvedValueOnce(
			makeResponse(200, { status: 'granted', expires_at: '2020-01-01T00:00:00Z' }),
		);
		expect(await client.validate('K')).toMatchObject({ ok: false, code: 'revoked_or_expired' });
	});

	it('deactivate 204 No Content 및 오류 응답을 올바르게 처리한다', async () => {
		const reqSpy = vi.mocked(requestUrl);
		reqSpy.mockResolvedValueOnce(makeResponse(204, null));
		expect(await client.deactivate('K', 'act_1')).toEqual({ ok: true });

		reqSpy.mockResolvedValueOnce(makeResponse(404, { detail: 'Activation not found' }));
		expect(await client.deactivate('K', 'act_missing')).toMatchObject({
			ok: false,
			code: 'invalid_key',
		});
	});
});

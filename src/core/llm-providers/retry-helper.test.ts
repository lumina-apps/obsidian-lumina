import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
	extractHttpStatus,
	extractRetryAfterMs,
	isTransientHttpError,
	waitWithAbort,
	withHttpRetry,
} from './retry-helper';

describe('retry-helper', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it('extractHttpStatus는 status 필드와 에러 메시지에서 상태 코드를 정확히 추출한다', () => {
		expect(extractHttpStatus({ status: 429 })).toBe(429);
		expect(extractHttpStatus({ status: '503' })).toBe(503);
		expect(extractHttpStatus(new Error('OpenAI Error (HTTP 502): Bad Gateway'))).toBe(502);
		expect(extractHttpStatus(new Error('Request failed, status 429'))).toBe(429);
		expect(extractHttpStatus(new Error('Invalid json response'))).toBeUndefined();
	});

	it('extractRetryAfterMs는 숫자(초), HTTP-date, 직접 지정 ms를 읽고 상한을 적용한다', () => {
		expect(extractRetryAfterMs({ retryAfterMs: 2500 })).toBe(2500);
		expect(extractRetryAfterMs({ headers: { 'Retry-After': '3' } })).toBe(3000);
		expect(extractRetryAfterMs({ headers: { 'retry-after': '120' } }, 15000)).toBe(15000);

		const headersMap = new Headers({ 'Retry-After': '2.5' });
		expect(extractRetryAfterMs({ headers: headersMap })).toBe(2500);

		const futureDate = new Date(Date.now() + 4000).toUTCString();
		const parsedDateMs = extractRetryAfterMs({ headers: { 'Retry-After': futureDate } });
		expect(parsedDateMs).toBeGreaterThan(2000);
		expect(parsedDateMs).toBeLessThanOrEqual(5000);
	});

	it('isTransientHttpError는 429/5xx/네트워크 오류만 재시도 대상으로 판별하고 4xx/Abort/Timeout은 제외한다', () => {
		expect(isTransientHttpError({ status: 429 })).toBe(true);
		expect(isTransientHttpError({ status: 429 }, { retryOnRateLimit: false })).toBe(false);
		expect(isTransientHttpError({ status: 408 })).toBe(true);
		expect(isTransientHttpError({ status: 500 })).toBe(true);
		expect(isTransientHttpError({ status: 502 })).toBe(true);
		expect(isTransientHttpError({ status: 503 })).toBe(true);
		expect(isTransientHttpError({ status: 504 })).toBe(true);
		expect(isTransientHttpError({ status: 529 })).toBe(true);
		expect(isTransientHttpError(new TypeError('Failed to fetch'))).toBe(true);
		expect(isTransientHttpError(new TypeError('Load failed'))).toBe(true);
		expect(isTransientHttpError(new TypeError("Cannot read properties of undefined (reading 'then')"))).toBe(false);
		expect(isTransientHttpError(new Error('socket hang up'))).toBe(true);

		expect(isTransientHttpError({ status: 400 })).toBe(false);
		expect(isTransientHttpError({ status: 401 })).toBe(false);
		expect(isTransientHttpError({ status: 403 })).toBe(false);
		expect(isTransientHttpError({ status: 404 })).toBe(false);
		expect(isTransientHttpError({ status: 405 })).toBe(false);
		expect(isTransientHttpError({ status: 422 })).toBe(false);
		expect(isTransientHttpError({ status: 501 })).toBe(false);

		const abortErr = new Error('Aborted');
		abortErr.name = 'AbortError';
		expect(isTransientHttpError(abortErr)).toBe(false);

		const timeoutErr = new Error('TTFT Timeout');
		timeoutErr.name = 'IdleTimeoutError';
		expect(isTransientHttpError(timeoutErr)).toBe(false);
	});

	it('withHttpRetry는 429/503 일시 오류 후 재시도해 성공하고 Retry-After 헤더를 존중한다', async () => {
		vi.useFakeTimers();
		const fn = vi.fn()
			.mockRejectedValueOnce({ status: 429, headers: { 'Retry-After': '2' } })
			.mockRejectedValueOnce({ status: 503, message: 'Service Unavailable' })
			.mockResolvedValueOnce('ok');

		const promise = withHttpRetry(fn, { baseDelayMs: 500, maxDelayMs: 10_000 });

		await vi.advanceTimersByTimeAsync(2000);
		expect(fn).toHaveBeenCalledTimes(2);

		await vi.advanceTimersByTimeAsync(1500);
		await expect(promise).resolves.toBe('ok');
		expect(fn).toHaveBeenCalledTimes(3);
	});

	it('withHttpRetry는 shouldRetry=false 또는 401 오류 시 재시도하지 않고 즉시 실패한다', async () => {
		const fn = vi.fn().mockRejectedValue({ status: 500, message: 'Schema unsupported' });
		await expect(
			withHttpRetry(fn, {
				baseDelayMs: 1000,
				shouldRetry: () => false,
			}),
		).rejects.toMatchObject({ status: 500 });
		expect(fn).toHaveBeenCalledTimes(1);

		const fn401 = vi.fn().mockRejectedValue({ status: 401, message: 'Unauthorized' });
		await expect(withHttpRetry(fn401, { baseDelayMs: 1000 })).rejects.toMatchObject({ status: 401 });
		expect(fn401).toHaveBeenCalledTimes(1);

		const fn501 = vi.fn().mockRejectedValue({ status: 501, message: 'Not Implemented' });
		await expect(withHttpRetry(fn501, { baseDelayMs: 1000 })).rejects.toMatchObject({ status: 501 });
		expect(fn501).toHaveBeenCalledTimes(1);
	});

	it('waitWithAbort 및 withHttpRetry는 백오프 대기 중 AbortSignal이 울리면 즉시 중단한다', async () => {
		vi.useFakeTimers();
		const controller = new AbortController();

		const waitPromise = waitWithAbort(5000, controller.signal);
		const expectReject = expect(waitPromise).rejects.toMatchObject({ name: 'AbortError' });
		controller.abort();
		await expectReject;

		const ctrl2 = new AbortController();
		const fn = vi.fn().mockRejectedValue({ status: 429, message: 'Rate limit' });
		const retryPromise = withHttpRetry(fn, { baseDelayMs: 5000, signal: ctrl2.signal });
		const expectRetryReject = expect(retryPromise).rejects.toMatchObject({ name: 'AbortError' });

		await Promise.resolve();
		ctrl2.abort();
		await expectRetryReject;
		expect(fn).toHaveBeenCalledTimes(1);
	});
});

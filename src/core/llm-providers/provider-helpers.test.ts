/**
 * provider-helpers.test.ts
 * LLM REST API Provider용 공통 헬퍼 함수 검증
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { RequestUrlResponse } from 'obsidian';

// ── Obsidian 의존성 모킹 ──
const { mockRequestUrl, mockPlatform } = vi.hoisted(() => ({
	mockRequestUrl: vi.fn(),
	mockPlatform: { isMobile: false },
}));
vi.mock('obsidian', () => ({
	Platform: mockPlatform,
	requestUrl: (...args: unknown[]) => mockRequestUrl(...args),
}));

import {
	IdleTimeoutController,
	DEFAULT_NON_STREAMING_MIN_TIMEOUT_MS,
	resolveNonStreamingTimeoutMs,
	requestUrlWithAbort,
	raiseApiError,
	readStreamLines,
	isMobileStreamingCorsFallbackError,
	isStreamingCorsFallbackError,
} from './provider-helpers';
import { withHttpRetry } from './retry-helper';

beforeEach(() => {
	mockRequestUrl.mockReset();
});

describe('IdleTimeoutController', () => {
	afterEach(() => {
		vi.useRealTimers();
		vi.restoreAllMocks();
	});

	it('should create an AbortController and expose its signal', () => {
		const ctrl = new IdleTimeoutController(undefined, undefined, undefined);

		expect(ctrl.signal).toBeInstanceOf(AbortSignal);
		expect(ctrl.signal.aborted).toBe(false);
	});

	it('should abort when user signal is already aborted', () => {
		const controller = new AbortController();
		controller.abort();

		const idleCtrl = new IdleTimeoutController(controller.signal, undefined, undefined);
		expect(idleCtrl.signal.aborted).toBe(true);
	});

	it('should link user abort signal to internal controller', () => {
		const userController = new AbortController();

		const idleCtrl = new IdleTimeoutController(userController.signal, undefined, undefined);

		userController.abort();
		expect(idleCtrl.signal.aborted).toBe(true);
	});

	it('should throw IdleTimeoutError when TTFT timeout fires', async () => {
		vi.useFakeTimers();
		const ctrl = new IdleTimeoutController(undefined, 5000, undefined); // 5s TTFT

		const runPromise = ctrl.run(async () => {
			return new Promise<unknown>((_resolve, reject) => {
				ctrl.signal.addEventListener('abort', () => {
					const reason = ctrl.signal.reason;
					reject(reason instanceof Error ? reason : new Error('Aborted'));
				}, { once: true });
			});
		});
		// Pre-attach a handler so the rejection is not flagged as unhandled
		// while we advance the fake timers.
		runPromise.catch(() => {});

		// Advance time past the TTFT threshold
		await vi.advanceTimersByTimeAsync(6000);

		// IdleTimeoutError is identified by its error `name`, not the message
		await expect(runPromise).rejects.toMatchObject({ name: 'IdleTimeoutError' });
	});

	it('should NOT throw when TTFT completes before timeout', async () => {
		vi.useFakeTimers();
		const ctrl = new IdleTimeoutController(undefined, 5000, undefined);

		const runPromise = ctrl.run(async () => 'result');
		await vi.advanceTimersByTimeAsync(100);

		await expect(runPromise).resolves.toBe('result');
	});

	it('should reset inter-token timer on chunk received', async () => {
		vi.useFakeTimers();
		const ctrl = new IdleTimeoutController(undefined, undefined, 3000); // 3s inter-token
		let resolveFn: (v: string) => void = () => {};

		const runPromise = ctrl.run(async () => {
			return new Promise<string>((resolve, reject) => {
				resolveFn = resolve;
				ctrl.signal.addEventListener('abort', () => {
					const reason = ctrl.signal.reason;
					reject(reason instanceof Error ? reason : new Error('Aborted'));
				}, { once: true });
			});
		});

		// Chunks every 2s (under the 3s limit) keep resetting the timer — never aborts
		ctrl.onChunkReceived();
		await vi.advanceTimersByTimeAsync(2000);
		ctrl.onChunkReceived();
		await vi.advanceTimersByTimeAsync(2000);
		ctrl.onChunkReceived();

		expect(ctrl.signal.aborted).toBe(false);

		resolveFn('done');
		await expect(runPromise).resolves.toBe('done');
	});

	it('should cleanup timer on successful completion', async () => {
		vi.useFakeTimers();
		const ctrl = new IdleTimeoutController(undefined, 5000, undefined);

		const result = await ctrl.run(async () => 'success');
		expect(result).toBe('success');

		// Timer was cleaned up — advancing well past TTFT must not abort
		await vi.advanceTimersByTimeAsync(10000);
		expect(ctrl.signal.aborted).toBe(false);
	});

	it('cleanup() 호출 시 userSignal의 abort 리스너를 제거해 이후 abort가 전파되지 않는다', () => {
		const userController = new AbortController();
		const removeSpy = vi.spyOn(userController.signal, 'removeEventListener');

		const ctrl = new IdleTimeoutController(userController.signal, undefined, undefined);
		ctrl.cleanup();

		expect(removeSpy).toHaveBeenCalledWith('abort', expect.any(Function));
		userController.abort();
		expect(ctrl.signal.aborted).toBe(false);
	});
});

describe('requestUrlWithAbort', () => {
	afterEach(() => {
		mockPlatform.isMobile = false;
	});

	it('should call requestUrl with the given params when signal not aborted', async () => {
		mockRequestUrl.mockResolvedValue({ json: {}, text: '' } as RequestUrlResponse);

		await requestUrlWithAbort({ url: 'http://example.com' }, undefined);

		expect(mockRequestUrl).toHaveBeenCalledWith({ url: 'http://example.com' });
	});

	it('should throw AbortError when signal is already aborted', async () => {
		const controller = new AbortController();
		controller.abort();

		await expect(
			requestUrlWithAbort({ url: 'http://example.com' }, controller.signal),
		).rejects.toThrow('Aborted');
	});

	it('should forward requestUrl errors', async () => {
		mockRequestUrl.mockRejectedValue(new Error('Network error'));

		await expect(
			requestUrlWithAbort({ url: 'http://example.com' }),
		).rejects.toThrow('Network error');
	});

	it('모바일에서는 throw: false로 요청하고 HTTP 4xx/5xx 시 status와 본문 메타데이터를 보존해 예외를 던진다', async () => {
		mockPlatform.isMobile = true;
		mockRequestUrl.mockResolvedValue({
			status: 400,
			text: 'Bad Request Body',
			json: { error: { message: 'Invalid request' } },
			headers: { 'x-req-id': 'abc' },
		} as unknown as RequestUrlResponse);

		let caught: unknown;
		try {
			await requestUrlWithAbort({ url: 'http://example.com' }, undefined);
		} catch (err) {
			caught = err;
		}

		expect(mockRequestUrl).toHaveBeenCalledWith({ url: 'http://example.com', throw: false });
		expect(caught).toBeInstanceOf(Error);
		expect(caught).toMatchObject({
			status: 400,
			text: 'Bad Request Body',
			json: { error: { message: 'Invalid request' } },
		});
	});

	it('모바일에서도 HTTP 200 응답이면 정상 반환한다', async () => {
		mockPlatform.isMobile = true;
		const res = { status: 200, text: '{"ok":true}', json: { ok: true }, headers: {} } as unknown as RequestUrlResponse;
		mockRequestUrl.mockResolvedValue(res);

		await expect(requestUrlWithAbort({ url: 'http://example.com' }, undefined)).resolves.toBe(res);
		expect(mockRequestUrl).toHaveBeenCalledWith({ url: 'http://example.com', throw: false });
	});

	it('모바일에서 비-JSON HTML 502 응답(signal 없음) 시 SyntaxError로 변질되지 않고 상태/본문/헤더를 보존한다', async () => {
		mockPlatform.isMobile = true;
		const htmlBody = '<html><body>502 Bad Gateway</body></html>';
		const headers = { 'content-type': 'text/html', 'x-cf-ray': 'ray-123' };
		const res = { status: 502, text: htmlBody, headers } as unknown as RequestUrlResponse;
		Object.defineProperty(res, 'json', {
			get() {
				throw new SyntaxError('JSON Parse error: Unrecognized token "<"');
			},
		});
		mockRequestUrl.mockResolvedValue(res);

		let caught: unknown;
		try {
			await requestUrlWithAbort({ url: 'http://example.com' }, undefined);
		} catch (err) {
			caught = err;
		}

		expect(caught).toBeInstanceOf(Error);
		expect(caught).not.toBeInstanceOf(SyntaxError);
		expect(caught).toMatchObject({
			status: 502,
			text: htmlBody,
			headers,
			json: undefined,
		});
	});

	it('모바일에서 비-JSON HTML 502 응답(signal 있음) 시 SyntaxError로 변질되지 않고 상태/본문/헤더를 보존한다', async () => {
		mockPlatform.isMobile = true;
		const htmlBody = '<html><body>502 Bad Gateway</body></html>';
		const headers = { 'content-type': 'text/html' };
		const res = { status: 502, text: htmlBody, headers } as unknown as RequestUrlResponse;
		Object.defineProperty(res, 'json', {
			get() {
				throw new SyntaxError('JSON Parse error: Unrecognized token "<"');
			},
		});
		mockRequestUrl.mockResolvedValue(res);
		const controller = new AbortController();

		let caught: unknown;
		try {
			await requestUrlWithAbort({ url: 'http://example.com' }, controller.signal);
		} catch (err) {
			caught = err;
		}

		expect(caught).toBeInstanceOf(Error);
		expect(caught).not.toBeInstanceOf(SyntaxError);
		expect(caught).toMatchObject({
			status: 502,
			text: htmlBody,
			headers,
			json: undefined,
		});
	});

	it('모바일에서 res.text getter가 예외를 던져도 상태와 헤더를 보존해 HTTP 에러를 던진다', async () => {
		mockPlatform.isMobile = true;
		const headers = { 'retry-after': '1' };
		const res = { status: 503, headers } as unknown as RequestUrlResponse;
		Object.defineProperty(res, 'text', {
			get() {
				throw new Error('Failed to decode text');
			},
		});
		Object.defineProperty(res, 'json', {
			get() {
				throw new SyntaxError('Unexpected end of JSON input');
			},
		});
		mockRequestUrl.mockResolvedValue(res);

		let caught: unknown;
		try {
			await requestUrlWithAbort({ url: 'http://example.com' }, undefined);
		} catch (err) {
			caught = err;
		}

		expect(caught).toBeInstanceOf(Error);
		expect(caught).not.toBeInstanceOf(SyntaxError);
		expect(caught).toMatchObject({
			status: 503,
			text: undefined,
			json: undefined,
			headers,
		});
	});

	it('모바일에서 빈 본문 429 + Retry-After 응답(json getter 예외) 시 withHttpRetry가 정상 재시도한다', async () => {
		mockPlatform.isMobile = true;
		const errRes = { status: 429, text: '', headers: { 'retry-after': '0' } } as unknown as RequestUrlResponse;
		Object.defineProperty(errRes, 'json', {
			get() {
				throw new SyntaxError('JSON Parse error: Unexpected EOF');
			},
		});
		const okRes = { status: 200, text: '{"ok":true}', json: { ok: true }, headers: {} } as unknown as RequestUrlResponse;
		mockRequestUrl.mockResolvedValueOnce(errRes).mockResolvedValueOnce(okRes);

		const result = await withHttpRetry(
			() => requestUrlWithAbort({ url: 'http://example.com' }, undefined),
			{ maxRetries: 1, baseDelayMs: 0 },
		);

		expect(result).toBe(okRes);
		expect(mockRequestUrl).toHaveBeenCalledTimes(2);
	});
});

describe('raiseApiError', () => {
	it('should throw an error with the provider name and status', () => {
		expect(() => raiseApiError({ status: 401, message: 'Unauthorized' }, 'OpenAI'))
			.toThrow(/OpenAI/);
	});

	it('should handle unknown status gracefully', () => {
		expect(() => raiseApiError(new Error('Some error'), 'Anthropic'))
			.toThrow(/Anthropic/);
	});
});

describe('readStreamLines', () => {
	it('should process lines and trailing buffer when not aborted', async () => {
		const lines: string[] = [];
		const encoder = new TextEncoder();
		const stream = new ReadableStream({
			start(controller) {
				controller.enqueue(encoder.encode('line 1\nline 2\ntrailing'));
				controller.close();
			},
		});
		const response = new Response(stream);

		await readStreamLines(response, undefined, (line) => lines.push(line));

		expect(lines).toEqual(['line 1', 'line 2', 'trailing']);
	});

	it('should not process trailing buffer when signal is aborted', async () => {
		const lines: string[] = [];
		const encoder = new TextEncoder();
		const controller = new AbortController();
		let enqueueTrailing: (() => void) | null = null;
		const stream = new ReadableStream({
			start(ctrl) {
				ctrl.enqueue(encoder.encode('line 1\n'));
				enqueueTrailing = () => {
					ctrl.enqueue(encoder.encode('trailing'));
					ctrl.close();
				};
			},
		});
		const response = new Response(stream);

		await expect(
			readStreamLines(response, controller.signal, (line) => {
				lines.push(line);
				controller.abort();
				enqueueTrailing?.();
			}),
		).rejects.toMatchObject({ name: 'AbortError' });

		expect(lines).toEqual(['line 1']);
	});

	it('단일 청크 내 다중 라인 처리 중 abort되면 남은 라인을 무시하고 AbortError를 던진다', async () => {
		const lines: string[] = [];
		const encoder = new TextEncoder();
		const controller = new AbortController();
		const stream = new ReadableStream({
			start(ctrl) {
				ctrl.enqueue(encoder.encode('first\nsecond\nthird\n'));
				ctrl.close();
			},
		});
		const response = new Response(stream);

		await expect(
			readStreamLines(response, controller.signal, (line) => {
				lines.push(line);
				controller.abort();
			}),
		).rejects.toMatchObject({ name: 'AbortError' });

		expect(lines).toEqual(['first']);
	});
});

describe('isMobileStreamingCorsFallbackError', () => {
	afterEach(() => {
		mockPlatform.isMobile = false;
	});

	it('모바일에서 TypeError(CORS/네트워크 차단) 발생 시 true를 반환한다', () => {
		mockPlatform.isMobile = true;
		expect(isMobileStreamingCorsFallbackError(new TypeError('Load failed'))).toBe(true);
	});

	it('데스크탑에서는 TypeError여도 false를 반환한다', () => {
		mockPlatform.isMobile = false;
		expect(isMobileStreamingCorsFallbackError(new TypeError('Load failed'))).toBe(false);
	});

	it('isStreamingCorsFallbackError는 allowDesktop=true일 때 데스크탑 TypeError를 허용하고 Abort/IdleTimeout은 거부한다', () => {
		mockPlatform.isMobile = false;
		expect(isStreamingCorsFallbackError(new TypeError('Failed to fetch'), true)).toBe(true);
		expect(isStreamingCorsFallbackError(new TypeError('Failed to fetch'), false)).toBe(false);

		const abortErr = new TypeError('Aborted');
		abortErr.name = 'AbortError';
		const idleErr = new TypeError('Timed out');
		idleErr.name = 'IdleTimeoutError';

		expect(isStreamingCorsFallbackError(abortErr, true)).toBe(false);
		expect(isStreamingCorsFallbackError(idleErr, true)).toBe(false);
		expect(isStreamingCorsFallbackError(new Error('HTTP 400'), true)).toBe(false);
	});

	it('AbortError, IdleTimeoutError, 일반 Error는 false를 반환한다', () => {
		mockPlatform.isMobile = true;
		const abortErr = new TypeError('Aborted');
		abortErr.name = 'AbortError';
		const idleErr = new TypeError('Timed out');
		idleErr.name = 'IdleTimeoutError';

		expect(isMobileStreamingCorsFallbackError(abortErr)).toBe(false);
		expect(isMobileStreamingCorsFallbackError(idleErr)).toBe(false);
		expect(isMobileStreamingCorsFallbackError(new Error('HTTP 400'))).toBe(false);
	});

	it('switchToNonStreamingFallback 호출 시 짧은 TTFT 경과 후에도 중단되지 않고 여유 타임아웃으로 전환된다', () => {
		vi.useFakeTimers();
		try {
			const ctrl = new IdleTimeoutController(undefined, 5000, 2000);
			vi.advanceTimersByTime(4000);
			expect(ctrl.signal.aborted).toBe(false);

			ctrl.switchToNonStreamingFallback(60_000);
			vi.advanceTimersByTime(15_000);
			expect(ctrl.signal.aborted).toBe(false);

			vi.advanceTimersByTime(45_000);
			expect(ctrl.signal.aborted).toBe(true);
			expect((ctrl.signal.reason as Error)?.name).toBe('IdleTimeoutError');
			expect((ctrl.signal.reason as Error)?.message).toMatch(/Full response/i);
			expect((ctrl.signal.reason as Error)?.message).not.toMatch(/First token/i);
			ctrl.cleanup();
		} finally {
			vi.useRealTimers();
		}
	});
});

describe('resolveNonStreamingTimeoutMs', () => {
	it('명시된 양수 requestTimeoutMs를 그대로 유지한다', () => {
		expect(resolveNonStreamingTimeoutMs({ requestTimeoutMs: 15_000, ttftTimeoutMs: 60_000 })).toBe(15_000);
	});

	it('requestTimeoutMs가 0이면 ttftTimeoutMs가 양수여도 타임아웃을 비활성화한다', () => {
		expect(resolveNonStreamingTimeoutMs({ requestTimeoutMs: 0, ttftTimeoutMs: 60_000 })).toBe(0);
	});

	it('requestTimeoutMs가 없고 ttftTimeoutMs가 양수면 최소 비스트리밍 예산 이상으로 확장한다', () => {
		expect(resolveNonStreamingTimeoutMs({ ttftTimeoutMs: 20_000 })).toBe(DEFAULT_NON_STREAMING_MIN_TIMEOUT_MS);
		expect(resolveNonStreamingTimeoutMs({ ttftTimeoutMs: 180_000 })).toBe(180_000);
	});

	it('둘 다 미지정이거나 0이면 0(비활성화)을 반환한다', () => {
		expect(resolveNonStreamingTimeoutMs({})).toBe(0);
		expect(resolveNonStreamingTimeoutMs({ ttftTimeoutMs: 0 })).toBe(0);
	});
});

describe('IdleTimeoutController.forNonStreaming', () => {
	afterEach(() => {
		vi.useRealTimers();
	});

	it('비스트리밍 타임아웃 만료 시 TTFT가 아닌 전체 응답 타임아웃 메시지의 IdleTimeoutError를 발생시킨다', async () => {
		vi.useFakeTimers();
		const ctrl = IdleTimeoutController.forNonStreaming(undefined, 5_000);

		const runPromise = ctrl.run(async () => {
			return new Promise<unknown>((_resolve, reject) => {
				ctrl.signal.addEventListener('abort', () => {
					const reason = ctrl.signal.reason;
					reject(reason instanceof Error ? reason : new Error('Aborted'));
				}, { once: true });
			});
		});
		runPromise.catch(() => {});

		await vi.advanceTimersByTimeAsync(5_100);

		await expect(runPromise).rejects.toMatchObject({
			name: 'IdleTimeoutError',
			message: expect.stringMatching(/Full response/i),
		});
		expect((ctrl.signal.reason as Error)?.message).not.toMatch(/First token/i);
	});

	it('timeoutMs가 0이면 비스트리밍 타임아웃을 걸지 않는다', async () => {
		vi.useFakeTimers();
		const ctrl = IdleTimeoutController.forNonStreaming(undefined, 0);

		await vi.advanceTimersByTimeAsync(300_000);
		expect(ctrl.signal.aborted).toBe(false);
		ctrl.cleanup();
	});
});


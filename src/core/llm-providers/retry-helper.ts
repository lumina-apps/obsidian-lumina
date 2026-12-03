/**
 * retry-helper.ts
 * LLM/임베딩/리랭커/클라우드 STT HTTP 요청용 공통 지수 백오프 재시도 유틸리티
 */

import { debugLogger } from '../../shared/debugLogger';
import type { HttpRetryOptions } from '../../shared/types/llm.types';

export const DEFAULT_HTTP_MAX_RETRIES = 2;
export const DEFAULT_RETRY_BASE_DELAY_MS = 1000;
export const DEFAULT_RETRY_MAX_DELAY_MS = 15_000;

const TRANSIENT_HTTP_STATUSES = new Set<number>([408, 429, 500, 502, 503, 504, 529]);
const NON_RETRYABLE_HTTP_STATUSES = new Set<number>([400, 401, 402, 403, 404, 422]);
const TRANSIENT_NETWORK_REGEX = /\b(?:ECONNRESET|ETIMEDOUT|EAI_AGAIN|ECONNREFUSED|EPIPE)\b|socket hang up|network\s*(?:error|timeout|failed)|failed to fetch|fetch\s*failed|load failed/i;

/** AbortError 생성 헬퍼 */
export function createAbortError(reason?: unknown): Error {
	if (reason instanceof Error) {
		return reason;
	}
	const err = new Error(typeof reason === 'string' && reason ? reason : 'Aborted');
	err.name = 'AbortError';
	return err;
}

/** HTTP 응답 상태와 Retry-After 헤더 정보를 보존하는 Error 객체를 생성합니다. */
export function createHttpStatusError(
	message: string,
	status: number,
	headers?: unknown,
): Error & { status: number; headers?: Record<string, string> } {
	const normalizedHeaders: Record<string, string> = {};
	if (headers && typeof headers === 'object') {
		if (typeof (headers as { get?: unknown }).get === 'function') {
			const retryAfter = (headers as { get: (k: string) => string | null }).get('retry-after');
			if (retryAfter) {
				normalizedHeaders['retry-after'] = retryAfter;
			}
		} else {
			for (const [k, v] of Object.entries(headers as Record<string, unknown>)) {
				if (typeof v === 'string') {
					normalizedHeaders[k.toLowerCase()] = v;
				}
			}
		}
	}
	return Object.assign(new Error(message), {
		status,
		...(Object.keys(normalizedHeaders).length > 0 ? { headers: normalizedHeaders } : {}),
	});
}

/** 오류 객체 또는 메시지에서 HTTP 상태 코드를 추출합니다. */
export function extractHttpStatus(err: unknown): number | undefined {
	if (!err || typeof err !== 'object') {
		if (typeof err === 'string') {
			const match = /(?:HTTP|status)\s+(\d{3})\b/i.exec(err);
			if (match) {
				const code = Number.parseInt(match[1], 10);
				return Number.isFinite(code) ? code : undefined;
			}
		}
		return undefined;
	}

	const rawStatus = (err as { status?: unknown }).status;
	if (typeof rawStatus === 'number' && Number.isFinite(rawStatus)) {
		return rawStatus;
	}
	if (typeof rawStatus === 'string') {
		const parsed = Number.parseInt(rawStatus, 10);
		if (Number.isFinite(parsed)) {
			return parsed;
		}
	}

	const msg = err instanceof Error ? err.message : String((err as { message?: unknown }).message ?? '');
	const match = /(?:HTTP|status)\s+(\d{3})\b/i.exec(msg);
	if (match) {
		const code = Number.parseInt(match[1], 10);
		return Number.isFinite(code) ? code : undefined;
	}
	return undefined;
}

/**
 * 오류 객체의 `retryAfterMs` 또는 `Retry-After` 헤더에서 대기 시간(ms)을 추출합니다.
 */
export function extractRetryAfterMs(err: unknown, maxDelayMs: number = DEFAULT_RETRY_MAX_DELAY_MS): number | undefined {
	if (!err || typeof err !== 'object') return undefined;
	const clamp = (ms: number): number => Math.max(0, Math.min(maxDelayMs, Math.round(ms)));

	const directMs = (err as { retryAfterMs?: unknown }).retryAfterMs;
	if (typeof directMs === 'number' && Number.isFinite(directMs)) {
		return clamp(directMs);
	}

	const headers = (err as { headers?: unknown }).headers;
	if (!headers || typeof headers !== 'object') return undefined;

	let rawHeader: string | undefined;
	if (typeof (headers as { get?: unknown }).get === 'function') {
		const val = (headers as { get: (name: string) => string | null }).get('retry-after');
		if (typeof val === 'string') rawHeader = val;
	} else {
		for (const [k, v] of Object.entries(headers as Record<string, unknown>)) {
			if (k.toLowerCase() === 'retry-after' && typeof v === 'string') {
				rawHeader = v;
				break;
			}
		}
	}

	if (!rawHeader) return undefined;
	const trimmed = rawHeader.trim();
	if (!trimmed) return undefined;

	// 숫자(초) 형식
	if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
		const seconds = Number.parseFloat(trimmed);
		if (Number.isFinite(seconds)) {
			return clamp(seconds * 1000);
		}
	}

	// HTTP-date 형식
	const targetTime = Date.parse(trimmed);
	if (Number.isFinite(targetTime)) {
		return clamp(targetTime - Date.now());
	}

	return undefined;
}

/**
 * HTTP 429/5xx 또는 일시적 네트워크 오류 여부를 판별합니다.
 * 사용자 중단(AbortError), 타임아웃(IdleTimeoutError), 4xx 클라이언트 오류는 재시도하지 않습니다.
 */
export function isTransientHttpError(
	err: unknown,
	options?: { retryOnRateLimit?: boolean },
): boolean {
	if (err instanceof Error && (err.name === 'AbortError' || err.name === 'IdleTimeoutError')) {
		return false;
	}

	const status = extractHttpStatus(err);
	if (status !== undefined) {
		if (status === 429) {
			return options?.retryOnRateLimit !== false;
		}
		if (TRANSIENT_HTTP_STATUSES.has(status)) {
			return true;
		}
		if (NON_RETRYABLE_HTTP_STATUSES.has(status) || (status >= 400 && status < 500)) {
			return false;
		}
		return status >= 500;
	}

	const msg = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
	return TRANSIENT_NETWORK_REGEX.test(msg);
}

/**
 * AbortSignal에 즉시 반응하는 비동기 대기 유틸리티입니다.
 */
export function waitWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
	if (signal?.aborted) {
		return Promise.reject(createAbortError(signal.reason));
	}
	if (ms <= 0) {
		return Promise.resolve();
	}

	const setTimer = typeof window !== 'undefined' && typeof window.setTimeout === 'function'
		? window.setTimeout.bind(window)
		: globalThis.setTimeout.bind(globalThis);
	const clearTimer = typeof window !== 'undefined' && typeof window.clearTimeout === 'function'
		? window.clearTimeout.bind(window)
		: globalThis.clearTimeout.bind(globalThis);

	return new Promise<void>((resolve, reject) => {
		let settled = false;

		const onAbort = () => {
			if (settled) return;
			settled = true;
			clearTimer(timerId);
			reject(createAbortError(signal?.reason));
		};

		const timerId = setTimer(() => {
			if (settled) return;
			settled = true;
			signal?.removeEventListener('abort', onAbort);
			resolve();
		}, ms);

		signal?.addEventListener('abort', onAbort, { once: true });
	});
}

/**
 * HTTP 429/5xx 및 일시적 네트워크 오류에 대해 지수 백오프(Retry-After 우선) 재시도를 수행합니다.
 */
export async function withHttpRetry<T>(
	fn: () => Promise<T>,
	options?: HttpRetryOptions & {
		signal?: AbortSignal;
		shouldRetry?: (err: unknown) => boolean;
		label?: string;
	},
): Promise<T> {
	const maxRetries = Math.max(0, options?.maxRetries ?? DEFAULT_HTTP_MAX_RETRIES);
	const baseDelayMs = Math.max(0, options?.baseDelayMs ?? DEFAULT_RETRY_BASE_DELAY_MS);
	const maxDelayMs = Math.max(baseDelayMs, options?.maxDelayMs ?? DEFAULT_RETRY_MAX_DELAY_MS);

	for (let attempt = 0; ; attempt++) {
		if (options?.signal?.aborted) {
			throw createAbortError(options.signal.reason);
		}

		try {
			return await fn();
		} catch (err: unknown) {
			if (options?.signal?.aborted) {
				throw err;
			}
			if (attempt >= maxRetries) {
				throw err;
			}
			if (options?.shouldRetry && !options.shouldRetry(err)) {
				throw err;
			}
			if (!isTransientHttpError(err, options)) {
				throw err;
			}

			const retryAfterMs = extractRetryAfterMs(err, maxDelayMs);
			const jitter = 0.85 + Math.random() * 0.3;
			const expDelay = Math.min(maxDelayMs, Math.round(baseDelayMs * Math.pow(2, attempt) * jitter));
			const delayMs = retryAfterMs ?? expDelay;

			const status = extractHttpStatus(err);
			const prefix = options?.label ? `[${options.label}] ` : '';
			debugLogger.logWarn(
				'llm',
				`${prefix}Transient error${status ? ` (HTTP ${status})` : ''}; retrying in ${delayMs}ms (attempt ${attempt + 1}/${maxRetries})`,
			);

			await waitWithAbort(delayMs, options?.signal);
		}
	}
}

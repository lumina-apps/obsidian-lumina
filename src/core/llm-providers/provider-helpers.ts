/**
 * provider-helpers.ts
 * LLM REST API Provider 전용 공통 헬퍼 함수
 */
import type { ChatMessage, ChatOptions } from '../../shared/types/llm.types';
import { t } from '../../shared/locales/helpers';
import { Platform, requestUrl, type RequestUrlParam, type RequestUrlResponse } from 'obsidian';
import { createAbortError } from './retry-helper';

/** 비스트리밍 요청에서 TTFT 값을 전체 응답 예산으로 확장할 때 적용하는 최소 타임아웃(ms) */
export const DEFAULT_NON_STREAMING_MIN_TIMEOUT_MS = 120_000;

/**
 * 비스트리밍 요청의 전체 응답 대기 타임아웃(ms)을 계산합니다.
 * - `requestTimeoutMs`가 명시되면 해당 값을 그대로 사용합니다(0 이하이면 비활성화).
 * - 미지정이고 `ttftTimeoutMs > 0`이면 최소 비스트리밍 예산(`minBudgetMs`) 이상으로 확장합니다.
 * - 둘 다 미지정 또는 0이면 타임아웃을 비활성화(0)합니다.
 */
export function resolveNonStreamingTimeoutMs(
	options: Pick<ChatOptions, 'requestTimeoutMs' | 'ttftTimeoutMs'>,
	minBudgetMs: number = DEFAULT_NON_STREAMING_MIN_TIMEOUT_MS,
): number {
	if (options.requestTimeoutMs !== undefined) {
		return Number.isFinite(options.requestTimeoutMs) && options.requestTimeoutMs > 0
			? options.requestTimeoutMs
			: 0;
	}
	if (
		options.ttftTimeoutMs !== undefined &&
		Number.isFinite(options.ttftTimeoutMs) &&
		options.ttftTimeoutMs > 0
	) {
		return Math.max(options.ttftTimeoutMs, minBudgetMs);
	}
	return 0;
}

export class IdleTimeoutController {
	private controller: AbortController;
	private timeoutId: number | null = null;
	private ttftMs: number;
	private interTokenMs: number;
	private userSignal: AbortSignal | undefined;
	private onUserAbort: (() => void) | null = null;
	
	constructor(
		userSignal: AbortSignal | undefined,
		ttftMs: number | undefined,
		interTokenMs: number | undefined,
		timeoutKind: 'ttft' | 'response' = 'ttft',
	) {
		this.controller = new AbortController();
		this.userSignal = userSignal;
		this.interTokenMs = (interTokenMs && interTokenMs > 0) ? Math.max(interTokenMs, 2000) : 0;
		
		if (userSignal) {
			if (userSignal.aborted) {
				this.controller.abort(userSignal.reason);
			} else {
				// cleanup()에서 리스너를 제거할 수 있도록 참조를 보관
				this.onUserAbort = () => {
					this.controller.abort(userSignal.reason);
				};
				userSignal.addEventListener('abort', this.onUserAbort, { once: true });
			}
		}

		const actualTtft = (ttftMs && ttftMs > 0) ? Math.max(ttftMs, 5000) : 0;
		this.ttftMs = actualTtft;
		if (actualTtft > 0) {
			this.timeoutId = window.setTimeout(() => {
				const message = timeoutKind === 'response'
					? t('settings.providerErrors.timeoutResponse', { fallback: 'Timeout: Full response took too long' })
					: t('settings.providerErrors.timeoutTTFT', { fallback: 'Timeout: First token response took too long' });
				const err = new Error(message);
				err.name = 'IdleTimeoutError';
				this.controller.abort(err);
			}, actualTtft);
		}
	}

	/** 비스트리밍 요청의 전체 응답 대기 전용 타임아웃 컨트롤러를 생성합니다. */
	static forNonStreaming(
		userSignal: AbortSignal | undefined,
		timeoutMs: number | undefined,
	): IdleTimeoutController {
		return new IdleTimeoutController(userSignal, timeoutMs, undefined, 'response');
	}
	
	get signal(): AbortSignal {
		return this.controller.signal;
	}

	/**
	 * 모바일 CORS 폴백으로 비스트리밍 요청(`requestUrl`)으로 전환할 때
	 * 짧은 TTFT 타이머를 해제하고 전체 응답 완료까지 대기 가능한 여유 타임아웃으로 재설정합니다.
	 */
	switchToNonStreamingFallback(fallbackTimeoutMs: number = DEFAULT_NON_STREAMING_MIN_TIMEOUT_MS): void {
		if (this.timeoutId !== null) {
			window.clearTimeout(this.timeoutId);
			this.timeoutId = null;
		}
		if (this.signal.aborted) return;

		const totalBudgetMs = Math.max(fallbackTimeoutMs, this.ttftMs, this.interTokenMs);
		if (totalBudgetMs > 0) {
			this.timeoutId = window.setTimeout(() => {
				const err = new Error(t('settings.providerErrors.timeoutResponse', { fallback: 'Timeout: Full response took too long' }));
				err.name = 'IdleTimeoutError';
				this.controller.abort(err);
			}, totalBudgetMs);
		}
	}
	
	onChunkReceived() {
		if (this.timeoutId !== null) {
			window.clearTimeout(this.timeoutId);
			this.timeoutId = null;
		}
		
		if (this.interTokenMs > 0 && !this.signal.aborted) {
			this.timeoutId = window.setTimeout(() => {
				const err = new Error(t('settings.providerErrors.timeoutInterToken', { fallback: 'Timeout: Stream interrupted or hung' }));
				err.name = 'IdleTimeoutError';
				this.controller.abort(err);
			}, this.interTokenMs);
		}
	}
	
	cleanup() {
		if (this.timeoutId !== null) {
			window.clearTimeout(this.timeoutId);
			this.timeoutId = null;
		}
		if (this.userSignal && this.onUserAbort) {
			this.userSignal.removeEventListener('abort', this.onUserAbort);
			this.onUserAbort = null;
		}
	}

	/** 내부 AbortError를 IdleTimeoutError로 매핑해 반환합니다. */
	unwrapAbortError(e: unknown): unknown {
		const err = toError(e);
		const reason = this.controller.signal.reason ? toError(this.controller.signal.reason) : undefined;
		if (err.name === 'AbortError' && reason?.name === 'IdleTimeoutError') {
			return this.controller.signal.reason;
		}
		return e;
	}
	
	async run<T>(fn: () => Promise<T>): Promise<T> {
		try {
			return await fn();
		} catch (e: unknown) {
			throw this.unwrapAbortError(e);
		} finally {
			this.cleanup();
		}
	}
}


function toError(err: unknown): Error {
	if (err instanceof Error) {
		return err;
	}
	const errObj = err && typeof err === 'object' ? (err as Record<string, unknown>) : null;
	const message = typeof errObj?.message === 'string' ? errObj.message : 'API request failed';
	const errorObj = new Error(message);
	if (errObj) {
		Object.assign(errorObj, errObj);
	}
	return errorObj;
}

/**
 * Obsidian의 requestUrl에 AbortSignal 기능을 추가한 래퍼 함수입니다.
 * AbortSignal이 발생하면 즉시 'AbortError'를 발생시켜 불필요한 대기를 방지합니다.
 */
export async function requestUrlWithAbort(params: RequestUrlParam, signal?: AbortSignal): Promise<RequestUrlResponse> {
	if (signal?.aborted) {
		const error = new Error('Aborted');
		error.name = 'AbortError';
		throw error;
	}

	const createMobileHttpError = (res: RequestUrlResponse): Error => {
		let responseText: string | undefined;
		try {
			responseText = res.text;
		} catch {
			responseText = undefined;
		}

		// Obsidian의 res.json getter는 비-JSON 본문(HTML/빈 응답 등)에서 동기 SyntaxError를 던지므로 안전하게 평가
		let parsedJson: unknown;
		try {
			parsedJson = res.json;
		} catch {
			parsedJson = undefined;
		}

		return Object.assign(new Error(`Request failed, status ${res.status}`), {
			status: res.status,
			text: responseText,
			json: parsedJson,
			headers: res.headers,
		});
	};

	return new Promise((resolve, reject) => {
		// 모바일 Capacitor 브릿지에서는 throw: false로 요청해 HTTP 4xx/5xx 응답 본문(text/json)을 유실 없이 보존
		const isMobile = typeof Platform !== 'undefined' && Boolean(Platform?.isMobile);
		const reqParams: RequestUrlParam = isMobile ? { ...params, throw: false } : params;
		const reqPromise = requestUrl(reqParams);

		if (!signal) {
			reqPromise
				.then((res) => {
					if (isMobile && typeof res?.status === 'number' && res.status >= 400) {
						reject(createMobileHttpError(res));
						return;
					}
					resolve(res);
				})
				.catch((err) => reject(toError(err)));
			return;
		}

		const abortHandler = () => {
			if (signal.reason) {
				reject(toError(signal.reason));
			} else {
				const error = new Error('Aborted');
				error.name = 'AbortError';
				reject(error);
			}
		};

		signal.addEventListener('abort', abortHandler);

		reqPromise
			.then((res) => {
				if (isMobile && typeof res?.status === 'number' && res.status >= 400) {
					reject(createMobileHttpError(res));
					return;
				}
				resolve(res);
			})
			.catch((err) => {
				reject(toError(err));
			})
			.finally(() => {
				signal.removeEventListener('abort', abortHandler);
			});
	});
}

/**
 * listModels() 등 API 호출 실패 시 프로바이더별 에러 메시지로 throw합니다.
 * 모든 프로바이더에서 중복되는 catch 블록을 대체합니다.
 */
export function raiseApiError(error: unknown, providerName: string): never {
	const err = error as { status?: string | number; message?: string; text?: string; json?: Record<string, unknown> };
	const status = err.status ? String(err.status) : 'unknown';
	let text = err.message || '';
	if (err.text) {
		try {
			const parsed = JSON.parse(err.text) as { error?: { message?: string } | string; message?: string };
			if (typeof parsed.error === 'object' && parsed.error?.message) {
				text = parsed.error.message;
			} else if (typeof parsed.error === 'string') {
				text = parsed.error;
			} else if (parsed.message) {
				text = parsed.message;
			} else {
				text = err.text;
			}
		} catch {
			text = err.text;
		}
	} else if (err.json) {
		const json = err.json as { error?: { message?: string } | string; message?: string };
		if (typeof json.error === 'object' && json.error?.message) {
			text = json.error.message;
		} else if (typeof json.error === 'string') {
			text = json.error;
		} else if (json.message) {
			text = json.message;
		}
	}
	throw new Error(t('settings.providerErrors.apiError', { provider: providerName, status, text: text.trim() }));
}

/**
 * messages 배열에서 system role 메시지를 추출하여 하나의 문자열로 합칩니다.
 * Gemini/Anthropic 등 system instruction을 별도 필드로 전송하는 API에 사용합니다.
 */
export function extractSystemContent(messages: ChatMessage[]): string | undefined {
	const systemMsgs = messages.filter(m => m.role === 'system');
	if (systemMsgs.length === 0) return undefined;
	return systemMsgs.map(m => {
		if (typeof m.content === 'string') return m.content;
		if (Array.isArray(m.content)) {
			return m.content
				.filter((c): c is { type: 'text'; text: string } => c.type === 'text')
				.map(c => c.text)
				.join('\n');
		}
		return '';
	}).filter(Boolean).join('\n');
}

/**
 * ReadableStream의 응답을 한 라인씩 분할하여 콜백으로 전달합니다.
 */
export async function readStreamLines(
	response: Response,
	signal: AbortSignal | undefined,
	onLine: (line: string) => void
): Promise<void> {
	const reader = response.body?.getReader();
	if (!reader) {
		throw new Error(t('errors.llm.notReadable'));
	}
	const decoder = new TextDecoder('utf-8');
	let buffer = '';

	try {
		while (true) {
			if (signal?.aborted) {
				await reader.cancel();
				throw createAbortError(signal.reason);
			}
			const { done, value } = await reader.read();
			if (done) break;

			buffer += decoder.decode(value, { stream: true });
			const lines = buffer.split('\n');
			buffer = lines.pop() ?? '';

			for (const line of lines) {
				onLine(line);
				if (signal?.aborted) {
					await reader.cancel();
					throw createAbortError(signal.reason);
				}
			}
		}
		if (signal?.aborted) {
			throw createAbortError(signal.reason);
		}
		if (buffer) {
			onLine(buffer);
			if (signal?.aborted) {
				throw createAbortError(signal.reason);
			}
		}
	} finally {
		reader.releaseLock();
	}
}

/**
 * 스트리밍 window.fetch()가 CORS·네트워크 TypeError로 차단돼 비스트리밍(requestUrl) 폴백이 가능한지 판별합니다.
 * 모바일 WebView에서는 모든 프로바이더에 대해 허용하고, 데스크탑에서는 로컬 서버(LM Studio, Ollama 등)처럼
 * allowDesktop이 명시된 경우에만 허용합니다. AbortError/IdleTimeoutError 및 일반 Error에서는 폴백하지 않습니다.
 */
export function isStreamingCorsFallbackError(err: unknown, allowDesktop = false): err is TypeError {
	if (!allowDesktop && (typeof Platform === 'undefined' || !Platform?.isMobile)) {
		return false;
	}
	if (!(err instanceof TypeError)) {
		return false;
	}
	if (err.name === 'AbortError' || err.name === 'IdleTimeoutError') {
		return false;
	}
	return true;
}

/**
 * 모바일 WebView에서 스트리밍 window.fetch()가 CORS·네트워크 TypeError로 차단됐는지 판별합니다.
 * 데스크탑 환경이나 AbortError/IdleTimeoutError, HTTP 상태 오류에서는 폴백하지 않습니다.
 */
export function isMobileStreamingCorsFallbackError(err: unknown): err is TypeError {
	return isStreamingCorsFallbackError(err, false);
}
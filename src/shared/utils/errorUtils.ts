/** unknown 에러를 Error 객체로 정규화 */
export function normalizeError(err: unknown, fallbackMessage?: string): Error {
	if (err instanceof Error) return err;
	if (fallbackMessage !== undefined) return new Error(fallbackMessage);
	return new Error(typeof err === 'string' ? err : '알 수 없는 오류');
}

/** 중단 신호 또는 AbortError(Error/DOMException 등) 여부를 판별합니다. */
export function isAbortError(err: unknown, signal?: AbortSignal): boolean {
	if (signal?.aborted) return true;
	return (
		typeof err === 'object' &&
		err !== null &&
		'name' in err &&
		(err as { name?: unknown }).name === 'AbortError'
	);
}

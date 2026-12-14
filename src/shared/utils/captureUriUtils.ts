/**
 * captureUriUtils.ts
 *
 * Source-to-Note URL 추출, URI 프로토콜 검증 및 북마클릿/단축어 템플릿 생성 유틸리티.
 */

/** 텍스트 내 HTTP(S) URL 매칭 정규식 */
export const URL_MATCH_RE = /https?:\/\/[^\s<>()[\]"']+/gi;

/** 후행 구두점을 제거해 깔끔한 HTTP(S) URL 반환 */
export function cleanMatchedUrl(raw: string): string {
	return raw.replace(/[.,;:!?]+$/, '');
}

/** 텍스트에서 첫 번째 HTTP(S) URL을 추출 */
export function extractFirstHttpUrl(text: string): string | null {
	if (!text) return null;
	URL_MATCH_RE.lastIndex = 0;
	const match = URL_MATCH_RE.exec(text);
	if (!match || !match[0]) return null;
	return cleanMatchedUrl(match[0]);
}

/**
 * 한 줄의 텍스트에서 커서 위치에 걸친 HTTP(S) URL을 우선 추출하고,
 * 없으면 해당 줄의 첫 번째 HTTP(S) URL을 반환합니다.
 */
export function extractUrlFromLineAtCursor(line: string, cursorCh?: number): string | null {
	if (!line) return null;
	let firstUrl: string | null = null;
	URL_MATCH_RE.lastIndex = 0;
	let match: RegExpExecArray | null = URL_MATCH_RE.exec(line);
	while (match) {
		const cleaned = cleanMatchedUrl(match[0]);
		if (!firstUrl) firstUrl = cleaned;
		if (typeof cursorCh === 'number') {
			const start = match.index;
			const end = start + match[0].length;
			if (cursorCh >= start && cursorCh <= end) {
				return cleaned;
			}
		}
		match = URL_MATCH_RE.exec(line);
	}
	return firstUrl;
}

/**
 * 외부 URI 프로토콜에서 유입된 URL을 검증합니다.
 * `http:` / `https:` 스킴만 허용하고 그 외 스킴(`javascript:`, `file:`, `data:` 등)과 잘못된 형식은 차단합니다.
 */
export function validateCaptureUriUrl(raw: unknown): string | null {
	if (typeof raw !== 'string') return null;
	const trimmed = raw.trim();
	if (!trimmed) return null;
	try {
		const parsed = new URL(trimmed);
		if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
			return null;
		}
		return parsed.toString();
	} catch {
		return null;
	}
}

/**
 * Apple 단축어 / Raycast 등에서 사용할 `obsidian://lumina-capture` URI 접두사 템플릿을 생성합니다.
 */
export function buildCaptureUriTemplate(vaultName?: string): string {
	const trimmedVault = typeof vaultName === 'string' ? vaultName.trim() : '';
	if (trimmedVault) {
		return `obsidian://lumina-capture?vault=${encodeURIComponent(trimmedVault)}&url=`;
	}
	return 'obsidian://lumina-capture?url=';
}

/**
 * 데스크톱 브라우저 북마크바에 등록해 원클릭으로 현재 페이지를 넘길 수 있는 북마클릿 코드를 생성합니다.
 */
export function buildCaptureBookmarklet(vaultName?: string): string {
	const base = buildCaptureUriTemplate(vaultName);
	return `javascript:(()=>{const u=location.href;if(/^https?:\\/\\//i.test(u))location.href=${JSON.stringify(base)}+encodeURIComponent(u);})();`;
}

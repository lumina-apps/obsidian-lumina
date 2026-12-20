/**
 * Orama 전문 검색과 자체 BM25가 공유하는 유니코드·CJK 바이그램 토크나이저입니다.
 */

/** 문자가 CJK(한글·한자·일본어 가나) 영역에 속하는지 판별합니다. */
export function isCJKCode(code: number): boolean {
	return (
		(code >= 0xAC00 && code <= 0xD7A3) || // 한글 음절
		(code >= 0x4E00 && code <= 0x9FFF) || // CJK 통합 한자
		(code >= 0x3400 && code <= 0x4DBF) || // CJK 확장 A
		(code >= 0x3040 && code <= 0x309F) || // 히라가나
		(code >= 0x30A0 && code <= 0x30FF)    // 가타카나
	);
}

export interface TokenizeOptions {
	/** true면 중복 토큰을 제거합니다 (Orama 색인·BM25 쿼리 토큰용). 기본 false (BM25 문서 TF 보존). */
	deduplicate?: boolean;
}

/**
 * NFC 정규화 및 소문자 변환 후 `/[\p{L}\p{N}_]+/gu` 단위로 단어를 추출하고,
 * 인접한 두 글자가 모두 CJK인 경우 2-gram 토큰을 추가로 생성합니다.
 */
export function tokenizeCjkBigram(raw: string, options?: TokenizeOptions): string[] {
	if (typeof raw !== 'string') return [String(raw)];
	if (!raw) return [];

	const text = raw.normalize('NFC').toLowerCase();
	const words = text.match(/[\p{L}\p{N}_]+/gu) ?? [];
	if (words.length === 0) return [];

	if (options?.deduplicate) {
		const tokenSet = new Set<string>();
		for (const word of words) {
			tokenSet.add(word);
			for (let i = 0; i < word.length - 1; i++) {
				if (isCJKCode(word.charCodeAt(i)) && isCJKCode(word.charCodeAt(i + 1))) {
					tokenSet.add(word.substring(i, i + 2));
				}
			}
		}
		return Array.from(tokenSet);
	}

	const tokens: string[] = [];
	for (const word of words) {
		tokens.push(word);
		for (let i = 0; i < word.length - 1; i++) {
			if (isCJKCode(word.charCodeAt(i)) && isCJKCode(word.charCodeAt(i + 1))) {
				tokens.push(word.substring(i, i + 2));
			}
		}
	}
	return tokens;
}

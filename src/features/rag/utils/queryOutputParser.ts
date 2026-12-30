/**
 * 태스크 모델의 원시 쿼리 재작성 응답을 3단계(태그 → JSON → 평문)로 추출·살균하는 파서입니다.
 */

import { stripAllReasoningBlocks } from '../../../shared/utils/llmTextSanitizer';

const REFUSAL_OR_META_PATTERNS: readonly RegExp[] = [
	/\b(i am sorry|i'm sorry|i cannot|i can't|as an ai|unable to|cannot fulfill)\b/i,
	/^(here are|here is|sure,|certainly,|of course,|search quer(?:y|ies):?)/i,
	/^(죄송합니다|죄송하지만|할 수 없습니다|물론입니다|다음은|검색어\s*:|재작성된\s*쿼리)/i,
];

/** 1-Shot 프롬프트 예시를 그대로 따라 적는 초소형 모델 출력 차단 목록 */
const EXAMPLE_ECHO_BLOCKLIST = new Set([
	'q3 launch plan deadline',
	'log retention period archive policy',
]);

const MIN_HYDE_CHARS = 40;
const MAX_HYDE_CHARS = 400;

/** CRAG HyDE 프롬프트 예시 문구 에코 차단 목록 */
const HYDE_EXAMPLE_ECHO_BLOCKLIST = new Set([
	'archived application logs are retained according to the configured retention policy before automatic rotation or deletion.',
]);

export interface ParsedQueriesResult {
	queries: string[];
	/** 모델이 원문과 동일한 정상 쿼리만 출력해 재작성이 불필요했던 경우 */
	matchedOriginalOnly: boolean;
	/** 추론/사고 블록만 출력되고 실제 본문 없이 잘린 경우 */
	thinkingOnly: boolean;
	/** 추론 태그 제거 후 남은 정제 전 본문 미리보기 (디버그 진단용) */
	cleanedPreview: string;
}

/** 단일 후보 문자열 정제 및 유효성 검사 */
export function cleanAndValidateCandidate(
	rawCandidate: string,
	normOriginal: string,
	maxAllowedLen: number,
): { valid: string | null; isOriginal: boolean } {
	let line = rawCandidate
		.trim()
		.replace(/^(?:\d+[.)]|[-*•])\s+/, '')
		.replace(/^(?:query\s*\d*|검색어\s*\d*)\s*[:-]\s*/i, '')
		.replace(/^\*\*([\s\S]+)\*\*$/, '$1')
		.replace(/^\*([\s\S]+)\*$/, '$1')
		.replace(/^`([\s\S]+)`$/, '$1')
		.trim();

	if (
		(line.startsWith('"') && line.endsWith('"') && line.length >= 2) ||
		(line.startsWith("'") && line.endsWith("'") && line.length >= 2)
	) {
		line = line.slice(1, -1).trim();
	}

	if (line.length < 2 || line.length > maxAllowedLen) {
		return { valid: null, isOriginal: false };
	}
	if (REFUSAL_OR_META_PATTERNS.some(re => re.test(line))) {
		return { valid: null, isOriginal: false };
	}

	const normLine = line.toLowerCase().replace(/\s+/g, ' ');
	if (EXAMPLE_ECHO_BLOCKLIST.has(normLine)) {
		return { valid: null, isOriginal: false };
	}
	if (normLine === normOriginal) {
		return { valid: null, isOriginal: true };
	}

	return { valid: line, isOriginal: false };
}

/** Tier 2: 응답 내 JSON 객체(`{"queries": [...]}`) 또는 단독 줄 문자열 배열(`[...]`)에서 쿼리를 추출합니다. */
export function extractJsonCandidates(cleaned: string): { matchedJson: boolean; candidates: string[] } {
	const slices: string[] = [];

	// 1) "queries" 키를 감싸는 가장 가까운 균형 중괄호 객체 추출 (앞선 평문 `{` 오염 방지)
	for (const keyMatch of cleaned.matchAll(/"queries"\s*:\s*\[/g)) {
		const keyIdx = keyMatch.index;
		if (keyIdx === undefined) continue;
		let objStart = -1;
		let depth = 0;
		for (let i = keyIdx - 1; i >= 0; i--) {
			const ch = cleaned[i];
			if (ch === '}') depth++;
			else if (ch === '{') {
				if (depth === 0) {
					objStart = i;
					break;
				}
				depth--;
			}
		}
		if (objStart === -1) continue;
		let inStr = false;
		let escaped = false;
		let braceDepth = 0;
		let objEnd = -1;
		for (let i = objStart; i < cleaned.length; i++) {
			const ch = cleaned[i];
			if (escaped) {
				escaped = false;
				continue;
			}
			if (ch === '\\' && inStr) {
				escaped = true;
				continue;
			}
			if (ch === '"') {
				inStr = !inStr;
				continue;
			}
			if (inStr) continue;
			if (ch === '{') braceDepth++;
			else if (ch === '}') {
				braceDepth--;
				if (braceDepth === 0) {
					objEnd = i + 1;
					break;
				}
			}
		}
		if (objEnd !== -1) {
			slices.push(cleaned.slice(objStart, objEnd));
		}
	}

	// 2) 줄 단독 또는 전체 응답이 `[...]` JSON 배열인 경우만 추출 (df["column"] 등 코드 브래킷 오파싱 차단)
	for (const arrMatch of cleaned.matchAll(/^\s*(\[[\s\S]*?\])\s*$/gm)) {
		if (arrMatch[1]) {
			slices.push(arrMatch[1]);
		}
	}
	const trimmedCleaned = cleaned.trim();
	if (trimmedCleaned.startsWith('[') && trimmedCleaned.endsWith(']')) {
		slices.push(trimmedCleaned);
	}

	let matchedJson = false;
	for (let i = slices.length - 1; i >= 0; i--) {
		try {
			const parsed: unknown = JSON.parse(slices[i]);
			const arr: unknown[] | null = Array.isArray(parsed)
				? parsed
				: parsed && typeof parsed === 'object' && Array.isArray((parsed as { queries?: unknown }).queries)
					? (parsed as { queries: unknown[] }).queries
					: null;
			if (!arr) continue;
			matchedJson = true;
			const strings = arr
				.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
				.map(s => s.trim());
			if (strings.length > 0) {
				return { matchedJson: true, candidates: strings };
			}
		} catch {
			// 유효하지 않은 JSON 조각은 무시하고 다음 후보 확인
		}
	}
	return { matchedJson, candidates: [] };
}

function collectValidatedQueries(
	candidates: readonly string[],
	normOriginal: string,
	maxAllowedLen: number,
	maxQueries: number,
): { valid: string[]; sawOriginalMatch: boolean } {
	const seen = new Set<string>();
	const valid: string[] = [];
	let sawOriginalMatch = false;

	for (const candidate of candidates) {
		const res = cleanAndValidateCandidate(candidate, normOriginal, maxAllowedLen);
		if (res.isOriginal) {
			sawOriginalMatch = true;
			continue;
		}
		if (!res.valid) continue;

		const normLine = res.valid.toLowerCase().replace(/\s+/g, ' ');
		if (seen.has(normLine)) continue;

		seen.add(normLine);
		valid.push(res.valid);
		if (valid.length >= maxQueries) break;
	}

	return { valid, sawOriginalMatch };
}

/**
 * 태스크 모델의 원시 출력을 파싱하고 유효성 메타데이터와 함께 반환합니다.
 */
export function parseRewrittenQueries(
	rawOutput: string,
	originalQuery: string,
	maxQueries: number = 2,
): ParsedQueriesResult {
	if (!rawOutput || typeof rawOutput !== 'string') {
		return { queries: [], matchedOriginalOnly: false, thinkingOnly: false, cleanedPreview: '' };
	}

	// 1. 추론/사고 블록 제거
	let cleaned = stripAllReasoningBlocks(rawOutput);
	if (!cleaned) {
		return {
			queries: [],
			matchedOriginalOnly: false,
			thinkingOnly: rawOutput.trim().length > 0,
			cleanedPreview: '',
		};
	}

	// 2. 코드펜스 마커 제거
	cleaned = cleaned.replace(/```[^\n]*\n?/g, '').replace(/```/g, '');

	const normOriginal = originalQuery.trim().toLowerCase().replace(/\s+/g, ' ');
	const maxAllowedLen = Math.max(originalQuery.trim().length * 3, 180);
	const cleanedPreview = cleaned.replace(/\s+/g, ' ').slice(0, 60);

	// Tier 1: <q>...</q> 화이트리스트 태그 추출 (앞뒤 사족·서론·결론 무관, 태그 존재 시 Tier 3 폴스루 금지)
	const tagMatches = Array.from(cleaned.matchAll(/<q>([\s\S]*?)<\/q>/gi))
		.map(m => m[1])
		.filter(s => s.trim().length > 0);
	if (tagMatches.length > 0) {
		const res = collectValidatedQueries(tagMatches, normOriginal, maxAllowedLen, maxQueries);
		return {
			queries: res.valid,
			matchedOriginalOnly: res.valid.length === 0 && res.sawOriginalMatch,
			thinkingOnly: false,
			cleanedPreview,
		};
	}

	// Tier 2: JSON({"queries": [...]} 또는 단독 [...]) 추출 (유효 JSON 매치 시 Tier 3 폴스루 금지)
	const jsonResult = extractJsonCandidates(cleaned);
	if (jsonResult.matchedJson) {
		const res = collectValidatedQueries(jsonResult.candidates, normOriginal, maxAllowedLen, maxQueries);
		return {
			queries: res.valid,
			matchedOriginalOnly: res.valid.length === 0 && res.sawOriginalMatch,
			thinkingOnly: false,
			cleanedPreview,
		};
	}

	// Tier 3: 평문 줄 단위 폴백 (콜론(:)으로 끝나는 헤더 줄은 제외)
	const plainLines = cleaned
		.split(/\r?\n/)
		.map(l => l.trim())
		.filter(l => l.length > 0 && !l.endsWith(':'));
	const plainRes = collectValidatedQueries(plainLines, normOriginal, maxAllowedLen, maxQueries);

	return {
		queries: plainRes.valid,
		matchedOriginalOnly: plainRes.valid.length === 0 && plainRes.sawOriginalMatch,
		thinkingOnly: false,
		cleanedPreview,
	};
}

/**
 * 태스크 모델의 원시 응답에서 추론 블록·마크다운·번호·거절/사족 문장을 제거하고
 * 유효한 검색 쿼리 목록만 추출합니다.
 */
export function sanitizeRewrittenQueries(
	rawOutput: string,
	originalQuery: string,
	maxQueries: number = 2,
): string[] {
	return parseRewrittenQueries(rawOutput, originalQuery, maxQueries).queries;
}

export interface ParsedCragFallbackResult {
	broadQuery: string | null;
	hydeDocument: string | null;
	matchedOriginalOnly: boolean;
	thinkingOnly: boolean;
	cleanedPreview: string;
}

/** `<hyde>` 태그에서 추출된 가상 문서 스니펫을 살균·검증합니다. */
function cleanAndValidateHydeDocument(
	rawHyde: string,
	normOriginal: string,
): string | null {
	let text = rawHyde
		.replace(/```[^\n]*\n?/g, '')
		.replace(/```/g, '')
		.replace(/\s+/g, ' ')
		.trim()
		.replace(/^\*\*([\s\S]+)\*\*$/, '$1')
		.replace(/^`([\s\S]+)`$/, '$1')
		.trim();

	if (
		(text.startsWith('"') && text.endsWith('"') && text.length >= 2) ||
		(text.startsWith("'") && text.endsWith("'") && text.length >= 2)
	) {
		text = text.slice(1, -1).trim();
	}

	if (text.length < MIN_HYDE_CHARS || text.length > MAX_HYDE_CHARS) {
		return null;
	}
	if (REFUSAL_OR_META_PATTERNS.some(re => re.test(text))) {
		return null;
	}

	const normText = text.toLowerCase().replace(/\s+/g, ' ');
	if (HYDE_EXAMPLE_ECHO_BLOCKLIST.has(normText) || normText === normOriginal) {
		return null;
	}

	return text;
}

/**
 * CRAG 폴백 응답에서 `<q>` 키워드 쿼리와 선택적 `<hyde>` 가상 문서를 분리 파싱합니다.
 * `<hyde>` 구간을 제거한 뒤 기존 3단계 쿼리 파서를 호출해 평문 폴백 오염을 방지합니다.
 */
export function parseCragFallbackPlan(
	rawOutput: string,
	originalQuery: string,
): ParsedCragFallbackResult {
	if (!rawOutput || typeof rawOutput !== 'string') {
		return {
			broadQuery: null,
			hydeDocument: null,
			matchedOriginalOnly: false,
			thinkingOnly: false,
			cleanedPreview: '',
		};
	}

	// 1. 추론/사고 블록 제거
	let cleaned = stripAllReasoningBlocks(rawOutput);
	if (!cleaned) {
		return {
			broadQuery: null,
			hydeDocument: null,
			matchedOriginalOnly: false,
			thinkingOnly: rawOutput.trim().length > 0,
			cleanedPreview: '',
		};
	}

	// 2. 코드펜스 마커 제거
	cleaned = cleaned.replace(/```[^\n]*\n?/g, '').replace(/```/g, '');

	const normOriginal = originalQuery.trim().toLowerCase().replace(/\s+/g, ' ');
	const cleanedPreview = cleaned.replace(/\s+/g, ' ').slice(0, 60);

	// 3. 첫 번째 <hyde>...</hyde> 블록 추출 및 검증
	const hydeMatch = /<hyde>([\s\S]*?)<\/hyde>/i.exec(cleaned);
	const hydeDocument = hydeMatch
		? cleanAndValidateHydeDocument(hydeMatch[1], normOriginal)
		: null;

	// 4. 모든 <hyde>...</hyde> 블록을 제거해 Tier 3 평문 줄 폴백에 섞이지 않도록 분리
	const withoutHyde = cleaned.replace(/<hyde>[\s\S]*?<\/hyde>/gi, '').trim();
	const parsed = withoutHyde
		? parseRewrittenQueries(withoutHyde, originalQuery, 1)
		: { queries: [], matchedOriginalOnly: false, thinkingOnly: false, cleanedPreview };
	const broadQuery = parsed.queries[0] ?? null;

	return {
		broadQuery,
		hydeDocument,
		matchedOriginalOnly: !broadQuery && !hydeDocument && parsed.matchedOriginalOnly,
		thinkingOnly: false,
		cleanedPreview,
	};
}

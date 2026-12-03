/**
 * memorySimilarity.ts
 * 크로스세션 장기기억의 정규화 및 경량 어휘·문자 n-gram 유사도 기반 중복 감지 유틸리티.
 */

import type { MemoryEntry } from '../../shared/types/memory.types';

/** 유사 중복 판정 최소 정규화 길이 (짧은 단문 오탐 방지) */
const MIN_SIMILARITY_NORMALIZED_LENGTH = 8;

/** 유사 중복 판정 임계 점수 (0.0 ~ 1.0) */
export const MEMORY_SIMILARITY_THRESHOLD = 0.78;

export interface MemoryMatchResult {
	entry: MemoryEntry;
	matchType: 'exact' | 'similar';
	score: number;
}

/**
 * 구두점·기호·다중 공백을 제거해 비교용 소문자 문자열로 정규화합니다.
 */
export function normalizeForComparison(text: string): string {
	return text
		.normalize('NFC')
		.toLowerCase()
		.replace(/[^\p{L}\p{N}\s]/gu, ' ')
		.replace(/\s+/g, ' ')
		.trim();
}

function extractNumericTokens(normalized: string): Set<string> {
	const matches = normalized.match(/\d+(?:[.,]\d+)*/g);
	return new Set(matches ?? []);
}

function extractCharBigrams(compact: string): Set<string> {
	const bigrams = new Set<string>();
	if (compact.length < 2) {
		if (compact) bigrams.add(compact);
		return bigrams;
	}
	for (let i = 0; i < compact.length - 1; i++) {
		bigrams.add(compact.slice(i, i + 2));
	}
	return bigrams;
}

function computeSetJaccard(a: Set<string>, b: Set<string>): number {
	if (a.size === 0 || b.size === 0) return 0;
	let intersection = 0;
	const [smaller, larger] = a.size <= b.size ? [a, b] : [b, a];
	for (const item of smaller) {
		if (larger.has(item)) {
			intersection++;
		}
	}
	const union = a.size + b.size - intersection;
	return union === 0 ? 0 : intersection / union;
}

function areSetsEqual(a: Set<string>, b: Set<string>): boolean {
	if (a.size !== b.size) return false;
	for (const item of a) {
		if (!b.has(item)) return false;
	}
	return true;
}

/**
 * 두 기억 문장의 어휘(단어 Jaccard) + 문자 바이그램(2-gram Jaccard) 혼합 유사도를 계산합니다.
 * 서로 다른 수치/버전/포트가 포함된 사실 갱신은 오탐을 막기 위해 페널티를 적용합니다.
 */
export function computeMemorySimilarity(a: string, b: string): number {
	const normA = normalizeForComparison(a);
	const normB = normalizeForComparison(b);
	if (!normA || !normB) return 0;
	if (normA === normB) return 1;

	const wordsA = new Set(normA.split(' ').filter(Boolean));
	const wordsB = new Set(normB.split(' ').filter(Boolean));
	const wordSim = computeSetJaccard(wordsA, wordsB);

	const compactA = normA.replace(/\s+/g, '');
	const compactB = normB.replace(/\s+/g, '');
	const bigramSim = computeSetJaccard(extractCharBigrams(compactA), extractCharBigrams(compactB));

	const combined = 0.4 * wordSim + 0.6 * bigramSim;

	// 숫자(포트, 날짜, 버전 등)가 서로 다르면 다른 사실일 가능성이 높으므로 임계치 이하로 낮춤
	const numsA = extractNumericTokens(normA);
	const numsB = extractNumericTokens(normB);
	if ((numsA.size > 0 || numsB.size > 0) && !areSetsEqual(numsA, numsB)) {
		return Math.min(0.4, combined * 0.4);
	}

	return combined;
}

/**
 * 기존 기억 목록에서 완전 일치 또는 표현만 다른 유사 중복 항목을 찾습니다.
 */
export function findMatchingMemoryEntry(
	entries: readonly MemoryEntry[],
	incomingContent: string,
	threshold: number = MEMORY_SIMILARITY_THRESHOLD,
): MemoryMatchResult | null {
	const normIncoming = normalizeForComparison(incomingContent);
	if (!normIncoming) return null;

	for (const entry of entries) {
		if (normalizeForComparison(entry.content) === normIncoming) {
			return {
				entry,
				matchType: 'exact',
				score: 1,
			};
		}
	}

	if (normIncoming.length < MIN_SIMILARITY_NORMALIZED_LENGTH) {
		return null;
	}

	let bestMatch: MemoryMatchResult | null = null;
	for (const entry of entries) {
		const normExisting = normalizeForComparison(entry.content);
		if (normExisting.length < MIN_SIMILARITY_NORMALIZED_LENGTH) {
			continue;
		}
		const score = computeMemorySimilarity(incomingContent, entry.content);
		if (score >= threshold && (!bestMatch || score > bestMatch.score)) {
			bestMatch = {
				entry,
				matchType: 'similar',
				score,
			};
		}
	}

	return bestMatch;
}

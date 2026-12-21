/**
 * 자체 구현 경량 BM25 (Okapi BM25) 알고리즘.
 * RAG 문서 청크 대상 키워드 기반 검색을 수행합니다.
 */

import type { ParentChunk } from '../../shared/types/rag.types';
import { tokenizeCjkBigram } from './utils/tokenizer';

/**
 * 텍스트 토큰화 (Uni-gram + CJK Bi-gram).
 * Orama 전문 검색과 동일한 공용 토크나이저를 사용하되, 문서 TF 계산을 위해 중복을 보존합니다.
 */
export function tokenize(text: string): string[] {
	if (!text) return [];
	return tokenizeCjkBigram(text);
}

/**
 * 쿼리와 문서 청크에 대해 BM25 점수를 계산합니다.
 * @param query 검색어
 * @param chunks 검색 대상 문서 청크 배열
 * @param k1 단어 빈도 포화도 파라미터 (기본: 1.2)
 * @param b 문서 길이 정규화 파라미터 (기본: 0.75)
 * @param totalCorpusSize 전체 코퍼스 청크 수 (선택)
 * @param corpusDf 전체 코퍼스 기준 토큰별 문서 빈도 맵 (선택 — 제공 시 IDF 왜곡 방지)
 */
export function calculateBM25(
	query: string,
	chunks: ParentChunk[],
	k1 = 1.2,
	b = 0.75,
	totalCorpusSize?: number,
	corpusDf?: ReadonlyMap<string, number>,
): { chunk: ParentChunk; score: number }[] {
	if (!query || chunks.length === 0) {
		return chunks.map(c => ({ chunk: c, score: 0 }));
	}

	// 쿼리 토큰 중복으로 인한 동일 키워드 이중 가산 방지
	const queryTokens = tokenizeCjkBigram(query, { deduplicate: true });
	if (queryTokens.length === 0) {
		return chunks.map(c => ({ chunk: c, score: 0 }));
	}

	const queryTokenSet = new Set(queryTokens);
	const N = corpusDf
		? Math.max(totalCorpusSize ?? chunks.length, chunks.length)
		: (totalCorpusSize ?? chunks.length);
	let totalDocLength = 0;

	const docLengths = new Array<number>(chunks.length);
	const docTermFreqs = new Array<Map<string, number>>(chunks.length);
	const df = new Map<string, number>();

	// 1. 단일 순회로 문서 길이, 쿼리 토큰 TF 및 DF 집계 (구조 컨텍스트 접두사 포함)
	for (let i = 0; i < chunks.length; i++) {
		const chunk = chunks[i];
		const searchableText = chunk.contextPrefix
			? `${chunk.contextPrefix} ${chunk.text}`
			: chunk.text;
		const tokens = tokenize(searchableText);
		docLengths[i] = tokens.length;
		totalDocLength += tokens.length;

		const tf = new Map<string, number>();
		for (const token of tokens) {
			if (!queryTokenSet.has(token)) continue;
			tf.set(token, (tf.get(token) ?? 0) + 1);
		}
		docTermFreqs[i] = tf;

		for (const token of tf.keys()) {
			df.set(token, (df.get(token) ?? 0) + 1);
		}
	}

	const avgDl = Math.max(totalDocLength / Math.max(chunks.length, 1), 1);

	// 2. 쿼리 토큰별 IDF 계산 (Robertson-Sparck Jones 공식)
	const idf = new Map<string, number>();
	for (const token of queryTokens) {
		const localFreq = df.get(token) || 0;
		const docFreq = corpusDf
			? Math.min(N, Math.max(corpusDf.get(token) ?? 0, localFreq))
			: localFreq;
		const val = Math.max((N - docFreq + 0.5) / (docFreq + 0.5), 0.01);
		idf.set(token, Math.log(1 + val));
	}

	// 3. 문서별 BM25 점수 계산
	return chunks.map((chunk, i) => {
		const docLen = docLengths[i];
		const tf = docTermFreqs[i];

		let score = 0;
		for (const [token, tokenTf] of tf.entries()) {
			const tokenIdf = idf.get(token)!;
			const numerator = tokenTf * (k1 + 1);
			const denominator = tokenTf + k1 * (1 - b + b * (docLen / avgDl));
			score += tokenIdf * (numerator / denominator);
		}

		return { chunk, score };
	});
}

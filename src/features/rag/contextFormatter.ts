/**
 * RAG 검색 결과를 LLM 컨텍스트 문자열로 병합·포맷팅하는 유틸리티입니다.
 */

import { normalizePath } from 'obsidian';
import type { SearchResult } from '../../shared/types/rag.types';
import { t } from '../../shared/locales/helpers';

// parentChunkOverlap 최대치(500자)와 경계 보정 여유를 포함하도록 탐색 상한 설정
const OVERLAP_SEARCH_MAX_CHARS = 600;
const OVERLAP_MIN_MATCH_CHARS = 15;

export interface FormatRagContextOptions {
	/** 컨텍스트 문자열의 최대 문자 수 (지정 시 청크 경계 단위로 절단) */
	maxChars?: number;
	/** 동일 노트의 연속 청크를 병합해 overlap 중복을 제거할지 여부 (기본: true) */
	mergeAdjacent?: boolean;
}

/** 두 인접 청크 문자열 사이의 중복(overlap) 꼬리/머리 구간을 제거하고 병합합니다. */
function mergeTextWithOverlap(prevText: string, nextText: string): string {
	const maxLen = Math.min(prevText.length, nextText.length, OVERLAP_SEARCH_MAX_CHARS);
	for (let len = maxLen; len >= OVERLAP_MIN_MATCH_CHARS; len--) {
		if (prevText.endsWith(nextText.slice(0, len))) {
			return prevText + nextText.slice(len);
		}
	}
	return `${prevText}\n\n${nextText}`;
}

/** 동일 노트의 연속된 chunkIndex 청크들을 병합해 overlap 중복을 제거합니다. */
export function mergeAdjacentChunks(results: readonly SearchResult[]): SearchResult[] {
	if (results.length <= 1) return [...results];

	const indicesByPath = new Map<string, number[]>();
	for (let i = 0; i < results.length; i++) {
		const np = normalizePath(results[i].chunk.path);
		const list = indicesByPath.get(np);
		if (list) {
			list.push(i);
		} else {
			indicesByPath.set(np, [i]);
		}
	}

	const consumed = new Set<number>();
	const mergedByAnchor = new Map<number, SearchResult>();

	for (const indices of indicesByPath.values()) {
		if (indices.length <= 1) continue;
		// chunkIndex 오름차순으로 정렬해 연속 구간을 하나의 그룹으로 병합
		const sortedByChunk = [...indices].sort(
			(a, b) => results[a].chunk.chunkIndex - results[b].chunk.chunkIndex,
		);

		let run: number[] = [sortedByChunk[0]];
		const flushRun = () => {
			if (run.length <= 1) return;
			// 원래 검색 순위가 가장 앞선 청크의 위치에 병합 결과를 배치
			const anchorIdx = Math.min(...run);
			let combinedText = results[run[0]].chunk.text;
			for (let k = 1; k < run.length; k++) {
				combinedText = mergeTextWithOverlap(combinedText, results[run[k]].chunk.text);
			}
			const anchor = results[anchorIdx];
			mergedByAnchor.set(anchorIdx, {
				...anchor,
				chunk: {
					...anchor.chunk,
					text: combinedText,
				},
			});
			for (const idx of run) {
				if (idx !== anchorIdx) consumed.add(idx);
			}
		};

		for (let i = 1; i < sortedByChunk.length; i++) {
			const prevIdx = sortedByChunk[i - 1];
			const currIdx = sortedByChunk[i];
			if (results[currIdx].chunk.chunkIndex === results[prevIdx].chunk.chunkIndex + 1) {
				run.push(currIdx);
			} else {
				flushRun();
				run = [currIdx];
			}
		}
		flushRun();
	}

	const out: SearchResult[] = [];
	for (let i = 0; i < results.length; i++) {
		if (consumed.has(i)) continue;
		out.push(mergedByAnchor.get(i) ?? results[i]);
	}
	return out;
}

/** SearchResult 배열을 LLM RAG 컨텍스트 문자열로 변환합니다. */
export function formatRagContext(
	results: SearchResult[],
	options?: FormatRagContextOptions,
): string {
	if (results.length === 0) return '';

	const prepared = options?.mergeAdjacent === false ? results : mergeAdjacentChunks(results);
	const formattedEntries = prepared.map((r, i) => {
		const headingSuffix =
			r.chunk.headingPath && r.chunk.headingPath.length > 0
				? ` > ${r.chunk.headingPath.join(' > ')}`
				: '';
		return `[${i + 1}] (${t('uiMessages.searchSource')}: ${r.chunk.path}${headingSuffix})\n${r.chunk.text}`;
	});

	const maxChars = options?.maxChars;
	if (typeof maxChars !== 'number' || maxChars <= 0) {
		return formattedEntries.join('\n\n---\n\n');
	}

	const separator = '\n\n---\n\n';
	const kept: string[] = [];
	let currentLen = 0;

	for (const entry of formattedEntries) {
		const addedLen = kept.length === 0 ? entry.length : separator.length + entry.length;
		if (currentLen + addedLen > maxChars) {
			if (kept.length === 0) {
				kept.push(entry.slice(0, maxChars));
			}
			kept.push('... (Context truncated due to length limits)');
			break;
		}
		kept.push(entry);
		currentLen += addedLen;
	}

	return kept.join(separator);
}

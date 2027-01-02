import { describe, it, expect, vi } from 'vitest';
import {
	filterParentChunks,
	buildDiscoveryFilterQuery,
	getAdaptiveMinSimilarity,
	getDuplicateThreshold,
	computeCentroidEmbedding,
} from './searchUtils';
import type { App } from 'obsidian';
import type { ParentChunk, ChildChunk } from '../../../shared/types/rag.types';

describe('searchUtils - filterParentChunks', () => {
	const chunks: ParentChunk[] = [
		{ id: '1', path: 'projects/ai/nlp.md', text: 'chunk 1', chunkIndex: 0 },
		{ id: '2', path: 'projects/web/svelte.md', text: 'chunk 2', chunkIndex: 0 },
		{ id: '3', path: 'daily/2026-10-08.md', text: 'chunk 3', chunkIndex: 0 },
	];

	it('필터 쿼리가 비어있으면 모든 청크를 반환한다', () => {
		const mockApp = {} as unknown as App;
		expect(filterParentChunks(mockApp, chunks, '')).toEqual(chunks);
		expect(filterParentChunks(mockApp, chunks, '   ')).toEqual(chunks);
	});

	it('일반 텍스트 쿼리는 경로(대소문자 무시)를 기준으로 필터링한다', () => {
		const mockApp = {} as unknown as App;
		const res = filterParentChunks(mockApp, chunks, 'Projects');
		expect(res).toHaveLength(2);
		expect(res.map(c => c.id)).toEqual(['1', '2']);
	});

	it('#태그 쿼리는 대소문자를 구분하지 않고 중첩 태그까지 매칭한다', () => {
		const mockApp = {
			metadataCache: {
				getCache: vi.fn((path: string) => {
					if (path === 'projects/ai/nlp.md') {
						return { tags: [{ tag: '#AI/DeepLearning' }] };
					}
					if (path === 'projects/web/svelte.md') {
						return { tags: [{ tag: '#frontend' }] };
					}
					return null;
				}),
			},
		} as unknown as App;

		// 부모 태그 #ai 검색 시 #AI/DeepLearning 매칭
		const matched = filterParentChunks(mockApp, chunks, '#ai');
		expect(matched).toHaveLength(1);
		expect(matched[0].id).toBe('1');

		// 대소문자 혼합 검색
		const matchedFrontend = filterParentChunks(mockApp, chunks, '#FRONTEND');
		expect(matchedFrontend).toHaveLength(1);
		expect(matchedFrontend[0].id).toBe('2');
	});

	it('구조화 folder:"..." 토큰은 공백 포함 폴더와 경로 경계를 정확히 매칭하고 다중 폴더는 OR로 결합한다', () => {
		const extendedChunks: ParentChunk[] = [
			{ id: '1', path: 'notes/a.md', text: 'chunk 1', chunkIndex: 0 },
			{ id: '2', path: 'footnotes/b.md', text: 'chunk 2', chunkIndex: 0 },
			{ id: '3', path: '01 Projects/My Notes/c.md', text: 'chunk 3', chunkIndex: 0 },
			{ id: '4', path: 'archive/d.md', text: 'chunk 4', chunkIndex: 0 },
		];
		const mockApp = {
			metadataCache: {
				getCache: vi.fn((path: string) => {
					if (path === 'notes/a.md') return { tags: [{ tag: '#rag' }] };
					if (path === '01 Projects/My Notes/c.md') return { tags: [{ tag: '#rag/search' }] };
					return null;
				}),
			},
		} as unknown as App;

		// notes 폴더 선택 시 footnotes가 오매칭되지 않아야 함
		const onlyNotes = filterParentChunks(mockApp, extendedChunks, 'folder:"notes"');
		expect(onlyNotes.map(c => c.id)).toEqual(['1']);

		// 공백 포함 폴더 + 다중 폴더(OR) + 태그(AND)
		const combinedQuery = buildDiscoveryFilterQuery(['notes', '01 Projects/My Notes'], ['rag']);
		expect(combinedQuery).toBe('folder:"notes" folder:"01 Projects/My Notes" #rag');
		const matched = filterParentChunks(mockApp, extendedChunks, combinedQuery);
		expect(matched.map(c => c.id)).toEqual(['1', '3']);
	});

	it('buildDiscoveryFilterQuery는 중복을 제거하고 빈 입력이면 빈 문자열을 반환한다', () => {
		expect(buildDiscoveryFilterQuery([], [], '')).toBe('');
		expect(
			buildDiscoveryFilterQuery(['Notes/', 'notes'], ['#AI', 'ai', 'dev'], '  extra  '),
		).toBe('folder:"Notes" #AI #dev extra');
	});
});

describe('searchUtils - getAdaptiveMinSimilarity & computeCentroidEmbedding', () => {
	it('getAdaptiveMinSimilarity adjusts threshold for OpenAI and custom models while respecting explicit overrides', () => {
		expect(getAdaptiveMinSimilarity(0.55, 'text-embedding-3-small')).toBe(0.3);
		expect(getAdaptiveMinSimilarity(0.68, 'text-embedding-3-small')).toBe(0.37);
		expect(getAdaptiveMinSimilarity(0.55, 'ibm-granite/granite-embedding-97m-multilingual-r2')).toBe(0.55);
		expect(getAdaptiveMinSimilarity(0.55, 'text-embedding-3-small', 0.45)).toBe(0.45);
	});

	it('getDuplicateThreshold uses model defaults and respects explicit overrides', () => {
		expect(getDuplicateThreshold('ibm-granite/granite-embedding-97m-multilingual-r2')).toBe(0.90);
		expect(getDuplicateThreshold('text-embedding-f2llm-v2-0.6b')).toBe(0.85);
		expect(getDuplicateThreshold(undefined)).toBe(0.85);
		// 0 = 자동
		expect(getDuplicateThreshold('ibm-granite/granite-embedding-97m-multilingual-r2', 0)).toBe(0.90);
		expect(getDuplicateThreshold('text-embedding-f2llm-v2-0.6b', 0.8)).toBe(0.8);
	});

	it('computeCentroidEmbedding returns L2-normalized mean vector across child chunks', () => {
		const children: ChildChunk[] = [
			{ id: 'c1', parentId: 'p1', path: 'a.md', text: '1', chunkIndex: 0, embedding: [1, 0] },
			{ id: 'c2', parentId: 'p1', path: 'a.md', text: '2', chunkIndex: 1, embedding: [0, 1] },
		];
		const centroid = computeCentroidEmbedding(children);
		expect(centroid).not.toBeNull();
		expect(centroid?.[0]).toBeCloseTo(Math.SQRT1_2, 5);
		expect(centroid?.[1]).toBeCloseTo(Math.SQRT1_2, 5);
	});

	it('computeCentroidEmbedding skips non-finite embeddings and returns null when none are finite', () => {
		const mixed: ChildChunk[] = [
			{ id: 'c1', parentId: 'p1', path: 'a.md', text: '1', chunkIndex: 0, embedding: [Number.NaN, 0] },
			{ id: 'c2', parentId: 'p1', path: 'a.md', text: '2', chunkIndex: 1, embedding: [1, 0] },
		];
		expect(computeCentroidEmbedding(mixed)).toEqual([1, 0]);

		const invalidOnly: ChildChunk[] = [
			{ id: 'c1', parentId: 'p1', path: 'a.md', text: '1', chunkIndex: 0, embedding: [Number.NaN, 1] },
			{ id: 'c2', parentId: 'p1', path: 'a.md', text: '2', chunkIndex: 1, embedding: [Number.POSITIVE_INFINITY, 0] },
		];
		expect(computeCentroidEmbedding(invalidOnly)).toBeNull();
	});
});

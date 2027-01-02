import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { TFile } from 'obsidian';
import type { SearchResult } from '../../../shared/types/rag.types';

const searchVaultMock = vi.fn<(...args: unknown[]) => Promise<SearchResult[]>>();
vi.mock('../search', () => ({
	searchVault: (...args: unknown[]) => searchVaultMock(...args),
}));

import { buildContextFromActiveFile } from './discoveryContext';

// searchVault(query, parents, db, embedFn, topK, minSimilarity, ...)
const MIN_SIM_ARG = 5;

const EMBED_FN_ARG = 3;

let fileCounter = 0;

function makePlugin(
	rag: { minSimilarity?: number; relatedNotesMinSimilarity?: number; duplicateThreshold?: number },
	modelId = 'text-embedding-f2llm-v2-0.6b',
	overrides?: {
		indexedChildChunks?: Array<{ id: string; parentId: string; path: string; text: string; chunkIndex: number; embedding?: number[] | Float32Array }>;
		documentCentroids?: Map<string, Float32Array>;
	},
) {
	return {
		app: { metadataCache: { getCache: () => null } },
		settings: {
			rag: { parentChunkSize: 2000, ...rag },
			connections: {
				embedding: { mode: 'custom', modelId },
				providers: [],
			},
		},
		indexer: {
			projectId: 'p',
			indexedFileCount: 2,
			oramaDb: {},
			indexedParentChunks: [
				{ id: 'pa', path: 'active.md', text: 'x'.repeat(200) },
				{ id: 'pb', path: 'other.md', text: 'y'.repeat(200) },
			],
			indexedChildChunks: overrides?.indexedChildChunks ?? [
				{ id: 'ca', parentId: 'pa', path: 'active.md', text: 'x', chunkIndex: 0, embedding: [1, 0] },
			],
			documentCentroids: overrides?.documentCentroids,
		},
	} as never;
}

function makeFile(): TFile {
	// 파일마다 mtime을 달리하여 모듈 수준 결과 캐시를 우회
	return { path: 'active.md', stat: { mtime: ++fileCounter } } as unknown as TFile;
}

describe('buildContextFromActiveFile - threshold settings', () => {
	beforeEach(() => {
		searchVaultMock.mockReset();
		searchVaultMock.mockResolvedValue([]);
	});

	it('uses the model-adaptive default when nothing is set', async () => {
		await buildContextFromActiveFile(makePlugin({ minSimilarity: 0, relatedNotesMinSimilarity: 0 }), makeFile(), '');
		expect(searchVaultMock.mock.calls[0][MIN_SIM_ARG]).toBe(0.3);
	});

	it('falls back to Min Similarity when the related-notes override is 0', async () => {
		await buildContextFromActiveFile(makePlugin({ minSimilarity: 0.5, relatedNotesMinSimilarity: 0 }), makeFile(), '');
		expect(searchVaultMock.mock.calls[0][MIN_SIM_ARG]).toBe(0.5);
	});

	it('prefers the related-notes override over Min Similarity', async () => {
		await buildContextFromActiveFile(makePlugin({ minSimilarity: 0.5, relatedNotesMinSimilarity: 0.4 }), makeFile(), '');
		expect(searchVaultMock.mock.calls[0][MIN_SIM_ARG]).toBe(0.4);
	});

	it('applies the duplicate threshold override', async () => {
		const hit = (score: number) => ({
			chunk: { id: 'pb', path: 'other.md', text: 'y'.repeat(200) },
			score,
			vectorScore: score,
			rawVectorScore: score,
		}) as unknown as SearchResult;

		searchVaultMock.mockResolvedValue([hit(0.82)]);
		const auto = await buildContextFromActiveFile(makePlugin({ duplicateThreshold: 0 }), makeFile(), '');
		expect(auto.duplicateNote).toBeNull(); // 자동: 0.85

		searchVaultMock.mockResolvedValue([hit(0.82)]);
		const custom = await buildContextFromActiveFile(makePlugin({ duplicateThreshold: 0.8 }), makeFile(), '');
		expect(custom.duplicateNote?.chunk.path).toBe('other.md');
	});

	it('invalidates the context cache for the same file when thresholds change', async () => {
		const hit = (score: number) => ({
			chunk: { id: 'pb', path: 'other.md', text: 'y'.repeat(200) },
			score,
			vectorScore: score,
			rawVectorScore: score,
		}) as unknown as SearchResult;

		const sameFile = makeFile();
		searchVaultMock.mockResolvedValue([hit(0.82)]);

		const first = await buildContextFromActiveFile(
			makePlugin({ relatedNotesMinSimilarity: 0.3, duplicateThreshold: 0 }),
			sameFile,
			'',
		);
		expect(first.duplicateNote).toBeNull();
		expect(searchVaultMock).toHaveBeenCalledTimes(1);

		// 동일 파일(동일 mtime)에서 캐시 히트
		await buildContextFromActiveFile(
			makePlugin({ relatedNotesMinSimilarity: 0.3, duplicateThreshold: 0 }),
			sameFile,
			'',
		);
		expect(searchVaultMock).toHaveBeenCalledTimes(1);

		// 임계값 변경 시 캐시 미스되어 재검색 및 중복 판정 반영
		const second = await buildContextFromActiveFile(
			makePlugin({ relatedNotesMinSimilarity: 0.3, duplicateThreshold: 0.8 }),
			sameFile,
			'',
		);
		expect(searchVaultMock).toHaveBeenCalledTimes(2);
		expect(second.duplicateNote?.chunk.path).toBe('other.md');
	});
});

describe('buildContextFromActiveFile - documentCentroids priority', () => {
	beforeEach(() => {
		searchVaultMock.mockReset();
		searchVaultMock.mockResolvedValue([]);
	});

	it('현재 파일의 인라인 embedding이 해제되어 있으면 documentCentroids 캐시로 폴백한다', async () => {
		const plugin = makePlugin({ minSimilarity: 0.3 }, 'text-embedding-f2llm-v2-0.6b', {
			indexedChildChunks: [
				{ id: 'ca', parentId: 'pa', path: 'active.md', text: 'x', chunkIndex: 0 },
			],
			documentCentroids: new Map<string, Float32Array>([
				['active.md', new Float32Array([0, 1])],
			]),
		});

		await buildContextFromActiveFile(plugin, makeFile(), '');
		expect(searchVaultMock).toHaveBeenCalledTimes(1);
		const embedFn = searchVaultMock.mock.calls[0][EMBED_FN_ARG] as (texts: string[]) => Promise<number[][]>;
		const vectors = await embedFn(['query']);
		expect(vectors).toEqual([[0, 1]]);
	});

	it('documentCentroids가 있어도 현재 파일의 인라인 embedding이 존재하면 이를 우선 사용한다', async () => {
		const plugin = makePlugin({ minSimilarity: 0.3 }, 'text-embedding-f2llm-v2-0.6b', {
			indexedChildChunks: [
				{ id: 'ca', parentId: 'pa', path: 'active.md', text: 'x', chunkIndex: 0, embedding: [1, 0] },
			],
			documentCentroids: new Map<string, Float32Array>([
				['active.md', new Float32Array([0, 1])],
			]),
		});

		await buildContextFromActiveFile(plugin, makeFile(), '');
		expect(searchVaultMock).toHaveBeenCalledTimes(1);
		const embedFn = searchVaultMock.mock.calls[0][EMBED_FN_ARG] as (texts: string[]) => Promise<number[][]>;
		const vectors = await embedFn(['query']);
		expect(vectors).toEqual([[1, 0]]);
	});
});

describe('buildContextFromActiveFile - empty note & MOC fallback', () => {
	beforeEach(() => {
		searchVaultMock.mockReset();
		searchVaultMock.mockResolvedValue([]);
	});

	function makeFallbackPlugin(options: {
		content?: string;
		cache?: Record<string, unknown> | null;
		extraOtherChunks?: Array<{ id: string; path: string; text: string; chunkIndex: number }>;
	}) {
		const others = options.extraOtherChunks ?? [
			{ id: 'pb', path: 'other.md', text: 'y'.repeat(200), chunkIndex: 0 },
		];
		return {
			app: {
				metadataCache: { getCache: () => options.cache ?? null },
				vault: { read: vi.fn().mockResolvedValue(options.content ?? '') },
			},
			settings: {
				rag: { parentChunkSize: 2000, minSimilarity: 0.3 },
				connections: {
					embedding: { mode: 'custom', modelId: 'text-embedding-f2llm-v2-0.6b' },
					providers: [],
				},
			},
			indexer: {
				projectId: 'p',
				indexedFileCount: others.length + 1,
				oramaDb: {},
				indexedParentChunks: others,
				indexedChildChunks: [],
				embed: vi.fn().mockResolvedValue([[1, 0]]),
			},
		} as never;
	}

	function makeNamedFile(path: string, basename: string): TFile {
		return { path, basename, stat: { mtime: ++fileCounter } } as unknown as TFile;
	}

	it('빈 노트는 제목 기반 폴백 검색을 수행하고 duplicateNote는 null로 유지한다', async () => {
		const highScoreHit = {
			chunk: { id: 'pb', path: 'other.md', text: 'y'.repeat(200) },
			score: 0.95,
			vectorScore: 0.95,
			rawVectorScore: 0.95,
		} as unknown as SearchResult;
		searchVaultMock.mockResolvedValue([highScoreHit]);

		const res = await buildContextFromActiveFile(
			makeFallbackPlugin({ content: '' }),
			makeNamedFile('Notes/Vector Search.md', 'Vector Search'),
			'',
		);

		expect(searchVaultMock).toHaveBeenCalledTimes(1);
		expect(searchVaultMock.mock.calls[0][0]).toBe('Vector Search');
		expect(res.contextMode).toBe('empty-note');
		expect(res.duplicateNote).toBeNull();
		expect(res.similarNotes).toHaveLength(1);
	});

	it('MOC 파일명 및 #moc 태그 노트는 MOC 표식을 제거하고 메타데이터를 조합해 최대 12건을 반환한다', async () => {
		const hits = Array.from({ length: 15 }, (_, i) => ({
			chunk: { id: `p${i}`, path: `note_${i}.md`, text: 'z'.repeat(120) },
			score: 0.8 - i * 0.01,
			vectorScore: 0.8 - i * 0.01,
			rawVectorScore: 0.8 - i * 0.01,
		})) as unknown as SearchResult[];
		searchVaultMock.mockResolvedValue(hits);

		const res = await buildContextFromActiveFile(
			makeFallbackPlugin({
				content: '---\ntags: [moc, machine-learning]\naliases: [AI Index, 인공지능]\n---\n',
				cache: {
					frontmatter: {
						tags: ['moc', 'machine-learning'],
						aliases: ['AI Index', '인공지능'],
						description: 'Core AI notes',
					},
				},
			}),
			makeNamedFile('MOCs/AI MOC.md', 'AI MOC'),
			'',
		);

		expect(searchVaultMock).toHaveBeenCalledTimes(1);
		const usedQuery = searchVaultMock.mock.calls[0][0] as string;
		expect(usedQuery).toContain('AI');
		expect(usedQuery).toContain('AI Index');
		expect(usedQuery).toContain('Core AI notes');
		expect(usedQuery).toContain('machine-learning');
		expect(usedQuery).not.toMatch(/\bmoc\b/i);
		expect(res.contextMode).toBe('moc');
		expect(res.similarNotes).toHaveLength(12);
		expect(res.duplicateNote).toBeNull();
	});

	it('Untitled 또는 제목 없음 기본 파일명의 빈 노트는 무의미한 폴백 검색을 생략한다', async () => {
		const resEn = await buildContextFromActiveFile(
			makeFallbackPlugin({ content: '' }),
			makeNamedFile('Untitled 2.md', 'Untitled 2'),
			'',
		);
		const resKo = await buildContextFromActiveFile(
			makeFallbackPlugin({ content: '   ' }),
			makeNamedFile('제목 없음.md', '제목 없음'),
			'',
		);

		expect(searchVaultMock).not.toHaveBeenCalled();
		expect(resEn.contextMode).toBe('empty-note');
		expect(resEn.similarNotes).toEqual([]);
		expect(resKo.contextMode).toBe('empty-note');
		expect(resKo.similarNotes).toEqual([]);
	});

	it('충분한 본문이 있는 일반 노트는 기존 content 모드를 유지하고 최대 8건만 반환한다', async () => {
		const hits = Array.from({ length: 12 }, (_, i) => ({
			chunk: { id: `p${i}`, path: `note_${i}.md`, text: 'w'.repeat(120) },
			score: 0.8 - i * 0.01,
			vectorScore: 0.8 - i * 0.01,
			rawVectorScore: 0.8 - i * 0.01,
		})) as unknown as SearchResult[];
		searchVaultMock.mockResolvedValue(hits);

		const res = await buildContextFromActiveFile(
			makePlugin({ minSimilarity: 0.3 }),
			makeFile(),
			'',
		);

		expect(res.contextMode).toBe('content');
		expect(res.similarNotes).toHaveLength(8);
	});
});

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { DEFAULT_SETTINGS } from '../../../core/settings/defaultSettings';
import type { SearchResult } from '../../../shared/types/rag.types';
import type { ChatRagSource, RagPipelineStep } from '../../../shared/types/chat.types';

vi.mock('../../rag/search', () => ({
	searchVault: vi.fn(),
	formatRagContext: vi.fn((results: SearchResult[]) =>
		results.map((r) => `[${r.chunk.path}] ${r.chunk.text}`).join('\n'),
	),
}));

vi.mock('../../rag/reranker', () => ({
	rerankChunks: vi.fn(),
}));

vi.mock('../../rag/queryOptimizer', () => ({
	optimizeSearchQueries: vi.fn(),
	generateBroadFallbackQuery: vi.fn(),
	generateCragFallbackPlan: vi.fn(),
}));

import { searchVault } from '../../rag/search';
import { rerankChunks } from '../../rag/reranker';
import { optimizeSearchQueries, generateCragFallbackPlan } from '../../rag/queryOptimizer';
import { resolveRagSearchFlag, performRagSearch } from './ragSearchHelper';

function makeResult(id: string, path: string, text: string, score = 0.8, rawVectorScore = 0.8): SearchResult {
	return {
		chunk: {
			id,
			path,
			text,
			chunkIndex: 0,
		},
		score,
		rawVectorScore,
		bm25Score: 5.0,
	};
}

function makeIndexer(paths: string[]) {
	return {
		indexedParentChunks: paths.map((p, i) => ({
			id: `c-${i}`,
			path: p,
			title: p,
			text: `content of ${p}`,
			chunkIndex: 0,
			mtime: 1000,
		})),
		oramaDb: {},
		embed: vi.fn().mockResolvedValue([[0.1, 0.2]]),
	} as unknown as import('../../rag/indexer').VaultIndexer;
}

describe('ragSearchHelper', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	describe('resolveRagSearchFlag', () => {
		it('ragEnabled가 false면 useRagContext가 true여도 false를 반환한다', () => {
			expect(resolveRagSearchFlag({ ragEnabled: false, useRagContext: true })).toBe(false);
		});

		it('ragEnabled가 true일 때 useRagContext=false면 비활성화, 그 외에는 활성화한다', () => {
			expect(resolveRagSearchFlag({ ragEnabled: true, useRagContext: false })).toBe(false);
			expect(resolveRagSearchFlag({ ragEnabled: true, useRagContext: true })).toBe(true);
			expect(resolveRagSearchFlag({ ragEnabled: true })).toBe(true);
		});
	});

	describe('performRagSearch', () => {
		it('filterPaths와 excludePaths를 반영해 검색하고 단계/출처/컨텍스트를 병합한다', async () => {
			const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as typeof DEFAULT_SETTINGS;
			settings.rag.topK = 3;
			settings.rag.enableQueryOptimization = false;
			settings.rag.enableCragFallback = false;

			const steps: RagPipelineStep[] = [];
			let foundSources: ChatRagSource[] = [];

			vi.mocked(searchVault).mockResolvedValueOnce([
				makeResult('c-0', 'ProjectA/doc1.md', 'TypeScript 가이드 내용', 0.9),
				makeResult('c-1', 'ProjectA/doc1.md', '중복 경로 하위 청크', 0.7),
			]);

			const res = await performRagSearch({
				userText: 'TypeScript',
				rag: settings.rag,
				connections: settings.connections,
				existingContext: '기존 첨부 컨텍스트',
				indexer: makeIndexer(['ProjectA/doc1.md', 'ProjectA/excluded.md', 'Other/doc2.md']),
				filterPaths: ['ProjectA'],
				excludePaths: ['ProjectA/excluded.md'],
				onStepChange: (s) => steps.push(s),
				onSourcesFound: (srcs) => {
					foundSources = srcs;
				},
			});

			const callArgs = vi.mocked(searchVault).mock.calls[0];
			expect(callArgs[7]).toEqual(['ProjectA/doc1.md']);
			expect(steps).toEqual(['searching', 'generating']);
			expect(foundSources).toHaveLength(1);
			expect(foundSources[0].filePath).toBe('ProjectA/doc1.md');
			expect(res.ragContext).toContain('기존 첨부 컨텍스트');
			expect(res.ragContext).toContain('[ProjectA/doc1.md]');
			expect(res.ragChunksForLog).toHaveLength(2);
		});

		it('filterPaths와 excludePaths에 후행 슬래시나 백슬래시가 포함되어도 정규화하여 매칭·제외한다', async () => {
			const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as typeof DEFAULT_SETTINGS;
			settings.rag.enableQueryOptimization = false;
			settings.rag.enableCragFallback = false;

			vi.mocked(searchVault).mockResolvedValueOnce([
				makeResult('c-0', 'ProjectA/doc1.md', '매칭 문서', 0.9),
			]);

			await performRagSearch({
				userText: 'query',
				rag: settings.rag,
				connections: settings.connections,
				existingContext: undefined,
				indexer: makeIndexer(['ProjectA/doc1.md', 'ProjectA/excluded.md', 'Other/doc2.md']),
				filterPaths: ['ProjectA/'],
				excludePaths: ['ProjectA\\excluded.md'],
			});

			const callArgs = vi.mocked(searchVault).mock.calls[0];
			expect(callArgs[1].map((c) => c.path)).toEqual(['ProjectA/doc1.md']);
			expect(callArgs[7]).toEqual(['ProjectA/doc1.md']);
		});

		it('검색 결과가 비어 있으면 단계를 null로 초기화하고 기존 컨텍스트를 유지한다', async () => {
			const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as typeof DEFAULT_SETTINGS;
			settings.rag.enableCragFallback = false;
			vi.mocked(searchVault).mockResolvedValueOnce([]);

			const steps: RagPipelineStep[] = [];
			const res = await performRagSearch({
				userText: '없는 키워드',
				rag: settings.rag,
				connections: settings.connections,
				existingContext: 'keep-me',
				indexer: makeIndexer(['a.md']),
				onStepChange: (s) => steps.push(s),
			});

			expect(steps).toEqual(['searching', null]);
			expect(res).toEqual({ ragContext: 'keep-me', ragChunksForLog: undefined });
		});

		it('쿼리 최적화, 저신뢰 CRAG 폴백, 리랭커 파이프라인을 순서대로 실행한다', async () => {
			const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as typeof DEFAULT_SETTINGS;
			settings.rag.topK = 2;
			settings.rag.enableQueryOptimization = true;
			settings.rag.enableCragFallback = true;
			settings.connections.providers = [
				{
					id: 'p-task',
					type: 'openai',
					credential: 'sk-1',
					availableModels: ['gpt-4o-mini'],
					isVerified: true,
				},
				{
					id: 'p-rerank',
					type: 'custom',
					credential: 'co-1',
					availableModels: ['rerank-v3'],
					isVerified: true,
				},
			];
			settings.connections.taskProviderId = 'p-task';
			settings.connections.taskModelId = 'gpt-4o-mini';
			settings.connections.rerankerProviderId = 'p-rerank';
			settings.connections.rerankerModelId = 'rerank-v3';

			vi.mocked(optimizeSearchQueries).mockResolvedValueOnce({
				extraQueries: [{ query: 'expanded query', weight: 0.8 }],
				status: 'ok',
			});

			// 1차 검색: 저신뢰 결과 -> CRAG 폴백 트리거
			const lowConf: SearchResult = {
				...makeResult('c-low', 'low.md', '약한 매치', 0.2, 0.2),
				bm25Score: 1.0,
			};
			const fallbackHit = makeResult('c-fb', 'fb.md', '넓은 검색 매치', 0.9, 0.9);
			vi.mocked(searchVault)
				.mockResolvedValueOnce([lowConf])
				.mockResolvedValueOnce([fallbackHit]);

			const hydeText = '가상 노트 본문 내용입니다. 충분히 긴 개념 설명 문장을 포함하고 있습니다.';
			vi.mocked(generateCragFallbackPlan).mockResolvedValueOnce({
				broadQuery: 'broad fallback query',
				hydeDocument: hydeText,
			});
			vi.mocked(rerankChunks).mockResolvedValueOnce([fallbackHit]);

			const steps: RagPipelineStep[] = [];
			const res = await performRagSearch({
				userText: '복잡한 질문',
				rag: settings.rag,
				connections: settings.connections,
				existingContext: undefined,
				indexer: makeIndexer(['low.md', 'fb.md']),
				onStepChange: (s) => steps.push(s),
			});

			expect(optimizeSearchQueries).toHaveBeenCalledTimes(1);
			expect(generateCragFallbackPlan).toHaveBeenCalledTimes(1);
			expect(searchVault).toHaveBeenCalledTimes(2);
			expect(vi.mocked(searchVault).mock.calls[1][8]).toEqual(
				expect.objectContaining({
					extraQueries: [{ query: hydeText, weight: 0.5, vectorOnly: true }],
				}),
			);
			expect(rerankChunks).toHaveBeenCalledTimes(1);
			// mergeSearchResults가 1차 결과와 CRAG 폴백(0.7 가중치)을 비파괴 병합해 리랭커로 넘겼는지 검증
			const mergedPassedToReranker = vi.mocked(rerankChunks).mock.calls[0][1];
			expect(mergedPassedToReranker.map((r) => r.chunk.id)).toEqual(['c-fb', 'c-low']);
			expect(mergedPassedToReranker[0].score).toBeCloseTo(0.63, 5);
			expect(mergedPassedToReranker[1].score).toBeCloseTo(0.2, 5);
			expect(steps).toEqual(['rewriting', 'searching', 'reranking', 'generating']);
			expect(res.ragContext).toContain('[fb.md]');
		});

		it('AbortError는 그대로 재전파하고, 일반 에러는 기존 컨텍스트로 폴백한다', async () => {
			const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as typeof DEFAULT_SETTINGS;

			const abortErr = new Error('Aborted');
			abortErr.name = 'AbortError';
			vi.mocked(searchVault).mockRejectedValueOnce(abortErr);

			await expect(
				performRagSearch({
					userText: 'q',
					rag: settings.rag,
					connections: settings.connections,
					existingContext: 'ctx',
					indexer: makeIndexer(['a.md']),
				}),
			).rejects.toThrow('Aborted');

			vi.mocked(searchVault).mockRejectedValueOnce(new Error('index broken'));
			const res = await performRagSearch({
				userText: 'q',
				rag: settings.rag,
				connections: settings.connections,
				existingContext: 'ctx',
				indexer: makeIndexer(['a.md']),
			});
			expect(res).toEqual({ ragContext: 'ctx', ragChunksForLog: undefined });
		});

		it('filterPaths 없이 excludePaths만 전달되면 options.excludedPaths로 Orama 사전 제외를 전달한다', async () => {
			const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as typeof DEFAULT_SETTINGS;
			settings.rag.enableQueryOptimization = false;
			settings.rag.enableCragFallback = false;
			vi.mocked(searchVault).mockResolvedValueOnce([makeResult('c-0', 'ok.md', 'allowed')]);

			await performRagSearch({
				userText: 'query',
				rag: settings.rag,
				connections: settings.connections,
				existingContext: undefined,
				indexer: makeIndexer(['ok.md', 'secret.md']),
				excludePaths: ['secret.md'],
			});

			const callArgs = vi.mocked(searchVault).mock.calls[0];
			expect(callArgs[7]).toBeUndefined();
			expect(callArgs[8]).toEqual(expect.objectContaining({ excludedPaths: ['secret.md'] }));
		});

		it('filterPaths Set 매칭이 정확 파일 경로, 점 포함 폴더, 유사 접두사 비매칭을 올바르게 처리한다', async () => {
			const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as typeof DEFAULT_SETTINGS;
			settings.rag.enableQueryOptimization = false;
			settings.rag.enableCragFallback = false;
			vi.mocked(searchVault).mockResolvedValueOnce([makeResult('c-0', 'Projects/a.md', 'ok')]);

			await performRagSearch({
				userText: 'query',
				rag: settings.rag,
				connections: settings.connections,
				existingContext: undefined,
				indexer: makeIndexer([
					'Projects/a.md',
					'Projects2/should-not-match.md',
					'v1.0/sub/doc.md',
					'exact.md',
					'exact.md.bak',
				]),
				filterPaths: ['Projects', 'v1.0', 'exact.md'],
			});

			const callArgs = vi.mocked(searchVault).mock.calls[0];
			expect(callArgs[7]).toEqual(['Projects/a.md', 'v1.0/sub/doc.md', 'exact.md']);
		});

		it('hybridAlpha = 0(순수 BM25)일 때 CRAG 폴백은 vectorOnly HyDE를 전달하지 않는다', async () => {
			const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as typeof DEFAULT_SETTINGS;
			settings.rag.topK = 2;
			settings.rag.hybridAlpha = 0;
			settings.rag.enableCragFallback = true;
			settings.connections.providers = [
				{
					id: 'p-task',
					type: 'openai',
					credential: 'sk-1',
					availableModels: ['gpt-4o-mini'],
					isVerified: true,
				},
			];
			settings.connections.taskProviderId = 'p-task';
			settings.connections.taskModelId = 'gpt-4o-mini';

			vi.mocked(searchVault)
				.mockResolvedValueOnce([])
				.mockResolvedValueOnce([makeResult('c-fb', 'fb.md', 'bm25 hit', 0.5, 0)]);
			vi.mocked(generateCragFallbackPlan).mockResolvedValueOnce({
				broadQuery: 'broad bm25 query',
				hydeDocument: '충분히 긴 가상 문서이지만 순수 BM25 모드에서는 전달되지 않아야 합니다.',
			});

			await performRagSearch({
				userText: '질문',
				rag: settings.rag,
				connections: settings.connections,
				existingContext: undefined,
				indexer: makeIndexer(['fb.md']),
			});

			expect(searchVault).toHaveBeenCalledTimes(2);
			const fallbackOpts = vi.mocked(searchVault).mock.calls[1][8];
			expect(fallbackOpts?.extraQueries).toBeUndefined();
		});

		it('CRAG 응답에 broadQuery가 없고 유효한 hydeDocument만 있으면 벡터 전용(alpha=1.0) 폴백을 수행한다', async () => {
			const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as typeof DEFAULT_SETTINGS;
			settings.rag.topK = 2;
			settings.rag.hybridAlpha = 0.5;
			settings.rag.enableCragFallback = true;
			settings.connections.providers = [
				{
					id: 'p-task',
					type: 'openai',
					credential: 'sk-1',
					availableModels: ['gpt-4o-mini'],
					isVerified: true,
				},
			];
			settings.connections.taskProviderId = 'p-task';
			settings.connections.taskModelId = 'gpt-4o-mini';

			const hydeText = '최종 일관성은 분산 환경에서 복제본이 점진적으로 동일한 상태에 수렴하는 모델입니다.';
			vi.mocked(searchVault)
				.mockResolvedValueOnce([])
				.mockResolvedValueOnce([makeResult('c-h', 'concept.md', '일관성 개념', 0.8, 0.8)]);
			vi.mocked(generateCragFallbackPlan).mockResolvedValueOnce({
				broadQuery: null,
				hydeDocument: hydeText,
			});

			const res = await performRagSearch({
				userText: '최종 일관성',
				rag: settings.rag,
				connections: settings.connections,
				existingContext: undefined,
				indexer: makeIndexer(['concept.md']),
			});

			expect(searchVault).toHaveBeenCalledTimes(2);
			const fallbackCall = vi.mocked(searchVault).mock.calls[1];
			expect(fallbackCall[0]).toBe(hydeText);
			expect(fallbackCall[6]).toBe(1.0);
			expect(res.ragContext).toContain('[concept.md]');
		});
	});
});

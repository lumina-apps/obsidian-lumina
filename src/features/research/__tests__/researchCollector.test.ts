import { describe, it, expect, vi, beforeEach } from 'vitest';
import { TFile, type App } from 'obsidian';
import { fetchAndExtractWebPage } from '../../../core/web/webPageExtractor';
import type { VaultIndexer } from '../../rag/indexer';
import { searchVault } from '../../rag/search';
import { EvidenceStore } from '../engine/evidenceStore';
import {
	collectEvidenceForQuestions,
	resolveAllowedPathsForFolder,
} from '../engine/researchCollector';
import type { WebSearchSettings } from '../../../core/settings/settings.types';

vi.mock('../../../core/web/webPageExtractor', () => ({
	WebFetchAbortError: class WebFetchAbortError extends Error {},
	fetchAndExtractWebPage: vi.fn().mockResolvedValue({
		ok: true,
		needsManualInput: false,
		markdownText: 'X'.repeat(250),
		metadata: { title: 'Extracted Title' },
	}),
}));

vi.mock('../../rag/search', () => ({
	searchVault: vi.fn(),
}));

describe('researchCollector', () => {
	beforeEach(() => {
		vi.mocked(fetchAndExtractWebPage).mockClear();
		vi.mocked(searchVault).mockReset();
	});

	it('uses provider rawContent when available and skips network extraction', async () => {
		const store = new EvidenceStore();
		const wsSettings: WebSearchSettings = {
			enabled: true,
			activeProviderId: 'tavily',
			providers: [{ type: 'tavily', apiKey: 'tvly-test' }],
			maxResults: 5,
			maxContentLength: 2000,
		};
		const searchMock = vi.fn().mockResolvedValue([
			{
				title: 'Direct Full',
				url: 'https://a.example.com/1',
				content: 'short snippet',
				rawContent: 'F'.repeat(300),
			},
		]);

		const res = await collectEvidenceForQuestions({
			app: { vault: { getAbstractFileByPath: () => null, getFiles: () => [] } } as unknown as App,
			indexer: null,
			webSearchSettings: wsSettings,
			scope: 'web',
			questions: [{ id: 'q1', question: 'Q', vaultQuery: 'v', webQuery: 'w', enabled: true }],
			evidenceStore: store,
			maxVaultSources: 5,
			maxWebSources: 5,
			enableWebFullExtract: true,
			webProviderFactory: () => ({ search: searchMock }),
		});

		expect(res.webAdded).toBe(1);
		expect(searchMock).toHaveBeenCalledWith('w', expect.any(Number), expect.objectContaining({ includeRawContent: true }));
		expect(store.toArray()[0].extractStatus).toBe('full');
	});

	it('falls back to webPageExtractor when provider returns snippet only in Pro mode', async () => {
		const store = new EvidenceStore();
		const wsSettings: WebSearchSettings = {
			enabled: true,
			activeProviderId: 'tavily',
			providers: [{ type: 'tavily', apiKey: 'tvly-test' }],
			maxResults: 5,
			maxContentLength: 2000,
		};
		const res = await collectEvidenceForQuestions({
			app: { vault: { getAbstractFileByPath: () => new TFile(), getFiles: () => [] } } as unknown as App,
			indexer: null,
			webSearchSettings: wsSettings,
			scope: 'web',
			questions: [{ id: 'q1', question: 'Q', vaultQuery: 'v', webQuery: 'w', enabled: true }],
			evidenceStore: store,
			maxVaultSources: 5,
			maxWebSources: 5,
			enableWebFullExtract: true,
			webProviderFactory: () => ({
				search: vi.fn().mockResolvedValue([
					{ title: 'Snippet Only', url: 'https://b.example.com/1', content: 'short snippet' },
				]),
			}),
		});

		expect(res.webAdded).toBe(1);
		expect(store.toArray()[0].extractStatus).toBe('full');
		expect(store.toArray()[0].content.length).toBeGreaterThanOrEqual(250);
	});

	it('resolveAllowedPathsForFolder와 볼트 검색 수집을 수행한다', async () => {
		const noteA = new TFile();
		noteA.path = 'Research/NoteA.md';
		noteA.basename = 'NoteA';
		noteA.stat = { mtime: 123456, ctime: 0, size: 10 };
		const noteB = new TFile();
		noteB.path = 'Other/NoteB.md';
		noteB.basename = 'NoteB';

		const app = {
			vault: {
				getFiles: () => [noteA, noteB],
				getAbstractFileByPath: (p: string) => (p === noteA.path ? noteA : null),
			},
		} as unknown as App;

		expect(resolveAllowedPathsForFolder(app, 'Research')).toEqual(['Research/NoteA.md']);
		expect(resolveAllowedPathsForFolder(app, '  ')).toEqual([]);

		vi.mocked(searchVault).mockResolvedValueOnce([
			{
				chunk: { path: 'Research/NoteA.md', text: 'Vault evidence text' },
				rawVectorScore: 0.88,
				score: 0.88,
			},
		] as never);
		const indexer = {
			oramaDb: {},
			indexedParentChunks: [{ path: 'Research/NoteA.md', text: 'Vault evidence text' }],
			embed: vi.fn().mockResolvedValue([]),
			getCorpusTokenDf: vi.fn(() => undefined),
		} as unknown as VaultIndexer;

		const store = new EvidenceStore();
		const res = await collectEvidenceForQuestions({
			app,
			indexer,
			scope: 'vault',
			questions: [{ id: 'q1', question: 'Q', vaultQuery: 'v', webQuery: 'w', enabled: true }],
			evidenceStore: store,
			maxVaultSources: 5,
			maxWebSources: 0,
			enableWebFullExtract: false,
			allowedPaths: ['Research/NoteA.md'],
		});

		expect(res.vaultAdded).toBe(1);
		expect(store.toArray()[0]).toMatchObject({
			sourceType: 'vault',
			title: 'NoteA',
			score: 0.88,
			mtime: 123456,
		});
	});

	it('Free 스니펫 전용, blocked-fallback 마킹, 웹 미설정 사유, shouldStop 조기 중단을 처리한다', async () => {
		const wsSettings: WebSearchSettings = {
			enabled: true,
			activeProviderId: 'tavily',
			providers: [{ type: 'tavily', apiKey: 'tvly-test' }],
			maxResults: 5,
			maxContentLength: 2000,
		};

		// 1. Free 모드: fetchAndExtractWebPage 미호출 + snippet 유지
		const freeStore = new EvidenceStore();
		await collectEvidenceForQuestions({
			app: { vault: { getAbstractFileByPath: () => null, getFiles: () => [] } } as unknown as App,
			indexer: null,
			webSearchSettings: wsSettings,
			scope: 'web',
			questions: [{ id: 'q1', question: 'Q', vaultQuery: 'v', webQuery: 'w', enabled: true }],
			evidenceStore: freeStore,
			maxVaultSources: 5,
			maxWebSources: 5,
			enableWebFullExtract: false,
			webProviderFactory: () => ({
				search: vi.fn().mockResolvedValue([
					{ title: 'Free', url: 'https://free.example.com/1', content: 'snip' },
				]),
			}),
		});
		expect(fetchAndExtractWebPage).not.toHaveBeenCalled();
		expect(freeStore.toArray()[0].extractStatus).toBe('snippet');

		// 2. Pro 모드에서 차단/페이월 응답 시 blocked-fallback 마킹
		vi.mocked(fetchAndExtractWebPage).mockResolvedValueOnce({
			ok: false,
			needsManualInput: true,
			markdownText: '',
			metadata: { title: 'Paywall', fallbackReason: 'blocked-or-paywall' },
		});
		const blockedStore = new EvidenceStore();
		await collectEvidenceForQuestions({
			app: { vault: { getAbstractFileByPath: () => null, getFiles: () => [] } } as unknown as App,
			indexer: null,
			webSearchSettings: wsSettings,
			scope: 'web',
			questions: [{ id: 'q1', question: 'Q', vaultQuery: 'v', webQuery: 'w', enabled: true }],
			evidenceStore: blockedStore,
			maxVaultSources: 5,
			maxWebSources: 5,
			enableWebFullExtract: true,
			webProviderFactory: () => ({
				search: vi.fn().mockResolvedValue([
					{ title: 'Blocked', url: 'https://paywall.example.com/1', content: 'short' },
				]),
			}),
		});
		expect(blockedStore.toArray()[0].extractStatus).toBe('blocked-fallback');

		// 3. 웹 검색 미설정 시 webSkippedReason 반환
		const unconfRes = await collectEvidenceForQuestions({
			app: { vault: { getAbstractFileByPath: () => null, getFiles: () => [] } } as unknown as App,
			indexer: null,
			webSearchSettings: { ...wsSettings, enabled: false },
			scope: 'web',
			questions: [{ id: 'q1', question: 'Q', vaultQuery: 'v', webQuery: 'w', enabled: true }],
			evidenceStore: new EvidenceStore(),
			maxVaultSources: 5,
			maxWebSources: 5,
			enableWebFullExtract: false,
		});
		expect(unconfRes.webSkippedReason).toBe('web-not-configured');

		// 4. shouldStop() 즉시 true 시 조기 중단
		const stoppedRes = await collectEvidenceForQuestions({
			app: { vault: { getAbstractFileByPath: () => null, getFiles: () => [] } } as unknown as App,
			indexer: null,
			webSearchSettings: wsSettings,
			scope: 'web',
			questions: [{ id: 'q1', question: 'Q', vaultQuery: 'v', webQuery: 'w', enabled: true }],
			evidenceStore: new EvidenceStore(),
			maxVaultSources: 5,
			maxWebSources: 5,
			enableWebFullExtract: false,
			shouldStop: () => true,
		});
		expect(stoppedRes.stoppedEarly).toBe(true);
		expect(stoppedRes.webAdded).toBe(0);
	});

	it('리랭커 설정 시 2배수 후보 수집, maxChunksPerPath=3, minNativeScore=0.15 및 네이티브 점수 반영을 수행한다', async () => {
		const app = {
			vault: {
				getFiles: () => [],
				getAbstractFileByPath: () => null,
			},
		} as unknown as App;
		const searchResults = [
			{ chunk: { id: 'c1', path: 'A.md', text: 'text A', chunkIndex: 0 }, rawVectorScore: 0.6, score: 0.015 },
			{ chunk: { id: 'c2', path: 'B.md', text: 'text B', chunkIndex: 0 }, rawVectorScore: 0.5, score: 0.012 },
		];
		vi.mocked(searchVault).mockResolvedValueOnce(searchResults as never);

		const rerankMock = vi.fn().mockResolvedValueOnce([
			{ ...searchResults[1], score: 0.92 },
			{ ...searchResults[0], score: 0.41 },
		]);
		const indexer = {
			oramaDb: {},
			indexedParentChunks: searchResults.map((r) => r.chunk),
			embed: vi.fn().mockResolvedValue([]),
		} as unknown as VaultIndexer;

		const store = new EvidenceStore();
		const res = await collectEvidenceForQuestions({
			app,
			indexer,
			scope: 'vault',
			questions: [{ id: 'q1', question: 'Q', vaultQuery: 'vault query', webQuery: '', enabled: true }],
			evidenceStore: store,
			maxVaultSources: 5,
			maxWebSources: 0,
			enableWebFullExtract: false,
			reranker: {
				providerConfig: { id: 'p1', type: 'custom', baseUrl: 'http://localhost:8000', credential: 'k', availableModels: ['rerank-1'], isVerified: true },
				modelId: 'rerank-1',
			},
			rerankFn: rerankMock,
		});

		expect(searchVault).toHaveBeenCalledWith(
			'vault query',
			expect.any(Array),
			expect.any(Object),
			expect.any(Function),
			14,
			0.0,
			0.5,
			undefined,
			expect.objectContaining({ maxChunksPerPath: 3 }),
		);
		expect(rerankMock).toHaveBeenCalledWith(
			'vault query',
			searchResults,
			expect.objectContaining({ id: 'p1' }),
			'rerank-1',
			7,
			undefined,
			{ minNativeScore: 0.15 },
		);
		expect(res.vaultAdded).toBe(2);
		expect(store.toArray()[0]).toMatchObject({ path: 'B.md', score: 0.92 });
		expect(store.toArray()[1]).toMatchObject({ path: 'A.md', score: 0.41 });
	});

	it('프롬프트 리랭킹 순위와 BM25 단독 매칭을 보호하고, 결과 1건 및 미설정 시 리랭커를 호출하지 않는다', async () => {
		const app = {
			vault: { getFiles: () => [], getAbstractFileByPath: () => null },
		} as unknown as App;
		const indexer = {
			oramaDb: {},
			indexedParentChunks: [{ id: 'c1', path: 'A.md', text: 'A', chunkIndex: 0 }],
			embed: vi.fn().mockResolvedValue([]),
		} as unknown as VaultIndexer;
		const reranker = {
			providerConfig: { id: 'p1', type: 'openai' as const, credential: 'sk', availableModels: ['gpt-4o-mini'], isVerified: true },
			modelId: 'gpt-4o-mini',
		};

		// 1. 프롬프트 폴백(score 미변경)에서 BM25 단독 매칭(rawVectorScore 없음)이 1위면 저점수 벡터 노트 교체에 성공해야 함
		const store = new EvidenceStore();
		store.addVaultEvidence(
			{ title: 'WeakVec', path: 'WeakVec.md', content: 'weak', score: 0.25, subQuestionId: 'q1' },
			1,
		);
		const candidates = [
			{ chunk: { id: 'vec', path: 'Vec.md', text: 'vec text', chunkIndex: 0 }, rawVectorScore: 0.3, score: 0.01 },
			{ chunk: { id: 'bm', path: 'Bm25Only.md', text: 'bm25 exact', chunkIndex: 0 }, bm25Score: 6.0, score: 0.008 },
		];
		vi.mocked(searchVault).mockResolvedValueOnce(candidates as never);
		const promptRerankMock = vi.fn().mockResolvedValueOnce([candidates[1], candidates[0]]);

		const res = await collectEvidenceForQuestions({
			app,
			indexer,
			scope: 'vault',
			questions: [{ id: 'q1', question: 'Q', vaultQuery: 'exact', webQuery: '', enabled: true }],
			evidenceStore: store,
			maxVaultSources: 1,
			maxWebSources: 0,
			enableWebFullExtract: false,
			reranker,
			rerankFn: promptRerankMock,
		});
		expect(res.vaultAdded).toBe(1);
		expect(store.toArray()[0].path).toBe('Bm25Only.md');

		// 2. results.length === 1이면 rerankFn 미호출
		vi.mocked(searchVault).mockResolvedValueOnce([candidates[0]] as never);
		const singleRerankSpy = vi.fn();
		await collectEvidenceForQuestions({
			app,
			indexer,
			scope: 'vault',
			questions: [{ id: 'q1', question: 'Q', vaultQuery: 'one', webQuery: '', enabled: true }],
			evidenceStore: new EvidenceStore(),
			maxVaultSources: 4,
			maxWebSources: 0,
			enableWebFullExtract: false,
			reranker,
			rerankFn: singleRerankSpy,
		});
		expect(singleRerankSpy).not.toHaveBeenCalled();

		// 3. 리랭커 미설정 시 maxChunksPerPath=2 유지 및 동일 경로 병합 시 vaultAdded 중복 미집계
		vi.mocked(searchVault).mockResolvedValueOnce([
			{ chunk: { id: 'm1', path: 'Same.md', text: 'first chunk', chunkIndex: 0 }, rawVectorScore: 0.7, score: 0.7 },
			{ chunk: { id: 'm2', path: 'Same.md', text: 'second distinct chunk', chunkIndex: 1 }, rawVectorScore: 0.8, score: 0.8 },
		] as never);
		const mergeStore = new EvidenceStore();
		const mergeRes = await collectEvidenceForQuestions({
			app,
			indexer,
			scope: 'vault',
			questions: [{ id: 'q1', question: 'Q', vaultQuery: 'same', webQuery: '', enabled: true }],
			evidenceStore: mergeStore,
			maxVaultSources: 4,
			maxWebSources: 0,
			enableWebFullExtract: false,
			rerankFn: singleRerankSpy,
		});
		expect(searchVault).toHaveBeenLastCalledWith(
			'same',
			expect.any(Array),
			expect.any(Object),
			expect.any(Function),
			6,
			0.0,
			0.5,
			undefined,
			expect.objectContaining({ maxChunksPerPath: 2 }),
		);
		expect(singleRerankSpy).not.toHaveBeenCalled();
		expect(mergeRes.vaultAdded).toBe(1);
	});

	it('리랭킹 중 AbortError 발생 시 예외를 삼키고 stoppedEarly=true로 안전 종료한다', async () => {
		const app = {
			vault: { getFiles: () => [], getAbstractFileByPath: () => null },
		} as unknown as App;
		const indexer = {
			oramaDb: {},
			indexedParentChunks: [{ id: 'c1', path: 'A.md', text: 'A', chunkIndex: 0 }],
			embed: vi.fn().mockResolvedValue([]),
		} as unknown as VaultIndexer;
		vi.mocked(searchVault).mockResolvedValueOnce([
			{ chunk: { id: 'c1', path: 'A.md', text: 'A', chunkIndex: 0 }, rawVectorScore: 0.7, score: 0.7 },
			{ chunk: { id: 'c2', path: 'B.md', text: 'B', chunkIndex: 0 }, rawVectorScore: 0.6, score: 0.6 },
		] as never);

		const controller = new AbortController();
		const abortErr = new Error('Aborted');
		abortErr.name = 'AbortError';
		const rerankMock = vi.fn().mockImplementationOnce(async () => {
			controller.abort();
			throw abortErr;
		});

		const store = new EvidenceStore();
		const res = await collectEvidenceForQuestions({
			app,
			indexer,
			scope: 'vault',
			questions: [{ id: 'q1', question: 'Q', vaultQuery: 'q', webQuery: '', enabled: true }],
			evidenceStore: store,
			maxVaultSources: 5,
			maxWebSources: 0,
			enableWebFullExtract: false,
			signal: controller.signal,
			reranker: {
				providerConfig: { id: 'p1', type: 'openai', credential: 'sk', availableModels: ['gpt-4o-mini'], isVerified: true },
				modelId: 'gpt-4o-mini',
			},
			rerankFn: rerankMock,
		});
		expect(res.stoppedEarly).toBe(true);
		expect(res.vaultAdded).toBe(0);
	});

	it('pendingExtracts는 추적 쿼리가 다른 동일 URL을 정규화 기준으로 중복 제거한다', async () => {
		const store = new EvidenceStore();
		const wsSettings: WebSearchSettings = {
			enabled: true,
			activeProviderId: 'tavily',
			providers: [{ type: 'tavily', apiKey: 'tvly-test' }],
			maxResults: 5,
			maxContentLength: 2000,
		};
		await collectEvidenceForQuestions({
			app: { vault: { getAbstractFileByPath: () => null, getFiles: () => [] } } as unknown as App,
			indexer: null,
			webSearchSettings: wsSettings,
			scope: 'web',
			questions: [{ id: 'q1', question: 'Q', vaultQuery: '', webQuery: 'w1', enabled: true }],
			evidenceStore: store,
			maxVaultSources: 0,
			maxWebSources: 5,
			enableWebFullExtract: true,
			webProviderFactory: () => ({
				search: vi.fn().mockResolvedValue([
					{ title: 'Article', url: 'https://www.example.com/post/?utm_source=a', content: 'snip1' },
					{ title: 'Article Dup', url: 'https://example.com/post?fbclid=123#top', content: 'snip2' },
				]),
			}),
		});

		expect(fetchAndExtractWebPage).toHaveBeenCalledTimes(1);
		expect(store.getCountByType('web')).toBe(1);
	});

	it('웹 프로바이더 생성 또는 search() 실패 시 첫 번째 오류 메시지를 webError로 반환한다', async () => {
		const wsSettings: WebSearchSettings = {
			enabled: true,
			activeProviderId: 'tavily',
			providers: [{ type: 'tavily', apiKey: 'tvly-bad' }],
			maxResults: 5,
			maxContentLength: 2000,
		};

		const factoryErrRes = await collectEvidenceForQuestions({
			app: { vault: { getAbstractFileByPath: () => null, getFiles: () => [] } } as unknown as App,
			indexer: null,
			webSearchSettings: wsSettings,
			scope: 'web',
			questions: [{ id: 'q1', question: 'Q', vaultQuery: '', webQuery: 'w1', enabled: true }],
			evidenceStore: new EvidenceStore(),
			maxVaultSources: 0,
			maxWebSources: 5,
			enableWebFullExtract: false,
			webProviderFactory: () => {
				throw new Error('Invalid Tavily configuration');
			},
		});
		expect(factoryErrRes.webSkippedReason).toBe('web-provider-error');
		expect(factoryErrRes.webError).toBe('Invalid Tavily configuration');

		const searchErrRes = await collectEvidenceForQuestions({
			app: { vault: { getAbstractFileByPath: () => null, getFiles: () => [] } } as unknown as App,
			indexer: null,
			webSearchSettings: wsSettings,
			scope: 'vault-web',
			questions: [{ id: 'q1', question: 'Q', vaultQuery: 'v1', webQuery: 'w1', enabled: true }],
			evidenceStore: new EvidenceStore(),
			maxVaultSources: 5,
			maxWebSources: 5,
			enableWebFullExtract: false,
			webProviderFactory: () => ({
				search: vi.fn().mockRejectedValue(new Error('HTTP 401 Unauthorized')),
			}),
		});
		expect(searchErrRes.webAdded).toBe(0);
		expect(searchErrRes.webError).toBe('HTTP 401 Unauthorized');
	});
});

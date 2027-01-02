import { describe, it, expect, vi } from 'vitest';
import type { App } from 'obsidian';
import { searchVault, formatRagContext } from './search';
import type { ParentChunk } from '../../shared/types/rag.types';
import type { OramaStore } from './oramaStore';

// Mock helpers
vi.mock('../../shared/locales/helpers', () => ({
	t: (key: string) => key
}));
vi.mock('../../shared/debugLogger', () => ({
	debugLogger: {
		logDebug: vi.fn(),
		logWarn: vi.fn(),
		logError: vi.fn(),
	}
}));

describe('search module', () => {
	describe('searchVault', () => {
		it('should return empty array if no parent chunks or oramaDb is null', async () => {
			const embedFn = vi.fn();
			const result = await searchVault('query', [], null, embedFn, 5);
			expect(result).toEqual([]);
		});

		it('should return empty array if embedFn returns empty or null vector', async () => {
			const parentChunks: ParentChunk[] = [
				{ id: 'p1', path: 'file1.md', text: 'Some text', chunkIndex: 0 }
			];
			const mockOramaStore = { search: vi.fn(), searchFulltext: vi.fn() } as unknown as OramaStore;
			const embedFn = vi.fn().mockResolvedValue([]);
			const result = await searchVault('query', parentChunks, mockOramaStore, embedFn, 5);
			expect(result).toEqual([]);
		});

		it('should combine vector scores and BM25 scores correctly', async () => {
			const parentChunks: ParentChunk[] = [
				{ id: 'p1', path: 'file1.md', text: 'This is a test document about testing.', chunkIndex: 0 },
				{ id: 'p2', path: 'file2.md', text: 'Another unrelated document.', chunkIndex: 0 }
			];

			const mockOramaStore = {
				search: vi.fn().mockResolvedValue([
					{ id: 'c1', score: 0.9, activeDocument: { parentId: 'p1', text: 'This is a test' } }
				]),
				searchFulltext: vi.fn().mockResolvedValue([
					{ id: 'c1', parentId: 'p1' }
				])
			} as unknown as OramaStore;

			const embedFn = vi.fn().mockResolvedValue([[0.1, 0.2]]);

			const results = await searchVault(
				'test', 
				parentChunks, 
				mockOramaStore, 
				embedFn, 
				5, 
				0.5, 
				0.5
			);

			// p1 should be ranked first due to both BM25 and vector score
			expect(results.length).toBeGreaterThan(0);
			expect(results[0].chunk.id).toBe('p1');
			expect(results[0].vectorScore).toBeGreaterThan(0);
			expect(results[0].bm25Score).toBeGreaterThan(0);
		});

		it('should filter out results whose rawVectorScore is below minSimilarity', async () => {
			const parentChunks: ParentChunk[] = [
				{ id: 'p1', path: 'file1.md', text: 'Some text', chunkIndex: 0 }
			];

			// Two child chunks matching to produce a bonus in vectorScore
			const mockOramaStore = {
				search: vi.fn().mockResolvedValue([
					{ id: 'c1', score: 0.60, activeDocument: { parentId: 'p1', text: 'Some text 1' } },
					{ id: 'c2', score: 0.58, activeDocument: { parentId: 'p1', text: 'Some text 2' } }
				]),
				searchFulltext: vi.fn().mockResolvedValue([])
			} as unknown as OramaStore;

			const embedFn = vi.fn().mockResolvedValue([[0.1, 0.2]]);

			// rawVectorScore is maxScore = 0.60
			// vectorScore with bonus = 0.60 + (2 - 1) * 0.05 = 0.65
			// minSimilarity is 0.62 -> rawVectorScore (0.60) < 0.62, so it should be filtered out
			const results = await searchVault(
				'query',
				parentChunks,
				mockOramaStore,
				embedFn,
				5,
				0.62, // minSimilarity
				0.5
			);

			expect(results).toHaveLength(0);
		});

		it('should pass allowedPaths to oramaStore search and searchFulltext', async () => {
			const parentChunks: ParentChunk[] = [
				{ id: 'p1', path: 'folderA/file1.md', text: 'Text in folder A', chunkIndex: 0 },
			];

			const mockOramaStore = {
				search: vi.fn().mockResolvedValue([]),
				searchFulltext: vi.fn().mockResolvedValue([]),
			} as unknown as OramaStore;

			const embedFn = vi.fn().mockResolvedValue([[0.1, 0.2]]);
			const allowedPaths = ['folderA/file1.md'];

			await searchVault(
				'query',
				parentChunks,
				mockOramaStore,
				embedFn,
				5,
				0.0,
				0.5,
				allowedPaths
			);

			expect(mockOramaStore.search).toHaveBeenCalledWith(expect.anything(), expect.any(Number), allowedPaths);
			expect(mockOramaStore.searchFulltext).toHaveBeenCalledWith('query', expect.any(Number), allowedPaths);
		});

		it('should return empty array immediately when allowedPaths is an empty array', async () => {
			const parentChunks: ParentChunk[] = [
				{ id: 'p1', path: 'folderA/file1.md', text: 'Text in folder A', chunkIndex: 0 },
			];
			const mockOramaStore = {
				search: vi.fn(),
				searchFulltext: vi.fn(),
			} as unknown as OramaStore;
			const embedFn = vi.fn();

			const results = await searchVault('query', parentChunks, mockOramaStore, embedFn, 5, 0.0, 0.5, []);
			expect(results).toEqual([]);
			expect(embedFn).not.toHaveBeenCalled();
			expect(mockOramaStore.search).not.toHaveBeenCalled();
		});

		it('extraQueries가 전달되면 배치 임베딩 후 가중 RRF로 새 관련 청크를 발굴해 병합한다', async () => {
			const parentChunks: ParentChunk[] = [
				{ id: 'p1', path: 'note1.md', text: 'Original match document', chunkIndex: 0 },
				{ id: 'p2', path: 'note2.md', text: 'Expanded synonym match document', chunkIndex: 0 },
			];

			const mockOramaStore = {
				search: vi.fn()
					.mockResolvedValueOnce([
						{ id: 'c1', score: 0.9, activeDocument: { parentId: 'p1', text: 'Original match' } },
					])
					.mockResolvedValueOnce([
						{ id: 'c2', score: 0.88, activeDocument: { parentId: 'p2', text: 'Expanded synonym' } },
					]),
				searchFulltext: vi.fn().mockResolvedValue([]),
			} as unknown as OramaStore;

			const embedFn = vi.fn().mockResolvedValue([
				[1, 0],
				[0, 1],
			]);

			const results = await searchVault(
				'그거 설명해줘',
				parentChunks,
				mockOramaStore,
				embedFn,
				5,
				0.0,
				0.5,
				null,
				{ extraQueries: [{ query: 'Expanded synonym match', weight: 0.85 }] },
			);

			expect(embedFn).toHaveBeenCalledWith(['그거 설명해줘', 'Expanded synonym match']);
			expect(results.map(r => r.chunk.id)).toContain('p1');
			expect(results.map(r => r.chunk.id)).toContain('p2');
		});

		it('enableLinkExpansion 활성화 시 Seed 노트의 1-hop 위키링크 이웃 청크를 추가로 발굴한다', async () => {
			const parentChunks: ParentChunk[] = [
				{ id: 'p1', path: 'seed.md', text: 'Seed note about project alpha', chunkIndex: 0 },
				{ id: 'p2', path: 'linked.md', text: 'Architecture decision linked from seed', chunkIndex: 0 },
			];

			const mockOramaStore = {
				search: vi.fn()
					.mockResolvedValueOnce([
						{ id: 'c1', score: 0.85, activeDocument: { parentId: 'p1', path: 'seed.md', text: 'Seed note' } },
					])
					.mockResolvedValueOnce([
						{ id: 'c2', score: 0.55, activeDocument: { parentId: 'p2', path: 'linked.md', text: 'Architecture decision' } },
					]),
				searchFulltext: vi.fn().mockResolvedValue([]),
			} as unknown as OramaStore;

			const embedFn = vi.fn().mockResolvedValue([[1, 0]]);
			const mockApp = {
				metadataCache: {
					resolvedLinks: {
						'seed.md': { 'linked.md': 1 },
					},
				},
			} as unknown as App;

			const results = await searchVault(
				'project alpha architecture',
				parentChunks,
				mockOramaStore,
				embedFn,
				5,
				0.0,
				0.5,
				null,
				{ app: mockApp, enableLinkExpansion: true },
			);

			const linkedResult = results.find(r => r.chunk.id === 'p2');
			expect(linkedResult).toBeDefined();
			expect(linkedResult?.expandedViaLink).toBe(true);
			expect(linkedResult?.linkedFromPath).toBe('seed.md');
		});

		it('1차 후보(topK 밖 하위 순위)에 이미 존재하던 1-hop 위키링크 이웃도 링크 부스트로 topK에 승격된다', async () => {
			const parentChunks: ParentChunk[] = [
				{ id: 'p1', path: 'seed.md', text: 'Seed alpha note', chunkIndex: 0 },
				{ id: 'p2', path: 'other1.md', text: 'Other note 1', chunkIndex: 0 },
				{ id: 'p3', path: 'other2.md', text: 'Other note 2', chunkIndex: 0 },
				{ id: 'p4', path: 'linked.md', text: 'Linked detail note', chunkIndex: 0 },
			];

			const mockOramaStore = {
				search: vi.fn().mockResolvedValue([
					{ id: 'c1', score: 0.90, activeDocument: { parentId: 'p1', path: 'seed.md', text: 'Seed alpha' } },
					{ id: 'c2', score: 0.70, activeDocument: { parentId: 'p2', path: 'other1.md', text: 'Other 1' } },
					{ id: 'c3', score: 0.65, activeDocument: { parentId: 'p3', path: 'other2.md', text: 'Other 2' } },
					{ id: 'c4', score: 0.45, activeDocument: { parentId: 'p4', path: 'linked.md', text: 'Linked detail' } },
				]),
				searchFulltext: vi.fn().mockResolvedValue([]),
			} as unknown as OramaStore;

			const embedFn = vi.fn().mockResolvedValue([[1, 0]]);
			const mockApp = {
				metadataCache: {
					resolvedLinks: {
						'seed.md': { 'linked.md': 1 },
					},
				},
			} as unknown as App;

			// topK = 2일 때 p4(linked.md)는 원래 4위로 탈락하지만, seed.md의 1-hop 이웃이므로 topK에 승격되어야 함
			const results = await searchVault(
				'alpha',
				parentChunks,
				mockOramaStore,
				embedFn,
				2,
				0.0,
				0.5,
				null,
				{ app: mockApp, enableLinkExpansion: true },
			);

			expect(results).toHaveLength(2);
			expect(results[0].chunk.id).toBe('p1');
			expect(results[1].chunk.id).toBe('p4');
			expect(results[1].expandedViaLink).toBe(true);
			expect(results[1].linkedFromPath).toBe('seed.md');
		});

		it('연결된 노트에 청크가 여러 개 있어도 경로당 최고 1개만 승격하고 maxLinkPromotions 상한으로 topK 도배를 방지한다', async () => {
			const parentChunks: ParentChunk[] = [
				{ id: 'p_seed', path: 'seed.md', text: 'Seed alpha note', chunkIndex: 0 },
				{ id: 'p_direct', path: 'direct.md', text: 'Direct match note', chunkIndex: 0 },
				{ id: 'p_link1_a', path: 'linked1.md', text: 'Linked1 chunk A', chunkIndex: 0 },
				{ id: 'p_link1_b', path: 'linked1.md', text: 'Linked1 chunk B', chunkIndex: 1 },
				{ id: 'p_link2', path: 'linked2.md', text: 'Linked2 chunk', chunkIndex: 0 },
				{ id: 'p_link3', path: 'linked3.md', text: 'Linked3 chunk', chunkIndex: 0 },
			];

			const mockOramaStore = {
				search: vi.fn()
					.mockResolvedValueOnce([
						{ id: 'c_seed', score: 0.92, activeDocument: { parentId: 'p_seed', path: 'seed.md', text: 'Seed' } },
						{ id: 'c_direct', score: 0.85, activeDocument: { parentId: 'p_direct', path: 'direct.md', text: 'Direct' } },
					])
					.mockResolvedValueOnce([
						{ id: 'c_l1a', score: 0.60, activeDocument: { parentId: 'p_link1_a', path: 'linked1.md', text: 'L1A' } },
						{ id: 'c_l1b', score: 0.58, activeDocument: { parentId: 'p_link1_b', path: 'linked1.md', text: 'L1B' } },
						{ id: 'c_l2', score: 0.55, activeDocument: { parentId: 'p_link2', path: 'linked2.md', text: 'L2' } },
						{ id: 'c_l3', score: 0.50, activeDocument: { parentId: 'p_link3', path: 'linked3.md', text: 'L3' } },
					]),
				searchFulltext: vi.fn().mockResolvedValue([]),
			} as unknown as OramaStore;

			const embedFn = vi.fn().mockResolvedValue([[1, 0]]);
			const mockApp = {
				metadataCache: {
					resolvedLinks: {
						'seed.md': { 'linked1.md': 1, 'linked2.md': 1, 'linked3.md': 1 },
					},
				},
			} as unknown as App;

			const results = await searchVault(
				'alpha',
				parentChunks,
				mockOramaStore,
				embedFn,
				4,
				0.0,
				0.5,
				null,
				{ app: mockApp, enableLinkExpansion: true },
			);

			const linkExpanded = results.filter(r => r.expandedViaLink);
			// topK=4 -> maxLinkPromotions=2, 그리고 linked1.md에서는 1개만 승격
			expect(linkExpanded).toHaveLength(2);
			expect(linkExpanded.filter(r => r.chunk.path === 'linked1.md')).toHaveLength(1);
			// 직접 매칭된 seed.md는 항상 1위로 보존됨
			expect(results[0].chunk.id).toBe('p_seed');
		});

		it('minSimilarity > 0 설정 시에도 minLinkScore를 통과해 승격된 1-hop 위키링크 결과는 최종 필터에서 탈락하지 않는다', async () => {
			const parentChunks: ParentChunk[] = [
				{ id: 'p_seed', path: 'seed.md', text: 'Seed alpha note', chunkIndex: 0 },
				{ id: 'p_linked', path: 'linked.md', text: 'Linked detail note', chunkIndex: 0 },
			];

			const mockOramaStore = {
				search: vi.fn()
					.mockResolvedValueOnce([
						{ id: 'c_seed', score: 0.85, activeDocument: { parentId: 'p_seed', path: 'seed.md', text: 'Seed alpha' } },
					])
					.mockResolvedValueOnce([
						// minSimilarity=0.5 보다 낮지만 minLinkScore(0.35) 이상인 0.40
						{ id: 'c_linked', score: 0.40, activeDocument: { parentId: 'p_linked', path: 'linked.md', text: 'Linked detail' } },
					]),
				searchFulltext: vi.fn().mockResolvedValue([]),
			} as unknown as OramaStore;

			const embedFn = vi.fn().mockResolvedValue([[1, 0]]);
			const mockApp = {
				metadataCache: {
					resolvedLinks: {
						'seed.md': { 'linked.md': 1 },
					},
				},
			} as unknown as App;

			const results = await searchVault(
				'alpha',
				parentChunks,
				mockOramaStore,
				embedFn,
				5,
				0.5,
				0.5,
				null,
				{ app: mockApp, enableLinkExpansion: true },
			);

			const linked = results.find(r => r.chunk.id === 'p_linked');
			expect(linked).toBeDefined();
			expect(linked?.expandedViaLink).toBe(true);
		});

		it('경량 PPR 다중 홉 확장을 통해 2-hop 다리 노트도 검색 결과에 승격된다', async () => {
			const parentChunks: ParentChunk[] = [
				{ id: 'p_seed', path: 'seed.md', text: 'Seed alpha note', chunkIndex: 0 },
				{ id: 'p_hub', path: 'hub.md', text: 'Intermediate hub note', chunkIndex: 0 },
				{ id: 'p_bridge', path: 'bridge.md', text: 'Two-hop bridge detail', chunkIndex: 0 },
			];

			const mockOramaStore = {
				search: vi.fn()
					.mockResolvedValueOnce([
						{ id: 'c_seed', score: 0.9, activeDocument: { parentId: 'p_seed', path: 'seed.md', text: 'Seed alpha' } },
					])
					.mockResolvedValueOnce([
						{ id: 'c_hub', score: 0.25, activeDocument: { parentId: 'p_hub', path: 'hub.md', text: 'Intermediate hub' } },
						{ id: 'c_bridge', score: 0.58, activeDocument: { parentId: 'p_bridge', path: 'bridge.md', text: 'Two-hop bridge' } },
					]),
				searchFulltext: vi.fn().mockResolvedValue([]),
			} as unknown as App & OramaStore;

			const embedFn = vi.fn().mockResolvedValue([[1, 0]]);
			const mockApp = {
				metadataCache: {
					resolvedLinks: {
						'seed.md': { 'hub.md': 1 },
						'hub.md': { 'bridge.md': 1 },
					},
				},
			} as unknown as App;

			const results = await searchVault(
				'alpha bridge',
				parentChunks,
				mockOramaStore as unknown as OramaStore,
				embedFn,
				5,
				0.0,
				0.5,
				null,
				{ app: mockApp, enableLinkExpansion: true },
			);

			const bridge = results.find(r => r.chunk.id === 'p_bridge');
			expect(bridge).toBeDefined();
			expect(bridge?.expandedViaLink).toBe(true);
			expect(bridge?.linkedFromPath).toBe('hub.md');
		});

		it('빈 쿼리(Centroid 검색)에서는 extraQueries 및 링크 확장을 실행하지 않는다', async () => {
			const parentChunks: ParentChunk[] = [
				{ id: 'p1', path: 'seed.md', text: 'Seed note', chunkIndex: 0 },
			];
			const mockOramaStore = {
				search: vi.fn().mockResolvedValue([
					{ id: 'c1', score: 0.9, activeDocument: { parentId: 'p1', path: 'seed.md', text: 'Seed note' } },
				]),
				searchFulltext: vi.fn().mockResolvedValue([]),
			} as unknown as OramaStore;
			const embedFn = vi.fn().mockResolvedValue([[1, 0]]);
			const mockApp = {
				metadataCache: { resolvedLinks: { 'seed.md': { 'linked.md': 1 } } },
			} as unknown as App;

			await searchVault('', parentChunks, mockOramaStore, embedFn, 5, 0.0, 0.5, null, {
				app: mockApp,
				enableLinkExpansion: true,
				extraQueries: [{ query: 'ignored', weight: 0.8 }],
			});

			expect(embedFn).toHaveBeenCalledWith(['']);
			expect(mockOramaStore.search).toHaveBeenCalledTimes(1);
		});

		it('1-hop 이웃 노트에 청크가 여러 개일 때 조기 클램핑 없이 가장 유사도가 높은 청크를 선택한다', async () => {
			const parentChunks: ParentChunk[] = [
				{ id: 'p_seed', path: 'seed.md', text: 'Seed alpha', chunkIndex: 0 },
				{ id: 'p_low', path: 'linked.md', text: 'Low chunk', chunkIndex: 0 },
				{ id: 'p_high', path: 'linked.md', text: 'High chunk', chunkIndex: 1 },
			];

			const mockOramaStore = {
				search: vi.fn()
					.mockResolvedValueOnce([
						{ id: 'c_seed', score: 0.90, activeDocument: { parentId: 'p_seed', path: 'seed.md', text: 'Seed' } },
					])
					.mockResolvedValueOnce([
						{ id: 'c_low', score: 0.25, activeDocument: { parentId: 'p_low', path: 'linked.md', text: 'Low' } },
						{ id: 'c_high', score: 0.88, activeDocument: { parentId: 'p_high', path: 'linked.md', text: 'High' } },
					]),
				searchFulltext: vi.fn().mockResolvedValue([]),
			} as unknown as OramaStore;

			const embedFn = vi.fn().mockResolvedValue([[1, 0]]);
			const mockApp = {
				metadataCache: { resolvedLinks: { 'seed.md': { 'linked.md': 1 } } },
			} as unknown as App;

			const results = await searchVault(
				'alpha',
				parentChunks,
				mockOramaStore,
				embedFn,
				5,
				0.0,
				0.5,
				null,
				{ app: mockApp, enableLinkExpansion: true },
			);

			expect(results.some((r) => r.chunk.id === 'p_high')).toBe(true);
			expect(results.some((r) => r.chunk.id === 'p_low')).toBe(false);
		});

		it('minSimilarity 미달인 1차 후보에서는 링크 확장을 실행하지 않고, 순수 BM25 매칭은 추가 쿼리 저유사도에 의해 탈락하지 않는다', async () => {
			const parentChunks: ParentChunk[] = [
				{ id: 'p_bm25', path: 'exact.md', text: 'UNIQUE_KEYWORD_TOKEN UNIQUE_KEYWORD_TOKEN alpha', chunkIndex: 0 },
				{ id: 'p_noise', path: 'noise.md', text: 'Other unrelated text', chunkIndex: 0 },
				{ id: 'p_linked', path: 'linked.md', text: 'Linked page', chunkIndex: 0 },
				...Array.from({ length: 12 }, (_, idx) => ({
					id: `p_filler_${idx}`,
					path: `filler_${idx}.md`,
					text: 'General vault background note content',
					chunkIndex: 0,
				})),
			];

			const mockOramaStore = {
				search: vi.fn()
					.mockResolvedValueOnce([
						{ id: 'c_noise', score: 0.15, activeDocument: { parentId: 'p_noise', path: 'noise.md', text: 'Noise' } },
					])
					.mockResolvedValueOnce([
						{ id: 'c_bm25_low', score: 0.20, activeDocument: { parentId: 'p_bm25', path: 'exact.md', text: 'UNIQUE_KEYWORD_TOKEN' } },
					]),
				searchFulltext: vi.fn()
					.mockResolvedValueOnce([
						{ id: 'c_bm25', parentId: 'p_bm25' },
					])
					.mockResolvedValueOnce([]),
			} as unknown as OramaStore;

			const embedFn = vi.fn().mockResolvedValue([[1, 0], [0, 1]]);
			const mockApp = {
				metadataCache: { resolvedLinks: { 'noise.md': { 'linked.md': 1 } } },
			} as unknown as App;

			const results = await searchVault(
				'UNIQUE_KEYWORD_TOKEN',
				parentChunks,
				mockOramaStore,
				embedFn,
				5,
				0.6,
				0.5,
				null,
				{ app: mockApp, enableLinkExpansion: true, extraQueries: [{ query: 'synonym', weight: 0.5 }] },
			);

			expect(results.map((r) => r.chunk.id)).toEqual(['p_bm25']);
		});

		it('대규모 코퍼스에서 corpusDf가 주어지면 흔한 단어의 순수 BM25 매칭이 과도한 IDF로 임계값(1.5)을 통과하지 못한다', async () => {
			const parentChunks: ParentChunk[] = Array.from({ length: 10 }, (_, idx) => ({
				id: `p_${idx}`,
				path: `note_${idx}.md`,
				text: 'common background text',
				chunkIndex: 0,
			}));
			const corpusDf = new Map<string, number>([['common', 8]]);
			const mockOramaStore = {
				search: vi.fn().mockResolvedValue([]),
				searchFulltext: vi.fn().mockResolvedValue([{ id: 'c_0', parentId: 'p_0' }]),
			} as unknown as OramaStore;
			const embedFn = vi.fn().mockResolvedValue([[1, 0]]);

			const results = await searchVault(
				'common',
				parentChunks,
				mockOramaStore,
				embedFn,
				5,
				0.6,
				0.5,
				null,
				{ corpusDf },
			);
			expect(results).toHaveLength(0);
		});

		it('minSimilarity > 0일 때 벡터 후보에 포함되어 유사도가 미달이더라도 BM25 고득점 문서는 통과한다 (단조성 보장)', async () => {
			const parentChunks: ParentChunk[] = [
				{ id: 'p_exact', path: 'exact.md', text: 'EXACT_TOKEN EXACT_TOKEN details', chunkIndex: 0 },
				...Array.from({ length: 12 }, (_, idx) => ({
					id: `p_bg_${idx}`,
					path: `bg_${idx}.md`,
					text: 'general unrelated background content',
					chunkIndex: 0,
				})),
			];

			const mockOramaStore = {
				// 벡터 후보에 포함되었으나 rawVectorScore(0.25) < minSimilarity(0.6)
				search: vi.fn().mockResolvedValue([
					{ id: 'c_exact', score: 0.25, activeDocument: { parentId: 'p_exact', path: 'exact.md', text: 'EXACT_TOKEN' } },
				]),
				searchFulltext: vi.fn().mockResolvedValue([
					{ id: 'c_exact', parentId: 'p_exact' },
				]),
			} as unknown as OramaStore;
			const embedFn = vi.fn().mockResolvedValue([[1, 0]]);

			const hybridResults = await searchVault(
				'EXACT_TOKEN',
				parentChunks,
				mockOramaStore,
				embedFn,
				5,
				0.6,
				0.5,
			);
			expect(hybridResults.map((r) => r.chunk.id)).toEqual(['p_exact']);

			const pureKeywordResults = await searchVault(
				'EXACT_TOKEN',
				parentChunks,
				mockOramaStore,
				embedFn,
				5,
				0.6,
				0.0,
			);
			expect(pureKeywordResults.map((r) => r.chunk.id)).toEqual(['p_exact']);
		});

		it('1차 검색에서 단일 문서가 topK를 독점하지 않도록 제한하고, 단일 문서 범위에서는 2-pass 폴백으로 topK를 유지한다', async () => {
			const parentChunks: ParentChunk[] = [
				{ id: 'a0', path: 'long.md', text: 'long chunk 0', chunkIndex: 0 },
				{ id: 'a1', path: 'long.md', text: 'long chunk 1', chunkIndex: 1 },
				{ id: 'a2', path: 'long.md', text: 'long chunk 2', chunkIndex: 2 },
				{ id: 'b0', path: 'other.md', text: 'other chunk 0', chunkIndex: 0 },
			];
			const mockOramaStore = {
				search: vi.fn().mockResolvedValue([
					{ id: 'c_a0', score: 0.95, activeDocument: { parentId: 'a0', path: 'long.md', text: '0' } },
					{ id: 'c_a1', score: 0.92, activeDocument: { parentId: 'a1', path: 'long.md', text: '1' } },
					{ id: 'c_a2', score: 0.90, activeDocument: { parentId: 'a2', path: 'long.md', text: '2' } },
					{ id: 'c_b0', score: 0.80, activeDocument: { parentId: 'b0', path: 'other.md', text: 'o' } },
				]),
				searchFulltext: vi.fn().mockResolvedValue([]),
			} as unknown as OramaStore;
			const embedFn = vi.fn().mockResolvedValue([[1, 0]]);

			const diverse = await searchVault('chunk', parentChunks, mockOramaStore, embedFn, 3, 0.0, 0.5);
			expect(diverse.map((r) => r.chunk.id)).toEqual(['a0', 'a1', 'b0']);

			// 단일 문서 검색 시에는 상한 없이 3개 모두 반환
			const singleDoc = await searchVault(
				'chunk',
				parentChunks.slice(0, 3),
				mockOramaStore,
				embedFn,
				3,
				0.0,
				0.5,
				['long.md'],
			);
			expect(singleDoc.map((r) => r.chunk.id)).toEqual(['a0', 'a1', 'a2']);
		});

		it('alpha = 1(순수 벡터)일 때 BM25 전용 0점 문서를 제외하고 searchFulltext를 생략한다', async () => {
			const parentChunks: ParentChunk[] = [
				{ id: 'p_vec', path: 'vec.md', text: 'unrelated words', chunkIndex: 0 },
				{ id: 'p_bm25', path: 'bm25.md', text: 'exact keyword match keyword keyword', chunkIndex: 0 },
			];
			const searchFulltext = vi.fn().mockResolvedValue([{ id: 'c_bm', parentId: 'p_bm25' }]);
			const mockOramaStore = {
				search: vi.fn().mockResolvedValue([
					{ id: 'c_vec', score: 0.8, activeDocument: { parentId: 'p_vec', path: 'vec.md', text: 'unrelated' } },
				]),
				searchFulltext,
			} as unknown as OramaStore;
			const embedFn = vi.fn().mockResolvedValue([[1, 0]]);

			const results = await searchVault('keyword', parentChunks, mockOramaStore, embedFn, 5, 0.2, 1.0);
			expect(searchFulltext).not.toHaveBeenCalled();
			expect(results.map(r => r.chunk.id)).toEqual(['p_vec']);
		});

		it('alpha = 0(순수 BM25)일 때 벡터 전용 0점 문서를 제외한다', async () => {
			const parentChunks: ParentChunk[] = [
				{ id: 'p_vec', path: 'vec.md', text: 'unrelated words', chunkIndex: 0 },
				{ id: 'p_bm25', path: 'bm25.md', text: 'exact keyword match keyword keyword', chunkIndex: 0 },
			];
			const mockOramaStore = {
				search: vi.fn().mockResolvedValue([
					{ id: 'c_vec', score: 0.9, activeDocument: { parentId: 'p_vec', path: 'vec.md', text: 'unrelated' } },
				]),
				searchFulltext: vi.fn().mockResolvedValue([{ id: 'c_bm', parentId: 'p_bm25' }]),
			} as unknown as OramaStore;
			const embedFn = vi.fn().mockResolvedValue([[1, 0]]);

			const results = await searchVault('keyword', parentChunks, mockOramaStore, embedFn, 5, 0.0, 0.0);
			expect(results.map(r => r.chunk.id)).toEqual(['p_bm25']);
		});

		it('alpha = 1 + enableLinkExpansion에서 0점 BM25 문서가 Seed 노트로 승격되지 않는다', async () => {
			const parentChunks: ParentChunk[] = [
				{ id: 'p_bm25', path: 'bm25.md', text: 'keyword keyword keyword', chunkIndex: 0 },
				{ id: 'p_linked', path: 'linked.md', text: 'linked neighbor', chunkIndex: 0 },
			];
			const mockOramaStore = {
				search: vi.fn().mockResolvedValue([]),
				searchFulltext: vi.fn().mockResolvedValue([{ id: 'c_bm', parentId: 'p_bm25' }]),
			} as unknown as OramaStore;
			const mockApp = {
				metadataCache: {
					resolvedLinks: { 'bm25.md': { 'linked.md': 1 } },
				},
			} as unknown as App;
			const embedFn = vi.fn().mockResolvedValue([[1, 0]]);

			const results = await searchVault('keyword', parentChunks, mockOramaStore, embedFn, 5, 0.2, 1.0, null, {
				app: mockApp,
				enableLinkExpansion: true,
			});
			expect(results).toEqual([]);
		});

		it('vectorOnly extraQuery(HyDE)는 searchFulltext를 생략하고 alpha 스케일을 유지하며 Additive RRF로 병합한다', async () => {
			const parentChunks: ParentChunk[] = [
				{ id: 'p_primary', path: 'primary.md', text: 'keyword primary content', chunkIndex: 0 },
				{ id: 'p_hyde', path: 'hyde.md', text: 'conceptual note without exact query keyword', chunkIndex: 0 },
			];
			const searchFulltext = vi.fn().mockResolvedValue([]);
			const searchVec = vi.fn()
				.mockResolvedValueOnce([
					{ id: 'c_p', score: 0.9, activeDocument: { parentId: 'p_primary', path: 'primary.md', text: 'p' } },
				])
				.mockResolvedValueOnce([
					{ id: 'c_h', score: 0.85, activeDocument: { parentId: 'p_hyde', path: 'hyde.md', text: 'h' } },
				]);
			const mockOramaStore = {
				search: searchVec,
				searchFulltext,
			} as unknown as OramaStore;
			const embedFn = vi.fn().mockResolvedValue([[1, 0], [0, 1]]);

			const alpha = 0.5;
			const hydeWeight = 0.5;
			const results = await searchVault('keyword', parentChunks, mockOramaStore, embedFn, 5, 0.0, alpha, null, {
				extraQueries: [
					{ query: 'hypothetical conceptual note excerpt about the topic', weight: hydeWeight, vectorOnly: true },
				],
			});

			// 주 쿼리(1회)만 fulltext 검색하고 vectorOnly extraQuery는 생략
			expect(searchFulltext).toHaveBeenCalledTimes(1);
			expect(embedFn).toHaveBeenCalledWith([
				'keyword',
				'hypothetical conceptual note excerpt about the topic',
			]);

			const primaryItem = results.find(r => r.chunk.id === 'p_primary');
			const hydeItem = results.find(r => r.chunk.id === 'p_hyde');
			expect(primaryItem).toBeDefined();
			expect(hydeItem).toBeDefined();
			// rank 1 기준: 주 쿼리는 벡터+BM25 모두 매칭 = 1/61, HyDE(vectorOnly)는 벡터 채널만 = alpha * (1/61) * weight
			expect(primaryItem!.score).toBeCloseTo(1 / 61, 8);
			expect(hydeItem!.score).toBeCloseTo(alpha * (1 / 61) * hydeWeight, 8);
		});

		it('alpha = 0(순수 BM25)일 때 vectorOnly extraQuery는 임베딩 전에 건너뛴다', async () => {
			const parentChunks: ParentChunk[] = [
				{ id: 'p_bm25', path: 'bm25.md', text: 'keyword keyword', chunkIndex: 0 },
			];
			const mockOramaStore = {
				search: vi.fn().mockResolvedValue([]),
				searchFulltext: vi.fn().mockResolvedValue([{ id: 'c_bm', parentId: 'p_bm25' }]),
			} as unknown as OramaStore;
			const embedFn = vi.fn().mockResolvedValue([[1, 0]]);

			const results = await searchVault('keyword', parentChunks, mockOramaStore, embedFn, 5, 0.0, 0.0, null, {
				extraQueries: [
					{ query: 'hypothetical conceptual note excerpt', weight: 0.5, vectorOnly: true },
				],
			});

			expect(embedFn).toHaveBeenCalledTimes(1);
			expect(embedFn).toHaveBeenCalledWith(['keyword']);
			expect(results.map(r => r.chunk.id)).toEqual(['p_bm25']);
		});
	});

	describe('formatRagContext', () => {
		it('headingPath가 존재하면 출처 헤더에 섹션 계층을 함께 표시한다', () => {
			const formatted = formatRagContext([
				{
					chunk: {
						id: 'p1',
						path: 'docs/guide.md',
						text: '세부 내용',
						chunkIndex: 0,
						headingPath: ['개요', '세부 설계'],
					},
					score: 0.9,
				},
			]);
			expect(formatted).toContain('docs/guide.md > 개요 > 세부 설계');
			expect(formatted).toContain('세부 내용');
		});

		it('동일 문서의 연속 청크(chunkIndex 인접)를 병합해 overlap 중복을 제거하고 maxChars 예산을 준수한다', () => {
			const overlap = '공통으로 겹치는 문장 구간입니다.';
			const formatted = formatRagContext([
				{
					chunk: { id: 'p2', path: 'docs/guide.md', text: `${overlap} 두번째 뒷부분 내용입니다.`, chunkIndex: 1 },
					score: 0.9,
				},
				{
					chunk: { id: 'p1', path: 'docs/guide.md', text: `첫번째 앞부분 내용입니다. ${overlap}`, chunkIndex: 0 },
					score: 0.85,
				},
				{
					chunk: { id: 'p3', path: 'docs/other.md', text: '다른 문서 내용'.repeat(10), chunkIndex: 0 },
					score: 0.7,
				},
			], { maxChars: 140 });

			// overlap 문자열이 한 번만 등장해야 함
			expect(formatted.split(overlap).length - 1).toBe(1);
			expect(formatted).toContain('첫번째 앞부분 내용입니다.');
			expect(formatted).toContain('두번째 뒷부분 내용입니다.');
			expect(formatted).toContain('Context truncated due to length limits');
		});

		it('parentChunkOverlap 최대치(500자) 겹침이 있는 연속 상위 청크 병합 시 중복 구간을 한 번만 포함한다', () => {
			const overlap = '가나다라마바사아자차'.repeat(50); // 정확히 500자
			const formatted = formatRagContext([
				{
					chunk: { id: 'p1', path: 'docs/long.md', text: `앞부분 본문입니다.\n${overlap}`, chunkIndex: 0 },
					score: 0.9,
				},
				{
					chunk: { id: 'p2', path: 'docs/long.md', text: `${overlap}\n뒷부분 본문입니다.`, chunkIndex: 1 },
					score: 0.85,
				},
			]);

			expect(formatted.split(overlap).length - 1).toBe(1);
			expect(formatted).toContain('앞부분 본문입니다.');
			expect(formatted).toContain('뒷부분 본문입니다.');
		});
	});
});

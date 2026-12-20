import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ragSearchHandler } from './ragHandlers';
import type { ToolHandlerContext } from '../toolTypes';
import type { PathGuard } from '../pathGuard';
import { searchVault, formatRagContext } from '../../../../features/rag/search';

vi.mock('../../../../features/rag/search', () => ({
	searchVault: vi.fn(),
	formatRagContext: vi.fn((results: Array<{ chunk: { path: string; text: string } }>) =>
		results.map((r) => `[${r.chunk.path}] ${r.chunk.text}`).join('\n'),
	),
}));

vi.mock('../../../../shared/locales/helpers', () => ({
	t: (key: string, vars?: Record<string, unknown>) =>
		vars ? `${key}:${JSON.stringify(vars)}` : key,
}));

describe('ragSearchHandler', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it('pathGuard로 제외 경로를 사전 분리해 excludedPaths로 전달하고 설정의 hybridAlpha·enableLinkExpansion을 반영한다', async () => {
		const pathGuard = {
			isAgentPathAllowed: vi.fn((p: string) => p !== 'private/secret.md'),
			lock: vi.fn((_p: string, fn: () => Promise<unknown>) => fn()),
		} as unknown as PathGuard;

		const ctx = {
			plugin: {
				app: { vault: {} },
				settings: {
					rag: {
						minSimilarity: 0.25,
						hybridAlpha: 0.7,
						enableLinkExpansion: false,
					},
				},
				indexer: {
					indexedParentChunks: [
						{ id: 'p1', path: 'public/a.md', text: 'public a', chunkIndex: 0 },
						{ id: 'p2', path: 'private/secret.md', text: 'secret', chunkIndex: 0 },
						{ id: 'p3', path: 'public/b.md', text: 'public b', chunkIndex: 0 },
					],
					oramaDb: {},
					embed: vi.fn().mockResolvedValue([[0.1, 0.2]]),
				},
			},
			maxResults: 10,
			snippetLen: 200,
			limitRead: 5000,
			limitAppend: 2000,
		} as unknown as ToolHandlerContext;

		vi.mocked(searchVault).mockResolvedValueOnce([
			{ chunk: { id: 'p1', path: 'public/a.md', text: 'public a', chunkIndex: 0 }, score: 0.9 },
			{ chunk: { id: 'p3', path: 'public/b.md', text: 'public b', chunkIndex: 0 }, score: 0.8 },
		]);

		const res = await ragSearchHandler({ query: 'public', top_k: 2 }, ctx, pathGuard);

		expect(res.isError).toBeUndefined();
		const callArgs = vi.mocked(searchVault).mock.calls[0];
		expect((callArgs[1] as Array<{ path: string }>).map((c) => c.path)).toEqual([
			'public/a.md',
			'public/b.md',
		]);
		expect(callArgs[4]).toBe(2);
		expect(callArgs[5]).toBe(0.25);
		expect(callArgs[6]).toBe(0.7);
		expect(callArgs[7]).toBeUndefined();
		expect(callArgs[8]).toEqual(
			expect.objectContaining({
				enableLinkExpansion: false,
				excludedPaths: ['private/secret.md'],
			}),
		);
		expect(formatRagContext).toHaveBeenCalledWith(expect.arrayContaining([
			expect.objectContaining({ chunk: expect.objectContaining({ path: 'public/a.md' }) }),
			expect.objectContaining({ chunk: expect.objectContaining({ path: 'public/b.md' }) }),
		]));
	});

	it('허용된 청크가 하나도 없으면 searchVault 호출 없이 noResults를 반환한다', async () => {
		const pathGuard = {
			isAgentPathAllowed: vi.fn(() => false),
			lock: vi.fn((_p: string, fn: () => Promise<unknown>) => fn()),
		} as unknown as PathGuard;

		const ctx = {
			plugin: {
				app: {},
				settings: { rag: { minSimilarity: 0.0 } },
				indexer: {
					indexedParentChunks: [{ id: 'p1', path: 'private/a.md', text: 'hidden', chunkIndex: 0 }],
					oramaDb: {},
					embed: vi.fn(),
				},
			},
			maxResults: 10,
			snippetLen: 200,
			limitRead: 5000,
			limitAppend: 2000,
		} as unknown as ToolHandlerContext;

		const res = await ragSearchHandler({ query: 'hidden' }, ctx, pathGuard);
		expect(searchVault).not.toHaveBeenCalled();
		expect(res.content[0]).toEqual({ type: 'text', text: 'mcpServerTools.rag_search.noResults' });
	});
});

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { TFile } from 'obsidian';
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

	describe('metadata filters', () => {
		function makeTFile(path: string, mtime: number, ctime: number): TFile {
			const f = new TFile();
			f.path = path;
			f.name = path.split('/').pop() ?? path;
			f.basename = f.name.replace(/\.md$/i, '');
			f.extension = 'md';
			f.stat = { mtime, ctime, size: 100 };
			return f;
		}

		function makeFilterCtx(params: {
			chunks: Array<{ id: string; path: string; text: string; chunkIndex: number }>;
			files?: Record<string, TFile>;
			caches?: Record<string, { tags?: Array<{ tag: string }>; frontmatter?: Record<string, unknown> }>;
			fileMtimes?: Record<string, number>;
		}): ToolHandlerContext {
			return {
				plugin: {
					app: {
						vault: {
							getAbstractFileByPath: vi.fn((p: string) => params.files?.[p] ?? null),
						},
						metadataCache: {
							getFileCache: vi.fn((file: TFile) => params.caches?.[file.path] ?? null),
						},
					},
					settings: {
						rag: {
							minSimilarity: 0.0,
							hybridAlpha: 0.5,
							enableLinkExpansion: true,
						},
					},
					indexer: {
						indexedParentChunks: params.chunks,
						oramaDb: {},
						embed: vi.fn().mockResolvedValue([[0.1, 0.2]]),
						...(params.fileMtimes ? { fileMtimes: params.fileMtimes } : {}),
					},
				},
				maxResults: 10,
				snippetLen: 200,
				limitRead: 5000,
				limitAppend: 2000,
			} as unknown as ToolHandlerContext;
		}

		it('folder 필터는 하위 경로를 포함하고 유사 접두사(Projects vs Projects2)는 제외하며 .. 경로 탈출을 차단한다', async () => {
			const pathGuard = {
				isAgentPathAllowed: vi.fn(() => true),
				lock: vi.fn((_p: string, fn: () => Promise<unknown>) => fn()),
			} as unknown as PathGuard;

			const ctx = makeFilterCtx({
				chunks: [
					{ id: 'p1', path: 'Projects/Alpha/note.md', text: 'alpha', chunkIndex: 0 },
					{ id: 'p2', path: 'Projects/root.md', text: 'root', chunkIndex: 0 },
					{ id: 'p3', path: 'Projects2/other.md', text: 'other', chunkIndex: 0 },
				],
			});

			vi.mocked(searchVault).mockResolvedValueOnce([
				{ chunk: { id: 'p1', path: 'Projects/Alpha/note.md', text: 'alpha', chunkIndex: 0 }, score: 0.9 },
			]);

			const res = await ragSearchHandler({ query: 'alpha', folder: '/Projects/' }, ctx, pathGuard);
			expect(res.isError).toBeUndefined();

			const callArgs = vi.mocked(searchVault).mock.calls[0];
			expect((callArgs[1] as Array<{ path: string }>).map((c) => c.path)).toEqual([
				'Projects/Alpha/note.md',
				'Projects/root.md',
			]);
			expect(callArgs[7]).toEqual(['Projects/Alpha/note.md', 'Projects/root.md']);
			expect(callArgs[8]).not.toHaveProperty('excludedPaths');

			const traversalRes = await ragSearchHandler({ query: 'secret', folder: 'Projects/../.obsidian' }, ctx, pathGuard);
			expect(traversalRes.isError).toBe(true);
			expect(traversalRes.content[0]).toEqual(
				expect.objectContaining({ type: 'text', text: expect.stringContaining('..') }),
			);
		});

		it('tags 필터는 AND 조건·계층 하위 태그(#project → #project/alpha)·대소문자 정규화를 지원한다', async () => {
			const pathGuard = {
				isAgentPathAllowed: vi.fn(() => true),
				lock: vi.fn((_p: string, fn: () => Promise<unknown>) => fn()),
			} as unknown as PathGuard;

			const f1 = makeTFile('notes/match.md', 1000, 1000);
			const f2 = makeTFile('notes/partial.md', 1000, 1000);
			const f3 = makeTFile('notes/nocache.md', 1000, 1000);

			const ctx = makeFilterCtx({
				chunks: [
					{ id: 'p1', path: 'notes/match.md', text: 'match', chunkIndex: 0 },
					{ id: 'p2', path: 'notes/partial.md', text: 'partial', chunkIndex: 0 },
					{ id: 'p3', path: 'notes/nocache.md', text: 'nocache', chunkIndex: 0 },
				],
				files: { 'notes/match.md': f1, 'notes/partial.md': f2, 'notes/nocache.md': f3 },
				caches: {
					'notes/match.md': {
						tags: [{ tag: '#Project/Alpha' }],
						frontmatter: { tags: ['meeting'] },
					},
					'notes/partial.md': {
						tags: [{ tag: '#project/alpha' }],
					},
				},
			});

			vi.mocked(searchVault).mockResolvedValueOnce([
				{ chunk: { id: 'p1', path: 'notes/match.md', text: 'match', chunkIndex: 0 }, score: 0.9 },
			]);

			const res = await ragSearchHandler(
				{ query: 'decision', tags: ['project', '#MEETING'] },
				ctx,
				pathGuard,
			);
			expect(res.isError).toBeUndefined();
			const callArgs = vi.mocked(searchVault).mock.calls[0];
			expect(callArgs[7]).toEqual(['notes/match.md']);
		});

		it('startDate/endDate와 dateField(mtime/ctime) 경계·폴백·유효성 검증이 동작한다', async () => {
			const pathGuard = {
				isAgentPathAllowed: vi.fn(() => true),
				lock: vi.fn((_p: string, fn: () => Promise<unknown>) => fn()),
			} as unknown as PathGuard;

			const jan10Start = new Date(2025, 0, 10, 0, 0, 0, 0).getTime();
			const jan12End = new Date(2025, 0, 12, 23, 59, 59, 999).getTime();
			const jan09 = new Date(2025, 0, 9, 23, 59, 59, 999).getTime();

			const fIn = makeTFile('notes/in.md', jan10Start, jan09);
			const fCreated = makeTFile('notes/created.md', jan09, jan12End);

			const ctx = makeFilterCtx({
				chunks: [
					{ id: 'p1', path: 'notes/in.md', text: 'in', chunkIndex: 0 },
					{ id: 'p2', path: 'notes/created.md', text: 'created', chunkIndex: 0 },
					{ id: 'p3', path: 'notes/fallback.md', text: 'fallback', chunkIndex: 0 },
				],
				files: { 'notes/in.md': fIn, 'notes/created.md': fCreated },
				fileMtimes: { 'notes/fallback.md': new Date(2025, 0, 11, 12, 0, 0, 0).getTime() },
			});

			vi.mocked(searchVault)
				.mockResolvedValueOnce([
					{ chunk: { id: 'p1', path: 'notes/in.md', text: 'in', chunkIndex: 0 }, score: 0.9 },
				])
				.mockResolvedValueOnce([
					{ chunk: { id: 'p2', path: 'notes/created.md', text: 'created', chunkIndex: 0 }, score: 0.8 },
				]);

			// 기본 mtime: TFile stat + indexer.fileMtimes 폴백 포함
			const mtimeRes = await ragSearchHandler(
				{ query: 'note', startDate: '2025-01-10', endDate: '2025-01-12' },
				ctx,
				pathGuard,
			);
			expect(mtimeRes.isError).toBeUndefined();
			expect(vi.mocked(searchVault).mock.calls[0][7]).toEqual(['notes/in.md', 'notes/fallback.md']);

			// ctime: created.md만 매칭
			const ctimeRes = await ragSearchHandler(
				{ query: 'note', startDate: '2025-01-10', endDate: '2025-01-12', dateField: 'ctime' },
				ctx,
				pathGuard,
			);
			expect(ctimeRes.isError).toBeUndefined();
			expect(vi.mocked(searchVault).mock.calls[1][7]).toEqual(['notes/created.md']);

			// 잘못된 날짜·역전 범위·잘못된 dateField 에러
			const invalidCal = await ragSearchHandler({ query: 'note', startDate: '2025-02-30' }, ctx, pathGuard);
			expect(invalidCal.isError).toBe(true);

			const reversed = await ragSearchHandler(
				{ query: 'note', startDate: '2025-02-01', endDate: '2025-01-01' },
				ctx,
				pathGuard,
			);
			expect(reversed.isError).toBe(true);

			const badField = await ragSearchHandler(
				{ query: 'note', startDate: '2025-01-10', dateField: 'atime' },
				ctx,
				pathGuard,
			);
			expect(badField.isError).toBe(true);
		});

		it('복합 필터(folder + tags + startDate)에서도 PathGuard 차단 경로는 절대 허용되지 않는다', async () => {
			const pathGuard = {
				isAgentPathAllowed: vi.fn((p: string) => p !== 'Projects/secret.md'),
				lock: vi.fn((_p: string, fn: () => Promise<unknown>) => fn()),
			} as unknown as PathGuard;

			const ts = new Date(2025, 2, 15, 10, 0, 0, 0).getTime();
			const fAllowed = makeTFile('Projects/allowed.md', ts, ts);
			const fSecret = makeTFile('Projects/secret.md', ts, ts);

			const ctx = makeFilterCtx({
				chunks: [
					{ id: 'p1', path: 'Projects/allowed.md', text: 'allowed', chunkIndex: 0 },
					{ id: 'p2', path: 'Projects/secret.md', text: 'secret', chunkIndex: 0 },
				],
				files: { 'Projects/allowed.md': fAllowed, 'Projects/secret.md': fSecret },
				caches: {
					'Projects/allowed.md': { tags: [{ tag: '#meeting' }] },
					'Projects/secret.md': { tags: [{ tag: '#meeting' }] },
				},
			});

			vi.mocked(searchVault).mockResolvedValueOnce([
				{ chunk: { id: 'p1', path: 'Projects/allowed.md', text: 'allowed', chunkIndex: 0 }, score: 0.9 },
			]);

			const res = await ragSearchHandler(
				{ query: 'plan', folder: 'Projects', tags: ['#meeting'], startDate: '2025-03-01' },
				ctx,
				pathGuard,
			);
			expect(res.isError).toBeUndefined();
			expect(vi.mocked(searchVault).mock.calls[0][7]).toEqual(['Projects/allowed.md']);
		});
	});
});

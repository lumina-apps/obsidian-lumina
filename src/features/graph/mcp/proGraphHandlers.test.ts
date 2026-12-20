import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { TFile } from 'obsidian';
import {
	ALL_PRO_FEATURES,
	PRODUCTION_RELEASED_FEATURES,
	resetEntitlementState,
	setEntitlementState,
} from '../../../core/store/entitlementStore';
import { initProjectStore } from '../../../core/store/projectStore';
import { DEFAULT_PROJECT_ID } from '../../../shared/types/project.types';
import { PathGuard } from '../../../core/mcp/server/pathGuard';
import type { ToolHandlerContext } from '../../../core/mcp/server/toolTypes';
import { getSemanticNeighborsHandler } from './proGraphHandlers';

function getJson(res: { content: Array<{ type: string; text?: string }> }): Record<string, unknown> {
	const first = res.content[0];
	const text = first && 'text' in first && typeof first.text === 'string' ? first.text : '{}';
	return JSON.parse(text) as Record<string, unknown>;
}

describe('proGraphHandlers', () => {
	let ctx: ToolHandlerContext;
	let pathGuard: PathGuard;

	beforeEach(() => {
		vi.clearAllMocks();
		resetEntitlementState();

		initProjectStore(
			[
				{
					id: DEFAULT_PROJECT_ID,
					name: 'Default',
					ragIncludedPaths: [],
					ragExcludedPaths: ['Private/**'],
					historySubfolder: '',
					defaultProviderId: '',
					defaultModelId: '',
					systemPromptId: '',
					createdAt: 0,
				},
			],
			DEFAULT_PROJECT_ID,
		);

		const files = new Map<string, TFile>();
		for (const p of [
			'Notes/Target.md',
			'Notes/OutLinked.md',
			'Notes/InLinked.md',
			'Notes/UnlinkedNeighbor.md',
			'Private/Secret.md',
		]) {
			const f = new TFile();
			f.path = p;
			f.basename = p.split('/').pop()?.replace(/\.md$/, '') ?? p;
			f.extension = 'md';
			files.set(p, f);
		}

		ctx = {
			plugin: {
				app: {
					vault: {
						configDir: '.obsidian',
						getAbstractFileByPath: vi.fn((p: string) => files.get(p) ?? null),
					},
					metadataCache: {
						resolvedLinks: {
							'Notes/Target.md': { 'Notes/OutLinked.md': 1 },
							'Notes/InLinked.md': { 'Notes/Target.md': 1 },
						},
					},
				},
				settings: {
					mcp: {
						agentRespectRagExclusions: true,
					},
				},
				indexer: {
					indexedParentChunks: [
						{ id: 'p1', path: 'Notes/UnlinkedNeighbor.md', text: 'Semantic neighbor snippet', chunkIndex: 0 },
					],
					indexedChildChunks: [
						{ id: 'c0', parentId: 'p0', path: 'Notes/Target.md', embedding: [1, 0] },
						{ id: 'c1', parentId: 'p1', path: 'Notes/UnlinkedNeighbor.md', embedding: [0.9, 0.43589] },
						{ id: 'c2', parentId: 'p2', path: 'Notes/OutLinked.md', embedding: [0.8, 0.6] },
						{ id: 'c3', parentId: 'p3', path: 'Notes/InLinked.md', embedding: [0.7, 0.71414] },
						{ id: 'c4', parentId: 'p4', path: 'Private/Secret.md', embedding: [0.99, 0.141] },
					],
				},
			} as unknown as ToolHandlerContext['plugin'],
			limitRead: 20000,
			limitAppend: 10000,
			snippetLen: 300,
			maxResults: 10,
		};

		pathGuard = new PathGuard();
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(ALL_PRO_FEATURES),
			releasedFeatures: new Set(PRODUCTION_RELEASED_FEATURES),
		});
	});

	afterEach(() => {
		resetEntitlementState();
	});

	it('blocks direct handler call when user is Free (3rd-line defense)', async () => {
		resetEntitlementState();
		const res = await getSemanticNeighborsHandler({ path: 'Notes/Target.md' }, ctx, pathGuard);
		expect(res.isError).toBe(true);
	});

	it('ranks neighbors by cosine similarity, annotates linkDirection, and filters excluded paths', async () => {
		const res = await getSemanticNeighborsHandler(
			{ path: 'Notes/Target.md', minSimilarity: 0.5, topK: 10 },
			ctx,
			pathGuard,
		);
		expect(res.isError).toBeUndefined();
		const data = getJson(res);
		const neighbors = data.neighbors as Array<{
			path: string;
			linkDirection: string;
			isLinked: boolean;
			snippet?: string;
		}>;

		expect(neighbors.map((n) => n.path)).toEqual([
			'Notes/UnlinkedNeighbor.md',
			'Notes/OutLinked.md',
			'Notes/InLinked.md',
		]);
		expect(neighbors[0].linkDirection).toBe('none');
		expect(neighbors[0].isLinked).toBe(false);
		expect(neighbors[0].snippet).toBe('Semantic neighbor snippet');
		expect(neighbors[1].linkDirection).toBe('outgoing');
		expect(neighbors[2].linkDirection).toBe('incoming');
	});

	it('supports onlyUnlinked=true and blocks excluded target path', async () => {
		const unlinkedRes = await getSemanticNeighborsHandler(
			{ path: 'Notes/Target.md', onlyUnlinked: true },
			ctx,
			pathGuard,
		);
		const data = getJson(unlinkedRes);
		expect((data.neighbors as Array<{ path: string }>).map((n) => n.path)).toEqual([
			'Notes/UnlinkedNeighbor.md',
		]);

		const blockedRes = await getSemanticNeighborsHandler(
			{ path: 'Private/Secret.md' },
			ctx,
			pathGuard,
		);
		expect(blockedRes.isError).toBe(true);
	});

	it('indexedChildChunks의 embedding이 해제되어도 documentCentroids 캐시로 이웃을 계산한다', async () => {
		const indexer = ctx.plugin.indexer as unknown as {
			indexedChildChunks: Array<{ id: string; parentId: string; path: string; embedding?: Float32Array }>;
			documentCentroids?: Map<string, Float32Array>;
		};
		indexer.indexedChildChunks = indexer.indexedChildChunks.map((c) => ({
			id: c.id,
			parentId: c.parentId,
			path: c.path,
		}));
		indexer.documentCentroids = new Map<string, Float32Array>([
			['Notes/Target.md', new Float32Array([1, 0])],
			['Notes/UnlinkedNeighbor.md', new Float32Array([0.9, 0.43589])],
			['Notes/OutLinked.md', new Float32Array([0.8, 0.6])],
		]);

		const res = await getSemanticNeighborsHandler(
			{ path: 'Notes/Target.md', minSimilarity: 0.5, topK: 5 },
			ctx,
			pathGuard,
		);
		expect(res.isError).toBeUndefined();
		const data = getJson(res);
		const neighbors = data.neighbors as Array<{ path: string }>;
		expect(neighbors.map((n) => n.path)).toEqual([
			'Notes/UnlinkedNeighbor.md',
			'Notes/OutLinked.md',
		]);
	});

	it('documentCentroids가 있어도 indexedChildChunks에 인라인 embedding이 있으면 이를 우선 사용한다', async () => {
		const indexer = ctx.plugin.indexer as unknown as {
			indexedChildChunks: Array<{ id: string; parentId: string; path: string; embedding?: number[] }>;
			documentCentroids?: Map<string, Float32Array>;
		};
		// 인라인 임베딩은 UnlinkedNeighbor만 Target과 유사
		indexer.indexedChildChunks = [
			{ id: 'c0', parentId: 'p0', path: 'Notes/Target.md', embedding: [1, 0] },
			{ id: 'c1', parentId: 'p1', path: 'Notes/UnlinkedNeighbor.md', embedding: [0.95, 0.312] },
			{ id: 'c2', parentId: 'p2', path: 'Notes/OutLinked.md', embedding: [0, 1] },
			{ id: 'c3', parentId: 'p3', path: 'Notes/InLinked.md', embedding: [0, 1] },
		];
		// centroid는 반대로 OutLinked가 Target과 동일, UnlinkedNeighbor는 직교
		indexer.documentCentroids = new Map<string, Float32Array>([
			['Notes/Target.md', new Float32Array([1, 0])],
			['Notes/OutLinked.md', new Float32Array([1, 0])],
			['Notes/UnlinkedNeighbor.md', new Float32Array([0, 1])],
		]);

		const res = await getSemanticNeighborsHandler(
			{ path: 'Notes/Target.md', minSimilarity: 0.5, topK: 5 },
			ctx,
			pathGuard,
		);
		expect(res.isError).toBeUndefined();
		const data = getJson(res);
		const neighbors = data.neighbors as Array<{ path: string }>;
		expect(neighbors.map((n) => n.path)).toEqual(['Notes/UnlinkedNeighbor.md']);
	});
});

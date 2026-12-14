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
import {
	createExportSemanticGraphCanvasHandler,
	type BuildGraphDataFn,
} from './proCanvasHandlers';

function getJson(res: { content: Array<{ type: string; text?: string }> }): Record<string, unknown> {
	const first = res.content[0];
	const text = first && 'text' in first && typeof first.text === 'string' ? first.text : '{}';
	return JSON.parse(text) as Record<string, unknown>;
}

describe('proCanvasHandlers', () => {
	let ctx: ToolHandlerContext;
	let pathGuard: PathGuard;
	let mockBuildGraphData: ReturnType<typeof vi.fn<BuildGraphDataFn>>;
	let handler: ReturnType<typeof createExportSemanticGraphCanvasHandler>;
	let vaultFiles: Map<string, { file: TFile; content: string }>;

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

		vaultFiles = new Map();
		const addFile = (p: string, ext: string, content = '') => {
			const f = new TFile();
			f.path = p;
			f.basename = p.split('/').pop()?.replace(/\.[^.]+$/, '') ?? p;
			f.extension = ext;
			vaultFiles.set(p, { file: f, content });
		};
		addFile('Notes/Focus.md', 'md', '# Focus');
		addFile('Notes/Neighbor.md', 'md', '# Neighbor');
		addFile('Canvas/Existing.canvas', 'canvas', '{}');

		ctx = {
			plugin: {
				app: {
					vault: {
						configDir: '.obsidian',
						getAbstractFileByPath: vi.fn((p: string) => vaultFiles.get(p)?.file ?? null),
						create: vi.fn(async (p: string, content: string) => {
							addFile(p, 'canvas', content);
							return vaultFiles.get(p)?.file;
						}),
						modify: vi.fn(async (file: TFile, content: string) => {
							const entry = vaultFiles.get(file.path);
							if (entry) entry.content = content;
						}),
						createFolder: vi.fn().mockResolvedValue(undefined),
					},
				},
				settings: {
					mcp: {
						agentRespectRagExclusions: true,
					},
				},
				indexer: {
					indexedParentChunks: [
						{ id: 'p1', path: 'Notes/Focus.md', text: 'Focus', chunkIndex: 0 },
						{ id: 'p2', path: 'Private/Secret.md', text: 'Secret', chunkIndex: 0 },
					],
					indexedChildChunks: [
						{ id: 'c1', parentId: 'p1', path: 'Notes/Focus.md', embedding: [1, 0] },
						{ id: 'c2', parentId: 'p2', path: 'Private/Secret.md', embedding: [0.9, 0.1] },
					],
				},
			} as unknown as ToolHandlerContext['plugin'],
			limitRead: 20000,
			limitAppend: 10000,
			snippetLen: 300,
			maxResults: 10,
		};

		pathGuard = new PathGuard();
		mockBuildGraphData = vi.fn<BuildGraphDataFn>().mockResolvedValue({
			nodes: [
				{ id: 'Notes/Focus.md', name: 'Focus', group: 'Notes', degree: 1 },
				{ id: 'Notes/Neighbor.md', name: 'Neighbor', group: 'Notes', degree: 1 },
			],
			links: [
				{ source: 'Notes/Focus.md', target: 'Notes/Neighbor.md', weight: 0.88 },
			],
		});
		handler = createExportSemanticGraphCanvasHandler(mockBuildGraphData);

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
		const res = await handler({ outputPath: 'Canvas/Graph.canvas', focusPath: 'Notes/Focus.md' }, ctx, pathGuard);
		expect(res.isError).toBe(true);
	});

	it('filters excluded chunks before building graph, supports dryRun, and creates .canvas file', async () => {
		const dryRes = await handler(
			{ outputPath: 'Canvas/Out', mode: 'local', focusPath: 'Notes/Focus.md', dryRun: true },
			ctx,
			pathGuard,
		);
		expect(dryRes.isError).toBeUndefined();
		const dryData = getJson(dryRes);
		expect(dryData.dryRun).toBe(true);
		expect(dryData.outputPath).toBe('Canvas/Out.canvas');
		expect(dryData.nodeCount).toBe(2);
		expect(vaultFiles.has('Canvas/Out.canvas')).toBe(false);

		// buildGraphDataFn에는 pathGuard가 허용한 청크만 전달되어야 함
		const passedChildren = mockBuildGraphData.mock.calls[0][1];
		expect(passedChildren.map((c) => c.path)).toEqual(['Notes/Focus.md']);

		const createRes = await handler(
			{ outputPath: 'Canvas/Out', mode: 'local', focusPath: 'Notes/Focus.md' },
			ctx,
			pathGuard,
		);
		expect(createRes.isError).toBeUndefined();
		expect(getJson(createRes).overwritten).toBe(false);
		expect(vaultFiles.has('Canvas/Out.canvas')).toBe(true);
	});

	it('respects overwrite flag and blocks protected/excluded paths or missing focusPath in local mode', async () => {
		const noFocus = await handler({ outputPath: 'Canvas/New.canvas', mode: 'local' }, ctx, pathGuard);
		expect(noFocus.isError).toBe(true);

		const noOverwrite = await handler(
			{ outputPath: 'Canvas/Existing.canvas', mode: 'global', overwrite: false },
			ctx,
			pathGuard,
		);
		expect(noOverwrite.isError).toBe(true);

		const withOverwrite = await handler(
			{ outputPath: 'Canvas/Existing.canvas', mode: 'global', overwrite: true },
			ctx,
			pathGuard,
		);
		expect(withOverwrite.isError).toBeUndefined();
		expect(getJson(withOverwrite).overwritten).toBe(true);

		const protectedOut = await handler(
			{ outputPath: '.obsidian/hack.canvas', mode: 'global' },
			ctx,
			pathGuard,
		);
		expect(protectedOut.isError).toBe(true);

		const excludedOut = await handler(
			{ outputPath: 'Private/hidden.canvas', mode: 'global' },
			ctx,
			pathGuard,
		);
		expect(excludedOut.isError).toBe(true);
	});
});

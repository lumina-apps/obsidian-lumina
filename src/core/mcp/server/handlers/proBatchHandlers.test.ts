import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { TFile } from 'obsidian';
import {
	ALL_PRO_FEATURES,
	PRODUCTION_RELEASED_FEATURES,
	resetEntitlementState,
	setEntitlementState,
} from '../../../store/entitlementStore';
import {
	addBatchHistoryEntry,
	getBatchState,
	patchBatchState,
	resetBatchStore,
} from '../../../store/batchStore';
import { initProjectStore } from '../../../store/projectStore';
import { DEFAULT_PROJECT_ID } from '../../../../shared/types/project.types';
import { PathGuard } from '../pathGuard';
import type { ToolHandlerContext } from '../toolTypes';

const mockActivateMainView = vi.fn().mockResolvedValue(undefined);
const mockRollbackHistoryEntryById = vi.fn().mockResolvedValue(2);

vi.mock('../../../views/viewHelper', () => ({
	activateMainView: (...args: unknown[]) => mockActivateMainView(...args),
}));

vi.mock('../../../vault/snapshotRollback', () => ({
	rollbackHistoryEntryById: (...args: unknown[]) => mockRollbackHistoryEntryById(...args),
}));

import {
	listBatchHistoryHandler,
	queueBatchJobHandler,
	rollbackBatchRunHandler,
} from './proBatchHandlers';

function getJson(res: { content: Array<{ type: string; text?: string }> }): Record<string, unknown> {
	const first = res.content[0];
	const text = first && 'text' in first && typeof first.text === 'string' ? first.text : '{}';
	return JSON.parse(text) as Record<string, unknown>;
}

describe('proBatchHandlers', () => {
	let ctx: ToolHandlerContext;
	let pathGuard: PathGuard;
	let vaultFiles: Map<string, TFile>;

	beforeEach(() => {
		vi.clearAllMocks();
		resetEntitlementState();
		resetBatchStore();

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
		for (const p of ['Notes/One.md', 'Notes/Two.md', 'Private/Secret.md']) {
			const f = new TFile();
			f.path = p;
			f.basename = p.split('/').pop()?.replace(/\.md$/, '') ?? p;
			f.extension = 'md';
			vaultFiles.set(p, f);
		}

		ctx = {
			plugin: {
				app: {
					vault: {
						configDir: '.obsidian',
						getAbstractFileByPath: vi.fn((p: string) => vaultFiles.get(p) ?? null),
					},
					workspace: {},
				},
				settings: {
					mcp: {
						agentRespectRagExclusions: true,
					},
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
		resetBatchStore();
	});

	it('blocks direct handler calls when user is Free (3rd-line defense)', async () => {
		resetEntitlementState();
		for (const fn of [queueBatchJobHandler, listBatchHistoryHandler, rollbackBatchRunHandler]) {
			const res = await fn({}, ctx, pathGuard);
			expect(res.isError).toBe(true);
		}
	});

	it('queueBatchJobHandler queues valid paths, filters excluded/protected/missing paths, and does not auto-run', async () => {
		const res = await queueBatchJobHandler(
			{
				paths: [
					'Notes/One.md',
					'Notes/Two.md',
					'Private/Secret.md',
					'.obsidian/plugins/lumina/data.json',
					'Missing/Note.md',
				],
				recipeId: 'custom-prompt',
				customPrompt: 'Summarize key action items.',
				customOutputMode: 'append',
			},
			ctx,
			pathGuard,
		);

		expect(res.isError).toBeUndefined();
		const data = getJson(res);
		expect(data.queuedCount).toBe(2);
		expect(data.skippedCount).toBe(3);
		expect(data.openedView).toBe(true);
		expect(mockActivateMainView).toHaveBeenCalledTimes(1);

		const state = getBatchState();
		expect(state.runState).toBe('idle');
		expect(state.activeRecipeId).toBe('custom-prompt');
		expect(state.activeRunRecipeId).toBe('custom-prompt');
		expect(state.activeRunHistoryId).toBeNull();
		expect(state.recipeOptions.customPrompt).toBe('Summarize key action items.');
		expect(state.queue.map((q) => q.path)).toEqual(['Notes/One.md', 'Notes/Two.md']);
	});

	it('queueBatchJobHandler rejects while running/paused or with missing customPrompt', async () => {
		patchBatchState({ runState: 'running' });
		const runningErr = await queueBatchJobHandler(
			{ paths: ['Notes/One.md'], recipeId: 'frontmatter' },
			ctx,
			pathGuard,
		);
		expect(runningErr.isError).toBe(true);

		patchBatchState({ runState: 'idle' });
		const emptyPromptErr = await queueBatchJobHandler(
			{ paths: ['Notes/One.md'], recipeId: 'custom-prompt', customPrompt: '   ' },
			ctx,
			pathGuard,
		);
		expect(emptyPromptErr.isError).toBe(true);
	});

	it('listBatchHistoryHandler filters by source/rolledBack and hides excluded samplePaths', async () => {
		addBatchHistoryEntry({
			id: 'h-health',
			timestamp: 1000,
			recipeId: 'frontmatter',
			appliedCount: 2,
			rolledBack: false,
			source: 'health',
			snapshots: [
				{ path: 'Notes/One.md', originalRawContent: 'old1' },
				{ path: 'Private/Secret.md', originalRawContent: 'secret' },
			],
		});
		addBatchHistoryEntry({
			id: 'h-manual-done',
			timestamp: 2000,
			recipeId: 'autolink',
			appliedCount: 1,
			rolledBack: true,
			source: 'manual',
			snapshots: [{ path: 'Notes/Two.md', originalRawContent: 'old2' }],
		});

		const res = await listBatchHistoryHandler(
			{ source: 'health', includeRolledBack: false },
			ctx,
			pathGuard,
		);
		expect(res.isError).toBeUndefined();
		const data = getJson(res);
		expect(data.total).toBe(1);
		const items = data.items as Array<{ id: string; samplePaths: string[]; rollbackAvailable: boolean }>;
		expect(items[0].id).toBe('h-health');
		expect(items[0].rollbackAvailable).toBe(true);
		expect(items[0].samplePaths).toEqual(['Notes/One.md']);
	});

	it('rollbackBatchRunHandler supports dryRun preview, executes rollback, and blocks protected/excluded paths', async () => {
		addBatchHistoryEntry({
			id: 'h-ok',
			timestamp: 1000,
			recipeId: 'frontmatter',
			appliedCount: 2,
			rolledBack: false,
			snapshots: [
				{ path: 'Notes/One.md', originalRawContent: 'old1' },
				{
					path: 'Notes/Two.md',
					originalRawContent: 'old2',
					movedFromPath: 'Notes/Two.md',
					movedToPath: 'Archive/Two.md',
				},
			],
		});

		const dryRes = await rollbackBatchRunHandler(
			{ historyId: 'h-ok', dryRun: true },
			ctx,
			pathGuard,
		);
		expect(dryRes.isError).toBeUndefined();
		expect(mockRollbackHistoryEntryById).not.toHaveBeenCalled();
		const dryData = getJson(dryRes);
		expect(dryData.dryRun).toBe(true);
		expect(dryData.snapshotCount).toBe(2);

		const execRes = await rollbackBatchRunHandler(
			{ historyId: 'h-ok', dryRun: false },
			ctx,
			pathGuard,
		);
		expect(execRes.isError).toBeUndefined();
		expect(mockRollbackHistoryEntryById).toHaveBeenCalledWith(ctx.plugin.app, 'h-ok');
		expect(getJson(execRes).restoredCount).toBe(2);

		addBatchHistoryEntry({
			id: 'h-excluded',
			timestamp: 2000,
			recipeId: 'frontmatter',
			appliedCount: 1,
			rolledBack: false,
			snapshots: [{ path: 'Private/Secret.md', originalRawContent: 'secret' }],
		});
		const blockedRes = await rollbackBatchRunHandler(
			{ historyId: 'h-excluded', dryRun: false },
			ctx,
			pathGuard,
		);
		expect(blockedRes.isError).toBe(true);
		expect(mockRollbackHistoryEntryById).toHaveBeenCalledTimes(1);
	});
});

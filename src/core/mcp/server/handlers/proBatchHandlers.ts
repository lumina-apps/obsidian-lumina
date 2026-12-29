import { TFile } from 'obsidian';
import {
	getBatchState,
	patchBatchState,
	setBatchQueue,
} from '../../../store/batchStore';
import { activateMainView } from '../../../views/viewHelper';
import { rollbackHistoryEntryById } from '../../../vault/snapshotRollback';
import { BATCH_STUDIO_VIEW_TYPE } from '../../../../shared/constants/viewTypes';
import { debugLogger } from '../../../../shared/debugLogger';
import type {
	BatchHistoryEntry,
	BatchQueueItem,
	BatchRecipeId,
	CustomOutputMode,
} from '../../../../shared/types/batch.types';
import { normalizeError } from '../../../../shared/utils/errorUtils';
import { sanitizeFilePath } from '../../../../shared/utils/fileUtils';
import { getNumberArg, getStringOptArg } from '../handlerHelpers';
import type { PathGuard } from '../pathGuard';
import { assertProToolAccess } from '../proToolGuard';
import type { ToolArguments, ToolHandlerContext, ToolResult } from '../toolTypes';
import { isProtectedWritePath } from './utils/writeHandlerUtils';

const VALID_RECIPES: ReadonlySet<BatchRecipeId> = new Set([
	'frontmatter',
	'autolink',
	'summary-callout',
	'custom-prompt',
	'folder-move',
]);

const VALID_CUSTOM_OUTPUT_MODES: ReadonlySet<CustomOutputMode> = new Set([
	'frontmatter-key',
	'prepend',
	'append',
	'replace',
]);

const VALID_HISTORY_SOURCES = new Set(['all', 'manual', 'watch', 'orphan', 'health']);
const MAX_QUEUED_PATHS = 500;
const MAX_CUSTOM_PROMPT_CHARS = 10000;

/**
 * 선별된 노트 경로 목록과 레시피 설정을 Batch Studio 큐에 등록합니다(자동 실행 금지).
 */
export const queueBatchJobHandler = async (
	args: ToolArguments,
	ctx: ToolHandlerContext,
	pathGuard: PathGuard,
): Promise<ToolResult> => {
	const blocked = assertProToolAccess('batch-studio', 'queue_batch_job');
	if (blocked) return blocked;

	const state = getBatchState();
	if (state.runState === 'running' || state.runState === 'paused') {
		return {
			isError: true,
			content: [
				{
					type: 'text',
					text: `Cannot queue a new batch job while a batch run is currently ${state.runState}.`,
				},
			],
		};
	}

	const rawRecipe = (getStringOptArg(args, 'recipeId') ?? '').trim();
	if (!VALID_RECIPES.has(rawRecipe as BatchRecipeId)) {
		return {
			isError: true,
			content: [
				{
					type: 'text',
					text: 'Invalid or missing "recipeId". Expected one of: frontmatter, autolink, summary-callout, custom-prompt, folder-move.',
				},
			],
		};
	}
	const recipeId = rawRecipe as BatchRecipeId;

	const customPrompt = getStringOptArg(args, 'customPrompt');
	if (recipeId === 'custom-prompt') {
		if (!customPrompt || !customPrompt.trim()) {
			return {
				isError: true,
				content: [
					{
						type: 'text',
						text: '"customPrompt" is required when recipeId is "custom-prompt".',
					},
				],
			};
		}
		if (customPrompt.length > MAX_CUSTOM_PROMPT_CHARS) {
			return {
				isError: true,
				content: [
					{
						type: 'text',
						text: `"customPrompt" exceeds the maximum allowed length (${MAX_CUSTOM_PROMPT_CHARS} characters).`,
					},
				],
			};
		}
	}

	const rawOutputMode = getStringOptArg(args, 'customOutputMode')?.trim();
	if (rawOutputMode && !VALID_CUSTOM_OUTPUT_MODES.has(rawOutputMode as CustomOutputMode)) {
		return {
			isError: true,
			content: [
				{
					type: 'text',
					text: 'Invalid "customOutputMode". Expected one of: frontmatter-key, prepend, append, replace.',
				},
			],
		};
	}
	const customOutputMode = rawOutputMode ? (rawOutputMode as CustomOutputMode) : undefined;
	const customFrontmatterKey = getStringOptArg(args, 'customFrontmatterKey')?.trim();

	const rawPaths = args.paths;
	if (!Array.isArray(rawPaths) || rawPaths.length === 0) {
		return {
			isError: true,
			content: [{ type: 'text', text: '"paths" must be a non-empty array of note paths.' }],
		};
	}

	const uniqueInputs = Array.from(
		new Set(
			rawPaths
				.filter((p): p is string => typeof p === 'string')
				.map((p) => p.trim())
				.filter((p) => p.length > 0),
		),
	);
	if (uniqueInputs.length === 0) {
		return {
			isError: true,
			content: [{ type: 'text', text: '"paths" must contain at least one valid path.' }],
		};
	}
	if (uniqueInputs.length > MAX_QUEUED_PATHS) {
		return {
			isError: true,
			content: [
				{
					type: 'text',
					text: `At most ${MAX_QUEUED_PATHS} paths can be queued at once (received ${uniqueInputs.length}).`,
				},
			],
		};
	}

	const queueItems: BatchQueueItem[] = [];
	const seenNormalized = new Set<string>();
	const skippedPaths: Array<{ path: string; reason: string }> = [];

	for (const rawPath of uniqueInputs) {
		const sanitized = sanitizeFilePath(rawPath, true, ctx.plugin.app);
		if (!sanitized) {
			skippedPaths.push({ path: rawPath, reason: 'invalid-path' });
			continue;
		}
		if (seenNormalized.has(sanitized)) continue;
		seenNormalized.add(sanitized);

		if (isProtectedWritePath(sanitized, ctx.plugin.app)) {
			skippedPaths.push({ path: sanitized, reason: 'protected-path' });
			continue;
		}
		if (!pathGuard.isAgentPathAllowed(sanitized, ctx.plugin)) {
			skippedPaths.push({ path: sanitized, reason: 'excluded-path' });
			continue;
		}
		const file = ctx.plugin.app.vault.getAbstractFileByPath(sanitized);
		if (!(file instanceof TFile)) {
			skippedPaths.push({ path: sanitized, reason: 'not-found' });
			continue;
		}

		queueItems.push({
			path: file.path,
			basename: file.basename,
			status: 'queued',
			selected: true,
		});
	}

	if (queueItems.length === 0) {
		return {
			isError: true,
			content: [
				{
					type: 'text',
					text: JSON.stringify(
						{
							error: 'No valid notes remained to queue after path validation.',
							skippedPaths,
						},
						null,
						2,
					),
				},
			],
		};
	}

	patchBatchState({
		activeRecipeId: recipeId,
		activeRunRecipeId: recipeId,
		activeRunHistoryId: null,
		activeMainTab: 'workspace',
		runState: 'idle',
		selectedPath: queueItems[0].path,
		recipeOptions: {
			...state.recipeOptions,
			...(customPrompt !== undefined ? { customPrompt } : {}),
			...(customOutputMode ? { customOutputMode } : {}),
			...(customFrontmatterKey ? { customFrontmatterKey } : {}),
		},
	});
	setBatchQueue(queueItems);

	let openedView = false;
	if (args.openView !== false && ctx.plugin.app?.workspace) {
		try {
			await activateMainView(ctx.plugin.app.workspace, BATCH_STUDIO_VIEW_TYPE);
			openedView = true;
		} catch (err: unknown) {
			debugLogger.logWarn(
				'batch',
				`Failed to activate Batch Studio view after queueing: ${normalizeError(err, String(err)).message}`,
			);
		}
	}

	return {
		content: [
			{
				type: 'text',
				text: JSON.stringify(
					{
						queuedCount: queueItems.length,
						recipeId,
						openedView,
						queuedPathsPreview: queueItems.slice(0, 50).map((q) => q.path),
						hasMoreQueuedPaths: queueItems.length > 50,
						skippedCount: skippedPaths.length,
						skippedPaths: skippedPaths.slice(0, 20),
						note: 'Job queued in Batch Studio without running. Ask the user to review diffs and run/accept changes in the Batch Studio UI.',
					},
					null,
					2,
				),
			},
		],
	};
};

/**
 * 현재 세션에 저장된 Batch Studio 및 볼트 건강검진 실행 이력을 조회합니다.
 */
export const listBatchHistoryHandler = async (
	args: ToolArguments,
	ctx: ToolHandlerContext,
	pathGuard: PathGuard,
): Promise<ToolResult> => {
	const blocked = assertProToolAccess('batch-studio', 'list_batch_history');
	if (blocked) return blocked;

	const rawSource = (getStringOptArg(args, 'source') ?? 'all').trim();
	const normalizedSource = rawSource === 'batch' ? 'manual' : rawSource;
	if (!VALID_HISTORY_SOURCES.has(normalizedSource)) {
		return {
			isError: true,
			content: [
				{
					type: 'text',
					text: 'Invalid "source". Expected one of: all, manual, watch, orphan, health.',
				},
			],
		};
	}

	const includeRolledBack = args.includeRolledBack !== false;
	const rawLimit = getNumberArg(args, 'limit');
	const limit = rawLimit !== undefined ? Math.max(1, Math.min(30, Math.floor(rawLimit))) : 20;

	const entries = getBatchState().history.filter((entry) => {
		const entrySource = entry.source ?? 'manual';
		if (normalizedSource !== 'all' && entrySource !== normalizedSource) return false;
		if (!includeRolledBack && entry.rolledBack) return false;
		return true;
	});

	const items = entries.slice(0, limit).map((entry: BatchHistoryEntry) => {
		const samplePaths = entry.snapshots
			.map((s) => s.path)
			.filter((p) => pathGuard.isAgentPathAllowed(p, ctx.plugin))
			.slice(0, 10);

		return {
			id: entry.id,
			timestamp: entry.timestamp,
			isoTime: new Date(entry.timestamp).toISOString(),
			source: entry.source ?? 'manual',
			recipeId: entry.recipeId,
			appliedCount: entry.appliedCount,
			snapshotCount: entry.snapshots.length,
			rolledBack: entry.rolledBack,
			rollbackAvailable: !entry.rolledBack && entry.snapshots.length > 0,
			...(entry.ruleName ? { ruleName: entry.ruleName } : {}),
			...(entry.actionLabel ? { actionLabel: entry.actionLabel } : {}),
			samplePaths,
		};
	});

	return {
		content: [
			{
				type: 'text',
				text: JSON.stringify(
					{
						total: entries.length,
						returned: items.length,
						items,
						note: 'History is stored in memory for the current Obsidian session (up to 30 entries).',
					},
					null,
					2,
				),
			},
		],
	};
};

/**
 * 지정한 히스토리 ID의 스냅샷을 기반으로 볼트 파일을 일괄 복원합니다.
 */
export const rollbackBatchRunHandler = async (
	args: ToolArguments,
	ctx: ToolHandlerContext,
	pathGuard: PathGuard,
): Promise<ToolResult> => {
	const blocked = assertProToolAccess('batch-studio', 'rollback_batch_run');
	if (blocked) return blocked;

	const historyId = (getStringOptArg(args, 'historyId') ?? '').trim();
	if (!historyId) {
		return {
			isError: true,
			content: [{ type: 'text', text: '"historyId" parameter is required.' }],
		};
	}

	const dryRun = args.dryRun === true;
	const entry = getBatchState().history.find((h) => h.id === historyId);
	if (!entry) {
		return {
			isError: true,
			content: [{ type: 'text', text: `Batch history entry not found: ${historyId}` }],
		};
	}
	if (entry.rolledBack) {
		return {
			isError: true,
			content: [{ type: 'text', text: `Batch history entry "${historyId}" has already been rolled back.` }],
		};
	}
	if (entry.snapshots.length === 0) {
		return {
			isError: true,
			content: [{ type: 'text', text: `No snapshots available for batch history entry "${historyId}".` }],
		};
	}

	// 모든 스냅샷 경로에 대해 보호 경로 및 pathGuard 접근 제어를 선행 검증해 부분 실패 방지
	for (const snap of entry.snapshots) {
		const pathsToCheck = [snap.path, snap.movedFromPath, snap.movedToPath].filter(
			(p): p is string => typeof p === 'string' && p.length > 0,
		);
		for (const targetPath of pathsToCheck) {
			if (isProtectedWritePath(targetPath, ctx.plugin.app)) {
				return {
					isError: true,
					content: [
						{
							type: 'text',
							text: `Rollback blocked: snapshot touches a protected configuration path (${targetPath}).`,
						},
					],
				};
			}
			if (!pathGuard.isAgentPathAllowed(targetPath, ctx.plugin)) {
				return {
					isError: true,
					content: [
						{
							type: 'text',
							text: `Rollback blocked: snapshot touches a path restricted by agent/RAG exclusion settings (${targetPath}).`,
						},
					],
				};
			}
		}
	}

	const actions = entry.snapshots.map((snap) => ({
		path: snap.path,
		action: snap.created
			? 'delete-created'
			: snap.trashed
				? 'recreate-trashed'
				: snap.movedToPath && snap.movedFromPath && snap.movedToPath !== snap.movedFromPath
					? 'restore-move'
					: 'restore-content',
		...(snap.movedFromPath ? { movedFromPath: snap.movedFromPath } : {}),
		...(snap.movedToPath ? { movedToPath: snap.movedToPath } : {}),
	}));

	if (dryRun) {
		return {
			content: [
				{
					type: 'text',
					text: JSON.stringify(
						{
							dryRun: true,
							historyId,
							recipeId: entry.recipeId,
							snapshotCount: entry.snapshots.length,
							actions,
						},
						null,
						2,
					),
				},
			],
		};
	}

	const restoredCount = await rollbackHistoryEntryById(ctx.plugin.app, historyId);
	return {
		content: [
			{
				type: 'text',
				text: JSON.stringify(
					{
						dryRun: false,
						historyId,
						restoredCount,
						totalSnapshots: entry.snapshots.length,
					},
					null,
					2,
				),
			},
		],
	};
};

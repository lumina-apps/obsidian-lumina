/**
 * mergeDuplicateNotesHandler.ts
 *
 * 두 중복 노트를 원자적 트랜잭션으로 병합·백링크 이전·아카이브/휴지통 정리하는 Pro MCP 핸들러.
 */

import { normalizePath } from 'obsidian';
import { debugLogger } from '../../../shared/debugLogger';
import type { DuplicateNotePair } from '../../../shared/types/health.types';
import { normalizeError } from '../../../shared/utils/errorUtils';
import { sanitizeFilePath } from '../../../shared/utils/fileUtils';
import {
	DEFAULT_DUPLICATE_ARCHIVE_FOLDER,
	applyDuplicateMerge,
	proposeDuplicateMerge,
	type DuplicateCleanupMode,
	type DuplicateMergeProposal,
} from '../fixers/duplicateMergeFixer';
import { getStringOptArg } from '../../../core/mcp/server/handlerHelpers';
import type { PathGuard } from '../../../core/mcp/server/pathGuard';
import { assertProToolAccess } from '../../../core/mcp/server/proToolGuard';
import type { ToolArguments, ToolHandlerContext, ToolResult } from '../../../core/mcp/server/toolTypes';
import { getValidatedPathAndFile } from '../../../core/mcp/server/handlers/utils/writeHandlerUtils';
import { requestHealthHealingApproval } from './healthApprovalModal';
import {
	getActiveProjectExcludedPaths,
	MAX_MERGE_PREVIEW_CHARS,
	resolveLatestBatchHistoryId,
	storeProposal,
	summarizeDiffLines,
	takeProposal,
	validateWritablePaths,
} from './healthHealingShared';

/**
 * 두 중복 노트를 프론트매터 병합 + LLM 본문 통합하고 백링크(.md/.canvas) 이전 및 아카이브/휴지통 정리를
 * 3단계 원자적 트랜잭션으로 실행합니다 (2단계 preview -> apply + 모달 승인).
 */
export const mergeDuplicateNotesHandler = async (
	args: ToolArguments,
	ctx: ToolHandlerContext,
	pathGuard: PathGuard,
): Promise<ToolResult> => {
	const blocked = assertProToolAccess('vault-health', 'merge_duplicate_notes');
	if (blocked) return blocked;

	const mode = (getStringOptArg(args, 'mode') ?? 'preview').trim();
	if (mode !== 'preview' && mode !== 'apply') {
		return {
			isError: true,
			content: [{ type: 'text', text: 'Invalid "mode". Expected "preview" or "apply".' }],
		};
	}

	if (mode === 'apply') {
		const proposalId = (getStringOptArg(args, 'proposalId') ?? '').trim();
		if (!proposalId) {
			return {
				isError: true,
				content: [{ type: 'text', text: '"proposalId" is required when mode is "apply".' }],
			};
		}

		const { entry, errorText } = takeProposal(proposalId, 'duplicate_merge');
		if (errorText || !entry) {
			return {
				isError: true,
				content: [{ type: 'text', text: errorText ?? 'Invalid proposalId.' }],
			};
		}

		const { proposal, excludedPaths, actionLabel } = entry;
		const pathsToCheck = [
			proposal.keepPath,
			proposal.archivePath,
			...proposal.backlinkPaths,
		];
		if ((proposal.cleanupMode ?? 'archive') === 'archive') {
			pathsToCheck.push(normalizePath(`${proposal.archiveFolder}/merge-probe.md`));
		}
		const pathErr = validateWritablePaths(pathsToCheck, ctx, pathGuard);
		if (pathErr) {
			return { isError: true, content: [{ type: 'text', text: pathErr }] };
		}

		const warnings: string[] = [];
		const isTrash = proposal.cleanupMode === 'trash';
		if (isTrash) {
			warnings.push(`Absorbed note "${proposal.archivePath}" will be moved to Trash.`);
		}
		const subpathWarnings = (proposal.affectedBacklinks ?? [])
			.filter((b) => b.lostSubpaths.length > 0)
			.map((b) => `${b.path}: missing heading/block target(s) ${b.lostSubpaths.join(', ')}`);
		warnings.push(...subpathWarnings);

		const affectedPaths = [proposal.keepPath, proposal.archivePath, ...proposal.backlinkPaths];
		const approved = await requestHealthHealingApproval(
			ctx.plugin.app,
			{
				title: 'Merge Duplicate Notes',
				description: `Merge "${proposal.archivePath}" into "${proposal.keepPath}" (${proposal.backlinkPaths.length} backlink file(s) redirected, cleanup=${proposal.cleanupMode ?? 'archive'}).`,
				affectedPaths,
				warnings,
				destructive: isTrash,
			},
			{ signal: ctx.signal },
		);
		if (!approved) {
			return {
				isError: true,
				content: [
					{
						type: 'text',
						text: 'User rejected the duplicate merge transaction. DO NOT retry automatically.',
					},
				],
			};
		}

		const postBlocked = assertProToolAccess('vault-health', 'merge_duplicate_notes');
		if (postBlocked) return postBlocked;

		try {
			const result = await applyDuplicateMerge(ctx.plugin.app, proposal, {
				excludedPaths,
				actionLabel,
			});
			const historyId = resolveLatestBatchHistoryId(result.snapshots.length);
			return {
				content: [
					{
						type: 'text',
						text: JSON.stringify(
							{
								mode: 'apply',
								applied: true,
								keepPath: result.keepPath,
								movedToPath: result.movedToPath,
								trashed: result.trashed,
								migratedBacklinks: result.migratedBacklinks,
								preservedBacklinks: result.preservedBacklinks ?? 0,
								skippedStaleBacklinks: result.skippedStaleBacklinks,
								historyId,
							},
							null,
							2,
						),
					},
				],
			};
		} catch (err: unknown) {
			const normalized = normalizeError(err, 'Failed to execute duplicate merge');
			debugLogger.logError('health', normalized);
			return {
				isError: true,
				content: [{ type: 'text', text: normalized.message }],
			};
		}
	}

	// mode === 'preview'
	const keepCheck = getValidatedPathAndFile(args, ctx, pathGuard, 'keepPath', true, true);
	if (keepCheck.errorResult || !keepCheck.file) {
		return keepCheck.errorResult ?? { isError: true, content: [{ type: 'text', text: 'Invalid keepPath.' }] };
	}
	const archiveCheck = getValidatedPathAndFile(args, ctx, pathGuard, 'archivePath', true, true);
	if (archiveCheck.errorResult || !archiveCheck.file) {
		return archiveCheck.errorResult ?? { isError: true, content: [{ type: 'text', text: 'Invalid archivePath.' }] };
	}

	const keepFile = keepCheck.file;
	const archiveFile = archiveCheck.file;
	if (keepFile.path === archiveFile.path) {
		return {
			isError: true,
			content: [{ type: 'text', text: '"keepPath" and "archivePath" must refer to different notes.' }],
		};
	}

	const rawCleanupMode = (getStringOptArg(args, 'cleanupMode') ?? 'archive').trim();
	if (rawCleanupMode !== 'archive' && rawCleanupMode !== 'trash') {
		return {
			isError: true,
			content: [{ type: 'text', text: 'Invalid "cleanupMode". Expected "archive" or "trash".' }],
		};
	}
	const cleanupMode: DuplicateCleanupMode = rawCleanupMode;

	const rawArchiveFolder = getStringOptArg(args, 'archiveFolder')?.trim() || DEFAULT_DUPLICATE_ARCHIVE_FOLDER;
	const archiveFolder = sanitizeFilePath(rawArchiveFolder, false, ctx.plugin.app);
	if (cleanupMode === 'archive') {
		if (!archiveFolder) {
			return {
				isError: true,
				content: [{ type: 'text', text: `Invalid archiveFolder: ${rawArchiveFolder}` }],
			};
		}
		const folderErr = validateWritablePaths(
			[normalizePath(`${archiveFolder}/merge-probe.md`)],
			ctx,
			pathGuard,
		);
		if (folderErr) {
			return { isError: true, content: [{ type: 'text', text: folderErr }] };
		}
	}

	const preserveContextAlias = args.preserveContextAlias === true;
	const pair: DuplicateNotePair = {
		id: `mcp-dup-${Date.now()}`,
		pathA: keepFile.path,
		pathB: archiveFile.path,
		basenameA: keepFile.basename,
		basenameB: archiveFile.basename,
		similarity: 1,
		sizeA: keepFile.stat?.size ?? 0,
		sizeB: archiveFile.stat?.size ?? 0,
		mtimeA: keepFile.stat?.mtime ?? 0,
		mtimeB: archiveFile.stat?.mtime ?? 0,
	};

	let proposal: DuplicateMergeProposal;
	try {
		proposal = await proposeDuplicateMerge(ctx.plugin.app, ctx.plugin, pair, {
			keepSide: 'A',
			archiveFolder,
			cleanupMode,
			preserveContextAlias,
			signal: ctx.signal,
		});
	} catch (err: unknown) {
		const normalized = normalizeError(err, 'Failed to propose duplicate merge');
		debugLogger.logError('health', normalized);
		return {
			isError: true,
			content: [{ type: 'text', text: normalized.message }],
		};
	}

	// 백링크 이전 대상 중 하나라도 보호 경로/제외 경로이면 트랜잭션 차단
	const backlinkErr = validateWritablePaths(proposal.backlinkPaths, ctx, pathGuard);
	if (backlinkErr) {
		return {
			isError: true,
			content: [
				{
					type: 'text',
					text: `Cannot merge: an affected backlink file is protected or excluded (${backlinkErr}).`,
				},
			],
		};
	}

	const excludedPaths = getActiveProjectExcludedPaths(ctx.plugin);
	const actionLabel = `Merge duplicate "${proposal.archivePath}" → "${proposal.keepPath}"`;
	const proposalId = storeProposal({
		kind: 'duplicate_merge',
		createdAt: Date.now(),
		proposal,
		excludedPaths,
		actionLabel,
	});

	const diffSummary = summarizeDiffLines(proposal.diffLines);
	const mergedContentPreview =
		proposal.mergedContent.length > MAX_MERGE_PREVIEW_CHARS
			? `${proposal.mergedContent.slice(0, MAX_MERGE_PREVIEW_CHARS)}\n... (truncated)`
			: proposal.mergedContent;

	return {
		content: [
			{
				type: 'text',
				text: JSON.stringify(
					{
						mode: 'preview',
						proposalId,
						keepPath: proposal.keepPath,
						archivePath: proposal.archivePath,
						cleanupMode: proposal.cleanupMode ?? cleanupMode,
						archiveFolder: proposal.archiveFolder,
						mergedAliasesAdded: proposal.mergedAliasesAdded ?? [],
						backlinkCount: proposal.backlinkPaths.length,
						affectedBacklinks: proposal.affectedBacklinks ?? [],
						tokensUsed: proposal.tokensUsed,
						diffSummary,
						mergedContentPreview,
						note: 'Call merge_duplicate_notes with mode="apply" and this proposalId to request user approval and execute the atomic merge.',
					},
					null,
					2,
				),
			},
		],
	};
};

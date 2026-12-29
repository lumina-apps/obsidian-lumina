/**
 * fixBrokenLinksHandler.ts
 *
 * 깨진 위키링크 목록을 지정한 대상 노트로 원자적 일괄 치환하는 Pro MCP 핸들러.
 */

import { TFile } from 'obsidian';
import { debugLogger } from '../../../shared/debugLogger';
import { normalizeError } from '../../../shared/utils/errorUtils';
import { sanitizeFilePath } from '../../../shared/utils/fileUtils';
import {
	HealthPreviewStaleError,
	applyBrokenLinkFixes,
	previewBrokenLinkFixes,
	type BrokenLinkFixMapping,
} from '../fixers/brokenLinkFixer';
import { getStringOptArg } from '../../../core/mcp/server/handlerHelpers';
import type { PathGuard } from '../../../core/mcp/server/pathGuard';
import { assertProToolAccess } from '../../../core/mcp/server/proToolGuard';
import type { ToolArguments, ToolHandlerContext, ToolResult } from '../../../core/mcp/server/toolTypes';
import { requestHealthHealingApproval } from './healthApprovalModal';
import {
	ensureHealthReportLoaded,
	MAX_PREVIEW_FILES,
	resolveLatestBatchHistoryId,
	storeProposal,
	summarizeDiffLines,
	takeProposal,
	validateWritablePaths,
} from './healthHealingShared';

function resolveExistingVaultFile(
	rawPath: string,
	ctx: ToolHandlerContext,
): { path: string; file?: TFile } {
	const exactSanitized = sanitizeFilePath(rawPath, false, ctx.plugin.app);
	if (exactSanitized) {
		const exactFile = ctx.plugin.app.vault.getAbstractFileByPath(exactSanitized);
		if (exactFile instanceof TFile) {
			return { path: exactFile.path, file: exactFile };
		}
	}
	const mdSanitized = sanitizeFilePath(rawPath, true, ctx.plugin.app);
	if (mdSanitized) {
		const mdFile = ctx.plugin.app.vault.getAbstractFileByPath(mdSanitized);
		if (mdFile instanceof TFile) {
			return { path: mdFile.path, file: mdFile };
		}
		return { path: mdSanitized };
	}
	return { path: exactSanitized };
}

/**
 * 깨진 위키링크 목록을 지정한 대상 노트로 원자적 일괄 치환합니다 (2단계 preview -> apply + 모달 승인).
 */
export const fixBrokenLinksHandler = async (
	args: ToolArguments,
	ctx: ToolHandlerContext,
	pathGuard: PathGuard,
): Promise<ToolResult> => {
	const blocked = assertProToolAccess('vault-health', 'fix_broken_links');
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

		const { entry, errorText } = takeProposal(proposalId, 'broken_links');
		if (errorText || !entry) {
			return {
				isError: true,
				content: [{ type: 'text', text: errorText ?? 'Invalid proposalId.' }],
			};
		}

		const pathErr = validateWritablePaths(
			entry.previews.map((p) => p.path),
			ctx,
			pathGuard,
		);
		if (pathErr) {
			return { isError: true, content: [{ type: 'text', text: pathErr }] };
		}

		const approved = await requestHealthHealingApproval(
			ctx.plugin.app,
			{
				title: 'Fix Broken Wikilinks',
				description: `Rewrite broken wikilinks across ${entry.previews.length} note(s).`,
				affectedPaths: entry.previews.map((p) => p.path),
			},
			{ signal: ctx.signal },
		);
		if (!approved) {
			return {
				isError: true,
				content: [
					{
						type: 'text',
						text: 'User rejected the broken link fixes. DO NOT retry automatically.',
					},
				],
			};
		}

		const postBlocked = assertProToolAccess('vault-health', 'fix_broken_links');
		if (postBlocked) return postBlocked;

		try {
			const { modifiedCount, snapshots } = await applyBrokenLinkFixes(
				ctx.plugin.app,
				entry.previews,
				entry.actionLabel,
			);
			const historyId = resolveLatestBatchHistoryId(snapshots.length);
			return {
				content: [
					{
						type: 'text',
						text: JSON.stringify(
							{
								mode: 'apply',
								applied: true,
								modifiedCount,
								historyId,
								modifiedPaths: snapshots.map((s) => s.path),
							},
							null,
							2,
						),
					},
				],
			};
		} catch (err: unknown) {
			if (err instanceof HealthPreviewStaleError) {
				return {
					isError: true,
					content: [
						{
							type: 'text',
							text: `Source notes were modified after preview (${err.stalePaths.join(', ')}). Run mode="preview" again to regenerate a fresh proposal.`,
						},
					],
				};
			}
			const normalized = normalizeError(err, 'Failed to apply broken link fixes');
			debugLogger.logError('health', normalized);
			return {
				isError: true,
				content: [{ type: 'text', text: normalized.message }],
			};
		}
	}

	// mode === 'preview'
	const rawFixes = args.fixes;
	if (!Array.isArray(rawFixes) || rawFixes.length === 0) {
		return {
			isError: true,
			content: [{ type: 'text', text: '"fixes" must be a non-empty array of link fix mappings.' }],
		};
	}
	if (rawFixes.length > 30) {
		return {
			isError: true,
			content: [{ type: 'text', text: 'At most 30 broken link fixes can be batched per request.' }],
		};
	}

	const needsReport = rawFixes.some(
		(item) =>
			item &&
			typeof item === 'object' &&
			(!Array.isArray((item as { sourcePaths?: unknown }).sourcePaths) ||
				((item as { sourcePaths?: unknown[] }).sourcePaths?.length ?? 0) === 0),
	);
	const report = needsReport ? await ensureHealthReportLoaded(ctx.plugin) : null;
	const reportByTarget = new Map<string, string[]>();
	if (report) {
		for (const issue of report.brokenLinks) {
			reportByTarget.set(issue.targetLink, issue.sourcePaths);
		}
	}

	const normalizedFixes: BrokenLinkFixMapping[] = [];
	for (const rawItem of rawFixes) {
		if (!rawItem || typeof rawItem !== 'object') {
			return { isError: true, content: [{ type: 'text', text: 'Each item in "fixes" must be an object.' }] };
		}
		const item = rawItem as {
			targetLink?: unknown;
			replacementPath?: unknown;
			sourcePaths?: unknown;
		};
		const targetLink = typeof item.targetLink === 'string' ? item.targetLink.trim() : '';
		const rawReplacement = typeof item.replacementPath === 'string' ? item.replacementPath.trim() : '';
		if (!targetLink || !rawReplacement) {
			return {
				isError: true,
				content: [{ type: 'text', text: 'Each fix requires non-empty "targetLink" and "replacementPath".' }],
			};
		}

		const repResolved = resolveExistingVaultFile(rawReplacement, ctx);
		if (!repResolved.path) {
			return {
				isError: true,
				content: [{ type: 'text', text: `Invalid replacementPath: ${rawReplacement}` }],
			};
		}
		const repErr = validateWritablePaths([repResolved.path], ctx, pathGuard);
		if (repErr) {
			return { isError: true, content: [{ type: 'text', text: repErr }] };
		}
		if (!repResolved.file) {
			return {
				isError: true,
				content: [{ type: 'text', text: `Replacement file not found in vault: ${repResolved.path}` }],
			};
		}

		let rawSourceList: string[];
		if (Array.isArray(item.sourcePaths) && item.sourcePaths.length > 0) {
			rawSourceList = item.sourcePaths
				.filter((p): p is string => typeof p === 'string')
				.map((p) => p.trim())
				.filter(Boolean);
		} else {
			rawSourceList = reportByTarget.get(targetLink) ?? [];
		}

		if (rawSourceList.length === 0) {
			return {
				isError: true,
				content: [
					{
						type: 'text',
						text: `No sourcePaths provided or cached in health report for broken link "${targetLink}".`,
					},
				],
			};
		}

		const validatedSources: string[] = [];
		for (const rawSrc of Array.from(new Set(rawSourceList))) {
			const cleanSrc = sanitizeFilePath(rawSrc, true, ctx.plugin.app);
			if (!cleanSrc) {
				return { isError: true, content: [{ type: 'text', text: `Invalid sourcePath: ${rawSrc}` }] };
			}
			const srcErr = validateWritablePaths([cleanSrc], ctx, pathGuard);
			if (srcErr) {
				return { isError: true, content: [{ type: 'text', text: srcErr }] };
			}
			const srcFile = ctx.plugin.app.vault.getAbstractFileByPath(cleanSrc);
			if (!(srcFile instanceof TFile)) {
				return { isError: true, content: [{ type: 'text', text: `Source note not found: ${cleanSrc}` }] };
			}
			validatedSources.push(srcFile.path);
		}

		normalizedFixes.push({
			targetLink,
			sourcePaths: validatedSources,
			replacementPath: repResolved.file.path,
		});
	}

	const previews = await previewBrokenLinkFixes(ctx.plugin.app, normalizedFixes);
	if (previews.length === 0) {
		return {
			content: [
				{
					type: 'text',
					text: JSON.stringify(
						{
							mode: 'preview',
							changedFileCount: 0,
							message: 'No broken wikilink occurrences matched in the specified source notes.',
						},
						null,
						2,
					),
				},
			],
		};
	}

	const actionLabel = `Fix ${normalizedFixes.length} broken link(s)`;
	const proposalId = storeProposal({
		kind: 'broken_links',
		createdAt: Date.now(),
		previews,
		actionLabel,
	});

	return {
		content: [
			{
				type: 'text',
				text: JSON.stringify(
					{
						mode: 'preview',
						proposalId,
						changedFileCount: previews.length,
						hasMoreFiles: previews.length > MAX_PREVIEW_FILES,
						files: previews.slice(0, MAX_PREVIEW_FILES).map((p) => ({
							path: p.path,
							replacedTargets: p.replacedTargets,
							...summarizeDiffLines(p.diffLines),
						})),
						note: 'Call fix_broken_links with mode="apply" and this proposalId to request user approval and apply.',
					},
					null,
					2,
				),
			},
		],
	};
};

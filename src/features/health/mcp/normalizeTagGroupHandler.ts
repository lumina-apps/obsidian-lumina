/**
 * normalizeTagGroupHandler.ts
 *
 * 파편화된 태그 변형들을 대표 태그로 원자적 일괄 정규화하는 Pro MCP 핸들러.
 */

import { TFile } from 'obsidian';
import { debugLogger } from '../../../shared/debugLogger';
import type { TagFragmentGroup } from '../../../shared/types/health.types';
import { normalizeError } from '../../../shared/utils/errorUtils';
import { sanitizeFilePath } from '../../../shared/utils/fileUtils';
import { HealthPreviewStaleError } from '../fixers/brokenLinkFixer';
import {
	applyTagNormalization,
	previewTagNormalization,
} from '../fixers/tagNormalizerFixer';
import { getStringOptArg } from '../../../core/mcp/server/handlerHelpers';
import type { PathGuard } from '../../../core/mcp/server/pathGuard';
import { assertProToolAccess } from '../../../core/mcp/server/proToolGuard';
import type { ToolArguments, ToolHandlerContext, ToolResult } from '../../../core/mcp/server/toolTypes';
import { isProtectedWritePath } from '../../../core/mcp/server/handlers/utils/writeHandlerUtils';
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

/**
 * 파편화된 태그 변형들을 대표 태그로 원자적 일괄 정규화합니다 (2단계 preview -> apply + 모달 승인).
 */
export const normalizeTagGroupHandler = async (
	args: ToolArguments,
	ctx: ToolHandlerContext,
	pathGuard: PathGuard,
): Promise<ToolResult> => {
	const blocked = assertProToolAccess('vault-health', 'normalize_tag_group');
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

		const { entry, errorText } = takeProposal(proposalId, 'tag_normalization');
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
				title: 'Normalize Tag Group',
				description: `Normalize ${entry.variantTags.join(', ')} → #${entry.targetTag} across ${entry.previews.length} note(s).`,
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
						text: 'User rejected the tag normalization changes. DO NOT retry automatically.',
					},
				],
			};
		}

		// 모달 대기 도중 라이선스 만료/해제 시 즉시 차단 (3중 방어)
		const postBlocked = assertProToolAccess('vault-health', 'normalize_tag_group');
		if (postBlocked) return postBlocked;

		try {
			const { modifiedCount, snapshots } = await applyTagNormalization(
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
								targetTag: entry.targetTag,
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
							text: `Files were modified after preview (${err.stalePaths.join(', ')}). Run mode="preview" again to regenerate a fresh proposal.`,
						},
					],
				};
			}
			const normalized = normalizeError(err, 'Failed to apply tag normalization');
			debugLogger.logError('health', normalized);
			return {
				isError: true,
				content: [{ type: 'text', text: normalized.message }],
			};
		}
	}

	// mode === 'preview'
	const canonicalKey = getStringOptArg(args, 'canonicalKey')?.trim();
	const explicitTargetTag = getStringOptArg(args, 'targetTag')?.trim();
	let group: TagFragmentGroup;
	let targetTag: string;

	if (canonicalKey) {
		const report = await ensureHealthReportLoaded(ctx.plugin);
		if (!report) {
			return {
				isError: true,
				content: [
					{
						type: 'text',
						text: 'No cached vault health report found. Call get_vault_health_summary first or pass explicit variantTags, targetTag, and paths.',
					},
				],
			};
		}
		const found = report.tagFragments.find(
			(g) => g.canonicalKey.toLowerCase() === canonicalKey.toLowerCase(),
		);
		if (!found) {
			return {
				isError: true,
				content: [{ type: 'text', text: `Tag fragment group not found for canonicalKey: ${canonicalKey}` }],
			};
		}

		const allowedFiles = found.affectedFiles.filter(
			(p) => !isProtectedWritePath(p, ctx.plugin.app) && pathGuard.isAgentPathAllowed(p, ctx.plugin),
		);
		if (allowedFiles.length === 0) {
			return {
				isError: true,
				content: [{ type: 'text', text: `No accessible files remain in tag group "${canonicalKey}".` }],
			};
		}

		targetTag = (explicitTargetTag || found.recommendedTag).replace(/^#+/, '').trim();
		group = {
			...found,
			affectedFiles: allowedFiles,
		};
	} else {
		const rawVariants = args.variantTags;
		const rawPaths = args.paths;
		if (!Array.isArray(rawVariants) || !explicitTargetTag || !Array.isArray(rawPaths)) {
			return {
				isError: true,
				content: [
					{
						type: 'text',
						text: 'Provide either "canonicalKey" OR explicit "variantTags", "targetTag", and "paths".',
					},
				],
			};
		}

		const variantTags = Array.from(
			new Set(
				rawVariants
					.filter((v): v is string => typeof v === 'string')
					.map((v) => v.trim())
					.filter(Boolean),
			),
		);
		targetTag = explicitTargetTag.replace(/^#+/, '').trim();
		if (variantTags.length === 0 || !targetTag) {
			return {
				isError: true,
				content: [{ type: 'text', text: '"variantTags" and "targetTag" must be non-empty.' }],
			};
		}

		const uniqueRawPaths = Array.from(
			new Set(
				rawPaths
					.filter((p): p is string => typeof p === 'string')
					.map((p) => p.trim())
					.filter(Boolean),
			),
		);
		if (uniqueRawPaths.length === 0 || uniqueRawPaths.length > 200) {
			return {
				isError: true,
				content: [{ type: 'text', text: '"paths" must contain between 1 and 200 note paths.' }],
			};
		}

		const validatedPaths: string[] = [];
		for (const rawPath of uniqueRawPaths) {
			const clean = sanitizeFilePath(rawPath, true, ctx.plugin.app);
			if (!clean) {
				return { isError: true, content: [{ type: 'text', text: `Invalid file path: ${rawPath}` }] };
			}
			const pathErr = validateWritablePaths([clean], ctx, pathGuard);
			if (pathErr) {
				return { isError: true, content: [{ type: 'text', text: pathErr }] };
			}
			const file = ctx.plugin.app.vault.getAbstractFileByPath(clean);
			if (!(file instanceof TFile)) {
				return { isError: true, content: [{ type: 'text', text: `File not found: ${clean}` }] };
			}
			validatedPaths.push(file.path);
		}

		group = {
			canonicalKey: targetTag.toLowerCase(),
			variants: variantTags.map((tag) => ({ tag, count: validatedPaths.length, files: validatedPaths })),
			recommendedTag: targetTag,
			totalOccurrences: validatedPaths.length,
			affectedFiles: validatedPaths,
		};
	}

	if (!targetTag) {
		return {
			isError: true,
			content: [{ type: 'text', text: 'Invalid targetTag.' }],
		};
	}

	const previews = await previewTagNormalization(ctx.plugin.app, group, targetTag);
	if (previews.length === 0) {
		return {
			content: [
				{
					type: 'text',
					text: JSON.stringify(
						{
							mode: 'preview',
							changedFileCount: 0,
							targetTag,
							message: 'No matching tag occurrences needed normalization.',
						},
						null,
						2,
					),
				},
			],
		};
	}

	const variantTags = group.variants.map((v) => v.tag);
	const actionLabel = `Normalize tags (${variantTags.join(', ')} → #${targetTag})`;
	const proposalId = storeProposal({
		kind: 'tag_normalization',
		createdAt: Date.now(),
		targetTag,
		variantTags,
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
						targetTag,
						variantTags,
						changedFileCount: previews.length,
						hasMoreFiles: previews.length > MAX_PREVIEW_FILES,
						files: previews.slice(0, MAX_PREVIEW_FILES).map((p) => ({
							path: p.path,
							...summarizeDiffLines(p.diffLines),
						})),
						note: 'Call normalize_tag_group with mode="apply" and this proposalId to request user approval and apply.',
					},
					null,
					2,
				),
			},
		],
	};
};

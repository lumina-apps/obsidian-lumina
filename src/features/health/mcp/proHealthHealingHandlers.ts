import { TFile, normalizePath } from 'obsidian';
import { getBatchState } from '../../../core/store/batchStore';
import { getHealthState } from '../../../core/store/healthStore';
import { debugLogger } from '../../../shared/debugLogger';
import type { BatchDiffLine } from '../../../shared/types/batch.types';
import type { DuplicateNotePair, TagFragmentGroup } from '../../../shared/types/health.types';
import { normalizeError } from '../../../shared/utils/errorUtils';
import { sanitizeFilePath } from '../../../shared/utils/fileUtils';
import {
	HealthPreviewStaleError,
	applyBrokenLinkFixes,
	previewBrokenLinkFixes,
	type BrokenLinkFilePreview,
	type BrokenLinkFixMapping,
} from '../fixers/brokenLinkFixer';
import {
	DEFAULT_DUPLICATE_ARCHIVE_FOLDER,
	applyDuplicateMerge,
	proposeDuplicateMerge,
	type DuplicateCleanupMode,
	type DuplicateMergeProposal,
} from '../fixers/duplicateMergeFixer';
import {
	applyTagNormalization,
	previewTagNormalization,
	type TagNormalizationFilePreview,
} from '../fixers/tagNormalizerFixer';
import {
	hydrateHealthReportFromDisk,
	resolveHealthCacheProjectId,
} from '../healthReportPersistence';
import { getStringOptArg } from '../../../core/mcp/server/handlerHelpers';
import type { PathGuard } from '../../../core/mcp/server/pathGuard';
import { assertProToolAccess } from '../../../core/mcp/server/proToolGuard';
import type { ToolArguments, ToolHandlerContext, ToolResult } from '../../../core/mcp/server/toolTypes';
import {
	getValidatedPathAndFile,
	isProtectedWritePath,
} from '../../../core/mcp/server/handlers/utils/writeHandlerUtils';
import { requestHealthHealingApproval } from './healthApprovalModal';

const MAX_PROPOSALS = 20;
const PROPOSAL_TTL_MS = 10 * 60 * 1000;
const MAX_PREVIEW_FILES = 30;
const MAX_DIFF_SAMPLE_LINES = 12;
const MAX_MERGE_PREVIEW_CHARS = 4000;

type CachedHealthProposal =
	| {
			kind: 'tag_normalization';
			createdAt: number;
			targetTag: string;
			variantTags: string[];
			previews: TagNormalizationFilePreview[];
			actionLabel: string;
	  }
	| {
			kind: 'broken_links';
			createdAt: number;
			previews: BrokenLinkFilePreview[];
			actionLabel: string;
	  }
	| {
			kind: 'duplicate_merge';
			createdAt: number;
			proposal: DuplicateMergeProposal;
			excludedPaths: string[];
			actionLabel: string;
	  };

const proposalCache = new Map<string, CachedHealthProposal>();

/**
 * 테스트 격리 및 언로드 시 건강검진 치유 제안 캐시를 초기화합니다.
 */
export function resetHealthProposalCache(): void {
	proposalCache.clear();
}

function pruneExpiredProposals(now: number): void {
	for (const [id, entry] of proposalCache.entries()) {
		if (now - entry.createdAt >= PROPOSAL_TTL_MS) {
			proposalCache.delete(id);
		}
	}
}

function storeProposal(entry: CachedHealthProposal): string {
	const now = Date.now();
	pruneExpiredProposals(now);
	while (proposalCache.size >= MAX_PROPOSALS) {
		const oldestKey = proposalCache.keys().next().value;
		if (oldestKey === undefined) break;
		proposalCache.delete(oldestKey);
	}
	const proposalId = crypto.randomUUID();
	proposalCache.set(proposalId, entry);
	return proposalId;
}

function takeProposal<K extends CachedHealthProposal['kind']>(
	proposalId: string,
	expectedKind: K,
): { entry?: Extract<CachedHealthProposal, { kind: K }>; errorText?: string } {
	const now = Date.now();
	pruneExpiredProposals(now);
	const raw = proposalCache.get(proposalId);
	if (!raw) {
		return {
			errorText: `Proposal "${proposalId}" was not found or has expired. Run mode="preview" first to generate a fresh proposalId.`,
		};
	}
	if (raw.kind !== expectedKind) {
		return {
			errorText: `Proposal "${proposalId}" belongs to "${raw.kind}" and cannot be applied by this tool.`,
		};
	}
	proposalCache.delete(proposalId);
	return { entry: raw as Extract<CachedHealthProposal, { kind: K }> };
}

function summarizeDiffLines(diffLines: readonly BatchDiffLine[]): {
	addedLines: number;
	removedLines: number;
	sampleDiff: string[];
} {
	let addedLines = 0;
	let removedLines = 0;
	const sampleDiff: string[] = [];

	for (const line of diffLines) {
		if (line.type === 'added') {
			addedLines++;
			if (sampleDiff.length < MAX_DIFF_SAMPLE_LINES) {
				sampleDiff.push(`+ ${line.text}`);
			}
		} else if (line.type === 'removed') {
			removedLines++;
			if (sampleDiff.length < MAX_DIFF_SAMPLE_LINES) {
				sampleDiff.push(`- ${line.text}`);
			}
		}
	}

	return { addedLines, removedLines, sampleDiff };
}

function getActiveProjectExcludedPaths(plugin: ToolHandlerContext['plugin']): string[] {
	const activeId = plugin.settings?.projects?.activeProjectId;
	const proj = plugin.settings?.projects?.list?.find((p) => p.id === activeId);
	return proj?.ragExcludedPaths ? [...proj.ragExcludedPaths] : [];
}

async function ensureHealthReportLoaded(plugin: ToolHandlerContext['plugin']) {
	const projectId = resolveHealthCacheProjectId(plugin);
	const state = getHealthState();
	if (state.report && (state.reportProjectId === null || state.reportProjectId === projectId)) {
		return state.report;
	}
	await hydrateHealthReportFromDisk(plugin);
	const after = getHealthState();
	if (after.report && (after.reportProjectId === null || after.reportProjectId === projectId)) {
		return after.report;
	}
	return null;
}

function validateWritablePaths(
	paths: readonly string[],
	ctx: ToolHandlerContext,
	pathGuard: PathGuard,
): string | null {
	for (const p of paths) {
		if (isProtectedWritePath(p, ctx.plugin.app)) {
			return `Writing to hidden or configuration paths is not allowed: ${p}`;
		}
		if (!pathGuard.isAgentPathAllowed(p, ctx.plugin)) {
			return `Access to path is restricted by agent/RAG exclusion settings: ${p}`;
		}
	}
	return null;
}

function resolveLatestBatchHistoryId(snapshotCount: number): string | null {
	if (snapshotCount <= 0) return null;
	return getBatchState().history[0]?.id ?? null;
}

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

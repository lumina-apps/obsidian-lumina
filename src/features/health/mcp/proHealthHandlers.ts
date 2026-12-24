import { normalizePath } from 'obsidian';
import {
	beginHealthScan,
	finishHealthScan,
	getHealthState,
	setHealthError,
	setHealthReport,
	updateHealthScanProgress,
} from '../../../core/store/healthStore';
import { debugLogger } from '../../../shared/debugLogger';
import type {
	BrokenLinkCandidate,
	BrokenLinkIssue,
	DuplicateNotePair,
	HealthScanReport,
	MissingFrontmatterItem,
	StaleTaskFileItem,
	TagFragmentGroup,
} from '../../../shared/types/health.types';
import type { OrphanNoteItem } from '../../../shared/types/orphan.types';
import { normalizeError } from '../../../shared/utils/errorUtils';
import { findRagCandidatesForBrokenLinksBatch } from '../fixers/brokenLinkFixer';
import {
	computeHealthSettingsSignature,
	hydrateHealthReportFromDisk,
	resolveHealthCacheProjectId,
	saveHealthReportCache,
} from '../healthReportPersistence';
import { recommendLinksForOrphan } from '../orphans/orphanRecommender';
import { isMetadataCacheReady, runVaultHealthScan } from '../scanners/healthScanner';
import { getNumberArg, getStringOptArg } from '../../../core/mcp/server/handlerHelpers';
import type { PathGuard } from '../../../core/mcp/server/pathGuard';
import { assertProToolAccess } from '../../../core/mcp/server/proToolGuard';
import type { ToolArguments, ToolHandlerContext, ToolResult } from '../../../core/mcp/server/toolTypes';
import { getValidatedPathAndFile } from '../../../core/mcp/server/handlers/utils/writeHandlerUtils';

type HealthIssueCategory =
	| 'broken_links'
	| 'duplicates'
	| 'orphans'
	| 'tag_fragments'
	| 'missing_frontmatter'
	| 'stale_tasks';

const VALID_HEALTH_CATEGORIES: ReadonlySet<HealthIssueCategory> = new Set([
	'broken_links',
	'duplicates',
	'orphans',
	'tag_fragments',
	'missing_frontmatter',
	'stale_tasks',
]);

function getActiveProjectExcludedPaths(plugin: ToolHandlerContext['plugin']): string[] {
	const activeId = plugin.settings?.projects?.activeProjectId;
	const proj = plugin.settings?.projects?.list?.find((p) => p.id === activeId);
	return proj?.ragExcludedPaths ? [...proj.ragExcludedPaths] : [];
}

function getCachedProjectReport(plugin: ToolHandlerContext['plugin']): HealthScanReport | null {
	const projectId = resolveHealthCacheProjectId(plugin);
	const state = getHealthState();
	if (!state.report) return null;
	if (state.reportProjectId !== null && state.reportProjectId !== projectId) {
		return null;
	}
	return state.report;
}

async function ensureHealthReportLoaded(plugin: ToolHandlerContext['plugin']): Promise<HealthScanReport | null> {
	const existing = getCachedProjectReport(plugin);
	if (existing) return existing;
	await hydrateHealthReportFromDisk(plugin);
	return getCachedProjectReport(plugin);
}

function filterAllowedBrokenLinks(
	items: readonly BrokenLinkIssue[],
	ctx: ToolHandlerContext,
	pathGuard: PathGuard,
): BrokenLinkIssue[] {
	const result: BrokenLinkIssue[] = [];
	for (const item of items) {
		const allowedSources = item.sourcePaths.filter((p) => pathGuard.isAgentPathAllowed(p, ctx.plugin));
		if (allowedSources.length === 0) continue;
		const allowedCandidates = item.candidates.filter((c) => pathGuard.isAgentPathAllowed(c.path, ctx.plugin));
		result.push({
			targetLink: item.targetLink,
			sourcePaths: allowedSources,
			count: allowedSources.length,
			candidates: allowedCandidates,
		});
	}
	return result;
}

function filterAllowedDuplicates(
	items: readonly DuplicateNotePair[],
	ctx: ToolHandlerContext,
	pathGuard: PathGuard,
): DuplicateNotePair[] {
	return items.filter(
		(pair) =>
			pathGuard.isAgentPathAllowed(pair.pathA, ctx.plugin) &&
			pathGuard.isAgentPathAllowed(pair.pathB, ctx.plugin),
	);
}

function filterAllowedOrphans(
	items: readonly OrphanNoteItem[],
	ctx: ToolHandlerContext,
	pathGuard: PathGuard,
): OrphanNoteItem[] {
	return items.filter((item) => pathGuard.isAgentPathAllowed(item.path, ctx.plugin));
}

function filterAllowedTagFragments(
	items: readonly TagFragmentGroup[],
	ctx: ToolHandlerContext,
	pathGuard: PathGuard,
): TagFragmentGroup[] {
	const result: TagFragmentGroup[] = [];
	for (const group of items) {
		const affectedFiles = group.affectedFiles.filter((p) => pathGuard.isAgentPathAllowed(p, ctx.plugin));
		if (affectedFiles.length === 0) continue;
		const variants = group.variants
			.map((v) => {
				const files = v.files.filter((p) => pathGuard.isAgentPathAllowed(p, ctx.plugin));
				return { tag: v.tag, count: files.length, files };
			})
			.filter((v) => v.count > 0);
		if (variants.length === 0) continue;
		const totalOccurrences = variants.reduce((sum, v) => sum + v.count, 0);
		result.push({
			canonicalKey: group.canonicalKey,
			variants,
			recommendedTag: group.recommendedTag,
			totalOccurrences,
			affectedFiles,
		});
	}
	return result;
}

function filterAllowedMissingFrontmatter(
	items: readonly MissingFrontmatterItem[],
	ctx: ToolHandlerContext,
	pathGuard: PathGuard,
): MissingFrontmatterItem[] {
	return items.filter((item) => pathGuard.isAgentPathAllowed(item.path, ctx.plugin));
}

function filterAllowedStaleTasks(
	items: readonly StaleTaskFileItem[],
	ctx: ToolHandlerContext,
	pathGuard: PathGuard,
): StaleTaskFileItem[] {
	return items.filter((item) => pathGuard.isAgentPathAllowed(item.path, ctx.plugin));
}

function matchesSearch(haystackParts: ReadonlyArray<string | undefined>, searchLower: string): boolean {
	if (!searchLower) return true;
	return haystackParts.some((part) => (part ? part.toLowerCase().includes(searchLower) : false));
}

function matchesFolder(filePath: string, folderPrefix: string): boolean {
	if (!folderPrefix) return true;
	const norm = normalizePath(filePath).toLowerCase();
	return norm === folderPrefix || norm.startsWith(`${folderPrefix}/`);
}

function buildHealthSummaryPayload(
	report: HealthScanReport,
	ctx: ToolHandlerContext,
	pathGuard: PathGuard,
	rescanned: boolean,
): Record<string, unknown> {
	const duplicates = filterAllowedDuplicates(report.duplicates, ctx, pathGuard);
	const orphans = filterAllowedOrphans(report.orphans, ctx, pathGuard);
	const brokenLinks = filterAllowedBrokenLinks(report.brokenLinks, ctx, pathGuard);
	const tagFragments = filterAllowedTagFragments(report.tagFragments, ctx, pathGuard);
	const missingFrontmatter = filterAllowedMissingFrontmatter(report.missingFrontmatter, ctx, pathGuard);
	const staleTasks = filterAllowedStaleTasks(report.staleTasks, ctx, pathGuard);

	const orphanFolderCounts = new Map<string, number>();
	for (const item of orphans) {
		const folderKey = item.folder || '(root)';
		orphanFolderCounts.set(folderKey, (orphanFolderCounts.get(folderKey) ?? 0) + 1);
	}
	const topOrphanFolders = Array.from(orphanFolderCounts.entries())
		.sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
		.slice(0, 5)
		.map(([folder, count]) => ({ folder, count }));

	const missingKeyCounts = new Map<string, number>();
	for (const item of missingFrontmatter) {
		for (const key of item.missingKeys) {
			missingKeyCounts.set(key, (missingKeyCounts.get(key) ?? 0) + 1);
		}
	}
	const topMissingFrontmatterKeys = Array.from(missingKeyCounts.entries())
		.sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
		.slice(0, 5)
		.map(([key, count]) => ({ key, count }));

	return {
		rescanned,
		scannedAt: report.scannedAt,
		scannedAtIso: new Date(report.scannedAt).toISOString(),
		score: report.score,
		totalMarkdown: report.totalMarkdown,
		ragAvailable: report.ragAvailable,
		counts: {
			duplicates: duplicates.length,
			orphans: orphans.length,
			broken_links: brokenLinks.length,
			tag_fragments: tagFragments.length,
			missing_frontmatter: missingFrontmatter.length,
			stale_tasks: staleTasks.length,
		},
		breakdown: report.breakdown,
		topPatterns: {
			broken_links: [...brokenLinks]
				.sort((a, b) => b.count - a.count || a.targetLink.localeCompare(b.targetLink))
				.slice(0, 5)
				.map((b) => ({ targetLink: b.targetLink, referenceCount: b.count })),
			duplicates: [...duplicates]
				.sort((a, b) => b.similarity - a.similarity)
				.slice(0, 5)
				.map((d) => ({ pathA: d.pathA, pathB: d.pathB, similarity: d.similarity })),
			orphans: topOrphanFolders,
			tag_fragments: [...tagFragments]
				.sort((a, b) => b.totalOccurrences - a.totalOccurrences)
				.slice(0, 5)
				.map((g) => ({
					canonicalKey: g.canonicalKey,
					recommendedTag: g.recommendedTag,
					variants: g.variants.map((v) => `${v.tag} (${v.count})`),
					totalOccurrences: g.totalOccurrences,
				})),
			missing_frontmatter: topMissingFrontmatterKeys,
			stale_tasks: [...staleTasks]
				.sort((a, b) => b.ageDays - a.ageDays || b.pendingTaskCount - a.pendingTaskCount)
				.slice(0, 5)
				.map((s) => ({
					path: s.path,
					ageDays: s.ageDays,
					pendingTaskCount: s.pendingTaskCount,
					isInboxNote: s.isInboxNote,
				})),
		},
	};
}

/**
 * 볼트 건강검진 요약 점수와 6대 카테고리별 건수·상위 패턴을 반환합니다 (선택적 재스캔 지원).
 */
export const getVaultHealthSummaryHandler = async (
	args: ToolArguments,
	ctx: ToolHandlerContext,
	pathGuard: PathGuard,
): Promise<ToolResult> => {
	const blocked = assertProToolAccess('vault-health', 'get_vault_health_summary');
	if (blocked) return blocked;

	const rescan = args.rescan === true;
	let report = rescan ? null : await ensureHealthReportLoaded(ctx.plugin);
	let rescanned = false;

	if (!report || rescan) {
		if (getHealthState().isScanning) {
			return {
				isError: true,
				content: [{ type: 'text', text: 'A vault health scan is already in progress. Please try again shortly.' }],
			};
		}

		const projectId = resolveHealthCacheProjectId(ctx.plugin);
		const settingsSignature = computeHealthSettingsSignature(ctx.plugin);
		const metadataReadyAtStart = isMetadataCacheReady(ctx.plugin.app);
		const scanId = beginHealthScan({ phase: 'starting', percent: 0 });
		try {
			report = await runVaultHealthScan(ctx.plugin, {
				signal: ctx.signal,
				onProgress: (phase, percent) => {
					updateHealthScanProgress(scanId, { phase, percent });
				},
			});
			setHealthReport(report, projectId, settingsSignature);
			if (metadataReadyAtStart && isMetadataCacheReady(ctx.plugin.app)) {
				await saveHealthReportCache(
					ctx.plugin.app,
					report,
					getHealthState().brokenLinkRagCandidates,
					projectId,
					settingsSignature,
				);
			}
			rescanned = true;
		} catch (err: unknown) {
			const normalized = normalizeError(err, 'Vault health scan failed');
			setHealthError(normalized.message);
			debugLogger.logError('health', normalized);
			return {
				isError: true,
				content: [{ type: 'text', text: `Vault health scan failed: ${normalized.message}` }],
			};
		} finally {
			finishHealthScan(scanId);
		}
	}

	const payload = buildHealthSummaryPayload(report, ctx, pathGuard, rescanned);
	return {
		content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
	};
};

/**
 * 볼트 건강검진 이슈를 카테고리별로 필터링·정렬·페이지네이션 조회합니다.
 */
export const queryVaultHealthIssuesHandler = async (
	args: ToolArguments,
	ctx: ToolHandlerContext,
	pathGuard: PathGuard,
): Promise<ToolResult> => {
	const blocked = assertProToolAccess('vault-health', 'query_vault_health_issues');
	if (blocked) return blocked;

	const rawCategory = getStringOptArg(args, 'category')?.trim() ?? '';
	if (!VALID_HEALTH_CATEGORIES.has(rawCategory as HealthIssueCategory)) {
		return {
			isError: true,
			content: [
				{
					type: 'text',
					text: 'Invalid or missing "category". Expected one of: broken_links, duplicates, orphans, tag_fragments, missing_frontmatter, stale_tasks.',
				},
			],
		};
	}
	const category = rawCategory as HealthIssueCategory;

	const report = await ensureHealthReportLoaded(ctx.plugin);
	if (!report) {
		return {
			isError: true,
			content: [
				{
					type: 'text',
					text: 'No vault health scan report is cached yet. Call get_vault_health_summary with rescan=true first.',
				},
			],
		};
	}

	const searchLower = (getStringOptArg(args, 'search') ?? '').trim().toLowerCase();
	const rawFolder = (getStringOptArg(args, 'folder') ?? '').trim();
	const folderPrefix = rawFolder ? normalizePath(rawFolder).replace(/\/+$/, '').toLowerCase() : '';
	const sortBy = (getStringOptArg(args, 'sortBy') ?? '').trim();
	const sortOrder = getStringOptArg(args, 'sortOrder') === 'asc' ? 'asc' : 'desc';
	const dir = sortOrder === 'asc' ? 1 : -1;

	const rawLimit = getNumberArg(args, 'limit');
	const limit = rawLimit !== undefined ? Math.max(1, Math.min(100, Math.floor(rawLimit))) : 20;
	const rawOffset = getNumberArg(args, 'offset');
	const offset = rawOffset !== undefined ? Math.max(0, Math.floor(rawOffset)) : 0;

	let filtered: unknown[] = [];

	if (category === 'broken_links') {
		const items = filterAllowedBrokenLinks(report.brokenLinks, ctx, pathGuard).filter((item) => {
			const folderOk = !folderPrefix || item.sourcePaths.some((p) => matchesFolder(p, folderPrefix));
			const searchOk = matchesSearch([item.targetLink, ...item.sourcePaths], searchLower);
			return folderOk && searchOk;
		});
		items.sort((a, b) => {
			if (sortBy === 'targetLink') {
				return a.targetLink.localeCompare(b.targetLink) * dir;
			}
			return (a.count - b.count) * dir || a.targetLink.localeCompare(b.targetLink);
		});
		filtered = items;
	} else if (category === 'duplicates') {
		const items = filterAllowedDuplicates(report.duplicates, ctx, pathGuard).filter((pair) => {
			const folderOk =
				!folderPrefix ||
				matchesFolder(pair.pathA, folderPrefix) ||
				matchesFolder(pair.pathB, folderPrefix);
			const searchOk = matchesSearch(
				[pair.pathA, pair.pathB, pair.basenameA, pair.basenameB],
				searchLower,
			);
			return folderOk && searchOk;
		});
		items.sort((a, b) => {
			if (sortBy === 'mtime') {
				return (Math.max(a.mtimeA, a.mtimeB) - Math.max(b.mtimeA, b.mtimeB)) * dir;
			}
			return (a.similarity - b.similarity) * dir || a.pathA.localeCompare(b.pathA);
		});
		filtered = items;
	} else if (category === 'orphans') {
		const items = filterAllowedOrphans(report.orphans, ctx, pathGuard).filter(
			(item) =>
				matchesFolder(item.path, folderPrefix) &&
				matchesSearch([item.path, item.basename, ...item.tags], searchLower),
		);
		items.sort((a, b) => {
			if (sortBy === 'size') return (a.size - b.size) * dir || a.path.localeCompare(b.path);
			if (sortBy === 'path') return a.path.localeCompare(b.path) * dir;
			return (a.mtime - b.mtime) * dir || a.path.localeCompare(b.path);
		});
		filtered = items;
	} else if (category === 'tag_fragments') {
		const items = filterAllowedTagFragments(report.tagFragments, ctx, pathGuard).filter((g) => {
			const folderOk = !folderPrefix || g.affectedFiles.some((p) => matchesFolder(p, folderPrefix));
			const searchOk = matchesSearch(
				[g.canonicalKey, g.recommendedTag, ...g.variants.map((v) => v.tag), ...g.affectedFiles],
				searchLower,
			);
			return folderOk && searchOk;
		});
		items.sort((a, b) => {
			if (sortBy === 'canonicalKey') return a.canonicalKey.localeCompare(b.canonicalKey) * dir;
			return (a.totalOccurrences - b.totalOccurrences) * dir || a.canonicalKey.localeCompare(b.canonicalKey);
		});
		filtered = items;
	} else if (category === 'missing_frontmatter') {
		const items = filterAllowedMissingFrontmatter(report.missingFrontmatter, ctx, pathGuard).filter(
			(item) =>
				matchesFolder(item.path, folderPrefix) &&
				matchesSearch([item.path, item.basename, ...item.missingKeys], searchLower),
		);
		items.sort((a, b) => {
			if (sortBy === 'path') return a.path.localeCompare(b.path) * dir;
			return (a.mtime - b.mtime) * dir || a.path.localeCompare(b.path);
		});
		filtered = items;
	} else if (category === 'stale_tasks') {
		const items = filterAllowedStaleTasks(report.staleTasks, ctx, pathGuard).filter(
			(item) =>
				matchesFolder(item.path, folderPrefix) &&
				matchesSearch([item.path, item.basename], searchLower),
		);
		items.sort((a, b) => {
			if (sortBy === 'pendingTaskCount') {
				return (a.pendingTaskCount - b.pendingTaskCount) * dir || b.ageDays - a.ageDays;
			}
			if (sortBy === 'mtime') {
				return (a.mtime - b.mtime) * dir || a.path.localeCompare(b.path);
			}
			return (a.ageDays - b.ageDays) * dir || b.pendingTaskCount - a.pendingTaskCount;
		});
		filtered = items;
	}

	const total = filtered.length;
	const pagedItems = filtered.slice(offset, offset + limit);
	const hasMore = offset + pagedItems.length < total;

	return {
		content: [
			{
				type: 'text',
				text: JSON.stringify(
					{
						category,
						scannedAt: report.scannedAt,
						total,
						offset,
						limit,
						hasMore,
						nextOffset: hasMore ? offset + pagedItems.length : null,
						items: pagedItems,
					},
					null,
					2,
				),
			},
		],
	};
};

/**
 * 지정한 깨진 위키링크 목록(최대 20개)에 대해 로컬 RAG 및 유사도 기반 대체 노트 후보를 조회합니다.
 */
export const getBrokenLinkCandidatesHandler = async (
	args: ToolArguments,
	ctx: ToolHandlerContext,
	pathGuard: PathGuard,
): Promise<ToolResult> => {
	const blocked = assertProToolAccess('vault-health', 'get_broken_link_candidates');
	if (blocked) return blocked;

	const rawTargetLinks = args.targetLinks;
	if (!Array.isArray(rawTargetLinks)) {
		return {
			isError: true,
			content: [{ type: 'text', text: '"targetLinks" must be a non-empty array of strings.' }],
		};
	}

	const dedupedTargets = Array.from(
		new Set(
			rawTargetLinks
				.filter((item): item is string => typeof item === 'string')
				.map((s) => s.trim())
				.filter((s) => s.length > 0),
		),
	);

	if (dedupedTargets.length === 0) {
		return {
			isError: true,
			content: [{ type: 'text', text: '"targetLinks" must contain at least one non-empty link target.' }],
		};
	}
	if (dedupedTargets.length > 20) {
		return {
			isError: true,
			content: [{ type: 'text', text: 'At most 20 targetLinks can be queried per request.' }],
		};
	}

	const rawMax = getNumberArg(args, 'maxCandidates');
	const maxCandidates = rawMax !== undefined ? Math.max(1, Math.min(10, Math.floor(rawMax))) : 3;

	const report = await ensureHealthReportLoaded(ctx.plugin);
	const cachedCandidatesMap = getHealthState().brokenLinkRagCandidates;
	const reportIssueMap = new Map<string, BrokenLinkIssue>();
	if (report) {
		for (const issue of report.brokenLinks) {
			reportIssueMap.set(issue.targetLink, issue);
		}
	}

	const resultsByLink = new Map<string, BrokenLinkCandidate[]>();
	const uncachedIssues: BrokenLinkIssue[] = [];

	for (const targetLink of dedupedTargets) {
		const cached = cachedCandidatesMap[targetLink];
		if (cached && cached.length > 0) {
			resultsByLink.set(targetLink, cached);
			continue;
		}
		const existingIssue = reportIssueMap.get(targetLink);
		uncachedIssues.push(
			existingIssue ?? {
				targetLink,
				sourcePaths: [],
				count: 0,
				candidates: [],
			},
		);
	}

	if (uncachedIssues.length > 0) {
		const excludedPaths = getActiveProjectExcludedPaths(ctx.plugin);
		const resolvedMap = await findRagCandidatesForBrokenLinksBatch(
			ctx.plugin.app,
			ctx.plugin,
			uncachedIssues,
			{
				excludedPaths,
				maxCandidates: Math.min(10, maxCandidates + 5),
				signal: ctx.signal,
			},
		);
		for (const [targetLink, candidates] of Object.entries(resolvedMap)) {
			resultsByLink.set(targetLink, candidates);
		}
	}

	const results = dedupedTargets.map((targetLink) => {
		const rawCandidates = resultsByLink.get(targetLink) ?? [];
		const allowedCandidates = rawCandidates
			.filter((c) => pathGuard.isAgentPathAllowed(c.path, ctx.plugin))
			.slice(0, maxCandidates);
		return {
			targetLink,
			candidates: allowedCandidates,
		};
	});

	return {
		content: [{ type: 'text', text: JSON.stringify({ results }, null, 2) }],
	};
};

/**
 * 지정한 고아 노트에 대해 로컬 RAG 임베딩 또는 메타데이터 기반 연결 추천 노트를 반환합니다.
 */
export const getOrphanLinkSuggestionsHandler = async (
	args: ToolArguments,
	ctx: ToolHandlerContext,
	pathGuard: PathGuard,
): Promise<ToolResult> => {
	const blocked = assertProToolAccess('vault-health', 'get_orphan_link_suggestions');
	if (blocked) return blocked;

	const { path, file, errorResult } = getValidatedPathAndFile(args, ctx, pathGuard, 'path', true, true);
	if (errorResult || !file) {
		return errorResult ?? { isError: true, content: [{ type: 'text', text: `File not found: ${path}` }] };
	}

	const rawTopK = getNumberArg(args, 'topK');
	const topK = rawTopK !== undefined ? Math.max(1, Math.min(20, Math.floor(rawTopK))) : 5;
	const excludedPaths = getActiveProjectExcludedPaths(ctx.plugin);

	const rawSuggestions =
		(await recommendLinksForOrphan(ctx.plugin.app, ctx.plugin, file, {
			topK: Math.min(25, topK + 5),
			excludedPaths,
		})) ?? [];
	const suggestions = rawSuggestions
		.filter((s) => pathGuard.isAgentPathAllowed(s.path, ctx.plugin))
		.slice(0, topK);

	return {
		content: [
			{
				type: 'text',
				text: JSON.stringify(
					{
						path,
						count: suggestions.length,
						suggestions,
					},
					null,
					2,
				),
			},
		],
	};
};

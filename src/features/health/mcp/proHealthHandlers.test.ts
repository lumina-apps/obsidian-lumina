import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { TFile } from 'obsidian';
import {
	ALL_PRO_FEATURES,
	PRODUCTION_RELEASED_FEATURES,
	resetEntitlementState,
	setEntitlementState,
} from '../../../core/store/entitlementStore';
import {
	beginHealthScan,
	getHealthState,
	resetHealthStore,
	setBrokenLinkRagCandidates,
	setHealthReport,
} from '../../../core/store/healthStore';
import { initProjectStore } from '../../../core/store/projectStore';
import { DEFAULT_PROJECT_ID } from '../../../shared/types/project.types';
import type { HealthScanReport } from '../../../shared/types/health.types';
import { PathGuard } from '../../../core/mcp/server/pathGuard';
import type { ToolHandlerContext } from '../../../core/mcp/server/toolTypes';

const mockRunVaultHealthScan = vi.fn();
const mockSaveHealthReportCache = vi.fn().mockResolvedValue(undefined);
const mockHydrateHealthReportFromDisk = vi.fn().mockResolvedValue(false);
const mockFindRagCandidatesForBrokenLinksBatch = vi.fn();
const mockRecommendLinksForOrphan = vi.fn();

vi.mock('../scanners/healthScanner', () => ({
	isMetadataCacheReady: (app: { metadataCache?: { initialized?: unknown } } | null | undefined) =>
		app?.metadataCache?.initialized !== false,
	runVaultHealthScan: (...args: unknown[]) => mockRunVaultHealthScan(...args),
}));

vi.mock('../healthReportPersistence', () => ({
	computeHealthSettingsSignature: () => 'sig-default',
	resolveHealthCacheProjectId: () => '',
	saveHealthReportCache: (...args: unknown[]) => mockSaveHealthReportCache(...args),
	hydrateHealthReportFromDisk: (...args: unknown[]) => mockHydrateHealthReportFromDisk(...args),
}));

vi.mock('../fixers/brokenLinkFixer', () => ({
	findRagCandidatesForBrokenLinksBatch: (...args: unknown[]) =>
		mockFindRagCandidatesForBrokenLinksBatch(...args),
}));

vi.mock('../orphans/orphanRecommender', () => ({
	recommendLinksForOrphan: (...args: unknown[]) => mockRecommendLinksForOrphan(...args),
}));

import {
	getBrokenLinkCandidatesHandler,
	getOrphanLinkSuggestionsHandler,
	getVaultHealthSummaryHandler,
	queryVaultHealthIssuesHandler,
} from './proHealthHandlers';

function getJson(res: { content: Array<{ type: string; text?: string }> }): Record<string, unknown> {
	const first = res.content[0];
	const text = first && 'text' in first && typeof first.text === 'string' ? first.text : '{}';
	return JSON.parse(text) as Record<string, unknown>;
}

function createSampleReport(): HealthScanReport {
	return {
		scannedAt: 1700000000000,
		totalMarkdown: 100,
		score: 82,
		totalIssues: 7,
		ragAvailable: true,
		duplicates: [
			{
				id: 'dup-1',
				pathA: 'Notes/A.md',
				pathB: 'Notes/B.md',
				basenameA: 'A',
				basenameB: 'B',
				similarity: 0.92,
				sizeA: 100,
				sizeB: 120,
				mtimeA: 1000,
				mtimeB: 2000,
			},
			{
				id: 'dup-secret',
				pathA: 'Private/Secret1.md',
				pathB: 'Notes/A.md',
				basenameA: 'Secret1',
				basenameB: 'A',
				similarity: 0.99,
				sizeA: 50,
				sizeB: 100,
				mtimeA: 1000,
				mtimeB: 2000,
			},
		],
		orphans: [
			{
				path: 'Inbox/Orphan1.md',
				basename: 'Orphan1',
				folder: 'Inbox',
				mtime: 1000,
				size: 300,
				inlinkCount: 0,
				outlinkCount: 0,
				isEmpty: false,
				isIgnored: false,
				tags: ['#idea'],
			},
			{
				path: 'Private/SecretOrphan.md',
				basename: 'SecretOrphan',
				folder: 'Private',
				mtime: 2000,
				size: 100,
				inlinkCount: 0,
				outlinkCount: 0,
				isEmpty: false,
				isIgnored: false,
				tags: [],
			},
		],
		brokenLinks: [
			{
				targetLink: 'Missing Alpha',
				sourcePaths: ['Notes/A.md', 'Private/Secret1.md'],
				count: 2,
				candidates: [],
			},
			{
				targetLink: 'Missing Beta',
				sourcePaths: ['Notes/A.md', 'Notes/B.md', 'Notes/C.md'],
				count: 3,
				candidates: [],
			},
			{
				targetLink: 'Secret Only Link',
				sourcePaths: ['Private/Secret1.md'],
				count: 1,
				candidates: [],
			},
		],
		tagFragments: [
			{
				canonicalKey: 'project',
				recommendedTag: '#project',
				totalOccurrences: 5,
				affectedFiles: ['Notes/A.md', 'Notes/B.md', 'Notes/C.md', 'Private/Secret1.md'],
				variants: [
					{ tag: '#project', count: 3, files: ['Notes/A.md', 'Notes/B.md', 'Notes/C.md'] },
					{ tag: '#projects', count: 2, files: ['Private/Secret1.md'] },
				],
			},
		],
		missingFrontmatter: [
			{
				path: 'Notes/NoTags.md',
				basename: 'NoTags',
				folder: 'Notes',
				missingKeys: ['tags'],
				mtime: 5000,
			},
		],
		staleTasks: [
			{
				path: 'Tasks/Old.md',
				basename: 'Old',
				folder: 'Tasks',
				mtime: 100,
				ageDays: 45,
				pendingTaskCount: 3,
				taskLines: [2, 5, 8],
				isInboxNote: false,
			},
		],
		breakdown: {
			duplicates: { count: 2, penalty: 4, maxPenalty: 20 },
			orphans: { count: 2, penalty: 2, maxPenalty: 20 },
			brokenLinks: { count: 3, penalty: 5, maxPenalty: 20 },
			tagHygiene: { count: 2, penalty: 3, maxPenalty: 20 },
			staleTasks: { count: 1, penalty: 4, maxPenalty: 20 },
		},
	};
}

describe('proHealthHandlers', () => {
	let ctx: ToolHandlerContext;
	let pathGuard: PathGuard;
	let vaultFiles: Map<string, TFile>;

	beforeEach(() => {
		vi.clearAllMocks();
		resetEntitlementState();
		resetHealthStore();
		mockRecommendLinksForOrphan.mockResolvedValue([]);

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
		const orphanFile = new TFile();
		orphanFile.path = 'Inbox/Orphan1.md';
		orphanFile.basename = 'Orphan1';
		orphanFile.extension = 'md';
		vaultFiles.set(orphanFile.path, orphanFile);

		const secretFile = new TFile();
		secretFile.path = 'Private/SecretOrphan.md';
		secretFile.basename = 'SecretOrphan';
		secretFile.extension = 'md';
		vaultFiles.set(secretFile.path, secretFile);

		ctx = {
			plugin: {
				app: {
					vault: {
						configDir: '.obsidian',
						getAbstractFileByPath: vi.fn((p: string) => vaultFiles.get(p) ?? null),
					},
				},
				settings: {
					mcp: {
						agentRespectRagExclusions: true,
					},
					projects: {
						activeProjectId: '',
						list: [],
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
		resetHealthStore();
	});

	it('blocks direct handler calls when user is Free (3rd-line defense)', async () => {
		resetEntitlementState();
		for (const fn of [
			getVaultHealthSummaryHandler,
			queryVaultHealthIssuesHandler,
			getBrokenLinkCandidatesHandler,
			getOrphanLinkSuggestionsHandler,
		]) {
			const res = await fn({}, ctx, pathGuard);
			expect(res.isError).toBe(true);
		}
	});

	it('getVaultHealthSummaryHandler returns cached summary filtered by pathGuard', async () => {
		setHealthReport(createSampleReport(), '');

		const res = await getVaultHealthSummaryHandler({ rescan: false }, ctx, pathGuard);
		expect(res.isError).toBeUndefined();
		expect(mockRunVaultHealthScan).not.toHaveBeenCalled();

		const data = getJson(res);
		expect(data.score).toBe(82);
		const counts = data.counts as Record<string, number>;
		// Private/ 경로 항목이 필터링되어 건수가 정확히 줄어야 함
		expect(counts.duplicates).toBe(1);
		expect(counts.orphans).toBe(1);
		expect(counts.broken_links).toBe(2);
		expect(counts.tag_fragments).toBe(1);
		expect(counts.missing_frontmatter).toBe(1);
		expect(counts.stale_tasks).toBe(1);

		const topPatterns = data.topPatterns as {
			broken_links: Array<{ targetLink: string; referenceCount: number }>;
		};
		expect(topPatterns.broken_links[0]).toEqual({ targetLink: 'Missing Beta', referenceCount: 3 });
		expect(topPatterns.broken_links[1]).toEqual({ targetLink: 'Missing Alpha', referenceCount: 1 });
	});

	it('getVaultHealthSummaryHandler runs rescan when requested and rejects concurrent scans', async () => {
		const fresh = createSampleReport();
		mockRunVaultHealthScan.mockResolvedValueOnce(fresh);

		const res = await getVaultHealthSummaryHandler({ rescan: true }, ctx, pathGuard);
		expect(res.isError).toBeUndefined();
		expect(mockRunVaultHealthScan).toHaveBeenCalledTimes(1);
		expect(mockSaveHealthReportCache).toHaveBeenCalledTimes(1);
		expect(getJson(res).rescanned).toBe(true);

		beginHealthScan({ phase: 'orphans', percent: 10 });
		const concurrent = await getVaultHealthSummaryHandler({ rescan: true }, ctx, pathGuard);
		expect(concurrent.isError).toBe(true);
		expect(getHealthState().isScanning).toBe(true);
	});

	it('queryVaultHealthIssuesHandler supports all 6 categories, filtering, sorting, and pagination', async () => {
		setHealthReport(createSampleReport(), '');

		const brokenRes = await queryVaultHealthIssuesHandler(
			{ category: 'broken_links', limit: 1, offset: 0 },
			ctx,
			pathGuard,
		);
		const broken = getJson(brokenRes);
		expect(broken.total).toBe(2);
		expect(broken.hasMore).toBe(true);
		expect(broken.nextOffset).toBe(1);
		expect((broken.items as Array<{ targetLink: string }>)[0].targetLink).toBe('Missing Beta');

		const dupRes = await queryVaultHealthIssuesHandler({ category: 'duplicates' }, ctx, pathGuard);
		expect(getJson(dupRes).total).toBe(1);

		const orphanRes = await queryVaultHealthIssuesHandler(
			{ category: 'orphans', folder: 'Inbox', search: 'Orphan1' },
			ctx,
			pathGuard,
		);
		expect(getJson(orphanRes).total).toBe(1);

		const tagRes = await queryVaultHealthIssuesHandler({ category: 'tag_fragments' }, ctx, pathGuard);
		const tagData = getJson(tagRes);
		expect(tagData.total).toBe(1);
		expect((tagData.items as Array<{ totalOccurrences: number }>)[0].totalOccurrences).toBe(3);

		const fmRes = await queryVaultHealthIssuesHandler({ category: 'missing_frontmatter' }, ctx, pathGuard);
		expect(getJson(fmRes).total).toBe(1);

		const staleRes = await queryVaultHealthIssuesHandler({ category: 'stale_tasks' }, ctx, pathGuard);
		expect(getJson(staleRes).total).toBe(1);

		const invalidRes = await queryVaultHealthIssuesHandler({ category: 'unknown' }, ctx, pathGuard);
		expect(invalidRes.isError).toBe(true);
	});

	it('getBrokenLinkCandidatesHandler reuses cache, resolves uncached via RAG batch, and filters excluded paths', async () => {
		setHealthReport(createSampleReport(), '');
		setBrokenLinkRagCandidates({
			'Missing Beta': [
				{ path: 'Notes/Beta.md', basename: 'Beta', score: 0.91, reason: 'rag' },
				{ path: 'Private/HiddenBeta.md', basename: 'HiddenBeta', score: 0.95, reason: 'rag' },
			],
		});
		mockFindRagCandidatesForBrokenLinksBatch.mockResolvedValueOnce({
			'Missing Alpha': [
				{ path: 'Private/SecretAlpha.md', basename: 'SecretAlpha', score: 0.9, reason: 'rag' },
				{ path: 'Notes/Alpha.md', basename: 'Alpha', score: 0.88, reason: 'rag' },
			],
		});

		const res = await getBrokenLinkCandidatesHandler(
			{ targetLinks: ['Missing Beta', 'Missing Alpha'], maxCandidates: 2 },
			ctx,
			pathGuard,
		);
		expect(res.isError).toBeUndefined();
		expect(mockFindRagCandidatesForBrokenLinksBatch).toHaveBeenCalledTimes(1);

		const data = getJson(res);
		const results = data.results as Array<{
			targetLink: string;
			candidates: Array<{ path: string }>;
		}>;
		expect(results[0].candidates.map((c) => c.path)).toEqual(['Notes/Beta.md']);
		expect(results[1].candidates.map((c) => c.path)).toEqual(['Notes/Alpha.md']);

		const tooMany = await getBrokenLinkCandidatesHandler(
			{ targetLinks: Array.from({ length: 21 }, (_, i) => `Link ${i}`) },
			ctx,
			pathGuard,
		);
		expect(tooMany.isError).toBe(true);
	});

	it('getOrphanLinkSuggestionsHandler enforces pathGuard and filters recommended paths', async () => {
		const blockedOrphan = await getOrphanLinkSuggestionsHandler(
			{ path: 'Private/SecretOrphan.md' },
			ctx,
			pathGuard,
		);
		expect(blockedOrphan.isError).toBe(true);

		mockRecommendLinksForOrphan.mockResolvedValueOnce([
			{
				path: 'Private/SecretTarget.md',
				basename: 'SecretTarget',
				folder: 'Private',
				score: 0.95,
				reason: 'rag',
				backlinkCount: 5,
			},
			{
				path: 'Notes/Hub.md',
				basename: 'Hub',
				folder: 'Notes',
				score: 0.85,
				reason: 'rag',
				backlinkCount: 4,
			},
		]);

		const res = await getOrphanLinkSuggestionsHandler(
			{ path: 'Inbox/Orphan1.md', topK: 5 },
			ctx,
			pathGuard,
		);
		expect(res.isError).toBeUndefined();
		const data = getJson(res);
		expect(data.count).toBe(1);
		expect((data.suggestions as Array<{ path: string }>)[0].path).toBe('Notes/Hub.md');
	});
});

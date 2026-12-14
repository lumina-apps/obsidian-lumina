import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { TFile } from 'obsidian';
import { addBatchHistoryEntry, resetBatchStore } from '../../../core/store/batchStore';
import {
	ALL_PRO_FEATURES,
	PRODUCTION_RELEASED_FEATURES,
	resetEntitlementState,
	setEntitlementState,
} from '../../../core/store/entitlementStore';
import { resetHealthStore, setHealthReport } from '../../../core/store/healthStore';
import { initProjectStore } from '../../../core/store/projectStore';
import type { HealthScanReport } from '../../../shared/types/health.types';
import { DEFAULT_PROJECT_ID } from '../../../shared/types/project.types';
import { PathGuard } from '../../../core/mcp/server/pathGuard';
import type { ToolHandlerContext } from '../../../core/mcp/server/toolTypes';

const {
	mockPreviewTagNormalization,
	mockApplyTagNormalization,
	mockPreviewBrokenLinkFixes,
	mockApplyBrokenLinkFixes,
	mockProposeDuplicateMerge,
	mockApplyDuplicateMerge,
	mockRequestHealthHealingApproval,
	MockHealthPreviewStaleError,
} = vi.hoisted(() => {
	class HoistedHealthPreviewStaleError extends Error {
		public readonly stalePaths: string[];
		constructor(stalePaths: string[]) {
			super(`Stale paths: ${stalePaths.join(', ')}`);
			this.name = 'HealthPreviewStaleError';
			this.stalePaths = stalePaths;
		}
	}
	return {
		mockPreviewTagNormalization: vi.fn(),
		mockApplyTagNormalization: vi.fn(),
		mockPreviewBrokenLinkFixes: vi.fn(),
		mockApplyBrokenLinkFixes: vi.fn(),
		mockProposeDuplicateMerge: vi.fn(),
		mockApplyDuplicateMerge: vi.fn(),
		mockRequestHealthHealingApproval: vi.fn(),
		MockHealthPreviewStaleError: HoistedHealthPreviewStaleError,
	};
});

vi.mock('../fixers/tagNormalizerFixer', () => ({
	HealthPreviewStaleError: MockHealthPreviewStaleError,
	previewTagNormalization: (...args: unknown[]) => mockPreviewTagNormalization(...args),
	applyTagNormalization: (...args: unknown[]) => mockApplyTagNormalization(...args),
}));

vi.mock('../fixers/brokenLinkFixer', () => ({
	HealthPreviewStaleError: MockHealthPreviewStaleError,
	previewBrokenLinkFixes: (...args: unknown[]) => mockPreviewBrokenLinkFixes(...args),
	applyBrokenLinkFixes: (...args: unknown[]) => mockApplyBrokenLinkFixes(...args),
}));

vi.mock('../fixers/duplicateMergeFixer', () => ({
	DEFAULT_DUPLICATE_ARCHIVE_FOLDER: 'Archive/Duplicates',
	proposeDuplicateMerge: (...args: unknown[]) => mockProposeDuplicateMerge(...args),
	applyDuplicateMerge: (...args: unknown[]) => mockApplyDuplicateMerge(...args),
}));

vi.mock('./healthApprovalModal', () => ({
	requestHealthHealingApproval: (...args: unknown[]) => mockRequestHealthHealingApproval(...args),
}));

import {
	fixBrokenLinksHandler,
	mergeDuplicateNotesHandler,
	normalizeTagGroupHandler,
	resetHealthProposalCache,
} from './proHealthHealingHandlers';

function getJson(res: { content: Array<{ type: string; text?: string }> }): Record<string, unknown> {
	const first = res.content[0];
	const text = first && 'text' in first && typeof first.text === 'string' ? first.text : '{}';
	return JSON.parse(text) as Record<string, unknown>;
}

function createSampleReport(): HealthScanReport {
	return {
		scannedAt: 1700000000000,
		totalMarkdown: 20,
		score: 85,
		totalIssues: 2,
		ragAvailable: true,
		duplicates: [],
		orphans: [],
		brokenLinks: [
			{
				targetLink: 'MissingTarget',
				sourcePaths: ['Notes/A.md'],
				count: 1,
				candidates: [],
			},
		],
		tagFragments: [
			{
				canonicalKey: 'project',
				recommendedTag: 'project',
				totalOccurrences: 2,
				affectedFiles: ['Notes/A.md', 'Private/Secret.md'],
				variants: [
					{ tag: '#Project', count: 1, files: ['Notes/A.md'] },
					{ tag: '#project', count: 1, files: ['Private/Secret.md'] },
				],
			},
		],
		missingFrontmatter: [],
		staleTasks: [],
		breakdown: {
			duplicates: { count: 0, penalty: 0, maxPenalty: 20 },
			orphans: { count: 0, penalty: 0, maxPenalty: 20 },
			brokenLinks: { count: 1, penalty: 2, maxPenalty: 20 },
			tagHygiene: { count: 1, penalty: 2, maxPenalty: 20 },
			staleTasks: { count: 0, penalty: 0, maxPenalty: 20 },
		},
	};
}

describe('proHealthHealingHandlers', () => {
	let ctx: ToolHandlerContext;
	let pathGuard: PathGuard;
	let vaultFiles: Map<string, TFile>;

	beforeEach(() => {
		vi.clearAllMocks();
		resetEntitlementState();
		resetHealthStore();
		resetBatchStore();
		resetHealthProposalCache();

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
		for (const p of ['Notes/A.md', 'Notes/B.md', 'Notes/Target.md', 'Private/Secret.md']) {
			const f = new TFile();
			f.path = p;
			f.basename = p.split('/').pop()?.replace(/\.md$/, '') ?? p;
			f.extension = 'md';
			f.stat = { ctime: 100, mtime: 200, size: 100 };
			vaultFiles.set(p, f);
		}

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
		mockRequestHealthHealingApproval.mockResolvedValue(true);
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
		resetBatchStore();
		resetHealthProposalCache();
	});

	it('blocks direct handler calls when user is Free (3rd-line defense)', async () => {
		resetEntitlementState();
		expect((await normalizeTagGroupHandler({}, ctx, pathGuard)).isError).toBe(true);
		expect((await fixBrokenLinksHandler({}, ctx, pathGuard)).isError).toBe(true);
		expect((await mergeDuplicateNotesHandler({}, ctx, pathGuard)).isError).toBe(true);
	});

	it('normalizeTagGroupHandler runs 2-step preview -> approval -> apply and blocks Pro downgrade during modal wait', async () => {
		setHealthReport(createSampleReport(), '');
		mockPreviewTagNormalization.mockResolvedValue([
			{
				path: 'Notes/A.md',
				beforeContent: '#Project',
				afterContent: '#project',
				diffLines: [
					{ type: 'removed', text: '#Project' },
					{ type: 'added', text: '#project' },
				],
			},
		]);

		const previewRes = await normalizeTagGroupHandler(
			{ mode: 'preview', canonicalKey: 'project' },
			ctx,
			pathGuard,
		);
		expect(previewRes.isError).toBeUndefined();
		const previewData = getJson(previewRes);
		expect(previewData.changedFileCount).toBe(1);
		const proposalId = previewData.proposalId as string;
		expect(typeof proposalId).toBe('string');

		// 승인 시 적용 + 히스토리 ID 반환
		mockApplyTagNormalization.mockImplementationOnce(async () => {
			addBatchHistoryEntry({
				id: 'hist-tag-1',
				timestamp: Date.now(),
				recipeId: 'frontmatter',
				appliedCount: 1,
				rolledBack: false,
				snapshots: [{ path: 'Notes/A.md', originalRawContent: '#Project' }],
				source: 'health',
			});
			return {
				modifiedCount: 1,
				snapshots: [{ path: 'Notes/A.md', originalRawContent: '#Project' }],
			};
		});

		const applyRes = await normalizeTagGroupHandler(
			{ mode: 'apply', proposalId },
			ctx,
			pathGuard,
		);
		expect(applyRes.isError).toBeUndefined();
		expect(mockRequestHealthHealingApproval).toHaveBeenCalledTimes(1);
		const applyData = getJson(applyRes);
		expect(applyData.applied).toBe(true);
		expect(applyData.historyId).toBe('hist-tag-1');

		// 1회성 proposalId 재사용 차단
		const reuseRes = await normalizeTagGroupHandler({ mode: 'apply', proposalId }, ctx, pathGuard);
		expect(reuseRes.isError).toBe(true);

		// 모달 대기 중 Pro 다운그레이드 발생 시 적용 차단
		const preview2 = getJson(
			await normalizeTagGroupHandler(
				{
					mode: 'preview',
					variantTags: ['#Project'],
					targetTag: 'project',
					paths: ['Notes/A.md'],
				},
				ctx,
				pathGuard,
			),
		);
		mockRequestHealthHealingApproval.mockImplementationOnce(async () => {
			resetEntitlementState();
			return true;
		});
		const downgradeRes = await normalizeTagGroupHandler(
			{ mode: 'apply', proposalId: preview2.proposalId },
			ctx,
			pathGuard,
		);
		expect(downgradeRes.isError).toBe(true);
		expect(mockApplyTagNormalization).toHaveBeenCalledTimes(1);
	});

	it('normalizeTagGroupHandler handles rejection, stale error, and excluded paths', async () => {
		const excludedRes = await normalizeTagGroupHandler(
			{
				mode: 'preview',
				variantTags: ['#a'],
				targetTag: 'b',
				paths: ['Private/Secret.md'],
			},
			ctx,
			pathGuard,
		);
		expect(excludedRes.isError).toBe(true);

		mockPreviewTagNormalization.mockResolvedValue([
			{
				path: 'Notes/A.md',
				beforeContent: '#a',
				afterContent: '#b',
				diffLines: [{ type: 'added', text: '#b' }],
			},
		]);
		const preview = getJson(
			await normalizeTagGroupHandler(
				{ mode: 'preview', variantTags: ['#a'], targetTag: 'b', paths: ['Notes/A.md'] },
				ctx,
				pathGuard,
			),
		);
		mockRequestHealthHealingApproval.mockResolvedValueOnce(false);
		const rejected = await normalizeTagGroupHandler(
			{ mode: 'apply', proposalId: preview.proposalId },
			ctx,
			pathGuard,
		);
		expect(rejected.isError).toBe(true);
		expect(mockApplyTagNormalization).not.toHaveBeenCalled();

		const previewStale = getJson(
			await normalizeTagGroupHandler(
				{ mode: 'preview', variantTags: ['#a'], targetTag: 'b', paths: ['Notes/A.md'] },
				ctx,
				pathGuard,
			),
		);
		mockRequestHealthHealingApproval.mockResolvedValueOnce(true);
		mockApplyTagNormalization.mockRejectedValueOnce(new MockHealthPreviewStaleError(['Notes/A.md']));
		const staleRes = await normalizeTagGroupHandler(
			{ mode: 'apply', proposalId: previewStale.proposalId },
			ctx,
			pathGuard,
		);
		expect(staleRes.isError).toBe(true);
	});

	it('fixBrokenLinksHandler resolves sourcePaths from report, blocks excluded paths, and applies after approval', async () => {
		setHealthReport(createSampleReport(), '');

		const blockedFix = await fixBrokenLinksHandler(
			{
				mode: 'preview',
				fixes: [{ targetLink: 'MissingTarget', replacementPath: 'Private/Secret.md' }],
			},
			ctx,
			pathGuard,
		);
		expect(blockedFix.isError).toBe(true);

		mockPreviewBrokenLinkFixes.mockResolvedValueOnce([
			{
				path: 'Notes/A.md',
				beforeContent: '[[MissingTarget]]',
				afterContent: '[[Target]]',
				diffLines: [
					{ type: 'removed', text: '[[MissingTarget]]' },
					{ type: 'added', text: '[[Target]]' },
				],
				replacedTargets: ['MissingTarget'],
			},
		]);

		const previewRes = await fixBrokenLinksHandler(
			{
				mode: 'preview',
				fixes: [{ targetLink: 'MissingTarget', replacementPath: 'Notes/Target.md' }],
			},
			ctx,
			pathGuard,
		);
		expect(previewRes.isError).toBeUndefined();
		const proposalId = getJson(previewRes).proposalId as string;

		mockApplyBrokenLinkFixes.mockImplementationOnce(async () => {
			addBatchHistoryEntry({
				id: 'hist-link-1',
				timestamp: Date.now(),
				recipeId: 'autolink',
				appliedCount: 1,
				rolledBack: false,
				snapshots: [{ path: 'Notes/A.md', originalRawContent: '[[MissingTarget]]' }],
				source: 'health',
			});
			return {
				modifiedCount: 1,
				snapshots: [{ path: 'Notes/A.md', originalRawContent: '[[MissingTarget]]' }],
			};
		});

		const applyRes = await fixBrokenLinksHandler({ mode: 'apply', proposalId }, ctx, pathGuard);
		expect(applyRes.isError).toBeUndefined();
		const data = getJson(applyRes);
		expect(data.modifiedCount).toBe(1);
		expect(data.historyId).toBe('hist-link-1');
	});

	it('mergeDuplicateNotesHandler blocks restricted backlinks, supports trash warning, and executes atomic merge', async () => {
		const samePathErr = await mergeDuplicateNotesHandler(
			{ mode: 'preview', keepPath: 'Notes/A.md', archivePath: 'Notes/A.md' },
			ctx,
			pathGuard,
		);
		expect(samePathErr.isError).toBe(true);

		// 백링크 파일이 제외 경로(Private/)이면 preview에서 즉시 차단
		mockProposeDuplicateMerge.mockResolvedValueOnce({
			pairId: 'p1',
			keepPath: 'Notes/A.md',
			archivePath: 'Notes/B.md',
			archiveFolder: 'Archive/Duplicates',
			originalKeepContent: 'A',
			mergedContent: 'AB',
			diffLines: [{ type: 'added', text: 'AB' }],
			backlinkPaths: ['Private/Secret.md'],
			tokensUsed: 120,
			cleanupMode: 'archive',
		});
		const blockedBacklink = await mergeDuplicateNotesHandler(
			{ mode: 'preview', keepPath: 'Notes/A.md', archivePath: 'Notes/B.md' },
			ctx,
			pathGuard,
		);
		expect(blockedBacklink.isError).toBe(true);

		// 정상 preview -> apply (trash mode)
		mockProposeDuplicateMerge.mockResolvedValueOnce({
			pairId: 'p2',
			keepPath: 'Notes/A.md',
			archivePath: 'Notes/B.md',
			archiveFolder: 'Archive/Duplicates',
			originalKeepContent: 'A',
			mergedContent: 'AB',
			diffLines: [{ type: 'added', text: 'AB' }],
			backlinkPaths: ['Notes/Target.md'],
			tokensUsed: 150,
			cleanupMode: 'trash',
			affectedBacklinks: [
				{
					path: 'Notes/Target.md',
					isCanvas: false,
					replacedCount: 1,
					hasEmbed: false,
					lostSubpaths: ['#OldSection'],
					staleCacheSkipped: false,
				},
			],
		});

		const previewRes = await mergeDuplicateNotesHandler(
			{ mode: 'preview', keepPath: 'Notes/A.md', archivePath: 'Notes/B.md', cleanupMode: 'trash' },
			ctx,
			pathGuard,
		);
		expect(previewRes.isError).toBeUndefined();
		const proposalId = getJson(previewRes).proposalId as string;

		mockApplyDuplicateMerge.mockImplementationOnce(async () => {
			addBatchHistoryEntry({
				id: 'hist-merge-1',
				timestamp: Date.now(),
				recipeId: 'summary-callout',
				appliedCount: 3,
				rolledBack: false,
				snapshots: [{ path: 'Notes/A.md', originalRawContent: 'A' }],
				source: 'health',
			});
			return {
				keepPath: 'Notes/A.md',
				movedToPath: '',
				trashed: true,
				migratedBacklinks: 1,
				skippedStaleBacklinks: [],
				snapshots: [{ path: 'Notes/A.md', originalRawContent: 'A' }],
			};
		});

		const applyRes = await mergeDuplicateNotesHandler({ mode: 'apply', proposalId }, ctx, pathGuard);
		expect(applyRes.isError).toBeUndefined();
		expect(mockRequestHealthHealingApproval).toHaveBeenCalledTimes(1);
		const modalSummary = mockRequestHealthHealingApproval.mock.calls[0][1] as {
			destructive: boolean;
			warnings: string[];
		};
		expect(modalSummary.destructive).toBe(true);
		expect(modalSummary.warnings.length).toBeGreaterThanOrEqual(2);

		const applyData = getJson(applyRes);
		expect(applyData.trashed).toBe(true);
		expect(applyData.migratedBacklinks).toBe(1);
		expect(applyData.historyId).toBe('hist-merge-1');
	});
});

/**
 * healthScanner.ts
 *
 * LLM 호출 없이 로컬에서 5개 건강 지표를 스캔해 0~100점의 볼트 건강 점수와
 * 항목별 이슈 리스트를 생성하는 무료 진단 오케스트레이터.
 */

import type { App } from 'obsidian';
import type LuminaPlugin from '../../../main';
import {
	resolveVaultHealthPreferences,
	type HealthCategoryScore,
	type HealthScanReport,
} from '../../../shared/types/health.types';
import { resolveOrphanPreferences } from '../../../shared/utils/orphanUtils';
import { scanOrphanNotes } from '../orphans/orphanScanner';
import { scanBrokenLinks } from './brokenLinkScanner';
import { detectDuplicateNotes } from './duplicateDetector';
import { scanStaleTasksAndInbox } from './staleTaskScanner';
import { scanTagHygiene } from './tagHygieneScanner';

export interface HealthScanRunOptions {
	signal?: AbortSignal;
	onProgress?: (phase: string, percent: number) => void;
}

/**
 * Obsidian `metadataCache`의 초기 링크 해석이 완료되었는지 확인합니다.
 * Obsidian 내부 `initialized` 플래그가 명시적으로 `false`인 경우에만 미완료로 판정하며,
 * 해당 속성이 없는 테스트·폴백 환경에서는 준비 완료(`true`)로 간주합니다.
 */
export function isMetadataCacheReady(app: App | null | undefined): boolean {
	const cache = app?.metadataCache as unknown as { initialized?: unknown } | undefined;
	return cache?.initialized !== false;
}

/**
 * 비율 기반으로 항목별 감점을 계산합니다.
 * 소형·대형 볼트 모두 변별력을 갖도록 전체 마크다운 수(N) 대비 비율과 상한(maxPenalty)을 결합합니다.
 */
function computeCategoryPenalty(
	issueCount: number,
	totalMarkdown: number,
	maxPenalty: number,
	ratioForMaxPenalty: number,
): number {
	if (issueCount <= 0 || maxPenalty <= 0) return 0;
	const denom = Math.max(1, totalMarkdown);
	const ratio = issueCount / denom;
	const scaled = (ratio / ratioForMaxPenalty) * maxPenalty;
	// 문제가 1건 이상 있으면 최소 1점 감점해 100점과 구분
	return Math.min(maxPenalty, Math.max(1, Math.round(scaled)));
}

/**
 * 5개 지표의 이슈 개수를 바탕으로 0~100점 건강 점수와 항목별 감점 내역을 산출합니다.
 * RAG가 비활성/미인덱싱 상태이면 중복 항목을 제외하고 나머지 4개 항목(각 25점)으로 정규화합니다.
 */
export function calculateHealthScore(
	totalMarkdown: number,
	counts: {
		duplicates: number;
		orphans: number;
		brokenLinks: number;
		tagHygiene: number;
		staleTasks: number;
	},
	ragAvailable: boolean,
): {
	score: number;
	breakdown: HealthScanReport['breakdown'];
} {
	const cap = ragAvailable ? 20 : 25;

	const dupScore: HealthCategoryScore = ragAvailable
		? {
				count: counts.duplicates,
				penalty: computeCategoryPenalty(counts.duplicates, totalMarkdown, cap, 0.08),
				maxPenalty: cap,
			}
		: {
				count: 0,
				penalty: 0,
				maxPenalty: 0,
				skipped: true,
			};

	const orphanScore: HealthCategoryScore = {
		count: counts.orphans,
		penalty: computeCategoryPenalty(counts.orphans, totalMarkdown, cap, 0.2),
		maxPenalty: cap,
	};

	const brokenLinkScore: HealthCategoryScore = {
		count: counts.brokenLinks,
		penalty: computeCategoryPenalty(counts.brokenLinks, totalMarkdown, cap, 0.15),
		maxPenalty: cap,
	};

	const tagScore: HealthCategoryScore = {
		count: counts.tagHygiene,
		penalty: computeCategoryPenalty(counts.tagHygiene, totalMarkdown, cap, 0.25),
		maxPenalty: cap,
	};

	const staleScore: HealthCategoryScore = {
		count: counts.staleTasks,
		penalty: computeCategoryPenalty(counts.staleTasks, totalMarkdown, cap, 0.18),
		maxPenalty: cap,
	};

	const totalPenalty =
		dupScore.penalty +
		orphanScore.penalty +
		brokenLinkScore.penalty +
		tagScore.penalty +
		staleScore.penalty;

	return {
		score: Math.max(0, Math.min(100, 100 - totalPenalty)),
		breakdown: {
			duplicates: dupScore,
			orphans: orphanScore,
			brokenLinks: brokenLinkScore,
			tagHygiene: tagScore,
			staleTasks: staleScore,
		},
	};
}

/**
 * 볼트 전체 건강검진 무료 진단을 실행하고 통합 리포트를 반환합니다.
 */
export async function runVaultHealthScan(
	plugin: LuminaPlugin,
	opts: HealthScanRunOptions = {},
): Promise<HealthScanReport> {
	const activeProjectId = plugin.settings?.projects?.activeProjectId;
	const activeProj = plugin.settings?.projects?.list?.find((p) => p.id === activeProjectId);
	const excludedPaths = activeProj?.ragExcludedPaths ?? [];
	const orphanPrefs = resolveOrphanPreferences(plugin.settings?.orphanNotes);
	const healthPrefs = resolveVaultHealthPreferences(plugin.settings?.vaultHealth);

	opts.onProgress?.('orphans', 15);
	const orphanRes = await scanOrphanNotes(plugin.app, {
		mode: orphanPrefs.mode,
		gracePeriodDays: orphanPrefs.gracePeriodDays,
		includeCanvasRefs: orphanPrefs.includeCanvasRefs,
		emptyOnly: false,
		folderFilter: '',
		searchQuery: '',
		showIgnored: false,
		sortBy: 'mtime-desc',
		ignoredPaths: orphanPrefs.ignoredPaths,
		ignoredFolders: orphanPrefs.ignoredFolders,
		ignoredTags: orphanPrefs.ignoredTags,
		excludedPaths,
	});
	if (opts.signal?.aborted) {
		throw new DOMException('Aborted', 'AbortError');
	}

	opts.onProgress?.('broken-links', 35);
	const brokenLinks = scanBrokenLinks(plugin.app, {
		excludedPaths,
		ignoredFolders: orphanPrefs.ignoredFolders,
		ignoredTags: orphanPrefs.ignoredTags,
	});

	opts.onProgress?.('tags', 50);
	const tagRes = scanTagHygiene(plugin.app, {
		excludedPaths,
		ignoredFolders: orphanPrefs.ignoredFolders,
		ignoredTags: orphanPrefs.ignoredTags,
		requiredFrontmatterKeys: healthPrefs.requiredFrontmatterKeys,
	});

	opts.onProgress?.('stale-tasks', 65);
	const staleTasks = scanStaleTasksAndInbox(plugin.app, {
		excludedPaths,
		ignoredPaths: orphanPrefs.ignoredPaths,
		ignoredFolders: orphanPrefs.ignoredFolders,
		ignoredTags: orphanPrefs.ignoredTags,
		staleTaskDays: healthPrefs.staleTaskDays,
		inboxFolders: healthPrefs.inboxFolders,
		watchRules: plugin.settings?.batchWatch?.rules ?? [],
	});

	opts.onProgress?.('duplicates', 75);
	const dupRes = await detectDuplicateNotes(plugin.app, plugin, {
		excludedPaths,
		ignoredPaths: orphanPrefs.ignoredPaths,
		ignoredFolders: orphanPrefs.ignoredFolders,
		ignoredTags: orphanPrefs.ignoredTags,
		signal: opts.signal,
		onProgress: (p) => opts.onProgress?.('duplicates', 75 + Math.round(p * 0.25)),
	});
	if (opts.signal?.aborted) {
		throw new DOMException('Aborted', 'AbortError');
	}

	const tagHygieneIssueCount = tagRes.tagFragments.length + tagRes.missingFrontmatter.length;
	const { score, breakdown } = calculateHealthScore(
		orphanRes.totalMarkdown,
		{
			duplicates: dupRes.pairs.length,
			orphans: orphanRes.items.length,
			brokenLinks: brokenLinks.length,
			tagHygiene: tagHygieneIssueCount,
			staleTasks: staleTasks.length,
		},
		dupRes.ragAvailable,
	);

	const totalIssues =
		dupRes.pairs.length +
		orphanRes.items.length +
		brokenLinks.length +
		tagHygieneIssueCount +
		staleTasks.length;

	opts.onProgress?.('done', 100);

	return {
		scannedAt: Date.now(),
		totalMarkdown: orphanRes.totalMarkdown,
		score,
		totalIssues,
		ragAvailable: dupRes.ragAvailable,
		duplicates: dupRes.pairs,
		orphans: orphanRes.items,
		brokenLinks,
		tagFragments: tagRes.tagFragments,
		tagFragmentSuggestions: tagRes.tagFragmentSuggestions,
		missingFrontmatter: tagRes.missingFrontmatter,
		staleTasks,
		breakdown,
	};
}

/**
 * healthScanner.ts
 *
 * LLM 호출 없이 로컬에서 5개 건강 지표를 스캔해 0~100점의 볼트 건강 점수와
 * 항목별 이슈 리스트를 생성하는 무료 진단 오케스트레이터.
 */

import type { App } from 'obsidian';
import type LuminaPlugin from '../../../main';
import { resolveVaultHealthPreferences, type HealthScanReport } from '../../../shared/types/health.types';
import { calculateHealthScore } from '../../../shared/utils/healthScoreUtils';
import {
	resolveEffectiveHealthIgnoredFolders,
	resolveOrphanPreferences,
} from '../../../shared/utils/orphanUtils';
import { scanOrphanNotes } from '../orphans/orphanScanner';
import { scanBrokenLinks } from './brokenLinkScanner';
import { detectDuplicateNotes } from './duplicateDetector';
import { scanStaleTasksAndInbox } from './staleTaskScanner';
import { scanTagHygiene } from './tagHygieneScanner';

export { calculateHealthScore };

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
	const effectiveIgnoredFolders = resolveEffectiveHealthIgnoredFolders(orphanPrefs);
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
		ignoredFolders: effectiveIgnoredFolders,
		ignoredTags: orphanPrefs.ignoredTags,
		excludedPaths,
	});
	if (opts.signal?.aborted) {
		throw new DOMException('Aborted', 'AbortError');
	}

	opts.onProgress?.('broken-links', 35);
	const brokenLinks = await scanBrokenLinks(plugin.app, {
		excludedPaths,
		ignoredFolders: effectiveIgnoredFolders,
		ignoredTags: orphanPrefs.ignoredTags,
		signal: opts.signal,
		onProgress: (p) => opts.onProgress?.('broken-links', 35 + Math.round(p * 0.15)),
	});
	if (opts.signal?.aborted) {
		throw new DOMException('Aborted', 'AbortError');
	}

	opts.onProgress?.('tags', 50);
	const tagRes = scanTagHygiene(plugin.app, {
		excludedPaths,
		ignoredFolders: effectiveIgnoredFolders,
		ignoredTags: orphanPrefs.ignoredTags,
		requiredFrontmatterKeys: healthPrefs.requiredFrontmatterKeys,
	});

	opts.onProgress?.('stale-tasks', 65);
	const staleTasks = scanStaleTasksAndInbox(plugin.app, {
		excludedPaths,
		ignoredPaths: orphanPrefs.ignoredPaths,
		ignoredFolders: effectiveIgnoredFolders,
		ignoredTags: orphanPrefs.ignoredTags,
		staleTaskDays: healthPrefs.staleTaskDays,
		inboxFolders: healthPrefs.inboxFolders,
		watchRules: plugin.settings?.batchWatch?.rules ?? [],
	});

	opts.onProgress?.('duplicates', 75);
	const dupRes = await detectDuplicateNotes(plugin.app, plugin, {
		excludedPaths,
		ignoredPaths: orphanPrefs.ignoredPaths,
		ignoredFolders: effectiveIgnoredFolders,
		ignoredTags: orphanPrefs.ignoredTags,
		signal: opts.signal,
		onProgress: (p) => opts.onProgress?.('duplicates', 75 + Math.round(p * 0.25)),
	});
	if (opts.signal?.aborted) {
		throw new DOMException('Aborted', 'AbortError');
	}

	const totalDuplicates = dupRes.totalPairs;
	const tagHygieneIssueCount = tagRes.tagFragments.length + tagRes.missingFrontmatter.length;
	const { score, breakdown } = calculateHealthScore(
		orphanRes.totalMarkdown,
		{
			duplicates: totalDuplicates,
			orphans: orphanRes.items.length,
			brokenLinks: brokenLinks.length,
			tagHygiene: tagHygieneIssueCount,
			staleTasks: staleTasks.length,
		},
		dupRes.ragAvailable,
	);

	const totalIssues =
		totalDuplicates +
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
		totalDuplicates,
		orphans: orphanRes.items,
		brokenLinks,
		tagFragments: tagRes.tagFragments,
		tagFragmentSuggestions: tagRes.tagFragmentSuggestions,
		missingFrontmatter: tagRes.missingFrontmatter,
		staleTasks,
		breakdown,
	};
}

/**
 * healthQuickUtils.ts
 *
 * 디스크 I/O 없이 메모리상의 `metadataCache`만으로 볼트 건강검진 경량 지표를 동기 집계합니다.
 * Smart Discovery 상단 요약 바에서 교차 의존성 없이 안전하게 호출합니다.
 */

import { App, TFile, normalizePath } from 'obsidian';
import { isExcluded } from './exclusions';
import {
	countOrphanNotesFast,
	hasAnyIgnoredTag,
	matchesAnyFolderPrefix,
	type FastOrphanCountOptions,
} from './orphanUtils';

/** 경량 건강 지표 요약 결과 */
export interface VaultHealthQuickSummary {
	orphanCount: number;
	brokenLinkCount: number;
	totalQuickIssues: number;
}

/**
 * `metadataCache.unresolvedLinks`를 순회해 고유한 깨진/미생성 링크 대상 수를 O(E)로 집계합니다.
 */
export function countBrokenLinksFast(
	app: App,
	excludedPaths: readonly string[] = [],
	ignoredFolders: readonly string[] = [],
	ignoredTags: readonly string[] = [],
): number {
	const unresolved = app?.metadataCache?.unresolvedLinks;
	if (!unresolved || typeof unresolved !== 'object') {
		return 0;
	}

	const fileByPath = new Map<string, TFile>();
	for (const file of app?.vault?.getMarkdownFiles?.() ?? []) {
		fileByPath.set(normalizePath(file.path), file);
	}
	const hasMarkdownIndex = fileByPath.size > 0;
	const hasLinkResolver = typeof app?.metadataCache?.getFirstLinkpathDest === 'function';

	const uniqueTargets = new Set<string>();
	for (const [sourceRaw, targets] of Object.entries(unresolved)) {
		if (!targets || typeof targets !== 'object') continue;
		const normSource = normalizePath(sourceRaw);
		if (isExcluded(normSource, [...excludedPaths])) continue;
		if (matchesAnyFolderPrefix(normSource, ignoredFolders)) continue;

		const sourceFile =
			fileByPath.get(normSource) ??
			(typeof app?.vault?.getAbstractFileByPath === 'function'
				? app.vault.getAbstractFileByPath(normSource)
				: null);
		if (hasMarkdownIndex && !(sourceFile instanceof TFile)) {
			continue;
		}
		if (
			ignoredTags.length > 0 &&
			sourceFile instanceof TFile &&
			hasAnyIgnoredTag(app, sourceFile, ignoredTags)
		) {
			continue;
		}

		for (const [targetRaw, count] of Object.entries(targets)) {
			if (typeof count === 'number' && count > 0) {
				const trimmed = targetRaw.trim();
				if (!trimmed) continue;
				if (hasLinkResolver) {
					const linkpath = (trimmed.split('|')[0] ?? trimmed).split('#')[0]?.trim() ?? '';
					if (linkpath && app.metadataCache.getFirstLinkpathDest(linkpath, normSource) instanceof TFile) {
						continue;
					}
				}
				uniqueTargets.add(trimmed);
			}
		}
	}

	return uniqueTargets.size;
}

/**
 * Smart Discovery 상단 바용 0-I/O 경량 건강 지표(고아노트 + 깨진 링크)를 동기 집계합니다.
 */
export function countVaultHealthQuickIssues(
	app: App,
	opts: FastOrphanCountOptions = {},
): VaultHealthQuickSummary {
	const orphanCount = countOrphanNotesFast(app, opts);
	const brokenLinkCount = countBrokenLinksFast(
		app,
		opts.excludedPaths ?? [],
		opts.ignoredFolders ?? [],
		opts.ignoredTags ?? [],
	);
	return {
		orphanCount,
		brokenLinkCount,
		totalQuickIssues: orphanCount + brokenLinkCount,
	};
}

/**
 * brokenLinkScanner.ts
 *
 * `metadataCache.unresolvedLinks` 기반으로 깨진/미생성 [[링크]]를 0-I/O로 집계하고
 * 로컬 파일명·별칭(aliases) 기반 1차 대체 후보를 제안합니다.
 * (무료 진단 단계에서는 절대 LLM이나 embed() API를 호출하지 않습니다.)
 */

import { App, TFile, normalizePath } from 'obsidian';
import type {
	BrokenLinkCandidate,
	BrokenLinkIssue,
} from '../../../shared/types/health.types';
import { isExcluded } from '../../../shared/utils/exclusions';
import { hasAnyIgnoredTag, matchesAnyFolderPrefix } from '../../../shared/utils/orphanUtils';

export interface BrokenLinkScanOptions {
	excludedPaths?: readonly string[];
	ignoredFolders?: readonly string[];
	ignoredTags?: readonly string[];
}

interface CandidateTargetInfo {
	path: string;
	basename: string;
	lowerBasename: string;
	lowerAliases: string[];
	tokens: Set<string>;
}

/** 위키링크 문자열에서 alias·heading을 제거한 순수 링크 경로 추출 (`dir/note#h|alias` -> `dir/note`) */
function extractRawLinkpath(rawTarget: string): string {
	const noAlias = rawTarget.split('|')[0] ?? rawTarget;
	const noHeading = noAlias.split('#')[0] ?? noAlias;
	return noHeading.trim();
}

/** 위키링크 문자열에서 순수 대상 노트명/경로 부분 추출 (`note#heading|alias` -> `note`) */
function extractTargetNoteName(rawTarget: string): string {
	const trimmed = extractRawLinkpath(rawTarget).replace(/\.md$/i, '');
	const lastSlash = trimmed.lastIndexOf('/');
	return lastSlash >= 0 ? trimmed.slice(lastSlash + 1).trim() : trimmed;
}

/** 비교용 토큰 분리 */
function tokenizeName(text: string): Set<string> {
	const parts = text
		.toLowerCase()
		.split(/[\s\-_./\\,;:()[\]{}"'`!?<>]+/)
		.filter((t) => t.length >= 2);
	return new Set(parts);
}

/** 두 문자열 간 정규화 편집거리 유사도 (0~1) */
function normalizedLevenshteinSimilarity(a: string, b: string): number {
	if (!a || !b) return 0;
	if (a === b) return 1;
	const lenA = a.length;
	const lenB = b.length;
	if (Math.max(lenA, lenB) > 80) return 0;

	const prev = new Array<number>(lenB + 1);
	const curr = new Array<number>(lenB + 1);
	for (let j = 0; j <= lenB; j++) prev[j] = j;

	for (let i = 1; i <= lenA; i++) {
		curr[0] = i;
		const ca = a.charCodeAt(i - 1);
		for (let j = 1; j <= lenB; j++) {
			const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
			curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
		}
		for (let j = 0; j <= lenB; j++) prev[j] = curr[j];
	}

	const maxLen = Math.max(lenA, lenB);
	return maxLen > 0 ? Math.max(0, 1 - prev[lenB] / maxLen) : 0;
}

/** 프론트매터 aliases 배열 추출 */
function extractAliases(frontmatter: Record<string, unknown> | undefined): string[] {
	if (!frontmatter) return [];
	const raw = frontmatter.aliases ?? frontmatter.alias;
	if (typeof raw === 'string') {
		return raw.trim() ? [raw.trim().toLowerCase()] : [];
	}
	if (Array.isArray(raw)) {
		return raw
			.filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
			.map((v) => v.trim().toLowerCase());
	}
	return [];
}

/** 로컬 파일명 및 aliases 기반 상위 3개 대체 노트 후보 계산 */
function findLocalCandidates(
	rawTarget: string,
	targets: readonly CandidateTargetInfo[],
): BrokenLinkCandidate[] {
	const cleanName = extractTargetNoteName(rawTarget);
	if (!cleanName) return [];
	const lowerQuery = cleanName.toLowerCase();
	const queryTokens = tokenizeName(cleanName);

	const scored: BrokenLinkCandidate[] = [];
	for (const candidate of targets) {
		if (
			candidate.lowerBasename === lowerQuery ||
			candidate.lowerAliases.includes(lowerQuery)
		) {
			scored.push({
				path: candidate.path,
				basename: candidate.basename,
				score: 0.98,
				reason: 'exact-alias',
			});
			continue;
		}

		const editSim = normalizedLevenshteinSimilarity(lowerQuery, candidate.lowerBasename);
		let tokenOverlap = 0;
		if (queryTokens.size > 0 && candidate.tokens.size > 0) {
			let shared = 0;
			for (const tok of queryTokens) {
				if (candidate.tokens.has(tok)) shared++;
			}
			tokenOverlap = shared / Math.max(queryTokens.size, candidate.tokens.size);
		}
		const containsBonus =
			candidate.lowerBasename.includes(lowerQuery) || lowerQuery.includes(candidate.lowerBasename)
				? 0.2
				: 0;
		const combined = Math.min(0.95, Math.max(editSim, tokenOverlap * 0.85) + containsBonus * 0.5);

		if (combined >= 0.48) {
			scored.push({
				path: candidate.path,
				basename: candidate.basename,
				score: Number(combined.toFixed(2)),
				reason: 'fuzzy-name',
			});
		}
	}

	return scored
		.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path))
		.slice(0, 3);
}

/**
 * 볼트 내 깨진/미생성 [[링크]] 목록과 참조 노트, 로컬 대체 후보를 스캔합니다.
 */
export function scanBrokenLinks(
	app: App,
	opts: BrokenLinkScanOptions = {},
): BrokenLinkIssue[] {
	const unresolved = app.metadataCache?.unresolvedLinks;
	if (!unresolved || typeof unresolved !== 'object') {
		return [];
	}

	const excludedPaths = opts.excludedPaths ? [...opts.excludedPaths] : [];
	const ignoredFolders = opts.ignoredFolders ?? [];
	const ignoredTags = opts.ignoredTags ?? [];

	// 후보 대상 마크다운 파일 인덱싱 및 소스 파일 태그 조회용 맵 구성
	const candidateTargets: CandidateTargetInfo[] = [];
	const fileByPath = new Map<string, TFile>();
	for (const file of app.vault?.getMarkdownFiles?.() ?? []) {
		const normPath = normalizePath(file.path);
		fileByPath.set(normPath, file);
		if (isExcluded(normPath, excludedPaths)) continue;
		const cache = app.metadataCache?.getFileCache?.(file);
		candidateTargets.push({
			path: normPath,
			basename: file.basename,
			lowerBasename: file.basename.toLowerCase(),
			lowerAliases: extractAliases(cache?.frontmatter),
			tokens: tokenizeName(file.basename),
		});
	}

	const grouped = new Map<string, { sources: Set<string>; count: number }>();
	const hasMarkdownIndex = fileByPath.size > 0;
	const hasLinkResolver = typeof app.metadataCache?.getFirstLinkpathDest === 'function';

	for (const [sourceRaw, targets] of Object.entries(unresolved)) {
		if (!targets || typeof targets !== 'object') continue;
		const normSource = normalizePath(sourceRaw);
		if (isExcluded(normSource, excludedPaths)) continue;
		if (matchesAnyFolderPrefix(normSource, ignoredFolders)) continue;

		const sourceFile =
			fileByPath.get(normSource) ??
			(typeof app.vault?.getAbstractFileByPath === 'function'
				? app.vault.getAbstractFileByPath(normSource)
				: null);
		// 볼트 파일 인덱스가 구축된 상태에서 삭제·미존재 소스 파일의 잔여 엔트리는 제외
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

		for (const [targetRaw, refCount] of Object.entries(targets)) {
			if (typeof refCount !== 'number' || refCount <= 0) continue;
			const targetLink = targetRaw.trim();
			if (!targetLink) continue;

			// metadataCache.unresolvedLinks 갱신 지연으로 일시 잔류한 정상 링크(실제 파일로 해석 가능) 제외
			if (hasLinkResolver) {
				const linkpath = extractRawLinkpath(targetLink);
				if (linkpath && app.metadataCache.getFirstLinkpathDest(linkpath, normSource) instanceof TFile) {
					continue;
				}
			}

			let entry = grouped.get(targetLink);
			if (!entry) {
				entry = { sources: new Set<string>(), count: 0 };
				grouped.set(targetLink, entry);
			}
			entry.sources.add(normSource);
			entry.count += refCount;
		}
	}

	const issues: BrokenLinkIssue[] = [];
	for (const [targetLink, data] of grouped.entries()) {
		const sourcePaths = Array.from(data.sources).sort((a, b) => a.localeCompare(b));
		issues.push({
			targetLink,
			sourcePaths,
			count: data.count,
			candidates: findLocalCandidates(targetLink, candidateTargets),
		});
	}

	issues.sort((a, b) => b.count - a.count || a.targetLink.localeCompare(b.targetLink));
	return issues;
}

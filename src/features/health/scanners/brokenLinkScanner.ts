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

/** 대용량 볼트 O(N×M) 스캔 부하 방지용 최대 fuzzy 후보 문서 수 (최근 수정 우선) */
const MAX_FUZZY_TARGETS = 2500;
/** fuzzy 탐색을 수행할 최대 깨진 링크 수 (참조 빈도 상위 우선, 나머지도 exact-alias는 제공) */
const MAX_FUZZY_ISSUES = 300;
/** 이벤트 루프 양보 주기 (깨진 링크 이슈 수 단위) */
const YIELD_CHUNK_SIZE = 25;
/** 편집거리 계산 최대 문자열 길이 */
const MAX_LEVENSHTEIN_LEN = 80;

export interface BrokenLinkScanOptions {
	excludedPaths?: readonly string[];
	ignoredFolders?: readonly string[];
	ignoredTags?: readonly string[];
	signal?: AbortSignal;
	onProgress?: (percent: number) => void;
}

interface CandidateTargetInfo {
	path: string;
	basename: string;
	lowerBasename: string;
	lowerAliases: string[];
	tokens: Set<string>;
	mtime: number;
}

/** 중단 신호가 활성화된 경우 AbortError를 발생시킵니다. */
function throwIfAborted(signal?: AbortSignal): void {
	if (signal?.aborted) {
		throw new DOMException('Aborted', 'AbortError');
	}
}

/** 다음 매크로태스크로 양보해 메인 스레드 UI 응답성을 유지합니다. */
function yieldToEventLoop(): Promise<void> {
	return new Promise((resolve) => {
		if (typeof window !== 'undefined' && typeof window.setTimeout === 'function') {
			window.setTimeout(resolve, 0);
		} else {
			setTimeout(resolve, 0);
		}
	});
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

/** 두 문자열 간 정규화 편집거리 유사도 (0~1, 재사용 DP 버퍼로 할당 최소화) */
function normalizedLevenshteinSimilarity(
	a: string,
	b: string,
	prevBuf: Uint16Array,
	currBuf: Uint16Array,
): number {
	if (!a || !b) return 0;
	if (a === b) return 1;
	const lenA = a.length;
	const lenB = b.length;
	if (Math.max(lenA, lenB) > MAX_LEVENSHTEIN_LEN) return 0;

	for (let j = 0; j <= lenB; j++) prevBuf[j] = j;

	for (let i = 1; i <= lenA; i++) {
		currBuf[0] = i;
		const ca = a.charCodeAt(i - 1);
		for (let j = 1; j <= lenB; j++) {
			const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
			const del = prevBuf[j] + 1;
			const ins = currBuf[j - 1] + 1;
			const sub = prevBuf[j - 1] + cost;
			currBuf[j] = del < ins ? (del < sub ? del : sub) : (ins < sub ? ins : sub);
		}
		for (let j = 0; j <= lenB; j++) prevBuf[j] = currBuf[j];
	}

	const maxLen = Math.max(lenA, lenB);
	return maxLen > 0 ? Math.max(0, 1 - prevBuf[lenB] / maxLen) : 0;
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

/** exactMap에 후보를 중복 경로 없이 등록합니다. */
function addToExactMap(
	exactMap: Map<string, CandidateTargetInfo[]>,
	key: string,
	candidate: CandidateTargetInfo,
): void {
	if (!key) return;
	const list = exactMap.get(key);
	if (!list) {
		exactMap.set(key, [candidate]);
		return;
	}
	if (!list.some((item) => item.path === candidate.path)) {
		list.push(candidate);
	}
}

/** 로컬 파일명 및 aliases 기반 상위 3개 대체 노트 후보 계산 */
function findLocalCandidates(
	rawTarget: string,
	exactMap: ReadonlyMap<string, CandidateTargetInfo[]>,
	fuzzyTargets: readonly CandidateTargetInfo[],
	allowFuzzy: boolean,
	prevBuf: Uint16Array,
	currBuf: Uint16Array,
): BrokenLinkCandidate[] {
	const cleanName = extractTargetNoteName(rawTarget);
	if (!cleanName) return [];
	const lowerQuery = cleanName.toLowerCase();
	const queryTokens = tokenizeName(cleanName);

	const scored: BrokenLinkCandidate[] = [];
	const matchedPaths = new Set<string>();

	const exactMatches = exactMap.get(lowerQuery);
	if (exactMatches) {
		for (const candidate of exactMatches) {
			matchedPaths.add(candidate.path);
			scored.push({
				path: candidate.path,
				basename: candidate.basename,
				score: 0.98,
				reason: 'exact-alias',
			});
		}
	}

	if (allowFuzzy) {
		for (const candidate of fuzzyTargets) {
			if (matchedPaths.has(candidate.path)) continue;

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

			// 무손실 길이 가지치기: 편집거리 상한이 임계값 또는 토큰 유사도보다 낮으면 계산 생략
			const minNeededEditSim = Math.max(0.48 - containsBonus * 0.5, tokenOverlap * 0.85);
			const maxLen = Math.max(lowerQuery.length, candidate.lowerBasename.length);
			const canWinByEdit =
				maxLen > 0 &&
				maxLen <= MAX_LEVENSHTEIN_LEN &&
				1 - Math.abs(lowerQuery.length - candidate.lowerBasename.length) / maxLen >=
					minNeededEditSim;
			const editSim = canWinByEdit
				? normalizedLevenshteinSimilarity(lowerQuery, candidate.lowerBasename, prevBuf, currBuf)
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
	}

	return scored
		.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path))
		.slice(0, 3);
}

/**
 * 볼트 내 깨진/미생성 [[링크]] 목록과 참조 노트, 로컬 대체 후보를 비동기로 스캔합니다.
 */
export async function scanBrokenLinks(
	app: App,
	opts: BrokenLinkScanOptions = {},
): Promise<BrokenLinkIssue[]> {
	throwIfAborted(opts.signal);
	const unresolved = app.metadataCache?.unresolvedLinks;
	if (!unresolved || typeof unresolved !== 'object') {
		opts.onProgress?.(100);
		return [];
	}

	const excludedPaths = opts.excludedPaths ? [...opts.excludedPaths] : [];
	const ignoredFolders = opts.ignoredFolders ?? [];
	const ignoredTags = opts.ignoredTags ?? [];

	// 후보 대상 마크다운 파일 인덱싱 및 소스 파일 태그 조회용 맵 구성
	const candidateTargets: CandidateTargetInfo[] = [];
	const exactMap = new Map<string, CandidateTargetInfo[]>();
	const fileByPath = new Map<string, TFile>();
	for (const file of app.vault?.getMarkdownFiles?.() ?? []) {
		const normPath = normalizePath(file.path);
		fileByPath.set(normPath, file);
		if (isExcluded(normPath, excludedPaths)) continue;
		const cache = app.metadataCache?.getFileCache?.(file);
		const info: CandidateTargetInfo = {
			path: normPath,
			basename: file.basename,
			lowerBasename: file.basename.toLowerCase(),
			lowerAliases: extractAliases(cache?.frontmatter),
			tokens: tokenizeName(file.basename),
			mtime: file.stat?.mtime ?? 0,
		};
		candidateTargets.push(info);
		addToExactMap(exactMap, info.lowerBasename, info);
		for (const alias of info.lowerAliases) {
			addToExactMap(exactMap, alias, info);
		}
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

	// 참조 빈도 내림차순으로 정렬한 뒤 상위 MAX_FUZZY_ISSUES개에만 fuzzy 탐색 적용
	const sortedEntries = Array.from(grouped.entries()).sort(
		([linkA, dataA], [linkB, dataB]) => dataB.count - dataA.count || linkA.localeCompare(linkB),
	);
	const fuzzyTargets =
		candidateTargets.length > MAX_FUZZY_TARGETS
			? [...candidateTargets].sort((a, b) => b.mtime - a.mtime).slice(0, MAX_FUZZY_TARGETS)
			: candidateTargets;
	const prevBuf = new Uint16Array(MAX_LEVENSHTEIN_LEN + 1);
	const currBuf = new Uint16Array(MAX_LEVENSHTEIN_LEN + 1);

	const issues: BrokenLinkIssue[] = [];
	const totalEntries = sortedEntries.length;
	for (let i = 0; i < totalEntries; i++) {
		const [targetLink, data] = sortedEntries[i];
		const sourcePaths = Array.from(data.sources).sort((a, b) => a.localeCompare(b));
		const allowFuzzy = i < MAX_FUZZY_ISSUES;
		issues.push({
			targetLink,
			sourcePaths,
			count: data.count,
			candidates: findLocalCandidates(
				targetLink,
				exactMap,
				fuzzyTargets,
				allowFuzzy,
				prevBuf,
				currBuf,
			),
		});

		if ((i + 1) % YIELD_CHUNK_SIZE === 0) {
			opts.onProgress?.(Math.round(((i + 1) / totalEntries) * 100));
			await yieldToEventLoop();
			throwIfAborted(opts.signal);
		}
	}

	opts.onProgress?.(100);
	return issues;
}

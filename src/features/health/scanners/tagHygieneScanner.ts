/**
 * tagHygieneScanner.ts
 *
 * 볼트 전체 태그 표기 파편화(#ai vs #AI, #meeting-note vs #meeting_notes 등)와
 * 필수 프론트매터 키 누락 노트를 0-I/O로 진단합니다.
 * - 기존 태그 유틸이 대소문자를 뭉개는 것과 달리, 원본 대소문자(raw casing)를 보존해 수집합니다.
 */

import { App, normalizePath } from 'obsidian';
import type {
	MissingFrontmatterItem,
	TagFragmentGroup,
	TagVariantInfo,
} from '../../../shared/types/health.types';
import { isExcluded } from '../../../shared/utils/exclusions';
import { normalizeFrontmatterTags } from '../../../shared/utils/frontmatterSanitizer';
import { matchesAnyFolderPrefix } from '../../../shared/utils/orphanUtils';
import { getParentFolder } from '../../../core/vault/safeFileMover';

export interface TagHygieneScanOptions {
	excludedPaths?: readonly string[];
	ignoredFolders?: readonly string[];
	requiredFrontmatterKeys?: readonly string[];
}

export interface TagHygieneScanResult {
	tagFragments: TagFragmentGroup[];
	missingFrontmatter: MissingFrontmatterItem[];
}

/**
 * 태그 문자열을 정규화 키로 변환합니다.
 * - 선행 `#` 제거 → 소문자 → 세그먼트별 `-`/`_` 통일 → 단순 영어 복수형 끝 `s` 제거
 */
export function toCanonicalTagKey(rawTag: string): string {
	const cleaned = rawTag.trim().replace(/^#+/, '').trim().toLowerCase();
	if (!cleaned) return '';

	return cleaned
		.split('/')
		.map((segment) => {
			const unified = segment.replace(/[_-]+/g, '-').replace(/^-+|-+$/g, '');
			if (unified.length >= 4 && unified.endsWith('s') && !unified.endsWith('ss')) {
				return unified.slice(0, -1);
			}
			return unified;
		})
		.filter((s) => s.length > 0)
		.join('/');
}

/** 프론트매터 키 값이 비어 있지 않고 유효한지 확인합니다. */
function hasNonEmptyFrontmatterValue(
	frontmatter: Record<string, unknown> | undefined,
	key: string,
): boolean {
	if (!frontmatter || !(key in frontmatter)) return false;
	const val = frontmatter[key];
	if (val === null || val === undefined) return false;
	if (typeof val === 'string') return val.trim().length > 0;
	if (Array.isArray(val)) {
		return val.some((item) =>
			typeof item === 'string' ? item.trim().length > 0 : item !== null && item !== undefined,
		);
	}
	return true;
}

/**
 * 볼트 내 태그 파편화 그룹과 필수 프론트매터 누락 노트를 스캔합니다.
 */
export function scanTagHygiene(
	app: App,
	opts: TagHygieneScanOptions = {},
): TagHygieneScanResult {
	const excludedPaths = opts.excludedPaths ? [...opts.excludedPaths] : [];
	const ignoredFolders = opts.ignoredFolders ?? [];
	const requiredKeys =
		opts.requiredFrontmatterKeys && opts.requiredFrontmatterKeys.length > 0
			? opts.requiredFrontmatterKeys.map((k) => k.trim()).filter((k) => k.length > 0)
			: ['tags'];

	const markdownFiles = app.vault?.getMarkdownFiles?.() ?? [];

	// canonicalKey -> rawVariant -> { count, files: Set<string> }
	const tagBuckets = new Map<string, Map<string, { count: number; files: Set<string> }>>();
	const missingFrontmatter: MissingFrontmatterItem[] = [];

	for (const file of markdownFiles) {
		const normPath = normalizePath(file.path);
		if (isExcluded(normPath, excludedPaths)) continue;
		if (matchesAnyFolderPrefix(normPath, ignoredFolders)) continue;

		const cache = app.metadataCache?.getFileCache?.(file);
		const fm = cache?.frontmatter as Record<string, unknown> | undefined;

		// 1. 원본 대소문자 보존 태그 수집 (프론트매터 + 인라인)
		const fileRawTags: string[] = [];
		for (const fmTag of normalizeFrontmatterTags(fm?.tags)) {
			const clean = fmTag.trim().replace(/^#+/, '').trim();
			if (clean) fileRawTags.push(clean);
		}
		for (const inline of cache?.tags ?? []) {
			if (inline && typeof inline.tag === 'string') {
				const clean = inline.tag.trim().replace(/^#+/, '').trim();
				if (clean) fileRawTags.push(clean);
			}
		}

		for (const rawTag of fileRawTags) {
			const canonical = toCanonicalTagKey(rawTag);
			if (!canonical) continue;

			let variantMap = tagBuckets.get(canonical);
			if (!variantMap) {
				variantMap = new Map();
				tagBuckets.set(canonical, variantMap);
			}
			let entry = variantMap.get(rawTag);
			if (!entry) {
				entry = { count: 0, files: new Set<string>() };
				variantMap.set(rawTag, entry);
			}
			entry.count += 1;
			entry.files.add(normPath);
		}

		// 2. 필수 프론트매터 키 누락 검사 (인라인 태그도 'tags' 충족으로 간주할지? YAML 위생 관점에서는 frontmatter.tags 기준)
		const missingKeys = requiredKeys.filter((key) => !hasNonEmptyFrontmatterValue(fm, key));
		if (missingKeys.length > 0) {
			missingFrontmatter.push({
				path: normPath,
				basename: file.basename,
				folder: getParentFolder(normPath),
				missingKeys,
				mtime: file.stat?.mtime ?? 0,
			});
		}
	}

	const tagFragments: TagFragmentGroup[] = [];
	for (const [canonicalKey, variantMap] of tagBuckets.entries()) {
		if (variantMap.size < 2) continue;

		const variants: TagVariantInfo[] = [];
		const affectedFilesSet = new Set<string>();
		let totalOccurrences = 0;

		for (const [tag, info] of variantMap.entries()) {
			const files = Array.from(info.files).sort((a, b) => a.localeCompare(b));
			for (const f of files) affectedFilesSet.add(f);
			totalOccurrences += info.count;
			variants.push({ tag, count: info.count, files });
		}

		// 빈도 내림차순 → 소문자 우선 → 알파벳 순 정렬
		variants.sort(
			(a, b) =>
				b.count - a.count ||
				(a.tag === a.tag.toLowerCase() ? -1 : b.tag === b.tag.toLowerCase() ? 1 : 0) ||
				a.tag.localeCompare(b.tag),
		);

		tagFragments.push({
			canonicalKey,
			variants,
			recommendedTag: variants[0].tag,
			totalOccurrences,
			affectedFiles: Array.from(affectedFilesSet).sort((a, b) => a.localeCompare(b)),
		});
	}

	tagFragments.sort(
		(a, b) => b.totalOccurrences - a.totalOccurrences || a.canonicalKey.localeCompare(b.canonicalKey),
	);
	missingFrontmatter.sort((a, b) => b.mtime - a.mtime || a.path.localeCompare(b.path));

	return { tagFragments, missingFrontmatter };
}

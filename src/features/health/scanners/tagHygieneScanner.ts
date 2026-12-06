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
import { hasAnyIgnoredTag, matchesAnyFolderPrefix } from '../../../shared/utils/orphanUtils';
import { getParentFolder } from '../../../core/vault/safeFileMover';

export interface TagHygieneScanOptions {
	excludedPaths?: readonly string[];
	ignoredFolders?: readonly string[];
	ignoredTags?: readonly string[];
	requiredFrontmatterKeys?: readonly string[];
}

export interface TagHygieneScanResult {
	tagFragments: TagFragmentGroup[];
	tagFragmentSuggestions: TagFragmentGroup[];
	missingFrontmatter: MissingFrontmatterItem[];
}

const SINGULAR_EXCEPTION_WORDS = new Set(['news']);

/**
 * 태그 문자열을 복수형 제거 없는 엄격 정규화 키로 변환합니다.
 * - 선행 `#` 제거 → 소문자 → 세그먼트별 `-`/`_` 통일
 */
export function toStrictTagKey(rawTag: string): string {
	const cleaned = rawTag.trim().replace(/^#+/, '').trim().toLowerCase();
	if (!cleaned) return '';

	return cleaned
		.split('/')
		.map((segment) => segment.replace(/[_-]+/g, '-').replace(/^-+|-+$/g, ''))
		.filter((s) => s.length > 0)
		.join('/');
}

/**
 * 태그 문자열을 정규화 키로 변환합니다.
 * - 선행 `#` 제거 → 소문자 → 세그먼트별 `-`/`_` 통일 → 단순 영어 복수형 끝 `s` 제거
 * - `-ss`, `-us`, `-sis` 어미 및 `news` 등 비복수 어휘는 끝 `s`를 유지합니다.
 */
export function toCanonicalTagKey(rawTag: string): string {
	const strictKey = toStrictTagKey(rawTag);
	if (!strictKey) return '';

	return strictKey
		.split('/')
		.map((unified) => {
			if (
				unified.length >= 4 &&
				unified.endsWith('s') &&
				!unified.endsWith('ss') &&
				!unified.endsWith('us') &&
				!unified.endsWith('sis') &&
				!SINGULAR_EXCEPTION_WORDS.has(unified)
			) {
				return unified.slice(0, -1);
			}
			return unified;
		})
		.join('/');
}

/**
 * 동일 그룹 내 변형 맵으로부터 `TagFragmentGroup` 레코드를 생성합니다.
 */
function buildTagFragmentGroup(
	canonicalKey: string,
	variantMap: ReadonlyMap<string, { count: number; files: Set<string> }>,
): TagFragmentGroup {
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

	return {
		canonicalKey,
		variants,
		recommendedTag: variants[0].tag,
		totalOccurrences,
		affectedFiles: Array.from(affectedFilesSet).sort((a, b) => a.localeCompare(b)),
	};
}

/** 단일 프론트매터 값이 비어 있지 않고 유효한지 확인합니다. */
function isNonEmptyFrontmatterFieldValue(val: unknown): boolean {
	if (val === null || val === undefined) return false;
	if (typeof val === 'string') return val.trim().length > 0;
	if (Array.isArray(val)) {
		return val.some((item) =>
			typeof item === 'string' ? item.trim().length > 0 : item !== null && item !== undefined,
		);
	}
	return true;
}

/** 프론트매터 키 값이 비어 있지 않고 유효한지 확인합니다. (`tags`는 단수 `tag` 키도 허용) */
function hasNonEmptyFrontmatterValue(
	frontmatter: Record<string, unknown> | undefined,
	key: string,
): boolean {
	if (!frontmatter) return false;
	if (key === 'tags') {
		return (
			('tags' in frontmatter && isNonEmptyFrontmatterFieldValue(frontmatter.tags)) ||
			('tag' in frontmatter && isNonEmptyFrontmatterFieldValue(frontmatter.tag))
		);
	}
	if (!(key in frontmatter)) return false;
	return isNonEmptyFrontmatterFieldValue(frontmatter[key]);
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
	const ignoredTags = opts.ignoredTags ?? [];
	const requiredKeys =
		opts.requiredFrontmatterKeys === undefined
			? ['tags']
			: opts.requiredFrontmatterKeys.map((k) => k.trim()).filter((k) => k.length > 0);

	const markdownFiles = app.vault?.getMarkdownFiles?.() ?? [];

	// canonicalKey(느슨한 키) -> rawVariant -> { count, files: Set<string> }
	const looseBuckets = new Map<string, Map<string, { count: number; files: Set<string> }>>();
	const missingFrontmatter: MissingFrontmatterItem[] = [];

	for (const file of markdownFiles) {
		const normPath = normalizePath(file.path);
		if (isExcluded(normPath, excludedPaths)) continue;
		if (matchesAnyFolderPrefix(normPath, ignoredFolders)) continue;
		if (hasAnyIgnoredTag(app, file, ignoredTags)) continue;

		const cache = app.metadataCache?.getFileCache?.(file);
		const fm = cache?.frontmatter;

		// 1. 원본 대소문자 보존 태그 수집 (프론트매터 tags/tag + 인라인)
		const fileRawTags: string[] = [];
		for (const fmTag of [
			...normalizeFrontmatterTags(fm?.tags),
			...normalizeFrontmatterTags(fm?.tag),
		]) {
			const clean = fmTag.trim().replace(/^#+/, '').trim();
			if (clean) fileRawTags.push(clean);
		}
		const inlineTags = (cache?.tags ?? [])
			.filter((inline) => inline && typeof inline.tag === 'string')
			.map((inline) => inline.tag.trim().replace(/^#+/, '').trim())
			.filter((clean) => clean.length > 0);
		for (const clean of inlineTags) {
			fileRawTags.push(clean);
		}

		for (const rawTag of fileRawTags) {
			const canonical = toCanonicalTagKey(rawTag);
			if (!canonical) continue;

			let variantMap = looseBuckets.get(canonical);
			if (!variantMap) {
				variantMap = new Map();
				looseBuckets.set(canonical, variantMap);
			}
			let entry = variantMap.get(rawTag);
			if (!entry) {
				entry = { count: 0, files: new Set<string>() };
				variantMap.set(rawTag, entry);
			}
			entry.count += 1;
			entry.files.add(normPath);
		}

		// 2. 필수 프론트매터 키 누락 검사 ('tags'는 YAML tags/tag뿐 아니라 본문 인라인 #태그가 있어도 충족으로 인정)
		const hasInlineTags = inlineTags.length > 0;
		const missingKeys = requiredKeys.filter((key) => {
			if (hasNonEmptyFrontmatterValue(fm, key)) return false;
			if (key === 'tags' && hasInlineTags) return false;
			return true;
		});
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
	const tagFragmentSuggestions: TagFragmentGroup[] = [];

	for (const [looseKey, variantMap] of looseBuckets.entries()) {
		if (variantMap.size < 2) continue;

		// 엄격 키(복수형 제거 없음)로 재분류해 확정 파편화와 복수형 추정 그룹 분리
		const strictSubBuckets = new Map<
			string,
			Map<string, { count: number; files: Set<string> }>
		>();
		for (const [rawTag, info] of variantMap.entries()) {
			const strictKey = toStrictTagKey(rawTag);
			if (!strictKey) continue;
			let subMap = strictSubBuckets.get(strictKey);
			if (!subMap) {
				subMap = new Map();
				strictSubBuckets.set(strictKey, subMap);
			}
			subMap.set(rawTag, info);
		}

		for (const [strictKey, subMap] of strictSubBuckets.entries()) {
			if (subMap.size >= 2) {
				tagFragments.push(buildTagFragmentGroup(strictKey, subMap));
			}
		}

		if (strictSubBuckets.size >= 2) {
			tagFragmentSuggestions.push(buildTagFragmentGroup(looseKey, variantMap));
		}
	}

	tagFragments.sort(
		(a, b) => b.totalOccurrences - a.totalOccurrences || a.canonicalKey.localeCompare(b.canonicalKey),
	);
	tagFragmentSuggestions.sort(
		(a, b) => b.totalOccurrences - a.totalOccurrences || a.canonicalKey.localeCompare(b.canonicalKey),
	);
	missingFrontmatter.sort((a, b) => b.mtime - a.mtime || a.path.localeCompare(b.path));

	return { tagFragments, tagFragmentSuggestions, missingFrontmatter };
}

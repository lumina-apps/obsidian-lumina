/**
 * frontmatterMerger.ts
 *
 * 중복 노트 병합 시 YAML 프론트매터를 LLM에 맡기지 않고 코드로 결정론적 병합하는 유틸리티.
 * - `tags` / `aliases` / `cssclasses`는 단복수 키·쉼표 문자열을 정규화해 대소문자 무시 합집합 처리
 * - 흡수 노트(B)의 제목은 `aliases`에 자동 편입 (동명 파일 중복 제외)
 * - B에만 있는 속성은 유실 없이 보존, 충돌하는 단일 속성은 유지 노트(A) 우선
 * - 자기 참조 위키링크(`[[A]]`, `[[B]]`)가 프론트매터 값으로 남지 않도록 정리
 */

import { normalizePath, parseYaml, stringifyYaml } from 'obsidian';
import { splitFrontmatterAndBody } from '../../../core/vault/vaultLlmHelper';
import { normalizeFrontmatterTags } from '../../../shared/utils/frontmatterSanitizer';

/** 결정론적 프론트매터 병합 결과 */
export interface DeterministicFrontmatterMergeResult {
	frontmatterBlock: string;
	keepBody: string;
	archiveBody: string;
	mergedAliasesAdded: string[];
}

/**
 * LLM이 본문 출력 선두에 우발적으로 생성한 `---` YAML 프론트매터 블록을 제거합니다.
 */
export function stripLeadingFrontmatter(markdown: string): string {
	if (!markdown) return markdown;
	const trimmedStart = markdown.replace(/^\s+/, '');
	const match = trimmedStart.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/);
	if (!match) return markdown;
	return trimmedStart.slice(match[0].length).replace(/^\r?\n+/, '');
}

/**
 * 선행 `---\n...\n---\n` 블록에서 내부 YAML 문자열만 추출합니다.
 */
function extractYamlInner(frontmatterBlock: string): string | null {
	if (!frontmatterBlock) return null;
	const match = frontmatterBlock.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?$/);
	if (match) return match[1];
	const emptyMatch = frontmatterBlock.match(/^---\r?\n---\r?\n?$/);
	if (emptyMatch) return '';
	return null;
}

/**
 * 프론트매터 객체로 안전하게 파싱합니다. 문법 오류 시 `ok: false`를 반환합니다.
 */
function tryParseFrontmatterObject(frontmatterBlock: string): {
	ok: boolean;
	data: Record<string, unknown>;
} {
	const inner = extractYamlInner(frontmatterBlock);
	if (inner === null) {
		return { ok: true, data: {} };
	}
	if (!inner.trim()) {
		return { ok: true, data: {} };
	}
	try {
		const parsed: unknown = parseYaml(inner);
		if (parsed === null || parsed === undefined) {
			return { ok: true, data: {} };
		}
		if (typeof parsed !== 'object' || Array.isArray(parsed)) {
			return { ok: false, data: {} };
		}
		return { ok: true, data: { ...(parsed as Record<string, unknown>) } };
	} catch {
		return { ok: false, data: {} };
	}
}

/**
 * 문자열 배열 또는 쉼표 구분 문자열 속성을 정제된 문자열 배열로 정규화합니다.
 */
function normalizeStringListProperty(raw: unknown): string[] {
	if (Array.isArray(raw)) {
		return raw
			.filter((v): v is string => typeof v === 'string')
			.map((v) => v.trim())
			.filter((v) => v.length > 0);
	}
	if (typeof raw === 'string') {
		return raw
			.split(',')
			.map((v) => v.trim())
			.filter((v) => v.length > 0);
	}
	return [];
}

/**
 * 대소문자 무시 중복 제거 합집합 (선행 배열의 표기를 우선 유지).
 */
function mergeUniqueCaseInsensitive(
	primary: readonly string[],
	secondary: readonly string[],
): string[] {
	const result: string[] = [];
	const seen = new Set<string>();
	for (const item of [...primary, ...secondary]) {
		const trimmed = item.trim();
		if (!trimmed) continue;
		const lower = trimmed.toLowerCase();
		if (seen.has(lower)) continue;
		seen.add(lower);
		result.push(trimmed);
	}
	return result;
}

function isStandaloneSelfWikiLink(value: string, selfBasenamesLower: ReadonlySet<string>): boolean {
	const match = value.trim().match(/^\[\[([^\]|#]+)(?:#[^\]|]+)?(?:\|[^\]]+)?\]\]$/);
	if (!match) return false;
	const target = normalizePath(match[1].trim()).replace(/\.md$/i, '').toLowerCase();
	const targetBase = target.split('/').pop() ?? target;
	return selfBasenamesLower.has(target) || selfBasenamesLower.has(targetBase);
}

/**
 * 프론트매터 속성값(문자열 또는 문자열 배열)에서 자기 자신(`A`/`B`)을 가리키는 단독 위키링크를 제거합니다.
 */
function sanitizeSelfReferencesInObject(
	obj: Record<string, unknown>,
	keepBasename: string,
	archiveBasename: string,
): void {
	const selfSet = new Set<string>([
		keepBasename.trim().toLowerCase(),
		archiveBasename.trim().toLowerCase(),
	]);
	const skipKeys = new Set(['tags', 'tag', 'aliases', 'alias', 'cssclasses', 'cssclass']);

	for (const [key, val] of Object.entries(obj)) {
		if (skipKeys.has(key)) continue;
		if (typeof val === 'string') {
			if (isStandaloneSelfWikiLink(val, selfSet)) {
				delete obj[key];
			}
		} else if (Array.isArray(val)) {
			const filtered = val.filter(
				(item) => !(typeof item === 'string' && isStandaloneSelfWikiLink(item, selfSet)),
			);
			if (filtered.length === 0 && val.length > 0) {
				delete obj[key];
			} else if (filtered.length !== val.length) {
				obj[key] = filtered;
			}
		}
	}
}

/**
 * 두 중복 노트의 YAML 프론트매터를 결정론적으로 병합하고 본문을 분리해 반환합니다.
 */
export function mergeFrontmatterDeterministically(opts: {
	keepRaw: string;
	archiveRaw: string;
	keepBasename: string;
	archiveBasename: string;
}): DeterministicFrontmatterMergeResult {
	const keepSplit = splitFrontmatterAndBody(opts.keepRaw);
	const archiveSplit = splitFrontmatterAndBody(opts.archiveRaw);

	const parsedKeep = tryParseFrontmatterObject(keepSplit.frontmatterBlock);
	const parsedArchive = tryParseFrontmatterObject(archiveSplit.frontmatterBlock);

	// 유지 노트(A)의 기존 YAML 파싱이 깨진 경우 데이터 훼손을 막기 위해 원본 블록 그대로 유지
	if (!parsedKeep.ok) {
		return {
			frontmatterBlock: keepSplit.frontmatterBlock,
			keepBody: keepSplit.body,
			archiveBody: archiveSplit.body,
			mergedAliasesAdded: [],
		};
	}

	const keepObj = parsedKeep.data;
	const archiveObj = parsedArchive.ok ? parsedArchive.data : {};

	const merged: Record<string, unknown> = {};

	// 1. 일반 속성 병합: A 우선, B에만 존재하는 키는 유실 없이 편입
	const specialKeys = new Set(['tags', 'tag', 'aliases', 'alias', 'cssclasses', 'cssclass']);
	for (const [k, v] of Object.entries(keepObj)) {
		if (!specialKeys.has(k) && v !== undefined) {
			merged[k] = v;
		}
	}
	for (const [k, v] of Object.entries(archiveObj)) {
		if (!specialKeys.has(k) && v !== undefined && !(k in merged)) {
			merged[k] = v;
		}
	}

	// 2. tags (+ tag 단수형) 합집합
	const keepTags = [
		...normalizeFrontmatterTags(keepObj.tags),
		...normalizeFrontmatterTags(keepObj.tag),
	];
	const archiveTags = [
		...normalizeFrontmatterTags(archiveObj.tags),
		...normalizeFrontmatterTags(archiveObj.tag),
	];
	const mergedTags = mergeUniqueCaseInsensitive(keepTags, archiveTags);
	if (mergedTags.length > 0) {
		merged.tags = mergedTags;
	}

	// 3. aliases (+ alias 단수형) 합집합 + 흡수 노트(B) 제목 편입 (동명 파일 중복 방지)
	const keepAliases = mergeUniqueCaseInsensitive(
		normalizeStringListProperty(keepObj.aliases),
		normalizeStringListProperty(keepObj.alias),
	);
	const archiveAliases = mergeUniqueCaseInsensitive(
		normalizeStringListProperty(archiveObj.aliases),
		normalizeStringListProperty(archiveObj.alias),
	);
	const keepLower = opts.keepBasename.trim().toLowerCase();
	const archiveTitle = opts.archiveBasename.trim();
	const extraArchiveTitle =
		archiveTitle && archiveTitle.toLowerCase() !== keepLower ? [archiveTitle] : [];

	const mergedAliases = mergeUniqueCaseInsensitive(keepAliases, [
		...archiveAliases,
		...extraArchiveTitle,
	]);
	if (mergedAliases.length > 0) {
		merged.aliases = mergedAliases;
	}

	const keepAliasSet = new Set(keepAliases.map((a) => a.toLowerCase()));
	const mergedAliasesAdded = mergedAliases.filter((a) => !keepAliasSet.has(a.toLowerCase()));

	// 4. cssclasses (+ cssclass 단수형) 합집합
	const keepCss = mergeUniqueCaseInsensitive(
		normalizeStringListProperty(keepObj.cssclasses),
		normalizeStringListProperty(keepObj.cssclass),
	);
	const archiveCss = mergeUniqueCaseInsensitive(
		normalizeStringListProperty(archiveObj.cssclasses),
		normalizeStringListProperty(archiveObj.cssclass),
	);
	const mergedCss = mergeUniqueCaseInsensitive(keepCss, archiveCss);
	if (mergedCss.length > 0) {
		merged.cssclasses = mergedCss;
	}

	// 5. 프론트매터 속성 내 자기 참조 위키링크 제거
	sanitizeSelfReferencesInObject(merged, opts.keepBasename, opts.archiveBasename);

	const keys = Object.keys(merged);
	if (keys.length === 0) {
		return {
			frontmatterBlock: '',
			keepBody: keepSplit.body,
			archiveBody: archiveSplit.body,
			mergedAliasesAdded,
		};
	}

	const yamlBody = stringifyYaml(merged).trimEnd();
	return {
		frontmatterBlock: `---\n${yamlBody}\n---\n`,
		keepBody: keepSplit.body,
		archiveBody: archiveSplit.body,
		mergedAliasesAdded,
	};
}

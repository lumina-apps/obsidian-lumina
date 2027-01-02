/**
 * LLM이 생성한 프론트매터 데이터(tags, description) 정제 공통 유틸리티.
 * FrontmatterManager와 BatchStudio의 프론트매터 레시피에서 공통 사용합니다.
 */

import { getAllTags, type App, type CachedMetadata } from 'obsidian';
import type { ResponseFormatOptions } from '../types/llm.types';

/** 프론트매터(tags, description) 생성용 공통 Structured Output 스키마 */
export const FRONTMATTER_RESPONSE_FORMAT: ResponseFormatOptions = {
	type: 'json_schema',
	jsonSchema: {
		name: 'frontmatter_metadata',
		description: 'Markdown note tags and one-sentence summary description',
		schema: {
			type: 'object',
			properties: {
				tags: {
					type: 'array',
					items: { type: 'string' },
				},
				description: { type: 'string' },
			},
			required: ['tags', 'description'],
			additionalProperties: false,
		},
		strict: true,
	},
};

const PLACEHOLDER_TAG_PATTERNS: readonly RegExp[] = [
	/^tag\d*$/i,
	/^example\d*$/i,
	/^placeholder\d*$/i,
	/^sample\d*$/i,
	/^keyword\d*$/i,
	/^topic\d*$/i,
	/^태그\d*$/,
	/^예시\d*$/,
	/^키워드\d*$/,
	/^<.*>$/,
];

const PLACEHOLDER_DESCRIPTIONS = new Set<string>([
	"one-sentence summary of the document's core content",
	'one-sentence summary of the document',
	'summary of the document',
]);

/** 정제된 LLM 프론트매터 생성 결과 */
export interface SanitizedFrontmatterData {
	tags: string[];
	description: string;
}

/** 프론트매터 정제 옵션 */
export interface SanitizeFrontmatterOptions {
	/** 통제 어휘 모드에서 허용할 볼트 기존 태그 목록 */
	allowedTags?: readonly string[];
}

/** 캐시 객체에서 선행 `#`을 제거한 태그 문자열을 추출합니다 (부분 모킹 환경 호환). */
function extractTagsFromCache(cache: CachedMetadata | null | undefined): string[] {
	if (!cache) return [];
	const tags: string[] = [];
	if (typeof getAllTags === 'function') {
		try {
			const all = getAllTags(cache);
			if (Array.isArray(all)) {
				for (const t of all) {
					if (typeof t === 'string') {
						const cleaned = t.trim().replace(/^#+/, '').trim();
						if (cleaned) tags.push(cleaned);
					}
				}
			}
		} catch {
			// 부분 목 객체에서는 아래 수동 추출 폴백으로 진행
		}
	}
	// 일부 테스트 모킹 환경의 getAllTags가 frontmatter.tags를 누락하는 경우까지 안전하게 병합
	tags.push(...normalizeFrontmatterTags(cache.frontmatter?.tags));
	if (Array.isArray(cache.tags)) {
		for (const item of cache.tags) {
			if (typeof item?.tag === 'string') {
				const cleaned = item.tag.trim().replace(/^#+/, '').trim();
				if (cleaned) tags.push(cleaned);
			}
		}
	}
	return tags;
}

/**
 * 볼트 전체 마크다운 노트에서 기존 태그 어휘 목록을 집계합니다.
 * - 대소문자 무시로 중복 제거하되 가장 많이 사용된 대표 표기(canonical casing)를 보존합니다.
 * - 빈도 내림차순, 동률 시 사전순으로 정렬해 반환합니다.
 */
export function collectVaultTagVocabulary(app: App | undefined): string[] {
	const files = app?.vault?.getMarkdownFiles?.() ?? [];
	const getFileCache = app?.metadataCache?.getFileCache;
	if (!getFileCache || files.length === 0) return [];

	const totalCounts = new Map<string, number>();
	const casingCounts = new Map<string, Map<string, number>>();

	for (const file of files) {
		const cache = getFileCache.call(app.metadataCache, file);
		const fileTags = extractTagsFromCache(cache);
		const seenInFile = new Set<string>();
		const seenVariantInFile = new Set<string>();

		for (const tag of fileTags) {
			const lower = tag.toLowerCase();
			if (!lower) continue;
			if (!seenInFile.has(lower)) {
				seenInFile.add(lower);
				totalCounts.set(lower, (totalCounts.get(lower) ?? 0) + 1);
			}
			if (!seenVariantInFile.has(tag)) {
				seenVariantInFile.add(tag);
				let variants = casingCounts.get(lower);
				if (!variants) {
					variants = new Map<string, number>();
					casingCounts.set(lower, variants);
				}
				variants.set(tag, (variants.get(tag) ?? 0) + 1);
			}
		}
	}

	const entries: Array<{ canonical: string; total: number }> = [];
	for (const [lower, total] of totalCounts.entries()) {
		const variants = casingCounts.get(lower);
		let bestTag = lower;
		let bestCount = -1;
		if (variants) {
			for (const [variant, count] of variants.entries()) {
				if (count > bestCount || (count === bestCount && variant.localeCompare(bestTag) < 0)) {
					bestTag = variant;
					bestCount = count;
				}
			}
		}
		entries.push({ canonical: bestTag, total });
	}

	return entries
		.sort((a, b) => b.total - a.total || a.canonical.localeCompare(b.canonical))
		.map((e) => e.canonical);
}

/**
 * LLM 프롬프트에 주입할 통제 어휘(볼트 기존 태그 제한) 지시 블록을 생성합니다.
 * 토큰 과다 소모를 방지하기 위해 빈도 상위 `maxPromptTags`개만 포함합니다.
 */
export function buildStrictTagPromptBlock(
	vaultTags: readonly string[],
	maxPromptTags = 150,
): string {
	const limited = vaultTags.slice(0, Math.max(1, maxPromptTags)).filter((t) => t.trim().length > 0);
	if (limited.length === 0) return '';
	return [
		'STRICT CONTROLLED VOCABULARY RULE FOR TAGS:',
		'- Choose tags ONLY from the <allowed_vault_tags> list below (exact spelling, without leading "#").',
		'- NEVER invent, translate, modify, or paraphrase tags outside <allowed_vault_tags>.',
		'- If none of the allowed tags fit the note, return an empty array [].',
		`<allowed_vault_tags>${limited.join(', ')}</allowed_vault_tags>`,
	].join('\n');
}

/**
 * LLM이 생성한 프론트매터 JSON 데이터에서 플레이스홀더·중복·선행 # 기호 등을 정제합니다.
 * `options.allowedTags`가 전달되면 볼트 기존 태그 목록에 존재하는 태그만 통과시키고 대표 표기로 정규화합니다.
 * 유효한 태그와 설명이 모두 없으면 null을 반환합니다.
 */
export function sanitizeGeneratedFrontmatterData(
	raw: unknown,
	options?: SanitizeFrontmatterOptions,
): SanitizedFrontmatterData | null {
	if (typeof raw !== 'object' || raw === null) {
		return null;
	}
	const record = raw as Record<string, unknown>;
	const rawTags = Array.isArray(record.tags) ? record.tags : [];
	const rawDesc = typeof record.description === 'string' ? record.description.trim() : '';

	let allowedMap: Map<string, string> | null = null;
	if (options?.allowedTags !== undefined) {
		allowedMap = new Map<string, string>();
		for (const rawAllowed of options.allowedTags) {
			const cleanAllowed = rawAllowed.trim().replace(/^#+/, '').trim();
			if (!cleanAllowed) continue;
			const lowerAllowed = cleanAllowed.toLowerCase();
			if (!allowedMap.has(lowerAllowed)) {
				allowedMap.set(lowerAllowed, cleanAllowed);
			}
		}
	}

	const cleanedTags: string[] = [];
	const seenLower = new Set<string>();

	for (const item of rawTags) {
		if (typeof item !== 'string') continue;
		const cleaned = item.trim().replace(/^#+/, '').trim();
		if (!cleaned) continue;
		if (PLACEHOLDER_TAG_PATTERNS.some((pattern) => pattern.test(cleaned))) continue;

		const lower = cleaned.toLowerCase();
		let finalTag = cleaned;
		if (allowedMap !== null) {
			const canonical = allowedMap.get(lower);
			if (!canonical) continue;
			finalTag = canonical;
		}
		if (seenLower.has(lower)) continue;
		seenLower.add(lower);
		cleanedTags.push(finalTag);
		if (cleanedTags.length >= 3) break;
	}

	const isPlaceholderDesc =
		!rawDesc ||
		/^<.*>$/.test(rawDesc) ||
		PLACEHOLDER_DESCRIPTIONS.has(rawDesc.toLowerCase());
	const description = isPlaceholderDesc ? '' : rawDesc;

	if (cleanedTags.length === 0 && !description) {
		return null;
	}

	return {
		tags: cleanedTags,
		description,
	};
}

/** 프론트매터의 tags 속성(배열 또는 쉼표/공백 구분 문자열)을 정규화된 문자열 배열로 변환합니다. */
export function normalizeFrontmatterTags(rawTags: unknown): string[] {
	if (Array.isArray(rawTags)) {
		return rawTags
			.filter((t): t is string => typeof t === 'string')
			.map((t) => t.trim().replace(/^#+/, '').trim())
			.filter((t) => t.length > 0);
	}
	if (typeof rawTags === 'string') {
		return rawTags
			.split(/[\s,]+/)
			.map((t) => t.trim().replace(/^#+/, '').trim())
			.filter((t) => t.length > 0);
	}
	return [];
}

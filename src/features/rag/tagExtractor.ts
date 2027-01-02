import type { SearchResult } from '../../shared/types/rag.types';

export interface TagScore {
	tag: string;
	score: number;
}

/** 검색 결과 본문에서 #태그를 추출합니다. 한글, 일본어, 한자(CJK) 지원. */
export function extractBodyTags(results: SearchResult[]): TagScore[] {
	const tagMap = new Map<string, number>();
	const tagRegex = /(?:^|[ \t\n\r])#([a-zA-Z\uAC00-\uD7AF\u4E00-\u9FFF\u3040-\u30FF][a-zA-Z0-9\uAC00-\uD7AF\u4E00-\u9FFF\u3040-\u30FF_/-]*)/g;

	for (const result of results) {
		const text = result.chunk.text;
		let match: RegExpExecArray | null;
		tagRegex.lastIndex = 0;

		const rawScore = result.rawVectorScore ?? (result.vectorScore && result.vectorScore > 0 ? result.vectorScore : result.score);
		const effectiveScore = Math.min(1, Math.max(0, rawScore));

		const seenInChunk = new Set<string>();
		while ((match = tagRegex.exec(text)) !== null) {
			const cleaned = '#' + match[1].trim();
			if (cleaned.length <= 1 || seenInChunk.has(cleaned)) continue;
			seenInChunk.add(cleaned);
			tagMap.set(cleaned, (tagMap.get(cleaned) || 0) + effectiveScore);
		}
	}
	return Array.from(tagMap.entries())
		.map(([tag, score]) => ({ tag, score: Math.min(1, score) }))
		.sort((a, b) => b.score - a.score)
		.slice(0, 10);
}

/** 추천 태그 수집 인터페이스. 메타데이터 캐시 접근을 위해 외부 주입. */
export interface TagCollectorInput {
	results: SearchResult[];
	metadataCache: {
		getCache(path: string): {
			frontmatter?: Record<string, unknown>;
			tags?: { tag: string }[];
		} | null;
	};
	activeFilePath: string | null;
	/** true면 폴더명·기타 프론트매터 속성 기반 합성 태그를 제외하고 실제 볼트 태그만 추천 */
	strictVaultTags?: boolean;
}

/** 유사 문서의 메타데이터로부터 현재 활성 파일에 유용한 새로운 추천 태그를 생성합니다. */
export function collectRecommendedTags(input: TagCollectorInput): TagScore[] {
	const { results, metadataCache, activeFilePath } = input;
	
	// 현재 활성 파일에 이미 있는 태그 수집 (추천에서 제외 대상)
	const activeTags = new Set<string>();
	if (activeFilePath) {
		const ownCache = metadataCache.getCache(activeFilePath);
		if (ownCache) {
			if (ownCache.frontmatter?.tags) {
				const fmTags = Array.isArray(ownCache.frontmatter.tags) ? ownCache.frontmatter.tags : [ownCache.frontmatter.tags];
				for (const rawTag of fmTags) {
					const tagStr = typeof rawTag === 'string' ? rawTag.trim() : String(rawTag).trim();
					if (!tagStr) continue;
					const tag = tagStr.startsWith('#') ? tagStr : '#' + tagStr;
					activeTags.add(tag.toLowerCase());
				}
			}
			if (ownCache.tags) {
				for (const t of ownCache.tags) {
					const tag = t.tag.startsWith('#') ? t.tag : '#' + t.tag;
					activeTags.add(tag.toLowerCase());
				}
			}
		}
	}

	const tagScoreMap = new Map<string, number>();
	const bodyTagScores = extractBodyTags(results);
	for (const t of bodyTagScores) {
		tagScoreMap.set(t.tag, t.score);
	}

	// 유사 문서의 프론트매터/캐시 태그 및 (비엄격 모드일 때만) 경로·기타 속성 합성 태그 수집
	const strictVaultTags = Boolean(input.strictVaultTags);
	for (const result of results) {
		const effectiveScore = result.rawVectorScore ?? (result.vectorScore && result.vectorScore > 0 ? result.vectorScore : result.score);
		if (!strictVaultTags) {
			collectPathTags(result.chunk.path, effectiveScore, tagScoreMap);
		}

		const cache = metadataCache.getCache(result.chunk.path);
		if (!cache) continue;

		collectFrontmatterTags(cache.frontmatter, effectiveScore, tagScoreMap);
		collectCachedBodyTags(cache.tags, effectiveScore, tagScoreMap);
		if (!strictVaultTags) {
			collectExtraFrontmatterTags(cache.frontmatter, effectiveScore, tagScoreMap);
		}
	}

	// 현재 활성 파일에 이미 존재하는 태그는 추천 목록에서 제외
	return Array.from(tagScoreMap.entries())
		.filter(([tag]) => !activeTags.has(tag.toLowerCase()))
		.map(([tag, score]) => ({ tag, score: Math.min(1, Math.max(0, score)) }))
		.sort((a, b) => b.score - a.score)
		.slice(0, 5);
}

function collectFrontmatterTags(
	frontmatter: Record<string, unknown> | undefined,
	baseScore: number,
	map: Map<string, number>,
): void {
	if (!frontmatter?.tags) return;
	const fmTags = Array.isArray(frontmatter.tags) ? frontmatter.tags : [frontmatter.tags];
	for (const rawTag of fmTags) {
		const tagStr = typeof rawTag === 'string' ? rawTag : String(rawTag);
		if (!tagStr.trim()) continue;
		const tag = tagStr.startsWith('#') ? tagStr : '#' + tagStr;
		const existing = map.get(tag);
		const score = baseScore * 0.7;
		map.set(tag, Math.max(existing || 0, Math.min(1, score)));
	}
}

function collectCachedBodyTags(
	tags: { tag: string }[] | undefined,
	baseScore: number,
	map: Map<string, number>
): void {
	if (!tags) return;
	for (const t of tags) {
		const tag = t.tag.startsWith('#') ? t.tag : '#' + t.tag;
		const existing = map.get(tag) || 0;
		map.set(tag, Math.max(existing, Math.min(1, baseScore * 0.8)));
	}
}

function collectExtraFrontmatterTags(
	frontmatter: Record<string, unknown> | undefined,
	baseScore: number,
	map: Map<string, number>
): void {
	if (!frontmatter || frontmatter.tags) return;
	
	const altKeys = ['tag', 'category', 'categories', 'type', 'types', 'topic', 'topics', 'keyword', 'keywords'];
	for (const key of altKeys) {
		const val = frontmatter[key];
		if (typeof val === 'string' && val.trim()) {
			const tag = '#' + val.trim().replace(/\s+/g, '-');
			const existing = map.get(tag) || 0;
			map.set(tag, Math.max(existing, Math.min(1, baseScore * 0.5)));
		} else if (Array.isArray(val)) {
			for (const item of val) {
				if (typeof item === 'string' && item.trim()) {
					const tag = '#' + item.trim().replace(/\s+/g, '-');
					const existing = map.get(tag) || 0;
					map.set(tag, Math.max(existing, Math.min(1, baseScore * 0.5)));
				}
			}
		}
	}
}

function collectPathTags(
	path: string,
	baseScore: number,
	map: Map<string, number>
): void {
	const pathParts = path.replace(/\.md$/, '').split('/');
	// 마지막 부분은 파일명이므로 제외하고 디렉토리 경로만 태그로 추천
	const dirParts = pathParts.slice(0, -1);
	for (const part of dirParts) {
		const cleanPart = part.trim().replace(/\s+/g, '-');
		if (cleanPart.length >= 2 && cleanPart.length <= 30) {
			const tag = '#' + cleanPart;
			const existing = map.get(tag) || 0;
			map.set(tag, Math.max(existing, Math.min(1, baseScore * 0.35)));
		}
	}
}
/**
 * captureLinkSuggester.ts
 *
 * Phase 1 위키링크 & 무료 연관 노트 힌트 계산기.
 * - 결정론적 자동 위키링크: `autoLinker.calculateAutoLinksForDraft` 사용 (API 비용 0원)
 * - Free 유저 연관 노트 힌트: `oramaDb.searchFulltext` (BM25 로컬 검색) 또는 제목/태그 토큰 매칭만 사용
 *   (절대 `indexer.embed()`를 호출하지 않아 BYOK 클라우드 임베딩 과금이 발생하지 않음)
 */

import { TFile, normalizePath, type App } from 'obsidian';
import type LuminaPlugin from '../../../main';
import { calculateAutoLinksForDraft } from '../../../core/mcp/server/handlers/utils/autoLinker';
import { getActiveProject } from '../../../core/store/projectStore';
import type {
	ExtractedSourcePayload,
	SemanticLinkSuggestion,
} from '../../../shared/types/capture.types';
import {
	LUMINA_LINKS_END_MARKER,
	LUMINA_LINKS_START_MARKER,
} from '../templates/customTemplateResolver';
import { isExcluded, isIncluded } from '../../../shared/utils/exclusions';
import { mergeExcludedPathsWithHistory } from '../../../shared/utils/historyPathUtils';
import { collectNormalizedTagsForFile } from '../../../shared/utils/orphanUtils';

const STOP_WORDS = new Set([
	'the', 'and', 'for', 'with', 'that', 'this', 'from', 'are', 'was', 'were',
	'have', 'has', 'not', 'but', 'you', 'your', 'can', 'will', 'about', 'into',
	'있는', '하는', '그리고', '대한', '통해', '에서', '으로', '입니다', '있다', '한다',
]);

function buildProjectPathPredicate(plugin: LuminaPlugin): {
	isPathAllowed: (path: string) => boolean;
	allowedPaths: string[] | null;
} {
	const project = getActiveProject();
	const includedPaths = project?.ragIncludedPaths ?? [];
	const excludedPaths = mergeExcludedPathsWithHistory(
		project?.ragExcludedPaths ?? [],
		plugin.settings?.chat?.historyPath,
	);

	const isPathAllowed = (path: string) =>
		isIncluded(path, includedPaths) && !isExcluded(path, excludedPaths);

	return { isPathAllowed, allowedPaths: null };
}

/**
 * 초안 본문에 볼트 내 기존 노트 제목 및 별칭(aliases) 기반의 `[[위키링크]]`를 결정론적으로 적용합니다.
 */
export function applyDeterministicWikiLinks(
	app: App,
	plugin: LuminaPlugin,
	markdownBody: string,
	noteTitle?: string,
): { newContent: string; linksAdded: number } {
	const { isPathAllowed } = buildProjectPathPredicate(plugin);
	return calculateAutoLinksForDraft(app, markdownBody, {
		excludeBasename: noteTitle,
		isPathAllowed,
	});
}

function extractKeywords(title: string, bodyText: string, maxTerms = 8): string[] {
	const combined = `${title} ${bodyText.slice(0, 1500)}`.toLowerCase();
	const tokens = combined
		.split(/[\s\-_./\\,;:()[\]{}"'`!?<>|#*~=+]+/)
		.map((tok) => tok.trim())
		.filter((tok) => tok.length >= 2 && !STOP_WORDS.has(tok) && !/^\d+$/.test(tok));

	const freq = new Map<string, number>();
	for (const tok of tokens) {
		freq.set(tok, (freq.get(tok) ?? 0) + 1);
	}

	return Array.from(freq.entries())
		.sort((a, b) => b[1] - a[1])
		.slice(0, maxTerms)
		.map(([tok]) => tok);
}

/**
 * LLM 프롬프트에 힌트로 전달할 볼트 내 노트 제목 목록을 선별합니다.
 * - 프로젝트 포함/제외 경로 및 chatHistory를 필터링한 뒤
 * - 소스 키워드와의 겹침 수 내림차순 → 최근 수정일(`stat.mtime`) 내림차순 → 이름순으로 정렬합니다.
 */
export function selectPromptVaultNoteTitles(
	app: App,
	plugin: LuminaPlugin,
	payloads: readonly ExtractedSourcePayload[],
	limit: number = 40,
): string[] {
	if (limit <= 0) return [];
	const { isPathAllowed } = buildProjectPathPredicate(plugin);
	const allMdFiles = app.vault?.getMarkdownFiles?.() ?? [];
	const allowedFiles = allMdFiles.filter((f) => isPathAllowed(f.path));
	if (allowedFiles.length === 0) return [];

	const combinedTitle = payloads.map((p) => p.title).join(' ');
	const combinedBody = payloads.map((p) => p.text.slice(0, 500)).join(' ');
	const keywordSet = new Set(extractKeywords(combinedTitle, combinedBody, 16));

	const ranked = allowedFiles.map((file) => {
		let overlap = 0;
		if (keywordSet.size > 0) {
			const titleTokens = file.basename
				.toLowerCase()
				.split(/[\s\-_./\\,;:()[\]{}"'`!?]+/)
				.filter((tok) => tok.length >= 2);
			for (const tok of titleTokens) {
				if (keywordSet.has(tok)) overlap++;
			}
		}
		const mtime = typeof file.stat?.mtime === 'number' ? file.stat.mtime : 0;
		return { basename: file.basename, overlap, mtime };
	});

	ranked.sort((a, b) => {
		if (b.overlap !== a.overlap) return b.overlap - a.overlap;
		if (b.mtime !== a.mtime) return b.mtime - a.mtime;
		return a.basename.localeCompare(b.basename);
	});

	const seen = new Set<string>();
	const selected: string[] = [];
	for (const entry of ranked) {
		if (seen.has(entry.basename)) continue;
		seen.add(entry.basename);
		selected.push(entry.basename);
		if (selected.length >= limit) break;
	}
	return selected;
}

/**
 * Free 티어용 연관 노트 발견 개수 힌트를 산출합니다.
 * - 절대 `plugin.indexer.embed()`를 호출하지 않습니다 (BYOK API 비용 0원).
 * - 1순위: 로드된 `oramaDb.searchFulltext` (BM25 로컬 검색)
 * - 2순위: 볼트 마크다운 파일 제목 + 태그 토큰 매칭 폴백
 */
export async function estimateRelatedNotesHintFree(
	app: App,
	plugin: LuminaPlugin,
	title: string,
	bodyText: string,
	maxResults: number = 10,
): Promise<number> {
	const keywords = extractKeywords(title, bodyText, 8);
	if (keywords.length === 0) return 0;

	const { isPathAllowed } = buildProjectPathPredicate(plugin);
	const allMdFiles = app.vault?.getMarkdownFiles?.() ?? [];
	const allowedFiles = allMdFiles.filter((f) => isPathAllowed(f.path));
	if (allowedFiles.length === 0) return 0;

	const allowedPathSet = new Set(allowedFiles.map((f) => normalizePath(f.path)));
	const indexer = plugin.indexer;

	// 1순위: 메모리에 로드된 Orama BM25 전문 검색 (임베딩 API 호출 없음)
	if (indexer && indexer.isLoaded && !indexer.indexing && indexer.oramaDb) {
		try {
			const allowedList = Array.from(allowedPathSet);
			const shortQuery = keywords.slice(0, 6).join(' ');
			const hits = await indexer.oramaDb.searchFulltext(shortQuery, 25, allowedList);
			if (hits.length > 0) {
				const parentPathById = new Map<string, string>();
				for (const parent of indexer.indexedParentChunks ?? []) {
					parentPathById.set(parent.id, normalizePath(parent.path));
				}
				const uniquePaths = new Set<string>();
				for (const hit of hits) {
					const path = parentPathById.get(hit.parentId);
					if (path && allowedPathSet.has(path)) {
						uniquePaths.add(path);
						if (uniquePaths.size >= maxResults) break;
					}
				}
				if (uniquePaths.size > 0) {
					return uniquePaths.size;
				}
			}
		} catch {
			// Orama 미초기화/조회 오류 시 아래 메타데이터 토큰 매칭으로 안전 폴백
		}
	}

	// 2순위: 제목 + 태그 토큰 매칭 폴백 (로컬 메모리 연산)
	const keywordSet = new Set(keywords);
	let matchCount = 0;

	for (const file of allowedFiles) {
		const titleTokens = file.basename
			.toLowerCase()
			.split(/[\s\-_./\\,;:()[\]{}"'`!?]+/)
			.filter((tok) => tok.length >= 2);
		const tags = collectNormalizedTagsForFile(app, file);
		let overlap = 0;

		for (const tok of titleTokens) {
			if (keywordSet.has(tok)) overlap++;
		}
		for (const tag of tags) {
			const cleanTag = tag.replace(/^#/, '').toLowerCase();
			if (keywordSet.has(cleanTag)) overlap++;
		}

		if (overlap >= 1) {
			matchCount++;
			if (matchCount >= maxResults) break;
		}
	}

	return matchCount;
}

function extractExistingWikilinkTargets(markdown: string): Set<string> {
	const targets = new Set<string>();
	const regex = /\[\[([^\]|#]+)(?:[|#][^\]]*)?\]\]/g;
	let match: RegExpExecArray | null;
	while ((match = regex.exec(markdown)) !== null) {
		const raw = match[1].trim().replace(/\.md$/i, '').toLowerCase();
		if (raw) {
			targets.add(raw);
			const base = raw.split('/').pop();
			if (base) targets.add(base);
		}
	}
	return targets;
}

function cleanSnippet(rawText: string): string {
	const compact = rawText.replace(/\s+/g, ' ').trim();
	if (compact.length <= 140) return compact;
	return `${compact.slice(0, 137)}...`;
}

/**
 * Pro 전용 의미 기반 연관 노트 추천 목록을 생성합니다.
 * - 1순위: `!indexer.isLoaded` 시 `loadExistingIndex()` 가드 후 `indexer.embed()` 1회 + `oramaDb.search()`
 * - 2순위: RAG 미사용·미인덱싱·임베딩 실패 시 볼트 제목·태그 토큰 매칭 폴백
 */
export async function suggestSemanticRelatedNotesPro(
	app: App,
	plugin: LuminaPlugin,
	title: string,
	bodyText: string,
	options?: { topK?: number; signal?: AbortSignal },
): Promise<SemanticLinkSuggestion[]> {
	const topK = options?.topK ?? 6;
	const { isPathAllowed } = buildProjectPathPredicate(plugin);
	const allMdFiles = app.vault?.getMarkdownFiles?.() ?? [];
	const allowedByNormPath = new Map<string, TFile>();

	const titleLower = title.trim().normalize('NFC').toLowerCase();
	const alreadyLinked = extractExistingWikilinkTargets(bodyText);

	for (const f of allMdFiles) {
		if (!isPathAllowed(f.path)) continue;
		const baseLower = f.basename.trim().normalize('NFC').toLowerCase();
		if (titleLower && baseLower === titleLower) continue;
		if (alreadyLinked.has(baseLower)) continue;
		allowedByNormPath.set(normalizePath(f.path), f);
	}
	if (allowedByNormPath.size === 0) return [];

	const indexer = plugin.indexer;

	// 1순위: RAG 벡터 유사도 검색
	if (indexer && !options?.signal?.aborted) {
		try {
			if (!indexer.isLoaded && !indexer.indexing && typeof indexer.loadExistingIndex === 'function') {
				await indexer.loadExistingIndex();
			}

			if (
				indexer.isLoaded &&
				!indexer.indexing &&
				indexer.oramaDb &&
				typeof indexer.embed === 'function'
			) {
				const embedQuery = `${title}\n${bodyText.slice(0, 1200)}`.trim();
				const vectors = await indexer.embed([embedQuery], options?.signal);
				const queryVec = vectors?.[0];

				if (queryVec && queryVec.length > 0 && !options?.signal?.aborted) {
					const allowedPaths = Array.from(allowedByNormPath.keys());
					const hits = await indexer.oramaDb.search(queryVec, topK * 4, allowedPaths);

					const parentSnippetById = new Map<string, string>();
					for (const p of indexer.indexedParentChunks ?? []) {
						if (!parentSnippetById.has(p.id) && p.text) {
							parentSnippetById.set(p.id, cleanSnippet(p.text));
						}
					}

					const bestByPath = new Map<string, { score: number; snippet: string }>();
					for (const hit of hits) {
						const rawPath = hit.activeDocument?.path;
						if (typeof rawPath !== 'string') continue;
						const normPath = normalizePath(rawPath);
						if (!allowedByNormPath.has(normPath)) continue;

						const parentId = typeof hit.activeDocument?.parentId === 'string'
							? hit.activeDocument.parentId
							: '';
						const chunkText = typeof hit.activeDocument?.text === 'string'
							? hit.activeDocument.text
							: '';
						const snippet = parentSnippetById.get(parentId) ?? cleanSnippet(chunkText);

						const prev = bestByPath.get(normPath);
						if (!prev || hit.score > prev.score) {
							bestByPath.set(normPath, { score: hit.score, snippet });
						}
					}

					if (bestByPath.size > 0) {
						const results: SemanticLinkSuggestion[] = [];
						for (const [normPath, info] of Array.from(bestByPath.entries())
							.sort((a, b) => b[1].score - a[1].score)
							.slice(0, topK)) {
							const file = allowedByNormPath.get(normPath);
							if (!file) continue;
							const clampedScore = Math.max(0, Math.min(1, info.score));
							results.push({
								path: file.path,
								basename: file.basename,
								score: clampedScore,
								snippet: info.snippet,
								selected: clampedScore >= 0.45,
								source: 'rag',
							});
						}
						return results;
					}
				}
			}
		} catch {
			// RAG 검색 또는 임베딩 실패 시 아래 메타데이터 토큰 매칭으로 안전 폴백
		}
	}

	// 2순위: 제목 + 태그 토큰 매칭 폴백
	const keywords = extractKeywords(title, bodyText, 10);
	if (keywords.length === 0) return [];
	const keywordSet = new Set(keywords);

	const scored: SemanticLinkSuggestion[] = [];
	for (const file of allowedByNormPath.values()) {
		const titleTokens = file.basename
			.toLowerCase()
			.split(/[\s\-_./\\,;:()[\]{}"'`!?]+/)
			.filter((tok) => tok.length >= 2);
		const tags = collectNormalizedTagsForFile(app, file);

		let matches = 0;
		for (const tok of titleTokens) {
			if (keywordSet.has(tok)) matches += 1.5;
		}
		for (const tag of tags) {
			const cleanTag = tag.replace(/^#/, '').toLowerCase();
			if (keywordSet.has(cleanTag)) matches += 1;
		}

		if (matches > 0) {
			const score = Math.min(0.95, matches / Math.max(3, keywords.length * 0.6));
			scored.push({
				path: file.path,
				basename: file.basename,
				score,
				snippet: tags.length > 0 ? tags.slice(0, 4).join(' ') : file.path,
				selected: score >= 0.5,
				source: 'metadata',
			});
		}
	}

	return scored.sort((a, b) => b.score - a.score).slice(0, topK);
}

/**
 * 검수 UI에서 선택된 관련 노트 목록을 본문 하단의 `## <headingTitle>` 섹션 또는 커스텀 `{{links}}` 마커 구간으로 동기화합니다.
 */
export function syncRelatedNotesSection(
	bodyMarkdown: string,
	selectedBasenames: readonly string[],
	headingTitle: string,
): string {
	const unique = Array.from(new Set(selectedBasenames.map((b) => b.trim()).filter(Boolean)));
	const linksBlock = unique.map((name) => `- [[${name}]]`).join('\n');

	// 커스텀 템플릿 `{{links}}` 마커가 존재하는 경우 해당 위치를 제자리 갱신 (중복 ## Related Notes 생성 방지)
	const startMarkerIdx = bodyMarkdown.indexOf(LUMINA_LINKS_START_MARKER);
	const endMarkerIdx =
		startMarkerIdx !== -1
			? bodyMarkdown.indexOf(LUMINA_LINKS_END_MARKER, startMarkerIdx + LUMINA_LINKS_START_MARKER.length)
			: -1;
	if (startMarkerIdx !== -1 && endMarkerIdx !== -1) {
		const before = bodyMarkdown.slice(0, startMarkerIdx);
		const after = bodyMarkdown.slice(endMarkerIdx + LUMINA_LINKS_END_MARKER.length);
		const replacement = linksBlock
			? `${LUMINA_LINKS_START_MARKER}\n${linksBlock}\n${LUMINA_LINKS_END_MARKER}`
			: `${LUMINA_LINKS_START_MARKER}\n${LUMINA_LINKS_END_MARKER}`;
		return `${before}${replacement}${after}`.trimEnd();
	}

	const cleanHeading = headingTitle.trim() || 'Related Notes';
	const lines = bodyMarkdown.split(/\r?\n/);
	const escaped = cleanHeading.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
	const headingLineRegex = new RegExp(`^##\\s+${escaped}\\s*$`);

	let startIdx = -1;
	for (let i = 0; i < lines.length; i++) {
		if (headingLineRegex.test(lines[i])) {
			startIdx = i;
			break;
		}
	}

	let baseLines = lines;
	if (startIdx !== -1) {
		let endIdx = lines.length;
		for (let i = startIdx + 1; i < lines.length; i++) {
			if (/^#{1,2}\s+/.test(lines[i])) {
				endIdx = i;
				break;
			}
		}
		baseLines = [...lines.slice(0, startIdx), ...lines.slice(endIdx)];
	}

	const baseBody = baseLines.join('\n').trimEnd();
	if (unique.length === 0) {
		return baseBody;
	}

	return baseBody ? `${baseBody}\n\n## ${cleanHeading}\n${linksBlock}` : `## ${cleanHeading}\n${linksBlock}`;
}

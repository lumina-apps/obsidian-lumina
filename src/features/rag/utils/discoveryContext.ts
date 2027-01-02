import { normalizePath, type CachedMetadata, type TFile } from 'obsidian';
import type LuminaPlugin from '../../../main';
import type { SearchResult } from '../../../shared/types/rag.types';
import { updateDiscoveryState, type DiscoveryContextMode } from '../../../core/store/discoveryStore';
import { searchVault } from '../search';
import { collectRecommendedTags } from '../tagExtractor';
import { preprocessMarkdown, extractFrontmatterMetadata } from '../../../shared/utils/markdownPreprocessor';
import { rerankChunks } from '../reranker';
import { filterParentChunks, getAdaptiveMinSimilarity, getDuplicateThreshold, computeCentroidEmbedding } from './searchUtils';
import { debugLogger } from '../../../shared/debugLogger';
import { normalizeError } from '../../../shared/utils/errorUtils';
import { findSupportedProvider, resolveActiveEmbeddingModelName } from '../../../shared/utils/modelUtils';
import { extractFileName } from '../../../shared/utils/fileUtils';

export interface ContextUpdateResult {
	similarNotes: SearchResult[];
	duplicateNote: SearchResult | null;
	recommendedTags: { tag: string; score: number }[];
	/** 현재 활성 노트의 컨텍스트 탐색 모드 */
	contextMode?: DiscoveryContextMode;
}

const MAX_CONTEXT_CACHE_SIZE = 30;
const contextResultCache = new Map<string, ContextUpdateResult>();

/** 새 노트 생성 직후의 기본 파일명(다국어 및 숫자 접미사 포함) 판별 정규식 */
const UNTITLED_BASENAME_REGEX =
	/^(?:untitled|제목\s*없음|무제|无标题|無題|sans\s*titre|unbenannt|sin\s*título|senza\s*titolo|sem\s*título|без\s*названия)(?:\s*\d+)?$/i;

/** 파일명에 독립 단어로 포함된 MOC 표식 판별 정규식 */
const MOC_FILENAME_REGEX = /(?:^|[\s_-])moc(?:$|[\s_-])/i;

/** 제목 기반 검색 쿼리에서 MOC 표식을 제거하기 위한 정규식 */
const MOC_STRIP_REGEX = /(?:^|[\s_-]+)moc(?:$|[\s_-]+)/gi;

/** 일반 노트에서 본문이 충분하다고 판단하는 최소 문자 수 */
const MIN_CONTENT_BODY_LENGTH = 30;

/** MOC 노트에서 제목/메타데이터 폴백을 허용하는 본문 최소 길이 */
const MIN_MOC_BODY_LENGTH = 80;

/** 모듈 수준의 컨텍스트 결과 캐시를 초기화합니다 (RAG 종료/리셋 시 사용). */
export function clearContextResultCache(): void {
	contextResultCache.clear();
}

/** 파일 객체에서 확장자를 제외한 파일명을 안전하게 추출합니다. */
function getSafeBasename(file: TFile): string {
	const raw = (file as { basename?: string }).basename;
	if (typeof raw === 'string' && raw.trim().length > 0) {
		return raw.trim();
	}
	return extractFileName(file.path).trim();
}

/** 기본 생성된 무제 파일명인지 판별합니다. */
function isUntitledBasename(basename: string): boolean {
	return UNTITLED_BASENAME_REGEX.test(basename.trim());
}

/** 캐시 및 원문 프론트매터에서 정규화된(소문자, # 제거) 태그 목록을 수집합니다. */
function collectNormalizedTags(
	cache: CachedMetadata | null | undefined,
	rawContent?: string,
): string[] {
	const tags = new Set<string>();
	const addTag = (raw: string): void => {
		const cleaned = raw.trim().replace(/^#+/, '').toLowerCase();
		if (cleaned) tags.add(cleaned);
	};

	const fm: Record<string, unknown> | undefined = cache?.frontmatter;
	const fmTags = fm?.tags;
	if (Array.isArray(fmTags)) {
		for (const item of fmTags) {
			if (typeof item === 'string') addTag(item);
		}
	} else if (typeof fmTags === 'string') {
		for (const part of fmTags.split(',')) addTag(part);
	}

	if (cache?.tags) {
		for (const tagItem of cache.tags) {
			if (typeof tagItem.tag === 'string') addTag(tagItem.tag);
		}
	}

	if (rawContent) {
		const fmMeta = extractFrontmatterMetadata(rawContent);
		for (const tag of fmMeta.tags ?? []) addTag(tag);
	}

	return Array.from(tags);
}

/** 구조적 MOC/Index 태그 여부 판별 */
function isStructuralTag(normalizedTag: string): boolean {
	return (
		normalizedTag === 'moc' ||
		normalizedTag.startsWith('moc/') ||
		normalizedTag === 'index' ||
		normalizedTag.startsWith('index/')
	);
}

/** 노트가 MOC(Map of Content) 또는 Index 노트인지 판별합니다. */
function isMocNote(
	file: TFile,
	cache: CachedMetadata | null | undefined,
	rawContent?: string,
): boolean {
	const tags = collectNormalizedTags(cache, rawContent);
	if (tags.some(isStructuralTag)) return true;
	return MOC_FILENAME_REGEX.test(getSafeBasename(file));
}

/**
 * 본문이 비어 있거나 짧은 노트/MOC를 위해 제목과 메타데이터로 검색 쿼리를 조합합니다.
 * 무제(Untitled) 파일은 프론트매터 메타데이터가 없으면 빈 문자열을 반환합니다.
 */
function buildTitleFallbackQuery(
	file: TFile,
	cache: CachedMetadata | null | undefined,
	rawContent?: string,
): string {
	const parts: string[] = [];
	const seen = new Set<string>();
	const pushPart = (value: string | undefined): void => {
		if (!value) return;
		const cleaned = value.trim();
		if (!cleaned) return;
		const lower = cleaned.toLowerCase();
		if (seen.has(lower)) return;
		seen.add(lower);
		parts.push(cleaned);
	};

	const basename = getSafeBasename(file);
	if (!isUntitledBasename(basename)) {
		const stripped = basename.replace(MOC_STRIP_REGEX, ' ').replace(/\s+/g, ' ').trim();
		pushPart(stripped || basename);
	}

	const fmMeta = rawContent ? extractFrontmatterMetadata(rawContent) : {};
	const fm: Record<string, unknown> | undefined = cache?.frontmatter;

	const fmTitle = typeof fm?.title === 'string' ? fm.title : fmMeta.title;
	if (fmTitle) {
		pushPart(fmTitle);
	}

	const aliases: string[] = [];
	if (Array.isArray(fm?.aliases)) {
		for (const a of fm.aliases) {
			if (typeof a === 'string') aliases.push(a);
		}
	} else if (typeof fm?.aliases === 'string') {
		aliases.push(fm.aliases);
	}
	for (const a of fmMeta.aliases ?? []) aliases.push(a);
	for (const alias of aliases.slice(0, 3)) {
		pushPart(alias);
	}

	const description = typeof fm?.description === 'string' ? fm.description : undefined;
	if (description) {
		pushPart(description);
	}

	const topicTags = collectNormalizedTags(cache, rawContent)
		.filter(t => !isStructuralTag(t))
		.slice(0, 5);
	for (const tag of topicTags) {
		pushPart(tag);
	}

	return parts.join(' ').trim();
}

/**
 * 활성 파일 기준으로 RAG 컨텍스트(유사 노트, 중복, 추천 태그)를 계산합니다.
 * 본문이 비어 있거나 짧은 노트 및 MOC 노트는 제목·메타데이터 기반 폴백 검색을 수행합니다.
 */
export async function buildContextFromActiveFile(
	plugin: LuminaPlugin,
	file: TFile,
	filterQuery: string,
	signal?: AbortSignal,
): Promise<ContextUpdateResult> {
	const emptyResult: ContextUpdateResult = {
		similarNotes: [],
		duplicateNote: null,
		recommendedTags: [],
		contextMode: 'content',
	};

	if (!plugin.indexer || signal?.aborted) return emptyResult;

	const activeModelName = resolveActiveEmbeddingModelName(plugin.settings.connections?.embedding);

	const cacheKey = `${plugin.indexer.projectId}|${file.path}|${file.stat?.mtime ?? 0}|${filterQuery.trim()}|${plugin.indexer.indexedFileCount}|${activeModelName}|${plugin.settings.connections?.rerankerModelId ?? ''}|${plugin.settings.rag?.minSimilarity ?? 0}|${plugin.settings.rag?.relatedNotesMinSimilarity ?? 0}|${plugin.settings.rag?.duplicateThreshold ?? 0}`;
	const cached = contextResultCache.get(cacheKey);
	if (cached) {
		// LRU 갱신
		contextResultCache.delete(cacheKey);
		contextResultCache.set(cacheKey, cached);
		return cached;
	}

	const allParentChunks = plugin.indexer.indexedParentChunks;
	const myParentChunks = allParentChunks.filter(c => c.path === file.path);
	const otherParentChunks = filterParentChunks(plugin.app, allParentChunks.filter(c => c.path !== file.path), filterQuery);

	let results: SearchResult[] = [];
	let queryText = '';
	let contextMode: DiscoveryContextMode = 'content';
	let actualBodyLength = 0;

	// 연관 노트 전용 임계값(> 0)이 있으면 우선, 없으면 기존처럼 minSimilarity → 모델 적응형 순으로 결정
	const adaptiveMinSim = getAdaptiveMinSimilarity(
		0.55,
		activeModelName,
		plugin.settings.rag?.relatedNotesMinSimilarity || plugin.settings.rag?.minSimilarity,
	);

	if (otherParentChunks.length > 0) {
		const allowedPaths = Array.from(new Set(otherParentChunks.map(c => c.path)));
		// 중간 filter 배열 할당 없이 단일 순회로 활성 파일의 인라인 임베딩 및 폴백 텍스트 수집
		const myChildChunksWithEmbedding: typeof plugin.indexer.indexedChildChunks = [];
		let firstMyChildText = '';
		for (const c of plugin.indexer.indexedChildChunks) {
			if (c.path !== file.path) continue;
			if (!firstMyChildText && c.text) {
				firstMyChildText = c.text;
			}
			if (c.embedding && c.embedding.length > 0) {
				myChildChunksWithEmbedding.push(c);
			}
		}
		const inlineCentroid = myChildChunksWithEmbedding.length > 0
			? computeCentroidEmbedding(myChildChunksWithEmbedding)
			: null;
		const cachedCentroid = !inlineCentroid
			? plugin.indexer.documentCentroids?.get(normalizePath(file.path))
			: undefined;
		const centroidEmbedding = inlineCentroid ?? (cachedCentroid ? Array.from(cachedCentroid) : null);

		const joinedParents = myParentChunks.length > 0
			? myParentChunks.map(p => p.text).join('\n\n')
			: firstMyChildText;
		const cachedBodyLength = joinedParents.trim().length;
		const fileCache = plugin.app.metadataCache?.getCache?.(file.path) ?? null;
		let mocDetected = isMocNote(file, fileCache);
		const requiredIndexedLength = mocDetected ? MIN_MOC_BODY_LENGTH : MIN_CONTENT_BODY_LENGTH;

		if (centroidEmbedding && cachedBodyLength >= requiredIndexedLength) {
			// 분기 A: 충분히 인덱싱된 일반 노트 또는 충실한 MOC는 기존 Centroid 검색을 유지 (vault.read 미호출)
			actualBodyLength = cachedBodyLength;
			queryText = myParentChunks.length > 0
				? joinedParents.slice(0, 1500)
				: firstMyChildText;
			results = await searchVault(
				'',
				otherParentChunks,
				plugin.indexer.oramaDb,
				async () => [centroidEmbedding],
				40,
				adaptiveMinSim,
				0.5,
				allowedPaths,
			);
		} else {
			// 분기 B: 미인덱싱 또는 짧은/빈 노트, 짧은 MOC
			const content = typeof plugin.app.vault?.read === 'function'
				? await plugin.app.vault.read(file)
				: '';
			if (signal?.aborted) return emptyResult;

			mocDetected = mocDetected || isMocNote(file, fileCache, content);
			const cleanContent = preprocessMarkdown(content, plugin.settings.rag);
			const trimmedCleanLength = cleanContent.trim().length;
			actualBodyLength = trimmedCleanLength;
			const minSubstantialLen = mocDetected ? MIN_MOC_BODY_LENGTH : MIN_CONTENT_BODY_LENGTH;

			if (trimmedCleanLength >= minSubstantialLen) {
				if (centroidEmbedding) {
					queryText = joinedParents.slice(0, 1500) || cleanContent.slice(0, 1500);
					results = await searchVault(
						'',
						otherParentChunks,
						plugin.indexer.oramaDb,
						async () => [centroidEmbedding],
						40,
						adaptiveMinSim,
						0.5,
						allowedPaths,
					);
				} else {
					const queryContext = cleanContent.substring(0, plugin.settings.rag.parentChunkSize || 2000);
					results = await searchVault(
						queryContext,
						otherParentChunks,
						plugin.indexer.oramaDb,
						texts => plugin.indexer!.embed(texts),
						40,
						adaptiveMinSim,
						0.5,
						allowedPaths,
					);
					queryText = queryContext;
				}
			} else {
				contextMode = mocDetected ? 'moc' : 'empty-note';
				const fallbackQuery = buildTitleFallbackQuery(file, fileCache, content);
				if (fallbackQuery.length >= 2) {
					results = await searchVault(
						fallbackQuery,
						otherParentChunks,
						plugin.indexer.oramaDb,
						texts => plugin.indexer!.embed(texts),
						40,
						adaptiveMinSim,
						0.5,
						allowedPaths,
					);
					queryText = fallbackQuery;
				}
			}
		}

		if (signal?.aborted) return emptyResult;

		results = deduplicateByPath(results);

		const maxResults = contextMode === 'content' ? 8 : 12;
		const rerankerProviderId = plugin.settings.connections.rerankerProviderId;
		const rerankerModelId = plugin.settings.connections.rerankerModelId;

		if (rerankerProviderId && rerankerModelId && results.length > 1 && queryText) {
			const providerConfig = findSupportedProvider(plugin.settings.connections.providers, rerankerProviderId);
			if (providerConfig) {
				try {
					results = await rerankChunks(
						`Find documents highly relevant to the main content of the following document:\n\n${queryText.slice(0, 500)}`,
						results.slice(0, 20),
						providerConfig,
						rerankerModelId,
						maxResults,
						signal,
					);
				} catch (e) {
					if (e instanceof Error && e.name === 'AbortError') {
						return emptyResult;
					}
					debugLogger.logError('rag', normalizeError(e, `Related notes reranking failed: ${e}`));
					results = results.slice(0, maxResults);
				}
			} else {
				results = results.slice(0, maxResults);
			}
		} else {
			results = results.slice(0, maxResults);
		}
	}

	if (signal?.aborted) return emptyResult;

	const isSubstantialNote = contextMode === 'content' && actualBodyLength >= 80;
	const duplicateThreshold = getDuplicateThreshold(activeModelName, plugin.settings.rag?.duplicateThreshold);
	const duplicate = isSubstantialNote
		? (results.find(r => (r.rawVectorScore ?? r.vectorScore ?? r.score) >= duplicateThreshold && r.chunk.text.trim().length >= 80) ?? null)
		: null;

	const recommendedTags = collectRecommendedTags({
		results,
		metadataCache: plugin.app.metadataCache,
		activeFilePath: file.path,
		strictVaultTags: Boolean(plugin.settings.misc?.autoFrontmatterStrictTags),
	});

	const finalResult: ContextUpdateResult = {
		similarNotes: results,
		duplicateNote: duplicate,
		recommendedTags,
		contextMode,
	};
	if (contextResultCache.size >= MAX_CONTEXT_CACHE_SIZE) {
		const oldestKey = contextResultCache.keys().next().value;
		if (oldestKey !== undefined) {
			contextResultCache.delete(oldestKey);
		}
	}
	contextResultCache.set(cacheKey, finalResult);

	return finalResult;
}

/**
 * discoveryStore에 컨텍스트 검색 결과를 기록합니다.
 */
export function applyContextResult(result: ContextUpdateResult, filePath: string): void {
	updateDiscoveryState({
		similarNotes: result.similarNotes,
		duplicateNote: result.duplicateNote,
		recommendedTags: result.recommendedTags,
		contextMode: result.contextMode ?? 'content',
		lastSearchedFilePath: filePath,
		isSearching: false,
	});
}

// ── 내부 유틸 ──

function deduplicateByPath(results: SearchResult[]): SearchResult[] {
	const seenPaths = new Set<string>();
	const unique: SearchResult[] = [];
	for (const r of results) {
		if (!seenPaths.has(r.chunk.path)) {
			seenPaths.add(r.chunk.path);
			unique.push(r);
		}
	}
	return unique;
}
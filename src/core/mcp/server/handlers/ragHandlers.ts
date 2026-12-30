import { TFile, normalizePath } from 'obsidian';
import { t } from '../../../../shared/locales/helpers';
import { formatMcpError } from '../../../../shared/utils/mcpUtils';
import { searchVault, formatRagContext } from '../../../../features/rag/search';
import { parseStrictIsoDate } from '../../../vault/dailyNoteService';
import { applyReadLimit, getStringArg, getStringOptArg, getNumberArg, getNormalizedFileTags } from '../handlerHelpers';
import type { ToolArguments, ToolHandlerContext, ToolResult } from '../toolTypes';
import type { PathGuard } from '../pathGuard';

type RagDateField = 'mtime' | 'ctime';

/** folder 인자를 검증하고 정규화합니다 (경로 탈출 차단). */
function parseFolderFilter(rawFolder: string | undefined): { folder?: string; error?: string } {
	if (!rawFolder || !rawFolder.trim()) {
		return { folder: undefined };
	}
	const trimmed = rawFolder.trim();
	const segments = trimmed.split(/[/\\]+/);
	if (segments.includes('..')) {
		return { error: `Invalid folder path: "${rawFolder}". Path traversal ("..") is not allowed.` };
	}
	const normalized = normalizePath(trimmed).replace(/^\/+|\/+$/g, '');
	if (!normalized || normalized === '.') {
		return { folder: undefined };
	}
	return { folder: normalized };
}

/** tags 인자(문자열 배열 또는 단일 문자열)를 소문자 '#'-접두사 중복 제거 목록으로 정규화합니다. */
function parseTagsFilter(rawTags: unknown): string[] {
	const rawList = Array.isArray(rawTags)
		? rawTags
		: typeof rawTags === 'string' && rawTags.trim()
			? [rawTags]
			: [];
	const normalized = new Set<string>();
	for (const item of rawList) {
		if (typeof item !== 'string') continue;
		const clean = item.trim().toLowerCase();
		if (!clean) continue;
		normalized.add(clean.startsWith('#') ? clean : `#${clean}`);
	}
	return Array.from(normalized);
}

/** 계층 태그를 포함해 요청된 모든 태그(AND 조건)가 파일 태그에 매칭되는지 판별합니다. */
function fileMatchesTagsHierarchical(
	fileTags: readonly string[],
	requestedTags: readonly string[],
): boolean {
	return requestedTags.every((req) =>
		fileTags.some((ft) => ft === req || ft.startsWith(`${req}/`)),
	);
}

/** YYYY-MM-DD 형식 날짜를 로컬 타임존 시작/종료 밀리초 타임스탬프로 변환합니다. */
function isoDateToLocalBoundaryMs(isoDate: string, endOfDay: boolean): number {
	const [y, m, d] = isoDate.split('-').map(Number);
	return endOfDay
		? new Date(y, m - 1, d, 23, 59, 59, 999).getTime()
		: new Date(y, m - 1, d, 0, 0, 0, 0).getTime();
}

/** startDate, endDate, dateField 인자를 검증하고 로컬 타임스탬프 경계로 파싱합니다. */
function parseDateRangeFilter(args: ToolArguments): {
	startMs?: number;
	endMs?: number;
	dateField: RagDateField;
	error?: string;
} {
	const rawDateField = getStringOptArg(args, 'dateField')?.trim();
	let dateField: RagDateField = 'mtime';
	if (rawDateField) {
		if (rawDateField !== 'mtime' && rawDateField !== 'ctime') {
			return { dateField: 'mtime', error: 'Invalid dateField: expected "mtime" or "ctime".' };
		}
		dateField = rawDateField;
	}

	const rawStartDate = getStringOptArg(args, 'startDate')?.trim();
	const rawEndDate = getStringOptArg(args, 'endDate')?.trim();

	let startIso: string | undefined;
	let endIso: string | undefined;
	try {
		if (rawStartDate) startIso = parseStrictIsoDate(rawStartDate);
		if (rawEndDate) endIso = parseStrictIsoDate(rawEndDate);
	} catch (err) {
		return {
			dateField,
			error: err instanceof Error ? err.message : String(err),
		};
	}

	const startMs = startIso ? isoDateToLocalBoundaryMs(startIso, false) : undefined;
	const endMs = endIso ? isoDateToLocalBoundaryMs(endIso, true) : undefined;
	if (startMs !== undefined && endMs !== undefined && startMs > endMs) {
		return {
			dateField,
			error: `Invalid date range: startDate "${startIso}" is after endDate "${endIso}".`,
		};
	}

	return { startMs, endMs, dateField };
}

export const ragSearchHandler = async (
	args: ToolArguments,
	ctx: ToolHandlerContext,
	pathGuard: PathGuard,
): Promise<ToolResult> => {
	const indexer = ctx.plugin.indexer;
	if (!indexer || indexer.indexedParentChunks.length === 0) {
		return { isError: true, content: [{ type: 'text', text: t('mcpServerTools.rag_search.notReady') }] };
	}

	const rawQuery = getStringArg(args, 'query');
	if (!rawQuery.trim()) {
		return { isError: true, content: [{ type: 'text', text: t('mcpServerTools.rag_search.emptyQuery') }] };
	}

	const folderParsed = parseFolderFilter(getStringOptArg(args, 'folder'));
	if (folderParsed.error) {
		return { isError: true, content: [{ type: 'text', text: folderParsed.error }] };
	}
	const folder = folderParsed.folder;
	const tags = parseTagsFilter(args.tags);
	const dateParsed = parseDateRangeFilter(args);
	if (dateParsed.error) {
		return { isError: true, content: [{ type: 'text', text: dateParsed.error }] };
	}
	const { startMs, endMs, dateField } = dateParsed;
	const hasMetadataFilters = Boolean(
		folder || tags.length > 0 || startMs !== undefined || endMs !== undefined,
	);

	const rawTopK = getNumberArg(args, 'top_k');
	const rawMinSim = getNumberArg(args, 'min_similarity');

	const topK =
		typeof rawTopK === 'number'
			? Math.min(rawTopK, ctx.maxResults)
			: Math.min(5, ctx.maxResults);
	const ragSettings = ctx.plugin.settings.rag;
	const minSim =
		typeof rawMinSim === 'number'
			? Math.max(0, Math.min(1, rawMinSim))
			: (ragSettings.minSimilarity ?? 0.0);
	const hybridAlpha = typeof ragSettings.hybridAlpha === 'number' ? ragSettings.hybridAlpha : 0.5;
	const enableLinkExpansion = ragSettings.enableLinkExpansion !== false;

	const allowedParentChunks = [];
	const excludedPathSet = new Set<string>();
	const matchedPathSet = new Set<string>();
	const pathMatchCache = new Map<string, boolean>();

	if (!hasMetadataFilters) {
		// 무필터 Fast-Path: 기존 동작과 완전히 동일하게 excludedPaths를 Orama `nin` 필터로 전달
		for (const chunk of indexer.indexedParentChunks) {
			let allowed = pathMatchCache.get(chunk.path);
			if (allowed === undefined) {
				allowed = pathGuard.isAgentPathAllowed(chunk.path, ctx.plugin);
				pathMatchCache.set(chunk.path, allowed);
			}
			if (allowed) {
				allowedParentChunks.push(chunk);
			} else {
				excludedPathSet.add(chunk.path);
			}
		}
	} else {
		// 메타데이터 필터 활성 경로: PathGuard 최우선 검사 후 folder·tags·날짜 범위 교집합을 allowedPaths로 전달
		const folderPrefix = folder ? `${folder}/` : '';
		for (const chunk of indexer.indexedParentChunks) {
			let matched = pathMatchCache.get(chunk.path);
			if (matched === undefined) {
				matched = true;
				if (!pathGuard.isAgentPathAllowed(chunk.path, ctx.plugin)) {
					matched = false;
				}
				if (matched && folder) {
					const normPath = normalizePath(chunk.path);
					if (normPath !== folder && !normPath.startsWith(folderPrefix)) {
						matched = false;
					}
				}
				if (matched && (tags.length > 0 || startMs !== undefined || endMs !== undefined)) {
					const abstractFile = ctx.plugin.app.vault?.getAbstractFileByPath?.(chunk.path);
					const file = abstractFile instanceof TFile ? abstractFile : null;

					if (tags.length > 0) {
						if (!file) {
							matched = false;
						} else {
							const cache = ctx.plugin.app.metadataCache?.getFileCache?.(file);
							const fileTags = getNormalizedFileTags(cache);
							if (!fileMatchesTagsHierarchical(fileTags, tags)) {
								matched = false;
							}
						}
					}

					if (matched && (startMs !== undefined || endMs !== undefined)) {
						const ts = dateField === 'ctime'
							? file?.stat?.ctime
							: (file?.stat?.mtime ?? indexer.fileMtimes?.[chunk.path]);
						if (typeof ts !== 'number') {
							matched = false;
						} else {
							if (startMs !== undefined && ts < startMs) matched = false;
							if (endMs !== undefined && ts > endMs) matched = false;
						}
					}
				}
				pathMatchCache.set(chunk.path, matched);
			}

			if (matched) {
				allowedParentChunks.push(chunk);
				matchedPathSet.add(chunk.path);
			}
		}
	}

	if (allowedParentChunks.length === 0) {
		return { content: [{ type: 'text', text: t('mcpServerTools.rag_search.noResults') }] };
	}

	const allowedPaths = hasMetadataFilters ? Array.from(matchedPathSet) : undefined;
	const excludedPaths = hasMetadataFilters ? [] : Array.from(excludedPathSet);
	const corpusDf = indexer.getCorpusTokenDf?.();

	try {
		const results = await searchVault(
			rawQuery,
			allowedParentChunks,
			indexer.oramaDb,
			(texts: string[]) => indexer.embed(texts),
			topK,
			minSim,
			hybridAlpha,
			allowedPaths,
			{
				app: ctx.plugin.app,
				enableLinkExpansion,
				...(excludedPaths.length > 0 ? { excludedPaths } : {}),
				...(corpusDf ? { corpusDf } : {}),
			},
		);

		const allowedResults = results.filter((r) => pathGuard.isAgentPathAllowed(r.chunk.path, ctx.plugin));

		if (allowedResults.length === 0) {
			return { content: [{ type: 'text', text: t('mcpServerTools.rag_search.noResults') }] };
		}

		const context = formatRagContext(allowedResults);
		const summary = t('mcpServerTools.rag_search.summary', {
			count: allowedResults.length,
			minSim,
			context,
		});
		return { content: [{ type: 'text', text: applyReadLimit(summary, ctx.limitRead) }] };
	} catch (err) {
		return {
			isError: true,
			content: [
				{
					type: 'text',
					text: t('mcpServerTools.rag_search.error', {
						error: formatMcpError(err).message,
					}),
				},
			],
		};
	}
};
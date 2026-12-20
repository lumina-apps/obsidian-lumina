import { t } from '../../../../shared/locales/helpers';
import { formatMcpError } from '../../../../shared/utils/mcpUtils';
import { searchVault, formatRagContext } from '../../../../features/rag/search';
import { applyReadLimit, getStringArg, getNumberArg } from '../handlerHelpers';
import type { ToolArguments, ToolHandlerContext, ToolResult } from '../toolTypes';
import type { PathGuard } from '../pathGuard';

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

	// 검색 후 사후 필터링으로 top_k가 줄어들지 않도록 허용/제외 경로를 사전에 분리해 Orama `nin` 필터에 전달
	const allowedParentChunks = [];
	const excludedPathSet = new Set<string>();
	const pathAllowCache = new Map<string, boolean>();
	for (const chunk of indexer.indexedParentChunks) {
		let allowed = pathAllowCache.get(chunk.path);
		if (allowed === undefined) {
			allowed = pathGuard.isAgentPathAllowed(chunk.path, ctx.plugin);
			pathAllowCache.set(chunk.path, allowed);
		}
		if (allowed) {
			allowedParentChunks.push(chunk);
		} else {
			excludedPathSet.add(chunk.path);
		}
	}

	if (allowedParentChunks.length === 0) {
		return { content: [{ type: 'text', text: t('mcpServerTools.rag_search.noResults') }] };
	}

	const excludedPaths = Array.from(excludedPathSet);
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
			undefined,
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
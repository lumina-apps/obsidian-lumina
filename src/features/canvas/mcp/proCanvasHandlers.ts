import { TFile, normalizePath } from 'obsidian';
import type { GraphData } from '../../../shared/types/graph.types';
import type { ChildChunk, ParentChunk } from '../../../shared/types/rag.types';
import { ensureFolderExists, sanitizeFilePath } from '../../../shared/utils/fileUtils';
import { buildRagGraphCanvasData } from '../ragGraphCanvasExporter';
import { getNumberArg, getStringOptArg } from '../../../core/mcp/server/handlerHelpers';
import type { ToolHandlerImpl } from '../../../core/mcp/server/handlerRegistry';
import type { PathGuard } from '../../../core/mcp/server/pathGuard';
import { assertProToolAccess } from '../../../core/mcp/server/proToolGuard';
import type { ToolArguments, ToolHandlerContext, ToolResult } from '../../../core/mcp/server/toolTypes';
import {
	getValidatedPathAndFile,
	isProtectedWritePath,
} from '../../../core/mcp/server/handlers/utils/writeHandlerUtils';

/**
 * features/canvas가 features/graph를 직접 import하지 않도록 DI로 주입받는 그래프 빌더 함수 타입.
 */
export type BuildGraphDataFn = (
	parentChunks: ParentChunk[],
	childChunks: ChildChunk[],
	minSimilarity?: number,
	maxK?: number,
	mode?: 'local' | 'global',
	focusPath?: string | null,
	localDepth?: number,
	signal?: AbortSignal,
	documentCentroids?: ReadonlyMap<string, Float32Array>,
) => Promise<GraphData>;

function getNodeId(ref: string | { id: string }): string {
	return typeof ref === 'string' ? ref : ref.id;
}

/**
 * RAG 임베딩 시맨틱 그래프를 생성하고 Obsidian `.canvas` 파일로 내보내는 Pro MCP 핸들러를 생성합니다.
 */
export function createExportSemanticGraphCanvasHandler(
	buildGraphDataFn: BuildGraphDataFn,
): ToolHandlerImpl {
	return async (
		args: ToolArguments,
		ctx: ToolHandlerContext,
		pathGuard: PathGuard,
	): Promise<ToolResult> => {
		const blocked = assertProToolAccess('vault-health', 'export_semantic_graph_canvas');
		if (blocked) return blocked;

		let rawOutputPath = (getStringOptArg(args, 'outputPath') ?? '').trim();
		if (!rawOutputPath) {
			return {
				isError: true,
				content: [{ type: 'text', text: '"outputPath" parameter is required.' }],
			};
		}
		if (!rawOutputPath.toLowerCase().endsWith('.canvas')) {
			rawOutputPath += '.canvas';
		}

		const outputPath = sanitizeFilePath(rawOutputPath, false, ctx.plugin.app);
		if (!outputPath) {
			return {
				isError: true,
				content: [{ type: 'text', text: `Invalid outputPath: ${rawOutputPath}` }],
			};
		}
		if (isProtectedWritePath(outputPath, ctx.plugin.app)) {
			return {
				isError: true,
				content: [{ type: 'text', text: `Writing to hidden or configuration paths is not allowed: ${outputPath}` }],
			};
		}
		if (!pathGuard.isAgentPathAllowed(outputPath, ctx.plugin)) {
			return {
				isError: true,
				content: [{ type: 'text', text: `Access to outputPath is restricted by agent/RAG settings: ${outputPath}` }],
			};
		}

		const mode = (getStringOptArg(args, 'mode') ?? 'local').trim();
		if (mode !== 'local' && mode !== 'global') {
			return {
				isError: true,
				content: [{ type: 'text', text: 'Invalid "mode". Expected "local" or "global".' }],
			};
		}

		const dryRun = args.dryRun === true;
		const overwrite = args.overwrite === true;
		const existingOutput = ctx.plugin.app.vault.getAbstractFileByPath(outputPath);
		if (existingOutput instanceof TFile && !overwrite && !dryRun) {
			return {
				isError: true,
				content: [{ type: 'text', text: `Canvas file already exists at ${outputPath} and overwrite is false.` }],
			};
		}

		let normalizedFocusPath: string | null = null;
		if (mode === 'local') {
			const focusCheck = getValidatedPathAndFile(args, ctx, pathGuard, 'focusPath', true, true);
			if (focusCheck.errorResult || !focusCheck.file) {
				return (
					focusCheck.errorResult ?? {
						isError: true,
						content: [{ type: 'text', text: '"focusPath" is required when mode is "local".' }],
					}
				);
			}
			normalizedFocusPath = normalizePath(focusCheck.file.path);
		}

		const rawDepth = getNumberArg(args, 'localDepth');
		const localDepth = rawDepth !== undefined ? Math.max(1, Math.min(3, Math.floor(rawDepth))) : 2;
		const rawMinSim = getNumberArg(args, 'minSimilarity');
		const minSimilarity = rawMinSim !== undefined ? Math.max(0.1, Math.min(0.99, rawMinSim)) : 0.5;
		const rawMaxK = getNumberArg(args, 'maxK');
		const maxK = rawMaxK !== undefined ? Math.max(1, Math.min(15, Math.floor(rawMaxK))) : 5;
		const showSimilarityLabel = args.showSimilarityLabel !== false;
		const showGroups = args.showGroups === true;

		// RAG 청크를 그래프 계산 전에 pathGuard로 선필터링해 제외 경로 노출 차단
		const allParents = ctx.plugin.indexer?.indexedParentChunks ?? [];
		const allChildren = ctx.plugin.indexer?.indexedChildChunks ?? [];
		const allowedParents = allParents.filter((c) => pathGuard.isAgentPathAllowed(normalizePath(c.path), ctx.plugin));
		const allowedChildren = allChildren.filter((c) => pathGuard.isAgentPathAllowed(normalizePath(c.path), ctx.plugin));

		if (allowedChildren.length === 0) {
			return {
				isError: true,
				content: [{ type: 'text', text: 'RAG index is not ready or has no accessible indexed notes.' }],
			};
		}

		const rawGraph = await buildGraphDataFn(
			allowedParents,
			allowedChildren,
			minSimilarity,
			maxK,
			mode,
			normalizedFocusPath,
			localDepth,
			ctx.signal,
			ctx.plugin.indexer?.documentCentroids,
		);

		const allowedNodes = rawGraph.nodes.filter((n) =>
			pathGuard.isAgentPathAllowed(normalizePath(n.id), ctx.plugin),
		);
		const allowedIds = new Set(allowedNodes.map((n) => n.id));
		const allowedLinks = rawGraph.links.filter(
			(l) => allowedIds.has(getNodeId(l.source)) && allowedIds.has(getNodeId(l.target)),
		);

		if (allowedNodes.length === 0) {
			return {
				isError: true,
				content: [{ type: 'text', text: 'No semantic graph nodes matched the given criteria.' }],
			};
		}

		const canvasData = buildRagGraphCanvasData(
			{ nodes: allowedNodes, links: allowedLinks },
			{ showSimilarityLabel, showGroups },
		);

		if (dryRun) {
			return {
				content: [
					{
						type: 'text',
						text: JSON.stringify(
							{
								dryRun: true,
								outputPath,
								mode,
								focusPath: normalizedFocusPath,
								nodeCount: canvasData.nodes.length,
								edgeCount: canvasData.edges.length,
							},
							null,
							2,
						),
					},
				],
			};
		}

		const serialized = JSON.stringify(canvasData, null, 2);
		let overwritten = false;
		await pathGuard.lock(outputPath, async () => {
			const current = ctx.plugin.app.vault.getAbstractFileByPath(outputPath);
			if (current instanceof TFile) {
				if (!overwrite) {
					throw new Error(`Canvas file already exists at ${outputPath} and overwrite is false.`);
				}
				await ctx.plugin.app.vault.modify(current, serialized);
				overwritten = true;
			} else {
				await ensureFolderExists(ctx.plugin.app, outputPath);
				await ctx.plugin.app.vault.create(outputPath, serialized);
			}
		});

		return {
			content: [
				{
					type: 'text',
					text: JSON.stringify(
						{
							dryRun: false,
							outputPath,
							mode,
							focusPath: normalizedFocusPath,
							nodeCount: canvasData.nodes.length,
							edgeCount: canvasData.edges.length,
							overwritten,
						},
						null,
						2,
					),
				},
			],
		};
	};
}

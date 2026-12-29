import { TFile, normalizePath } from 'obsidian';
import type { ChildChunk, ParentChunk } from '../../../shared/types/rag.types';
import { getNumberArg } from '../../../core/mcp/server/handlerHelpers';
import type { PathGuard } from '../../../core/mcp/server/pathGuard';
import { assertProToolAccess } from '../../../core/mcp/server/proToolGuard';
import type { ToolArguments, ToolHandlerContext, ToolResult } from '../../../core/mcp/server/toolTypes';
import { getValidatedPathAndFile } from '../../../core/mcp/server/handlers/utils/writeHandlerUtils';

type LinkDirection = 'both' | 'outgoing' | 'incoming' | 'none';

function normalizeVector(vec: number[]): number[] | null {
	let normSq = 0;
	for (let i = 0; i < vec.length; i++) {
		normSq += vec[i] * vec[i];
	}
	const norm = Math.sqrt(normSq);
	if (norm <= 0) return null;
	const out = new Array<number>(vec.length);
	for (let i = 0; i < vec.length; i++) {
		out[i] = vec[i] / norm;
	}
	return out;
}

function buildNormalizedDocumentVectors(childChunks: readonly ChildChunk[]): Map<string, number[]> {
	const grouped = new Map<string, Array<number[] | Float32Array>>();
	for (const chunk of childChunks) {
		if (!chunk.embedding || chunk.embedding.length === 0) continue;
		const normPath = normalizePath(chunk.path);
		let list = grouped.get(normPath);
		if (!list) {
			list = [];
			grouped.set(normPath, list);
		}
		list.push(chunk.embedding);
	}

	const vectors = new Map<string, number[]>();
	for (const [docPath, embeddings] of grouped.entries()) {
		const dim = embeddings[0].length;
		if (dim === 0) continue;
		const mean = new Array<number>(dim).fill(0);
		let validCount = 0;
		for (const emb of embeddings) {
			if (emb.length !== dim) continue;
			for (let i = 0; i < dim; i++) {
				mean[i] += emb[i];
			}
			validCount++;
		}
		if (validCount === 0) continue;
		for (let i = 0; i < dim; i++) {
			mean[i] /= validCount;
		}
		const unit = normalizeVector(mean);
		if (unit) {
			vectors.set(docPath, unit);
		}
	}
	return vectors;
}

function dotProduct(a: ArrayLike<number>, b: ArrayLike<number>): number {
	const len = Math.min(a.length, b.length);
	let sum = 0;
	for (let i = 0; i < len; i++) {
		sum += a[i] * b[i];
	}
	return sum;
}

function buildSnippetMap(parentChunks: readonly ParentChunk[]): Map<string, string> {
	const snippets = new Map<string, string>();
	for (const chunk of parentChunks) {
		const normPath = normalizePath(chunk.path);
		if (snippets.has(normPath) || !chunk.text) continue;
		const cleaned = chunk.text.replace(/\s+/g, ' ').trim();
		if (cleaned) {
			snippets.set(normPath, cleaned.slice(0, 240));
		}
	}
	return snippets;
}

/**
 * 로컬 RAG 임베딩 벡터를 기반으로 특정 노트와 의미적으로 유사한 이웃 노트를 탐색하고
 * 기존 위키링크 연결 상태(`outgoing`, `incoming`, `both`, `none`)를 함께 반환합니다.
 * (`graphStore` UI 상태를 변경하지 않음)
 */
export const getSemanticNeighborsHandler = async (
	args: ToolArguments,
	ctx: ToolHandlerContext,
	pathGuard: PathGuard,
): Promise<ToolResult> => {
	const blocked = assertProToolAccess('vault-health', 'get_semantic_neighbors');
	if (blocked) return blocked;

	const { path, file, errorResult } = getValidatedPathAndFile(args, ctx, pathGuard, 'path', true, true);
	if (errorResult || !file) {
		return errorResult ?? { isError: true, content: [{ type: 'text', text: `File not found: ${path}` }] };
	}

	const rawTopK = getNumberArg(args, 'topK');
	const topK = rawTopK !== undefined ? Math.max(1, Math.min(50, Math.floor(rawTopK))) : 10;

	const rawMinSim = getNumberArg(args, 'minSimilarity');
	const minSimilarity =
		rawMinSim !== undefined ? Math.max(0, Math.min(1, rawMinSim)) : 0.35;

	const onlyUnlinked = args.onlyUnlinked === true;
	const includeSnippets = args.includeSnippets !== false;

	const centroids = ctx.plugin.indexer?.documentCentroids;
	const childChunks = ctx.plugin.indexer?.indexedChildChunks ?? [];
	const hasInlineChunkEmbeddings = childChunks.some((c) => c.embedding && c.embedding.length > 0);
	const useCentroids = Boolean(!hasInlineChunkEmbeddings && centroids && centroids.size > 0);
	if (!useCentroids && childChunks.length === 0) {
		return {
			isError: true,
			content: [{ type: 'text', text: 'RAG index is not ready or has no indexed embeddings yet.' }],
		};
	}

	const docVectors: ReadonlyMap<string, ArrayLike<number>> =
		useCentroids && centroids ? centroids : buildNormalizedDocumentVectors(childChunks);
	const normTargetPath = normalizePath(file.path);
	const targetVec = docVectors.get(normTargetPath);
	if (!targetVec) {
		return {
			isError: true,
			content: [{ type: 'text', text: `Target note is not yet indexed in RAG embeddings: ${normTargetPath}` }],
		};
	}

	// resolvedLinks에서 나가는 링크·들어오는 링크 세트 구성
	const resolvedLinks = ctx.plugin.app.metadataCache?.resolvedLinks ?? {};
	const outgoingSet = new Set<string>(
		Object.keys(resolvedLinks[normTargetPath] ?? {}).map((p) => normalizePath(p)),
	);
	const incomingSet = new Set<string>();
	for (const [srcPath, targets] of Object.entries(resolvedLinks)) {
		if (!targets || typeof targets !== 'object') continue;
		const normSrc = normalizePath(srcPath);
		if (normSrc === normTargetPath) continue;
		if (Object.prototype.hasOwnProperty.call(targets, normTargetPath) || Object.prototype.hasOwnProperty.call(targets, file.path)) {
			incomingSet.add(normSrc);
		}
	}

	const snippetMap = includeSnippets
		? buildSnippetMap(ctx.plugin.indexer?.indexedParentChunks ?? [])
		: new Map<string, string>();

	const matches: Array<{
		path: string;
		basename: string;
		similarity: number;
		isLinked: boolean;
		linkDirection: LinkDirection;
		snippet?: string;
	}> = [];

	for (const [candidatePath, candidateVec] of docVectors.entries()) {
		if (candidatePath === normTargetPath) continue;
		if (!pathGuard.isAgentPathAllowed(candidatePath, ctx.plugin)) continue;

		const candidateFile = ctx.plugin.app.vault.getAbstractFileByPath(candidatePath);
		if (!(candidateFile instanceof TFile)) continue;

		const rawSim = dotProduct(targetVec, candidateVec);
		if (!Number.isFinite(rawSim)) continue;
		const sim = Math.max(0, Math.min(1, rawSim));
		if (sim < minSimilarity) continue;

		const hasOut = outgoingSet.has(candidatePath);
		const hasIn = incomingSet.has(candidatePath);
		const linkDirection: LinkDirection =
			hasOut && hasIn ? 'both' : hasOut ? 'outgoing' : hasIn ? 'incoming' : 'none';
		const isLinked = linkDirection !== 'none';

		if (onlyUnlinked && isLinked) continue;

		const snippet = includeSnippets ? snippetMap.get(candidatePath) : undefined;
		matches.push({
			path: candidatePath,
			basename: candidateFile.basename,
			similarity: Number(sim.toFixed(4)),
			isLinked,
			linkDirection,
			...(snippet ? { snippet } : {}),
		});
	}

	matches.sort((a, b) => b.similarity - a.similarity || a.path.localeCompare(b.path));
	const neighbors = matches.slice(0, topK);

	return {
		content: [
			{
				type: 'text',
				text: JSON.stringify(
					{
						path: normTargetPath,
						totalMatches: matches.length,
						returned: neighbors.length,
						onlyUnlinked,
						minSimilarity,
						neighbors,
					},
					null,
					2,
				),
			},
		],
	};
};

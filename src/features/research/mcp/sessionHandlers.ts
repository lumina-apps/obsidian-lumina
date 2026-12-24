/**
 * sessionHandlers.ts
 *
 * MCP `list_research_sessions` 및 `get_research_session` Pro 도구 핸들러.
 * UI Studio(`research-sessions.json`)와 MCP(`research-mcp-sessions.json`) 세션을
 * 병합해 읽기 전용으로 조회하며, `pathGuard` 기준으로 비허용 경로를 마스킹·제외합니다.
 */

import { applyReadLimit, getNumberArg, getStringOptArg } from '../../../core/mcp/server/handlerHelpers';
import type { PathGuard } from '../../../core/mcp/server/pathGuard';
import { assertProToolAccess } from '../../../core/mcp/server/proToolGuard';
import type { ToolArguments, ToolHandlerContext, ToolResult } from '../../../core/mcp/server/toolTypes';
import { loadAllResearchSessionsMerged } from '../researchSessionPersistence';
import {
	formatEvidenceItemsForMcp,
	mcpErrorResult,
	mcpJsonResult,
	resolveResponseMaxChars,
} from './researchMcpShared';

/**
 * UI Studio와 MCP에서 저장된 최근 딥리서치 세션 요약 목록을 조회합니다.
 */
export const listResearchSessionsHandler = async (
	args: ToolArguments,
	ctx: ToolHandlerContext,
	pathGuard: PathGuard,
): Promise<ToolResult> => {
	const blocked = assertProToolAccess('deep-research', 'list_research_sessions');
	if (blocked) return blocked;

	const rawOrigin = getStringOptArg(args, 'origin')?.trim() || 'all';
	if (rawOrigin !== 'all' && rawOrigin !== 'ui' && rawOrigin !== 'mcp') {
		return mcpErrorResult('Invalid "origin". Expected one of: all, ui, mcp.');
	}

	const rawLimit = getNumberArg(args, 'limit');
	const limit = rawLimit !== undefined ? Math.max(1, Math.min(20, Math.round(rawLimit))) : 10;

	const allSessions = await loadAllResearchSessionsMerged(ctx.plugin.app, ctx.plugin.manifest?.dir);
	const filtered = rawOrigin === 'all'
		? allSessions
		: allSessions.filter((s) => (s.origin ?? 'ui') === rawOrigin);

	const sessions = filtered.slice(0, limit).map((s) => {
		const rawSavedPath = s.savedRecord?.filePath;
		const savedPath =
			rawSavedPath && pathGuard.isAgentPathAllowed(rawSavedPath, ctx.plugin)
				? rawSavedPath
				: undefined;
		return {
			id: s.id,
			origin: s.origin ?? 'ui',
			topic: s.topic,
			scope: s.scope,
			depth: s.depth,
			templateId: s.templateId,
			createdAt: s.createdAt,
			updatedAt: s.updatedAt,
			evidenceCount: s.evidence.length,
			hasDraft: Boolean(s.draft),
			...(savedPath ? { savedPath } : {}),
			unusedEvidenceCount: s.draft?.unusedEvidenceIds.length ?? 0,
			conflictsCount: s.draft?.conflicts.length ?? 0,
			knowledgeGapsCount: s.draft?.knowledgeGaps.length ?? 0,
		};
	});

	return mcpJsonResult({
		total: filtered.length,
		sessions,
	});
};

/**
 * 특정 리서치 세션의 플랜·수집 근거·초안 메타데이터를 조회합니다.
 */
export const getResearchSessionHandler = async (
	args: ToolArguments,
	ctx: ToolHandlerContext,
	pathGuard: PathGuard,
): Promise<ToolResult> => {
	const blocked = assertProToolAccess('deep-research', 'get_research_session');
	if (blocked) return blocked;

	const sessionId = getStringOptArg(args, 'sessionId')?.trim() ?? '';
	if (!sessionId) {
		return mcpErrorResult('"sessionId" must be a non-empty string.');
	}

	const rawIncludeContent = getStringOptArg(args, 'includeContent')?.trim() || 'snippet';
	if (rawIncludeContent !== 'snippet' && rawIncludeContent !== 'full') {
		return mcpErrorResult('Invalid "includeContent". Expected "snippet" or "full".');
	}
	const includeContent: 'snippet' | 'full' = rawIncludeContent;
	const maxChars = resolveResponseMaxChars(getNumberArg(args, 'maxChars'), ctx.limitRead);
	const includeDraftMarkdown = args.includeDraftMarkdown === true;

	const sessions = await loadAllResearchSessionsMerged(ctx.plugin.app, ctx.plugin.manifest?.dir);
	const session = sessions.find((s) => s.id === sessionId);
	if (!session) {
		return mcpErrorResult(`Research session not found: ${sessionId}`);
	}

	const filterVaultPath = (path: string): boolean => pathGuard.isAgentPathAllowed(path, ctx.plugin);
	const filteredPlan = session.plan
		? (() => {
				const uniquePaths = new Set<string>();
				const subQuestions = session.plan.subQuestions.map((q) => {
					if (!q.preflightVaultPaths) return q;
					const allowedPaths = q.preflightVaultPaths.filter(filterVaultPath);
					for (const p of allowedPaths) uniquePaths.add(p);
					return {
						...q,
						preflightVaultPaths: allowedPaths,
						preflightVaultHits: allowedPaths.length,
					};
				});
				return {
					...session.plan,
					subQuestions,
					totalPreflightVaultHits: uniquePaths.size,
				};
			})()
		: null;

	const { formatted, filteredOutVaultCount } = formatEvidenceItemsForMcp(session.evidence, {
		includeContent,
		maxChars,
		pathGuard,
		plugin: ctx.plugin,
	});

	const rawSavedPath = session.savedRecord?.filePath;
	const savedPath =
		rawSavedPath && filterVaultPath(rawSavedPath) ? rawSavedPath : undefined;

	const draft = session.draft
		? {
				title: session.draft.title,
				usedEvidenceIds: session.draft.usedEvidenceIds,
				unusedEvidenceIds: session.draft.unusedEvidenceIds,
				strippedHallucinatedIds: session.draft.strippedHallucinatedIds,
				conflicts: session.draft.conflicts,
				knowledgeGaps: session.draft.knowledgeGaps,
				hasTimelineSection: session.draft.hasTimelineSection,
				createdAt: session.draft.createdAt,
				...(includeDraftMarkdown
					? { fullMarkdown: applyReadLimit(session.draft.fullMarkdown, maxChars) }
					: {}),
			}
		: null;

	return mcpJsonResult({
		id: session.id,
		origin: session.origin ?? 'ui',
		topic: session.topic,
		scope: session.scope,
		depth: session.depth,
		templateId: session.templateId,
		...(session.customInstructions ? { customInstructions: session.customInstructions } : {}),
		createdAt: session.createdAt,
		updatedAt: session.updatedAt,
		...(savedPath ? { savedPath } : {}),
		filteredOutVaultCount,
		plan: filteredPlan,
		evidence: formatted,
		draft,
	});
};

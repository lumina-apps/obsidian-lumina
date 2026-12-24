/**
 * finalizeReportHandler.ts
 *
 * MCP `finalize_research_report` Pro 도구 핸들러.
 * 기존 리서치 세션의 근거 ID와 외부/채팅 에이전트가 작성한 초안을 받아
 * LLM 호출 없이 결정론적으로 인용 검증·환각 제거·참고문헌 조립·노트 저장을 수행합니다.
 */

import { getStringOptArg } from '../../../core/mcp/server/handlerHelpers';
import type { PathGuard } from '../../../core/mcp/server/pathGuard';
import { assertProToolAccess } from '../../../core/mcp/server/proToolGuard';
import type { ToolArguments, ToolHandlerContext, ToolResult } from '../../../core/mcp/server/toolTypes';
import type {
	ResearchDraftResult,
	ResearchInsightConflict,
} from '../../../shared/types/research.types';
import { normalizeError } from '../../../shared/utils/errorUtils';
import { verifyAndFormatCitations } from '../engine/citationVerifier';
import { resolveDeepResearchPreferences } from '../researchPreferences';
import {
	loadAllResearchSessionsMerged,
	saveMcpResearchSession,
} from '../researchSessionPersistence';
import {
	assembleResearchNoteMarkdown,
	cleanReportTitle,
	extractLeadingMarkdownTitle,
	saveResearchNote,
} from '../writer/researchNoteWriter';
import {
	MAX_DRAFT_MARKDOWN_CHARS,
	mcpErrorResult,
	mcpJsonResult,
	parseTemplateIdArg,
	resolveMcpCustomTemplate,
	validateMcpTargetFolder,
} from './researchMcpShared';

function parseConflictsArg(raw: unknown): ResearchInsightConflict[] {
	if (!Array.isArray(raw)) return [];
	const parsed: ResearchInsightConflict[] = [];
	for (const item of raw) {
		if (!item || typeof item !== 'object') continue;
		const rec = item as Record<string, unknown>;
		if (
			typeof rec.claimA === 'string' &&
			typeof rec.sourceA === 'string' &&
			typeof rec.claimB === 'string' &&
			typeof rec.sourceB === 'string' &&
			typeof rec.summary === 'string'
		) {
			parsed.push({
				claimA: rec.claimA,
				sourceA: rec.sourceA,
				claimB: rec.claimB,
				sourceB: rec.sourceB,
				summary: rec.summary,
			});
		}
	}
	return parsed;
}

function parseStringArrayArg(raw: unknown): string[] | undefined {
	if (!Array.isArray(raw)) return undefined;
	return raw
		.filter((v): v is string => typeof v === 'string')
		.map((v) => v.trim())
		.filter((v) => v.length > 0);
}

/**
 * 외부/채팅 에이전트가 작성한 `[Ek]` 인용 초안을 세션 근거 기준으로 검증·조립하고 저장합니다.
 * (`LLM 호출 0회`, `researchStore` 및 UI `research-sessions.json` 미수정)
 */
export const finalizeReportHandler = async (
	args: ToolArguments,
	ctx: ToolHandlerContext,
	pathGuard: PathGuard,
): Promise<ToolResult> => {
	const blocked = assertProToolAccess('deep-research', 'finalize_research_report');
	if (blocked) return blocked;

	const sessionId = getStringOptArg(args, 'sessionId')?.trim() ?? '';
	if (!sessionId) {
		return mcpErrorResult('"sessionId" must be a non-empty string.');
	}

	const draftMarkdown = getStringOptArg(args, 'draftMarkdown') ?? '';
	if (!draftMarkdown.trim()) {
		return mcpErrorResult('"draftMarkdown" must be a non-empty markdown string.');
	}
	if (draftMarkdown.length > MAX_DRAFT_MARKDOWN_CHARS) {
		return mcpErrorResult(
			`"draftMarkdown" exceeds maximum length (${MAX_DRAFT_MARKDOWN_CHARS} characters).`,
		);
	}

	const sessions = await loadAllResearchSessionsMerged(ctx.plugin.app, ctx.plugin.manifest?.dir);
	const session = sessions.find((s) => s.id === sessionId);
	if (!session) {
		return mcpErrorResult(`Research session not found: ${sessionId}`);
	}

	const prefs = resolveDeepResearchPreferences(ctx.plugin.settings);
	const tplRes = parseTemplateIdArg(args, session.templateId ?? prefs.defaultTemplate ?? 'briefing');
	if (!tplRes.ok) return tplRes.errorResult;
	const { templateId } = tplRes;

	const dryRun = args.dryRun === true;
	const targetFolderRes = validateMcpTargetFolder(
		getStringOptArg(args, 'targetFolder') ?? prefs.defaultFolder ?? '',
		dryRun,
		ctx,
		pathGuard,
	);
	if (!targetFolderRes.ok) return targetFolderRes.errorResult;
	const { targetFolder } = targetFolderRes;

	const customTpl = await resolveMcpCustomTemplate(
		templateId,
		getStringOptArg(args, 'customTemplatePath') ?? session.customTemplatePath,
		prefs,
		ctx,
		pathGuard,
	);
	if (!customTpl.ok) return customTpl.errorResult;

	// 볼트 근거는 현재 pathGuard 정책 기준으로 재필터링
	const allowedEvidence = session.evidence.filter(
		(item) =>
			item.sourceType !== 'vault' ||
			(Boolean(item.path) && pathGuard.isAgentPathAllowed(item.path as string, ctx.plugin)),
	);

	const selectedIdsArg = parseStringArrayArg(args.selectedEvidenceIds);
	const selectedIdSet = selectedIdsArg ? new Set(selectedIdsArg) : null;
	const selectedEvidence = allowedEvidence.filter((item) =>
		selectedIdSet ? selectedIdSet.has(item.id) : item.selected !== false,
	);

	if (selectedEvidence.length === 0) {
		return mcpErrorResult('No allowed evidence items available in the session for citation verification.');
	}

	const responseLanguage = ctx.plugin.settings?.chat?.responseLanguage;
	const verified = verifyAndFormatCitations(draftMarkdown, selectedEvidence, {
		responseLanguage,
	});

	const { title: extractedH1, bodyWithoutTitle } = extractLeadingMarkdownTitle(
		verified.verifiedMarkdown,
	);
	const titleOverride = getStringOptArg(args, 'title')?.trim();
	const resolvedTitle =
		cleanReportTitle(titleOverride || extractedH1 || session.plan?.title || session.topic) ||
		cleanReportTitle(session.topic) ||
		'Deep Research Report';

	const usedVaultCount = verified.usedEvidenceIds.filter((id) =>
		selectedEvidence.some((item) => item.id === id && item.sourceType === 'vault'),
	).length;
	const usedWebCount = verified.usedEvidenceIds.filter((id) =>
		selectedEvidence.some((item) => item.id === id && item.sourceType === 'web'),
	).length;

	const conflicts = parseConflictsArg(args.conflicts);
	const knowledgeGaps = parseStringArrayArg(args.knowledgeGaps) ?? [];
	const createdAt = Date.now();

	const fullMarkdown = assembleResearchNoteMarkdown({
		title: resolvedTitle,
		topic: session.topic,
		scope: session.scope,
		depth: session.depth,
		templateId,
		bodyMarkdown: bodyWithoutTitle,
		conflicts,
		knowledgeGaps,
		referencesMarkdown: verified.referencesMarkdown,
		usedVaultCount,
		usedWebCount,
		createdAt,
		responseLanguage,
		customTemplateContent: customTpl.content,
	});

	if (dryRun) {
		return mcpJsonResult({
			dryRun: true,
			sessionId,
			title: resolvedTitle,
			targetFolder,
			templateId,
			usedEvidenceIds: verified.usedEvidenceIds,
			unusedEvidenceIds: verified.unusedEvidenceIds,
			strippedHallucinatedIds: verified.strippedHallucinatedIds,
			usedVaultCount,
			usedWebCount,
			fullMarkdown,
		});
	}

	try {
		const saved = await saveResearchNote(ctx.plugin.app, {
			title: resolvedTitle,
			fullMarkdown,
			targetFolder,
			openAfterSave: false,
		});

		// MCP 세션만 갱신 (UI 세션 파일 research-sessions.json은 수정하지 않음)
		if (session.origin === 'mcp') {
			const updatedDraft: ResearchDraftResult = {
				title: resolvedTitle,
				bodyMarkdown: bodyWithoutTitle,
				fullMarkdown,
				referencesMarkdown: verified.referencesMarkdown,
				usedEvidenceIds: verified.usedEvidenceIds,
				unusedEvidenceIds: verified.unusedEvidenceIds,
				strippedHallucinatedIds: verified.strippedHallucinatedIds,
				webCitationNumbers: verified.webCitationNumbers,
				conflicts,
				knowledgeGaps,
				hasTimelineSection: false,
				createdAt,
			};
			await saveMcpResearchSession(
				ctx.plugin.app,
				{
					...session,
					templateId,
					draft: updatedDraft,
					savedRecord: saved,
					updatedAt: Date.now(),
				},
				ctx.plugin.manifest?.dir,
			);
		}

		return mcpJsonResult({
			dryRun: false,
			sessionId,
			createdPath: saved.filePath,
			title: resolvedTitle,
			templateId,
			usedEvidenceIds: verified.usedEvidenceIds,
			unusedEvidenceIds: verified.unusedEvidenceIds,
			strippedHallucinatedIds: verified.strippedHallucinatedIds,
			usedVaultCount,
			usedWebCount,
		});
	} catch (err) {
		return mcpErrorResult(`Failed to save finalized research report: ${normalizeError(err).message}`);
	}
};

/**
 * runResearchHandler.ts
 *
 * MCP `run_deep_research` Pro 도구 핸들러.
 * `ResearchStateMachine`을 헤드리스로 전체 실행(플랜→수집↔갭 분석→합성→검증)하고
 * 결과를 볼트 노트로 저장(또는 `dryRun` 미리보기) 및 MCP 전용 세션에 기록합니다.
 * - `origin === 'local'`: 기본 `depth='standard'`, 시간 제한 없음
 * - `origin === 'remote'`: 기본 `depth='quick'`, `maxDurationMs=45000` (만료 시 부분 합성)
 */

import { getStringOptArg } from '../../../core/mcp/server/handlerHelpers';
import type { PathGuard } from '../../../core/mcp/server/pathGuard';
import { assertProToolAccess } from '../../../core/mcp/server/proToolGuard';
import type { ToolArguments, ToolHandlerContext, ToolResult } from '../../../core/mcp/server/toolTypes';
import type { ResearchPersistedSession } from '../../../shared/types/research.types';
import { normalizeError } from '../../../shared/utils/errorUtils';
import { ResearchStateMachine } from '../engine/researchStateMachine';
import { resolveDeepResearchPreferences } from '../researchPreferences';
import { getEffectiveResearchLimits } from '../researchProGuard';
import { saveMcpResearchSession } from '../researchSessionPersistence';
import { getResearchTemplateDefinition } from '../templates/researchTemplates';
import { saveResearchNote } from '../writer/researchNoteWriter';
import {
	acquireMcpResearchRunSlot,
	createMcpSessionId,
	isMcpWebSearchReady,
	mcpErrorResult,
	mcpJsonResult,
	parseCustomInstructionsArg,
	parseDepthArg,
	parseScopeArg,
	parseTemplateIdArg,
	parseTopicArg,
	resolveAgentVaultScope,
	resolveMaxDurationMs,
	resolveMcpCustomTemplate,
	resolveMcpLlm,
	resolveMcpReranker,
	SYNTHESIS_RESERVE_MS,
	validateMcpTargetFolder,
} from './researchMcpShared';

/**
 * 딥리서치 전체 파이프라인을 헤드리스로 실행해 검증된 보고서를 저장합니다.
 * (`researchStore` 및 UI `research-sessions.json`을 변경하지 않음)
 */
export const runDeepResearchHandler = async (
	args: ToolArguments,
	ctx: ToolHandlerContext,
	pathGuard: PathGuard,
): Promise<ToolResult> => {
	const blocked = assertProToolAccess('deep-research', 'run_deep_research');
	if (blocked) return blocked;

	const topicRes = parseTopicArg(args);
	if (!topicRes.ok) return topicRes.errorResult;
	const { topic } = topicRes;

	const prefs = resolveDeepResearchPreferences(ctx.plugin.settings);
	const scopeRes = parseScopeArg(args, prefs.defaultScope ?? 'vault');
	if (!scopeRes.ok) return scopeRes.errorResult;
	const { scope } = scopeRes;

	const webReady = isMcpWebSearchReady(ctx);
	if (scope === 'web' && !webReady) {
		return mcpErrorResult('Web search provider is not configured for scope "web".');
	}

	const defaultDepth = ctx.origin === 'remote' ? 'quick' : 'standard';
	const depthRes = parseDepthArg(args, defaultDepth);
	if (!depthRes.ok) return depthRes.errorResult;
	const { depth } = depthRes;

	const tplRes = parseTemplateIdArg(args, prefs.defaultTemplate ?? 'briefing');
	if (!tplRes.ok) return tplRes.errorResult;
	const { templateId } = tplRes;

	const instRes = parseCustomInstructionsArg(args);
	if (!instRes.ok) return instRes.errorResult;
	const { customInstructions } = instRes;

	const dryRun = args.dryRun === true;
	const targetFolderRes = validateMcpTargetFolder(
		getStringOptArg(args, 'targetFolder') ?? prefs.defaultFolder ?? '',
		dryRun,
		ctx,
		pathGuard,
	);
	if (!targetFolderRes.ok) return targetFolderRes.errorResult;
	const { targetFolder } = targetFolderRes;

	const vaultScope = resolveAgentVaultScope(args, ctx, pathGuard);
	if (!vaultScope.ok) return vaultScope.errorResult;

	const customTpl = await resolveMcpCustomTemplate(
		templateId,
		getStringOptArg(args, 'customTemplatePath'),
		prefs,
		ctx,
		pathGuard,
	);
	if (!customTpl.ok) return customTpl.errorResult;

	const llm = resolveMcpLlm(ctx);
	if (!llm) {
		return mcpErrorResult('No verified LLM provider/model configured for Deep Research.');
	}

	const maxDurationMs = resolveMaxDurationMs(args.maxDurationMs, ctx.origin);

	const slotRes = acquireMcpResearchRunSlot(ctx.signal);
	if (!slotRes.ok) return slotRes.errorResult;
	const runSlot = slotRes.slot;

	const machine = new ResearchStateMachine();
	const onSlotAbort = () => machine.cancelAll();
	runSlot.controller.signal.addEventListener('abort', onSlotAbort, { once: true });

	let collectTimeoutId: number | undefined;
	let hardTimeoutId: number | undefined;
	let planFinished = false;
	let timedOut = false;
	let partial = false;
	if (maxDurationMs !== undefined) {
		const collectBudgetMs = Math.max(5000, maxDurationMs - SYNTHESIS_RESERVE_MS);
		collectTimeoutId = window.setTimeout(() => {
			if (!planFinished) {
				// 플래닝 단계에서 이미 수집 예산을 초과한 경우 즉시 중단해 이후 execute() 진입을 방지
				timedOut = true;
				runSlot.controller.abort();
				return;
			}
			if (machine.requestStopAndSynthesize()) {
				partial = true;
			}
		}, collectBudgetMs);
		hardTimeoutId = window.setTimeout(() => {
			// 합성·검증을 포함한 전체 실행이 예산을 초과하면 하드 중단
			timedOut = true;
			runSlot.controller.abort();
		}, maxDurationMs);
	}

	try {
		const limits = getEffectiveResearchLimits(depth, true);
		const template = getResearchTemplateDefinition(templateId);
		const reranker = resolveMcpReranker(ctx);

		const plan = await machine.plan({
			app: ctx.plugin.app,
			provider: llm.provider,
			modelId: llm.modelId,
			topic,
			scope,
			limits,
			indexer: ctx.plugin.indexer,
			allowedPaths: vaultScope.allowedPaths,
			minSimilarity: ctx.plugin.settings?.rag?.minSimilarity,
			hybridAlpha: ctx.plugin.settings?.rag?.hybridAlpha,
			responseLanguage: ctx.plugin.settings?.chat?.responseLanguage,
			ttftTimeoutMs: ctx.plugin.settings?.chat?.ttftTimeoutMs,
			interTokenTimeoutMs: ctx.plugin.settings?.chat?.interTokenTimeoutMs,
			isWebConfigured: webReady,
			template,
			customTemplateContent: customTpl.content,
			customInstructions,
			signal: runSlot.controller.signal,
		});
		planFinished = true;
		if (runSlot.controller.signal.aborted) {
			throw new Error('Research cancelled');
		}

		const { evidence, draft } = await machine.execute({
			app: ctx.plugin.app,
			provider: llm.provider,
			modelId: llm.modelId,
			indexer: ctx.plugin.indexer,
			webSearchSettings: ctx.plugin.settings?.webSearch,
			plan,
			scope,
			depth,
			templateId,
			template,
			customTemplateContent: customTpl.content,
			customInstructions,
			limits,
			allowedPaths: vaultScope.allowedPaths,
			filterVaultPath: vaultScope.filterVaultPath,
			minSimilarity: ctx.plugin.settings?.rag?.minSimilarity,
			hybridAlpha: ctx.plugin.settings?.rag?.hybridAlpha,
			...(reranker ? { reranker } : {}),
			responseLanguage: ctx.plugin.settings?.chat?.responseLanguage,
			maxOutputTokens: ctx.plugin.settings?.chat?.maxOutputTokens,
			ttftTimeoutMs: ctx.plugin.settings?.chat?.ttftTimeoutMs,
			interTokenTimeoutMs: ctx.plugin.settings?.chat?.interTokenTimeoutMs,
			...(llm.isLocal ? { reduceReasoning: { effort: 'off' } } : {}),
			signal: runSlot.controller.signal,
		});

		const savedRecord = dryRun
			? null
			: await saveResearchNote(ctx.plugin.app, {
					title: draft.title,
					fullMarkdown: draft.fullMarkdown,
					targetFolder,
					openAfterSave: false,
				});

		const sessionId = createMcpSessionId();
		const now = Date.now();
		const safeEvidence = evidence.filter(
			(item) => item.sourceType !== 'vault' || (Boolean(item.path) && vaultScope.filterVaultPath(item.path as string)),
		);
		const session: ResearchPersistedSession = {
			id: sessionId,
			origin: 'mcp',
			topic,
			scope,
			depth,
			templateId,
			...(templateId === 'custom' && customTpl.normalizedPath
				? { customTemplatePath: customTpl.normalizedPath }
				: {}),
			...(customInstructions ? { customInstructions } : {}),
			plan,
			evidence: safeEvidence,
			draft,
			savedRecord,
			createdAt: draft.createdAt ?? now,
			updatedAt: now,
		};
		await saveMcpResearchSession(ctx.plugin.app, session, ctx.plugin.manifest?.dir);

		return mcpJsonResult({
			dryRun,
			sessionId,
			...(savedRecord ? { createdPath: savedRecord.filePath } : {}),
			title: draft.title,
			topic,
			scope,
			depth,
			templateId,
			partial,
			evidenceCount: safeEvidence.length,
			usedEvidenceIds: draft.usedEvidenceIds,
			unusedEvidenceIds: draft.unusedEvidenceIds,
			strippedHallucinatedIds: draft.strippedHallucinatedIds,
			conflicts: draft.conflicts,
			knowledgeGaps: draft.knowledgeGaps,
			...(draft.truncated ? { truncated: true } : {}),
			...(dryRun ? { content: draft.fullMarkdown } : {}),
		});
	} catch (err) {
		if (runSlot.controller.signal.aborted) {
			return mcpErrorResult(
				timedOut
					? `Deep Research run timed out after ${maxDurationMs}ms.`
					: 'Deep Research run aborted.',
			);
		}
		return mcpErrorResult(`Deep Research run failed: ${normalizeError(err).message}`);
	} finally {
		if (collectTimeoutId !== undefined) {
			window.clearTimeout(collectTimeoutId);
		}
		if (hardTimeoutId !== undefined) {
			window.clearTimeout(hardTimeoutId);
		}
		runSlot.controller.signal.removeEventListener('abort', onSlotAbort);
		runSlot.release();
	}
};

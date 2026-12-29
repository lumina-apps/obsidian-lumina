/**
 * collectEvidenceHandler.ts
 *
 * MCP `collect_research_evidence` Pro 도구 핸들러.
 * 하위 질문 분해(또는 직접 지정 시 플래너 생략) + 볼트 하이브리드 RAG/리랭커 + 웹 추출
 * + 선택적 갭 분석을 헤드리스로 수행하고 `EvidenceStore` JSON과 `sessionId`를 반환합니다.
 */

import { getNumberArg, getStringOptArg } from '../../../core/mcp/server/handlerHelpers';
import type { PathGuard } from '../../../core/mcp/server/pathGuard';
import { assertProToolAccess } from '../../../core/mcp/server/proToolGuard';
import type { ToolArguments, ToolHandlerContext, ToolResult } from '../../../core/mcp/server/toolTypes';
import type {
	ResearchPersistedSession,
	ResearchPlan,
	ResearchSubQuestion,
} from '../../../shared/types/research.types';
import { normalizeError } from '../../../shared/utils/errorUtils';
import { ResearchStateMachine } from '../engine/researchStateMachine';
import { resolveDeepResearchPreferences } from '../researchPreferences';
import { getEffectiveResearchLimits } from '../researchProGuard';
import { saveMcpResearchSession } from '../researchSessionPersistence';
import { getResearchTemplateDefinition } from '../templates/researchTemplates';
import {
	acquireMcpResearchRunSlot,
	createMcpSessionId,
	formatEvidenceItemsForMcp,
	isMcpWebSearchReady,
	MAX_MANUAL_SUBQUESTIONS,
	mcpErrorResult,
	mcpJsonResult,
	parseCustomInstructionsArg,
	parseDepthArg,
	parseScopeArg,
	parseTemplateIdArg,
	resolveAgentVaultScope,
	resolveMaxDurationMs,
	resolveMcpCustomTemplate,
	resolveMcpLlm,
	resolveMcpReranker,
	resolveResponseMaxChars,
} from './researchMcpShared';
import { parseTopicArg } from './researchMcpShared';

/**
 * 볼트 + 웹 멀티라운드 근거를 헤드리스로 수집해 MCP 세션에 저장하고 구조화 JSON을 반환합니다.
 * (`researchStore` 및 UI `research-sessions.json`을 변경하지 않음)
 */
export const collectEvidenceHandler = async (
	args: ToolArguments,
	ctx: ToolHandlerContext,
	pathGuard: PathGuard,
): Promise<ToolResult> => {
	const blocked = assertProToolAccess('deep-research', 'collect_research_evidence');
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

	const depthRes = parseDepthArg(args, 'standard');
	if (!depthRes.ok) return depthRes.errorResult;
	const { depth } = depthRes;

	const tplRes = parseTemplateIdArg(args, prefs.defaultTemplate ?? 'briefing');
	if (!tplRes.ok) return tplRes.errorResult;
	const { templateId } = tplRes;

	const instRes = parseCustomInstructionsArg(args);
	if (!instRes.ok) return instRes.errorResult;
	const { customInstructions } = instRes;

	const rawRounds = getNumberArg(args, 'rounds');
	const rounds = rawRounds !== undefined ? Math.max(1, Math.min(3, Math.round(rawRounds))) : 1;
	const runGapAnalysis = typeof args.gapAnalysis === 'boolean' ? args.gapAnalysis : rounds > 1;

	// 수동 subQuestions가 전달되면 플래너 LLM 호출을 생략 (0-LLM 수집 경로 지원)
	let manualQuestions: ResearchSubQuestion[] | null = null;
	if (args.subQuestions !== undefined) {
		if (!Array.isArray(args.subQuestions)) {
			return mcpErrorResult('"subQuestions" must be an array of non-empty strings.');
		}
		const cleaned = args.subQuestions
			.filter((q): q is string => typeof q === 'string')
			.map((q) => q.trim())
			.filter((q) => q.length > 0)
			.slice(0, MAX_MANUAL_SUBQUESTIONS);
		if (cleaned.length === 0) {
			return mcpErrorResult('"subQuestions" must contain at least one non-empty question.');
		}
		manualQuestions = cleaned.map((q, idx) => ({
			id: `q${idx + 1}`,
			question: q,
			vaultQuery: q,
			webQuery: q,
			enabled: true,
		}));
	}

	const rawIncludeContent = getStringOptArg(args, 'includeContent')?.trim() || 'snippet';
	if (rawIncludeContent !== 'snippet' && rawIncludeContent !== 'full') {
		return mcpErrorResult('Invalid "includeContent". Expected "snippet" or "full".');
	}
	const includeContent: 'snippet' | 'full' = rawIncludeContent;
	const maxChars = resolveResponseMaxChars(getNumberArg(args, 'maxChars'), ctx.limitRead);
	const maxDurationMs = resolveMaxDurationMs(args.maxDurationMs, ctx.origin);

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

	const needsLlm = !manualQuestions || runGapAnalysis || rounds > 1;
	const llm = needsLlm ? resolveMcpLlm(ctx) : null;
	if (needsLlm && !llm) {
		return mcpErrorResult('No verified LLM provider/model configured for Deep Research planning or gap analysis.');
	}

	const slotRes = acquireMcpResearchRunSlot(ctx.signal);
	if (!slotRes.ok) return slotRes.errorResult;
	const runSlot = slotRes.slot;

	const machine = new ResearchStateMachine();
	const onSlotAbort = () => machine.cancelAll();
	runSlot.controller.signal.addEventListener('abort', onSlotAbort, { once: true });

	let timeoutId: number | undefined;
	let timedOut = false;
	if (maxDurationMs !== undefined) {
		timeoutId = window.setTimeout(() => {
			timedOut = true;
			const stopped = machine.requestStopAndSynthesize();
			if (!stopped) {
				// onSlotAbort를 통해 machine.cancelAll()과 signal.aborted 상태를 함께 동기화
				runSlot.controller.abort();
			}
		}, maxDurationMs);
	}

	try {
		const baseLimits = getEffectiveResearchLimits(depth, true);
		const limits = {
			...baseLimits,
			maxRounds: rounds,
		};
		const template = getResearchTemplateDefinition(templateId);
		let plan: ResearchPlan;
		let usedPlannerLlm = false;

		if (manualQuestions) {
			plan = {
				topic,
				rationale: 'Provided directly by MCP caller.',
				subQuestions: manualQuestions,
				estimatedLlmCalls: runGapAnalysis ? Math.max(1, rounds - 1) : 0,
				estimatedWebCalls: scope === 'vault' || !webReady ? 0 : manualQuestions.length * rounds,
				totalPreflightVaultHits: 0,
			};
		} else if (llm) {
			usedPlannerLlm = true;
			plan = await machine.plan({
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
		} else {
			return mcpErrorResult('LLM provider is required to decompose sub-questions.');
		}
		if (runSlot.controller.signal.aborted) {
			throw new Error('Research cancelled');
		}

		// plan 단계에서 반환된 사전진단 경로에도 경로 가드 필터 적용
		plan = {
			...plan,
			subQuestions: plan.subQuestions.map((q) => {
				if (!q.preflightVaultPaths) return q;
				const filteredPaths = q.preflightVaultPaths.filter(vaultScope.filterVaultPath);
				return { ...q, preflightVaultPaths: filteredPaths, preflightVaultHits: filteredPaths.length };
			}),
		};

		const reranker = resolveMcpReranker(ctx);
		const collected = await machine.collect({
			app: ctx.plugin.app,
			indexer: ctx.plugin.indexer,
			webSearchSettings: ctx.plugin.settings?.webSearch,
			scope,
			questions: plan.subQuestions,
			limits,
			provider: llm?.provider,
			modelId: llm?.modelId,
			topic,
			template,
			customTemplateContent: customTpl.content,
			customInstructions,
			allowedPaths: vaultScope.allowedPaths,
			filterVaultPath: vaultScope.filterVaultPath,
			minSimilarity: ctx.plugin.settings?.rag?.minSimilarity,
			hybridAlpha: ctx.plugin.settings?.rag?.hybridAlpha,
			...(reranker ? { reranker } : {}),
			responseLanguage: ctx.plugin.settings?.chat?.responseLanguage,
			ttftTimeoutMs: ctx.plugin.settings?.chat?.ttftTimeoutMs,
			interTokenTimeoutMs: ctx.plugin.settings?.chat?.interTokenTimeoutMs,
			runGapAnalysis,
			signal: runSlot.controller.signal,
		});

		const { formatted, filteredOutVaultCount } = formatEvidenceItemsForMcp(collected.evidence, {
			includeContent,
			maxChars,
			pathGuard,
			plugin: ctx.plugin,
		});

		const sessionId = createMcpSessionId();
		const now = Date.now();
		const safeEvidence = collected.evidence.filter(
			(item) => item.sourceType !== 'vault' || (item.path && vaultScope.filterVaultPath(item.path)),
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
			draft: null,
			savedRecord: null,
			createdAt: now,
			updatedAt: now,
		};
		await saveMcpResearchSession(ctx.plugin.app, session, ctx.plugin.manifest?.dir);

		const vaultCount = formatted.filter((e) => e.sourceType === 'vault').length;
		const webCount = formatted.filter((e) => e.sourceType === 'web').length;

		return mcpJsonResult({
			sessionId,
			topic,
			scope,
			depth,
			roundsCompleted: collected.roundsCompleted,
			partial: Boolean(collected.stoppedEarly || timedOut),
			usedPlannerLlm,
			evidenceCount: formatted.length,
			vaultCount,
			webCount,
			filteredOutVaultCount,
			knowledgeGaps: collected.knowledgeGaps,
			subQuestions: plan.subQuestions,
			evidence: formatted,
		});
	} catch (err) {
		if (runSlot.controller.signal.aborted) {
			return mcpErrorResult(
				timedOut
					? `Deep Research evidence collection timed out after ${maxDurationMs}ms.`
					: 'Deep Research evidence collection aborted.',
			);
		}
		return mcpErrorResult(`Failed to collect research evidence: ${normalizeError(err).message}`);
	} finally {
		if (timeoutId !== undefined) {
			window.clearTimeout(timeoutId);
		}
		runSlot.controller.signal.removeEventListener('abort', onSlotAbort);
		runSlot.release();
	}
};

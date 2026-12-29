/**
 * planResearchHandler.ts
 *
 * MCP `plan_deep_research` Pro 도구 핸들러.
 * 1단계(`machine.plan`)만 실행해 하위 질문, 볼트 사전진단(`preflightVaultHits`),
 * 예상 LLM/웹 호출 수를 반환하며, `openView: true`일 때만 유휴 Studio에 주입합니다.
 */

import { getStringOptArg } from '../../../core/mcp/server/handlerHelpers';
import type { PathGuard } from '../../../core/mcp/server/pathGuard';
import { assertProToolAccess } from '../../../core/mcp/server/proToolGuard';
import type { ToolArguments, ToolHandlerContext, ToolResult } from '../../../core/mcp/server/toolTypes';
import { getResearchState, patchResearchState, resetResearchStore } from '../../../core/store/researchStore';
import { activateMainView } from '../../../core/views/viewHelper';
import { DEEP_RESEARCH_VIEW_TYPE } from '../../../shared/constants/viewTypes';
import type { ResearchPhase } from '../../../shared/types/research.types';
import { normalizeError } from '../../../shared/utils/errorUtils';
import { ResearchStateMachine } from '../engine/researchStateMachine';
import { resolveDeepResearchPreferences } from '../researchPreferences';
import { getEffectiveResearchLimits } from '../researchProGuard';
import { getResearchTemplateDefinition } from '../templates/researchTemplates';
import {
	isMcpWebSearchReady,
	mcpErrorResult,
	mcpJsonResult,
	parseCustomInstructionsArg,
	parseDepthArg,
	parseScopeArg,
	parseTemplateIdArg,
	parseTopicArg,
	resolveAgentVaultScope,
	resolveMcpCustomTemplate,
	resolveMcpLlm,
} from './researchMcpShared';

/** Studio가 활성 실행 중인지 판정하는 단계 집합 */
const ACTIVE_STUDIO_PHASES: ReadonlySet<ResearchPhase> = new Set([
	'planning',
	'collecting',
	'gap-analyzing',
	'synthesizing',
	'verifying',
	'saving',
]);

/**
 * 1단계 리서치 플랜과 볼트 사전진단 결과를 생성합니다.
 * `openView: true`인 경우에만 유휴 상태인 Deep Research Studio에 플랜을 주입합니다.
 */
export const planDeepResearchHandler = async (
	args: ToolArguments,
	ctx: ToolHandlerContext,
	pathGuard: PathGuard,
): Promise<ToolResult> => {
	const blocked = assertProToolAccess('deep-research', 'plan_deep_research');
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

	const openView = args.openView === true;
	if (openView && ACTIVE_STUDIO_PHASES.has(getResearchState().phase)) {
		return mcpErrorResult(
			'Deep Research Studio is currently busy. Wait for the active run to finish or cancel it before loading a new plan.',
		);
	}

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
		return mcpErrorResult('No verified LLM provider/model configured for Deep Research planning.');
	}

	const machine = new ResearchStateMachine();
	try {
		const limits = getEffectiveResearchLimits(depth, true);
		const template = getResearchTemplateDefinition(templateId);
		const rawPlan = await machine.plan({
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
			signal: ctx.signal,
		});

		const uniquePaths = new Set<string>();
		const filteredSubQuestions = rawPlan.subQuestions.map((q) => {
			if (!q.preflightVaultPaths) return q;
			const allowedPaths = q.preflightVaultPaths.filter(vaultScope.filterVaultPath);
			for (const p of allowedPaths) uniquePaths.add(p);
			return {
				...q,
				preflightVaultPaths: allowedPaths,
				preflightVaultHits: allowedPaths.length,
			};
		});
		const filteredPlan = {
			...rawPlan,
			subQuestions: filteredSubQuestions,
			totalPreflightVaultHits: uniquePaths.size,
		};

		let openedView = false;
		if (openView) {
			if (ACTIVE_STUDIO_PHASES.has(getResearchState().phase)) {
				return mcpErrorResult(
					'Deep Research Studio became busy while planning. Plan was not loaded into the view.',
				);
			}
			// 새 세션 ID 발급 및 이전 세션 잔여 상태(MOC·진행 로그·강조 근거 등) 일괄 초기화
			resetResearchStore({ preserveRecent: true, preservePrefs: true });
			patchResearchState({
				topic,
				scope,
				vaultFilter: vaultScope.folderPath ? 'folder' : 'all',
				vaultFolderPath: vaultScope.folderPath ?? '',
				depth,
				templateId,
				...(templateId === 'custom' && customTpl.normalizedPath
					? { customTemplatePath: customTpl.normalizedPath }
					: { customTemplatePath: '' }),
				customInstructions: customInstructions ?? '',
				plan: filteredPlan,
				phase: 'plan-review',
			});
			if (ctx.plugin.app?.workspace) {
				await activateMainView(ctx.plugin.app.workspace, DEEP_RESEARCH_VIEW_TYPE);
				openedView = true;
			}
		}

		return mcpJsonResult({
			topic,
			scope,
			depth,
			templateId,
			openedView,
			plan: filteredPlan,
		});
	} catch (err) {
		if (ctx.signal?.aborted) {
			return mcpErrorResult('Deep Research planning aborted.');
		}
		return mcpErrorResult(`Failed to generate research plan: ${normalizeError(err).message}`);
	}
};

/**
 * researchStateMachine.ts
 *
 * 딥리서치 5단계 결정론적 상태 머신:
 * [1. Planner] → [HITL Plan Review] → [2. Collector] ↔ [3. Gap Analyzer (Pro)]
 * → [4. Synthesizer] → [5. Verifier / Writer]
 *
 * 수집 중 `requestStopAndSynthesize()` 호출 시 확보된 EvidenceStore로 즉시 합성 단계에 진입합니다.
 */

import type { App } from 'obsidian';
import type { ILLMProvider } from '../../../shared/types/llm.types';
import type {
	EffectiveResearchLimits,
	ResearchDepth,
	ResearchDraftResult,
	ResearchEvidenceItem,
	ResearchPhase,
	ResearchPlan,
	ResearchScope,
	ResearchSubQuestion,
	ResearchTemplateId,
} from '../../../shared/types/research.types';
import type { WebSearchSettings } from '../../../core/settings/settings.types';
import { isWebSearchProviderConfigured } from '../../../shared/utils/webSearchConfig';
import type { VaultIndexer } from '../../rag/indexer';
import type { createWebSearchProvider } from '../../web-search/webSearchService';
import {
	extractCustomTemplateHeadings,
	type ResearchTemplateDefinition,
} from '../templates/researchTemplates';
import {
	assembleResearchNoteMarkdown,
	cleanReportTitle,
	extractLeadingMarkdownTitle,
} from '../writer/researchNoteWriter';
import { verifyAndFormatCitations } from './citationVerifier';
import { EvidenceStore } from './evidenceStore';
import { analyzeResearchGaps } from './researchGapAnalyzer';
import {
	collectEvidenceForQuestions,
	type ResearchRerankFn,
	type ResearchRerankerConfig,
} from './researchCollector';
import { generateResearchPlan } from './researchPlanner';
import { synthesizeResearchReport } from './researchSynthesizer';

/** 상태 머신 콜백 */
export interface ResearchMachineCallbacks {
	onPhaseChange?: (phase: ResearchPhase, message: string, round?: number) => void;
	onEvidenceUpdated?: (evidence: ResearchEvidenceItem[]) => void;
	onStreamChunk?: (accumulatedMarkdown: string) => void;
}

/** 플랜 실행 파라미터 */
export interface ExecuteResearchPlanParams {
	app: App;
	provider: ILLMProvider;
	modelId: string;
	indexer: VaultIndexer | null;
	webSearchSettings?: WebSearchSettings;
	plan: ResearchPlan;
	scope: ResearchScope;
	depth: ResearchDepth;
	templateId: ResearchTemplateId;
	template: ResearchTemplateDefinition;
	customTemplateContent?: string;
	/** 사용자 추가 지시 사항 */
	customInstructions?: string;
	limits: EffectiveResearchLimits;
	allowedPaths?: string[] | null;
	minSimilarity?: number;
	hybridAlpha?: number;
	/** 선택적 볼트 검색 리랭커 설정 */
	reranker?: ResearchRerankerConfig;
	/** 테스트 주입용 리랭킹 함수 */
	rerankFn?: ResearchRerankFn;
	responseLanguage?: string;
	callbacks?: ResearchMachineCallbacks;
	webProviderFactory?: typeof createWebSearchProvider;
}

/**
 * 멀티라운드 탐색에서 1라운드가 전체 볼트 슬롯을 독점하지 않도록 라운드별 누적 상한을 계산합니다.
 */
export function computeRoundMaxVaultSources(
	maxVaultSources: number,
	round: number,
	maxRounds: number,
): number {
	if (maxVaultSources <= 0) return 0;
	if (maxRounds <= 1 || round >= maxRounds) return maxVaultSources;
	if (maxRounds === 2) {
		return Math.max(1, Math.min(maxVaultSources, Math.round(maxVaultSources * 0.7)));
	}
	if (maxRounds === 3) {
		const ratio = round === 1 ? 0.65 : 0.85;
		return Math.max(1, Math.min(maxVaultSources, Math.round(maxVaultSources * ratio)));
	}
	const ratio = 0.65 + ((Math.max(1, round) - 1) / (maxRounds - 1)) * 0.35;
	return Math.max(1, Math.min(maxVaultSources, Math.round(maxVaultSources * ratio)));
}

/** 재합성 파라미터 */
export interface ResynthesizeParams {
	provider: ILLMProvider;
	modelId: string;
	topic: string;
	planTitle?: string;
	scope: ResearchScope;
	depth: ResearchDepth;
	templateId: ResearchTemplateId;
	template: ResearchTemplateDefinition;
	customTemplateContent?: string;
	/** 사용자 추가 지시 사항 */
	customInstructions?: string;
	subQuestions: readonly ResearchSubQuestion[];
	selectedEvidence: readonly ResearchEvidenceItem[];
	enableInsightCallouts: boolean;
	responseLanguage?: string;
	callbacks?: ResearchMachineCallbacks;
}

/**
 * 취소 및 부분 작성 전환을 지원하는 딥리서치 상태 머신.
 */
export class ResearchStateMachine {
	private runAbort: AbortController | null = null;
	private collectAbort: AbortController | null = null;
	private stopAndSynthesizeFlag = false;
	private evidenceStore = new EvidenceStore();

	/** 현재 수집된 근거 스냅샷 */
	public getEvidenceSnapshot(): ResearchEvidenceItem[] {
		return this.evidenceStore.toArray();
	}

	/** 수집 단계만 중단하고 현재 확보된 자료로 즉시 합성 단계에 진입합니다. */
	public requestStopAndSynthesize(): boolean {
		if (!this.collectAbort) return false;
		this.stopAndSynthesizeFlag = true;
		this.collectAbort.abort();
		return true;
	}

	/** 전체 실행을 즉시 취소합니다. */
	public cancelAll(): void {
		this.stopAndSynthesizeFlag = false;
		this.collectAbort?.abort();
		this.runAbort?.abort();
		this.collectAbort = null;
		this.runAbort = null;
	}

	/** 1단계: 플랜 생성 및 볼트 사전진단 */
	public async plan(params: {
		app: App;
		provider: ILLMProvider;
		modelId: string;
		topic: string;
		scope: ResearchScope;
		limits: EffectiveResearchLimits;
		indexer: VaultIndexer | null;
		allowedPaths?: string[] | null;
		minSimilarity?: number;
		hybridAlpha?: number;
		responseLanguage?: string;
		isWebConfigured?: boolean;
		template?: ResearchTemplateDefinition;
		customTemplateContent?: string;
		customInstructions?: string;
		callbacks?: ResearchMachineCallbacks;
	}): Promise<ResearchPlan> {
		this.cancelAll();
		this.runAbort = new AbortController();
		params.callbacks?.onPhaseChange?.('planning', 'Generating research plan…', 0);
		try {
			const customTemplateHeadings =
				params.template?.id === 'custom' && params.customTemplateContent
					? extractCustomTemplateHeadings(params.customTemplateContent)
					: undefined;
			const plan = await generateResearchPlan({
				app: params.app,
				provider: params.provider,
				modelId: params.modelId,
				topic: params.topic,
				scope: params.scope,
				maxSubQuestions: params.limits.maxSubQuestions,
				maxRounds: params.limits.maxRounds,
				enableInsightCallouts: params.limits.enableInsightCallouts,
				indexer: params.indexer,
				allowedPaths: params.allowedPaths,
				minSimilarity: params.minSimilarity,
				hybridAlpha: params.hybridAlpha,
				responseLanguage: params.responseLanguage,
				isWebConfigured: params.isWebConfigured,
				template: params.template,
				customTemplateHeadings,
				customInstructions: params.customInstructions,
				signal: this.runAbort.signal,
			});
			if (this.runAbort?.signal.aborted) throw new Error('Research cancelled');
			params.callbacks?.onPhaseChange?.('plan-review', 'Review your research plan before starting.', 0);
			return plan;
		} finally {
			this.runAbort = null;
		}
	}

	/** 2~5단계: 수집 → (갭 분석 ↔ 추가 수집) → 합성 → 인용 검증 */
	public async execute(params: ExecuteResearchPlanParams): Promise<{
		evidence: ResearchEvidenceItem[];
		draft: ResearchDraftResult;
	}> {
		this.cancelAll();
		this.stopAndSynthesizeFlag = false;
		this.evidenceStore = new EvidenceStore();
		this.runAbort = new AbortController();
		const runSignal = this.runAbort.signal;
		const cb = params.callbacks;

		let round = 1;
		let pendingQuestions: ResearchSubQuestion[] = params.plan.subQuestions.filter(
			(q) => q.enabled && q.question.trim().length > 0,
		);
		const knowledgeGaps: string[] = [];
		const ws = params.webSearchSettings;
		const activeWebProvider = ws?.enabled
			? ws.providers.find((p) => p.type === ws.activeProviderId)
			: undefined;
		const isWebConfigured = Boolean(ws?.enabled && isWebSearchProviderConfigured(activeWebProvider));
		const customTemplateHeadings =
			params.template.id === 'custom' && params.customTemplateContent
				? extractCustomTemplateHeadings(params.customTemplateContent)
				: undefined;

		try {
			while (round <= params.limits.maxRounds && pendingQuestions.length > 0) {
				if (runSignal.aborted) throw new Error('Research cancelled');
				if (this.stopAndSynthesizeFlag) break;

				this.collectAbort = new AbortController();
				const onRunAbort = () => this.collectAbort?.abort();
				runSignal.addEventListener('abort', onRunAbort, { once: true });

				const roundMaxVaultSources = computeRoundMaxVaultSources(
					params.limits.maxVaultSources,
					round,
					params.limits.maxRounds,
				);
				cb?.onPhaseChange?.('collecting', `Collecting evidence (Round ${round}/${params.limits.maxRounds})…`, round);
				try {
					await collectEvidenceForQuestions({
						app: params.app,
						indexer: params.indexer,
						webSearchSettings: params.webSearchSettings,
						scope: params.scope,
						questions: pendingQuestions,
						evidenceStore: this.evidenceStore,
						maxVaultSources: roundMaxVaultSources,
						maxWebSources: params.limits.maxWebSources,
						enableWebFullExtract: params.limits.enableWebFullExtract,
						allowedPaths: params.allowedPaths,
						minSimilarity: params.minSimilarity,
						hybridAlpha: params.hybridAlpha,
						reranker: params.reranker,
						rerankFn: params.rerankFn,
						signal: this.collectAbort.signal,
						shouldStop: () => this.stopAndSynthesizeFlag || runSignal.aborted,
						onProgress: (msg) => cb?.onPhaseChange?.('collecting', msg, round),
						onEvidenceUpdated: (items) => cb?.onEvidenceUpdated?.(items),
						webProviderFactory: params.webProviderFactory,
					});
				} finally {
					runSignal.removeEventListener('abort', onRunAbort);
					this.collectAbort = null;
				}

				if (runSignal.aborted) throw new Error('Research cancelled');
				if (this.stopAndSynthesizeFlag || round >= params.limits.maxRounds) break;

				// Pro Standard / Deep 모드: 갭 분석 후 부족한 질문만 다음 라운드 수집
				cb?.onPhaseChange?.('gap-analyzing', `Analyzing evidence gaps after Round ${round}…`, round);
				const gapResult = await analyzeResearchGaps({
					provider: params.provider,
					modelId: params.modelId,
					topic: params.plan.topic,
					scope: params.scope,
					subQuestions: params.plan.subQuestions,
					evidence: this.evidenceStore.toArray(),
					responseLanguage: params.responseLanguage,
					isWebConfigured,
					template: params.template,
					customTemplateHeadings,
					customInstructions: params.customInstructions,
					signal: runSignal,
				});
				if (runSignal.aborted) throw new Error('Research cancelled');
				for (const g of gapResult.knowledgeGaps) {
					if (!knowledgeGaps.includes(g)) knowledgeGaps.push(g);
				}
				pendingQuestions = gapResult.followUpQuestions;
				round++;
			}

			const finalEvidence = this.evidenceStore.toArray();
			const selected = this.evidenceStore.getSelected();
			if (selected.length === 0) {
				throw new Error('No evidence collected to synthesize a report.');
			}

			const draft = await this.synthesizeAndVerify({
				provider: params.provider,
				modelId: params.modelId,
				topic: params.plan.topic,
				planTitle: params.plan.title,
				scope: params.scope,
				depth: params.depth,
				templateId: params.templateId,
				template: params.template,
				customTemplateContent: params.customTemplateContent,
				customInstructions: params.customInstructions,
				subQuestions: params.plan.subQuestions,
				selectedEvidence: selected,
				enableInsightCallouts: params.limits.enableInsightCallouts,
				initialKnowledgeGaps: knowledgeGaps,
				responseLanguage: params.responseLanguage,
				signal: runSignal,
				callbacks: cb,
			});

			return { evidence: finalEvidence, draft };
		} finally {
			this.collectAbort = null;
			this.runAbort = null;
			this.stopAndSynthesizeFlag = false;
		}
	}

	/** 재검색 없이 사용자가 선택한 출처만으로 4~5단계만 재실행합니다. */
	public async resynthesize(params: ResynthesizeParams): Promise<ResearchDraftResult> {
		this.cancelAll();
		this.runAbort = new AbortController();
		try {
			return await this.synthesizeAndVerify({
				...params,
				signal: this.runAbort.signal,
			});
		} finally {
			this.runAbort = null;
		}
	}

	private async synthesizeAndVerify(params: {
		provider: ILLMProvider;
		modelId: string;
		topic: string;
		planTitle?: string;
		scope: ResearchScope;
		depth: ResearchDepth;
		templateId: ResearchTemplateId;
		template: ResearchTemplateDefinition;
		customTemplateContent?: string;
		customInstructions?: string;
		subQuestions: readonly ResearchSubQuestion[];
		selectedEvidence: readonly ResearchEvidenceItem[];
		enableInsightCallouts: boolean;
		initialKnowledgeGaps?: readonly string[];
		responseLanguage?: string;
		signal: AbortSignal;
		callbacks?: ResearchMachineCallbacks;
	}): Promise<ResearchDraftResult> {
		if (params.signal.aborted) throw new Error('Research cancelled');
		params.callbacks?.onPhaseChange?.('synthesizing', 'Synthesizing report from collected evidence…');
		const synth = await synthesizeResearchReport({
			provider: params.provider,
			modelId: params.modelId,
			topic: params.topic,
			subQuestions: params.subQuestions,
			selectedEvidence: params.selectedEvidence,
			template: params.template,
			customTemplateContent: params.customTemplateContent,
			depth: params.depth,
			customInstructions: params.customInstructions,
			enableInsightCallouts: params.enableInsightCallouts,
			initialKnowledgeGaps: params.initialKnowledgeGaps,
			responseLanguage: params.responseLanguage,
			signal: params.signal,
			onProgress: (msg) => params.callbacks?.onPhaseChange?.('synthesizing', msg),
			onStreamChunk: (md) => params.callbacks?.onStreamChunk?.(md),
		});

		if (params.signal.aborted) throw new Error('Research cancelled');
		params.callbacks?.onPhaseChange?.('verifying', 'Verifying citations and building references…');
		const verified = verifyAndFormatCitations(synth.rawMarkdown, params.selectedEvidence, {
			responseLanguage: params.responseLanguage,
		});

		const usedVaultCount = verified.usedEvidenceIds.filter((id) =>
			params.selectedEvidence.some((item) => item.id === id && item.sourceType === 'vault'),
		).length;
		const usedWebCount = verified.usedEvidenceIds.filter((id) =>
			params.selectedEvidence.some((item) => item.id === id && item.sourceType === 'web'),
		).length;

		// 보고서 본문 첫 줄에 `# 제목`이 있으면 추출하고 중복 H1을 제거
		const { title: extractedH1, bodyWithoutTitle } = extractLeadingMarkdownTitle(verified.verifiedMarkdown);
		const resolvedTitle =
			cleanReportTitle(extractedH1 || params.planTitle || params.topic) ||
			cleanReportTitle(params.topic) ||
			'Deep Research Report';

		const fullMarkdown = assembleResearchNoteMarkdown({
			title: resolvedTitle,
			topic: params.topic,
			scope: params.scope,
			depth: params.depth,
			templateId: params.templateId,
			bodyMarkdown: bodyWithoutTitle,
			conflicts: synth.conflicts,
			knowledgeGaps: synth.knowledgeGaps,
			referencesMarkdown: verified.referencesMarkdown,
			usedVaultCount,
			usedWebCount,
			responseLanguage: params.responseLanguage,
			customTemplateContent: params.customTemplateContent,
		});

		const draft: ResearchDraftResult = {
			title: resolvedTitle,
			bodyMarkdown: bodyWithoutTitle,
			fullMarkdown,
			referencesMarkdown: verified.referencesMarkdown,
			usedEvidenceIds: verified.usedEvidenceIds,
			unusedEvidenceIds: verified.unusedEvidenceIds,
			strippedHallucinatedIds: verified.strippedHallucinatedIds,
			webCitationNumbers: verified.webCitationNumbers,
			conflicts: synth.conflicts,
			knowledgeGaps: synth.knowledgeGaps,
			hasTimelineSection: synth.hasTimelineSection,
			createdAt: Date.now(),
		};

		params.callbacks?.onPhaseChange?.('review', 'Research report ready for review.');
		return draft;
	}
}

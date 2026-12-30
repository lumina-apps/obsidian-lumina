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
import { t } from '../../../shared/locales/helpers';
import type { ILLMProvider, ReasoningOptions } from '../../../shared/types/llm.types';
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
	/** 볼트 검색 결과 적재 전 경로 허용 여부를 확인하는 선택 필터 */
	filterVaultPath?: (path: string) => boolean;
	minSimilarity?: number;
	hybridAlpha?: number;
	/** 선택적 볼트 검색 리랭커 설정 */
	reranker?: ResearchRerankerConfig;
	/** 테스트 주입용 리랭킹 함수 */
	rerankFn?: ResearchRerankFn;
	responseLanguage?: string;
	/** 사용자 설정 최대 출력 토큰 */
	maxOutputTokens?: number;
	/** 최종 보고서(Reduce) 1차 합성에 적용할 추론 옵션 (로컬 모델 등) */
	reduceReasoning?: ReasoningOptions;
	/** Map-Reduce 배치 요약 동시 실행 상한 (로컬 모델은 1, 클라우드 모델은 최대 3) */
	mapConcurrency?: number;
	/** 첫 토큰 대기 타임아웃(ms) */
	ttftTimeoutMs?: number;
	/** 스트림 토큰 간 유휴 타임아웃(ms) */
	interTokenTimeoutMs?: number;
	/** 외부 요청 취소 시그널 */
	signal?: AbortSignal;
	callbacks?: ResearchMachineCallbacks;
	webProviderFactory?: typeof createWebSearchProvider;
}

/** 수집 전용(`collect`) 파라미터 */
export interface CollectResearchEvidenceParams {
	app: App;
	indexer: VaultIndexer | null;
	webSearchSettings?: WebSearchSettings;
	scope: ResearchScope;
	questions: readonly ResearchSubQuestion[];
	limits: EffectiveResearchLimits;
	/** 갭 분석 수행 시에만 필요한 LLM 프로바이더 */
	provider?: ILLMProvider;
	/** 갭 분석 수행 시에만 필요한 LLM 모델 ID */
	modelId?: string;
	/** 갭 분석 프롬프트에 사용할 주제 */
	topic?: string;
	template?: ResearchTemplateDefinition;
	customTemplateContent?: string;
	customInstructions?: string;
	allowedPaths?: string[] | null;
	/** 볼트 검색 결과 적재 전 경로 허용 여부를 확인하는 선택 필터 */
	filterVaultPath?: (path: string) => boolean;
	minSimilarity?: number;
	hybridAlpha?: number;
	reranker?: ResearchRerankerConfig;
	rerankFn?: ResearchRerankFn;
	responseLanguage?: string;
	/** 갭 분석 실행 여부 (미지정 시 `limits.maxRounds > 1`이면 활성) */
	runGapAnalysis?: boolean;
	/** 첫 토큰 대기 타임아웃(ms) */
	ttftTimeoutMs?: number;
	/** 스트림 토큰 간 유휴 타임아웃(ms) */
	interTokenTimeoutMs?: number;
	/** 외부 요청 취소 시그널 */
	signal?: AbortSignal;
	callbacks?: ResearchMachineCallbacks;
	webProviderFactory?: typeof createWebSearchProvider;
}

/** 수집 전용(`collect`) 결과 */
export interface CollectResearchEvidenceResult {
	evidence: ResearchEvidenceItem[];
	knowledgeGaps: string[];
	roundsCompleted: number;
	stoppedEarly: boolean;
}

/** 외부 AbortSignal을 내부 AbortController에 연결하고 해제 함수를 반환합니다. */
function attachExternalSignal(
	controller: AbortController,
	externalSignal?: AbortSignal,
): () => void {
	if (!externalSignal) return () => {};
	if (externalSignal.aborted) {
		controller.abort();
		return () => {};
	}
	const onAbort = () => controller.abort();
	externalSignal.addEventListener('abort', onAbort, { once: true });
	return () => externalSignal.removeEventListener('abort', onAbort);
}

/**
 * 멀티라운드 탐색에서 1라운드가 전체 출처 슬롯을 독점하지 않도록 라운드별 누적 상한을 계산합니다.
 */
function computeRoundMaxSources(
	maxSources: number,
	round: number,
	maxRounds: number,
): number {
	if (maxSources <= 0) return 0;
	if (maxRounds <= 1 || round >= maxRounds) return maxSources;
	if (maxRounds === 2) {
		return Math.max(1, Math.min(maxSources, Math.round(maxSources * 0.7)));
	}
	if (maxRounds === 3) {
		const ratio = round === 1 ? 0.65 : 0.85;
		return Math.max(1, Math.min(maxSources, Math.round(maxSources * ratio)));
	}
	const ratio = 0.65 + ((Math.max(1, round) - 1) / (maxRounds - 1)) * 0.35;
	return Math.max(1, Math.min(maxSources, Math.round(maxSources * ratio)));
}

/**
 * 멀티라운드 탐색에서 1라운드가 전체 볼트 슬롯을 독점하지 않도록 라운드별 누적 상한을 계산합니다.
 */
export function computeRoundMaxVaultSources(
	maxVaultSources: number,
	round: number,
	maxRounds: number,
): number {
	return computeRoundMaxSources(maxVaultSources, round, maxRounds);
}

/**
 * 멀티라운드 탐색에서 1라운드가 전체 웹 슬롯을 독점하지 않도록 라운드별 누적 상한을 계산합니다.
 */
export function computeRoundMaxWebSources(
	maxWebSources: number,
	round: number,
	maxRounds: number,
): number {
	return computeRoundMaxSources(maxWebSources, round, maxRounds);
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
	/** 사용자 설정 최대 출력 토큰 */
	maxOutputTokens?: number;
	/** 최종 보고서(Reduce) 1차 합성에 적용할 추론 옵션 (로컬 모델 등) */
	reduceReasoning?: ReasoningOptions;
	/** Map-Reduce 배치 요약 동시 실행 상한 (로컬 모델은 1, 클라우드 모델은 최대 3) */
	mapConcurrency?: number;
	/** 첫 토큰 대기 타임아웃(ms) */
	ttftTimeoutMs?: number;
	/** 스트림 토큰 간 유휴 타임아웃(ms) */
	interTokenTimeoutMs?: number;
	callbacks?: ResearchMachineCallbacks;
}

/**
 * 취소 및 부분 작성 전환을 지원하는 딥리서치 상태 머신.
 */
export class ResearchStateMachine {
	private runAbort: AbortController | null = null;
	private collectAbort: AbortController | null = null;
	private gapAbort: AbortController | null = null;
	private inCollectionPhase = false;
	private stopAndSynthesizeFlag = false;
	private evidenceStore = new EvidenceStore();

	/** 현재 수집된 근거 스냅샷 */
	public getEvidenceSnapshot(): ResearchEvidenceItem[] {
		return this.evidenceStore.toArray();
	}

	/** 수집·갭 분석 단계만 중단하고 현재 확보된 자료로 즉시 합성 단계에 진입합니다. */
	public requestStopAndSynthesize(): boolean {
		if (!this.inCollectionPhase && !this.collectAbort && !this.gapAbort) return false;
		this.stopAndSynthesizeFlag = true;
		this.collectAbort?.abort();
		this.gapAbort?.abort();
		return true;
	}

	/** 전체 실행을 즉시 취소합니다. */
	public cancelAll(): void {
		this.stopAndSynthesizeFlag = false;
		this.inCollectionPhase = false;
		this.collectAbort?.abort();
		this.gapAbort?.abort();
		this.runAbort?.abort();
		this.collectAbort = null;
		this.gapAbort = null;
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
		ttftTimeoutMs?: number;
		interTokenTimeoutMs?: number;
		signal?: AbortSignal;
		callbacks?: ResearchMachineCallbacks;
	}): Promise<ResearchPlan> {
		this.cancelAll();
		const runAbort = new AbortController();
		this.runAbort = runAbort;
		const detachExternal = attachExternalSignal(runAbort, params.signal);
		params.callbacks?.onPhaseChange?.('planning', t('deepResearch.progressMsg.generatingPlan'), 0);
		try {
			if (runAbort.signal.aborted) throw new Error('Research cancelled');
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
				maxVaultSources: params.limits.maxVaultSources,
				maxWebSources: params.limits.maxWebSources,
				indexer: params.indexer,
				allowedPaths: params.allowedPaths,
				minSimilarity: params.minSimilarity,
				hybridAlpha: params.hybridAlpha,
				responseLanguage: params.responseLanguage,
				isWebConfigured: params.isWebConfigured,
				template: params.template,
				customTemplateHeadings,
				customInstructions: params.customInstructions,
				ttftTimeoutMs: params.ttftTimeoutMs,
				interTokenTimeoutMs: params.interTokenTimeoutMs,
				signal: runAbort.signal,
			});
			if (runAbort.signal.aborted) throw new Error('Research cancelled');
			params.callbacks?.onPhaseChange?.('plan-review', t('deepResearch.progressMsg.reviewPlan'), 0);
			return plan;
		} finally {
			detachExternal();
			this.runAbort = null;
		}
	}

	/** 2~3단계 전용: 합성 없이 근거 수집 및 선택적 갭 분석만 수행합니다. */
	public async collect(params: CollectResearchEvidenceParams): Promise<CollectResearchEvidenceResult> {
		this.cancelAll();
		this.stopAndSynthesizeFlag = false;
		this.evidenceStore = new EvidenceStore();
		const runAbort = new AbortController();
		this.runAbort = runAbort;
		const detachExternal = attachExternalSignal(runAbort, params.signal);

		const runGapAnalysis = params.runGapAnalysis ?? params.limits.maxRounds > 1;
		const allowSingleRoundGap = Boolean(params.runGapAnalysis && params.limits.maxRounds === 1);

		try {
			const loopResult = await this.runCollectionLoop({
				app: params.app,
				indexer: params.indexer,
				webSearchSettings: params.webSearchSettings,
				scope: params.scope,
				questions: params.questions,
				limits: params.limits,
				provider: params.provider,
				modelId: params.modelId,
				topic: params.topic ?? '',
				template: params.template,
				customTemplateContent: params.customTemplateContent,
				customInstructions: params.customInstructions,
				allowedPaths: params.allowedPaths,
				filterVaultPath: params.filterVaultPath,
				minSimilarity: params.minSimilarity,
				hybridAlpha: params.hybridAlpha,
				reranker: params.reranker,
				rerankFn: params.rerankFn,
				responseLanguage: params.responseLanguage,
				ttftTimeoutMs: params.ttftTimeoutMs,
				interTokenTimeoutMs: params.interTokenTimeoutMs,
				callbacks: params.callbacks,
				webProviderFactory: params.webProviderFactory,
				runSignal: runAbort.signal,
				runGapAnalysis,
				allowSingleRoundGap,
			});
			return {
				evidence: this.evidenceStore.toArray(),
				knowledgeGaps: loopResult.knowledgeGaps,
				roundsCompleted: loopResult.roundsCompleted,
				stoppedEarly: loopResult.stoppedEarly,
			};
		} finally {
			detachExternal();
			this.inCollectionPhase = false;
			this.collectAbort = null;
			this.gapAbort = null;
			this.runAbort = null;
			this.stopAndSynthesizeFlag = false;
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
		const runAbort = new AbortController();
		this.runAbort = runAbort;
		const detachExternal = attachExternalSignal(runAbort, params.signal);
		const runSignal = runAbort.signal;
		const cb = params.callbacks;

		try {
			const { knowledgeGaps, stoppedEarly, webError } = await this.runCollectionLoop({
				app: params.app,
				indexer: params.indexer,
				webSearchSettings: params.webSearchSettings,
				scope: params.scope,
				questions: params.plan.subQuestions,
				limits: params.limits,
				provider: params.provider,
				modelId: params.modelId,
				topic: params.plan.topic,
				template: params.template,
				customTemplateContent: params.customTemplateContent,
				customInstructions: params.customInstructions,
				allowedPaths: params.allowedPaths,
				filterVaultPath: params.filterVaultPath,
				minSimilarity: params.minSimilarity,
				hybridAlpha: params.hybridAlpha,
				reranker: params.reranker,
				rerankFn: params.rerankFn,
				responseLanguage: params.responseLanguage,
				ttftTimeoutMs: params.ttftTimeoutMs,
				interTokenTimeoutMs: params.interTokenTimeoutMs,
				callbacks: cb,
				webProviderFactory: params.webProviderFactory,
				runSignal,
				runGapAnalysis: true,
				allowSingleRoundGap: false,
			});

			// 웹 검색이 포함된 실행에서 사용자가 조기 중단하지 않았는데 웹 프로바이더가 전부 실패해
			// 웹 근거가 0건이면 합성에 들어가지 않고 복구 화면으로 중단해 사용자 선택을 받습니다.
			const webEvidenceCount = this.evidenceStore.getCountByType('web');
			if (
				params.scope !== 'vault' &&
				!stoppedEarly &&
				!runSignal.aborted &&
				webEvidenceCount === 0 &&
				webError
			) {
				throw new Error(t('deepResearch.errors.webSearchFailed', { reason: webError }));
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
				maxOutputTokens: params.maxOutputTokens,
				reduceReasoning: params.reduceReasoning,
				mapConcurrency: params.mapConcurrency,
				ttftTimeoutMs: params.ttftTimeoutMs,
				interTokenTimeoutMs: params.interTokenTimeoutMs,
				signal: runSignal,
				callbacks: cb,
			});

			return { evidence: finalEvidence, draft };
		} finally {
			detachExternal();
			this.inCollectionPhase = false;
			this.collectAbort = null;
			this.gapAbort = null;
			this.runAbort = null;
			this.stopAndSynthesizeFlag = false;
		}
	}

	/** 수집↔갭 분석 루프 공용 구현 (`execute` 및 `collect` 공유) */
	private async runCollectionLoop(params: {
		app: App;
		indexer: VaultIndexer | null;
		webSearchSettings?: WebSearchSettings;
		scope: ResearchScope;
		questions: readonly ResearchSubQuestion[];
		limits: EffectiveResearchLimits;
		provider?: ILLMProvider;
		modelId?: string;
		topic: string;
		template?: ResearchTemplateDefinition;
		customTemplateContent?: string;
		customInstructions?: string;
		allowedPaths?: string[] | null;
		filterVaultPath?: (path: string) => boolean;
		minSimilarity?: number;
		hybridAlpha?: number;
		reranker?: ResearchRerankerConfig;
		rerankFn?: ResearchRerankFn;
		responseLanguage?: string;
		ttftTimeoutMs?: number;
		interTokenTimeoutMs?: number;
		callbacks?: ResearchMachineCallbacks;
		webProviderFactory?: typeof createWebSearchProvider;
		runSignal: AbortSignal;
		runGapAnalysis: boolean;
		allowSingleRoundGap: boolean;
	}): Promise<{ knowledgeGaps: string[]; roundsCompleted: number; stoppedEarly: boolean; webError?: string }> {
		const cb = params.callbacks;
		let round = 1;
		let roundsCompleted = 0;
		let pendingQuestions: ResearchSubQuestion[] = params.questions.filter(
			(q) => q.enabled && q.question.trim().length > 0,
		);
		const knowledgeGaps: string[] = [];
		let webError: string | undefined;
		const ws = params.webSearchSettings;
		const activeWebProvider = ws?.enabled
			? ws.providers.find((p) => p.type === ws.activeProviderId)
			: undefined;
		const isWebConfigured = Boolean(ws?.enabled && isWebSearchProviderConfigured(activeWebProvider));
		const customTemplateHeadings =
			params.template?.id === 'custom' && params.customTemplateContent
				? extractCustomTemplateHeadings(params.customTemplateContent)
				: undefined;

		this.inCollectionPhase = true;
		try {
			while (round <= params.limits.maxRounds && pendingQuestions.length > 0) {
				if (params.runSignal.aborted) throw new Error('Research cancelled');
				if (this.stopAndSynthesizeFlag) break;

				this.collectAbort = new AbortController();
				const onRunAbort = () => this.collectAbort?.abort();
				params.runSignal.addEventListener('abort', onRunAbort, { once: true });

				const roundMaxVaultSources = computeRoundMaxVaultSources(
					params.limits.maxVaultSources,
					round,
					params.limits.maxRounds,
				);
				const roundMaxWebSources = computeRoundMaxWebSources(
					params.limits.maxWebSources,
					round,
					params.limits.maxRounds,
				);
				cb?.onPhaseChange?.(
					'collecting',
					t('deepResearch.progressMsg.collectingRound', {
						round,
						maxRounds: params.limits.maxRounds,
					}),
					round,
				);
				try {
					const collectRes = await collectEvidenceForQuestions({
						app: params.app,
						indexer: params.indexer,
						webSearchSettings: params.webSearchSettings,
						scope: params.scope,
						questions: pendingQuestions,
						evidenceStore: this.evidenceStore,
						maxVaultSources: roundMaxVaultSources,
						maxWebSources: roundMaxWebSources,
						enableWebFullExtract: params.limits.enableWebFullExtract,
						allowedPaths: params.allowedPaths,
						filterVaultPath: params.filterVaultPath,
						minSimilarity: params.minSimilarity,
						hybridAlpha: params.hybridAlpha,
						reranker: params.reranker,
						rerankFn: params.rerankFn,
						signal: this.collectAbort.signal,
						shouldStop: () => this.stopAndSynthesizeFlag || params.runSignal.aborted,
						onProgress: (msg) => cb?.onPhaseChange?.('collecting', msg, round),
						onEvidenceUpdated: (items) => cb?.onEvidenceUpdated?.(items),
						webProviderFactory: params.webProviderFactory,
					});
					if (collectRes.webError && !webError) {
						webError = collectRes.webError;
					}
				} finally {
					params.runSignal.removeEventListener('abort', onRunAbort);
					this.collectAbort = null;
				}

				roundsCompleted = round;
				if (params.runSignal.aborted) throw new Error('Research cancelled');
				if (this.stopAndSynthesizeFlag) break;

				const hasMoreRounds = round < params.limits.maxRounds;
				const shouldRunGap =
					params.runGapAnalysis &&
					Boolean(params.provider && params.modelId) &&
					(hasMoreRounds || params.allowSingleRoundGap);
				if (!shouldRunGap || !params.provider || !params.modelId) {
					break;
				}

				// Pro Standard / Deep 모드: 갭 분석 후 부족한 질문만 다음 라운드 수집
				cb?.onPhaseChange?.(
					'gap-analyzing',
					t('deepResearch.progressMsg.analyzingGapsRound', { round }),
					round,
				);
				const gapAbort = new AbortController();
				this.gapAbort = gapAbort;
				const onGapRunAbort = () => gapAbort.abort();
				params.runSignal.addEventListener('abort', onGapRunAbort, { once: true });
				let gapResult;
				try {
					gapResult = await analyzeResearchGaps({
						provider: params.provider,
						modelId: params.modelId,
						topic: params.topic,
						scope: params.scope,
						subQuestions: params.questions,
						evidence: this.evidenceStore.toArray(),
						responseLanguage: params.responseLanguage,
						isWebConfigured,
						template: params.template,
						customTemplateHeadings,
						customInstructions: params.customInstructions,
						ttftTimeoutMs: params.ttftTimeoutMs,
						interTokenTimeoutMs: params.interTokenTimeoutMs,
						signal: gapAbort.signal,
					});
				} finally {
					params.runSignal.removeEventListener('abort', onGapRunAbort);
					this.gapAbort = null;
				}
				if (params.runSignal.aborted) throw new Error('Research cancelled');
				if (this.stopAndSynthesizeFlag) break;
				for (const g of gapResult.knowledgeGaps) {
					if (!knowledgeGaps.includes(g)) knowledgeGaps.push(g);
				}
				if (!hasMoreRounds) break;
				pendingQuestions = gapResult.followUpQuestions;
				round++;
			}

			return {
				knowledgeGaps,
				roundsCompleted,
				stoppedEarly: this.stopAndSynthesizeFlag,
				...(webError ? { webError } : {}),
			};
		} finally {
			this.inCollectionPhase = false;
			this.collectAbort = null;
			this.gapAbort = null;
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
		maxOutputTokens?: number;
		reduceReasoning?: ReasoningOptions;
		mapConcurrency?: number;
		ttftTimeoutMs?: number;
		interTokenTimeoutMs?: number;
		signal: AbortSignal;
		callbacks?: ResearchMachineCallbacks;
	}): Promise<ResearchDraftResult> {
		if (params.signal.aborted) throw new Error('Research cancelled');
		params.callbacks?.onPhaseChange?.('synthesizing', t('deepResearch.progressMsg.synthesizingReport'));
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
			maxOutputTokens: params.maxOutputTokens,
			reduceReasoning: params.reduceReasoning,
			mapConcurrency: params.mapConcurrency,
			ttftTimeoutMs: params.ttftTimeoutMs,
			interTokenTimeoutMs: params.interTokenTimeoutMs,
			signal: params.signal,
			onProgress: (msg) => params.callbacks?.onPhaseChange?.('synthesizing', msg),
			onStreamChunk: (md) => params.callbacks?.onStreamChunk?.(md),
		});

		if (params.signal.aborted) throw new Error('Research cancelled');
		params.callbacks?.onPhaseChange?.('verifying', t('deepResearch.progressMsg.verifyingCitations'));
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
			...(synth.truncated ? { truncated: true } : {}),
			createdAt: Date.now(),
		};

		params.callbacks?.onPhaseChange?.('review', t('deepResearch.progressMsg.reportReady'));
		return draft;
	}
}

/**
 * researchController.ts
 *
 * 딥리서치 Studio UI와 5단계 상태 머신·세션 저장·볼트 저장·인라인 웹 연결을 조율하는 파사드 컨트롤러입니다.
 */

import { Notice, type App } from 'obsidian';
import type LuminaPlugin from '../../main';
import { createProvider, isLocalProvider } from '../../core/llm-providers';
import { canUseProFeature } from '../../core/store/entitlementStore';
import { indexingState } from '../../core/store/ragStore';
import {
	appendResearchProgressLog,
	createSessionId,
	getResearchState,
	patchResearchState,
	resetResearchStore,
} from '../../core/store/researchStore';
import { get } from 'svelte/store';
import type { VaultBacklinkTarget } from '../../core/vault/backlinkAppender';
import { debugLogger } from '../../shared/debugLogger';
import { t } from '../../shared/locales/helpers';
import type {
	ResearchDepth,
	ResearchScope,
	ResearchSubQuestion,
	ResearchTemplateId,
	ResearchVaultFilter,
} from '../../shared/types/research.types';
import type { LLMProviderConfig } from '../../shared/types/settings.types';
import { normalizeError } from '../../shared/utils/errorUtils';
import { findSupportedProvider } from '../../shared/utils/modelUtils';
import { requestProUpgrade } from '../../shared/utils/proUpgradeModal';
import { isWebSearchProviderConfigured } from '../../shared/utils/webSearchConfig';
import {
	resolveAllowedPathsForFolder,
	type ResearchRerankerConfig,
} from './engine/researchCollector';
import { reconcileEditedDraftCitations } from './engine/citationVerifier';
import { estimatePlanCalls } from './engine/researchPlanner';
import { ResearchStateMachine } from './engine/researchStateMachine';
import {
	resolveDeepResearchPreferences,
	resolveResearchLlmProviderAndModel,
} from './researchPreferences';
import {
	getEffectiveResearchLimits,
	isProResearchTemplate,
	validateResearchRunOptions,
} from './researchProGuard';
import { ResearchSaveService } from './researchSaveService';
import { ResearchSessionService } from './researchSessionService';
import {
	getResearchTemplateDefinition,
	loadCustomResearchTemplate,
	validateCustomResearchTemplatePath,
} from './templates/researchTemplates';
import { formatCustomResearchTemplateError } from './templates/researchTemplatePreviewBuilder';

/** 딥리서치 UI 파사드 컨트롤러 */
export class ResearchController {
	private readonly plugin: LuminaPlugin;
	private readonly app: App;
	private readonly machine = new ResearchStateMachine();
	private readonly saveService: ResearchSaveService;
	private readonly sessionService: ResearchSessionService;
	private destroyed = false;
	/** 취소·재시작된 이전 실행의 콜백·예외가 현재 상태를 덮어쓰지 않도록 구분하는 실행 세대 번호 */
	private activeRunId = 0;

	constructor(plugin: LuminaPlugin) {
		this.plugin = plugin;
		this.app = plugin.app;
		this.sessionService = new ResearchSessionService({
			plugin,
			app: plugin.app,
			isDestroyed: () => this.destroyed,
			getRunId: () => this.activeRunId,
			nextRunId: () => ++this.activeRunId,
			cancelAllMachine: () => this.machine.cancelAll(),
			cancelActiveRun: () => this.cancelActiveRun(),
			clearUndoAction: () => this.saveService.setLastSaveUndoAction(null, false),
			syncPlanEstimates: () => this.syncPlanEstimates(),
		});
		this.saveService = new ResearchSaveService({
			plugin,
			app: plugin.app,
			isDestroyed: () => this.destroyed,
			getRunId: () => this.activeRunId,
			nextRunId: () => ++this.activeRunId,
			clearDraftPersistTimer: () => this.sessionService.clearDraftPersistTimer(),
			persistCurrentSession: (runId) => this.sessionService.persistCurrentSession(runId),
		});
		this.syncInitialPreferences();
		void this.refreshRecentSessions();
	}

	/** 사용자 기본 설정을 초기 유휴 상태에 반영합니다. */
	public syncInitialPreferences(): void {
		const prefs = resolveDeepResearchPreferences(this.plugin.settings);
		const isPro = canUseProFeature('deep-research');
		const safeDepth: ResearchDepth = !isPro && prefs.defaultDepth !== 'quick' ? 'quick' : prefs.defaultDepth;
		const safeTemplate: ResearchTemplateId =
			!isPro && isProResearchTemplate(prefs.defaultTemplate) ? 'briefing' : prefs.defaultTemplate;
		const state = getResearchState();
		if (state.phase === 'idle' && !state.plan && !state.draft) {
			patchResearchState({
				scope: prefs.defaultScope,
				depth: safeDepth,
				templateId: safeTemplate,
				customTemplatePath: isPro ? prefs.customTemplatePath : '',
				targetFolder: prefs.defaultFolder,
			});
		}
	}

	/** 최근 세션 목록을 디스크에서 새로고침합니다. */
	public async refreshRecentSessions(): Promise<void> {
		await this.sessionService.refreshRecentSessions();
	}

	/** 옵션 변경 헬퍼 (Pro 잠금 시 업그레이드 모달 안내) */
	public setScope(scope: ResearchScope): void {
		patchResearchState({ scope });
		const plan = getResearchState().plan;
		if (plan) {
			this.patchPlanWithEstimates(plan.subQuestions);
		}
	}

	/** 현재 범위·웹 연결 상태에 맞춰 플랜 예상 호출 수를 재계산합니다. */
	public syncPlanEstimates(): void {
		const plan = getResearchState().plan;
		if (!plan) return;
		this.patchPlanWithEstimates(plan.subQuestions);
	}

	public setDepth(depth: ResearchDepth): void {
		if (depth !== 'quick' && !canUseProFeature('deep-research')) {
			requestProUpgrade(this.app, {
				focusFeature: 'deep-research',
				reasonMessage: t('deepResearch.pro.depthLocked'),
			});
			return;
		}
		patchResearchState({ depth });
	}

	public setTemplate(templateId: ResearchTemplateId): void {
		if (isProResearchTemplate(templateId) && !canUseProFeature('deep-research')) {
			requestProUpgrade(this.app, {
				focusFeature: 'deep-research',
				reasonMessage: t('deepResearch.pro.templateLocked'),
			});
			return;
		}
		patchResearchState({ templateId });
	}

	/** 볼트 커스텀 템플릿 경로 설정 (무료 사용자는 업그레이드 안내) */
	public setCustomTemplatePath(customTemplatePath: string): void {
		const trimmed = customTemplatePath.trim();
		if (trimmed && !canUseProFeature('deep-research')) {
			requestProUpgrade(this.app, {
				focusFeature: 'deep-research',
				reasonMessage: t('deepResearch.pro.templateLocked'),
			});
			return;
		}
		patchResearchState({ customTemplatePath: trimmed });
	}

	/** 사용자 추가 지시 사항 설정 (최대 500자) */
	public setCustomInstructions(customInstructions: string): void {
		patchResearchState({ customInstructions: customInstructions.slice(0, 500) });
	}

	public setVaultFilter(filter: ResearchVaultFilter, folderPath?: string): void {
		patchResearchState({
			vaultFilter: filter,
			...(folderPath !== undefined ? { vaultFolderPath: folderPath } : {}),
		});
	}

	/** 1단계: 플랜 생성 + 볼트 사전진단 */
	public async startPlanning(topicInput?: string): Promise<void> {
		const state = getResearchState();
		const topic = (topicInput ?? state.topic).trim();
		if (!topic) return;

		const webReady = this.isWebSearchReady();
		if (state.scope === 'web' && !webReady) {
			new Notice(t('deepResearch.webStatus.webOnlyBlocked'));
			return;
		}
		const vaultBlockReason = this.getVaultOnlyBlockReason(state.scope, webReady);
		if (vaultBlockReason) {
			new Notice(vaultBlockReason);
			return;
		}

		const isPro = canUseProFeature('deep-research');
		const check = validateResearchRunOptions({
			depth: state.depth,
			templateId: state.templateId,
			subQuestionsCount: 0,
			isPro,
		});
		if (!check.allowed) {
			requestProUpgrade(this.app, {
				focusFeature: 'deep-research',
				reasonMessage: check.reason,
			});
			return;
		}

		const template = getResearchTemplateDefinition(state.templateId);
		const customTpl = await this.loadValidatedCustomTemplate(state);
		if (!customTpl.ok) return;

		const llm = this.resolveLlmContext();
		if (!llm) return;

		const limits = getEffectiveResearchLimits(state.depth, isPro);
		const allowedPaths = this.resolveAllowedVaultPaths(state.vaultFilter, state.vaultFolderPath);
		const customInstructions = state.customInstructions.trim() || undefined;
		this.clearDraftPersistTimer();
		this.setLastSaveUndoAction(null, false);
		const runId = ++this.activeRunId;

		patchResearchState({
			sessionId: createSessionId(),
			sessionCreatedAt: Date.now(),
			topic,
			errorMessage: null,
			phase: 'planning',
			progressLog: [],
			draft: null,
			evidence: [],
			lastSaved: null,
			lastSaveUndoKind: null,
			isUndoingSave: false,
			isDraftDirty: false,
			evidenceSelectionDirty: false,
		});

		try {
			const plan = await this.machine.plan({
				app: this.app,
				provider: llm.provider,
				modelId: llm.modelId,
				topic,
				scope: state.scope,
				limits,
				indexer: this.plugin.indexer,
				allowedPaths,
				minSimilarity: this.plugin.settings.rag.minSimilarity,
				hybridAlpha: this.plugin.settings.rag.hybridAlpha,
				responseLanguage: this.plugin.settings.chat.responseLanguage,
				ttftTimeoutMs: this.plugin.settings.chat.ttftTimeoutMs,
				interTokenTimeoutMs: this.plugin.settings.chat.interTokenTimeoutMs,
				isWebConfigured: webReady,
				template,
				customTemplateContent: customTpl.content,
				customInstructions,
				callbacks: {
					onPhaseChange: (phase, message, round) => {
						if (this.destroyed || runId !== this.activeRunId) return;
						patchResearchState({ phase, currentRound: round ?? 0 });
						appendResearchProgressLog({ step: phase, message, round });
					},
				},
			});
			if (!this.destroyed && runId === this.activeRunId) {
				patchResearchState({ plan, phase: 'plan-review' });
			}
		} catch (err) {
			if (this.destroyed || runId !== this.activeRunId) return;
			const msg = normalizeError(err).message;
			debugLogger.logError('research', normalizeError(err));
			patchResearchState({ phase: 'idle', errorMessage: msg });
			new Notice(msg);
		}
	}

	/** 플랜 하위 질문 편집 (비활성 질문 재활성화 시 활성 질문 한도 검증) */
	public updateSubQuestion(id: string, patch: Partial<ResearchSubQuestion>): void {
		const state = getResearchState();
		const plan = state.plan;
		if (!plan) return;
		const target = plan.subQuestions.find((q) => q.id === id);
		if (!target) return;

		if (patch.enabled === true && !target.enabled) {
			const isPro = canUseProFeature('deep-research');
			const limits = getEffectiveResearchLimits(state.depth, isPro);
			const enabledCount = plan.subQuestions.filter((q) => q.enabled).length;
			if (enabledCount >= limits.maxSubQuestions) {
				this.notifySubQuestionLimitReached(state.depth, limits.maxSubQuestions, isPro);
				return;
			}
		}

		const subQuestions = plan.subQuestions.map((q) => {
			if (q.id !== id) return q;
			const next = { ...q, ...patch };
			if (patch.question !== undefined && patch.question !== q.question) {
				const prevQuestion = q.question.trim();
				const trimmed = patch.question.trim();
				// 쿼리가 직전 질문과 동일(자동 파생 상태)할 때만 새 질문을 따라갑니다.
				if (patch.vaultQuery === undefined && q.vaultQuery === prevQuestion) {
					next.vaultQuery = trimmed;
				}
				if (patch.webQuery === undefined && q.webQuery === prevQuestion) {
					next.webQuery = trimmed;
				}
			}
			// 공백만 입력된 검색어는 질문 원문 폴백이 동작하도록 빈 문자열로 정규화합니다.
			if (patch.vaultQuery !== undefined) {
				next.vaultQuery = patch.vaultQuery.trim() === '' ? '' : patch.vaultQuery;
			}
			if (patch.webQuery !== undefined) {
				next.webQuery = patch.webQuery.trim() === '' ? '' : patch.webQuery;
			}
			return next;
		});
		this.patchPlanWithEstimates(subQuestions);
	}

	public addSubQuestion(questionText: string = ''): void {
		const state = getResearchState();
		if (!state.plan) return;
		const isPro = canUseProFeature('deep-research');
		const limits = getEffectiveResearchLimits(state.depth, isPro);
		const enabledCount = state.plan.subQuestions.filter((q) => q.enabled).length;
		if (enabledCount >= limits.maxSubQuestions) {
			this.notifySubQuestionLimitReached(state.depth, limits.maxSubQuestions, isPro);
			return;
		}
		const trimmed = questionText.trim();
		const newItem: ResearchSubQuestion = {
			id: `q${Date.now().toString(36)}`,
			question: trimmed,
			vaultQuery: trimmed,
			webQuery: trimmed,
			enabled: true,
		};
		this.patchPlanWithEstimates([...state.plan.subQuestions, newItem]);
	}

	/** 활성 하위 질문 한도 도달 시 티어에 맞는 안내를 표시합니다. */
	private notifySubQuestionLimitReached(
		depth: ResearchDepth,
		maxSubQuestions: number,
		isPro: boolean,
	): void {
		if (!isPro) {
			requestProUpgrade(this.app, {
				focusFeature: 'deep-research',
				reasonMessage: t('deepResearch.pro.subQuestionsLocked', { max: maxSubQuestions }),
			});
			return;
		}
		new Notice(
			t('deepResearch.plan.subQuestionsLimitReached', {
				depth: t(`deepResearch.depth.${depth}`),
				max: maxSubQuestions,
			}),
		);
	}

	public removeSubQuestion(id: string): void {
		const plan = getResearchState().plan;
		if (!plan || plan.subQuestions.length <= 1) return;
		this.patchPlanWithEstimates(plan.subQuestions.filter((q) => q.id !== id));
	}

	public reorderSubQuestion(id: string, direction: 'up' | 'down'): void {
		const plan = getResearchState().plan;
		if (!plan) return;
		const idx = plan.subQuestions.findIndex((q) => q.id === id);
		if (idx === -1) return;
		const nextIdx = direction === 'up' ? idx - 1 : idx + 1;
		if (nextIdx < 0 || nextIdx >= plan.subQuestions.length) return;
		const copy = [...plan.subQuestions];
		const [moved] = copy.splice(idx, 1);
		copy.splice(nextIdx, 0, moved);
		this.patchPlanWithEstimates(copy);
	}

	/** 2~5단계: 승인된 플랜 실행 */
	public async startExecution(): Promise<void> {
		const state = getResearchState();
		if (!state.plan) return;
		const enabledCount = state.plan.subQuestions.filter(
			(q) => q.enabled && q.question.trim().length > 0,
		).length;
		if (enabledCount === 0) return;

		const webReady = this.isWebSearchReady();
		if (state.scope === 'web' && !webReady) {
			new Notice(t('deepResearch.webStatus.webOnlyBlocked'));
			return;
		}
		const vaultBlockReason = this.getVaultOnlyBlockReason(state.scope, webReady);
		if (vaultBlockReason) {
			new Notice(vaultBlockReason);
			return;
		}

		const isPro = canUseProFeature('deep-research');
		const check = validateResearchRunOptions({
			depth: state.depth,
			templateId: state.templateId,
			subQuestionsCount: enabledCount,
			isPro,
		});
		if (!check.allowed) {
			requestProUpgrade(this.app, {
				focusFeature: 'deep-research',
				reasonMessage: check.reason,
			});
			return;
		}

		const llm = this.resolveLlmContext();
		if (!llm) return;

		const limits = getEffectiveResearchLimits(state.depth, isPro);
		const template = getResearchTemplateDefinition(state.templateId);
		const customTpl = await this.loadValidatedCustomTemplate(state);
		if (!customTpl.ok) return;
		const allowedPaths = this.resolveAllowedVaultPaths(state.vaultFilter, state.vaultFolderPath);
		const reranker = this.resolveRerankerConfig();
		this.clearDraftPersistTimer();
		this.setLastSaveUndoAction(null, false);
		const runId = ++this.activeRunId;

		patchResearchState({
			errorMessage: null,
			progressLog: [],
			streamingMarkdown: '',
			evidence: [],
			draft: null,
			lastSaved: null,
			lastSaveUndoKind: null,
			isUndoingSave: false,
			isDraftDirty: false,
			stopAndSynthesizeRequested: false,
			evidenceSelectionDirty: false,
		});

		// 모바일 OS 백그라운드 전환 시 수집된 중간 상태(플랜·근거)를 체크포인트로 영속화
		const handleVisibilityChange = () => {
			if (typeof document === 'undefined' || document.visibilityState !== 'hidden') return;
			if (this.destroyed || runId !== this.activeRunId) return;
			const current = getResearchState();
			if (current.evidence.length > 0 || current.plan) {
				void this.persistCurrentSession(runId);
			}
		};
		if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
			document.addEventListener('visibilitychange', handleVisibilityChange);
		}

		try {
			const { evidence, draft } = await this.machine.execute({
				app: this.app,
				provider: llm.provider,
				modelId: llm.modelId,
				indexer: this.plugin.indexer,
				webSearchSettings: this.plugin.settings.webSearch,
				plan: state.plan,
				scope: state.scope,
				depth: state.depth,
				templateId: state.templateId,
				template,
				customTemplateContent: customTpl.content,
				customInstructions: state.customInstructions.trim() || undefined,
				limits,
				allowedPaths,
				minSimilarity: this.plugin.settings.rag.minSimilarity,
				hybridAlpha: this.plugin.settings.rag.hybridAlpha,
				...(reranker ? { reranker } : {}),
				responseLanguage: this.plugin.settings.chat.responseLanguage,
				maxOutputTokens: this.plugin.settings.chat.maxOutputTokens,
				ttftTimeoutMs: this.plugin.settings.chat.ttftTimeoutMs,
				interTokenTimeoutMs: this.plugin.settings.chat.interTokenTimeoutMs,
				...(llm.isLocal ? { reduceReasoning: { effort: 'off' } } : {}),
				mapConcurrency: llm.isLocal ? 1 : 3,
				callbacks: {
					onPhaseChange: (phase, message, round) => {
						if (this.destroyed || runId !== this.activeRunId) return;
						patchResearchState({ phase, ...(round !== undefined ? { currentRound: round } : {}) });
						appendResearchProgressLog({ step: phase, message, round });
						if (
							(phase === 'gap-analyzing' || phase === 'synthesizing') &&
							getResearchState().evidence.length > 0
						) {
							void this.persistCurrentSession(runId);
						}
					},
					onEvidenceUpdated: (items) => {
						if (!this.destroyed && runId === this.activeRunId) patchResearchState({ evidence: items });
					},
					onStreamChunk: (md) => {
						if (!this.destroyed && runId === this.activeRunId) patchResearchState({ streamingMarkdown: md });
					},
				},
			});
			if (this.destroyed || runId !== this.activeRunId) return;
			patchResearchState({ evidence, draft, phase: 'review', streamingMarkdown: draft.bodyMarkdown });
			await this.persistCurrentSession(runId);
		} catch (err) {
			if (this.destroyed || runId !== this.activeRunId) return;
			const rawMsg = normalizeError(err).message;
			const msg =
				rawMsg === 'No evidence collected to synthesize a report.'
					? t('deepResearch.errors.noEvidenceCollected')
					: rawMsg;
			debugLogger.logError('research', normalizeError(err));
			patchResearchState({ phase: 'error', errorMessage: msg });
			if (getResearchState().evidence.length > 0) {
				await this.persistCurrentSession(runId);
			}
			new Notice(msg);
		} finally {
			if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
				document.removeEventListener('visibilitychange', handleVisibilityChange);
			}
		}
	}

	/** 수집을 중단하고 확보된 근거로 즉시 합성 시작 */
	public stopAndSynthesizeNow(): void {
		if (this.machine.requestStopAndSynthesize()) {
			patchResearchState({ stopAndSynthesizeRequested: true });
		}
	}

	/** 전체 실행 취소 (탭 닫힘 시 선택적으로 수집 근거 체크포인트 저장) */
	public cancelActiveRun(options?: { persistCheckpoint?: boolean }): void {
		const state = getResearchState();
		const isActiveMidRun =
			state.phase === 'collecting' ||
			state.phase === 'gap-analyzing' ||
			state.phase === 'synthesizing' ||
			state.phase === 'verifying';
		// activeRunId를 올리기 전에 체크포인트를 저장해 중단 중에도 디스크 기록이 완료되도록 합니다.
		if (options?.persistCheckpoint && isActiveMidRun && state.evidence.length > 0) {
			void this.persistCurrentSession();
		}
		this.activeRunId++;
		this.machine.cancelAll();
		if (state.phase === 'planning') {
			patchResearchState({ phase: 'idle', stopAndSynthesizeRequested: false });
		} else if (isActiveMidRun) {
			const nextPhase = state.draft ? 'review' : state.plan ? 'plan-review' : 'idle';
			patchResearchState({
				phase: nextPhase,
				stopAndSynthesizeRequested: false,
				...(state.draft ? { streamingMarkdown: state.draft.bodyMarkdown } : {}),
			});
		}
	}

	/** 플랜 검토에서 시작 화면으로 돌아가며 이전 플랜·잔여 상태를 정리합니다. (주제와 옵션은 유지) */
	public returnToStart(): void {
		this.clearDraftPersistTimer();
		this.setLastSaveUndoAction(null, false);
		this.activeRunId++;
		this.machine.cancelAll();
		patchResearchState({
			sessionId: createSessionId(),
			sessionCreatedAt: Date.now(),
			phase: 'idle',
			plan: null,
			evidence: [],
			draft: null,
			lastSaved: null,
			lastSaveUndoKind: null,
			isUndoingSave: false,
			isDraftDirty: false,
			mocTargets: [],
			mocApplyStatus: null,
			evidenceSelectionDirty: false,
			errorMessage: null,
			streamingMarkdown: '',
			highlightedEvidenceId: null,
			stopAndSynthesizeRequested: false,
		});
	}

	/** 근거 카드 선택/해제 토글 (실행·저장 중에는 상태 불일치 방지를 위해 무시) */
	public toggleEvidenceSelection(id: string): void {
		const state = getResearchState();
		if (
			state.phase === 'collecting' ||
			state.phase === 'gap-analyzing' ||
			state.phase === 'synthesizing' ||
			state.phase === 'verifying' ||
			state.phase === 'saving'
		) {
			return;
		}
		const evidence = state.evidence.map((item) =>
			item.id === id ? { ...item, selected: !item.selected } : item,
		);
		patchResearchState({ evidence, evidenceSelectionDirty: true });
	}

	/** 재검색 없이 선택된 출처만으로 보고서를 재합성합니다. */
	public async resynthesizeSelected(): Promise<void> {
		const state = getResearchState();
		const selected = state.evidence.filter((item) => item.selected);
		if (selected.length === 0) {
			new Notice(t('deepResearch.errors.noSelectedEvidence'));
			return;
		}
		const isPro = canUseProFeature('deep-research');
		const check = validateResearchRunOptions({
			depth: state.depth,
			templateId: state.templateId,
			subQuestionsCount: 0,
			isPro,
		});
		if (!check.allowed) {
			requestProUpgrade(this.app, {
				focusFeature: 'deep-research',
				reasonMessage: check.reason,
			});
			return;
		}
		const llm = this.resolveLlmContext();
		if (!llm) return;

		const limits = getEffectiveResearchLimits(state.depth, isPro);
		const template = getResearchTemplateDefinition(state.templateId);
		const customTpl = await this.loadValidatedCustomTemplate(state);
		if (!customTpl.ok) return;
		const originPhase = state.phase;
		this.clearDraftPersistTimer();
		const runId = ++this.activeRunId;

		patchResearchState({
			progressLog: [],
			streamingMarkdown: '',
			errorMessage: null,
		});
		try {
			const draft = await this.machine.resynthesize({
				provider: llm.provider,
				modelId: llm.modelId,
				topic: state.topic,
				planTitle: state.draft?.title || state.plan?.title,
				scope: state.scope,
				depth: state.depth,
				templateId: state.templateId,
				template,
				customTemplateContent: customTpl.content,
				customInstructions: state.customInstructions.trim() || undefined,
				subQuestions: state.plan?.subQuestions ?? [],
				selectedEvidence: selected,
				enableInsightCallouts: limits.enableInsightCallouts,
				responseLanguage: this.plugin.settings.chat.responseLanguage,
				maxOutputTokens: this.plugin.settings.chat.maxOutputTokens,
				ttftTimeoutMs: this.plugin.settings.chat.ttftTimeoutMs,
				interTokenTimeoutMs: this.plugin.settings.chat.interTokenTimeoutMs,
				...(llm.isLocal ? { reduceReasoning: { effort: 'off' } } : {}),
				mapConcurrency: llm.isLocal ? 1 : 3,
				callbacks: {
					onPhaseChange: (phase, message) => {
						if (this.destroyed || runId !== this.activeRunId) return;
						patchResearchState({ phase });
						appendResearchProgressLog({ step: phase, message });
					},
					onStreamChunk: (md) => {
						if (!this.destroyed && runId === this.activeRunId) patchResearchState({ streamingMarkdown: md });
					},
				},
			});
			if (!this.destroyed && runId === this.activeRunId) {
				// 취소·실패 시 기존 저장 기록을 보존하기 위해 성공 시점에만 저장 상태를 초기화합니다.
				this.setLastSaveUndoAction(null, false);
				patchResearchState({
					draft,
					phase: 'review',
					streamingMarkdown: draft.bodyMarkdown,
					lastSaved: null,
					lastSaveUndoKind: null,
					isUndoingSave: false,
					mocApplyStatus: null,
					isDraftDirty: false,
					evidenceSelectionDirty: false,
				});
				await this.persistCurrentSession(runId);
			}
		} catch (err) {
			if (this.destroyed || runId !== this.activeRunId) return;
			const msg = normalizeError(err).message;
			// 초안이 없는 상태(오류/플랜 복원)에서 재합성 실패 시 빈 review 화면으로 떨어지지 않도록 보호
			const fallbackPhase = getResearchState().draft
				? 'review'
				: originPhase === 'plan-review'
					? 'plan-review'
					: 'error';
			patchResearchState({ phase: fallbackPhase, errorMessage: msg });
			new Notice(msg);
		}
	}

	/** 초안 제목/본문 수동 편집 반영 (본문 변경 시 남은 인용 기준으로 참고문헌·출처 수 재집계) */
	public updateDraft(patch: { title?: string; bodyMarkdown?: string }): void {
		const state = getResearchState();
		if (!state.draft) return;
		const nextTitle = patch.title ?? state.draft.title;
		const nextBody = patch.bodyMarkdown ?? state.draft.bodyMarkdown;
		if (nextTitle === state.draft.title && nextBody === state.draft.bodyMarkdown) return;
		const bodyChanged = patch.bodyMarkdown !== undefined && patch.bodyMarkdown !== state.draft.bodyMarkdown;
		const reconciled =
			bodyChanged && state.evidence.length > 0
				? reconcileEditedDraftCitations({
						bodyMarkdown: nextBody,
						evidence: state.evidence,
						webCitationNumbers: state.draft.webCitationNumbers,
						prevUsedEvidenceIds: state.draft.usedEvidenceIds,
						options: { responseLanguage: this.plugin.settings.chat.responseLanguage },
					})
				: null;
		patchResearchState({
			draft: {
				...state.draft,
				title: nextTitle,
				bodyMarkdown: nextBody,
				...(reconciled
					? {
							usedEvidenceIds: reconciled.usedEvidenceIds,
							unusedEvidenceIds: reconciled.unusedEvidenceIds,
							referencesMarkdown: reconciled.referencesMarkdown,
						}
					: {}),
			},
			isDraftDirty: true,
		});
		this.scheduleDraftPersist(this.activeRunId);
	}

	/** 현재 세션이 직전 저장 노트를 그대로 업데이트(덮어쓰기)할 수 있는지 판정합니다. */
	public canUpdateSavedNote(): boolean {
		return this.saveService.canUpdateSavedNote();
	}

	/** 볼트에 마크다운 보고서 저장 (`auto`: 동일 경로면 업데이트, `copy`: 항상 새 사본 생성) */
	public async saveReport(mode: 'auto' | 'copy' = 'auto'): Promise<void> {
		await this.saveService.saveReport(mode);
	}

	/** 저장된 보고서에 대한 MOC 역링크 반영 (Pro 전용) */
	public addMocTarget(target: VaultBacklinkTarget): void {
		this.saveService.addMocTarget(target);
	}

	public removeMocTarget(path: string): void {
		this.saveService.removeMocTarget(path);
	}

	public async applyMocBacklinks(): Promise<void> {
		await this.saveService.applyMocBacklinks();
	}

	/** 저장된 노트를 첨부해 채팅 패널을 엽니다. */
	public async askReportInChat(): Promise<void> {
		await this.saveService.askReportInChat();
	}

	/** 직전 저장 되돌리기 (업데이트인 경우 이전 본문 복원, 새 저장인 경우 휴지통 이동) */
	public async undoLastSave(): Promise<void> {
		await this.saveService.undoLastSave();
	}

	/** 영속화된 세션 복원 */
	public async loadPersistedSession(sessionId: string): Promise<void> {
		await this.sessionService.loadPersistedSession(sessionId);
	}

	public async deletePersistedSession(sessionId: string): Promise<void> {
		await this.sessionService.deletePersistedSession(sessionId);
	}

	/** 새 세션으로 초기화 */
	public resetSession(): void {
		this.clearDraftPersistTimer();
		this.setLastSaveUndoAction(null, false);
		this.activeRunId++;
		this.machine.cancelAll();
		resetResearchStore({ preserveRecent: true, preservePrefs: true });
		this.sessionService.sanitizeLockedProOptions();
	}

	/**
	 * 세션 중 Pro → Free 다운그레이드 시 Pro 전용 실행을 중단하고
	 * 현재 스토어의 잠긴 옵션(깊이·템플릿·커스텀 템플릿·하위 질문·MOC)을 무료 기본값으로 보정합니다.
	 */
	public handleProDowngrade(): void {
		this.sessionService.handleProDowngrade();
	}

	public destroy(): void {
		this.destroyed = true;
		this.clearDraftPersistTimer();
		this.setLastSaveUndoAction(null, false);
		this.activeRunId++;
		this.machine.cancelAll();
	}

	/** 런타임 전용 Undo 액션과 스토어의 `lastSaveUndoKind`를 함께 동기화합니다. */
	private setLastSaveUndoAction(
		action: Parameters<ResearchSaveService['setLastSaveUndoAction']>[0],
		syncStore: boolean = true,
	): void {
		this.saveService.setLastSaveUndoAction(action, syncStore);
	}

	private clearDraftPersistTimer(): void {
		this.sessionService.clearDraftPersistTimer();
	}

	private scheduleDraftPersist(expectedRunId: number): void {
		this.sessionService.scheduleDraftPersist(expectedRunId);
	}

	/** 현재 설정에서 웹 검색 프로바이더가 활성화·연결되었는지 확인합니다. */
	private isWebSearchReady(): boolean {
		const ws = this.plugin.settings.webSearch;
		const activeWeb = ws?.enabled ? ws.providers.find((p) => p.type === ws.activeProviderId) : undefined;
		return Boolean(ws?.enabled && isWebSearchProviderConfigured(activeWeb));
	}

	/**
	 * 볼트 전용 모드(또는 웹 미연결 볼트+웹 모드)에서 RAG가 비활성화되었거나 인덱스가 비어 있는 경우 차단 안내 문구를 반환합니다.
	 * (인덱싱 진행 중일 때는 허용합니다.)
	 */
	private getVaultOnlyBlockReason(scope: ResearchScope, isWebConfigured: boolean = false): string | null {
		if (scope !== 'vault' && !(scope === 'vault-web' && !isWebConfigured)) return null;
		if (this.plugin.settings?.connections?.ragEnabled === false) {
			return t('deepResearch.vaultStatus.disabled');
		}
		const status = get(indexingState).status;
		if (status === 'loading-model' || status === 'indexing') {
			return null;
		}
		if ('indexer' in this.plugin) {
			const hasChunks = Boolean(
				this.plugin.indexer &&
					this.plugin.indexer.oramaDb &&
					this.plugin.indexer.indexedParentChunks.length > 0,
			);
			if (!hasChunks) {
				return t('deepResearch.vaultStatus.empty');
			}
		}
		return null;
	}

	private patchPlanWithEstimates(subQuestions: ResearchSubQuestion[]): void {
		const state = getResearchState();
		if (!state.plan) return;
		const isPro = canUseProFeature('deep-research');
		const limits = getEffectiveResearchLimits(state.depth, isPro);
		const enabledCount = subQuestions.filter(
			(q) => q.enabled && q.question.trim().length > 0,
		).length;
		const { estimatedLlmCalls, estimatedWebCalls } = estimatePlanCalls({
			subQuestionsCount: enabledCount,
			scope: state.scope,
			maxRounds: limits.maxRounds,
			enableInsightCallouts: limits.enableInsightCallouts,
			isWebConfigured: this.isWebSearchReady(),
			maxVaultSources: limits.maxVaultSources,
			maxWebSources: limits.maxWebSources,
		});
		patchResearchState({
			plan: {
				...state.plan,
				subQuestions,
				estimatedLlmCalls,
				estimatedWebCalls,
			},
		});
	}

	private resolveAllowedVaultPaths(filter: ResearchVaultFilter, folderPath: string): string[] | null {
		if (filter === 'folder' && folderPath.trim()) {
			return resolveAllowedPathsForFolder(this.app, folderPath);
		}
		// 'all' 또는 'project'는 현재 활성 프로젝트와 동기화된 indexer 전체 범위 사용
		return null;
	}

	/** 설정된 리랭커 프로바이더/모델이 현재 플랫폼에서 지원되면 반환합니다. */
	private resolveRerankerConfig(): ResearchRerankerConfig | undefined {
		const connections = this.plugin.settings?.connections;
		if (!connections?.rerankerProviderId || !connections?.rerankerModelId) {
			return undefined;
		}
		const providerConfig: LLMProviderConfig | undefined = findSupportedProvider(
			connections.providers,
			connections.rerankerProviderId,
		);
		if (!providerConfig) return undefined;
		return { providerConfig, modelId: connections.rerankerModelId };
	}

	/** 딥리서치 전용/자동 LLM 프로바이더와 모델 컨텍스트를 조회합니다. */
	private resolveLlmContext(): {
		provider: ReturnType<typeof createProvider>;
		modelId: string;
		isLocal: boolean;
	} | null {
		const prefs = resolveDeepResearchPreferences(this.plugin.settings);
		const resolved = resolveResearchLlmProviderAndModel(this.plugin, prefs);
		if (!resolved) {
			new Notice(t('deepResearch.errors.noLlmProvider'));
			return null;
		}
		return {
			provider: createProvider(resolved.providerConfig),
			modelId: resolved.modelId,
			isLocal: isLocalProvider(resolved.providerConfig.type, resolved.providerConfig.baseUrl),
		};
	}

	/** 커스텀 템플릿 경로 검증 및 본문 로드를 통합 수행합니다. */
	private async loadValidatedCustomTemplate(state: {
		templateId: ResearchTemplateId;
		customTemplatePath: string;
	}): Promise<{ ok: true; content?: string } | { ok: false }> {
		if (state.templateId !== 'custom') {
			return { ok: true, content: undefined };
		}
		if (!this.validateCustomTemplateForRun(state)) {
			return { ok: false };
		}
		const customTpl = await loadCustomResearchTemplate(this.app, state.customTemplatePath);
		if (customTpl.error) {
			new Notice(formatCustomResearchTemplateError(customTpl.error, state.customTemplatePath));
			return { ok: false };
		}
		return { ok: true, content: customTpl.content };
	}

	private validateCustomTemplateForRun(state: {
		templateId: ResearchTemplateId;
		customTemplatePath: string;
	}): boolean {
		if (state.templateId !== 'custom') return true;
		const validation = validateCustomResearchTemplatePath(this.app, state.customTemplatePath);
		if (!validation.ok) {
			new Notice(formatCustomResearchTemplateError(validation.error, validation.normalizedPath));
			return false;
		}
		return true;
	}

	private async persistCurrentSession(expectedRunId?: number): Promise<void> {
		await this.sessionService.persistCurrentSession(expectedRunId);
	}
}

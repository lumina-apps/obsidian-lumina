/**
 * researchSessionService.ts
 *
 * 딥리서치 세션 영속화(목록 조회·저장·복원·삭제), 초안 자동 저장 디바운스 및
 * Pro → Free 다운그레이드 옵션 보정을 담당하는 서비스.
 */

import { Notice, type App } from 'obsidian';
import type LuminaPlugin from '../../main';
import {
	FREE_MAX_RESEARCH_SUBQUESTIONS,
	canUseProFeature,
} from '../../core/store/entitlementStore';
import {
	getResearchState,
	patchResearchState,
	sanitizeResearchStoreForFree,
} from '../../core/store/researchStore';
import { t } from '../../shared/locales/helpers';
import type { ResearchPersistedSession } from '../../shared/types/research.types';
import { isProResearchTemplate } from './researchProGuard';
import {
	deleteResearchSession,
	loadResearchSessions,
	saveResearchSession,
	toSessionSummaries,
} from './researchSessionPersistence';

/** 수동 초안 편집 시 디스크 영속화 디바운스 지연 (ms) */
const DRAFT_PERSIST_DEBOUNCE_MS = 800;

/** ResearchSessionService 의존성 콜백 */
export interface ResearchSessionServiceDeps {
	plugin: LuminaPlugin;
	app: App;
	isDestroyed: () => boolean;
	getRunId: () => number;
	nextRunId: () => number;
	cancelAllMachine: () => void;
	cancelActiveRun: () => void;
	clearUndoAction: () => void;
	syncPlanEstimates: () => void;
}

/** 딥리서치 세션 영속화 및 다운그레이드 서비스 */
export class ResearchSessionService {
	private readonly deps: ResearchSessionServiceDeps;
	/** 수동 편집 세션 저장 디바운스 타이머 */
	private draftPersistTimer: number | null = null;

	constructor(deps: ResearchSessionServiceDeps) {
		this.deps = deps;
	}

	/** 최근 세션 목록을 디스크에서 새로고침합니다. */
	public async refreshRecentSessions(): Promise<void> {
		const sessions = await loadResearchSessions(this.deps.app, this.deps.plugin.manifest?.dir);
		if (!this.deps.isDestroyed()) {
			patchResearchState({ recentSessions: toSessionSummaries(sessions) });
		}
	}

	/** 영속화된 세션 복원 */
	public async loadPersistedSession(sessionId: string): Promise<void> {
		const startRunId = this.deps.getRunId();
		const sessions = await loadResearchSessions(this.deps.app, this.deps.plugin.manifest?.dir);
		if (this.deps.isDestroyed() || startRunId !== this.deps.getRunId()) return;
		const found = sessions.find((s) => s.id === sessionId);
		if (!found) return;
		this.clearDraftPersistTimer();
		this.deps.clearUndoAction();
		this.deps.nextRunId();
		this.deps.cancelAllMachine();
		const nextPhase = found.draft ? 'review' : found.plan ? 'plan-review' : 'idle';
		patchResearchState({
			sessionId: found.id,
			sessionCreatedAt: found.createdAt,
			topic: found.topic,
			scope: found.scope,
			vaultFilter: found.vaultFilter ?? 'all',
			vaultFolderPath: found.vaultFolderPath ?? '',
			depth: found.depth,
			templateId: found.templateId,
			customTemplatePath:
				found.customTemplatePath && canUseProFeature('deep-research')
					? found.customTemplatePath
					: '',
			customInstructions: found.customInstructions ?? '',
			plan: found.plan,
			evidence: found.evidence,
			draft: found.draft,
			lastSaved: found.savedRecord,
			lastSaveUndoKind: null,
			isUndoingSave: false,
			isDraftDirty: Boolean(found.draftDirty),
			streamingMarkdown: found.draft?.bodyMarkdown ?? '',
			phase: nextPhase,
			progressMessage: '',
			currentRound: 0,
			progressLog: [],
			highlightedEvidenceId: null,
			mocTargets: [],
			isApplyingMoc: false,
			mocApplyStatus: null,
			stopAndSynthesizeRequested: false,
			errorMessage: null,
			evidenceSelectionDirty: false,
		});
		if (this.sanitizeLockedProOptions()) {
			new Notice(
				t('deepResearch.pro.downgradedSessionNotice', {
					max: FREE_MAX_RESEARCH_SUBQUESTIONS,
				}),
			);
		}
	}

	/** 영속화된 세션 삭제 */
	public async deletePersistedSession(sessionId: string): Promise<void> {
		const next = await deleteResearchSession(
			this.deps.app,
			sessionId,
			this.deps.plugin.manifest?.dir,
		);
		patchResearchState({ recentSessions: toSessionSummaries(next) });
	}

	/**
	 * 세션 중 Pro → Free 다운그레이드 시 Pro 전용 실행을 중단하고
	 * 현재 스토어의 잠긴 옵션(깊이·템플릿·커스텀 템플릿·하위 질문·MOC)을 무료 기본값으로 보정합니다.
	 */
	public handleProDowngrade(): void {
		if (canUseProFeature('deep-research')) return;
		const state = getResearchState();
		const isRunningPhase =
			state.phase === 'planning' ||
			state.phase === 'collecting' ||
			state.phase === 'gap-analyzing' ||
			state.phase === 'synthesizing' ||
			state.phase === 'verifying';
		const enabledSubQuestions = state.plan
			? state.plan.subQuestions.filter((q) => q.enabled).length
			: 0;
		const usesProOption =
			state.depth !== 'quick' ||
			isProResearchTemplate(state.templateId) ||
			Boolean(state.customTemplatePath) ||
			enabledSubQuestions > FREE_MAX_RESEARCH_SUBQUESTIONS;
		if (isRunningPhase && usesProOption) {
			this.deps.cancelActiveRun();
		}
		if (this.sanitizeLockedProOptions()) {
			new Notice(
				t('deepResearch.pro.downgradedSessionNotice', {
					max: FREE_MAX_RESEARCH_SUBQUESTIONS,
				}),
			);
		}
	}

	/** 무료 사용자 상태에서 잠긴 Pro 옵션이 남아있으면 무료 기본값으로 보정하고 예상 호출 수를 갱신합니다. */
	public sanitizeLockedProOptions(): boolean {
		if (canUseProFeature('deep-research')) return false;
		const changed = sanitizeResearchStoreForFree();
		if (changed && getResearchState().plan) {
			this.deps.syncPlanEstimates();
		}
		return changed;
	}

	/** 초안 자동 저장 디바운스 타이머 취소 */
	public clearDraftPersistTimer(): void {
		if (this.draftPersistTimer !== null) {
			window.clearTimeout(this.draftPersistTimer);
			this.draftPersistTimer = null;
		}
	}

	/** 초안 자동 저장 디바운스 예약 */
	public scheduleDraftPersist(expectedRunId: number): void {
		this.clearDraftPersistTimer();
		this.draftPersistTimer = window.setTimeout(() => {
			this.draftPersistTimer = null;
			void this.persistCurrentSession(expectedRunId);
		}, DRAFT_PERSIST_DEBOUNCE_MS);
	}

	/** 현재 상태를 디스크 세션 목록에 영속화합니다. */
	public async persistCurrentSession(expectedRunId?: number): Promise<void> {
		if (
			this.deps.isDestroyed() ||
			(expectedRunId !== undefined && expectedRunId !== this.deps.getRunId())
		) {
			return;
		}
		const state = getResearchState();
		if (!state.topic.trim()) return;
		const session: ResearchPersistedSession = {
			id: state.sessionId,
			topic: state.topic,
			scope: state.scope,
			vaultFilter: state.vaultFilter,
			...(state.vaultFolderPath ? { vaultFolderPath: state.vaultFolderPath } : {}),
			depth: state.depth,
			templateId: state.templateId,
			...(state.templateId === 'custom' && state.customTemplatePath
				? { customTemplatePath: state.customTemplatePath }
				: {}),
			...(state.customInstructions.trim()
				? { customInstructions: state.customInstructions.trim() }
				: {}),
			plan: state.plan,
			evidence: state.evidence,
			draft: state.draft,
			savedRecord: state.lastSaved,
			...(state.isDraftDirty ? { draftDirty: true } : {}),
			createdAt: state.sessionCreatedAt,
			updatedAt: Date.now(),
		};
		const updated = await saveResearchSession(
			this.deps.app,
			session,
			this.deps.plugin.manifest?.dir,
		);
		if (
			this.deps.isDestroyed() ||
			(expectedRunId !== undefined && expectedRunId !== this.deps.getRunId())
		) {
			return;
		}
		if (updated.length > 0) {
			patchResearchState({ recentSessions: toSessionSummaries(updated) });
		}
	}
}

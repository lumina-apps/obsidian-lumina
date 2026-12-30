/**
 * researchStore.ts
 *
 * 딥리서치(Deep Research) 기능의 전역 런타임 상태 스토어.
 * 단계, 주제/옵션, 편집 가능한 플랜, 실시간 근거 목록, 스트리밍 초안, 최근 세션을 관리합니다.
 */

import { get, writable } from 'svelte/store';
import type { VaultBacklinkTarget } from '../vault/backlinkAppender';
import { FREE_MAX_RESEARCH_SUBQUESTIONS } from './entitlementStore';
import type {
	ResearchDepth,
	ResearchDraftResult,
	ResearchEvidenceItem,
	ResearchPhase,
	ResearchPlan,
	ResearchProgressEntry,
	ResearchSavedRecord,
	ResearchScope,
	ResearchSessionSummary,
	ResearchTemplateId,
	ResearchVaultFilter,
} from '../../shared/types/research.types';

/** 무료 티어에서 허용되는 기본 딥리서치 템플릿 ID (core 계층 독립 정의) */
const FREE_RESEARCH_TEMPLATE_IDS: ReadonlySet<ResearchTemplateId> = new Set<ResearchTemplateId>([
	'briefing',
	'comprehensive',
]);

/** 직전 볼트 저장에 대한 런타임 전용 Undo 동작 종류 (디스크 미영속화) */
export type ResearchSaveUndoKind = 'trash' | 'restore' | null;

/** 딥리서치 전역 런타임 상태 구조 */
export interface ResearchRuntimeState {
	/** 현재 세션 ID */
	sessionId: string;
	/** 현재 세션 최초 생성 시각 (epoch ms) */
	sessionCreatedAt: number;
	/** 사용자 입력 주제 */
	topic: string;
	/** 검색 소스 범위 */
	scope: ResearchScope;
	/** 볼트 범위 필터 방식 */
	vaultFilter: ResearchVaultFilter;
	/** 볼트 특정 폴더 경로 (vaultFilter === 'folder') */
	vaultFolderPath: string;
	/** 깊이 프리셋 */
	depth: ResearchDepth;
	/** 보고서 템플릿 ID */
	templateId: ResearchTemplateId;
	/** 볼트 커스텀 템플릿 경로 */
	customTemplatePath: string;
	/** 사용자 추가 지시 사항 (독자·톤·분량·제외 항목 등) */
	customInstructions: string;
	/** 저장 대상 폴더 경로 */
	targetFolder: string;
	/** 현재 실행 단계 */
	phase: ResearchPhase;
	/** 진행 상태 요약 메시지 */
	progressMessage: string;
	/** 현재 라운드 번호 */
	currentRound: number;
	/** 진행 로그 타임라인 */
	progressLog: ResearchProgressEntry[];
	/** 생성된 리서치 플랜 */
	plan: ResearchPlan | null;
	/** 수집된 근거 목록 */
	evidence: ResearchEvidenceItem[];
	/** 근거 선택 변경 여부 (재합성 버튼 강조용) */
	evidenceSelectionDirty: boolean;
	/** 인용 클릭으로 강조 중인 근거 ID */
	highlightedEvidenceId: string | null;
	/** 합성 중 스트리밍 마크다운 */
	streamingMarkdown: string;
	/** 완료된 보고서 초안 */
	draft: ResearchDraftResult | null;
	/** 저장 후 MOC 역링크 대상 목록 */
	mocTargets: VaultBacklinkTarget[];
	/** MOC 역링크 적용 진행 중 여부 */
	isApplyingMoc: boolean;
	/** MOC 역링크 결과 안내 메시지 */
	mocApplyStatus: string | null;
	/** 직전 볼트 저장 기록 */
	lastSaved: ResearchSavedRecord | null;
	/** 직전 볼트 저장에 대한 런타임 전용 Undo 가능 유형 (`null`이면 Undo 버튼 숨김) */
	lastSaveUndoKind: ResearchSaveUndoKind;
	/** 직전 저장 Undo 처리 진행 중 여부 */
	isUndoingSave: boolean;
	/** 마지막 저장(또는 초안 생성) 이후 수동 편집으로 미저장 변경이 발생했는지 여부 */
	isDraftDirty: boolean;
	/** 오류 메시지 */
	errorMessage: string | null;
	/** 수집 중 "중단 후 현재 자료로 작성" 요청 여부 */
	stopAndSynthesizeRequested: boolean;
	/** 최근 저장된 리서치 세션 요약 목록 */
	recentSessions: ResearchSessionSummary[];
}

/** 새 딥리서치 세션 식별자를 생성합니다. */
export function createSessionId(): string {
	return `rs_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

/** 초기 상태 생성 */
export function createInitialResearchState(): ResearchRuntimeState {
	return {
		sessionId: createSessionId(),
		sessionCreatedAt: Date.now(),
		topic: '',
		scope: 'vault',
		vaultFilter: 'all',
		vaultFolderPath: '',
		depth: 'quick',
		templateId: 'briefing',
		customTemplatePath: '',
		customInstructions: '',
		targetFolder: '',
		phase: 'idle',
		progressMessage: '',
		currentRound: 0,
		progressLog: [],
		plan: null,
		evidence: [],
		evidenceSelectionDirty: false,
		highlightedEvidenceId: null,
		streamingMarkdown: '',
		draft: null,
		mocTargets: [],
		isApplyingMoc: false,
		mocApplyStatus: null,
		lastSaved: null,
		lastSaveUndoKind: null,
		isUndoingSave: false,
		isDraftDirty: false,
		errorMessage: null,
		stopAndSynthesizeRequested: false,
		recentSessions: [],
	};
}

/** 딥리서치 전역 스토어 인스턴스 */
export const researchStore = writable<ResearchRuntimeState>(createInitialResearchState());

/** 현재 상태 동기 조회 */
export function getResearchState(): ResearchRuntimeState {
	return get(researchStore);
}

/** 상태 부분 업데이트 */
export function patchResearchState(partial: Partial<ResearchRuntimeState>): void {
	researchStore.update((state) => ({ ...state, ...partial }));
}

/** 진행 로그 메모리 폭주 방지 상한 */
export const MAX_RESEARCH_PROGRESS_LOG_ENTRIES = 1000;

/** 진행 로그 추가 (폭주 방지용 최대 1,000건 유지) */
export function appendResearchProgressLog(entry: Omit<ResearchProgressEntry, 'id' | 'timestamp'>): void {
	const fullEntry: ResearchProgressEntry = {
		...entry,
		id: `log_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
		timestamp: Date.now(),
	};
	researchStore.update((state) => {
		const next = [...state.progressLog, fullEntry];
		return {
			...state,
			progressMessage: entry.message,
			progressLog:
				next.length > MAX_RESEARCH_PROGRESS_LOG_ENTRIES
					? next.slice(next.length - MAX_RESEARCH_PROGRESS_LOG_ENTRIES)
					: next,
		};
	});
}

/** 세션 상태 초기화 (최근 세션 목록과 선호 설정은 선택적으로 보존) */
export function resetResearchStore(options?: { preserveRecent?: boolean; preservePrefs?: boolean }): void {
	const prev = get(researchStore);
	const base = createInitialResearchState();
	if (options?.preserveRecent) {
		base.recentSessions = prev.recentSessions;
	}
	if (options?.preservePrefs) {
		base.scope = prev.scope;
		base.depth = prev.depth;
		base.templateId = prev.templateId;
		base.customTemplatePath = prev.customTemplatePath;
		base.targetFolder = prev.targetFolder;
		base.vaultFilter = prev.vaultFilter;
		base.vaultFolderPath = prev.vaultFolderPath;
	}
	researchStore.set(base);
}

/**
 * 무료(Free) 티어에서 잠긴 딥리서치 Pro 옵션(깊이, 템플릿, 커스텀 템플릿, MOC 대상, 활성 하위 질문 초과분)을
 * 무료 기본값으로 안전하게 보정합니다. (질문 항목은 삭제하지 않고 초과분만 비활성화)
 * 하나 이상의 필드가 보정되었으면 `true`를 반환합니다.
 */
export function sanitizeResearchStoreForFree(): boolean {
	const state = get(researchStore);
	const patch: Partial<ResearchRuntimeState> = {};

	if (state.depth !== 'quick') {
		patch.depth = 'quick';
	}
	if (!FREE_RESEARCH_TEMPLATE_IDS.has(state.templateId)) {
		patch.templateId = 'briefing';
		if (state.customTemplatePath) {
			patch.customTemplatePath = '';
		}
	} else if (state.customTemplatePath) {
		patch.customTemplatePath = '';
	}
	if (state.mocTargets.length > 0) {
		patch.mocTargets = [];
	}
	if (state.mocApplyStatus !== null) {
		patch.mocApplyStatus = null;
	}
	if (state.plan) {
		let enabledSeen = 0;
		let subQuestionsChanged = false;
		const nextSubQuestions = state.plan.subQuestions.map((q) => {
			if (!q.enabled) return q;
			enabledSeen++;
			if (enabledSeen > FREE_MAX_RESEARCH_SUBQUESTIONS) {
				subQuestionsChanged = true;
				return { ...q, enabled: false };
			}
			return q;
		});
		if (subQuestionsChanged) {
			patch.plan = {
				...state.plan,
				subQuestions: nextSubQuestions,
			};
		}
	}

	if (Object.keys(patch).length === 0) {
		return false;
	}
	patchResearchState(patch);
	return true;
}

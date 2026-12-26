/**
 * dailyStore.ts
 *
 * 데일리노트 AI 메인 탭의 전역 런타임 상태 스토어.
 * 탭 전환/재마운트 시에도 브리핑 미리보기·되돌리기 정보, 진행 중 회고 생성,
 * 미저장 회고 초안 및 AI Memory 후보 상태를 안전하게 유지합니다.
 */

import { get, writable } from 'svelte/store';
import {
	calculateInclusiveDateRangeDays,
	getTodayIsoDate,
	shiftIsoDate,
} from '../vault/dailyNoteService';
import { FREE_MAX_DAILY_RANGE_DAYS } from './entitlementStore';
import type {
	DailyBriefingAppliedState,
	DailyBriefingMode,
	DailyHubTab,
	DailyRollupMemoryCandidate,
	DailyRollupPeriod,
	DailyRollupProgress,
} from '../../shared/types/daily.types';

/** 데일리노트 AI 메인 탭 전역 런타임 상태 구조 */
export interface DailyRuntimeState {
	/** 현재 활성화된 내부 탭 ('briefing' | 'rollup') */
	activeTab: DailyHubTab;
	/** 모닝 브리핑 또는 이브닝 랩업 생성 진행 중 여부 */
	isBriefingRunning: boolean;
	/** 현재 실행 중인 브리핑 모드 */
	activeBriefingMode: DailyBriefingMode | null;
	/** 브리핑/랩업 오류 메시지 */
	briefingError: string | null;
	/** 브리핑/랩업 실시간 스트리밍 마크다운 본문 */
	briefingStreamingMarkdown: string;
	/** 최근 삽입된 브리핑/랩업 결과 (미리보기 및 되돌리기용) */
	lastBriefingResult: DailyBriefingAppliedState | null;
	/** 선택된 회고 기간 프리셋 */
	rollupPeriod: DailyRollupPeriod;
	/** 회고 시작 날짜 (YYYY-MM-DD) */
	startDate: string;
	/** 회고 종료 날짜 (YYYY-MM-DD) */
	endDate: string;
	/** 회고 생성 진행 중 여부 */
	isRollupRunning: boolean;
	/** Map-Reduce 및 후속 단계 진행률 정보 */
	rollupProgress: DailyRollupProgress | null;
	/** 회고 오류 메시지 */
	rollupError: string | null;
	/** 회고 최종 합성 실시간 스트리밍 마크다운 본문 */
	rollupStreamingMarkdown: string;
	/** 생성된 회고 마크다운 본문 초안 */
	rollupMarkdown: string;
	/** 현재 초안이 생성된 시점의 기간 프리셋 (저장 시 선택기 변경과 분리하기 위한 메타데이터) */
	rollupDraftPeriod: DailyRollupPeriod | null;
	/** 현재 초안이 생성된 시점의 시작 날짜 (YYYY-MM-DD) */
	rollupDraftStartDate: string | null;
	/** 현재 초안이 생성된 시점의 종료 날짜 (YYYY-MM-DD) */
	rollupDraftEndDate: string | null;
	/** 편집 가능한 회고 노트 제목 (확장자 제외) */
	rollupTitle: string;
	/** 2단계 Map-Reduce 요약 사용 여부 */
	rollupUsedMapReduce: boolean;
	/** 마지막으로 저장된 회고 노트 경로 */
	savedRollupPath: string | null;
	/** 마지막으로 저장된 시점의 회고 폴더·제목·본문 스냅샷 (저장 후 수정 감지용) */
	savedRollupSnapshot: { title: string; markdown: string; folder?: string } | null;
	/** 탭에서 직접 지정한 회고 저장 폴더 오버라이드 (null이면 설정/Periodic Notes 기본값 사용) */
	rollupFolderOverride: string | null;
	/** 추출된 AI Memory 저장 후보 목록 */
	memoryCandidates: DailyRollupMemoryCandidate[];
	/** 사용자가 선택한 AI Memory 후보 ID 목록 */
	selectedCandidateIds: string[];
	/** AI Memory 후보 저장 진행 중 여부 */
	isSavingMemory: boolean;
	/** 회고 노트 저장 진행 중 여부 (중복 클릭 방지) */
	isSavingRollup: boolean;
	/** 마지막으로 날짜 범위와 동기화한 로컬 오늘 날짜 (YYYY-MM-DD, 자정 경과 감지용) */
	lastSyncedDate: string;
}

/**
 * 호출 시점의 오늘 날짜를 기준으로 초기 데일리노트 AI 런타임 상태를 생성합니다.
 */
export function createInitialDailyState(): DailyRuntimeState {
	const todayIso = getTodayIsoDate();
	return {
		activeTab: 'briefing',
		isBriefingRunning: false,
		activeBriefingMode: null,
		briefingError: null,
		briefingStreamingMarkdown: '',
		lastBriefingResult: null,
		rollupPeriod: 'weekly',
		startDate: shiftIsoDate(todayIso, -6),
		endDate: todayIso,
		isRollupRunning: false,
		rollupProgress: null,
		rollupError: null,
		rollupStreamingMarkdown: '',
		rollupMarkdown: '',
		rollupDraftPeriod: null,
		rollupDraftStartDate: null,
		rollupDraftEndDate: null,
		rollupTitle: '',
		rollupUsedMapReduce: false,
		savedRollupPath: null,
		savedRollupSnapshot: null,
		rollupFolderOverride: null,
		memoryCandidates: [],
		selectedCandidateIds: [],
		isSavingMemory: false,
		isSavingRollup: false,
		lastSyncedDate: todayIso,
	};
}

/** 데일리노트 AI 전역 상태 스토어 */
export const dailyStore = writable<DailyRuntimeState>(createInitialDailyState());

/** 현재 데일리노트 AI 상태를 동기적으로 조회합니다. */
export function getDailyState(): DailyRuntimeState {
	return get(dailyStore);
}

/** 데일리노트 AI 상태의 일부 필드를 병합 갱신합니다. */
export function patchDailyState(patch: Partial<DailyRuntimeState>): void {
	dailyStore.update((prev) => ({ ...prev, ...patch }));
}

/** 데일리노트 AI 내부 탭을 전환합니다. */
export function setDailyActiveTab(tab: DailyHubTab): void {
	dailyStore.update((prev) => ({ ...prev, activeTab: tab }));
}

/**
 * 자정 경과 등 로컬 오늘 날짜가 변경되었는지 확인해 주간·월간 프리셋 범위를 최신 날짜로 동기화합니다.
 * 사용자가 직접 지정한 custom 기간이나 진행 중인 회고 실행은 덮어쓰지 않습니다.
 */
export function syncDailyStoreForToday(): boolean {
	const todayIso = getTodayIsoDate();
	const state = getDailyState();
	if (state.lastSyncedDate === todayIso) {
		return false;
	}
	const patch: Partial<DailyRuntimeState> = { lastSyncedDate: todayIso };
	if (!state.isRollupRunning) {
		if (state.rollupPeriod === 'weekly') {
			patch.startDate = shiftIsoDate(todayIso, -6);
			patch.endDate = todayIso;
		} else if (state.rollupPeriod === 'monthly') {
			patch.startDate = shiftIsoDate(todayIso, -29);
			patch.endDate = todayIso;
		}
	}
	patchDailyState(patch);
	return true;
}

/**
 * Pro → Free 다운그레이드 시 회고 프리셋/날짜 범위가 무료 한도(주간 7일)를 벗어나면
 * 최신 오늘 기준 최근 7일 주간 범위로 안전하게 복구합니다.
 */
export function resetDailyRollupToFreeRange(): void {
	const state = getDailyState();
	let rangeDays: number;
	try {
		rangeDays = calculateInclusiveDateRangeDays(state.startDate, state.endDate);
	} catch {
		rangeDays = 0;
	}
	if (
		state.rollupPeriod !== 'weekly' ||
		rangeDays <= 0 ||
		rangeDays > FREE_MAX_DAILY_RANGE_DAYS
	) {
		const todayIso = getTodayIsoDate();
		patchDailyState({
			rollupPeriod: 'weekly',
			startDate: shiftIsoDate(todayIso, -6),
			endDate: todayIso,
			rollupError: null,
			lastSyncedDate: todayIso,
		});
	}
}

/** 데일리노트 AI 전역 상태를 초기값으로 리셋합니다. */
export function resetDailyStore(): void {
	dailyStore.set(createInitialDailyState());
}

/**
 * daily.types.ts
 *
 * AI 데일리노트(모닝 브리핑, 이브닝 랩업, 주간·월간 AI 회고 및 메모리 동기화 제안) 타입 정의.
 */

/** 브리핑 실행 모드 */
export type DailyBriefingMode = 'morning' | 'evening';

/** 커스텀 데일리노트 템플릿 슬롯 구분 */
export type DailyTemplateKind = 'morning' | 'evening' | 'rollup';

/** 회고 기간 프리셋 */
export type DailyRollupPeriod = 'weekly' | 'monthly' | 'custom';

/** 데일리노트 AI 메인 탭 내부 탭 식별자 */
export type DailyHubTab = 'briefing' | 'rollup';

/** 브리핑/랩업 삽입 결과 및 되돌리기 상태 */
export interface DailyBriefingAppliedState {
	/** 실행된 브리핑 모드 */
	mode: DailyBriefingMode;
	/** 삽입된 대상 데일리노트 경로 */
	path: string;
	/** 대상 날짜 (YYYY-MM-DD, Undo 폴백 매칭용) */
	targetDate?: string;
	/** 미리보기용 콜아웃 마크다운 본문 */
	markdown: string;
	/** 되돌리기(Undo)에 사용할 실제 삽입 블록 문자열 */
	insertedBlock: string;
	/** 기존 블록 교체(replace) 시 Undo 복원에 사용할 이전 콜아웃 원문 */
	replacedBlock?: string;
	/** 되돌리기 완료 여부 */
	undone: boolean;
}

/** 회고 생성 진행 단계 */
export type DailyRollupProgressStage = 'chunk' | 'reduce' | 'memory';

/** 회고 생성 진행률 정보 */
export interface DailyRollupProgress {
	/** 현재 진행 단계 */
	stage: DailyRollupProgressStage;
	/** 현재 단계 진행 순번 (1-indexed) */
	current: number;
	/** 현재 단계 전체 개수 */
	total: number;
}

/** 사용자 설정에 선택적으로 저장되는 Daily Note 선호 설정 */
export interface DailyNotePreferences {
	/** 모닝 브리핑 시 참조할 최근 데일리노트 일수 (기본 3, 범위 1~14) */
	briefingLookbackDays?: number;
	/** 모닝 브리핑 삽입 대상 헤딩 (비우면 프론트매터 바로 아래) */
	briefingHeading?: string;
	/** 이브닝 랩업 삽입 대상 헤딩 (비우면 파일 끝) */
	wrapupHeading?: string;
	/** 모닝 브리핑 컨텍스트에 AI Memory 스냅샷 포함 여부 (기본 true) */
	includeMemoryInBriefing?: boolean;
	/** 컨텍스트에 포함할 최근/오늘 수정 노트 최대 수 (기본 10, 범위 1~30) */
	maxRecentNotes?: number;
	/** 주간·월간 회고 노트 저장 폴더 (비우면 Periodic Notes 폴더 → 볼트 루트) */
	rollupOutputFolder?: string;
	/** 모닝 브리핑 전용 커스텀 마크다운 템플릿 경로 (Pro) */
	customBriefingTemplatePath?: string;
	/** 이브닝 랩업 전용 커스텀 마크다운 템플릿 경로 (Pro) */
	customWrapupTemplatePath?: string;
	/** 커스텀 회고 마크다운 템플릿 경로 (Pro) */
	customRollupTemplatePath?: string;
	/** 전용 LLM 프로바이더 ID (비우면 자동 선택) */
	llmProviderId?: string;
	/** 전용 LLM 모델 ID (비우면 자동 선택) */
	llmModelId?: string;
	/** 좌측 리본 아이콘 표시 여부 (기본 false) */
	showRibbonIcon?: boolean;
}

/** 모닝 브리핑 / 이브닝 랩업 생성 결과 */
export interface DailyBriefingResult {
	mode: DailyBriefingMode;
	targetDate: string;
	/** 생성할 원본 컨텍스트가 전혀 없었는지 여부 */
	emptyContext: boolean;
	/** 최종 콜아웃 마크다운 블록 */
	markdown: string;
	/** LLM이 사용한 총 토큰 수 */
	tokensUsed: number;
	/** 참고한 데일리노트 수 */
	dailyNotesCount: number;
	/** 참고한 최근/오늘 수정 노트 수 */
	recentNotesCount: number;
	/** 참고한 미완료 태스크 수 */
	openTasksCount: number;
	/** AI Memory 포함 여부 */
	usedMemory: boolean;
}

/** 회고 분석에서 제안된 AI Memory 저장 후보 */
export interface DailyRollupMemoryCandidate {
	/** 고유 후보 식별자 */
	id: string;
	/** 저장할 메모리 스코프 */
	scope: 'global' | 'project';
	/** 제안 메모리 내용 */
	content: string;
	/** 제안 이유 (간단 요약) */
	reason: string;
}

/** 주간·월간 AI 회고 생성 결과 */
export interface DailyRollupResult {
	period: DailyRollupPeriod;
	startDate: string;
	endDate: string;
	/** 발견된 데일리노트 수 */
	notesCount: number;
	/** 발견된 데일리노트 basename 목록 ([[wikilink]] 검증용) */
	sourceBasenames: string[];
	/** 생성된 회고 마크다운 전문 */
	markdown: string;
	/** 제안된 추천 파일 제목(확장자 제외) */
	suggestedTitle: string;
	/** 대용량 2단계 Map-Reduce 사용 여부 */
	usedMapReduce: boolean;
	/** 총 소모 토큰 수 */
	tokensUsed: number;
	/** AI Memory 동기화 후보 목록 (메모리 비활성 시 빈 배열) */
	memoryCandidates: DailyRollupMemoryCandidate[];
}

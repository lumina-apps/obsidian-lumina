/**
 * research.types.ts
 *
 * 딥리서치(Deep Research) 기능의 순수 타입 정의 모음.
 */

/** 리서치 검색 소스 범위 */
export type ResearchScope = 'vault' | 'vault-web' | 'web';

/** 볼트 내 검색 필터 방식 */
export type ResearchVaultFilter = 'all' | 'folder' | 'project';

/** 리서치 깊이 프리셋 */
export type ResearchDepth = 'quick' | 'standard' | 'deep';

/** 리서치 보고서 템플릿 ID */
export type ResearchTemplateId =
	| 'briefing'
	| 'comprehensive'
	| 'comparison'
	| 'literature-review'
	| 'decision-memo'
	| 'custom';

/** 딥리서치 파이프라인 실행 단계 */
export type ResearchPhase =
	| 'idle'
	| 'planning'
	| 'plan-review'
	| 'collecting'
	| 'gap-analyzing'
	| 'synthesizing'
	| 'verifying'
	| 'review'
	| 'saving'
	| 'error';

/** 편집 가능한 하위 질문 항목 */
export interface ResearchSubQuestion {
	/** 하위 질문 고유 ID (예: q1, q2) */
	id: string;
	/** 하위 질문 문장 */
	question: string;
	/** 볼트 RAG 검색 쿼리 */
	vaultQuery: string;
	/** 웹 검색 쿼리 */
	webQuery: string;
	/** 실행 포함 여부 */
	enabled: boolean;
	/** 볼트 사전진단(Pre-flight) 매칭 노트 수 */
	preflightVaultHits?: number;
	/** 볼트 사전진단(Pre-flight) 매칭 노트 경로 목록 (관련도 순) */
	preflightVaultPaths?: string[];
}

/** 사용자 검토/승인 대상 리서치 플랜 */
export interface ResearchPlan {
	/** 원본 리서치 주제 */
	topic: string;
	/** LLM이 생성한 간결한 보고서 제목 (노트 파일명·H1 기본값) */
	title?: string;
	/** 하위 질문 분해 근거 요약 */
	rationale: string;
	/** 하위 질문 목록 */
	subQuestions: ResearchSubQuestion[];
	/** 예상 LLM 호출 횟수 */
	estimatedLlmCalls: number;
	/** 예상 웹 검색 API 호출 횟수 */
	estimatedWebCalls: number;
	/** 사전진단 기준 전체 고유 볼트 노트 수 */
	totalPreflightVaultHits: number;
	/** 볼트 사전진단 실행 여부 (웹 전용 플랜 생성 시 false) */
	preflightChecked?: boolean;
	/** LLM JSON 파싱 실패로 결정론적 기본 플랜으로 폴백되었는지 여부 */
	usedFallback?: boolean;
}

/** 근거 출처 유형 */
export type EvidenceSourceType = 'vault' | 'web';

/** 웹/볼트 근거 추출 상태 */
export type EvidenceExtractStatus = 'full' | 'snippet' | 'blocked-fallback';

/** 수집된 단일 근거 항목 */
export interface ResearchEvidenceItem {
	/** 고정 근거 식별자 (E1, E2, ...) */
	id: string;
	/** 출처 유형 (볼트 노트 / 웹 페이지) */
	sourceType: EvidenceSourceType;
	/** 노트 제목 또는 웹 페이지 제목 */
	title: string;
	/** 볼트 노트 경로 (vault인 경우) */
	path?: string;
	/** 웹 URL (web인 경우) */
	url?: string;
	/** 웹 도메인 (web인 경우) */
	domain?: string;
	/** 합성에 사용되는 본문 텍스트 */
	content: string;
	/** 카드 미리보기용 짧은 발췌 */
	snippet: string;
	/** 검색 유사도/관련성 점수 */
	score?: number;
	/** 볼트 파일 최종 수정 시각 (타임라인 분석용) */
	mtime?: number;
	/** 추출 상태 */
	extractStatus: EvidenceExtractStatus;
	/** 이 근거를 찾아낸 하위 질문 ID 목록 */
	subQuestionIds: string[];
	/** 합성 포함 여부 (사용자 체크박스 제어) */
	selected: boolean;
}

/** 실시간 진행 로그 엔트리 */
export interface ResearchProgressEntry {
	/** 로그 고유 ID */
	id: string;
	/** 기록 시각 (epoch ms) */
	timestamp: number;
	/** 기록 당시 단계 */
	step: ResearchPhase;
	/** 사용자 표시용 메시지 */
	message: string;
	/** 탐색 라운드 번호 (수집/갭 분석 시) */
	round?: number;
}

/** 상충 가능성 항목 (Pro 인사이트) */
export interface ResearchInsightConflict {
	/** 주장 A */
	claimA: string;
	/** 출처 A 표시명 */
	sourceA: string;
	/** 주장 B */
	claimB: string;
	/** 출처 B 표시명 */
	sourceB: string;
	/** 상충 요약 */
	summary: string;
}

/** 검증 완료된 보고서 초안 */
export interface ResearchDraftResult {
	/** 노트 제목 */
	title: string;
	/** 검증 및 인용 치환이 완료된 마크다운 본문 */
	bodyMarkdown: string;
	/** YAML Frontmatter·콜아웃·References가 조립된 전체 마크다운 */
	fullMarkdown: string;
	/** 검증·조립된 참고문헌 마크다운 섹션 */
	referencesMarkdown?: string;
	/** 본문에서 실제 인용된 근거 ID 목록 */
	usedEvidenceIds: string[];
	/** 수집되었으나 본문에서 인용되지 않은 근거 ID 목록 */
	unusedEvidenceIds: string[];
	/** 환각으로 판정되어 제거된 존재하지 않는 인용 ID 목록 */
	strippedHallucinatedIds: string[];
	/** 인용 번호 매핑 (웹 출처 E-id → 1부터 시작하는 번호) */
	webCitationNumbers?: Record<string, number>;
	/** 상충 가능성 목록 (Pro) */
	conflicts: ResearchInsightConflict[];
	/** 볼트 지식 빈틈 / 미검증 항목 목록 (Pro) */
	knowledgeGaps: string[];
	/** 시간순 변화 섹션 포함 여부 (Pro) */
	hasTimelineSection: boolean;
	/** 재시도 후에도 출력 토큰 한도로 보고서가 잘렸는지 여부 */
	truncated?: boolean;
	/** 생성 시각 */
	createdAt: number;
}

/** 볼트 저장 기록 (Undo / 채팅 이어가기 / MOC 역링크용) */
export interface ResearchSavedRecord {
	/** 저장된 볼트 경로 */
	filePath: string;
	/** 확장자 제외 파일명 */
	basename: string;
	/** 저장 시각 */
	savedAt: number;
	/** 저장 당시 대상 폴더 경로 (충돌 회피 `(2)` 재저장 업데이트 판별 스냅샷) */
	savedFolder?: string;
	/** 저장 당시 보고서 제목 (충돌 회피 `(2)` 재저장 업데이트 판별 스냅샷) */
	savedTitle?: string;
	/** 마지막으로 저장·복원한 마크다운 본문의 CRLF 정규화 콘텐츠 해시 (외부 수정 감지용) */
	contentHash?: string;
}

/** 리서치 세션 생성 출처 (UI Studio / MCP) */
export type ResearchSessionOrigin = 'ui' | 'mcp';

/** 최근 세션 목록 표시용 요약 */
export interface ResearchSessionSummary {
	/** 세션 고유 ID */
	id: string;
	/** 세션 생성 출처 (UI Studio / MCP) */
	origin?: ResearchSessionOrigin;
	/** 주제 */
	topic: string;
	/** 소스 범위 */
	scope: ResearchScope;
	/** 깊이 */
	depth: ResearchDepth;
	/** 생성 시각 */
	createdAt: number;
	/** 최종 갱신 시각 */
	updatedAt: number;
	/** 수집된 근거 수 */
	evidenceCount: number;
	/** 저장된 볼트 경로 (있는 경우) */
	savedPath?: string;
}

/** 디스크 영속화 세션 전체 스냅샷 */
export interface ResearchPersistedSession {
	/** 세션 고유 ID */
	id: string;
	/** 세션 생성 출처 (UI Studio / MCP) */
	origin?: ResearchSessionOrigin;
	/** 주제 */
	topic: string;
	/** 소스 범위 */
	scope: ResearchScope;
	/** 볼트 범위 필터 방식 */
	vaultFilter?: ResearchVaultFilter;
	/** 볼트 특정 폴더 경로 (vaultFilter === 'folder') */
	vaultFolderPath?: string;
	/** 깊이 */
	depth: ResearchDepth;
	/** 선택 템플릿 */
	templateId: ResearchTemplateId;
	/** 볼트 커스텀 템플릿 경로 (templateId === 'custom'인 경우) */
	customTemplatePath?: string;
	/** 사용자 추가 지시 사항 (독자·톤·분량·제외 항목 등) */
	customInstructions?: string;
	/** 플랜 */
	plan: ResearchPlan | null;
	/** 수집 근거 스냅샷 */
	evidence: ResearchEvidenceItem[];
	/** 보고서 초안 */
	draft: ResearchDraftResult | null;
	/** 저장 기록 */
	savedRecord: ResearchSavedRecord | null;
	/** 마지막 저장(또는 생성) 이후 수동 편집으로 미저장 변경 사항이 있는지 여부 */
	draftDirty?: boolean;
	/** 생성 시각 */
	createdAt: number;
	/** 최종 갱신 시각 */
	updatedAt: number;
}

/** 딥리서치 사용자 환경설정 (`plugin.settings.deepResearch`) */
export interface DeepResearchPreferences {
	/** 기본 저장 폴더 경로 (빈 문자열이면 루트) */
	defaultFolder?: string;
	/** 기본 검색 소스 범위 */
	defaultScope?: ResearchScope;
	/** 기본 깊이 프리셋 */
	defaultDepth?: ResearchDepth;
	/** 기본 리포트 템플릿 */
	defaultTemplate?: ResearchTemplateId;
	/** 전용 LLM 프로바이더 ID (비우면 자동 선택) */
	llmProviderId?: string;
	/** 전용 LLM 모델 ID */
	llmModelId?: string;
	/** 리본 아이콘 표시 여부 */
	showRibbonIcon?: boolean;
	/** 볼트 커스텀 템플릿 마크다운 파일 경로 */
	customTemplatePath?: string;
	/** 볼트 커스텀 템플릿 폴더 경로 */
	customTemplateFolder?: string;
}

/** 실행 시 적용되는 유효 한도 및 기능 플래그 */
export interface EffectiveResearchLimits {
	/** 최대 하위 질문 수 */
	maxSubQuestions: number;
	/** 최대 볼트 출처 수 */
	maxVaultSources: number;
	/** 최대 웹 출처 수 */
	maxWebSources: number;
	/** 총 탐색 라운드 수 (1 = 단일, 2 = 1회 갭분석, 3 = 2회 갭분석) */
	maxRounds: number;
	/** 웹 전문 추출(Tavily/Exa raw + webPageExtractor) 활성화 여부 */
	enableWebFullExtract: boolean;
	/** Pro 인사이트 콜아웃(상충/지식 빈틈/타임라인) 활성화 여부 */
	enableInsightCallouts: boolean;
}

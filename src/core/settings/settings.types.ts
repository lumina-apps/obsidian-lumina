import type {
	EmbeddingConfig,
	FavoriteModel,
	LLMProviderConfig,
	LocalInferenceDevicePreference,
	PluginLanguage,
	RAGSyncMode,
	ResponseLanguage,
	SendKeyMode,
	SystemPromptPreset,
	McpServerConfig,
	QuickAction,
} from '../../shared/types/settings.types';
import type { ProjectSettings } from '../../shared/types/project.types';
import type { ReasoningEffort } from '../../shared/types/llm.types';
import type { SplitChatPreferences } from '../../shared/types/splitChat.types';
import type { VoiceNotePreferences } from '../../shared/types/voice.types';
import type { BatchWatchPreferences } from '../../shared/types/batchWatch.types';
import type { OrphanNotesPreferences } from '../../shared/types/orphan.types';
import type { VaultHealthPreferences } from '../../shared/types/health.types';
import type { AgentSkillsPreferences } from '../../shared/types/skill.types';
import type { LongTermMemoryPreferences } from '../../shared/types/memory.types';
import type { SourceCapturePreferences } from '../../shared/types/capture.types';
import type { DeepResearchPreferences } from '../../shared/types/research.types';
import type { DailyNotePreferences } from '../../shared/types/daily.types';

// ─── Section 1: Connections & Models ────────────────────────────────────────

export interface ConnectionsSettings {
	/** 플러그인 UI 언어 */
	language: PluginLanguage;
	/** 등록된 LLM 프로바이더 목록 */
	providers: LLMProviderConfig[];
	/** 즐겨찾기 모델 목록 */
	favoriteModels: FavoriteModel[];
	/** RAG 엔진 활성화 여부 (원클릭) */
	ragEnabled: boolean;
	/** 임베딩 모델 설정 */
	embedding: EmbeddingConfig;
	/** 로컬 내장 임베딩 실행 백엔드 설정 ('auto' | 'wasm' | 'webgpu') */
	localEmbeddingDevice?: LocalInferenceDevicePreference;
	/** 퀵 액션 전용 프로바이더 ID */
	quickActionProviderId: string;
	/** 퀵 액션 전용 모델 ID */
	quickActionModelId: string;
	/** Task 전용 프로바이더 ID (선택) */
	taskProviderId: string;
	/** Task 전용 모델 ID (선택) */
	taskModelId: string;
	/** 리랭커 전용 프로바이더 ID (선택) */
	rerankerProviderId: string;
	/** 리랭커 전용 모델 ID (선택) */
	rerankerModelId: string;
}

// ─── Section 2: Chat & Prompt ────────────────────────────────────────────────

export interface ChatSettings {
	/** 시스템 프롬프트 프리셋 목록 */
	systemPrompts: SystemPromptPreset[];
	/** 채팅 기록 자동저장 여부 */
	autoSaveHistory: boolean;
	/** 채팅 기록 저장 경로 (autoSaveHistory=true 일 때) */
	historyPath: string;
	/** 채팅 기록 하위 폴더 날짜 템플릿 (예: {{YYYY}}/{{MM}}). 빈 문자열이면 루트에 평면 저장 */
	historyFolderFormat: string;
	/** 메시지 전송 단축키 */
	sendKey: SendKeyMode;
	/** 커스텀 퀵 액션 프롬프트 목록 */
	quickActions: QuickAction[];
	inlineTrigger: string;
	/** 에디터 텍스트 선택 시 플로팅 즉석 프롬프트 미니 아이콘 표시 여부 */
	enableSelectionMiniIcon: boolean;
	/** 인라인 고스트 텍스트 자동완성 사용 여부 */
	enableAutocomplete: boolean;
	/** 인라인 자동완성 프롬프트 지시문 */
	autocompletePrompt: string;
	/** 인라인 자동완성 시 전송할 커서 앞 컨텍스트 최대 글자 수 */
	autocompleteContextLength: number;
	/** 인라인 자동완성 요청 전 타이핑 대기 시간 (밀리초) */
	autocompleteWaitTimeMs: number;

	// ── Advanced ──
	/** 대화 기억 방식: 자동 요약 / 턴 수 / 토큰 수 */
	memoryMethod: 'auto_summary' | 'turns' | 'tokens';
	/** 대화 기억 제한 (턴 수, memoryMethod가 'auto_summary' 거나 'turns' 일 때 사용) */
	contextWindowTurns: number;
	/** 최대 컨텍스트 토큰 수 (memoryMethod가 'tokens' 일 때 사용) */
	maxContextTokens: number;
	/** Temperature (0.0 ~ 2.0) */
	temperature: number;
	/** 최대 출력 토큰 */
	maxOutputTokens: number;
	/** 스트리밍 응답 여부 */
	streaming: boolean;
	/** 응답 언어 강제 지정 */
	responseLanguage: ResponseLanguage;
	/** 에이전트 활성화 여부 */
	agentEnabled: boolean;
	/** 에이전트 실행 모드 (읽기/수정) */
	agentExecutionMode: 'read' | 'edit';
	/** 에이전트 최대 실행 스텝 수 (무한 루프 방지) */
	agentMaxSteps: number;

	/** 첫 번째 토큰 응답 대기 시간 (밀리초, 0이면 비활성화) */
	ttftTimeoutMs: number;
	/** 스트리밍 중 다음 토큰 대기 시간 (밀리초, 0이면 비활성화) */
	interTokenTimeoutMs: number;
	/** 프롬프트 캐싱(Anthropic/OpenAI/OpenRouter/Gemini) 제어 활성화 여부 */
	enablePromptCaching: boolean;
	/** Google Gemini 명시적 컨텍스트 캐싱(cachedContents) 사용 여부 (스토리지 비용 별도 발생) */
	geminiExplicitCaching: boolean;
	/** Cloud API 추론/사고 강도 ('auto' | 'off' | 'low' | 'medium' | 'high') */
	reasoningEffort: ReasoningEffort;
	/** 수동 사고 토큰 예산 오버라이드 (0 = 강도별 프리셋 자동 사용) */
	reasoningBudgetTokens: number;
	/** 멀티 모델 비교(Split) 선호 설정 (사용 전까지 미정의 상태 유지) */
	splitChat?: SplitChatPreferences;
}

// ─── Section 3: RAG & Context ────────────────────────────────────────────────

export interface RagSettings {
	/** 채팅 시 현재 활성 노트 자동 포함 여부 */
	includeActiveNote: boolean;

	// ── Advanced ──
	/** 상위 청크 크기 (문자 수) */
	parentChunkSize: number;
	/** 상위 청크 겹침 크기 (문자 수) */
	parentChunkOverlap: number;
	/** 하위 청크 크기 (문자 수) */
	childChunkSize: number;
	/** 하위 청크 겹침 크기 (문자 수) */
	childChunkOverlap: number;
	/** 체크포인트 저장 중 임베딩 캐시를 디스크에 저장할 주기 (N번째 체크포인트마다). 1 = 매 체크포인트마다 */
	cachePersistCheckpointInterval?: number;
	/** Top-K 검색 수 */
	topK: number;
	/** 최소 코사인 유사도 (0~1) — 이 값 미만의 청크는 검색 결과에서 제외 */
	minSimilarity: number;
	/**
	 * 연관 노트(Discovery) 전용 최소 코사인 유사도 (0~1).
	 * 0 = 자동 (minSimilarity가 설정되어 있으면 그 값, 아니면 모델 기반 적응형 임계값)
	 */
	relatedNotesMinSimilarity: number;
	/**
	 * 중복 노트 판정 코사인 유사도 임계값 (0~1).
	 * 0 = 자동 (Granite 0.90, 그 외 모델 0.85)
	 */
	duplicateThreshold: number;
	/** 인덱싱 동기화 방식 */
	syncMode: RAGSyncMode;
	/** 대용량 파일 제외 임계값 (MB). 0 = 제외 안 함. 이 값보다 큰 파일은 인덱싱 제외. 기본 50 */
	maxFileSizeMB: number;
	/** 마크다운 코드 블록 (```...```, ~~~...~~~) 인덱싱 제외 여부 */
	excludeCodeBlocks: boolean;
	/** 마크다운 인라인/외부 이미지 및 이미지 임베드 인덱싱 제외 여부 */
	excludeImages: boolean;
	/** 마크다운 주석 (%%...%%, <!--...-->) 인덱싱 제외 여부 */
	excludeComments: boolean;
	/** 마크다운 본문에서 제외할 사용자 정의 정규식 패턴 목록 */
	excludeContentPatterns: string[];
	/** 하이브리드 검색 가중치 (0 = BM25 중심, 1 = 벡터 중심, 기본: 0.5) */
	hybridAlpha: number;
	/** Obsidian 위키링크 1-Hop 그래프 이웃 확장 검색 활성화 여부 (기본: true) */
	enableLinkExpansion: boolean;
	/** Task 모델 기반 대화형 쿼리 재작성 및 Multi-Query 확장 사용 여부 (기본: false) */
	enableQueryOptimization: boolean;
	/** 검색 결과 부재/저신뢰 시 Task 모델 기반 1회 재검색(경량 CRAG) 폴백 여부 (기본: false) */
	enableCragFallback: boolean;
}

// ─── Section 4: Misc & Extensions ────────────────────────────────────────────

export interface MiscSettings {
	/** 우클릭 컨텍스트 메뉴에 "채팅으로 보내기" 항목 표시 여부 */
	contextMenuEnabled: boolean;
	/** 좌측 리본 아이콘 표시 여부 (채팅) */
	showRibbonIcon: boolean;
	/** 좌측 리본 아이콘 표시 여부 (그래프) */
	showGraphRibbonIcon: boolean;
	/** 좌측 리본 아이콘 표시 여부 (배치 스튜디오) */
	showBatchRibbonIcon: boolean;

	// ── Advanced ──
	/** 프론트매터 자동생성 여부 */
	autoFrontmatter: boolean;
	/** 자동 프론트매터/추천 태그에서 볼트 기존 태그만 사용 여부 */
	autoFrontmatterStrictTags?: boolean;
	/** 프론트매터 저장 경로 (autoFrontmatter=true 일 때) */

	/** 디버그 모드 */
	debugMode: boolean;
	/** chatHistory 제외 경로 자동 마이그레이션 여부 */
	hasMigratedChatHistory: boolean;
	/** 기존 로컬 추론 기본값('wasm')을 'auto'로 1회 승격 완료했는지 여부 */
	hasMigratedWebgpuAuto?: boolean;
}

// ─── Section 5: MCP (Model Context Protocol) ──────────────────────────────────

export interface McpSettings {
	/** 등록된 외부 MCP 서버 목록 */
	servers: McpServerConfig[];
	
	// ─── 내장 MCP 서버 설정 ───
	/** 내장 MCP 서버 활성화 여부 */
	serverEnabled: boolean;
	/** 내장 MCP 서버 포트 (기본: 3000) */
	serverPort: number;
	/** 외부 클라이언트 인증용 토큰 */
	serverAuthToken: string;

	// ─── 내장 MCP 서버 고급 제한 ───
	/** 읽기(Read) 도구 최대 반환 글자 수 (기본: 20000) */
	serverMaxReadChars: number;
	/** 검색(Search) 결과 스니펫 앞뒤 글자 수 (기본: 300) */
	serverSearchSnippetLength: number;
	/** 검색(Search) 최대 반환 결과 개수 (기본: 10) */
	serverSearchMaxResults: number;
	/** 추가(Append) 도구 한 번에 허용하는 최대 글자 수 (기본: 10000) */
	serverMaxAppendChars: number;

	/** MCP 클라이언트 도구를 LLM function calling에 주입할지 여부 */
	clientToolsEnabled: boolean;

	/** 터미널(Shell) 명령어 실행 툴 허용 여부 (기본: false) */
	serverEnableShellCommands: boolean;

	/** RAG 제외/포함 경로 설정을 에이전트 MCP 툴에도 적용할지 여부 (기본: true) */
	agentRespectRagExclusions: boolean;

	/** 외부 CLI 에이전트(Claude Code, OpenCode 등) 연동 설정 자동 생성 여부 (기본: false) */
	syncCliMcp?: boolean;
}

// ─── Section 6: Web Search ──────────────────────────────────────────────────

export interface WebSearchSettings {
	/** 웹 검색 활성화 여부 */
	enabled: boolean;
	/** 설정된 프로바이더 설정들 */
	providers: import('../../shared/types/settings.types').WebSearchProviderConfig[];
	/** 현재 선택된 프로바이더 타입 */
	activeProviderId: import('../../shared/types/settings.types').WebSearchProviderType;
	/** 반환할 최대 결과 수 */
	maxResults: number;
	/** 컨텍스트에 주입할 검색결과 최대 텍스트 길이 */
	maxContentLength: number;
}

// ─── Section 7: Canvas 시각화 ────────────────────────────────────────────────

export interface CanvasSettings {
	/** 위키링크 탐색 깊이 (1~5) */
	depth: number;
	/** 레이아웃 방식 */
	layout: 'radial' | 'tree';
	/** 양방향 링크(백링크) 포함 여부 */
	bidirectional: boolean;
	/** md 외 첨부파일(이미지, PDF 등) 포함 여부 */
	includeAttachments: boolean;
	/** 최대 노드 수 (초과 시 잘라냄) */
	maxNodes: number;
	/** 폴더 우클릭 시 하위 폴더 탐색 깊이 (0 = 직접 자식만) */
	folderDepth: number;
	/** Canvas 파일 저장 경로 */
	outputPath: string;
	/** 폴더 모드에서 폴더별 그룹 노드 표시 여부 */
	showFolderGroups: boolean;
}

// ─── Root Settings ────────────────────────────────────────────────────────────

export interface LuminaSettings {
	connections: ConnectionsSettings;
	chat: ChatSettings;
	rag: RagSettings;
	misc: MiscSettings;
	mcp: McpSettings;
	webSearch: WebSearchSettings;
	canvas: CanvasSettings;
	/** 프로젝트 구분 설정 */
	projects: ProjectSettings;
	/** 스마트 음성 노트(Voice-to-Note) 선택 설정 (사용 전까지 미정의 유지) */
	voiceNote?: VoiceNotePreferences;
	/** 폴더 자동감시(Batch Auto-Watch) 선택 설정 (사용 전까지 미정의 유지) */
	batchWatch?: BatchWatchPreferences;
	/** 고아노트(Orphan Notes) 정리 선택 설정 (사용 전까지 미정의 유지) */
	orphanNotes?: OrphanNotesPreferences;
	/** 볼트 건강검진(Vault Health) 선택 설정 (사용 전까지 미정의 유지) */
	vaultHealth?: VaultHealthPreferences;
	/** Agent Skills(SKILL.md) 선택 설정 (사용 전까지 미정의 유지) */
	skills?: AgentSkillsPreferences;
	/** 크로스세션 장기메모리 선택 설정 (사용 전까지 미정의 유지) */
	memory?: LongTermMemoryPreferences;
	/** 멀티소스 노트화(Source-to-Note) 선택 설정 (사용 전까지 미정의 유지) */
	sourceCapture?: SourceCapturePreferences;
	/** 딥리서치(Deep Research) 선택 설정 (사용 전까지 미정의 유지) */
	deepResearch?: DeepResearchPreferences;
	/** 데일리노트(AI 브리핑/랩업/회고) 선택 설정 (사용 전까지 미정의 유지) */
	dailyNote?: DailyNotePreferences;
}

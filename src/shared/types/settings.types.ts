// ─── LLM Provider ─────────────────────────────────

export type ProviderType =
	| 'openai'
	| 'anthropic'
	| 'google'
	| 'xai'
	| 'deepseek'
	| 'groq'
	| 'openrouter'
	| 'ollama'
	| 'lmstudio'
	| 'custom'
	| 'cli-claude-code'
	| 'cli-codex'
	| 'cli-opencode'
	| 'cli-antigravity';

export const PROVIDER_LABELS: Record<ProviderType, string> = {
	openai: 'OpenAI (GPT)',
	anthropic: 'Anthropic (Claude)',
	google: 'Google (Gemini)',
	xai: 'xAI (Grok)',
	deepseek: 'DeepSeek',
	groq: 'Groq',
	openrouter: 'OpenRouter',
	ollama: 'Ollama',
	lmstudio: 'LM Studio',
	custom: 'Custom (OpenAI Compatible)',
	'cli-claude-code': 'Claude Code (CLI)',
	'cli-codex': 'Codex (CLI)',
	'cli-opencode': 'OpenCode (CLI)',
	'cli-antigravity': 'Antigravity (CLI)',
};

export type ProviderCategory = 'cloud' | 'aggregator' | 'local' | 'custom' | 'cli';

export const PROVIDER_CATEGORIES: Record<ProviderType, ProviderCategory> = {
	openai: 'cloud',
	anthropic: 'cloud',
	google: 'cloud',
	xai: 'cloud',
	deepseek: 'cloud',
	groq: 'cloud',
	openrouter: 'aggregator',
	ollama: 'local',
	lmstudio: 'local',
	custom: 'custom',
	'cli-claude-code': 'cli',
	'cli-codex': 'cli',
	'cli-opencode': 'cli',
	'cli-antigravity': 'cli',
};

/** vision/image_url 미지원 provider 목록 (Groq 등은 modelUtils.isVisionUnsupportedModel에서 모델 단위로 판별) */
export const VISION_UNSUPPORTED_PROVIDERS: ReadonlySet<ProviderType> = new Set<ProviderType>([
	'deepseek',
]);

export const PROVIDER_BASE_URLS: Partial<Record<ProviderType, string>> = {
	xai: 'https://api.x.ai',
	deepseek: 'https://api.deepseek.com',
	groq: 'https://api.groq.com/openai',
	openrouter: 'https://openrouter.ai/api',
	ollama: 'http://localhost:11434',
	lmstudio: 'http://localhost:1234',
};

export interface LLMProviderConfig {
	id: string;
	type: ProviderType;
	credential: string;
	baseUrl?: string;
	availableModels: string[];
	isVerified: boolean;
	/** 로컬 프로바이더 전용: 텍스트 기반 대신 네이티브 Tool Calling(tools/tool_calls) 사용 (기본값 false) */
	useNativeTools?: boolean;
	/** CLI 에이전트 전용: 실행 파일 경로 */
	binaryPath?: string;
	/** CLI 에이전트 전용: 도구 자동 승인 */
	autoApprove?: boolean;
	/** CLI 에이전트 전용: 추가 CLI 인자 */
	extraArgs?: string[];
	/** CLI 에이전트 전용: 환경변수 */
	env?: Record<string, string>;
	/** CLI 에이전트 전용: 타임아웃 (초) */
	timeoutSeconds?: number;
}

export interface FavoriteModel {
	providerId: string;
	modelId: string;
}

// ─── Embedding ────────────────────────────────────

export type EmbeddingMode = 'auto' | 'custom';

/** 로컬 온디바이스 AI(임베딩/Whisper) 실제 실행 백엔드 장치 */
export type LocalInferenceDevice = 'wasm' | 'webgpu';

/** 로컬 온디바이스 AI 실행 백엔드 사용자 설정 ('auto'는 하드웨어 화이트리스트 + 크래시 가드 기반 자동 결정) */
export type LocalInferenceDevicePreference = 'auto' | LocalInferenceDevice;

/** 로컬 온디바이스 AI 워크로드 구분 */
export type LocalInferenceWorkload = 'embedding' | 'whisper';

export interface EmbeddingConfig {
	mode: EmbeddingMode;
	providerId: string;
	modelId: string;
}

// ─── Chat ─────────────────────────────────────────

export type SendKeyMode = 'enter' | 'ctrl_enter';
export type ResponseLanguage = 'auto' | 'ko' | 'en' | 'ja' | 'zh' | 'zh-tw' | 'es' | 'pt' | 'de' | 'fr' | 'ru' | 'it';

export interface SystemPromptPreset {
	id: string;
	name: string;
	content: string;
}

export type QuickActionType = 'replace' | 'append' | 'chat';

export interface QuickAction {
	id: string;
	name: string;
	prompt: string;
	actionType: QuickActionType;
}

// ─── RAG ──────────────────────────────────────────

export type RAGDataScope = 'vault' | 'active-note' | 'manual';
export type RAGSyncMode = 'watch' | 'on-start' | 'manual';

// ─── Plugin Language ──────────────────────────────

export type PluginLanguage = 'en' | 'ko' | 'ja' | 'zh' | 'zh-tw' | 'es' | 'pt' | 'de' | 'fr' | 'ru' | 'it' | 'system';

// ─── MCP ──────────────────────────────────────────

export type McpTransportType = 'sse' | 'streamable-http';

export interface McpSettings {
	servers: McpServerConfig[];
	serverEnabled: boolean;
	serverPort: number;
	serverAuthToken: string;
	serverMaxReadChars: number;
	serverSearchSnippetLength: number;
	serverSearchMaxResults: number;
	serverMaxAppendChars: number;
	clientToolsEnabled: boolean;
	serverEnableShellCommands: boolean;
	agentRespectRagExclusions: boolean;
	syncCliMcp?: boolean;
}

export interface McpServerConfig {
	id: string;
	name: string;
	transport: McpTransportType;
	url?: string;
	authToken?: string;
	enabled: boolean;
	status: 'disconnected' | 'connecting' | 'connected' | 'error';
}

// ─── Web Search ───────────────────────────────────

export type WebSearchProviderType =
	| 'tavily'
	| 'brave'
	| 'perplexity'
	| 'exa'
	| 'serper'
	| 'searxng'
	| 'serpapi'
	| 'google';

export const WEB_SEARCH_PROVIDER_LABELS: Record<WebSearchProviderType, string> = {
	tavily: 'Tavily Search',
	brave: 'Brave Search (LLM Context)',
	perplexity: 'Perplexity Search',
	exa: 'Exa (Semantic Search)',
	serper: 'Serper (Google Search)',
	searxng: 'SearXNG (Local/Self-hosted)',
	serpapi: 'SerpApi',
	google: 'Google Custom Search (Ends 2027-01-01)',
};

export interface WebSearchProviderConfig {
	type: WebSearchProviderType;
	apiKey?: string;
	baseUrl?: string;
	googleSearchEngineId?: string; // Only for Google Custom Search (CX)
}

/** 웹 검색 프로바이더 연결 테스트 결과 */
export interface WebSearchConnectionTestResult {
	ok: boolean;
	resultCount?: number;
	durationMs: number;
	error?: string;
	errorCode?: 'not_configured' | 'timeout';
}

/** CLI 에이전트 프로바이더 여부를 판별합니다. */
export function isCliProvider(type: ProviderType): boolean {
	return PROVIDER_CATEGORIES[type] === 'cli';
}

export const DEFAULT_CLI_BINARIES: Partial<Record<ProviderType, string>> = {
	'cli-claude-code': 'claude',
	'cli-codex': 'codex',
	'cli-opencode': 'opencode',
	'cli-antigravity': 'agy',
};


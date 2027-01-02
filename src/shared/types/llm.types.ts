// ─── Chat Messages ──────────────────────────────

export type MultiModalContent = 
	| { type: 'text'; text: string }
	| { type: 'image_url'; image_url: { url: string } };

export type AnthropicThinkingBlock =
	| { type: 'thinking'; thinking: string; signature: string }
	| { type: 'redacted_thinking'; data: string };

/** Anthropic assistant 응답의 원형 블록 (interleaved thinking 순서 보존용) */
export type AnthropicContentBlock =
	| AnthropicThinkingBlock
	| { type: 'text'; text: string }
	| { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> };

/** OpenAI Responses API 원형 출력 아이템 (stateless 멀티턴 도구 루프에서 reasoning.encrypted_content·function_call 순서 보존용) */
export interface OpenAIResponseOutputItem {
	type: string;
	[key: string]: unknown;
}

export interface ChatMessage {
	role: 'system' | 'user' | 'assistant' | 'tool';
	content: string | MultiModalContent[];
	tool_call_id?: string;
	name?: string;
	tool_calls?: ToolCall[];
	thoughtSignature?: string;
	/** DeepSeek Thinking Mode 멀티턴 도구 루프용 원문 reasoning_content */
	reasoningContent?: string;
	/** Anthropic extended/adaptive thinking 다중 턴 도구 루프용 원형 블록 (signature 포함) */
	thinkingBlocks?: AnthropicThinkingBlock[];
	/** Anthropic assistant 응답의 원형 블록 배열 (thinking/text/tool_use 원본 순서 보존) */
	anthropicContentBlocks?: AnthropicContentBlock[];
	/** OpenAI Responses API 원형 출력 아이템 (stateless 멀티턴 도구 루프용) */
	openaiResponseItems?: OpenAIResponseOutputItem[];
}

// ─── Tool Calling ───────────────────────────────

export interface ToolDefinition {
	name: string;
	description: string;
	inputSchema: {
		type: 'object';
		properties: Record<string, unknown>;
		required?: string[];
	};
}

export interface ToolCall {
	id: string;
	name: string;
	arguments: Record<string, unknown>;
	thoughtSignature?: string;
}

// ─── Chat Options ───────────────────────────────

export interface PromptCachingOptions {
	/** 프롬프트 캐싱 활성화 여부 */
	enabled: boolean;
	/** 세션/대화 단위 캐시 라우팅 키 (OpenAI prompt_cache_key 및 Gemini Explicit 세션 식별용) */
	cacheKey?: string;
	/** Gemini Explicit Context Caching 활성화 여부 (기본 false, Opt-in) */
	geminiExplicit?: boolean;
	/** Gemini Explicit 캐시 TTL(초, 기본 300초) */
	geminiTtlSeconds?: number;
}

export type ReasoningEffort = 'auto' | 'off' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export interface ReasoningOptions {
	/** 추론 강도 ('auto' = 미전송, 모델 기본 동작 유지) */
	effort: ReasoningEffort;
	/** 선택적 수동 사고 토큰 예산 (0 또는 미지정 시 프리셋 사용 — Anthropic 3.7~4.6, Gemini 2.5 적용) */
	budgetTokens?: number;
}

export interface JsonSchemaDefinition {
	/** 스키마 식별자 (영숫자/언더스코어/하이픈, OpenAI 호환 json_schema.name 필수) */
	name: string;
	description?: string;
	/** strict 호환 표준 JSON Schema (루트 object, additionalProperties: false, 전체 required) */
	schema: Record<string, unknown>;
	/** strict 모드 여부 (기본값 true) */
	strict?: boolean;
}

export type ResponseFormatOptions =
	| { type: 'json_object' }
	| { type: 'json_schema'; jsonSchema: JsonSchemaDefinition };

export interface HttpRetryOptions {
	/** 최대 재시도 횟수 (기본 2회 = 총 3회 시도, 0이면 재시도 비활성화) */
	maxRetries?: number;
	/** 첫 번째 재시도 기준 대기 시간(ms, 기본 1000ms) */
	baseDelayMs?: number;
	/** 재시도 최대 대기 상한(ms, 기본 15000ms) */
	maxDelayMs?: number;
	/** HTTP 429 Rate Limit에 대해 재시도할지 여부 (기본 true) */
	retryOnRateLimit?: boolean;
}

export interface ChatOptions {
	model: string;
	temperature?: number;
	maxOutputTokens?: number;
	signal?: AbortSignal;
	tools?: ToolDefinition[];
	stop?: string[];
	ttftTimeoutMs?: number;
	interTokenTimeoutMs?: number;
	/** 비스트리밍 요청의 전체 응답 대기 타임아웃(ms). 0이면 비활성화, 미지정 시 양수 ttftTimeoutMs를 비스트리밍 예산으로 확장 적용 */
	requestTimeoutMs?: number;
	cwd?: string;
	/** 요청별 프롬프트 캐싱 제어 옵션 (단발성 호출에는 미전달) */
	promptCaching?: PromptCachingOptions;
	/** 요청별 추론/사고 강도 및 예산 제어 옵션 (Cloud 직접 API 채팅 전용) */
	reasoning?: ReasoningOptions;
	/** 네이티브 JSON 구조화 출력 제약 옵션 */
	responseFormat?: ResponseFormatOptions;
	/** 일시적 HTTP 429/5xx 재시도 정책 오버라이드 */
	retry?: HttpRetryOptions;
}

// ─── Provider Interface ─────────────────────────

export interface TokenUsage {
	inputTokens: number;
	outputTokens: number;
	totalTokens: number;
	/** 캐시에서 재사용(읽기)된 입력 토큰 수 (0일 때는 생략) */
	cacheReadTokens?: number;
	/** 캐시에 새로 생성(쓰기)된 입력 토큰 수 (0일 때는 생략) */
	cacheCreationTokens?: number;
}

export interface ChatResponse {
	content: string;
	usage?: TokenUsage;
	toolCalls?: ToolCall[];
	finishReason?: string;
	/** DeepSeek Thinking Mode 원문 reasoning_content (후속 도구 라운드 패스스루용) */
	reasoningContent?: string;
	/** Gemini 3/4 비-함수호출 마지막 파트의 thoughtSignature (후속 턴 패스스루용) */
	thoughtSignature?: string;
	/** Anthropic extended/adaptive thinking 응답 블록 (후속 도구 라운드 패스스루용) */
	thinkingBlocks?: AnthropicThinkingBlock[];
	/** Anthropic assistant 응답의 원형 블록 배열 (interleaved thinking 원본 순서 보존용) */
	anthropicContentBlocks?: AnthropicContentBlock[];
	/** OpenAI Responses API 원형 출력 아이템 (후속 도구 라운드 패스스루용) */
	openaiResponseItems?: OpenAIResponseOutputItem[];
}

export interface ILLMProvider {
	readonly providerId: string;

	/** 연결 테스트 및 사용 가능한 모델 목록 반환 */
	listModels(): Promise<string[]>;

	/** 단일 응답 (non-streaming) */
	chat(messages: ChatMessage[], options: ChatOptions, onChunk?: (chunk: string) => void): Promise<ChatResponse>;

	/** 스트리밍 응답 */
	stream(
		messages: ChatMessage[],
		options: ChatOptions,
		onChunk: (chunk: string) => void,
	): Promise<{ usage?: TokenUsage; finishReason?: string; thoughtSignature?: string; reasoningContent?: string }>;

	/** 임베딩 (벡터화) */
	embed(texts: string[], options: { model: string; signal?: AbortSignal; retry?: HttpRetryOptions }): Promise<number[][]>;

	/** 리랭크 (문서 재정렬) - 전용 모델(API) 지원 시 선택적 구현 */
	rerank?(
		query: string,
		documents: string[],
		options: { model: string; topN?: number; signal?: AbortSignal; retry?: HttpRetryOptions }
	): Promise<{ index: number; score: number }[]>;
}

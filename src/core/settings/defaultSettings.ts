import type { LuminaSettings } from './settings.types';
import { createDefaultProject } from '../../shared/types/project.types';

export const DEFAULT_AUTOCOMPLETE_PROMPT =
	'You are an inline autocomplete AI for a markdown editor. Continue directly from the cursor with only a single short sentence or phrase. Do not repeat existing lines, and do not output explanations, markdown blocks, or surrounding quotes.';
export const DEFAULT_AUTOCOMPLETE_CONTEXT_LENGTH = 1000;
export const DEFAULT_AUTOCOMPLETE_WAIT_TIME_MS = 700;

export const DEFAULT_SETTINGS: LuminaSettings = {
	// ── Section 1: Connections & Models ──────────────────────────────────────
	connections: {
		language: 'en', // This will be dynamically set in loadSettings() on first run
		providers: [],
		favoriteModels: [],
		ragEnabled: true,
		embedding: {
			mode: 'auto',      // 기본값: 내장 transformers.js 모델 사용
			providerId: '',
			modelId: '',
		},
		localEmbeddingDevice: 'auto',
		quickActionProviderId: '',
		quickActionModelId: '',
		taskProviderId: '',
		taskModelId: '',
		rerankerProviderId: '',
		rerankerModelId: '',
	},

	// ── Section 2: Chat & Prompt ─────────────────────────────────────────────
	chat: {
		systemPrompts: [
			{
				id: 'default',
				name: 'Default',
				content: 'You are a helpful assistant integrated into Obsidian.\nDo not use conversational filler or introductory phrases. Go straight to the point.',
			},
		],
		autoSaveHistory: true,
		historyPath: 'chatHistory',
		historyFolderFormat: '{{YYYY}}/{{MM}}',
		sendKey: 'enter',
		inlineTrigger: '/ai',
		enableSelectionMiniIcon: true,
		enableAutocomplete: false,
		autocompletePrompt: DEFAULT_AUTOCOMPLETE_PROMPT,
		autocompleteContextLength: DEFAULT_AUTOCOMPLETE_CONTEXT_LENGTH,
		autocompleteWaitTimeMs: DEFAULT_AUTOCOMPLETE_WAIT_TIME_MS,
		quickActions: [
			{ id: 'qa-summarize', name: '요약하기', prompt: '다음 텍스트를 핵심만 요약해줘:\n\n', actionType: 'append' },
			{ id: 'qa-translate', name: '한국어로 번역', prompt: '다음 텍스트를 자연스러운 한국어로 번역해줘:\n\n', actionType: 'replace' },
			{ id: 'qa-explain', name: '설명하기', prompt: '다음 텍스트에 대해 자세히 설명해줘:\n\n', actionType: 'chat' }
		],

		// Advanced
		memoryMethod: 'auto_summary',
		contextWindowTurns: 10,
		maxContextTokens: 8000,
		temperature: 0.7,
		maxOutputTokens: 8192,
		streaming: true,
		responseLanguage: 'auto',
		agentEnabled: true,
		agentExecutionMode: 'read',
		agentMaxSteps: 15,
		// 기본 타임아웃 활성화: LLM/네트워크가 응답하지 않을 때 무한 대기 방지
		ttftTimeoutMs: 60000,
		interTokenTimeoutMs: 30000,
		enablePromptCaching: true,
		geminiExplicitCaching: false,
		reasoningEffort: 'auto',
		reasoningBudgetTokens: 0,
	},

	// ── Section 3: RAG & Context ─────────────────────────────────────────────
	rag: {
		includeActiveNote: false,  // 채팅 입력 영역 토글로 이동 → 설정 디폴트는 false

		// Advanced
		parentChunkSize: 2000,
		parentChunkOverlap: 200,
		childChunkSize: 200,
		childChunkOverlap: 40,
		// 캐시 디스크 저장 주기: 몇 번째 체크포인트마다 저장할지 (1 = 매 체크포인트)
		cachePersistCheckpointInterval: 1,
		topK: 5,
		minSimilarity: 0.0,
		relatedNotesMinSimilarity: 0.0, // 0 = 자동
		duplicateThreshold: 0.0, // 0 = 자동
		syncMode: 'watch',
		maxFileSizeMB: 50,
		excludeCodeBlocks: false,
		excludeImages: false,
		excludeComments: false,
		excludeContentPatterns: [],
		hybridAlpha: 0.5,
		enableLinkExpansion: true,
		enableQueryOptimization: false,
		enableCragFallback: false,
	},

	// ── Section 4: Misc & Extensions ─────────────────────────────────────────
	misc: {
		contextMenuEnabled: true,
		showRibbonIcon: true,
		showGraphRibbonIcon: false,
		showBatchRibbonIcon: false,

		// Advanced
		autoFrontmatter: false,
		autoFrontmatterStrictTags: false,

		debugMode: false,
		hasMigratedChatHistory: false,
		hasMigratedWebgpuAuto: false,
	},

	// ── Section 5: MCP (Model Context Protocol) ──────────────────────────────
	mcp: {
		servers: [],
		serverEnabled: false,
		serverPort: 3000,
		serverAuthToken: '',
		serverMaxReadChars: 20000,
		serverSearchSnippetLength: 300,
		serverSearchMaxResults: 10,
		serverMaxAppendChars: 10000,
		clientToolsEnabled: true,
		serverEnableShellCommands: false,
		agentRespectRagExclusions: true,
		syncCliMcp: false,
	},

	// ── Section 6: Web Search ────────────────────────────────────────────────
	webSearch: {
		enabled: false,
		providers: [
			{ type: 'tavily', apiKey: '' },
			{ type: 'brave', apiKey: '' },
			{ type: 'perplexity', apiKey: '' },
			{ type: 'exa', apiKey: '' },
			{ type: 'serper', apiKey: '' },
			{ type: 'searxng', baseUrl: 'http://localhost:8080' },
			{ type: 'serpapi', apiKey: '' },
			{ type: 'google', apiKey: '', googleSearchEngineId: '' },
		],
		activeProviderId: 'tavily',
		maxResults: 5,
		maxContentLength: 3000,
	},
	// ── Section 7: Canvas 시각화 ───────────────────────────────────────────────
	canvas: {
		depth: 1,
		layout: 'radial',
		bidirectional: true,
		includeAttachments: false,
		maxNodes: 200,
		folderDepth: 0,
		outputPath: 'canvasVisualize',
		showFolderGroups: false,
	},

	// ── Section 8: Projects ───────────────────────────────────────────────
	projects: {
		list: [createDefaultProject()],
		activeProjectId: 'default',
	},
};

/**
 * migrations.ts
 *
 * 설정 마이그레이션 유틸리티.
 * main.ts에서 분리되어 LuminaPlugin의 오케스트레이션 부담을 줄입니다.
 *
 * - migrateQuickActions: 기존 하드코딩된 퀵액션 이름을 다국어 키로 마이그레이션
 * - migrateExcludedPaths: chatHistory, configDir을 제외 경로에 자동 추가
 */

import { t } from '../../shared/locales/helpers';
import type LuminaPlugin from '../../main';
import { createDefaultProject } from '../../shared/types/project.types';
import type { WebSearchProviderConfig, WebSearchProviderType } from '../../shared/types/settings.types';
import { isWebSearchProviderConfigured } from '../../shared/utils/webSearchConfig';

/** 마이그레이션 대상인 구버전 chat 설정 타입 */
interface LegacyChatSettings {
	useTokenLimit?: boolean;
	contextWindowTurns?: number;
	memoryMethod?: string;
}

const KNOWN_SUMMARIZE_NAMES = [
	'요약하기', 'Summarize', 'Resumir', 'Résumer', 'Riassumi',
	'要約する', 'Zusammenfassen', 'Резюмировать', '總結', '总结',
];

const KNOWN_TRANSLATE_NAMES = [
	'영어로 번역', '한국어로 번역',
	'Translate to English', 'Traducir al Inglés', 'Traducir al Español', 'Traducir al español',
	'Traduire en Anglais', 'Traduire en Français', 'Traduire en français', 'Traduci in Inglese', 'Traduci in Italiano',
	'英語に翻訳', '日本語に翻訳',
	'Ins Englische übersetzen', 'Ins Deutsche übersetzen',
	'Перевести на Английский', 'Перевести на Русский',
	'翻譯為英文', '翻譯為繁體中文', '翻译为英文', '翻译为中文',
	'Traduzir para Inglês', 'Traduzir para o Português',
];

const KNOWN_EXPLAIN_NAMES = [
	'설명하기', 'Explain', 'Explicar', 'Expliquer', 'Spiega',
	'説明する', 'Erklären', 'Объяснить', '解釋', '解释',
];

const matchNameCaseInsensitive = (name: string, list: string[]): boolean => {
	return list.some(item => item.toLowerCase() === name.toLowerCase());
};

/**
 * 퀵 액션의 이름/프롬프트를 다국어 키로 마이그레이션합니다.
 * 변경 사항이 있으면 자동으로 퀵액션을 재등록합니다.
 * @returns 변경 사항이 있으면 true
 */
export function migrateQuickActions(plugin: LuminaPlugin): boolean {
	const actions = plugin.settings.chat.quickActions;
	if (!actions) return false;
	let changed = false;

	for (const action of actions) {
		if (action.id === 'qa-summarize' && matchNameCaseInsensitive(action.name, KNOWN_SUMMARIZE_NAMES)) {
			action.name = t('settings.chat.quickActions.defaults.summarize.name');
			action.prompt = t('settings.chat.quickActions.defaults.summarize.prompt');
			changed = true;
		} else if (action.id === 'qa-translate' && matchNameCaseInsensitive(action.name, KNOWN_TRANSLATE_NAMES)) {
			action.name = t('settings.chat.quickActions.defaults.translate.name');
			action.prompt = t('settings.chat.quickActions.defaults.translate.prompt');
			changed = true;
		} else if (action.id === 'qa-explain' && matchNameCaseInsensitive(action.name, KNOWN_EXPLAIN_NAMES)) {
			action.name = t('settings.chat.quickActions.defaults.explain.name');
			action.prompt = t('settings.chat.quickActions.defaults.explain.prompt');
			changed = true;
		}
	}

	if (changed) {
		plugin.commandManager.registerQuickActions();
	}
	return changed;
}

/**
 * 제외 경로 마이그레이션을 수행합니다.
 * - chatHistory 폴더를 제외 경로에 추가 (hasMigratedChatHistory 플래그로 1회만)
 * - .obsidian configDir을 제외 경로에 추가
 * - 이전 방식(.obsidian) 제외 경로를 새 configDir로 갱신
 * @returns 변경 사항이 있으면 true
 */
export function migrateExcludedPaths(plugin: LuminaPlugin): boolean {
	let changed = false;

	const configDir = plugin.app.vault.configDir;
	const oldConfigDir = '.' + 'obsidian';

	for (const p of plugin.settings.projects.list) {
		if (!plugin.settings.misc.hasMigratedChatHistory) {
			if (!p.ragExcludedPaths.includes('chatHistory')) {
				p.ragExcludedPaths.push('chatHistory');
				changed = true;
			}
		}

		if (configDir && !p.ragExcludedPaths.includes(configDir)) {
			p.ragExcludedPaths.push(configDir);
			changed = true;
		}

		if (configDir !== oldConfigDir && p.ragExcludedPaths.includes(oldConfigDir)) {
			p.ragExcludedPaths = p.ragExcludedPaths.filter(path => path !== oldConfigDir);
			changed = true;
		}

		if (!p.ragExcludedPaths.includes('backups')) {
			p.ragExcludedPaths.push('backups');
			changed = true;
		}
	}

	if (!plugin.settings.misc.hasMigratedChatHistory) {
		plugin.settings.misc.hasMigratedChatHistory = true;
		changed = true;
	}

	return changed;
}

/**
 * RAG minSimilarity 기본값을 0.65에서 0.0으로 마이그레이션.
 * IBM Granite 모델의 코사인 유사도 분포가 0.5~0.6대에 집중되어 있어 0.65는 지나치게 높음.
 */
export function migrateMinSimilarity(plugin: LuminaPlugin): boolean {
	if (plugin.settings.rag.minSimilarity === 0.65) {
		plugin.settings.rag.minSimilarity = 0.0;
		return true;
	}
	return false;
}

/**
 * useTokenLimit 옵션을 memoryMethod로 마이그레이션하고 구버전 필드를 정리합니다.
 */
export function migrateMemoryMethod(plugin: LuminaPlugin): boolean {
	const legacyChat = plugin.settings.chat as LegacyChatSettings;
	let changed = false;

	if (plugin.settings.chat.memoryMethod === undefined) {
		if (legacyChat.useTokenLimit) {
			plugin.settings.chat.memoryMethod = 'tokens';
		} else {
			plugin.settings.chat.memoryMethod = 'auto_summary';
		}
		changed = true;
	}

	if ('useTokenLimit' in legacyChat) {
		delete legacyChat.useTokenLimit;
		changed = true;
	}

	return changed;
}

/**
 * contextWindowTurns가 새로운 최소값(5)보다 작을 경우 기본값(10)으로 마이그레이션.
 */
export function migrateContextWindowTurns(plugin: LuminaPlugin): boolean {
	if (plugin.settings.chat.contextWindowTurns < 5) {
		plugin.settings.chat.contextWindowTurns = 10;
		return true;
	}
	return false;
}

const DEFAULT_WEB_SEARCH_PROVIDERS: WebSearchProviderConfig[] = [
	{ type: 'tavily', apiKey: '' },
	{ type: 'brave', apiKey: '' },
	{ type: 'perplexity', apiKey: '' },
	{ type: 'exa', apiKey: '' },
	{ type: 'serper', apiKey: '' },
	{ type: 'searxng', baseUrl: 'http://localhost:8080' },
	{ type: 'serpapi', apiKey: '' },
];

const SUPPORTED_WEB_SEARCH_TYPES: ReadonlySet<string> = new Set(
	DEFAULT_WEB_SEARCH_PROVIDERS.map((p) => p.type),
);

/**
 * Web Search 마이그레이션.
 * 기존 사용자 설정에 webSearch 속성이 없으면 기본값을 주입하고,
 * 종료된 레거시 프로바이더('google')를 제거·자동 전환하며 누락된 프로바이더를 보충합니다.
 */
export function migrateWebSearch(plugin: LuminaPlugin): boolean {
	if (!plugin.settings.webSearch) {
		plugin.settings.webSearch = {
			enabled: false,
			providers: DEFAULT_WEB_SEARCH_PROVIDERS.map((p) => ({ ...p })),
			activeProviderId: 'tavily',
			maxResults: 5,
			maxContentLength: 3000,
		};
		return true;
	}

	let modified = false;
	if (!Array.isArray(plugin.settings.webSearch.providers)) {
		plugin.settings.webSearch.providers = DEFAULT_WEB_SEARCH_PROVIDERS.map((p) => ({ ...p }));
		modified = true;
	} else {
		const filtered = plugin.settings.webSearch.providers.filter(
			(p) => (p as { type?: string }).type !== 'google',
		);
		if (filtered.length !== plugin.settings.webSearch.providers.length) {
			plugin.settings.webSearch.providers = filtered;
			modified = true;
		}
		for (const defaultProvider of DEFAULT_WEB_SEARCH_PROVIDERS) {
			const exists = plugin.settings.webSearch.providers.some((p) => p.type === defaultProvider.type);
			if (!exists) {
				plugin.settings.webSearch.providers.push({ ...defaultProvider });
				modified = true;
			}
		}
	}

	// 종료된 Google Custom Search 또는 미지원 activeProviderId를 사용 가능한 프로바이더로 자동 전환
	// (기본값 localhost URL이 채워지는 searxng는 의도치 않은 자동 전환을 막기 위해 API 키 기반 프로바이더 우선)
	const currentActiveId = plugin.settings.webSearch.activeProviderId as string;
	if (!SUPPORTED_WEB_SEARCH_TYPES.has(currentActiveId)) {
		const configuredFallback = plugin.settings.webSearch.providers.find(
			(p) => p.type !== 'searxng' && SUPPORTED_WEB_SEARCH_TYPES.has(p.type) && isWebSearchProviderConfigured(p),
		);
		plugin.settings.webSearch.activeProviderId = (configuredFallback?.type ?? 'tavily') as WebSearchProviderType;
		modified = true;
	}

	return modified;
}

/**
 * Canvas 설정 마이그레이션.
 * 기존 사용자 설정에 canvas 속성이 없으면 기본값을 주입합니다.
 */
export function migrateCanvasSettings(plugin: LuminaPlugin): boolean {
	if (!plugin.settings.canvas) {
		plugin.settings.canvas = {
			depth: 1,
			layout: 'radial',
			bidirectional: true,
			includeAttachments: false,
			maxNodes: 200,
			folderDepth: 0,
			outputPath: 'canvasVisualize',
			showFolderGroups: false,
		};
		return true;
	}
	return false;
}

/**
 * Projects 설정 마이그레이션.
 * projects 필드가 없는 기존 사용자에게 Default 프로젝트를 초기화합니다.
 */
export function migrateProjects(plugin: LuminaPlugin): boolean {
	let needsSave = false;

	if (!plugin.settings.projects) {
		plugin.settings.projects = {
			list: [createDefaultProject()],
			activeProjectId: 'default',
		};
		needsSave = true;
	}
	// list가 비어있으면 Default 복구
	if (!plugin.settings.projects.list || plugin.settings.projects.list.length === 0) {
		plugin.settings.projects.list = [createDefaultProject()];
		plugin.settings.projects.activeProjectId = 'default';
		needsSave = true;
	}

	// ── 전역 RAG 설정을 프로젝트(Default) 단위로 이관 ──
	const legacyRag = plugin.settings.rag as unknown as Record<string, unknown>;
	if (legacyRag && (legacyRag.includedPaths !== undefined || legacyRag.excludedPaths !== undefined)) {
		const defaultProject = plugin.settings.projects.list.find(p => p.id === 'default');
		if (defaultProject) {
			if (legacyRag.includedPaths !== undefined) {
				defaultProject.ragIncludedPaths = legacyRag.includedPaths as string[];
				delete legacyRag.includedPaths;
			}
			if (legacyRag.excludedPaths !== undefined) {
				defaultProject.ragExcludedPaths = legacyRag.excludedPaths as string[];
				delete legacyRag.excludedPaths;
			}
			if (legacyRag.dataScope !== undefined) {
				delete legacyRag.dataScope;
			}
		}
		needsSave = true;
	}

	// ── 전역 디폴트 모델/프롬프트를 프로젝트 단위로 이관 ──
	const legacyConnections = plugin.settings.connections as unknown as Record<string, unknown>;
	const legacyChat = plugin.settings.chat as unknown as Record<string, unknown>;

	for (const p of plugin.settings.projects.list) {
		let projectChanged = false;
		if (p.defaultProviderId === undefined) {
			p.defaultProviderId = (legacyConnections?.defaultProviderId as string) || '';
			projectChanged = true;
		}
		if (p.defaultModelId === undefined) {
			p.defaultModelId = (legacyConnections?.defaultModelId as string) || '';
			projectChanged = true;
		}
		if (p.systemPromptId === undefined) {
			p.systemPromptId = (legacyChat?.activeSystemPromptId as string) || 'default';
			projectChanged = true;
		}
		if (projectChanged) needsSave = true;
	}

	// 구버전 전역 설정 클린업
	if (legacyConnections?.defaultProviderId !== undefined) {
		delete legacyConnections.defaultProviderId;
		needsSave = true;
	}
	if (legacyConnections?.defaultModelId !== undefined) {
		delete legacyConnections.defaultModelId;
		needsSave = true;
	}
	if (legacyChat?.activeSystemPromptId !== undefined) {
		delete legacyChat.activeSystemPromptId;
		needsSave = true;
	}

	return needsSave;
}

export function migrateGraphRibbonIcon(plugin: LuminaPlugin): boolean {
	if (plugin.settings.misc && plugin.settings.misc.showGraphRibbonIcon === undefined) {
		plugin.settings.misc.showGraphRibbonIcon = false;
		return true;
	}
	return false;
}

/** 배치 스튜디오 리본 아이콘 기본값(false) 마이그레이션 */
export function migrateBatchRibbonIcon(plugin: LuminaPlugin): boolean {
	if (plugin.settings.misc && plugin.settings.misc.showBatchRibbonIcon === undefined) {
		plugin.settings.misc.showBatchRibbonIcon = false;
		return true;
	}
	return false;
}

/** 자동 프론트매터 볼트 기존 태그 전용 모드 기본값(false) 마이그레이션 */
export function migrateAutoFrontmatterStrictTags(plugin: LuminaPlugin): boolean {
	if (plugin.settings.misc && plugin.settings.misc.autoFrontmatterStrictTags === undefined) {
		plugin.settings.misc.autoFrontmatterStrictTags = false;
		return true;
	}
	return false;
}

/** 프롬프트 캐싱 설정 기본값 마이그레이션 */
export function migratePromptCaching(plugin: LuminaPlugin): boolean {
	const chat = plugin.settings.chat as unknown as Record<string, unknown> | undefined;
	if (!chat) return false;
	let changed = false;
	if (chat.enablePromptCaching === undefined) {
		chat.enablePromptCaching = true;
		changed = true;
	}
	if (chat.geminiExplicitCaching === undefined) {
		chat.geminiExplicitCaching = false;
		changed = true;
	}
	return changed;
}

/** 추론/사고(Reasoning/Thinking) 제어 설정 기본값 마이그레이션 */
export function migrateReasoningSettings(plugin: LuminaPlugin): boolean {
	const chat = plugin.settings.chat as unknown as Record<string, unknown> | undefined;
	if (!chat) return false;
	let changed = false;
	if (chat.reasoningEffort === undefined) {
		chat.reasoningEffort = 'auto';
		changed = true;
	}
	if (chat.reasoningBudgetTokens === undefined) {
		chat.reasoningBudgetTokens = 0;
		changed = true;
	}
	return changed;
}

const LEGACY_PROVIDER_BASE_URLS: Readonly<Record<string, string>> = {
	togetherai: 'https://api.together.xyz',
	kimi: 'https://api.moonshot.ai',
	mistral: 'https://api.mistral.ai',
	vllm: 'http://localhost:8000',
	llamacpp: 'http://localhost:8080',
};

/**
 * 지원 목록에서 제거된 레거시 프로바이더(togetherai, kimi, mistral, vllm, llamacpp)를
 * 기존 URL과 자격증명을 유지한 채 'custom' 프로바이더로 자동 전환합니다.
 */
export function migrateRemovedProviders(plugin: LuminaPlugin): boolean {
	const providers = plugin.settings.connections?.providers;
	if (!Array.isArray(providers)) return false;

	let changed = false;
	for (const provider of providers) {
		const rawType = provider.type as string;
		const defaultBaseUrl = LEGACY_PROVIDER_BASE_URLS[rawType];
		if (defaultBaseUrl) {
			if (!provider.baseUrl || !provider.baseUrl.trim()) {
				provider.baseUrl = defaultBaseUrl;
			}
			provider.type = 'custom';
			changed = true;
		}
	}
	return changed;
}

/** RAG 고도화 설정(하이브리드 비중, 링크 확장, 쿼리 최적화, CRAG 폴백) 기본값 마이그레이션 */
export function migrateRagEnhancementSettings(plugin: LuminaPlugin): boolean {
	const rag = plugin.settings.rag as unknown as Record<string, unknown> | undefined;
	if (!rag) return false;
	let changed = false;
	if (rag.hybridAlpha === undefined) {
		rag.hybridAlpha = 0.5;
		changed = true;
	}
	if (rag.enableLinkExpansion === undefined) {
		rag.enableLinkExpansion = true;
		changed = true;
	}
	if (rag.enableQueryOptimization === undefined) {
		rag.enableQueryOptimization = false;
		changed = true;
	}
	if (rag.enableCragFallback === undefined) {
		rag.enableCragFallback = false;
		changed = true;
	}
	return changed;
}

/** 로컬 온디바이스 AI(임베딩/Whisper) 실행 백엔드 설정 기본값 및 1회성 auto 승격 마이그레이션 */
export function migrateLocalInferenceSettings(plugin: LuminaPlugin): boolean {
	const connections = plugin.settings.connections as unknown as Record<string, unknown> | undefined;
	if (!connections) return false;

	let changed = false;
	const current = connections.localEmbeddingDevice;
	if (current !== 'auto' && current !== 'wasm' && current !== 'webgpu') {
		connections.localEmbeddingDevice = 'auto';
		changed = true;
	}

	const misc = plugin.settings.misc as unknown as Record<string, unknown> | undefined;
	if (misc && misc.hasMigratedWebgpuAuto !== true) {
		if (connections.localEmbeddingDevice === 'wasm') {
			connections.localEmbeddingDevice = 'auto';
			changed = true;
		}
		const voiceNote = plugin.settings.voiceNote as unknown as Record<string, unknown> | undefined;
		if (voiceNote && voiceNote.localWhisperDevice === 'wasm') {
			voiceNote.localWhisperDevice = 'auto';
			changed = true;
		}
		misc.hasMigratedWebgpuAuto = true;
		changed = true;
	}

	return changed;
}

/** Deep Research 선택 설정이 존재하는 경우 유효하지 않은 enum 값을 안전한 기본값으로 보정합니다. */
export function migrateDeepResearchSettings(plugin: LuminaPlugin): boolean {
	const raw = plugin.settings.deepResearch as unknown as Record<string, unknown> | undefined;
	if (!raw || typeof raw !== 'object') return false;

	let changed = false;
	const validScopes = new Set(['vault', 'vault-web', 'web']);
	const validDepths = new Set(['quick', 'standard', 'deep']);
	const validTemplates = new Set([
		'briefing',
		'comprehensive',
		'comparison',
		'literature-review',
		'decision-memo',
		'custom',
	]);

	if (raw.defaultScope !== undefined && !validScopes.has(String(raw.defaultScope))) {
		raw.defaultScope = 'vault';
		changed = true;
	}
	if (raw.defaultDepth !== undefined && !validDepths.has(String(raw.defaultDepth))) {
		raw.defaultDepth = 'quick';
		changed = true;
	}
	if (raw.defaultTemplate !== undefined && !validTemplates.has(String(raw.defaultTemplate))) {
		raw.defaultTemplate = 'briefing';
		changed = true;
	}
	return changed;
}

/**
 * 모든 마이그레이션을 순차 실행하고 변경이 있으면 저장합니다.
 * @returns 저장이 필요하면 true
 */
export function runMigrations(plugin: LuminaPlugin): boolean {
	let needsSave = false;
	// projects 마이그레이션을 가장 먼저 수행하여 p.ragExcludedPaths 등을 보장
	if (migrateProjects(plugin)) needsSave = true;
	
	if (migrateRemovedProviders(plugin)) needsSave = true;
	if (migrateQuickActions(plugin)) needsSave = true;
	if (migrateExcludedPaths(plugin)) needsSave = true;
	if (migrateMinSimilarity(plugin)) needsSave = true;
	if (migrateMemoryMethod(plugin)) needsSave = true;
	if (migrateContextWindowTurns(plugin)) needsSave = true;
	if (migrateWebSearch(plugin)) needsSave = true;
	if (migrateCanvasSettings(plugin)) needsSave = true;
	if (migrateGraphRibbonIcon(plugin)) needsSave = true;
	if (migrateBatchRibbonIcon(plugin)) needsSave = true;
	if (migrateAutoFrontmatterStrictTags(plugin)) needsSave = true;
	if (migratePromptCaching(plugin)) needsSave = true;
	if (migrateReasoningSettings(plugin)) needsSave = true;
	if (migrateRagEnhancementSettings(plugin)) needsSave = true;
	if (migrateLocalInferenceSettings(plugin)) needsSave = true;
	if (migrateDeepResearchSettings(plugin)) needsSave = true;
	return needsSave;
}
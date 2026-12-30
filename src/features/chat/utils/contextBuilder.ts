import { Notice, type App } from 'obsidian';
import { get } from 'svelte/store';
import { t } from '../../../shared/locales/helpers';
import type { ChatRagSource, ContextAttachment, RagPipelineStep, UIChatMessage } from '../../../shared/types/chat.types';
import type LuminaPlugin from '../../../main';
import type { LLMProviderConfig } from '../../../shared/types/settings.types';
import type { ChatMessage, ToolDefinition } from '../../../shared/types/llm.types';
import type { RagChunkMeta } from '../../../shared/types/debug.types';
import { PROVIDER_LABELS, isCliProvider } from '../../../shared/types/settings.types';
import { isVisionUnsupportedModel } from '../../../shared/utils/modelUtils';
import { isLocalProvider } from '../../../core/llm-providers/index';
import { indexingState } from '../../../core/store/ragStore';
import { sessionSummary, summaryUpToMessageId } from '../../../core/store/chatStore';
import { settingsStore } from '../../../core/store/settingsStore';
import { getActiveProject } from '../../../core/store/projectStore';
import { isExcluded, isIncluded } from '../../../shared/utils/exclusions';
import { mergeExcludedPathsWithHistory } from '../../../shared/utils/historyPathUtils';
import { buildMessages, shouldUseSystemAttachment, type DedupedAttachmentFallback } from '../promptBuilder';
import { ChatAttachmentHandler, IMAGE_EXTENSIONS } from './ChatAttachmentHandler';
import { resolveTurnAttachments, clearTurnAttachmentSnapshotCache } from './turnAttachmentSnapshot';

export { clearTurnAttachmentSnapshotCache };
import { resolveRagSearchFlag, performRagSearch } from './ragSearchHelper';
import { collectMcpTools, injectToolPrompts } from './mcpToolHelper';
import { partitionDeferredTools } from './deferredToolManager';
import { injectMultimodalImages } from './multimodalHelper';
import { collectWebSearchTool } from './webSearchToolHelper';
import { debugLogger } from '../../../shared/debugLogger';
import { injectBlockIntoSystemMessages } from '../../../shared/utils/systemPromptUtils';
import {
	AGENT_SKILLS_SERVER_ID,
	getAgentSkillToolDefinitions,
} from '../../../core/skills/skillTool';
import {
	buildAvailableSkillsPrompt,
	buildExplicitSkillsPrompt,
	injectSkillsIntoSystemMessages,
} from '../../../core/skills/skillPromptBuilder';
import type { SkillDocument } from '../../../shared/types/skill.types';
import {
	LONG_TERM_MEMORY_SERVER_ID,
	getLongTermMemoryReadToolDefinitions,
	getLongTermMemoryToolDefinitions,
} from '../../../core/memory/memoryTool';
import {
	buildLongTermMemoryPrompt,
	injectMemoryIntoSystemMessages,
} from '../../../core/memory/memoryPromptBuilder';

/**
 * 텍스트 기반 Tool Calling 사용 여부 결정.
 * 로컬 프로바이더는 기본적으로 텍스트 방식이며, useNativeTools 옵션을 켠 경우에만 네이티브 방식을 사용한다.
 * CLI 에이전트는 항상 false, reasoner/r1 모델은 항상 텍스트 방식.
 */
export function resolveUseTextTools(providerConfig: LLMProviderConfig, resolvedModelId: string): boolean {
	const type = providerConfig.type ?? 'custom';
	if (isCliProvider(type)) return false;
	const useLocal = isLocalProvider(type, providerConfig.baseUrl);
	const modelName = resolvedModelId.toLowerCase();
	const isReasoningModel = modelName.includes('reasoner') || modelName.includes('r1');
	return (useLocal && !providerConfig.useNativeTools) || isReasoningModel;
}

export interface ResolvedContext {
	llmMessages: ChatMessage[];
	ragChunksForLog: RagChunkMeta[] | undefined;
	useTextTools: boolean;
	mcpTools: ToolDefinition[];
	toolServerMap: Record<string, string>;
	/** 지연 로딩으로 분리된 도구 스키마 맵 (활성 시에만 포함) */
	deferredToolsMap?: Record<string, ToolDefinition>;
	attachments?: ContextAttachment[];
	/** 과거 턴과 중복 제외된 현재 턴 첨부 폴백 목록 (후속 프루닝 탈락 복구용) */
	dedupedCurrentAttachmentFallbacks?: DedupedAttachmentFallback[];
}

/** 소량 태그 첨부는 정확도 유지를 위해 직접 읽기로 처리하는 파일 수 임계치 */
const TAG_DIRECT_READ_MAX_FILES = 5;
/** 소량 태그 첨부를 직접 읽기로 처리하는 총 크기(bytes) 임계치 */
const TAG_DIRECT_READ_MAX_BYTES = 20_000;

/** 활성 프로젝트 포함/제외 규칙과 채팅 히스토리 폴더 기준으로 볼트 경로 허용 여부를 판정합니다. */
function isVaultPathAllowedForActiveProject(
	filePath: string,
	chatHistoryPath?: string,
): boolean {
	const project = getActiveProject();
	const excludedPaths = mergeExcludedPathsWithHistory(
		project?.ragExcludedPaths ?? [],
		chatHistoryPath ?? get(settingsStore)?.chat?.historyPath,
	);
	return (
		isIncluded(filePath, project?.ragIncludedPaths ?? []) &&
		!isExcluded(filePath, excludedPaths)
	);
}

/** RAG 인덱싱된 폴더 및 대량 태그 첨부를 RAG 필터로 위임하고 직접 읽기 목록을 분리합니다. */
function partitionRagDelegatedAttachments(
	plugin: LuminaPlugin,
	updatedAttachments: ContextAttachment[],
	isRagReady: boolean,
): {
	uniqueRagFilterPaths: string[];
	attachmentsForDirectRead: ContextAttachment[];
} {
	const ragFilterPaths: string[] = [];
	const ragFilterFolderSet = new Set<string>();
	const delegatedTagNames = new Set<string>();
	if (isRagReady && plugin.indexer) {
		const indexedChunks = plugin.indexer.indexedParentChunks;
		let indexedPathSet: Set<string> | null = null;
		for (const att of updatedAttachments) {
			if (
				att.type === 'folder' &&
				indexedChunks.some(c => c.path === att.path || c.path.startsWith(att.path + '/'))
			) {
				ragFilterFolderSet.add(att.path);
				ragFilterPaths.push(att.path);
			} else if (att.type === 'tag') {
				const matchedFiles = ChatAttachmentHandler.collectTagMatchedFiles(plugin.app, att.name, plugin);
				const totalBytes = matchedFiles.reduce((sum, f) => sum + (f.stat?.size ?? 0), 0);
				const isSmallTag =
					matchedFiles.length <= TAG_DIRECT_READ_MAX_FILES &&
					totalBytes <= TAG_DIRECT_READ_MAX_BYTES;
				if (!isSmallTag) {
					if (!indexedPathSet) {
						indexedPathSet = new Set(indexedChunks.map(c => c.path));
					}
					const indexedTagPaths = matchedFiles
						.map(f => f.path)
						.filter(p => indexedPathSet?.has(p));
					if (indexedTagPaths.length > 0) {
						ragFilterPaths.push(...indexedTagPaths);
						delegatedTagNames.add(att.name);
					}
				}
			}
		}
	}
	const uniqueRagFilterPaths = Array.from(new Set(ragFilterPaths));
	const attachmentsForDirectRead = updatedAttachments.filter(
		att =>
			!(att.type === 'folder' && ragFilterFolderSet.has(att.path)) &&
			!(att.type === 'tag' && delegatedTagNames.has(att.name)),
	);
	return { uniqueRagFilterPaths, attachmentsForDirectRead };
}

/** 턴에 주입할 MCP/웹검색/스킬/장기메모리 도구와 프롬프트 블록을 수집합니다. */
async function collectTurnToolsAndBlocks(params: {
	plugin: LuminaPlugin;
	chatSettings: LuminaPlugin['settings']['chat'];
	isCli: boolean;
	explicitSkillNames?: string[];
}): Promise<{
	mcpTools: ToolDefinition[];
	toolServerMap: Record<string, string>;
	deferredToolsMap: Record<string, ToolDefinition>;
	deferredCatalogBlock: string;
	availableSkillsBlock: string;
	explicitSkillsBlock: string;
	memoryBlock: string;
}> {
	const { plugin, chatSettings, isCli, explicitSkillNames } = params;
	const { mcp } = plugin.settings;
	const collected = collectMcpTools({
		agentEnabled: chatSettings.agentEnabled,
		clientToolsEnabled: mcp.clientToolsEnabled,
		mcpManager: plugin.mcpManager ?? null,
		agentExecutionMode: chatSettings.agentExecutionMode,
	});
	// CLI 에이전트를 제외하고 도구가 임계치를 초과하면 코어 + 메타 도구 2종만 상시 노출
	const partitioned = !isCli
		? partitionDeferredTools(collected.mcpTools, collected.toolServerMap)
		: {
			activeTools: collected.mcpTools,
			deferredToolsMap: {},
			catalogBlock: '',
			toolServerMap: collected.toolServerMap,
		};
	const mcpTools = partitioned.activeTools;
	const toolServerMap = partitioned.toolServerMap;
	const deferredToolsMap = partitioned.deferredToolsMap;
	const deferredCatalogBlock = partitioned.catalogBlock;

	const webSearchTool = !isCli
		? collectWebSearchTool({
				webSearch: plugin.settings.webSearch,
			})
		: null;

	if (webSearchTool) {
		mcpTools.push(webSearchTool);
		toolServerMap[webSearchTool.name] = '__web_search__';
	}

	// Agent Skills 연동 (Opt-in: 활성화되고 CLI 에이전트가 아닐 때만 동작)
	let availableSkillsBlock = '';
	let explicitSkillsBlock = '';
	if (!isCli && plugin.settings.skills?.enabled) {
		const skillManager = await plugin.ensureSkillManager();
		if (skillManager) {
			const explicitDocs: SkillDocument[] = [];
			if (explicitSkillNames && explicitSkillNames.length > 0) {
				const seenExplicit = new Set<string>();
				for (const rawSkillName of explicitSkillNames) {
					const trimmedName = rawSkillName.trim();
					if (!trimmedName || seenExplicit.has(trimmedName)) continue;
					seenExplicit.add(trimmedName);
					const doc = await skillManager.loadSkill(trimmedName);
					if (doc) {
						explicitDocs.push(doc);
					}
				}
			}

			if (chatSettings.agentEnabled) {
				const activeSkills = await skillManager.getActiveSkills();
				if (activeSkills.length > 0) {
					for (const skillTool of getAgentSkillToolDefinitions()) {
						mcpTools.push(skillTool);
						toolServerMap[skillTool.name] = AGENT_SKILLS_SERVER_ID;
					}
					availableSkillsBlock = buildAvailableSkillsPrompt(activeSkills);
				}
			}

			// 일회성 /skill 본문은 정적 시스템 캐시 보호를 위해 현재 user 메시지로 분리 주입
			explicitSkillsBlock = buildExplicitSkillsPrompt(explicitDocs);
		}
	}

	// 크로스세션 장기메모리 연동 (Opt-in: 활성화 시 동작; CLI 에이전트는 읽기 전용 주입)
	let memoryBlock = '';
	if (plugin.settings.memory?.enabled) {
		const memoryManager = await plugin.ensureMemoryManager?.();
		if (memoryManager) {
			const activeProject = getActiveProject();
			const snapshot = await memoryManager.getSnapshot(
				activeProject?.id,
				activeProject?.name,
			);
			const canWrite = !isCli && Boolean(chatSettings.agentEnabled);
			const canSearch = !isCli && Boolean(chatSettings.agentEnabled);
			if (canSearch) {
				for (const memoryReadTool of getLongTermMemoryReadToolDefinitions()) {
					mcpTools.push(memoryReadTool);
					toolServerMap[memoryReadTool.name] = LONG_TERM_MEMORY_SERVER_ID;
				}
			}
			if (canWrite) {
				for (const memoryTool of getLongTermMemoryToolDefinitions()) {
					mcpTools.push(memoryTool);
					toolServerMap[memoryTool.name] = LONG_TERM_MEMORY_SERVER_ID;
				}
			}
			memoryBlock = buildLongTermMemoryPrompt(snapshot, { canWrite, canSearch });
		}
	}

	// 프롬프트 캐시 적중률 유지를 위해 전체 도구 목록 이름순 정렬
	if (mcpTools.length > 1) {
		mcpTools.sort((a, b) => a.name.localeCompare(b.name));
	}

	return {
		mcpTools,
		toolServerMap,
		deferredToolsMap,
		deferredCatalogBlock,
		availableSkillsBlock,
		explicitSkillsBlock,
		memoryBlock,
	};
}

/** 다중 모델 또는 단일 모델에서 턴당 1회 공유하는 첨부/RAG 컨텍스트 결과 */
export interface SharedTurnContext {
	attachmentContext: string;
	/** 현재 턴 첨부 컨텍스트 (마지막 user 메시지 인라인 주입용) */
	currentTurnAttachmentContext?: string;
	/** 과거 user 턴 ID별 첨부 컨텍스트 스냅샷 (해당 user 메시지 인라인 주입용) */
	historyTurnAttachmentContexts?: Record<string, string>;
	/** 과거 턴과 중복 제외된 현재 턴 첨부 폴백 목록 (윈도우/프루닝 탈락 복구용) */
	dedupedCurrentAttachmentFallbacks?: DedupedAttachmentFallback[];
	multimodalImages: string[];
	failedAttachments: string[];
	ragContext: string | undefined;
	ragChunksForLog: RagChunkMeta[] | undefined;
	activeFilePath: string | undefined;
	activeFileTitle: string | undefined;
	attachments: ContextAttachment[];
	ragSkipReason: string | null;
	historyTurnsUsed: number;
	summaryApplied: boolean;
	historyAttachmentsRestored: number;
}

/** 공유 턴 컨텍스트 생성 입력 파라미터 */
export interface SharedTurnContextParams {
	plugin: LuminaPlugin;
	userText: string;
	updatedAttachments: ContextAttachment[];
	history: UIChatMessage[];
	ragSettings: LuminaPlugin['settings']['rag'];
	ragEnabled: boolean;
	useRagContext: boolean | undefined;
	assistantId?: string;
	onRagStepChange?: (step: RagPipelineStep) => void;
	onRagSourcesFound?: (sources: ChatRagSource[]) => void;
	signal?: AbortSignal;
	/** 명시적으로 지정할 경우 chatStore의 summaryUpToMessageId 대신 사용 */
	summaryUpToMessageId?: string;
	/** 턴 첨부 스냅샷 캐시 키 (미지정 시 getChatCacheSessionKey() 사용) */
	cacheSessionKey?: string;
	/** 현재 턴 user 메시지 ID (Turn 1 선캐싱용) */
	currentUserMessageId?: string;
	/** 메모리 윈도우 사전 제한 설정 (turns 모드에서 윈도우 밖 과거 턴 첨부가 현재 첨부를 중복 제외하지 않도록 방지) */
	chatMemoryWindow?: {
		memoryMethod: LuminaPlugin['settings']['chat']['memoryMethod'];
		contextWindowTurns: number;
	};
}

/**
 * includeActiveNote가 활성화된 경우 attachments에 active_note를 추가한다.
 * 이미 포함된 경우 중복 추가하지 않는다.
 */
export async function resolveAttachmentsWithActiveNote(
	app: App,
	attachments: ContextAttachment[],
	includeActiveNote: boolean,
	chatHistoryPath?: string,
): Promise<ContextAttachment[]> {
	if (!includeActiveNote) return [...attachments];

	const activeFile = app.workspace.getActiveFile();
	if (!activeFile) return [...attachments];

	if (!isVaultPathAllowedForActiveProject(activeFile.path, chatHistoryPath)) {
		return [...attachments];
	}

	const alreadyIncluded = attachments.some(
		att => att.type === 'active_note' || (att.type === 'file' && att.path === activeFile.path),
	);
	if (alreadyIncluded) return [...attachments];

	return [
		...attachments,
		{
			type: 'active_note',
			path: activeFile.path,
			name: t('settings.chat.context.activeNote', { name: activeFile.basename }),
		},
	];
}

/**
 * 턴당 1회 실행되는 첨부파일·과거 첨부·RAG 검색·활성 파일 메타데이터를 준비합니다.
 * 단일 채팅과 Split 비교 채팅에서 공통으로 사용합니다.
 */
export async function prepareSharedTurnContext(
	params: SharedTurnContextParams,
): Promise<SharedTurnContext> {
	const {
		plugin,
		userText,
		updatedAttachments,
		history,
		ragSettings,
		ragEnabled,
		useRagContext,
		assistantId,
		onRagStepChange,
		onRagSourcesFound,
		signal,
	} = params;

	// RAG 벡터 검색
	const shouldSearchRag = resolveRagSearchFlag({
		ragEnabled,
		useRagContext,
	});
	const isRagReady = shouldSearchRag && !!plugin.indexer && get(indexingState).status === 'ready';

	// RAG 인덱서에 실제로 청크가 존재하는 폴더 및 대량 태그 노트를 RAG 검색으로 위임하고, 소량/미인덱싱 항목은 직접 읽기로 처리
	const { uniqueRagFilterPaths, attachmentsForDirectRead } = partitionRagDelegatedAttachments(
		plugin,
		updatedAttachments,
		isRagReady,
	);

	// 최근 대화 턴(요약 이후 최대 3턴)의 텍스트 기반 첨부파일 컨텍스트를 턴별 스냅샷으로 수집/캐시해 프리픽스 안정성 확보
	const {
		effectiveHistory,
		currentSummaryUpToId,
		attachmentContext,
		currentTurnAttachmentContext,
		historyTurnAttachmentContexts,
		dedupedCurrentAttachmentFallbacks,
		multimodalImages,
		failedAttachments,
		historyTextAttachments,
	} = await resolveTurnAttachments({
		plugin,
		history,
		attachmentsForDirectRead,
		hasExplicitSummaryUpToMessageId: 'summaryUpToMessageId' in params,
		summaryUpToMessageId: params.summaryUpToMessageId,
		cacheSessionKey: params.cacheSessionKey,
		currentUserMessageId: params.currentUserMessageId,
		chatMemoryWindow: params.chatMemoryWindow,
	});

	let ragContext: string | undefined;
	let ragChunksForLog: RagChunkMeta[] | undefined;

	const failedSet = new Set(failedAttachments ?? []);
	const attachedVaultPaths = [
		...updatedAttachments.filter(a => !failedSet.has(a.name)),
		...historyTextAttachments,
	]
		.filter(a => {
			if (a.type !== 'file' && a.type !== 'active_note') return false;
			if (!a.path) return false;
			const ext = a.path.split('.').pop()?.toLowerCase() ?? '';
			return !IMAGE_EXTENSIONS.has(ext);
		})
		.map(a => a.path);

	if (isRagReady && plugin.indexer && (userText.trim().length > 0 || uniqueRagFilterPaths.length > 0)) {
		const recentHistoryForRag = effectiveHistory
			.filter(
				(m): m is UIChatMessage & { role: 'user' | 'assistant' } =>
					(m.role === 'user' || m.role === 'assistant') &&
					!m.isContextSummary &&
					m.content.trim().length > 0,
			)
			.slice(-6)
			.map(m => ({ role: m.role, content: m.content }));

		const result = await performRagSearch({
			userText,
			rag: ragSettings,
			connections: plugin.settings.connections,
			existingContext: undefined,
			assistantId,
			indexer: plugin.indexer,
			app: plugin.app,
			recentHistory: recentHistoryForRag,
			filterPaths: uniqueRagFilterPaths.length > 0 ? uniqueRagFilterPaths : undefined,
			excludePaths: attachedVaultPaths.length > 0 ? attachedVaultPaths : undefined,
			signal,
			onStepChange: onRagStepChange,
			onSourcesFound: onRagSourcesFound,
		});
		ragContext = result.ragContext;
		ragChunksForLog = result.ragChunksForLog;
	}

	const activeFile = plugin.app.workspace.getActiveFile();
	const isActiveFileAllowed =
		!!activeFile &&
		isVaultPathAllowedForActiveProject(activeFile.path, plugin.settings?.chat?.historyPath);
	const hasActiveNoteAttachment = updatedAttachments.some(a => a.type === 'active_note');
	const activeFilePath = isActiveFileAllowed && hasActiveNoteAttachment ? activeFile?.path : undefined;
	const activeFileTitle = isActiveFileAllowed && hasActiveNoteAttachment ? activeFile?.basename : undefined;

	const ragStatus = get(indexingState).status;
	const ragSkipReason = !shouldSearchRag
		? 'disabled'
		: !plugin.indexer
			? 'no_indexer'
			: ragStatus !== 'ready'
				? `indexing_${ragStatus}`
				: (userText.trim().length === 0 && uniqueRagFilterPaths.length === 0)
					? 'empty_query'
					: null;

	return {
		attachmentContext,
		currentTurnAttachmentContext,
		historyTurnAttachmentContexts,
		...(dedupedCurrentAttachmentFallbacks.length > 0 ? { dedupedCurrentAttachmentFallbacks } : {}),
		multimodalImages,
		failedAttachments: failedAttachments ?? [],
		ragContext,
		ragChunksForLog,
		activeFilePath,
		activeFileTitle,
		attachments: updatedAttachments,
		ragSkipReason,
		historyTurnsUsed: effectiveHistory.length,
		summaryApplied: Boolean(currentSummaryUpToId),
		historyAttachmentsRestored: historyTextAttachments.length,
	};
}

/**
 * 컨텍스트(첨부파일 + RAG)와 LLM 메시지를 구성한다.
 * attachmentContext 생성, RAG 검색, 프롬프트 빌드, 툴/멀티모달 주입까지 일괄 처리.
 */
export async function buildLlmContext(
	plugin: LuminaPlugin,
	userText: string,
	updatedAttachments: ContextAttachment[],
	history: UIChatMessage[],
	providerConfig: LLMProviderConfig,
	resolvedModelId: string,
	chatSettings: LuminaPlugin['settings']['chat'],
	ragSettings: LuminaPlugin['settings']['rag'],
	ragEnabled: boolean,
	useRagContext: boolean | undefined,
	assistantId: string,
	signal?: AbortSignal,
	explicitSkillNames?: string[],
	currentUserMessageId?: string,
): Promise<ResolvedContext> {
	const shared = await prepareSharedTurnContext({
		plugin,
		userText,
		updatedAttachments,
		history,
		ragSettings,
		ragEnabled,
		useRagContext,
		assistantId,
		signal,
		currentUserMessageId,
		chatMemoryWindow: {
			memoryMethod: chatSettings.memoryMethod,
			contextWindowTurns: chatSettings.contextWindowTurns,
		},
	});

	const isCli = isCliProvider(providerConfig.type ?? 'custom');
	const useTextTools = resolveUseTextTools(providerConfig, resolvedModelId);

	const {
		mcpTools,
		toolServerMap,
		deferredToolsMap,
		deferredCatalogBlock,
		availableSkillsBlock,
		explicitSkillsBlock,
		memoryBlock,
	} = await collectTurnToolsAndBlocks({
		plugin,
		chatSettings,
		isCli,
		explicitSkillNames,
	});

	const useSystemAttachment = shouldUseSystemAttachment(chatSettings, providerConfig.type);

	let llmMessages: ChatMessage[] = buildMessages(history, userText, {
		chat: chatSettings,
		...(useSystemAttachment
			? { attachmentContext: shared.attachmentContext || undefined }
			: {
				turnAttachmentContexts: shared.historyTurnAttachmentContexts,
				currentAttachmentContext: shared.currentTurnAttachmentContext || undefined,
				dedupedCurrentAttachmentFallbacks: shared.dedupedCurrentAttachmentFallbacks,
			}),
		explicitSkillsContext: !isCli && explicitSkillsBlock ? explicitSkillsBlock : undefined,
		ragContext: shared.ragContext,
		sessionSummary: get(sessionSummary),
		summaryUpToMessageId: get(summaryUpToMessageId),
		activeFilePath: shared.activeFilePath,
		activeFileTitle: shared.activeFileTitle,
		providerType: providerConfig.type,
		modelId: resolvedModelId,
	});

	// 툴 사용 지침 주입 (CLI 에이전트는 자체 네이티브/설정 도구를 사용하므로 Lumina 텍스트 툴 프롬프트 주입 생략)
	if (!isCli) {
		llmMessages = injectToolPrompts(llmMessages, mcpTools, useTextTools);
		if (deferredCatalogBlock) {
			llmMessages = injectBlockIntoSystemMessages(llmMessages, deferredCatalogBlock);
		}
		if (availableSkillsBlock) {
			llmMessages = injectSkillsIntoSystemMessages(llmMessages, availableSkillsBlock);
		}
	}
	if (memoryBlock) {
		llmMessages = injectMemoryIntoSystemMessages(llmMessages, memoryBlock);
	}

	// 멀티모달 이미지 주입
	if (shared.multimodalImages.length > 0) {
		if (isCli) {
			// 로컬 파일 경로가 있는 이미지는 llmExecutor에서 CLI 에이전트에 직접 경로로 전달되어 분석됩니다.
			// 디스크 파일 경로가 없는 순수 인라인(Base64) 이미지인 경우에만 안내 알림 표시
			const hasUnlinkedInlineImage = updatedAttachments.some(
				(a) => !a.path && a.content?.startsWith('data:image/'),
			);
			if (hasUnlinkedInlineImage) {
				new Notice(t('uiMessages.cliImageNotSupported'));
			}
		} else {
			if (isVisionUnsupportedModel(providerConfig.type, resolvedModelId)) {
				const providerLabel = PROVIDER_LABELS[providerConfig.type] || providerConfig.type;
				throw new Error(t('settings.providerErrors.visionNotSupported', { provider: providerLabel }));
			}
			llmMessages = injectMultimodalImages(llmMessages, shared.multimodalImages);
		}
	}

	debugLogger.logSystem(
		'chat-context',
		`Context built (messages=${llmMessages.length}, tools=${mcpTools.length}, ragChunks=${shared.ragChunksForLog?.length ?? 0}${shared.ragSkipReason ? `, ragSkipped=${shared.ragSkipReason}` : ''})`,
		{
			messagesCount: llmMessages.length,
			historyTurnsUsed: shared.historyTurnsUsed,
			summaryApplied: shared.summaryApplied,
			attachmentsCount: updatedAttachments.length,
			historyAttachmentsRestored: shared.historyAttachmentsRestored,
			...(shared.failedAttachments.length > 0 ? { failedAttachments: shared.failedAttachments } : {}),
			multimodalImagesCount: shared.multimodalImages.length,
			ragSearched: shared.ragSkipReason === null,
			...(shared.ragSkipReason ? { ragSkipReason: shared.ragSkipReason } : {}),
			ragChunksCount: shared.ragChunksForLog?.length ?? 0,
			mcpToolsCount: mcpTools.length,
			useTextTools,
			activeFilePath: shared.activeFilePath ?? null,
		},
	);

	return {
		llmMessages,
		ragChunksForLog: shared.ragChunksForLog,
		useTextTools,
		mcpTools,
		toolServerMap,
		...(Object.keys(deferredToolsMap).length > 0 ? { deferredToolsMap } : {}),
		attachments: updatedAttachments,
		...(!useSystemAttachment && shared.dedupedCurrentAttachmentFallbacks
			? { dedupedCurrentAttachmentFallbacks: shared.dedupedCurrentAttachmentFallbacks }
			: {}),
	};
}

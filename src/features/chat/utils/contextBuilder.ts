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
import { sessionSummary, summaryUpToMessageId, memorySessionPaused } from '../../../core/store/chatStore';
import { settingsStore } from '../../../core/store/settingsStore';
import { getActiveProject } from '../../../core/store/projectStore';
import { isExcluded, isIncluded } from '../../../shared/utils/exclusions';
import { mergeExcludedPathsWithHistory } from '../../../shared/utils/historyPathUtils';
import { buildMessages } from '../promptBuilder';
import { ChatAttachmentHandler, IMAGE_EXTENSIONS } from './ChatAttachmentHandler';
import { resolveRagSearchFlag, performRagSearch } from './ragSearchHelper';
import { collectMcpTools, injectToolPrompts } from './mcpToolHelper';
import { injectMultimodalImages } from './multimodalHelper';
import { collectWebSearchTool } from './webSearchToolHelper';
import { debugLogger } from '../../../shared/debugLogger';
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
	attachments?: ContextAttachment[];
}

/** 다중 모델 또는 단일 모델에서 턴당 1회 공유하는 첨부/RAG 컨텍스트 결과 */
export interface SharedTurnContext {
	attachmentContext: string;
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

	const project = getActiveProject();
	const excludedPaths = mergeExcludedPathsWithHistory(
		project?.ragExcludedPaths ?? [],
		chatHistoryPath ?? get(settingsStore)?.chat?.historyPath,
	);
	if (
		!isIncluded(activeFile.path, project?.ragIncludedPaths ?? []) ||
		isExcluded(activeFile.path, excludedPaths)
	) {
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

	// RAG 인덱서에 실제로 청크가 존재하는 폴더만 RAG 검색으로 위임하고, 미인덱싱 폴더는 직접 읽기로 폴백
	const ragFilterFolders: string[] = [];
	if (isRagReady && plugin.indexer) {
		const indexedChunks = plugin.indexer.indexedParentChunks;
		for (const att of updatedAttachments) {
			if (
				att.type === 'folder' &&
				indexedChunks.some(c => c.path === att.path || c.path.startsWith(att.path + '/'))
			) {
				ragFilterFolders.push(att.path);
			}
		}
	}
	const ragFilterFolderSet = new Set(ragFilterFolders);
	const attachmentsForDirectRead = updatedAttachments.filter(
		att => !(att.type === 'folder' && ragFilterFolderSet.has(att.path)),
	);

	// 최근 대화 턴(요약 이후 최대 3턴)의 텍스트 기반 첨부파일 컨텍스트를 시간순(오래된 턴 -> 최근 턴)으로 수집해 프리픽스 안정성 확보
	const currentSummaryUpToId = 'summaryUpToMessageId' in params
		? params.summaryUpToMessageId
		: get(summaryUpToMessageId);
	let effectiveHistory = history;
	if (currentSummaryUpToId) {
		const summaryIdx = history.findIndex(m => m.id === currentSummaryUpToId);
		if (summaryIdx !== -1) {
			effectiveHistory = history.slice(summaryIdx + 1);
		}
	}
	const recentUserTurns = effectiveHistory
		.filter(m => m.role === 'user' && !m.isContextSummary && m.attachments && m.attachments.length > 0)
		.slice(-3);

	// 현재 턴의 스냅샷 기반 첨부(selection, external_file)는 매 턴 내용이 달라지므로 과거 턴 구버전을 대체하도록 우선권 부여
	const currentSnapshotKeys = new Set<string>();
	for (const att of attachmentsForDirectRead) {
		if (att.type === 'selection' || att.type === 'external_file') {
			currentSnapshotKeys.add(`${att.type}:${att.path || att.name}`);
		}
	}

	const seenHistoryKeys = new Set<string>();
	const historyTextAttachments: ContextAttachment[] = [];
	for (const turn of recentUserTurns) {
		for (const att of turn.attachments ?? []) {
			if (att.type !== 'file' && att.type !== 'selection' && att.type !== 'external_file' && att.type !== 'canvas') {
				continue;
			}
			const ext = (att.path || att.name).split('.').pop()?.toLowerCase() ?? '';
			if (IMAGE_EXTENSIONS.has(ext) || att.content?.startsWith('data:image/')) {
				continue;
			}
			const key = `${att.type}:${att.path || att.name}`;
			if (currentSnapshotKeys.has(key)) {
				continue;
			}
			if (!seenHistoryKeys.has(key)) {
				seenHistoryKeys.add(key);
				historyTextAttachments.push(att);
			}
		}
	}

	const MAX_HISTORY_ATTACHMENT_CHARS = 30000;
	let trimmedHistoryAtt = '';
	let historyWasTruncated = false;
	const historyFailedSet = new Set<string>();

	if (historyTextAttachments.length > 0) {
		const {
			attachmentContext: historyAttContext,
			failedAttachments: historyFailed,
		} = await ChatAttachmentHandler.buildAttachmentContext(
			plugin.app,
			historyTextAttachments,
			plugin,
			{ skipFolders: true },
		);
		for (const f of historyFailed ?? []) {
			historyFailedSet.add(f);
		}
		if (historyAttContext.trim().length > 0) {
			historyWasTruncated = historyAttContext.length > MAX_HISTORY_ATTACHMENT_CHARS;
			trimmedHistoryAtt = historyWasTruncated
				? historyAttContext.slice(0, MAX_HISTORY_ATTACHMENT_CHARS) + '\n\n... (이전 턴 첨부 컨텍스트 일부 생략됨)'
				: historyAttContext.trim();
		}
	}

	// 과거 턴에 온전히 포함된 볼트 노트/캔버스만 앞쪽 프리픽스 유지를 위해 중복 제외 (잘림·실패·스냅샷은 현재 턴 유지)
	const currentAttachmentsToRead = attachmentsForDirectRead.filter(att => {
		if (att.type === 'selection' || att.type === 'external_file') {
			return true;
		}
		if (historyWasTruncated || historyFailedSet.has(att.name)) {
			return true;
		}
		const key = `${att.type}:${att.path || att.name}`;
		return !seenHistoryKeys.has(key);
	});

	let { attachmentContext, multimodalImages, failedAttachments } =
		await ChatAttachmentHandler.buildAttachmentContext(plugin.app, currentAttachmentsToRead, plugin, { skipFolders: false });

	if (failedAttachments && failedAttachments.length > 0) {
		new Notice(t('uiMessages.attachmentsSkipped', { files: failedAttachments.join(', ') }));
	}

	if (trimmedHistoryAtt) {
		const trimmedCurrentAtt = attachmentContext.trim();
		attachmentContext = trimmedCurrentAtt
			? `${trimmedHistoryAtt}\n\n${trimmedCurrentAtt}`
			: trimmedHistoryAtt;
	}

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

	if (isRagReady && plugin.indexer && (userText.trim().length > 0 || ragFilterFolders.length > 0)) {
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
			filterPaths: ragFilterFolders.length > 0 ? ragFilterFolders : undefined,
			excludePaths: attachedVaultPaths.length > 0 ? attachedVaultPaths : undefined,
			signal,
			onStepChange: onRagStepChange,
			onSourcesFound: onRagSourcesFound,
		});
		ragContext = result.ragContext;
		ragChunksForLog = result.ragChunksForLog;
	}

	const activeFile = plugin.app.workspace.getActiveFile();
	const project = getActiveProject();
	const activeFileExcludedPaths = mergeExcludedPathsWithHistory(
		project?.ragExcludedPaths ?? [],
		plugin.settings?.chat?.historyPath,
	);
	const isActiveFileAllowed =
		!!activeFile &&
		isIncluded(activeFile.path, project?.ragIncludedPaths ?? []) &&
		!isExcluded(activeFile.path, activeFileExcludedPaths);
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
				: (userText.trim().length === 0 && ragFilterFolders.length === 0)
					? 'empty_query'
					: null;

	return {
		attachmentContext,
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
	});

	// MCP 툴 수집
	const { mcp } = plugin.settings;
	const { mcpTools, toolServerMap } = collectMcpTools({
		agentEnabled: chatSettings.agentEnabled,
		clientToolsEnabled: mcp.clientToolsEnabled,
		mcpManager: plugin.mcpManager ?? null,
		agentExecutionMode: chatSettings.agentExecutionMode,
	});

	// 프롬프트 빌드
	const isCli = isCliProvider(providerConfig.type ?? 'custom');
	const isCliAgent = isCli;
	const useTextTools = resolveUseTextTools(providerConfig, resolvedModelId);

	const webSearchTool = !isCliAgent
		? collectWebSearchTool({
				webSearch: plugin.settings.webSearch,
			})
		: null;

	if (webSearchTool) {
		mcpTools.push(webSearchTool);
		toolServerMap[webSearchTool.name] = '__web_search__';
	}

	// Agent Skills 연동 (Opt-in: 활성화되고 CLI 에이전트가 아닐 때만 동작)
	let skillsBlock = '';
	if (!isCliAgent && plugin.settings.skills?.enabled) {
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

			let availableBlock = '';
			if (chatSettings.agentEnabled) {
				const activeSkills = await skillManager.getActiveSkills();
				if (activeSkills.length > 0) {
					for (const skillTool of getAgentSkillToolDefinitions()) {
						mcpTools.push(skillTool);
						toolServerMap[skillTool.name] = AGENT_SKILLS_SERVER_ID;
					}
					availableBlock = buildAvailableSkillsPrompt(activeSkills);
				}
			}

			const explicitBlock = buildExplicitSkillsPrompt(explicitDocs);
			skillsBlock = [availableBlock, explicitBlock].filter(Boolean).join('\n\n');
		}
	}

	// 크로스세션 장기메모리 연동 (Opt-in: 활성화되고 세션 일시정지가 아니며 CLI 에이전트가 아닐 때 동작)
	let memoryBlock = '';
	if (!isCliAgent && plugin.settings.memory?.enabled && !get(memorySessionPaused)) {
		const memoryManager = await plugin.ensureMemoryManager?.();
		if (memoryManager) {
			const activeProject = getActiveProject();
			const snapshot = await memoryManager.getSnapshot(
				activeProject?.id,
				activeProject?.name,
			);
			const canWrite = Boolean(chatSettings.agentEnabled);
			if (canWrite) {
				for (const memoryTool of getLongTermMemoryToolDefinitions()) {
					mcpTools.push(memoryTool);
					toolServerMap[memoryTool.name] = LONG_TERM_MEMORY_SERVER_ID;
				}
			}
			memoryBlock = buildLongTermMemoryPrompt(snapshot, { canWrite });
		}
	}

	// 프롬프트 캐시 적중률 유지를 위해 전체 도구 목록 이름순 정렬
	if (mcpTools.length > 1) {
		mcpTools.sort((a, b) => a.name.localeCompare(b.name));
	}

	let llmMessages: ChatMessage[] = buildMessages(history, userText, {
		chat: chatSettings,
		attachmentContext: shared.attachmentContext || undefined,
		ragContext: shared.ragContext,
		sessionSummary: get(sessionSummary),
		summaryUpToMessageId: get(summaryUpToMessageId),
		activeFilePath: shared.activeFilePath,
		activeFileTitle: shared.activeFileTitle,
		providerType: providerConfig.type,
		modelId: resolvedModelId,
	});

	// 툴 사용 지침 주입 (CLI 에이전트는 자체 네이티브/설정 도구를 사용하므로 Lumina 텍스트 툴 프롬프트 주입 생략)
	if (!isCliAgent) {
		llmMessages = injectToolPrompts(llmMessages, mcpTools, useTextTools);
		if (skillsBlock) {
			llmMessages = injectSkillsIntoSystemMessages(llmMessages, skillsBlock);
		}
		if (memoryBlock) {
			llmMessages = injectMemoryIntoSystemMessages(llmMessages, memoryBlock);
		}
	}

	// 멀티모달 이미지 주입
	if (shared.multimodalImages.length > 0) {
		if (isCliAgent) {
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
		attachments: updatedAttachments,
	};
}

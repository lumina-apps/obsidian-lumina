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
import { getChatCacheSessionKey, sessionSummary, summaryUpToMessageId } from '../../../core/store/chatStore';
import { settingsStore } from '../../../core/store/settingsStore';
import { getActiveProject } from '../../../core/store/projectStore';
import { isExcluded, isIncluded } from '../../../shared/utils/exclusions';
import { mergeExcludedPathsWithHistory } from '../../../shared/utils/historyPathUtils';
import { buildMessages, type DedupedAttachmentFallback } from '../promptBuilder';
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
	/** 과거 턴과 중복 제외된 현재 턴 첨부 폴백 목록 (후속 프루닝 탈락 복구용) */
	dedupedCurrentAttachmentFallbacks?: DedupedAttachmentFallback[];
}

/** 소량 태그 첨부는 정확도 유지를 위해 직접 읽기로 처리하는 파일 수 임계치 */
const TAG_DIRECT_READ_MAX_FILES = 5;
/** 소량 태그 첨부를 직접 읽기로 처리하는 총 크기(bytes) 임계치 */
const TAG_DIRECT_READ_MAX_BYTES = 20_000;
/** 과거 턴 첨부 스냅샷 누적 최대 글자 수 */
const MAX_HISTORY_ATTACHMENT_CHARS = 30_000;
/** 인메모리 세션별 턴 첨부 스냅샷 캐시 최대 세션 수 */
const MAX_CACHED_SESSIONS = 5;
/** 세션당 캐시할 최대 턴 스냅샷 수 */
const MAX_CACHED_TURNS_PER_SESSION = 10;
/** 캐시 엔트리당 저장 텍스트 상한 (상한 초과 여부 감지를 위해 +1 보존) */
const MAX_CACHED_SNAPSHOT_CHARS = MAX_HISTORY_ATTACHMENT_CHARS + 1;

interface TurnAttachmentSnapshot {
	keySignature: string;
	text: string;
	fileMtimes: Record<string, number>;
}

const sessionTurnAttachmentCache = new Map<string, Map<string, TurnAttachmentSnapshot>>();

/** 인메모리 턴 첨부 스냅샷 캐시를 비웁니다 (테스트 격리 및 정리용). */
export function clearTurnAttachmentSnapshotCache(): void {
	sessionTurnAttachmentCache.clear();
}

/** 세션별 턴 첨부 스냅샷 캐시 Map을 LRU 순서로 조회/생성합니다. */
function getOrCreateSessionAttachmentCache(sessionKey: string): Map<string, TurnAttachmentSnapshot> {
	const existing = sessionTurnAttachmentCache.get(sessionKey);
	if (existing) {
		// 최근 접근 세션을 뒤로 이동시켜 단순 LRU 유지
		sessionTurnAttachmentCache.delete(sessionKey);
		sessionTurnAttachmentCache.set(sessionKey, existing);
		return existing;
	}
	const created = new Map<string, TurnAttachmentSnapshot>();
	sessionTurnAttachmentCache.set(sessionKey, created);
	if (sessionTurnAttachmentCache.size > MAX_CACHED_SESSIONS) {
		const oldestKey = sessionTurnAttachmentCache.keys().next().value;
		if (oldestKey !== undefined) {
			sessionTurnAttachmentCache.delete(oldestKey);
		}
	}
	return created;
}

/** 세션 캐시에 턴 스냅샷을 길이 상한/LRU 엔트리 상한을 지켜 저장합니다. */
function setTurnSnapshot(
	sessionCache: Map<string, TurnAttachmentSnapshot>,
	turnId: string,
	snapshot: TurnAttachmentSnapshot,
): void {
	const boundedText =
		snapshot.text.length > MAX_CACHED_SNAPSHOT_CHARS
			? snapshot.text.slice(0, MAX_CACHED_SNAPSHOT_CHARS)
			: snapshot.text;
	sessionCache.delete(turnId);
	sessionCache.set(turnId, {
		keySignature: snapshot.keySignature,
		text: boundedText,
		fileMtimes: snapshot.fileMtimes,
	});
	if (sessionCache.size > MAX_CACHED_TURNS_PER_SESSION) {
		const oldestTurnId = sessionCache.keys().next().value;
		if (oldestTurnId !== undefined) {
			sessionCache.delete(oldestTurnId);
		}
	}
}

/** 히스토리 턴 스냅샷 복원/캐시 대상(비이미지 텍스트 계열 첨부)인지 판별합니다. */
function isHistoryEligibleAttachment(att: ContextAttachment): boolean {
	if (
		att.type !== 'file' &&
		att.type !== 'active_note' &&
		att.type !== 'selection' &&
		att.type !== 'external_file' &&
		att.type !== 'canvas'
	) {
		return false;
	}
	const ext = (att.path || att.name).split('.').pop()?.toLowerCase() ?? '';
	if (IMAGE_EXTENSIONS.has(ext) || att.content?.startsWith('data:image/')) {
		return false;
	}
	return true;
}

/** file과 active_note를 동일 파일 키로 정규화합니다. */
function getHistoryAttachmentKey(att: ContextAttachment): string {
	if (att.type === 'file' || att.type === 'active_note') {
		return `file:${att.path || att.name}`;
	}
	return `${att.type}:${att.path || att.name}`;
}

/** 볼트 파일 기반 첨부의 현재 mtime을 안전하게 조회합니다(테스트 partial mock 호환). */
function getVaultAttachmentMtime(app: App, att: ContextAttachment): number | undefined {
	if (att.type !== 'file' && att.type !== 'active_note' && att.type !== 'canvas') {
		return undefined;
	}
	if (!att.path) {
		return undefined;
	}
	const file = app.vault?.getAbstractFileByPath?.(att.path);
	const mtime = (file as { stat?: { mtime?: number } } | null | undefined)?.stat?.mtime;
	return typeof mtime === 'number' && Number.isFinite(mtime) ? mtime : undefined;
}

/** 첨부 목록의 현재 볼트 파일 mtime 맵을 수집합니다. */
function collectAttachmentMtimes(app: App, atts: readonly ContextAttachment[]): Record<string, number> {
	const mtimes: Record<string, number> = {};
	for (const att of atts) {
		const mtime = getVaultAttachmentMtime(app, att);
		if (mtime !== undefined) {
			mtimes[getHistoryAttachmentKey(att)] = mtime;
		}
	}
	return mtimes;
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

	// RAG 인덱서에 실제로 청크가 존재하는 폴더 및 대량 태그 노트를 RAG 검색으로 위임하고, 소량/미인덱싱 항목은 직접 읽기로 처리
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

	// 최근 대화 턴(요약 이후 최대 3턴)의 텍스트 기반 첨부파일 컨텍스트를 턴별 스냅샷으로 수집/캐시해 프리픽스 안정성 확보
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
	if (
		params.chatMemoryWindow?.memoryMethod === 'turns' &&
		params.chatMemoryWindow.contextWindowTurns > 0
	) {
		effectiveHistory = effectiveHistory
			.filter(m => m.role !== 'system')
			.slice(-params.chatMemoryWindow.contextWindowTurns * 2);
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

	const sessionKey = params.cacheSessionKey ?? getChatCacheSessionKey();
	const sessionCache = getOrCreateSessionAttachmentCache(sessionKey);

	const seenHistoryKeys = new Set<string>();
	const seenHistoryFileMtimes = new Map<string, number>();
	const seenHistoryTurnMeta = new Map<string, { turnId: string; isSoleAttachment: boolean }>();
	const historyTextAttachments: ContextAttachment[] = [];
	const historyTurnAttachmentContexts: Record<string, string> = {};
	const historyAttParts: string[] = [];
	let usedHistoryChars = 0;
	let historyWasTruncated = false;
	const historyFailedSet = new Set<string>();

	for (const turn of recentUserTurns) {
		const cachedTurn = sessionCache.get(turn.id);
		const turnAtts: ContextAttachment[] = [];
		const turnAttKeys: string[] = [];
		for (const att of turn.attachments ?? []) {
			if (!isHistoryEligibleAttachment(att)) {
				continue;
			}
			const key = getHistoryAttachmentKey(att);
			if (currentSnapshotKeys.has(key)) {
				continue;
			}
			const prevMtime = seenHistoryFileMtimes.get(key);
			const cachedMtime = cachedTurn?.fileMtimes[key];
			const hasNewerCachedSnapshot =
				cachedMtime !== undefined && prevMtime !== undefined && cachedMtime !== prevMtime;
			if (!seenHistoryKeys.has(key) || hasNewerCachedSnapshot) {
				turnAtts.push(att);
				turnAttKeys.push(key);
			}
		}

		if (turnAtts.length === 0) {
			continue;
		}

		// 누적 상한 도달 후에는 불필요한 디스크 읽기와 RAG excludePaths 오염을 막기 위해 즉시 중단
		if (usedHistoryChars >= MAX_HISTORY_ATTACHMENT_CHARS) {
			historyWasTruncated = true;
			break;
		}

		const keySignature = turnAttKeys.join('|');
		let turnAttText: string;
		let turnFileMtimes: Record<string, number>;
		if (cachedTurn && cachedTurn.keySignature === keySignature) {
			turnAttText = cachedTurn.text;
			turnFileMtimes = cachedTurn.fileMtimes;
		} else {
			const {
				attachmentContext: parsedTurnAtt,
				failedAttachments: turnFailed,
			} = await ChatAttachmentHandler.buildAttachmentContext(
				plugin.app,
				turnAtts,
				plugin,
				{ skipFolders: true },
			);
			for (const f of turnFailed ?? []) {
				historyFailedSet.add(f);
			}
			turnAttText = parsedTurnAtt.trim();
			turnFileMtimes = collectAttachmentMtimes(plugin.app, turnAtts);
			// 실패가 없는 정상 스냅샷만 캐시해 바이트 동일성을 유지하고 일시 오류 캐시 오염을 방지
			if (turnAttText.length > 0 && (!turnFailed || turnFailed.length === 0)) {
				setTurnSnapshot(sessionCache, turn.id, {
					keySignature,
					text: turnAttText,
					fileMtimes: turnFileMtimes,
				});
			}
		}

		if (!turnAttText) {
			continue;
		}

		for (let i = 0; i < turnAtts.length; i++) {
			const att = turnAtts[i];
			const key = turnAttKeys[i];
			if (!seenHistoryKeys.has(key)) {
				seenHistoryKeys.add(key);
				historyTextAttachments.push(att);
			}
			const snapshotMtime = turnFileMtimes[key];
			if (snapshotMtime !== undefined) {
				seenHistoryFileMtimes.set(key, snapshotMtime);
			}
			seenHistoryTurnMeta.set(key, {
				turnId: turn.id,
				isSoleAttachment: turnAtts.length === 1,
			});
		}

		if (usedHistoryChars + turnAttText.length > MAX_HISTORY_ATTACHMENT_CHARS) {
			historyWasTruncated = true;
			const remaining = MAX_HISTORY_ATTACHMENT_CHARS - usedHistoryChars;
			if (remaining > 0) {
				const truncated = turnAttText.slice(0, remaining) + '\n\n... (이전 턴 첨부 컨텍스트 일부 생략됨)';
				historyTurnAttachmentContexts[turn.id] = truncated;
				historyAttParts.push(truncated);
				usedHistoryChars = MAX_HISTORY_ATTACHMENT_CHARS;
			}
			break;
		}

		historyTurnAttachmentContexts[turn.id] = turnAttText;
		historyAttParts.push(turnAttText);
		usedHistoryChars += turnAttText.length;
	}

	const trimmedHistoryAtt = historyAttParts.join('\n\n');

	const dedupedCurrentEntries: Array<{
		sourceTurnId: string;
		isSoleAttachment: boolean;
		attachment: ContextAttachment;
	}> = [];
	// 과거 턴에 온전히 포함된 동일 버전(mtime 일치) 볼트 노트/캔버스만 중복 제외 (수정·잘림·실패·스냅샷은 현재 턴 유지)
	const currentAttachmentsToRead = attachmentsForDirectRead.filter(att => {
		if (att.type === 'selection' || att.type === 'external_file') {
			return true;
		}
		if (historyWasTruncated || historyFailedSet.has(att.name)) {
			return true;
		}
		const key = getHistoryAttachmentKey(att);
		if (!seenHistoryKeys.has(key)) {
			return true;
		}
		const prevMtime = seenHistoryFileMtimes.get(key);
		const currMtime = getVaultAttachmentMtime(plugin.app, att);
		const mtimeChanged = prevMtime !== undefined && currMtime !== undefined && currMtime !== prevMtime;
		if (!mtimeChanged) {
			const meta = seenHistoryTurnMeta.get(key);
			if (meta) {
				dedupedCurrentEntries.push({
					sourceTurnId: meta.turnId,
					isSoleAttachment: meta.isSoleAttachment,
					attachment: att,
				});
			}
			return false;
		}
		return true;
	});

	const dedupedCurrentAttachmentFallbacks: DedupedAttachmentFallback[] = [];
	for (const entry of dedupedCurrentEntries) {
		if (entry.isSoleAttachment) {
			const reusedText = historyTurnAttachmentContexts[entry.sourceTurnId]?.trim() ?? '';
			if (reusedText) {
				dedupedCurrentAttachmentFallbacks.push({
					sourceTurnId: entry.sourceTurnId,
					text: reusedText,
				});
			}
		} else {
			const { attachmentContext: singleAttText } = await ChatAttachmentHandler.buildAttachmentContext(
				plugin.app,
				[entry.attachment],
				plugin,
				{ skipFolders: false },
			);
			const trimmedSingle = singleAttText.trim();
			if (trimmedSingle) {
				dedupedCurrentAttachmentFallbacks.push({
					sourceTurnId: entry.sourceTurnId,
					text: trimmedSingle,
				});
			}
		}
	}

	const { attachmentContext: rawCurrentAtt, multimodalImages, failedAttachments } =
		await ChatAttachmentHandler.buildAttachmentContext(plugin.app, currentAttachmentsToRead, plugin, { skipFolders: false });

	if (failedAttachments && failedAttachments.length > 0) {
		new Notice(t('uiMessages.attachmentsSkipped', { files: failedAttachments.join(', ') }));
	}

	const currentTurnAttachmentContext = rawCurrentAtt.trim();
	// Turn 1 선캐싱: 현재 턴이 모두 히스토리 대상(비이미지)이고 실패가 없을 때 스냅샷을 저장해 다음 턴 재읽기와 변질 방지
	if (
		params.currentUserMessageId &&
		currentTurnAttachmentContext.length > 0 &&
		(!failedAttachments || failedAttachments.length === 0) &&
		currentAttachmentsToRead.length > 0 &&
		currentAttachmentsToRead.every(isHistoryEligibleAttachment)
	) {
		setTurnSnapshot(sessionCache, params.currentUserMessageId, {
			keySignature: currentAttachmentsToRead.map(getHistoryAttachmentKey).join('|'),
			text: currentTurnAttachmentContext,
			fileMtimes: collectAttachmentMtimes(plugin.app, currentAttachmentsToRead),
		});
	}
	const attachmentContext = [trimmedHistoryAtt, currentTurnAttachmentContext]
		.filter(Boolean)
		.join('\n\n');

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
	let availableSkillsBlock = '';
	let explicitSkillsBlock = '';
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
			const canWrite = !isCliAgent && Boolean(chatSettings.agentEnabled);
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

	const useSystemAttachment =
		chatSettings.enablePromptCaching !== false &&
		Boolean(chatSettings.geminiExplicitCaching) &&
		providerConfig.type === 'google';

	let llmMessages: ChatMessage[] = buildMessages(history, userText, {
		chat: chatSettings,
		...(useSystemAttachment
			? { attachmentContext: shared.attachmentContext || undefined }
			: {
				turnAttachmentContexts: shared.historyTurnAttachmentContexts,
				currentAttachmentContext: shared.currentTurnAttachmentContext || undefined,
				dedupedCurrentAttachmentFallbacks: shared.dedupedCurrentAttachmentFallbacks,
			}),
		explicitSkillsContext: !isCliAgent && explicitSkillsBlock ? explicitSkillsBlock : undefined,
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
		if (availableSkillsBlock) {
			llmMessages = injectSkillsIntoSystemMessages(llmMessages, availableSkillsBlock);
		}
	}
	if (memoryBlock) {
		llmMessages = injectMemoryIntoSystemMessages(llmMessages, memoryBlock);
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
		...(!useSystemAttachment && shared.dedupedCurrentAttachmentFallbacks
			? { dedupedCurrentAttachmentFallbacks: shared.dedupedCurrentAttachmentFallbacks }
			: {}),
	};
}

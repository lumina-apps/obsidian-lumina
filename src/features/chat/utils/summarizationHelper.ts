import type LuminaPlugin from '../../../main';
import { get } from 'svelte/store';
import {
	messages,
	sessionSummary,
	summaryUpToMessageId,
	currentSessionId,
	currentSessionTitle,
	getChatCacheSessionKey,
} from '../../../core/store/chatStore';
import { getActiveProject } from '../../../core/store/projectStore';
import { createProvider } from '../../../core/llm-providers';
import { isCliProvider, PROVIDER_LABELS, type LLMProviderConfig } from '../../../shared/types/settings.types';
import type { ChatMessage, ChatOptions } from '../../../shared/types/llm.types';

import { debugLogger } from '../../../shared/debugLogger';
import { saveSession } from '../history';
import type { ChatSession, UIChatMessage } from '../../../shared/types/chat.types';
import { t } from '../../../shared/locales/helpers';
import { estimateTokens } from '../../../shared/utils/tokenEstimator';
import { stripThinkTags } from '../../../shared/utils/llmTextSanitizer';
import { formatLlmError } from '../../../shared/utils/llmErrorFormatter';
import { getVaultBasePath } from '../../../shared/utils/fileUtils';
import { findSupportedProvider, getModelContextLimit } from '../../../shared/utils/modelUtils';
import { resolveHistoryLocation } from './historyLocation';

/** 디버그 로그에 남길 요약 본문 최대 길이 (과도한 메모리/표시 방지) */
const SUMMARY_LOG_MAX = 2000;
/** 요약 입력 메시지당 최대 길이 */
const MAX_SUMMARY_MSG_CHARS = 4_000;
/** 요약 입력 내 펜스드 코드 블록 축약 임계치 */
const MAX_SUMMARY_CODE_BLOCK_CHARS = 1_500;
/** 장문 코드 블록 축약 시 유지할 앞부분 길이 */
const CODE_BLOCK_HEAD_CHARS = 600;
/** 장문 코드 블록 축약 시 유지할 뒷부분 길이 */
const CODE_BLOCK_TAIL_CHARS = 200;
/** 요약 요청 프롬프트 전체 최대 길이 */
const MAX_SUMMARY_PROMPT_CHARS = 48_000;
/** 자동 요약 토큰 조기 트리거 최소 임계치 */
const AUTO_SUMMARY_MIN_TOKEN_THRESHOLD = 8_000;
/** 자동 요약 토큰 조기 트리거 최대 임계치 */
const AUTO_SUMMARY_MAX_TOKEN_THRESHOLD = 24_000;
/** 백그라운드 자동 요약 진행 중인 세대 번호 (null = 미실행) */
let activeAutoSummaryGen: number | null = null;
/** 수동 컨텍스트 압축 실행 여부 */
let isManualSummarizing = false;
/** 자동/수동 요약 경합 무효화용 단조 증가 세대 카운터 */
let summaryGeneration = 0;

/** 요약 모듈 전역 실행/세대 상태를 초기화합니다 (테스트 격리용). */
export function resetSummarizationStateForTest(): void {
	activeAutoSummaryGen = null;
	isManualSummarizing = false;
	summaryGeneration = 0;
}

/** 요약 대기 중 세대 변경, 세션 전환, 커서 변경, 대상 메시지 삭제 여부를 검증합니다. */
function validateSummaryStillFresh(params: {
	myGen: number;
	startedSessionKey: string;
	upToId: string | undefined;
	targetIds: Iterable<string>;
	latestMessages: readonly UIChatMessage[];
}): 'ok' | 'superseded' | 'session-switched' | 'cursor-changed' | 'messages-modified' {
	if (params.myGen !== summaryGeneration) {
		return 'superseded';
	}
	if (getChatCacheSessionKey() !== params.startedSessionKey) {
		return 'session-switched';
	}
	if (get(summaryUpToMessageId) !== params.upToId) {
		return 'cursor-changed';
	}
	const currentIdSet = new Set(params.latestMessages.map(m => m.id));
	for (const id of params.targetIds) {
		if (!currentIdSet.has(id)) {
			return 'messages-modified';
		}
	}
	return 'ok';
}

function truncateSummary(summary: string): string {
	return summary.length > SUMMARY_LOG_MAX ? summary.slice(0, SUMMARY_LOG_MAX) + '…' : summary;
}

/** 요약 입력용으로 개별 메시지의 `<think>` 제거, 장문 코드 블록/본문 축약, 첨부 파일명 표기를 수행한다. */
function sanitizeMessageForSummary(m: UIChatMessage): string {
	let text = stripThinkTags(m.content).trim();
	text = text.replace(/```([^\n`]*)\n([\s\S]*?)```/g, (full, lang: string, body: string) => {
		if (full.length <= MAX_SUMMARY_CODE_BLOCK_CHARS) {
			return full;
		}
		const head = body.slice(0, CODE_BLOCK_HEAD_CHARS);
		const tail = body.slice(Math.max(CODE_BLOCK_HEAD_CHARS, body.length - CODE_BLOCK_TAIL_CHARS));
		return `\`\`\`${lang}\n${head}\n... (code block truncated) ...\n${tail}\n\`\`\``;
	});
	if (text.length > MAX_SUMMARY_MSG_CHARS) {
		text = `${text.slice(0, MAX_SUMMARY_MSG_CHARS)}\n... (truncated for summary)`;
	}
	if (m.role === 'user' && m.attachments && m.attachments.length > 0) {
		const names = m.attachments.map(a => a.name).filter(Boolean).join(', ');
		if (names) {
			text = text ? `[Attachments: ${names}]\n${text}` : `[Attachments: ${names}]`;
		}
	}
	return text;
}

/** 이전 요약 + 대상 메시지 목록 → 요약 요청 프롬프트 구성 */
function buildSummaryPrompt(currentSummary: string | null | undefined, targetMessages: UIChatMessage[]): string {
	let header = t('summarization.prompt.intro') || `다음은 사용자와 AI 간의 채팅 기록입니다.\n\n`;

	if (currentSummary) {
		header += (t('summarization.prompt.previousSummary') || `[이전 대화 요약]\n`) + `${currentSummary}\n\n`;
		header += (t('summarization.prompt.instructionWithSummary') || `위의 이전 대화 요약에 이어서, 아래의 추가 대화를 포함하여 전체 대화의 핵심 내용, 문맥, 사용자의 목적 등을 종합적으로 요약해 주세요. 요약은 다른 AI가 읽었을 때 이전 대화 흐름을 완벽히 이해할 수 있도록 명확하게 작성해야 합니다.\n\n`);
	} else {
		header += (t('summarization.prompt.instructionWithoutSummary') || `아래 대화 기록의 핵심 내용, 문맥, 사용자의 목적 등을 종합적으로 요약해 주세요. 요약은 다른 AI가 읽었을 때 대화 흐름을 완벽히 이해할 수 있도록 명확하게 작성해야 합니다.\n\n`);
	}

	header += (t('summarization.prompt.additionalConversation') || `[추가 대화]\n`);

	const omissionNote = '... (earlier messages omitted due to summary length limit)\n\n';
	const remainingBudget = Math.max(0, MAX_SUMMARY_PROMPT_CHARS - header.length);
	const selectedEntries: string[] = [];
	let usedChars = 0;
	let omitted = false;

	// 전체 상한 초과 시 최신 메시지를 우선 보존해 뒤에서부터 누적
	for (let i = targetMessages.length - 1; i >= 0; i--) {
		const m = targetMessages[i];
		const roleName = m.role === 'user'
			? (t('summarization.prompt.roleUser') || '사용자')
			: (t('summarization.prompt.roleAI') || 'AI');
		const sanitized = sanitizeMessageForSummary(m);
		const entry = `${roleName}: ${sanitized}\n\n`;
		if (usedChars + entry.length > remainingBudget) {
			omitted = true;
			break;
		}
		selectedEntries.unshift(entry);
		usedChars += entry.length;
	}

	const body = omitted ? omissionNote + selectedEntries.join('') : selectedEntries.join('');
	return (header + body).trim();
}

interface SummaryLlmResult {
	content: string | null;
	modelLabel: string;
	errorReason?: string;
}

/** 태스크 모델 우선 사용, 없으면(또는 실패 시) 메인 모델로 요약 LLM 호출 */
async function executeSummaryRequest(
	plugin: LuminaPlugin,
	targetProviderConfig: LLMProviderConfig,
	targetModelId: string,
	prompt: string,
	isTaskModel: boolean,
): Promise<SummaryLlmResult> {
	const providerName =
		PROVIDER_LABELS[targetProviderConfig.type] ||
		targetProviderConfig.type;
	const taskPrefix = (t('settings.connections.taskModel.name') || 'Task Model').replace(/\s*\(.*?\)\s*$/, '');
	const modelLabel = isTaskModel
		? `${taskPrefix}: ${providerName} / ${targetModelId}`
		: `${providerName} / ${targetModelId}`;

	const vaultCwd = getVaultBasePath(plugin.app);
	const chatOptions: ChatOptions = {
		model: targetModelId,
		temperature: 0.3, // 요약은 비교적 정확성을 요구하므로 낮게 설정
		maxOutputTokens: 2000,
		...(vaultCwd ? { cwd: vaultCwd } : {}),
	};

	const llmMessages: ChatMessage[] = [{ role: 'user', content: prompt }];
	const reqStart = Date.now();
	const requestId = debugLogger.logRequest({
		provider: targetProviderConfig.type,
		model: targetModelId,
		temperature: chatOptions.temperature ?? 0.3,
		maxTokens: chatOptions.maxOutputTokens ?? 2000,
		stream: false,
		systemPrompt: `[Context Summarization — ${modelLabel}]`,
		messages: [{ role: 'user', content: prompt }],
		estimatedInputTokens: estimateTokens(prompt),
	});

	try {
		const provider = createProvider(targetProviderConfig);
		const response = await provider.chat(llmMessages, chatOptions);
		const trimmed = stripThinkTags(response.content).trim();
		if (requestId) {
			debugLogger.logResponse(requestId, {
				model: targetModelId,
				content: trimmed || '(empty response)',
				durationMs: Date.now() - reqStart,
				usage: response.usage,
			});
		}
		if (!trimmed) {
			return {
				content: null,
				modelLabel,
				errorReason: 'Empty response from model',
			};
		}
		return { content: trimmed, modelLabel };
	} catch (error) {
		const friendlyReason = formatLlmError(error);
		const rawMsg = error instanceof Error ? error.message : String(error);
		if (requestId) {
			debugLogger.logResponse(requestId, {
				model: targetModelId,
				content: `❌ [Error: ${modelLabel}] ${rawMsg}`,
				durationMs: Date.now() - reqStart,
			});
		}
		debugLogger.logError('AutoSummary', new Error(`[${modelLabel}] ${rawMsg}`));
		return {
			content: null,
			modelLabel,
			errorReason: friendlyReason,
		};
	}
}

async function runSummaryLlm(
	plugin: LuminaPlugin,
	providerConfig: LLMProviderConfig,
	modelId: string,
	prompt: string,
): Promise<SummaryLlmResult> {
	const { taskProviderId, taskModelId, providers } = plugin.settings.connections;

	if (taskProviderId && taskModelId) {
		const candidateProvider = findSupportedProvider(providers, taskProviderId);
		const tpConfig = candidateProvider?.isVerified ? candidateProvider : undefined;
		if (tpConfig) {
			const taskResult = await executeSummaryRequest(plugin, tpConfig, taskModelId, prompt, true);
			if (taskResult.content) {
				return taskResult;
			}
			// 태스크 모델 실패 시 메인 모델이 다르고 검증되어 있으면 폴백
			if (
				providerConfig.isVerified &&
				(tpConfig.id !== providerConfig.id || taskModelId !== modelId)
			) {
				debugLogger.logWarn(
					'AutoSummary',
					`Task model (${taskResult.modelLabel}) failed (${taskResult.errorReason ?? 'unknown'}), falling back to chat model (${modelId}).`,
				);
				return executeSummaryRequest(plugin, providerConfig, modelId, prompt, false);
			}
			return taskResult;
		}
	}

	return executeSummaryRequest(plugin, providerConfig, modelId, prompt, false);
}

/** 요약 완료 후 스토어/히스토리 반영 공통 처리 */
function applySummaryToStoreAndHistory(
	plugin: LuminaPlugin,
	providerConfig: LLMProviderConfig,
	modelId: string,
	newSummary: string,
	newUpToId: string,
	replaceInStore: { syntheticMsg: UIChatMessage; recentMsgs: UIChatMessage[] } | null,
): void {
	if (replaceInStore) {
		messages.set([replaceInStore.syntheticMsg, ...replaceInStore.recentMsgs]);
	}
	sessionSummary.set(newSummary);
	summaryUpToMessageId.set(newUpToId);

	// 히스토리 파일에 변경사항 저장
	const { chat } = plugin.settings;
	if (chat.autoSaveHistory) {
		const sessionId = get(currentSessionId);
		if (sessionId) {
			const session: ChatSession = {
				id: sessionId,
				title: get(currentSessionTitle) || t('chat.newChat'),
				messages: get(messages),
				createdAt: get(messages)[0]?.timestamp || Date.now(),
				updatedAt: Date.now(),
				providerId: providerConfig.id,
				modelId: modelId,
				sessionSummary: newSummary,
				summaryUpToMessageId: newUpToId,
			};
			const project = getActiveProject();
			const { basePath, options } = resolveHistoryLocation(
				chat,
				plugin.settings.projects?.list ?? [],
				project,
			);
			saveSession(plugin.app, session, basePath, options).catch((e: unknown) => {
				debugLogger.logError('AutoSummary', e instanceof Error ? e : new Error(String(e)));
			});
		}
	}
}

/**
 * 대화가 특정 턴 수를 초과하면 가장 최근 2턴을 제외한 나머지 이전 대화를 백그라운드에서 요약합니다.
 */
export async function triggerAutoSummarization(
	plugin: LuminaPlugin,
	providerConfig: LLMProviderConfig,
	modelId: string,
	contextWindowTurns: number
): Promise<void> {
	// CLI 프로바이더는 대용량 컨텍스트를 지원하며, 백그라운드 프로세스 중복 spawn 방지를 위해 자동 요약을 건너뜁니다.
	if (isCliProvider(providerConfig.type)) {
		return;
	}
	if (activeAutoSummaryGen !== null || isManualSummarizing) {
		return;
	}

	const myGen = ++summaryGeneration;
	activeAutoSummaryGen = myGen;
	try {
		const startedSessionKey = getChatCacheSessionKey();
		const msgs = get(messages);
		const currentSummary = get(sessionSummary);
		const upToId = get(summaryUpToMessageId);

		// 요약 안 된 부분의 시작점 찾기
		let startIndex = 0;
		if (upToId) {
			const idx = msgs.findIndex(m => m.id === upToId);
			if (idx !== -1) {
				startIndex = idx + 1;
			}
		}

		// 시스템 메시지를 제외한 실제 대화 턴(user, assistant) 필터링
		const unsummarized = msgs.slice(startIndex).filter(m => m.role !== 'system');

		// 최신 2턴(4개 메시지)는 원문으로 유지하기 위해 요약 대상에서 제외
		const targetCount = unsummarized.length - 4;
		if (targetCount <= 0) return;

		const targetMessagesToSummarize = unsummarized.slice(0, targetCount);

		// 사용자가 설정한 contextWindowTurns (기본 10)의 2배 = 20개 메시지 또는 실제 요약 대상 누적 토큰 상한 초과 시 요약 발동
		const thresholdMessages = contextWindowTurns * 2;
		const reachedTurnThreshold = unsummarized.length >= thresholdMessages;
		const modelLimit = getModelContextLimit(modelId, providerConfig.type);
		const tokenThreshold = Math.max(
			AUTO_SUMMARY_MIN_TOKEN_THRESHOLD,
			Math.min(AUTO_SUMMARY_MAX_TOKEN_THRESHOLD, Math.floor(modelLimit * 0.25)),
		);
		const summarizableTokens = targetMessagesToSummarize.reduce(
			(acc, m) => acc + estimateTokens(stripThinkTags(m.content), providerConfig.type),
			0,
		);
		const reachedTokenThreshold = summarizableTokens >= tokenThreshold;
		if (!reachedTurnThreshold && !reachedTokenThreshold) {
			return;
		}

		const targetIds = targetMessagesToSummarize.map(m => m.id);
		const newUpToId = targetIds[targetIds.length - 1];

		const prompt = buildSummaryPrompt(currentSummary, targetMessagesToSummarize);

		const summaryRes = await runSummaryLlm(plugin, providerConfig, modelId, prompt);
		const newSummary = summaryRes.content;
		if (!newSummary) return;

		// 요약 진행 중 세대 변경(수동 압축 우선), 세션 전환, 요약 기준점 변경 또는 메시지 편집(절단)이 발생했으면 폐기
		const freshness = validateSummaryStillFresh({
			myGen,
			startedSessionKey,
			upToId,
			targetIds,
			latestMessages: get(messages),
		});
		if (freshness === 'superseded') {
			debugLogger.logSystem('auto_summary', 'Discarded stale auto-summary superseded by newer summarization');
			return;
		}
		if (freshness === 'session-switched') {
			debugLogger.logSystem('auto_summary', 'Discarded stale summarization result after session switch');
			return;
		}
		if (freshness === 'cursor-changed') {
			debugLogger.logSystem('auto_summary', 'Discarded stale auto-summary after summary cursor changed');
			return;
		}
		if (freshness === 'messages-modified') {
			debugLogger.logSystem('auto_summary', 'Discarded stale auto-summary after messages were modified');
			return;
		}

		debugLogger.logSystem('auto_summary', 'Background summarization completed', {
			newSummaryLength: newSummary.length,
			messagesCompressed: targetMessagesToSummarize.length,
			triggerReason: reachedTurnThreshold ? 'turns' : 'tokens',
			summarizableTokens,
			summary: truncateSummary(newSummary),
		});

		applySummaryToStoreAndHistory(plugin, providerConfig, modelId, newSummary, newUpToId, null);
	} finally {
		if (activeAutoSummaryGen === myGen) {
			activeAutoSummaryGen = null;
		}
	}
}

/**
 * 수동 컨텍스트 압축: 최신 2턴을 제외한 이전 대화를 요약하고,
 * 스토어에서 요약 메시지로 실제 치환해 모든 메모리 모드(turns/tokens/auto_summary)에서 공간을 확보합니다.
 */
export type SummarizeResult =
	| { status: 'ok'; messages: number; tokens: number }
	| { status: 'too-short' }
	| { status: 'cancelled' }
	| { status: 'error'; modelLabel?: string; reason?: string };

export async function summarizeConversation(
	plugin: LuminaPlugin,
	providerConfig: LLMProviderConfig,
	modelId: string,
): Promise<SummarizeResult> {
	if (isManualSummarizing) {
		return { status: 'cancelled' };
	}

	isManualSummarizing = true;
	const myGen = ++summaryGeneration;
	try {
		const startedSessionKey = getChatCacheSessionKey();
		const msgs = get(messages);
		const currentSummary = get(sessionSummary);
		const upToId = get(summaryUpToMessageId);
		const conversation = msgs.filter(m => m.role !== 'system');

		// 최소 2턴(4개 메시지) 이상일 때만 압축 가능
		if (conversation.length <= 4) {
			return { status: 'too-short' };
		}

		// 최신 2턴(4개 메시지)는 원문 유지
		const targetMessagesToSummarize = conversation.slice(0, conversation.length - 4);

		// 이미 currentSummary에 반영된 메시지(upToId 이전 및 기존 합성 요약 메시지)는 요약 프롬프트 중복에서 제외
		let promptTargetMessages = targetMessagesToSummarize;
		if (upToId) {
			const idx = targetMessagesToSummarize.findIndex(m => m.id === upToId);
			if (idx !== -1) {
				promptTargetMessages = targetMessagesToSummarize.slice(idx + 1);
			}
		}
		promptTargetMessages = promptTargetMessages.filter(m => !m.isContextSummary);

		if (promptTargetMessages.length === 0) {
			return { status: 'too-short' };
		}

		const targetIds = new Set(targetMessagesToSummarize.map(m => m.id));
		const prompt = buildSummaryPrompt(currentSummary, promptTargetMessages);

		const summaryRes = await runSummaryLlm(plugin, providerConfig, modelId, prompt);
		const newSummary = summaryRes.content;
		if (!newSummary) {
			return {
				status: 'error',
				modelLabel: summaryRes.modelLabel,
				reason: summaryRes.errorReason,
			};
		}

		// 대기 중 세대 변경, 세션 전환, 기준점 변경, 대상 메시지 삭제(편집/절단) 시 결과 폐기
		const latestMsgs = get(messages);
		const freshness = validateSummaryStillFresh({
			myGen,
			startedSessionKey,
			upToId,
			targetIds,
			latestMessages: latestMsgs,
		});
		if (freshness === 'superseded' || freshness === 'session-switched') {
			debugLogger.logSystem('auto_summary', 'Discarded stale manual compression after session switch');
			return { status: 'cancelled' };
		}
		if (freshness === 'cursor-changed') {
			debugLogger.logSystem('auto_summary', 'Discarded stale manual compression after summary cursor changed');
			return { status: 'cancelled' };
		}
		if (freshness === 'messages-modified') {
			debugLogger.logSystem('auto_summary', 'Discarded stale manual compression after messages were modified');
			return { status: 'cancelled' };
		}

		// 압축 통계 (배너/Notice 표시용)
		const tokensSaved = targetMessagesToSummarize.reduce(
			(acc, m) => acc + estimateTokens(m.content, providerConfig.type),
			0,
		);

		// 스토어 반영 시점의 최신 메시지에서 targetIds만 제거해 대기 중 추가된 메시지를 보존
		const recentMsgs = latestMsgs.filter(m => !targetIds.has(m.id));
		const syntheticMsg: UIChatMessage = {
			id: crypto.randomUUID(),
			role: 'user',
			content: (t('uiMessages.compressedContextBlock') || '📋 [Previous conversation compressed]') + `\n\n${newSummary}`,
			isContextSummary: true,
			contextSummaryMeta: { messages: targetMessagesToSummarize.length, tokens: tokensSaved },
			isStreaming: false,
			timestamp: targetMessagesToSummarize[0].timestamp,
		};

		debugLogger.logSystem('auto_summary', 'Manual context compression completed', {
			newSummaryLength: newSummary.length,
			messagesCompressed: targetMessagesToSummarize.length,
			tokensSaved,
			summary: truncateSummary(newSummary),
		});

		// auto_summary 모드에서 요약 중복을 막기 위해 기준점을 합성 메시지 id로 설정
		applySummaryToStoreAndHistory(plugin, providerConfig, modelId, newSummary, syntheticMsg.id, { syntheticMsg, recentMsgs });

		return { status: 'ok', messages: targetMessagesToSummarize.length, tokens: tokensSaved };
	} finally {
		isManualSummarizing = false;
	}
}

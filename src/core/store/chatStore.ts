/** 채팅 런타임 전역 상태. chatController가 액션 호출, ChatPanel.svelte가 구독 */

import { writable, get } from 'svelte/store';
import type { UIChatMessage, ContextAttachment, ChatRagSource, ChatUsedSkill, RagPipelineStep } from '../../shared/types/chat.types';
import type { ChatMemoryEvent } from '../../shared/types/memory.types';
import type {
	CliToolCallLog,
	CliFileEditLog,
	CliUsage,
	CliExecution,
} from '../../shared/types/cliAgent.types';
import { t } from '../../shared/locales/helpers';
import { geminiContextCacheManager } from '../llm-providers/cloud/gemini-cache-manager';
import { generateUUID } from '../../shared/utils/uuid';

// ─── State ────────────────────────────────────────────────────────────────────

export const messages = writable<UIChatMessage[]>([]);
export const isLoading = writable<boolean>(false);
export const currentSessionId = writable<string | null>(null);
export const currentSessionTitle = writable<string | null>(null);
export const sessionSummary = writable<string | undefined>(undefined);
export const summaryUpToMessageId = writable<string | undefined>(undefined);
export const sessionProviderId = writable<string | null>(null);
export const sessionModelId = writable<string | null>(null);

export const pendingAttachments = writable<ContextAttachment[]>([]);
export const activeSidebarTab = writable<'chat' | 'discovery'>('chat');
export const activeCliExecution = writable<CliExecution | null>(null);
/** 현재 대화 세션에서 장기메모리 일시 중지 여부 */
export const memorySessionPaused = writable<boolean>(false);
/** 메모리 스냅샷 갱신 트리거 버전 (헤더 뱃지/토큰 추정 재계산용) */
export const memorySnapshotVersion = writable<number>(0);

// 새 대화 1턴~후속 턴 및 autoSaveHistory 비활성 상태에서도 일관된 캐시 키를 유지하기 위한 활성 대화 키
let activeCacheSessionKey: string = generateUUID();

/** 현재 활성 대화의 프롬프트 캐시 세션 키를 반환합니다. */
export function getChatCacheSessionKey(): string {
	return activeCacheSessionKey;
}

// ─── Actions ──────────────────────────────────────────────────────────────────

export function resetChat(): void {
	const prevSessionId = get(currentSessionId);
	const prevCacheKey = activeCacheSessionKey;
	if (prevCacheKey) {
		void geminiContextCacheManager.clearSession(prevCacheKey);
	}
	if (prevSessionId && prevSessionId !== prevCacheKey) {
		void geminiContextCacheManager.clearSession(prevSessionId);
	}
	activeCacheSessionKey = generateUUID();
	messages.set([]);
	isLoading.set(false);
	currentSessionId.set(null);
	currentSessionTitle.set(null);
	sessionSummary.set(undefined);
	summaryUpToMessageId.set(undefined);
	sessionProviderId.set(null);
	sessionModelId.set(null);
	pendingAttachments.set([]);
	activeCliExecution.set(null);
	memorySessionPaused.set(false);
}

/** 특정 세션으로 대화 상태 덮어쓰기 (히스토리에서 불러오기) */
export function setSession(session: import('../../shared/types/chat.types').ChatSession): void {
	const prevSessionId = get(currentSessionId);
	const prevCacheKey = activeCacheSessionKey;
	if (prevCacheKey && prevCacheKey !== session.id) {
		void geminiContextCacheManager.clearSession(prevCacheKey);
	}
	if (prevSessionId && prevSessionId !== session.id && prevSessionId !== prevCacheKey) {
		void geminiContextCacheManager.clearSession(prevSessionId);
	}
	activeCacheSessionKey = session.id || generateUUID();

	// 비정상 종료로 저장된 isStreaming/ragPipelineStep 상태 정리
	messages.set(session.messages.map(m => ({ ...m, isStreaming: false, ragPipelineStep: null })));
	isLoading.set(false);
	currentSessionId.set(session.id);
	currentSessionTitle.set(session.title);
	sessionSummary.set(session.sessionSummary);
	summaryUpToMessageId.set(session.summaryUpToMessageId);
	sessionProviderId.set(session.providerId || null);
	sessionModelId.set(session.modelId || null);
}

/** 메시지 추가 */
export function addMessage(msg: UIChatMessage): void {
	messages.update(ms => [...ms, msg]);
}

/**
 * 스트리밍 청크를 특정 메시지에 누적
 * @returns 업데이트 성공 여부
 */
export function appendChunk(messageId: string, delta: string): boolean {
	let found = false;
	messages.update(ms =>
		ms.map(m => {
			if (m.id !== messageId) return m;
			found = true;
			return { ...m, content: m.content + delta };
		}),
	);
	return found;
}

/** 스트리밍 완료/취소 표시 */
export function setMessageStreaming(messageId: string, streaming: boolean): void {
	messages.update(ms =>
		ms.map(m => (m.id === messageId ? {
			...m,
			isStreaming: streaming,
			...(streaming ? {} : { ragPipelineStep: null })
		} : m)),
	);
}

/** 메시지에 토큰 사용량 정보 추가 */
export function setMessageTokenUsage(
	messageId: string,
	usage: NonNullable<UIChatMessage['tokenUsage']>
): void {
	messages.update(ms =>
		ms.map(m => (m.id === messageId ? { ...m, tokenUsage: usage } : m)),
	);
}

/** 메시지에 Gemini thoughtSignature 정보 저장 */
export function setMessageThoughtSignature(messageId: string, thoughtSignature: string): void {
	messages.update(ms =>
		ms.map(m => (m.id === messageId ? { ...m, thoughtSignature } : m)),
	);
}

/** 메시지에 RAG 출처 추가 */
export function setMessageSources(messageId: string, sources: ChatRagSource[]): void {
	messages.update(ms =>
		ms.map(m => (m.id === messageId ? { ...m, ragSources: sources } : m)),
	);
}

/** RAG 파이프라인 단계 업데이트 */
export function setMessageRagStep(messageId: string, step: RagPipelineStep): void {
	messages.update(ms =>
		ms.map(m => (m.id === messageId ? { ...m, ragPipelineStep: step } : m)),
	);
}

/** 실행 중인 도구 추가 */
export function addExecutingTool(messageId: string, tool: { id: string; name: string }): void {
	messages.update(ms =>
		ms.map(m => {
			if (m.id !== messageId) return m;
			const current = m.executingTools || [];
			return { ...m, executingTools: [...current, tool] };
		})
	);
}

/** 실행 완료된 도구 제거 */
export function removeExecutingTool(messageId: string, toolId: string): void {
	messages.update(ms =>
		ms.map(m => {
			if (m.id !== messageId) return m;
			const current = m.executingTools || [];
			return { ...m, executingTools: current.filter(t => t.id !== toolId) };
		})
	);
}

/** 메시지에 사용된 Agent Skill 배지 추가 (중복 방지) */
export function addMessageUsedSkill(messageId: string, skill: ChatUsedSkill): void {
	messages.update(ms =>
		ms.map(m => {
			if (m.id !== messageId) return m;
			const current = m.usedSkills || [];
			if (current.some(s => s.name === skill.name)) return m;
			return { ...m, usedSkills: [...current, skill] };
		}),
	);
}

/** 메시지에 장기메모리 변경 이벤트 추가 */
export function addMessageMemoryEvent(messageId: string, event: ChatMemoryEvent): void {
	messages.update(ms =>
		ms.map(m => {
			if (m.id !== messageId) return m;
			const current = m.memoryEvents || [];
			if (current.some(e => e.id === event.id)) return m;
			return { ...m, memoryEvents: [...current, event] };
		}),
	);
}

/** 특정 메모리 변경 이벤트를 되돌림(undone) 상태로 표시 */
export function markMemoryEventUndone(messageId: string, eventId: string): void {
	messages.update(ms =>
		ms.map(m => {
			if (m.id !== messageId) return m;
			const current = m.memoryEvents || [];
			return {
				...m,
				memoryEvents: current.map(e => (e.id === eventId ? { ...e, undone: true } : e)),
			};
		}),
	);
}

/** 메모리 스냅샷 버전 증가 (UI 구독자 갱신) */
export function bumpMemorySnapshotVersion(): void {
	memorySnapshotVersion.update(v => v + 1);
}

/** 현재 세션의 장기메모리 일시 중지 상태를 설정 */
export function setMemorySessionPaused(paused: boolean): void {
	memorySessionPaused.set(paused);
}

/** 메시지를 오류 상태로 변경 */
export function setMessageError(messageId: string, errMsg: string): void {
	messages.update(ms =>
		ms.map(m =>
			m.id === messageId
				? { ...m, content: `⚠️ ${t('common.error')}: ${errMsg}`, isStreaming: false, ragPipelineStep: null }
				: m,
		),
	);
}

/** 현재 메시지 배열 스냅샷 (store 구독 없이 한 번만 읽을 때) */
export function getMessages(): UIChatMessage[] {
	return get(messages);
}

/**
 * 특정 메시지의 content를 직접 교체한다.
 * streaming 중 tool call 정리 후 UI 동기화에 사용.
 */
export function syncMessageContent(messageId: string, content: string): void {
	messages.update(ms =>
		ms.map(m => (m.id === messageId ? { ...m, content } : m)),
	);
}

/** 대기 중인 컨텍스트 첨부 추가 */
export function addPendingAttachment(attachment: ContextAttachment): void {
	pendingAttachments.update(arr => [...arr, attachment]);
}

// ─── CLI Agent Specific Actions ───────────────────────────────────────────────

/** CLI 에이전트 생각 과정 누적 */
export function appendThinking(messageId: string, delta: string): boolean {
	let found = false;
	messages.update(ms =>
		ms.map(m => {
			if (m.id !== messageId) return m;
			found = true;
			const currentThinking = m.thinking || '';
			return { ...m, thinking: currentThinking + delta };
		}),
	);
	return found;
}

/** CLI 에이전트 실시간 활동 상태 설정 */
export function setActivityStatus(messageId: string, status?: string): void {
	messages.update(ms =>
		ms.map(m => (m.id === messageId ? { ...m, activityStatus: status } : m)),
	);
}

/** CLI 에이전트 원시 로그 누적 */
export function appendRawLog(messageId: string, logLine: string): void {
	messages.update(ms =>
		ms.map(m => {
			if (m.id !== messageId) return m;
			const logs = m.rawLogs || [];
			return { ...m, rawLogs: [...logs, logLine] };
		}),
	);
}

/** CLI 에이전트 도구 호출 추가 */
export function addCliToolCall(messageId: string, toolCall: CliToolCallLog): void {
	messages.update(ms =>
		ms.map(m => {
			if (m.id !== messageId) return m;
			const existing = m.cliToolCalls || [];
			return { ...m, cliToolCalls: [...existing, toolCall] };
		}),
	);
}

/** CLI 에이전트 도구 호출 상태 업데이트 */
export function updateCliToolCall(
	messageId: string,
	toolCallId: string,
	updates: Partial<CliToolCallLog>,
): void {
	messages.update(ms =>
		ms.map(m => {
			if (m.id !== messageId) return m;
			const currentCalls = m.cliToolCalls || [];
			return {
				...m,
				cliToolCalls: currentCalls.map(tc =>
					tc.id === toolCallId ? { ...tc, ...updates } : tc,
				),
			};
		}),
	);
}

/** CLI 에이전트 파일 수정 내역 추가 */
export function addCliFileEdit(messageId: string, fileEdit: CliFileEditLog): void {
	messages.update(ms =>
		ms.map(m => {
			if (m.id !== messageId) return m;
			const existing = m.cliFileEdits || [];
			return { ...m, cliFileEdits: [...existing, fileEdit] };
		}),
	);
}

/** CLI 에이전트 파일 수정 내역 업데이트 */
export function updateCliFileEdit(
	messageId: string,
	fileEditId: string,
	updates: Partial<CliFileEditLog>,
): void {
	messages.update(ms =>
		ms.map(m => {
			if (m.id !== messageId) return m;
			const currentEdits = m.cliFileEdits || [];
			return {
				...m,
				cliFileEdits: currentEdits.map(fe =>
					fe.id === fileEditId ? { ...fe, ...updates } : fe,
				),
			};
		}),
	);
}

/** CLI 에이전트 토큰 사용량 기록 */
export function setCliUsage(messageId: string, usage: CliUsage): void {
	messages.update(ms =>
		ms.map(m => (m.id === messageId ? { ...m, cliUsage: usage } : m)),
	);
}

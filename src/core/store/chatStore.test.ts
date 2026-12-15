import { describe, it, expect, vi, beforeEach } from 'vitest';
import { get } from 'svelte/store';
import {
	messages,
	isLoading,
	currentSessionId,
	currentSessionTitle,
	sessionSummary,
	summaryUpToMessageId,
	sessionProviderId,
	sessionModelId,
	pendingAttachments,
	memorySessionPaused,
	memorySnapshotVersion,
	getChatCacheSessionKey,
	resetChat,
	setSession,
	addMessage,
	appendChunk,
	setMessageStreaming,
	setMessageTokenUsage,
	setMessageSources,
	setMessageRagStep,
	addExecutingTool,
	removeExecutingTool,
	addMessageUsedSkill,
	addMessageMemoryEvent,
	markMemoryEventUndone,
	bumpMemorySnapshotVersion,
	setMemorySessionPaused,
	setMessageError,
	getMessages,
	syncMessageContent,
	addPendingAttachment,
	appendThinking,
	setActivityStatus,
	appendRawLog,
	addCliToolCall,
	updateCliToolCall,
	addCliFileEdit,
	updateCliFileEdit,
	setCliUsage,
} from './chatStore';
import { geminiContextCacheManager } from '../llm-providers/cloud/gemini-cache-manager';
import type { UIChatMessage } from '../../shared/types/chat.types';

describe('chatStore', () => {
	beforeEach(() => {
		vi.restoreAllMocks();
		vi.spyOn(geminiContextCacheManager, 'clearSession').mockResolvedValue(undefined);
		resetChat();
	});

	it('resetChat은 상태와 캐시 키를 초기화하고 이전 세션을 정리한다', () => {
		const initialKey = getChatCacheSessionKey();
		currentSessionId.set('sess-1');
		currentSessionTitle.set('제목');
		sessionSummary.set('요약');
		summaryUpToMessageId.set('m1');
		sessionProviderId.set('openai');
		sessionModelId.set('gpt-4o');
		isLoading.set(true);
		setMemorySessionPaused(true);
		addPendingAttachment({ type: 'file', name: 'a.md', path: 'a.md', content: 'hi' });

		resetChat();

		expect(geminiContextCacheManager.clearSession).toHaveBeenCalledWith(initialKey);
		expect(geminiContextCacheManager.clearSession).toHaveBeenCalledWith('sess-1');
		expect(getChatCacheSessionKey()).not.toBe(initialKey);
		expect(getMessages()).toEqual([]);
		expect(get(isLoading)).toBe(false);
		expect(get(currentSessionId)).toBeNull();
		expect(get(currentSessionTitle)).toBeNull();
		expect(get(sessionSummary)).toBeUndefined();
		expect(get(summaryUpToMessageId)).toBeUndefined();
		expect(get(sessionProviderId)).toBeNull();
		expect(get(sessionModelId)).toBeNull();
		expect(get(pendingAttachments)).toEqual([]);
		expect(get(memorySessionPaused)).toBe(false);
	});

	it('setSession은 세션을 복원하며 비정상 종료된 isStreaming/ragPipelineStep을 정리한다', () => {
		setSession({
			id: 'sess-loaded',
			title: '복원 대화',
			createdAt: 1,
			updatedAt: 2,
			sessionSummary: '이전 요약',
			summaryUpToMessageId: 'm1',
			providerId: 'anthropic',
			modelId: 'claude',
			messages: [
				{
					id: 'm1',
					role: 'assistant',
					content: 'partial',
					timestamp: 1,
					isStreaming: true,
					ragPipelineStep: 'searching',
				} as UIChatMessage,
			],
		});

		expect(getChatCacheSessionKey()).toBe('sess-loaded');
		expect(get(currentSessionId)).toBe('sess-loaded');
		expect(get(currentSessionTitle)).toBe('복원 대화');
		expect(get(sessionProviderId)).toBe('anthropic');
		expect(getMessages()[0].isStreaming).toBe(false);
		expect(getMessages()[0].ragPipelineStep).toBeNull();
	});

	it('메시지 스트리밍, 도구, 스킬, 메모리 이벤트, 오류 상태 액션이 불변하게 갱신된다', () => {
		addMessage({
			id: 'msg-1',
			role: 'assistant',
			content: '',
			timestamp: 100,
			isStreaming: true,
		});

		expect(appendChunk('msg-1', 'Hello')).toBe(true);
		expect(appendChunk('missing', 'No')).toBe(false);
		setMessageRagStep('msg-1', 'generating');
		setMessageSources('msg-1', [{ filePath: 'note.md', chunkText: 'ctx' }]);
		setMessageTokenUsage('msg-1', { inputTokens: 10, outputTokens: 20, totalTokens: 30 });
		addExecutingTool('msg-1', { id: 't1', name: 'read_note' });
		removeExecutingTool('msg-1', 't1');
		addMessageUsedSkill('msg-1', { name: 'skill-a', path: 'skills/a/SKILL.md' });
		addMessageUsedSkill('msg-1', { name: 'skill-a', path: 'skills/a/SKILL.md' });
		addMessageMemoryEvent('msg-1', {
			id: 'mem-1',
			action: 'save',
			scope: 'global',
			entryId: 'entry-1',
			content: 'Fact 1',
			filePath: 'memory/global.md',
		});
		markMemoryEventUndone('msg-1', 'mem-1');
		syncMessageContent('msg-1', 'Hello World');
		setMessageStreaming('msg-1', false);

		const msg = getMessages()[0];
		expect(msg.content).toBe('Hello World');
		expect(msg.isStreaming).toBe(false);
		expect(msg.ragPipelineStep).toBeNull();
		expect(msg.ragSources).toHaveLength(1);
		expect(msg.tokenUsage?.totalTokens).toBe(30);
		expect(msg.executingTools).toEqual([]);
		expect(msg.usedSkills).toHaveLength(1);
		expect(msg.memoryEvents?.[0].undone).toBe(true);

		const prevVer = get(memorySnapshotVersion);
		bumpMemorySnapshotVersion();
		expect(get(memorySnapshotVersion)).toBe(prevVer + 1);

		setMessageError('msg-1', 'Boom');
		expect(getMessages()[0].content).toContain('Boom');
		expect(getMessages()[0].isStreaming).toBe(false);
	});

	it('CLI 에이전트 전용 액션(thinking, activity, rawLog, toolCall, fileEdit, usage)을 갱신한다', () => {
		addMessage({
			id: 'cli-1',
			role: 'assistant',
			content: '',
			timestamp: 200,
			isStreaming: true,
		});

		expect(appendThinking('cli-1', 'step 1')).toBe(true);
		expect(appendThinking('none', 'x')).toBe(false);
		setActivityStatus('cli-1', 'Editing...');
		appendRawLog('cli-1', '{"type":"init"}');
		addCliToolCall('cli-1', { id: 'c1', name: 'Edit', status: 'running', timestamp: 200 });
		updateCliToolCall('cli-1', 'c1', { status: 'completed' });
		addCliFileEdit('cli-1', { id: 'f1', path: 'a.md', action: 'modify', timestamp: 200, beforeContent: 'old' });
		updateCliFileEdit('cli-1', 'f1', { afterContent: 'new' });
		setCliUsage('cli-1', { inputTokens: 5, outputTokens: 7, totalTokens: 12 });

		const msg = get(messages)[0];
		expect(msg.thinking).toBe('step 1');
		expect(msg.activityStatus).toBe('Editing...');
		expect(msg.rawLogs).toEqual(['{"type":"init"}']);
		expect(msg.cliToolCalls?.[0].status).toBe('completed');
		expect(msg.cliFileEdits?.[0].afterContent).toBe('new');
		expect(msg.cliUsage?.totalTokens).toBe(12);
	});
});

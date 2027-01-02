import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
	buildMessages,
	ensureDedupedAttachmentsPresent,
	estimateTokens,
	resolveActiveSystemPrompt,
} from './promptBuilder';
import type { UIChatMessage } from '../../shared/types/chat.types';
import type { ChatSettings } from '../../core/settings/settings.types';

// Mock helpers
vi.mock('../../shared/locales/helpers', () => ({
	t: (key: string) => key
}));
vi.mock('../../shared/debugLogger', () => ({
	debugLogger: {
		logWarn: vi.fn(),
	}
}));
vi.mock('../../core/store/projectStore', () => ({
	getActiveProject: vi.fn(() => ({
		systemPromptId: '1'
	}))
}));

describe('promptBuilder', () => {
	let mockChatSettings: ChatSettings;
	let mockHistory: UIChatMessage[];

	beforeEach(() => {
		mockChatSettings = {
			systemPrompts: [{ id: '1', name: 'Default', content: 'You are a helpful assistant.' }],
			autoSaveHistory: false,
			historyPath: '',
			historyFolderFormat: '',
			sendKey: 'enter',
			quickActions: [],
			inlineTrigger: '/ai',
			enableSelectionMiniIcon: true,
			enableAutocomplete: false,
			autocompletePrompt: '',
			autocompleteContextLength: 1000,
			autocompleteWaitTimeMs: 700,
			memoryMethod: 'turns',
			contextWindowTurns: 10,
			maxContextTokens: 8000,
			temperature: 0.7,
			maxOutputTokens: 1000,
			streaming: true,
			responseLanguage: 'auto',
			agentEnabled: false,
			agentExecutionMode: 'edit',
			agentMaxSteps: 15,
			ttftTimeoutMs: 0,
			interTokenTimeoutMs: 0,
			enablePromptCaching: true,
			geminiExplicitCaching: false,
			reasoningEffort: 'auto',
			reasoningBudgetTokens: 0,
		} as ChatSettings;

		mockHistory = [
			{ id: 'm1', role: 'user', content: 'Hello', isStreaming: false, timestamp: 1 },
			{ id: 'm2', role: 'assistant', content: 'Hi there', isStreaming: false, timestamp: 2 },
		];
	});

	it('should build basic messages with system prompt', () => {
		const messages = buildMessages(mockHistory, 'How are you?', { chat: mockChatSettings });
		expect(messages.length).toBe(4);
		expect(messages[0].role).toBe('system');
		expect(messages[0].content).toContain('You are a helpful assistant.');
		expect(messages[1].role).toBe('user');
		expect(messages[1].content).toBe('Hello');
		expect(messages[2].role).toBe('assistant');
		expect(messages[2].content).toBe('Hi there');
		expect(messages[3].role).toBe('user');
		expect(messages[3].content).toBe('How are you?');
	});

	it('should truncate history based on turns', () => {
		mockChatSettings.contextWindowTurns = 1;
		mockHistory.push(
			{ id: 'm3', role: 'user', content: 'Second question', isStreaming: false, timestamp: 3 },
			{ id: 'm4', role: 'assistant', content: 'Second answer', isStreaming: false, timestamp: 4 }
		);
		const messages = buildMessages(mockHistory, 'Third question', { chat: mockChatSettings });
		// system (1) + 1 turn (2) + current user (1) = 4
		expect(messages.length).toBe(4);
		expect(messages[1].content).toBe('Second question');
	});

	it('should truncate history based on tokens while preserving user-assistant pairs', () => {
		mockChatSettings.memoryMethod = 'tokens';
		mockChatSettings.maxContextTokens = 10; // ~40 characters

		mockHistory = [
			{ id: 'm1', role: 'user', content: 'Very long message that exceeds the limit significantly', isStreaming: false, timestamp: 1 },
			{ id: 'm2', role: 'assistant', content: 'Short ans', isStreaming: false, timestamp: 2 },
		];

		// (m1, m2) 쌍 합계가 예산을 초과하면 고아 assistant를 남기지 않고 과거 턴 전체를 제외
		const messages = buildMessages(mockHistory, 'New question', { chat: mockChatSettings });
		expect(messages.length).toBe(2);
		expect(messages[0].role).toBe('system');
		expect(messages[1].role).toBe('user');
		expect(messages[1].content).toBe('New question');

		// 최근 1쌍만 예산 내인 경우 최근 (user, assistant) 쌍을 온전히 유지
		mockChatSettings.maxContextTokens = 20;
		const twoTurns: UIChatMessage[] = [
			{ id: 'u1', role: 'user', content: 'Older long question '.repeat(3), isStreaming: false, timestamp: 1 },
			{ id: 'a1', role: 'assistant', content: 'Older answer', isStreaming: false, timestamp: 2 },
			{ id: 'u2', role: 'user', content: 'Recent Q', isStreaming: false, timestamp: 3 },
			{ id: 'a2', role: 'assistant', content: 'Recent A', isStreaming: false, timestamp: 4 },
		];
		const paired = buildMessages(twoTurns, 'Follow up', { chat: mockChatSettings });
		expect(paired.map(m => `${m.role}:${m.content}`)).toEqual([
			'system:You are a helpful assistant.',
			'user:Recent Q',
			'assistant:Recent A',
			'user:Follow up',
		]);
	});

	it('tokens 모드에서 직전 턴이 대용량 첨부 때문에 한도를 넘으면 첨부 본문만 제외한 직전 (user, assistant) 쌍을 보존하고 현재 턴 폴백을 복구한다', () => {
		mockChatSettings.memoryMethod = 'tokens';
		mockChatSettings.maxContextTokens = 8000;
		const hugeAttachment = '노'.repeat(10_000); // ~15,000 tokens (> 8000)

		const history: UIChatMessage[] = [
			{
				id: 'u1',
				role: 'user',
				content: '이 노트 요약해줘',
				isStreaming: false,
				timestamp: 1,
				attachments: [{ type: 'file', path: 'big.md', name: 'big.md' }],
			},
			{
				id: 'a1',
				role: 'assistant',
				content: '요약 결과입니다.',
				isStreaming: false,
				timestamp: 2,
			},
		];

		const messages = buildMessages(history, '2번 항목을 더 설명해줘', {
			chat: mockChatSettings,
			turnAttachmentContexts: { u1: hugeAttachment },
			dedupedCurrentAttachmentFallbacks: [{ sourceTurnId: 'u1', text: 'RECOVERED_BIG_NOTE' }],
		});

		expect(messages).toHaveLength(4);
		expect(messages[1].role).toBe('user');
		expect(messages[1].content).toBe('[Attachments: big.md]\n이 노트 요약해줘');
		expect(messages[2].role).toBe('assistant');
		expect(messages[2].content).toBe('요약 결과입니다.');
		expect(String(messages[3].content)).toContain('RECOVERED_BIG_NOTE');
		expect(String(messages[3].content)).toContain('2번 항목을 더 설명해줘');
	});

	it('should exclude <think> blocks when calculating token budget in tokens memoryMethod', () => {
		mockChatSettings.memoryMethod = 'tokens';
		mockChatSettings.maxContextTokens = 20;

		const hugeThink = '<think>' + 'reasoning '.repeat(100) + '</think>\n';
		mockHistory = [
			{ id: 'm1', role: 'user', content: 'Question 1', isStreaming: false, timestamp: 1 },
			{ id: 'm2', role: 'assistant', content: `${hugeThink}Short answer`, isStreaming: false, timestamp: 2 },
		];

		const messages = buildMessages(mockHistory, 'Follow up', { chat: mockChatSettings, providerType: 'openai' });
		expect(messages.some(m => m.role === 'assistant' && m.content === 'Short answer')).toBe(true);
		expect(messages.some(m => m.role === 'user' && m.content === 'Question 1')).toBe(true);
	});

	it('Google 프로바이더에서 동일 모델의 assistant thoughtSignature만 전달하고 모델 전환·타 프로바이더 시 생략한다', () => {
		mockHistory = [
			{ id: 'm1', role: 'user', content: 'Q1', isStreaming: false, timestamp: 1 },
			{
				id: 'm2',
				role: 'assistant',
				content: 'A1',
				model: 'gemini-4-neon',
				thoughtSignature: 'sig-neon',
				isStreaming: false,
				timestamp: 2,
			},
		];

		const sameModel = buildMessages(mockHistory, 'Q2', {
			chat: mockChatSettings,
			providerType: 'google',
			modelId: 'gemini-4-neon',
		});
		expect(sameModel[2].thoughtSignature).toBe('sig-neon');

		const switchedModel = buildMessages(mockHistory, 'Q2', {
			chat: mockChatSettings,
			providerType: 'google',
			modelId: 'gemini-4-carbon',
		});
		expect(switchedModel[2].thoughtSignature).toBeUndefined();

		const otherProvider = buildMessages(mockHistory, 'Q2', {
			chat: mockChatSettings,
			providerType: 'openai',
			modelId: 'gpt-6-astra',
		});
		expect(otherProvider[2].thoughtSignature).toBeUndefined();
	});

	it('DeepSeek 프로바이더에서 동일 모델의 assistant reasoningContent만 전달하고 모델 전환·타 프로바이더 시 생략한다', () => {
		const dsHistory = [
			{ id: 'd1', role: 'user' as const, content: 'Q1', isStreaming: false, timestamp: 1 },
			{
				id: 'd2',
				role: 'assistant' as const,
				content: 'A1',
				model: 'deepseek-v4-pro',
				reasoningContent: 'raw-ds-thought',
				isStreaming: false,
				timestamp: 2,
			},
		];

		const sameModel = buildMessages(dsHistory, 'Q2', {
			chat: mockChatSettings,
			providerType: 'deepseek',
			modelId: 'deepseek-v4-pro',
		});
		expect(sameModel[2].reasoningContent).toBe('raw-ds-thought');

		const switchedModel = buildMessages(dsHistory, 'Q2', {
			chat: mockChatSettings,
			providerType: 'deepseek',
			modelId: 'deepseek-v4-flash',
		});
		expect(switchedModel[2].reasoningContent).toBeUndefined();

		const otherProvider = buildMessages(dsHistory, 'Q2', {
			chat: mockChatSettings,
			providerType: 'openai',
			modelId: 'gpt-6-astra',
		});
		expect(otherProvider[2].reasoningContent).toBeUndefined();
	});

	it('should inject RAG context', () => {
		const ragContext = 'This is a rag context chunk.';
		const messages = buildMessages(mockHistory, 'What does the context say?', {
			chat: mockChatSettings,
			ragContext
		});
		
		const lastMessage = messages[messages.length - 1];
		expect(lastMessage.role).toBe('user');
		expect(lastMessage.content).toContain('<context>');
		expect(lastMessage.content).toContain(ragContext);
		expect(lastMessage.content).toContain('<instruction>');
		expect(lastMessage.content).toContain('User Question: What does the context say?');
	});

	it('should use fallback question when userText is empty with ragContext', () => {
		const ragContext = 'Attached document content.';
		const messages = buildMessages(mockHistory, '', {
			chat: mockChatSettings,
			ragContext
		});
		
		const lastMessage = messages[messages.length - 1];
		expect(lastMessage.content).toContain('User Question: Please review, explain, or summarize the provided context.');
	});

	it('should strip think tags from assistant messages', () => {
		mockHistory = [
			{ id: 'm1', role: 'assistant', content: '<think>Thinking process</think>\nActual response', isStreaming: false, timestamp: 1 }
		];
		const messages = buildMessages(mockHistory, 'Next', { chat: mockChatSettings });
		
		expect(messages[1].content).toBe('Actual response');
	});
	it('should handle auto_summary memory method with summary', () => {
		mockChatSettings.memoryMethod = 'auto_summary';
		mockHistory = [
			{ id: 'm1', role: 'user', content: 'Old question', isStreaming: false, timestamp: 1 },
			{ id: 'm2', role: 'assistant', content: 'Old answer', isStreaming: false, timestamp: 2 },
			{ id: 'm3', role: 'user', content: 'New question', isStreaming: false, timestamp: 3 },
		];
		
		const messages = buildMessages(mockHistory, 'Another question', {
			chat: mockChatSettings,
			summaryUpToMessageId: 'm2',
			sessionSummary: 'Summary of old conversation'
		});
		
		// Should include system prompt (with summary injected), m3, and the new user message.
		expect(messages.length).toBe(3);
		expect(messages[0].role).toBe('system');
		expect(messages[0].content).toContain('Summary of old conversation');
		expect(messages[1].role).toBe('user');
		expect(messages[1].content).toBe('New question');
		expect(messages[2].role).toBe('user');
		expect(messages[2].content).toBe('Another question');
	});

	it('should handle auto_summary when summaryUpToMessageId is not found', () => {
		mockChatSettings.memoryMethod = 'auto_summary';
		mockHistory = [
			{ id: 'm1', role: 'user', content: 'Question', isStreaming: false, timestamp: 1 },
		];
		const messages = buildMessages(mockHistory, 'New question', {
			chat: mockChatSettings,
			summaryUpToMessageId: 'non-existent',
			sessionSummary: 'Summary'
		});
		
		// If not found, it keeps all history
		expect(messages.length).toBe(3); // system, m1, new question
		expect(messages[1].content).toBe('Question');
		expect(messages[0].content).toContain('Summary');
	});

	it('should handle auto_summary when there is no system prompt initially', () => {
		mockChatSettings.memoryMethod = 'auto_summary';
		mockChatSettings.systemPrompts = [];
		const messages = buildMessages([], 'Question', {
			chat: mockChatSettings,
			sessionSummary: 'Summary'
		});
		
		expect(messages[0].role).toBe('system');
		expect(messages[0].content).toContain('Summary');
	});

	it('should truncate RAG context if it exceeds MAX_RAG_CHARS', () => {
		// Generate string > 20000 chars
		const longChunk = 'a'.repeat(10000);
		const ragContext = `${longChunk}\n\n---\n\n${longChunk}\n\n---\n\n${longChunk}`; // 3 chunks, ~30000 chars
		
		const messages = buildMessages([], 'Question', {
			chat: mockChatSettings,
			ragContext
		});
		
		const lastMessage = messages[messages.length - 1];
		expect(lastMessage.content.length).toBeLessThan(25000); // Truncated
		expect(lastMessage.content).toContain('... (Context truncated due to length limits)');
	});

	it('should NOT truncate attachmentContext even if it exceeds MAX_RAG_CHARS and place it in system message', () => {
		const longAttachment = 'b'.repeat(30000); // 30,000 chars > MAX_RAG_CHARS (20000)
		const messages = buildMessages([], 'Question', {
			chat: mockChatSettings,
			attachmentContext: longAttachment,
		});

		const systemMessage = messages[0];
		expect(systemMessage.role).toBe('system');
		expect(systemMessage.content).toContain(longAttachment);
		expect(systemMessage.content).not.toContain('... (Context truncated due to length limits)');
		expect(messages[messages.length - 1].content).toBe('Question');
	});

	it('should place attachmentContext before sessionSummary in system message and keep ragContext in the final user message', () => {
		mockChatSettings.memoryMethod = 'auto_summary';
		const messages = buildMessages([], 'Explain both', {
			chat: mockChatSettings,
			attachmentContext: 'Large attached note content',
			ragContext: 'Dynamic RAG chunk',
			sessionSummary: 'Earlier conversation summary',
		});

		const sysContent = String(messages[0].content);
		const sysPromptIdx = sysContent.indexOf('You are a helpful assistant.');
		const attachmentIdx = sysContent.indexOf('<context>\nLarge attached note content\n</context>');
		const summaryIdx = sysContent.indexOf('[이전 대화 요약]\nEarlier conversation summary');
		expect(sysPromptIdx).toBeGreaterThanOrEqual(0);
		expect(attachmentIdx).toBeGreaterThan(sysPromptIdx);
		expect(summaryIdx).toBeGreaterThan(attachmentIdx);

		const lastUserContent = String(messages[messages.length - 1].content);
		expect(lastUserContent).toContain('<context>\nDynamic RAG chunk\n</context>');
		expect(lastUserContent).toContain('User Question: Explain both');
		expect(lastUserContent).not.toContain('Large attached note content');
	});

	it('should preserve identical system prefix across turn 1 and turn 2 for the same attachmentContext', () => {
		const turn1 = buildMessages([], 'First question', {
			chat: mockChatSettings,
			attachmentContext: 'Shared attached note',
		});
		const turn2 = buildMessages(
			[
				{ id: 'u1', role: 'user', content: 'First question', isStreaming: false, timestamp: 1 },
				{ id: 'a1', role: 'assistant', content: 'First answer', isStreaming: false, timestamp: 2 },
			],
			'Follow-up question',
			{
				chat: mockChatSettings,
				attachmentContext: 'Shared attached note',
			},
		);

		expect(turn1[0]).toEqual(turn2[0]);
	});

	it('should use fallback user question when userText is empty and only attachmentContext is provided', () => {
		const messages = buildMessages([], '   ', {
			chat: mockChatSettings,
			attachmentContext: 'Attached note only',
		});

		expect(messages[0].role).toBe('system');
		expect(messages[0].content).toContain('Attached note only');
		expect(messages[messages.length - 1].content).toBe(
			'Please review, explain, or summarize the provided context.',
		);
	});
	it('should prefix [Attachments: ...] in history user turns when attachments exist', () => {
		const historyWithAtt: UIChatMessage[] = [
			{
				id: 'm1',
				role: 'user',
				content: 'Summarize this file please',
				isStreaming: false,
				timestamp: 1,
				attachments: [
					{ type: 'file', path: 'Docs/Q3_Report.pdf', name: 'Q3_Report.pdf' },
				],
			},
			{ id: 'm2', role: 'assistant', content: 'Here is the summary...', isStreaming: false, timestamp: 2 },
		];

		const messages = buildMessages(historyWithAtt, 'What about section 3?', { chat: mockChatSettings });
		const historyUserMsg = messages.find(m => m.role === 'user' && m.content.toString().includes('Summarize this file'));
		expect(historyUserMsg?.content).toContain('[Attachments: Q3_Report.pdf]\nSummarize this file please');
	});

	it('should preserve literal $ characters in {{activeFile}} and {{title}}', () => {
		mockChatSettings.systemPrompts = [
			{ id: '1', name: 'Default', content: 'Path: {{activeFile}} | Title: {{title}}' }
		];
		const messages = buildMessages([], 'Check note', {
			chat: mockChatSettings,
			activeFilePath: 'Notes/$&/Price_$100.md',
			activeFileTitle: 'Price_$100_$&'
		});
		expect(messages[0].content).toContain('Path: Notes/$&/Price_$100.md | Title: Price_$100_$&');
	});

	it('should format {{date}} and {{time}} as local YYYY-MM-DD and zero-padded HH:mm without window.moment', () => {
		mockChatSettings.systemPrompts = [
			{ id: '1', name: 'Default', content: 'Now: {{date}} {{time}}' }
		];
		const messages = buildMessages([], 'Time check', { chat: mockChatSettings });
		expect(messages[0].content).toMatch(/Now: \d{4}-\d{2}-\d{2} \d{2}:\d{2}/);
	});

	it('should append language hint for newly added response languages (zh-tw, pt, ru)', () => {
		mockChatSettings.responseLanguage = 'zh-tw';
		const messagesZhTw = buildMessages([], 'Hello', { chat: mockChatSettings });
		expect(messagesZhTw[0].content).toContain('Traditional Chinese (繁體中文)');

		mockChatSettings.responseLanguage = 'pt';
		const messagesPt = buildMessages([], 'Hello', { chat: mockChatSettings });
		expect(messagesPt[0].content).toContain('Portuguese (Português)');

		mockChatSettings.responseLanguage = 'ru';
		const messagesRu = buildMessages([], 'Hello', { chat: mockChatSettings });
		expect(messagesRu[0].content).toContain('Russian (Русский)');
	});

	it('should skip empty assistant messages (including think-only messages) in history', () => {
		mockHistory = [
			{ id: '1', role: 'user', content: 'First question', isStreaming: false, timestamp: 1 },
			{ id: '2', role: 'assistant', content: '<think>cancelled mid-thought</think>   ', isStreaming: false, timestamp: 2 },
			{ id: '3', role: 'user', content: 'Second question', isStreaming: false, timestamp: 3 },
			{ id: '4', role: 'assistant', content: 'Valid answer', isStreaming: false, timestamp: 4 },
		];

		const messages = buildMessages(mockHistory, 'Third question', { chat: mockChatSettings });
		expect(messages.some(m => m.role === 'assistant' && String(m.content).trim() === '')).toBe(false);
		expect(messages.filter(m => m.role === 'assistant')).toHaveLength(1);
		expect(messages.find(m => m.role === 'assistant')?.content).toBe('Valid answer');
	});

	it('should truncate a single huge RAG chunk exceeding MAX_RAG_CHARS and respect [N] headers when splitting', () => {
		const singleHugeChunk = `[1] (출처: huge.md)\nPart A\n\n---\n\n${'x'.repeat(25000)}`;
		const messages = buildMessages([], 'Question', {
			chat: mockChatSettings,
			ragContext: singleHugeChunk,
		});

		const lastMessage = messages[messages.length - 1];
		expect((lastMessage.content as string).length).toBeLessThan(22000);
		expect(lastMessage.content).toContain('Part A\n\n---\n\n');
		expect(lastMessage.content).toContain('... (Context truncated due to length limits)');
	});

	it('should inject sessionSummary into system prompt in turns mode when isContextSummary was scrolled out', () => {
		mockChatSettings.memoryMethod = 'turns';
		mockChatSettings.contextWindowTurns = 1;
		mockHistory = [
			{ id: 'sum-1', role: 'user', content: 'Compressed summary', isContextSummary: true, isStreaming: false, timestamp: 1 },
			{ id: 'u1', role: 'user', content: 'Recent Q', isStreaming: false, timestamp: 2 },
			{ id: 'a1', role: 'assistant', content: 'Recent A', isStreaming: false, timestamp: 3 },
		];

		const messages = buildMessages(mockHistory, 'Follow up', {
			chat: mockChatSettings,
			sessionSummary: 'Manual summary preserved across turns',
		});

		expect(messages[0].role).toBe('system');
		expect(messages[0].content).toContain('Manual summary preserved across turns');
	});

	it('턴별 첨부(turnAttachmentContexts/currentAttachmentContext) 및 explicitSkillsContext를 user 메시지에 주입해 멀티턴 프리픽스를 고정한다', () => {
		const turn1 = buildMessages([], '파일 A 요약', {
			chat: mockChatSettings,
			currentAttachmentContext: 'FILE_A_CONTENT',
			explicitSkillsContext: '<active_skills>\nSKILL_BODY\n</active_skills>',
		});
		expect(String(turn1[0].content)).not.toContain('FILE_A_CONTENT');
		expect(String(turn1[0].content)).not.toContain('SKILL_BODY');
		expect(String(turn1[1].content)).toContain('FILE_A_CONTENT');
		expect(String(turn1[1].content)).toContain('SKILL_BODY');

		const history: UIChatMessage[] = [
			{
				id: 'u1',
				role: 'user',
				content: '파일 A 요약',
				isStreaming: false,
				timestamp: 1,
				attachments: [{ type: 'file', path: 'A.md', name: 'A.md' }],
			},
			{ id: 'a1', role: 'assistant', content: 'A 요약 완료', isStreaming: false, timestamp: 2 },
		];
		const turn2 = buildMessages(history, '추가 질문', {
			chat: mockChatSettings,
			turnAttachmentContexts: { u1: 'FILE_A_CONTENT' },
		});
		const turn3 = buildMessages(
			[
				...history,
				{ id: 'u2', role: 'user', content: '추가 질문', isStreaming: false, timestamp: 3 },
				{ id: 'a2', role: 'assistant', content: '추가 답변', isStreaming: false, timestamp: 4 },
			],
			'파일 B 비교',
			{
				chat: mockChatSettings,
				turnAttachmentContexts: { u1: 'FILE_A_CONTENT' },
				currentAttachmentContext: 'FILE_B_CONTENT',
			},
		);

		// turn2와 turn3의 앞쪽 프리픽스(system, u1, a1)가 바이트 단위로 동일해야 함
		expect(turn3[0]).toEqual(turn2[0]);
		expect(turn3[1]).toEqual(turn2[1]);
		expect(turn3[2]).toEqual(turn2[2]);
		expect(String(turn3[0].content)).not.toContain('FILE_B_CONTENT');
		expect(String(turn3[turn3.length - 1].content)).toContain('FILE_B_CONTENT');
	});

	it('Turn 1과 Turn 2의 동일 첨부 user 메시지가 바이트 단위로 일치해 2턴차 프리픽스 캐시를 유지한다', () => {
		const turn1 = buildMessages([], '파일 A 요약', {
			chat: mockChatSettings,
			currentAttachmentContext: 'FILE_A_CONTENT',
		});
		const turn2 = buildMessages(
			[
				{
					id: 'u1',
					role: 'user',
					content: '파일 A 요약',
					isStreaming: false,
					timestamp: 1,
					attachments: [{ type: 'file', path: 'A.md', name: 'A.md' }],
				},
				{ id: 'a1', role: 'assistant', content: 'A 요약 완료', isStreaming: false, timestamp: 2 },
			],
			'후속 질문',
			{
				chat: mockChatSettings,
				turnAttachmentContexts: { u1: 'FILE_A_CONTENT' },
			},
		);

		expect(turn2[0]).toEqual(turn1[0]);
		expect(turn2[1]).toEqual(turn1[1]);
	});

	it('currentAttachmentContext는 MAX_RAG_CHARS로 절단하지 않고 ragContext와 함께 user 메시지에 결합한다', () => {
		const bigCurrentAtt = 'c'.repeat(25_000);
		const messages = buildMessages([], '분석해줘', {
			chat: mockChatSettings,
			currentAttachmentContext: bigCurrentAtt,
			ragContext: 'RAG_SNIPPET',
		});

		const lastUser = String(messages[messages.length - 1].content);
		expect(lastUser).toContain(bigCurrentAtt);
		expect(lastUser).toContain('RAG_SNIPPET');
		expect(lastUser).toContain('---');
	});

	it('tokens 모드에서 과거 첨부 턴이 탈락하면 dedupedCurrentAttachmentFallbacks를 현재 턴에 폴백 주입한다', () => {
		mockChatSettings.memoryMethod = 'tokens';
		mockChatSettings.maxContextTokens = 50;
		const history: UIChatMessage[] = [
			{
				id: 'u1',
				role: 'user',
				content: '오래된 질문',
				isStreaming: false,
				timestamp: 1,
				attachments: [{ type: 'file', path: 'spec.md', name: 'spec.md' }],
			},
			{ id: 'a1', role: 'assistant', content: 'x'.repeat(500), isStreaming: false, timestamp: 2 },
		];

		const messages = buildMessages(history, 'spec 다시 봐줘', {
			chat: mockChatSettings,
			turnAttachmentContexts: { u1: 'SPEC_BODY_V1' },
			dedupedCurrentAttachmentFallbacks: [{ sourceTurnId: 'u1', text: 'SPEC_BODY_V1' }],
		});

		const lastUser = String(messages[messages.length - 1].content);
		expect(lastUser).toContain('SPEC_BODY_V1');
		expect(lastUser).toContain('spec 다시 봐줘');
	});

	it('과거 첨부 턴이 윈도우 안에 남아있으면 폴백을 주입하지 않아 프리픽스가 바이트 단위로 동일하다', () => {
		const history: UIChatMessage[] = [
			{
				id: 'u1',
				role: 'user',
				content: '파일 요약',
				isStreaming: false,
				timestamp: 1,
				attachments: [{ type: 'file', path: 'spec.md', name: 'spec.md' }],
			},
			{ id: 'a1', role: 'assistant', content: '요약 완료', isStreaming: false, timestamp: 2 },
		];

		const withoutFallback = buildMessages(history, '후속 질문', {
			chat: mockChatSettings,
			turnAttachmentContexts: { u1: 'SPEC_BODY_V1' },
		});
		const withFallback = buildMessages(history, '후속 질문', {
			chat: mockChatSettings,
			turnAttachmentContexts: { u1: 'SPEC_BODY_V1' },
			dedupedCurrentAttachmentFallbacks: [{ sourceTurnId: 'u1', text: 'SPEC_BODY_V1' }],
		});

		expect(withFallback).toEqual(withoutFallback);
	});

	it('ensureDedupedAttachmentsPresent()는 일반 문자열, 기존 context 블록, 멀티모달 배열에 누락 첨부를 복구한다', () => {
		const fallbacks = [{ sourceTurnId: 'u1', text: 'MISSING_SPEC' }];

		// 일반 문자열
		const plain = ensureDedupedAttachmentsPresent(
			[{ role: 'user', content: '질문' }],
			fallbacks,
		);
		expect(String(plain[0].content)).toContain('<context>\nMISSING_SPEC\n</context>');
		expect(String(plain[0].content)).toContain('질문');

		// 기존 <context> 블록
		const withCtx = ensureDedupedAttachmentsPresent(
			[{ role: 'user', content: '<context>\nRAG_ONLY\n</context>\n\nUser Question: 질문' }],
			fallbacks,
		);
		expect(String(withCtx[0].content)).toContain('MISSING_SPEC\n\n---\n\nRAG_ONLY');

		// 멀티모달 배열
		const multimodal = ensureDedupedAttachmentsPresent(
			[{
				role: 'user',
				content: [
					{ type: 'text', text: '이미지 질문' },
					{ type: 'image_url', image_url: { url: 'data:image/png;base64,AAA' } },
				],
			}],
			fallbacks,
		);
		expect(Array.isArray(multimodal[0].content)).toBe(true);
		const parts = multimodal[0].content as Array<{ type: string; text?: string }>;
		expect(parts[0].text).toContain('MISSING_SPEC');
		expect(parts[0].text).toContain('이미지 질문');
		expect(parts[1].type).toBe('image_url');

		// 이미 존재하면 원본 참조 유지
		const present = [{ role: 'user' as const, content: 'MISSING_SPEC 있음' }];
		expect(ensureDedupedAttachmentsPresent(present, fallbacks)).toBe(present);
	});
});

describe('resolveActiveSystemPrompt', () => {
	const prompts = [
		{ id: 'first', name: 'First', content: 'First content' },
		{ id: 'second', name: 'Second', content: 'Second content' },
	];

	it('returns matching prompt when preferredId exists', () => {
		expect(resolveActiveSystemPrompt(prompts, 'second')).toEqual(prompts[1]);
	});

	it('falls back to first prompt when preferredId is empty string (auto) or undefined', () => {
		expect(resolveActiveSystemPrompt(prompts, '')).toEqual(prompts[0]);
		expect(resolveActiveSystemPrompt(prompts, undefined)).toEqual(prompts[0]);
	});

	it('falls back to first prompt when preferredId references a deleted prompt', () => {
		expect(resolveActiveSystemPrompt(prompts, 'deleted-id')).toEqual(prompts[0]);
	});

	it('returns undefined when systemPrompts array is empty or undefined', () => {
		expect(resolveActiveSystemPrompt([], 'first')).toBeUndefined();
		expect(resolveActiveSystemPrompt(undefined, 'first')).toBeUndefined();
	});
});

describe('estimateTokens', () => {
	it('should estimate English text at ~4 chars per token', () => {
		const text = 'This is a test message.'; // 23 chars
		// cjkCount = 0, otherCount = 23
		// tokens = 23 * 0.25 = 5.75 -> Math.ceil(5.75) = 6
		expect(estimateTokens(text)).toBe(6);
	});

	it('should estimate Korean text at ~1.5 tokens per char', () => {
		const text = '안녕하세요'; // 5 chars
		// cjkCount = 5, otherCount = 0
		// tokens = 5 * 1.5 = 7.5 -> Math.ceil(7.5) = 8
		expect(estimateTokens(text)).toBe(8);
	});

	it('should estimate mixed text correctly', () => {
		const text = '안녕하세요 Hello'; // 5 CJK chars, 6 other chars (space + 'Hello')
		// tokens = (5 * 1.5) + (6 * 0.25) = 7.5 + 1.5 = 9
		expect(estimateTokens(text)).toBe(9);
	});

	it('should return 0 for empty string', () => {
		expect(estimateTokens('')).toBe(0);
	});
});

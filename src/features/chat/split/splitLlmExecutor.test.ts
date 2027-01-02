import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { DEFAULT_SETTINGS } from '../../../core/settings/defaultSettings';
import { debugLogger } from '../../../shared/debugLogger';
import { t } from '../../../shared/locales/helpers';
import type { LLMProviderConfig } from '../../../shared/types/settings.types';
import type { SharedTurnContext } from '../utils/contextBuilder';
import { executeSplitSlotCall, SPLIT_CHUNK_BATCH_INTERVAL_MS } from './splitLlmExecutor';
import * as providerFactory from '../../../core/llm-providers/index';

function makeSharedContext(overrides?: Partial<SharedTurnContext>): SharedTurnContext {
	return {
		attachmentContext: '',
		multimodalImages: [],
		failedAttachments: [],
		ragContext: undefined,
		ragChunksForLog: undefined,
		activeFilePath: undefined,
		activeFileTitle: undefined,
		attachments: [],
		ragSkipReason: 'disabled',
		historyTurnsUsed: 0,
		summaryApplied: false,
		historyAttachmentsRestored: 0,
		...overrides,
	};
}

describe('splitLlmExecutor', () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});

	afterEach(() => {
		vi.useRealTimers();
		vi.restoreAllMocks();
	});

	it('스트리밍 청크를 50ms 단위로 배칭해 플러시하고 메트릭·think 블록을 반환한다', async () => {
		const streamMock = vi.fn().mockImplementation(async (_msgs, options, onChunk) => {
			expect(options.temperature).toBe(0.2);
			onChunk('<think>추론</think>');
			onChunk('안녕');
			onChunk('하세요!');
			await vi.advanceTimersByTimeAsync(SPLIT_CHUNK_BATCH_INTERVAL_MS + 10);
			onChunk(' 반갑습니다.');
			return {
				usage: { inputTokens: 15, outputTokens: 25, totalTokens: 40 },
				finishReason: 'stop',
			};
		});

		vi.spyOn(providerFactory, 'createProvider').mockReturnValue({
			providerId: 'openai',
			listModels: vi.fn(),
			chat: vi.fn(),
			stream: streamMock,
			embed: vi.fn(),
		});

		const providerConfig: LLMProviderConfig = {
			id: 'p1',
			type: 'openai',
			credential: 'sk-test',
			availableModels: ['gpt-4o'],
			isVerified: true,
		};

		const flushed: string[] = [];
		const onFirstToken = vi.fn();

		const result = await executeSplitSlotCall({
			slot: {
				slotId: 's1',
				label: 'A',
				providerId: 'p1',
				modelId: 'gpt-4o',
				temperatureOverride: 0.2,
			},
			providerConfig,
			userText: '인사해줘',
			history: [],
			sharedContext: makeSharedContext(),
			chatSettings: { ...DEFAULT_SETTINGS.chat, streaming: true },
			onChunkFlush: (delta) => flushed.push(delta),
			onFirstToken,
		});

		expect(flushed).toEqual(['<think>추론</think>안녕하세요!', ' 반갑습니다.']);
		expect(onFirstToken).toHaveBeenCalledTimes(1);
		expect(result.content).toBe('안녕하세요! 반갑습니다.');
		expect(result.thinking).toBe('추론');
		expect(result.tokenUsage?.totalTokens).toBe(40);
		expect(result.hasTokenLimitBeenHit).toBe(false);
		expect(result.metrics.durationMs).toBeGreaterThanOrEqual(1);
		expect(result.metrics.tokensPerSecond).toBeGreaterThan(0);
	});

	it('CLI 프로바이더와 Vision 미지원 프로바이더(이미지 첨부 시)를 차단한다', async () => {
		await expect(
			executeSplitSlotCall({
				slot: { slotId: 's1', label: 'A', providerId: 'cli', modelId: 'claude' },
				providerConfig: {
					id: 'cli',
					type: 'cli-claude-code',
					credential: '',
					availableModels: ['claude'],
					isVerified: true,
				},
				userText: 'hello',
				history: [],
				sharedContext: makeSharedContext(),
				chatSettings: DEFAULT_SETTINGS.chat,
				onChunkFlush: vi.fn(),
			}),
		).rejects.toThrow(/CLI/);

		await expect(
			executeSplitSlotCall({
				slot: { slotId: 's2', label: 'B', providerId: 'ds', modelId: 'deepseek-chat' },
				providerConfig: {
					id: 'ds',
					type: 'deepseek',
					credential: 'sk-ds',
					availableModels: ['deepseek-chat'],
					isVerified: true,
				},
				userText: '이미지 설명해줘',
				history: [],
				sharedContext: makeSharedContext({ multimodalImages: ['data:image/png;base64,abc'] }),
				chatSettings: DEFAULT_SETTINGS.chat,
				onChunkFlush: vi.fn(),
			}),
		).rejects.toThrow();
	});

	it('non-streaming 모드에서도 정상 실행되고 완료 메트릭을 계산한다', async () => {
		const chatMock = vi.fn().mockResolvedValue({
			content: '단일 응답 결과',
			usage: { inputTokens: 5, outputTokens: 10, totalTokens: 15 },
			finishReason: 'stop',
		});

		vi.spyOn(providerFactory, 'createProvider').mockReturnValue({
			providerId: 'openai',
			listModels: vi.fn(),
			chat: chatMock,
			stream: vi.fn(),
			embed: vi.fn(),
		});

		const flushed: string[] = [];
		const result = await executeSplitSlotCall({
			slot: { slotId: 's1', label: 'A', providerId: 'p1', modelId: 'gpt-4o' },
			providerConfig: {
				id: 'p1',
				type: 'openai',
				credential: 'sk-test',
				availableModels: ['gpt-4o'],
				isVerified: true,
			},
			userText: '테스트',
			history: [],
			sharedContext: makeSharedContext(),
			chatSettings: { ...DEFAULT_SETTINGS.chat, streaming: false },
			onChunkFlush: (delta) => flushed.push(delta),
		});

		expect(flushed).toEqual(['단일 응답 결과']);
		expect(result.content).toBe('단일 응답 결과');
		expect(result.tokenUsage?.totalTokens).toBe(15);
	});

	it('스트리밍 중 오류와 AbortError 발생 시 stopReason을 error/aborted로 로깅하고 예외를 전파한다', async () => {
		const logRespSpy = vi.spyOn(debugLogger, 'logResponse');

		// 1) 일반 스트리밍 오류
		vi.spyOn(providerFactory, 'createProvider').mockReturnValue({
			providerId: 'openai',
			listModels: vi.fn(),
			chat: vi.fn(),
			stream: vi.fn().mockRejectedValue(new Error('Upstream 500')),
			embed: vi.fn(),
		});

		const baseParams = {
			slot: { slotId: 's1', label: 'A', providerId: 'p1', modelId: 'gpt-4o' },
			providerConfig: {
				id: 'p1',
				type: 'openai' as const,
				credential: 'sk-test',
				availableModels: ['gpt-4o'],
				isVerified: true,
			},
			userText: '에러 테스트',
			history: [],
			sharedContext: makeSharedContext(),
			chatSettings: { ...DEFAULT_SETTINGS.chat, streaming: true },
			onChunkFlush: vi.fn(),
		};

		await expect(executeSplitSlotCall(baseParams)).rejects.toThrow('Upstream 500');
		expect(logRespSpy).toHaveBeenCalledWith(
			expect.any(String),
			expect.objectContaining({ stopReason: 'error' }),
		);

		// 2) AbortError 중단
		logRespSpy.mockClear();
		const ac = new AbortController();
		ac.abort();
		const abortErr = new Error('Aborted');
		abortErr.name = 'AbortError';
		vi.spyOn(providerFactory, 'createProvider').mockReturnValue({
			providerId: 'openai',
			listModels: vi.fn(),
			chat: vi.fn(),
			stream: vi.fn().mockRejectedValue(abortErr),
			embed: vi.fn(),
		});

		await expect(executeSplitSlotCall({ ...baseParams, signal: ac.signal })).rejects.toThrow('Aborted');
		expect(logRespSpy).toHaveBeenCalledWith(
			expect.any(String),
			expect.objectContaining({ stopReason: 'aborted' }),
		);
	});

	it('finishReason이 length이면 토큰 한도 도달 경고를 추가하고, 빈 응답 폴백을 정확히 구분한다', async () => {
		const providerConfig: LLMProviderConfig = {
			id: 'p1',
			type: 'openai',
			credential: 'sk-test',
			availableModels: ['gpt-4o'],
			isVerified: true,
		};

		// 1) 본문이 있는 상태에서 finishReason='length'
		vi.spyOn(providerFactory, 'createProvider').mockReturnValue({
			providerId: 'openai',
			listModels: vi.fn(),
			chat: vi.fn().mockResolvedValue({
				content: '부분 답변입니다.',
				finishReason: 'length',
				usage: { inputTokens: 10, outputTokens: 100, totalTokens: 110 },
			}),
			stream: vi.fn(),
			embed: vi.fn(),
		});

		const truncated = await executeSplitSlotCall({
			slot: { slotId: 's1', label: 'A', providerId: 'p1', modelId: 'gpt-4o' },
			providerConfig,
			userText: '길게 설명해줘',
			history: [],
			sharedContext: makeSharedContext(),
			chatSettings: { ...DEFAULT_SETTINGS.chat, streaming: false },
			onChunkFlush: vi.fn(),
		});
		expect(truncated.hasTokenLimitBeenHit).toBe(true);
		expect(truncated.content).toContain('부분 답변입니다.');
		expect(truncated.content).toContain(t('uiMessages.tokenLimitHitWarning'));

		// 2) 빈 응답 + 일반 종료
		vi.spyOn(providerFactory, 'createProvider').mockReturnValue({
			providerId: 'openai',
			listModels: vi.fn(),
			chat: vi.fn().mockResolvedValue({ content: '<think>생각만 함</think>', finishReason: 'stop' }),
			stream: vi.fn(),
			embed: vi.fn(),
		});
		const emptyNormal = await executeSplitSlotCall({
			slot: { slotId: 's1', label: 'A', providerId: 'p1', modelId: 'gpt-4o' },
			providerConfig,
			userText: '질문',
			history: [],
			sharedContext: makeSharedContext(),
			chatSettings: { ...DEFAULT_SETTINGS.chat, streaming: false },
			onChunkFlush: vi.fn(),
		});
		expect(emptyNormal.hasTokenLimitBeenHit).toBe(false);
		expect(emptyNormal.content).toBe(t('settings.chat.emptyResponseFallback'));

		// 3) 빈 응답 + 토큰 한도 초과
		vi.spyOn(providerFactory, 'createProvider').mockReturnValue({
			providerId: 'openai',
			listModels: vi.fn(),
			chat: vi.fn().mockResolvedValue({ content: '', finishReason: 'length' }),
			stream: vi.fn(),
			embed: vi.fn(),
		});
		const emptyTokenLimit = await executeSplitSlotCall({
			slot: { slotId: 's1', label: 'A', providerId: 'p1', modelId: 'gpt-4o' },
			providerConfig,
			userText: '질문',
			history: [],
			sharedContext: makeSharedContext(),
			chatSettings: { ...DEFAULT_SETTINGS.chat, streaming: false },
			onChunkFlush: vi.fn(),
		});
		expect(emptyTokenLimit.hasTokenLimitBeenHit).toBe(true);
		expect(emptyTokenLimit.content).toBe(t('uiMessages.emptyResponseTokenLimit'));
	});

	it('멀티모달 이미지 첨부 시 Vision 지원 프로바이더에 이미지 파트를 주입해 호출한다', async () => {
		const chatMock = vi.fn().mockResolvedValue({
			content: '이미지 설명입니다.',
			finishReason: 'stop',
		});
		vi.spyOn(providerFactory, 'createProvider').mockReturnValue({
			providerId: 'openai',
			listModels: vi.fn(),
			chat: chatMock,
			stream: vi.fn(),
			embed: vi.fn(),
		});

		await executeSplitSlotCall({
			slot: { slotId: 's1', label: 'A', providerId: 'p1', modelId: 'gpt-4o' },
			providerConfig: {
				id: 'p1',
				type: 'openai',
				credential: 'sk-test',
				availableModels: ['gpt-4o'],
				isVerified: true,
			},
			userText: '이 사진이 뭐야?',
			history: [],
			sharedContext: makeSharedContext({
				multimodalImages: ['data:image/png;base64,iVBORw0KGgo='],
			}),
			chatSettings: { ...DEFAULT_SETTINGS.chat, streaming: false },
			onChunkFlush: vi.fn(),
		});

		expect(chatMock).toHaveBeenCalledTimes(1);
		const sentMsgs = chatMock.mock.calls[0][0] as Array<{ role: string; content: unknown }>;
		const lastUserMsg = sentMsgs.filter((m) => m.role === 'user').pop();
		expect(lastUserMsg).toBeDefined();
		expect(Array.isArray(lastUserMsg?.content)).toBe(true);
		const parts = lastUserMsg?.content as Array<{ type: string; image_url?: { url: string } }>;
		expect(parts.some((p) => p.type === 'image_url' && p.image_url?.url === 'data:image/png;base64,iVBORw0KGgo=')).toBe(
			true,
		);
	});

	it('reasoningEffort가 auto이면 reasoning 옵션을 생략하고, 설정 시 chatOptions.reasoning을 전달한다', async () => {
		const chatMock = vi.fn().mockResolvedValue({ content: 'OK', finishReason: 'stop' });
		vi.spyOn(providerFactory, 'createProvider').mockReturnValue({
			providerId: 'openai',
			listModels: vi.fn(),
			chat: chatMock,
			stream: vi.fn(),
			embed: vi.fn(),
		});

		const providerConfig: LLMProviderConfig = {
			id: 'p1',
			type: 'openai',
			credential: 'sk-test',
			availableModels: ['o3'],
			isVerified: true,
		};

		await executeSplitSlotCall({
			slot: { slotId: 's1', label: 'A', providerId: 'p1', modelId: 'o3' },
			providerConfig,
			userText: 'hi',
			history: [],
			sharedContext: makeSharedContext(),
			chatSettings: { ...DEFAULT_SETTINGS.chat, streaming: false, reasoningEffort: 'auto' },
			onChunkFlush: vi.fn(),
		});
		expect(chatMock.mock.calls[0][1].reasoning).toBeUndefined();

		chatMock.mockClear();
		await executeSplitSlotCall({
			slot: { slotId: 's1', label: 'A', providerId: 'p1', modelId: 'o3' },
			providerConfig,
			userText: 'hi',
			history: [],
			sharedContext: makeSharedContext(),
			chatSettings: {
				...DEFAULT_SETTINGS.chat,
				streaming: false,
				reasoningEffort: 'high',
				reasoningBudgetTokens: 12000,
			},
			onChunkFlush: vi.fn(),
		});
		expect(chatMock.mock.calls[0][1].reasoning).toEqual({
			effort: 'high',
			budgetTokens: 12000,
		});
	});

	it('Groq 비전 모델은 이미지를 허용하고 Groq 텍스트 전용 모델은 비전 미지원 에러를 던진다', async () => {
		const chatMock = vi.fn().mockResolvedValue({ content: 'Groq vision OK', finishReason: 'stop' });
		vi.spyOn(providerFactory, 'createProvider').mockReturnValue({
			providerId: 'groq-1',
			listModels: vi.fn(),
			chat: chatMock,
			stream: vi.fn(),
			embed: vi.fn(),
		});

		const groqConfig: LLMProviderConfig = {
			id: 'groq-1',
			type: 'groq',
			credential: 'gsk-test',
			availableModels: ['qwen/qwen3.8-27b', 'llama-3.3-70b-versatile'],
			isVerified: true,
		};

		await executeSplitSlotCall({
			slot: { slotId: 's1', label: 'Groq', providerId: 'groq-1', modelId: 'qwen/qwen3.8-27b' },
			providerConfig: groqConfig,
			userText: 'describe',
			history: [],
			sharedContext: makeSharedContext({
				multimodalImages: ['data:image/png;base64,iVBORw0KGgo='],
			}),
			chatSettings: { ...DEFAULT_SETTINGS.chat, streaming: false },
			onChunkFlush: vi.fn(),
		});
		expect(chatMock).toHaveBeenCalledTimes(1);

		await expect(
			executeSplitSlotCall({
				slot: { slotId: 's1', label: 'Groq', providerId: 'groq-1', modelId: 'llama-3.3-70b-versatile' },
				providerConfig: groqConfig,
				userText: 'describe',
				history: [],
				sharedContext: makeSharedContext({
					multimodalImages: ['data:image/png;base64,iVBORw0KGgo='],
				}),
				chatSettings: { ...DEFAULT_SETTINGS.chat, streaming: false },
				onChunkFlush: vi.fn(),
			}),
		).rejects.toThrow();
	});

	it('턴별 첨부 필드가 있으면 user 메시지에 인라인 주입하고 예산 초과 시 오래된 턴을 제거한다', async () => {
		const chatMock = vi.fn().mockResolvedValue({ content: 'Split OK', finishReason: 'stop' });
		vi.spyOn(providerFactory, 'createProvider').mockReturnValue({
			providerId: 'local-1',
			listModels: vi.fn(),
			chat: chatMock,
			stream: vi.fn(),
			embed: vi.fn(),
		});

		const warnSpy = vi.spyOn(debugLogger, 'logWarn');
		const localConfig: LLMProviderConfig = {
			id: 'local-1',
			type: 'ollama',
			credential: '',
			availableModels: ['custom-small'],
			isVerified: true,
		};

		await executeSplitSlotCall({
			slot: { slotId: 's1', label: 'Local', providerId: 'local-1', modelId: 'custom-small' },
			providerConfig: localConfig,
			userText: '최신 질문',
			history: [
				{ id: 'old-u', role: 'user', content: 'x'.repeat(50_000), isStreaming: false, timestamp: 1 },
				{ id: 'old-a', role: 'assistant', content: 'y'.repeat(50_000), isStreaming: false, timestamp: 2 },
			],
			sharedContext: makeSharedContext({
				currentTurnAttachmentContext: 'CURRENT_ATT_TEXT',
				historyTurnAttachmentContexts: {},
			}),
			chatSettings: { ...DEFAULT_SETTINGS.chat, streaming: false, memoryMethod: 'turns', contextWindowTurns: 10 },
			onChunkFlush: vi.fn(),
		});

		const sent = chatMock.mock.calls[0][0] as Array<{ role: string; content: string }>;
		expect(String(sent[0].content)).not.toContain('CURRENT_ATT_TEXT');
		expect(String(sent[sent.length - 1].content)).toContain('CURRENT_ATT_TEXT');
		expect(sent.some((m) => String(m.content).includes('xxxx'))).toBe(false);
		expect(warnSpy).toHaveBeenCalled();
	});

	it('프루닝으로 과거 첨부 턴이 제거되면 멀티모달 현재 user 메시지에 dedupedCurrentAttachmentFallbacks를 복구 주입한다', async () => {
		const chatMock = vi.fn().mockResolvedValue({
			content: 'done',
			usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
		});
		vi.spyOn(providerFactory, 'createProvider').mockReturnValue({
			providerId: 'local-1',
			listModels: vi.fn(),
			chat: chatMock,
			stream: vi.fn(),
			embed: vi.fn(),
		});

		const localConfig: LLMProviderConfig = {
			id: 'local-1',
			type: 'ollama',
			credential: '',
			availableModels: ['custom-small'],
			isVerified: true,
		};

		await executeSplitSlotCall({
			slot: { slotId: 's1', label: 'Local', providerId: 'local-1', modelId: 'custom-small' },
			providerConfig: localConfig,
			userText: '이미지랑 spec 확인해줘',
			history: [
				{ id: 'old-u', role: 'user', content: 'x'.repeat(50_000), isStreaming: false, timestamp: 1 },
				{ id: 'old-a', role: 'assistant', content: 'y'.repeat(50_000), isStreaming: false, timestamp: 2 },
			],
			sharedContext: makeSharedContext({
				currentTurnAttachmentContext: '',
				historyTurnAttachmentContexts: { 'old-u': 'SPEC_SPLIT_FALLBACK' },
				dedupedCurrentAttachmentFallbacks: [{ sourceTurnId: 'old-u', text: 'SPEC_SPLIT_FALLBACK' }],
				multimodalImages: ['data:image/png;base64,AAAA'],
			}),
			chatSettings: { ...DEFAULT_SETTINGS.chat, streaming: false, memoryMethod: 'turns', contextWindowTurns: 10 },
			onChunkFlush: vi.fn(),
		});

		const sent = chatMock.mock.calls[0][0] as Array<{ role: string; content: string | Array<{ type: string; text?: string }> }>;
		const lastUserContent = sent[sent.length - 1].content;
		expect(Array.isArray(lastUserContent)).toBe(true);
		const parts = lastUserContent as Array<{ type: string; text?: string }>;
		expect(parts[0].text).toContain('SPEC_SPLIT_FALLBACK');
		expect(parts[0].text).toContain('이미지랑 spec 확인해줘');
		expect(parts[1].type).toBe('image_url');
	});

	it('물리 한도를 초과하는 현재 턴 첨부는 하드 절단하고 멀티모달 이미지·질문을 보존한다', async () => {
		const chatMock = vi.fn().mockResolvedValue({
			content: 'done',
			usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
		});
		vi.spyOn(providerFactory, 'createProvider').mockReturnValue({
			providerId: 'local-1',
			listModels: vi.fn(),
			chat: chatMock,
			stream: vi.fn(),
			embed: vi.fn(),
		});

		const localConfig: LLMProviderConfig = {
			id: 'local-1',
			type: 'ollama',
			credential: '',
			availableModels: ['custom-small'],
			isVerified: true,
		};

		const hugeAtt = '가'.repeat(40_000);
		await executeSplitSlotCall({
			slot: { slotId: 's1', label: 'Local', providerId: 'local-1', modelId: 'custom-small' },
			providerConfig: localConfig,
			userText: '핵심 요약',
			history: [],
			sharedContext: makeSharedContext({
				currentTurnAttachmentContext: hugeAtt,
				historyTurnAttachmentContexts: {},
				multimodalImages: ['data:image/png;base64,AAAA'],
			}),
			chatSettings: { ...DEFAULT_SETTINGS.chat, streaming: false, memoryMethod: 'turns', contextWindowTurns: 10 },
			onChunkFlush: vi.fn(),
		});

		const sent = chatMock.mock.calls[0][0] as Array<{ role: string; content: string | Array<{ type: string; text?: string }> }>;
		const parts = sent[sent.length - 1].content as Array<{ type: string; text?: string }>;
		expect(parts[0].text).toContain('핵심 요약');
		expect(parts[0].text).toContain('[... truncated to fit model context limit ...]');
		expect((parts[0].text ?? '').length).toBeLessThan(hugeAtt.length);
		expect(parts[1].type).toBe('image_url');
	});

	it('auto_summary 설정 시 Split 슬롯 실행은 contextWindowTurns(turns 모드)로 폴백해 오래된 턴을 제외한다', async () => {
		const chatMock = vi.fn().mockResolvedValue({ content: 'ok', finishReason: 'stop' });
		vi.spyOn(providerFactory, 'createProvider').mockReturnValue({
			providerId: 'openai',
			listModels: vi.fn(),
			chat: chatMock,
			stream: vi.fn(),
			embed: vi.fn(),
		});

		await executeSplitSlotCall({
			slot: { slotId: 's1', label: 'A', providerId: 'p1', modelId: 'gpt-4o' },
			providerConfig: {
				id: 'p1',
				type: 'openai',
				credential: 'sk-test',
				availableModels: ['gpt-4o'],
				isVerified: true,
			},
			userText: 'q4',
			history: [
				{ id: 'u1', role: 'user', content: 'q1', isStreaming: false, timestamp: 1 },
				{ id: 'a1', role: 'assistant', content: 'a1', isStreaming: false, timestamp: 2 },
				{ id: 'u2', role: 'user', content: 'q2', isStreaming: false, timestamp: 3 },
				{ id: 'a2', role: 'assistant', content: 'a2', isStreaming: false, timestamp: 4 },
				{ id: 'u3', role: 'user', content: 'q3', isStreaming: false, timestamp: 5 },
				{ id: 'a3', role: 'assistant', content: 'a3', isStreaming: false, timestamp: 6 },
			],
			sharedContext: makeSharedContext(),
			chatSettings: {
				...DEFAULT_SETTINGS.chat,
				streaming: false,
				memoryMethod: 'auto_summary',
				contextWindowTurns: 2,
			},
			onChunkFlush: vi.fn(),
		});

		const sent = chatMock.mock.calls[0][0] as Array<{ role: string; content: string }>;
		expect(sent.map((m) => m.content)).not.toContain('q1');
		expect(sent.map((m) => m.content)).not.toContain('a1');
		expect(sent.map((m) => m.content)).toContain('q2');
		expect(sent.map((m) => m.content)).toContain('q3');
		expect(sent.map((m) => m.content)).toContain('q4');
	});
});

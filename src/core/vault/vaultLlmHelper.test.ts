/**
 * vaultLlmHelper.test.ts
 * 배치·볼트 공용 LLM 타임아웃 계산 및 callBatchLlm 옵션 전달 검증
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type LuminaPlugin from '../../main';
import { DEFAULT_NON_STREAMING_MIN_TIMEOUT_MS } from '../llm-providers/provider-helpers';

const { mockChat, mockCreateProvider } = vi.hoisted(() => {
	const mockChat = vi.fn();
	const mockCreateProvider = vi.fn(() => ({ chat: mockChat }));
	return { mockChat, mockCreateProvider };
});

vi.mock('../llm-providers', () => ({
	createProvider: mockCreateProvider,
}));

import {
	callBatchLlm,
	isBatchLlmTruncatedError,
	isTruncatedFinishReason,
	resolveBatchRequestTimeoutMs,
} from './vaultLlmHelper';

function createMockPlugin(ttftTimeoutMs?: number): LuminaPlugin {
	return {
		settings: {
			chat: ttftTimeoutMs !== undefined ? { ttftTimeoutMs } : {},
			connections: {
				providers: [
					{
						id: 'prov-openai',
						name: 'OpenAI',
						type: 'openai',
						isVerified: true,
						availableModels: ['gpt-4o'],
					},
				],
			},
		},
	} as unknown as LuminaPlugin;
}

describe('resolveBatchRequestTimeoutMs', () => {
	it('chat.ttftTimeoutMs가 60초면 최소 비스트리밍 예산(120초)으로 확장한다', () => {
		expect(resolveBatchRequestTimeoutMs(createMockPlugin(60_000))).toBe(DEFAULT_NON_STREAMING_MIN_TIMEOUT_MS);
	});

	it('chat.ttftTimeoutMs가 120초보다 크면 사용자 설정값을 그대로 유지한다', () => {
		expect(resolveBatchRequestTimeoutMs(createMockPlugin(180_000))).toBe(180_000);
	});

	it('chat.ttftTimeoutMs가 0이면 타임아웃을 비활성화한다', () => {
		expect(resolveBatchRequestTimeoutMs(createMockPlugin(0))).toBe(0);
	});

	it('chat.ttftTimeoutMs가 미설정이면 기본 비스트리밍 예산(120초)을 반환한다', () => {
		expect(resolveBatchRequestTimeoutMs(createMockPlugin(undefined))).toBe(DEFAULT_NON_STREAMING_MIN_TIMEOUT_MS);
	});

	it('overrideTimeoutMs가 전달되면 설정값보다 우선 적용한다', () => {
		expect(resolveBatchRequestTimeoutMs(createMockPlugin(60_000), 30_000)).toBe(30_000);
		expect(resolveBatchRequestTimeoutMs(createMockPlugin(60_000), 0)).toBe(0);
	});
});

describe('callBatchLlm', () => {
	beforeEach(() => {
		mockChat.mockReset();
		mockCreateProvider.mockClear();
		mockChat.mockResolvedValue({
			content: 'ok',
			usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
		});
	});

	it('하드코딩 20초 ttftTimeoutMs 대신 계산된 requestTimeoutMs를 provider.chat에 전달한다', async () => {
		const plugin = createMockPlugin(60_000);

		const res = await callBatchLlm(
			plugin,
			{ providerId: 'prov-openai', modelId: 'gpt-4o' },
			'daily-briefing:2026-12-25',
			'Morning Briefing',
			'prompt',
		);

		expect(res).toEqual({ text: 'ok', tokensUsed: 15 });
		expect(mockChat).toHaveBeenCalledTimes(1);
		const passedOptions = mockChat.mock.calls[0][1] as Record<string, unknown>;
		expect(passedOptions.requestTimeoutMs).toBe(DEFAULT_NON_STREAMING_MIN_TIMEOUT_MS);
		expect(passedOptions.ttftTimeoutMs).toBeUndefined();
		expect(passedOptions.interTokenTimeoutMs).toBeUndefined();
	});

	it('extraOptions.timeoutMs로 비스트리밍 타임아웃을 오버라이드할 수 있다', async () => {
		const plugin = createMockPlugin(60_000);

		await callBatchLlm(
			plugin,
			{ providerId: 'prov-openai', modelId: 'gpt-4o' },
			'daily-rollup:2026-12-25',
			'Periodic Rollup',
			'prompt',
			undefined,
			2400,
			{ timeoutMs: 240_000 },
		);

		const passedOptions = mockChat.mock.calls[0][1] as Record<string, unknown>;
		expect(passedOptions.requestTimeoutMs).toBe(240_000);
	});

	it('failOnTruncated: true일 때 Gemini(MAX_TOKENS) 및 Anthropic(max_tokens) 잘림도 에러를 던진다', async () => {
		const plugin = createMockPlugin(60_000);

		for (const finishReason of ['length', 'max_tokens', 'MAX_TOKENS'] as const) {
			mockChat.mockResolvedValueOnce({
				content: 'cut off...',
				finishReason,
				usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
			});
			let caught: unknown;
			try {
				await callBatchLlm(
					plugin,
					{ providerId: 'prov-openai', modelId: 'gpt-4o' },
					'daily-briefing:2026-12-25',
					'Morning Briefing',
					'prompt',
					undefined,
					8192,
					{ failOnTruncated: true },
				);
			} catch (err) {
				caught = err;
			}
			expect(caught).toBeInstanceOf(Error);
			expect(isBatchLlmTruncatedError(caught)).toBe(true);
		}
	});

	it('Gemma 4 / MLX 채널 사고 토큰(<|channel>thought...<channel|>)도 제거한다', async () => {
		const plugin = createMockPlugin(60_000);
		mockChat.mockResolvedValueOnce({
			content: '<|channel>thought\n내부 추론<channel|>최종 본문',
			usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
		});

		const res = await callBatchLlm(
			plugin,
			{ providerId: 'prov-openai', modelId: 'gpt-4o' },
			'daily-briefing:2026-12-25',
			'Morning Briefing',
			'prompt',
		);

		expect(res).toEqual({ text: '최종 본문', tokensUsed: 15 });
	});

	it('failOnTruncated가 false일 때 잘림 응답이면 truncated: true를 반환하고 정상 종료 시 필드를 생략한다', async () => {
		const plugin = createMockPlugin(60_000);
		mockChat.mockResolvedValueOnce({
			content: 'partial output',
			finishReason: 'MAX_TOKENS',
			usage: { inputTokens: 10, outputTokens: 20, totalTokens: 30 },
		});

		const truncatedRes = await callBatchLlm(
			plugin,
			{ providerId: 'prov-openai', modelId: 'gpt-4o' },
			'daily-rollup:2026-12-25',
			'Periodic Rollup',
			'prompt',
		);
		expect(truncatedRes).toEqual({ text: 'partial output', tokensUsed: 30, truncated: true });

		mockChat.mockResolvedValueOnce({
			content: 'full output',
			finishReason: 'stop',
			usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
		});
		const normalRes = await callBatchLlm(
			plugin,
			{ providerId: 'prov-openai', modelId: 'gpt-4o' },
			'daily-rollup:2026-12-25',
			'Periodic Rollup',
			'prompt',
		);
		expect(normalRes).toEqual({ text: 'full output', tokensUsed: 15 });
		expect('truncated' in normalRes).toBe(false);
	});
});

describe('isTruncatedFinishReason', () => {
	it('대소문자와 공백을 정규화해 토큰 한도 종료 사유만 true로 판별한다', () => {
		expect(isTruncatedFinishReason('length')).toBe(true);
		expect(isTruncatedFinishReason('max_tokens')).toBe(true);
		expect(isTruncatedFinishReason('MAX_TOKENS')).toBe(true);
		expect(isTruncatedFinishReason(' Max_Tokens ')).toBe(true);

		expect(isTruncatedFinishReason('stop')).toBe(false);
		expect(isTruncatedFinishReason('STOP')).toBe(false);
		expect(isTruncatedFinishReason('end_turn')).toBe(false);
		expect(isTruncatedFinishReason(undefined)).toBe(false);
	});
});

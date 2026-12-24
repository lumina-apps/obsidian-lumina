import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { App } from 'obsidian';
import type { ILLMProvider } from '../../../shared/types/llm.types';
import type { VaultIndexer } from '../../rag/indexer';
import { searchVault } from '../../rag/search';
import {
	buildFallbackPlan,
	estimatePlanCalls,
	extractJsonObject,
	generateResearchPlan,
	runVaultPreflightCheck,
} from '../engine/researchPlanner';

vi.mock('../../rag/search', () => ({
	searchVault: vi.fn(),
}));

function createMockProvider(content: string): ILLMProvider {
	return {
		providerId: 'mock',
		listModels: vi.fn().mockResolvedValue(['m']),
		chat: vi.fn().mockResolvedValue({ content, finishReason: 'stop' }),
		stream: vi.fn().mockResolvedValue({}),
		embed: vi.fn().mockResolvedValue([]),
	};
}

describe('researchPlanner', () => {
	beforeEach(() => {
		vi.mocked(searchVault).mockReset();
	});

	it('extracts JSON from fenced code blocks and parses structured plans', async () => {
		const raw = '```json\n{"rationale":"split","subQuestions":[{"question":"Q1","vaultQuery":"v1","webQuery":"w1"},{"question":"Q2","vaultQuery":"v2","webQuery":"w2"}]}\n```';
		expect(extractJsonObject(raw)).toEqual({
			rationale: 'split',
			subQuestions: [
				{ question: 'Q1', vaultQuery: 'v1', webQuery: 'w1' },
				{ question: 'Q2', vaultQuery: 'v2', webQuery: 'w2' },
			],
		});

		const plan = await generateResearchPlan({
			app: { vault: { getAbstractFileByPath: vi.fn() } } as unknown as App,
			provider: createMockProvider(raw),
			modelId: 'm',
			topic: 'RAG evaluation',
			scope: 'vault',
			maxSubQuestions: 3,
			maxRounds: 1,
			enableInsightCallouts: false,
			indexer: null,
		});

		expect(plan.subQuestions).toHaveLength(2);
		expect(plan.subQuestions[0].preflightVaultHits).toBe(0);
		expect(plan.estimatedWebCalls).toBe(0);
	});

	it('falls back gracefully to deterministic plan on malformed LLM output', async () => {
		const plan = await generateResearchPlan({
			app: { vault: { getAbstractFileByPath: vi.fn() } } as unknown as App,
			provider: createMockProvider('not json at all!'),
			modelId: 'm',
			topic: 'Zettelkasten',
			scope: 'vault-web',
			maxSubQuestions: 3,
			maxRounds: 1,
			enableInsightCallouts: false,
			indexer: null,
		});

		const fallback = buildFallbackPlan('Zettelkasten', 3);
		expect(plan.subQuestions).toHaveLength(fallback.subQuestions.length);
		expect(plan.estimatedWebCalls).toBe(3);
	});

	it('estimatePlanCalls와 maxSubQuestions 상한 절단을 정확히 계산한다', async () => {
		expect(
			estimatePlanCalls({
				subQuestionsCount: 5,
				scope: 'vault-web',
				maxRounds: 2,
				enableInsightCallouts: true,
			}),
		).toEqual({
			// gapRounds(1) + synthCalls(1 + ceil(5/2)=4) + insightCalls(1) = 6
			estimatedLlmCalls: 6,
			estimatedWebCalls: 10,
		});
		expect(
			estimatePlanCalls({
				subQuestionsCount: 2,
				scope: 'vault',
				maxRounds: 1,
				enableInsightCallouts: false,
			}),
		).toEqual({
			estimatedLlmCalls: 1,
			estimatedWebCalls: 0,
		});

		const manyQuestions = JSON.stringify({
			rationale: 'many',
			subQuestions: Array.from({ length: 6 }, (_, i) => ({
				question: `Q${i + 1}`,
				vaultQuery: `v${i + 1}`,
				webQuery: `w${i + 1}`,
			})),
		});
		const plan = await generateResearchPlan({
			app: { vault: { getAbstractFileByPath: vi.fn() } } as unknown as App,
			provider: createMockProvider(manyQuestions),
			modelId: 'm',
			topic: 'Limit check',
			scope: 'web',
			maxSubQuestions: 3,
			maxRounds: 1,
			enableInsightCallouts: false,
			indexer: null,
		});
		expect(plan.subQuestions).toHaveLength(3);
	});

	it('runVaultPreflightCheck는 질문별 히트와 고유 볼트 경로를 집계하고 abort 시 조기 중단한다', async () => {
		vi.mocked(searchVault)
			.mockResolvedValueOnce([
				{ chunk: { path: 'A.md' } },
				{ chunk: { path: 'B.md' } },
			] as never)
			.mockResolvedValueOnce([
				{ chunk: { path: 'B.md' } },
				{ chunk: { path: 'C.md' } },
			] as never);

		const indexer = {
			oramaDb: {},
			indexedParentChunks: [{ path: 'A.md' }],
			embed: vi.fn().mockResolvedValue([]),
			getCorpusTokenDf: vi.fn(() => undefined),
		} as unknown as VaultIndexer;

		const subQuestions = [
			{ id: 'q1', question: 'Q1', vaultQuery: 'v1', webQuery: 'w1', enabled: true },
			{ id: 'q2', question: 'Q2', vaultQuery: 'v2', webQuery: 'w2', enabled: true },
		];

		const res = await runVaultPreflightCheck({
			app: {} as App,
			indexer,
			subQuestions,
		});
		expect(res.updatedQuestions.map((q) => q.preflightVaultHits)).toEqual([2, 2]);
		expect(res.totalUniquePaths).toBe(3);

		const ac = new AbortController();
		ac.abort();
		vi.mocked(searchVault).mockClear();
		const abortedRes = await runVaultPreflightCheck({
			app: {} as App,
			indexer,
			subQuestions,
			signal: ac.signal,
		});
		expect(searchVault).not.toHaveBeenCalled();
		expect(abortedRes.totalUniquePaths).toBe(0);
	});
});

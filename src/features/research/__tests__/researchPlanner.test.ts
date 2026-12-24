import { describe, it, expect, vi } from 'vitest';
import type { App } from 'obsidian';
import type { ILLMProvider } from '../../../shared/types/llm.types';
import {
	buildFallbackPlan,
	extractJsonObject,
	generateResearchPlan,
} from '../engine/researchPlanner';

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
});

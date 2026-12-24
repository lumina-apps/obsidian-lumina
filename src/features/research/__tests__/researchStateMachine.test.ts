import { describe, it, expect, vi } from 'vitest';
import type { App } from 'obsidian';
import type { ILLMProvider } from '../../../shared/types/llm.types';
import { ResearchStateMachine } from '../engine/researchStateMachine';
import { getResearchTemplateDefinition } from '../templates/researchTemplates';
import type { ResearchEvidenceItem } from '../../../shared/types/research.types';

describe('ResearchStateMachine', () => {
	it('resynthesizes from selected evidence without re-searching', async () => {
		const machine = new ResearchStateMachine();
		const streamMock = vi.fn(async (_msgs, _opts, onChunk: (c: string) => void) => {
			onChunk('Summary based on [E1] and [E99].');
			return {};
		});
		const provider: ILLMProvider = {
			providerId: 'mock',
			listModels: vi.fn().mockResolvedValue(['m']),
			chat: vi.fn().mockResolvedValue({ content: '{"conflicts":[],"knowledgeGaps":[]}' }),
			stream: streamMock,
			embed: vi.fn().mockResolvedValue([]),
		};

		const evidence: ResearchEvidenceItem[] = [
			{
				id: 'E1',
				sourceType: 'vault',
				title: 'Source Note',
				path: 'Source Note.md',
				content: 'Key fact.',
				snippet: 'Key fact.',
				extractStatus: 'full',
				subQuestionIds: ['q1'],
				selected: true,
			},
		];

		const draft = await machine.resynthesize({
			provider,
			modelId: 'm',
			topic: 'Test Topic',
			scope: 'vault',
			depth: 'quick',
			templateId: 'briefing',
			template: getResearchTemplateDefinition('briefing'),
			subQuestions: [{ id: 'q1', question: 'Q1', vaultQuery: 'v', webQuery: 'w', enabled: true }],
			selectedEvidence: evidence,
			enableInsightCallouts: false,
		});

		expect(streamMock).toHaveBeenCalledTimes(1);
		expect(draft.bodyMarkdown).toContain('[[Source Note]]');
		expect(draft.strippedHallucinatedIds).toEqual(['E99']);
		expect(draft.fullMarkdown).toContain('research_topic: "Test Topic"');
	});

	it('transitions cleanly through planning', async () => {
		const machine = new ResearchStateMachine();
		const provider: ILLMProvider = {
			providerId: 'mock',
			listModels: vi.fn().mockResolvedValue(['m']),
			chat: vi.fn().mockResolvedValue({
				content: JSON.stringify({
					rationale: 'ok',
					subQuestions: [{ question: 'Q1', vaultQuery: 'v1', webQuery: 'w1' }],
				}),
			}),
			stream: vi.fn().mockResolvedValue({}),
			embed: vi.fn().mockResolvedValue([]),
		};

		const phases: string[] = [];
		const plan = await machine.plan({
			app: {} as App,
			provider,
			modelId: 'm',
			topic: 'Obsidian',
			scope: 'vault',
			limits: {
				maxSubQuestions: 3,
				maxVaultSources: 8,
				maxWebSources: 5,
				maxRounds: 1,
				enableWebFullExtract: false,
				enableInsightCallouts: false,
			},
			indexer: null,
			callbacks: { onPhaseChange: (p) => phases.push(p) },
		});

		expect(plan.subQuestions).toHaveLength(1);
		expect(phases).toEqual(['planning', 'plan-review']);
	});
});

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { App } from 'obsidian';
import type { ILLMProvider } from '../../../shared/types/llm.types';
import { ResearchStateMachine } from '../engine/researchStateMachine';
import { getResearchTemplateDefinition } from '../templates/researchTemplates';
import type { ResearchEvidenceItem, ResearchPlan } from '../../../shared/types/research.types';
import type { WebSearchSettings } from '../../../core/settings/settings.types';

const BASE_PLAN: ResearchPlan = {
	topic: 'Obsidian RAG',
	rationale: 'split',
	subQuestions: [
		{ id: 'q1', question: 'Q1', vaultQuery: 'v1', webQuery: 'w1', enabled: true },
		{ id: 'q2', question: 'Q2', vaultQuery: 'v2', webQuery: 'w2', enabled: true },
	],
	estimatedLlmCalls: 2,
	estimatedWebCalls: 2,
	totalPreflightVaultHits: 0,
};

const WEB_SETTINGS: WebSearchSettings = {
	enabled: true,
	activeProviderId: 'tavily',
	providers: [{ type: 'tavily', apiKey: 'tvly-test' }],
	maxResults: 5,
	maxContentLength: 2000,
};

describe('ResearchStateMachine', () => {
	beforeEach(() => {
		vi.restoreAllMocks();
	});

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
		expect(draft.referencesMarkdown).toContain('## References');
		expect(draft.referencesMarkdown).toContain('- [[Source Note]]');
		expect(draft.fullMarkdown).toContain('# Test Topic');
		expect(draft.fullMarkdown).not.toContain('research_topic:');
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

	it('execute는 Quick 단일 라운드 수집 → 합성 → 인용 검증을 수행한다', async () => {
		const machine = new ResearchStateMachine();
		const chatSpy = vi.fn();
		const provider: ILLMProvider = {
			providerId: 'mock',
			listModels: vi.fn().mockResolvedValue(['m']),
			chat: chatSpy,
			stream: vi.fn(async (_msgs, _opts, onChunk: (c: string) => void) => {
				onChunk('Quick finding [E1].');
				return {};
			}),
			embed: vi.fn().mockResolvedValue([]),
		};

		const phases: string[] = [];
		const { evidence, draft } = await machine.execute({
			app: { vault: { getAbstractFileByPath: () => null, getFiles: () => [] } } as unknown as App,
			provider,
			modelId: 'm',
			indexer: null,
			webSearchSettings: WEB_SETTINGS,
			plan: BASE_PLAN,
			scope: 'web',
			depth: 'quick',
			templateId: 'briefing',
			template: getResearchTemplateDefinition('briefing'),
			limits: {
				maxSubQuestions: 3,
				maxVaultSources: 8,
				maxWebSources: 5,
				maxRounds: 1,
				enableWebFullExtract: false,
				enableInsightCallouts: false,
			},
			callbacks: { onPhaseChange: (p) => phases.push(p) },
			webProviderFactory: () => ({
				search: vi.fn().mockResolvedValue([
					{ title: 'Web Doc', url: 'https://single.example.com/a', content: 'Snippet text' },
				]),
			}),
		});

		expect(evidence).toHaveLength(1);
		expect(draft.bodyMarkdown).toContain('[1]');
		expect(chatSpy).not.toHaveBeenCalled();
		expect(phases).toContain('collecting');
		expect(phases).toContain('synthesizing');
		expect(phases).toContain('verifying');
		expect(phases[phases.length - 1]).toBe('review');
	});

	it('execute는 Pro Standard 모드에서 갭 분석 → 2라운드 추가 수집 → 인사이트 콜아웃을 수행한다', async () => {
		const machine = new ResearchStateMachine();
		const searchMock = vi
			.fn()
			.mockResolvedValueOnce([{ title: 'R1A', url: 'https://r1a.example.com/1', content: 'First' }])
			.mockResolvedValueOnce([{ title: 'R1B', url: 'https://r1b.example.com/1', content: 'Second' }])
			.mockResolvedValueOnce([{ title: 'R2A', url: 'https://r2a.example.com/1', content: 'Follow-up' }]);

		const chatMock = vi
			.fn()
			.mockResolvedValueOnce({
				content: JSON.stringify({
					followUpQueries: [{ subQuestionId: 'q1', vaultQuery: 'gap q', webQuery: 'gap q' }],
					knowledgeGaps: ['Gap from round 1'],
				}),
			})
			.mockResolvedValueOnce({
				content: JSON.stringify({
					conflicts: [{ claimA: 'A', sourceA: 'R1A', claimB: 'B', sourceB: 'R2A', summary: 'Diff' }],
					knowledgeGaps: ['Gap from insights'],
				}),
			});

		const provider: ILLMProvider = {
			providerId: 'mock',
			listModels: vi.fn().mockResolvedValue(['m']),
			chat: chatMock,
			stream: vi.fn(async (_msgs, _opts, onChunk: (c: string) => void) => {
				onChunk('Multi-round [E1] [E2].');
				return {};
			}),
			embed: vi.fn().mockResolvedValue([]),
		};

		const phases: string[] = [];
		const { evidence, draft } = await machine.execute({
			app: { vault: { getAbstractFileByPath: () => null, getFiles: () => [] } } as unknown as App,
			provider,
			modelId: 'm',
			indexer: null,
			webSearchSettings: WEB_SETTINGS,
			plan: BASE_PLAN,
			scope: 'web',
			depth: 'standard',
			templateId: 'comparison',
			template: getResearchTemplateDefinition('comparison'),
			limits: {
				maxSubQuestions: 5,
				maxVaultSources: 24,
				maxWebSources: 12,
				maxRounds: 2,
				enableWebFullExtract: false,
				enableInsightCallouts: true,
			},
			callbacks: { onPhaseChange: (p) => phases.push(p) },
			webProviderFactory: () => ({ search: searchMock }),
		});

		expect(evidence.length).toBeGreaterThanOrEqual(2);
		expect(phases).toContain('gap-analyzing');
		expect(draft.conflicts).toHaveLength(1);
		expect(draft.knowledgeGaps).toEqual(['Gap from round 1', 'Gap from insights']);
		expect(draft.fullMarkdown).toContain('> [!warning] Potential Conflicts');
	});

	it('requestStopAndSynthesize는 확보된 근거로 즉시 합성 전환하고, 근거 0건/전체 취소는 예외를 던진다', async () => {
		const machine = new ResearchStateMachine();
		const provider: ILLMProvider = {
			providerId: 'mock',
			listModels: vi.fn().mockResolvedValue(['m']),
			chat: vi.fn().mockResolvedValue({ content: '{"followUpQueries":[],"knowledgeGaps":[]}' }),
			stream: vi.fn(async (_msgs, _opts, onChunk: (c: string) => void) => {
				onChunk('Partial [E1].');
				return {};
			}),
			embed: vi.fn().mockResolvedValue([]),
		};

		let callCount = 0;
		const partial = await machine.execute({
			app: { vault: { getAbstractFileByPath: () => null, getFiles: () => [] } } as unknown as App,
			provider,
			modelId: 'm',
			indexer: null,
			webSearchSettings: WEB_SETTINGS,
			plan: BASE_PLAN,
			scope: 'web',
			depth: 'standard',
			templateId: 'briefing',
			template: getResearchTemplateDefinition('briefing'),
			limits: {
				maxSubQuestions: 5,
				maxVaultSources: 10,
				maxWebSources: 10,
				maxRounds: 2,
				enableWebFullExtract: false,
				enableInsightCallouts: false,
			},
			callbacks: {
				onEvidenceUpdated: (items) => {
					if (items.length >= 1) {
						machine.requestStopAndSynthesize();
					}
				},
			},
			webProviderFactory: () => ({
				search: vi.fn(async () => {
					callCount++;
					return [{ title: `Doc ${callCount}`, url: `https://p${callCount}.example.com`, content: 'Data' }];
				}),
			}),
		});
		expect(partial.draft.bodyMarkdown).toContain('[1]');
		expect(machine.getEvidenceSnapshot().length).toBeGreaterThanOrEqual(1);

		// 근거 0건 예외
		await expect(
			machine.execute({
				app: { vault: { getAbstractFileByPath: () => null, getFiles: () => [] } } as unknown as App,
				provider,
				modelId: 'm',
				indexer: null,
				webSearchSettings: { ...WEB_SETTINGS, enabled: false },
				plan: BASE_PLAN,
				scope: 'web',
				depth: 'quick',
				templateId: 'briefing',
				template: getResearchTemplateDefinition('briefing'),
				limits: {
					maxSubQuestions: 3,
					maxVaultSources: 8,
					maxWebSources: 5,
					maxRounds: 1,
					enableWebFullExtract: false,
					enableInsightCallouts: false,
				},
			}),
		).rejects.toThrow('No evidence collected to synthesize a report.');

		// 전체 취소 예외
		await expect(
			machine.execute({
				app: { vault: { getAbstractFileByPath: () => null, getFiles: () => [] } } as unknown as App,
				provider,
				modelId: 'm',
				indexer: null,
				webSearchSettings: WEB_SETTINGS,
				plan: BASE_PLAN,
				scope: 'web',
				depth: 'quick',
				templateId: 'briefing',
				template: getResearchTemplateDefinition('briefing'),
				limits: {
					maxSubQuestions: 3,
					maxVaultSources: 8,
					maxWebSources: 5,
					maxRounds: 1,
					enableWebFullExtract: false,
					enableInsightCallouts: false,
				},
				webProviderFactory: () => ({
					search: vi.fn(async () => {
						machine.cancelAll();
						return [{ title: 'Late', url: 'https://late.example.com', content: 'Data' }];
					}),
				}),
			}),
		).rejects.toThrow('Research cancelled');
	});
});

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { App } from 'obsidian';
import type { ILLMProvider } from '../../../shared/types/llm.types';
import {
	ResearchStateMachine,
	computeRoundMaxVaultSources,
	computeRoundMaxWebSources,
} from '../engine/researchStateMachine';
import * as researchCollector from '../engine/researchCollector';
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

	it('execute는 공백만 있는 빈 하위 질문을 수집과 합성에서 안전하게 무시한다', async () => {
		const machine = new ResearchStateMachine();
		const searchMock = vi.fn().mockResolvedValue([
			{ title: 'Valid Doc', url: 'https://valid.example.com/1', content: 'Valid content' },
		]);
		const streamMock = vi.fn(async (_msgs, _opts, onChunk: (c: string) => void) => {
			onChunk('Result [E1].');
			return {};
		});
		const provider: ILLMProvider = {
			providerId: 'mock',
			listModels: vi.fn().mockResolvedValue(['m']),
			chat: vi.fn(),
			stream: streamMock,
			embed: vi.fn().mockResolvedValue([]),
		};

		await machine.execute({
			app: { vault: { getAbstractFileByPath: () => null, getFiles: () => [] } } as unknown as App,
			provider,
			modelId: 'm',
			indexer: null,
			webSearchSettings: WEB_SETTINGS,
			plan: {
				...BASE_PLAN,
				subQuestions: [
					{ id: 'q1', question: 'Valid question', vaultQuery: '', webQuery: 'valid query', enabled: true },
					{ id: 'q2', question: '   ', vaultQuery: '', webQuery: '', enabled: true },
				],
			},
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
			webProviderFactory: () => ({ search: searchMock }),
		});

		expect(searchMock).toHaveBeenCalledTimes(1);
		const synthUserPrompt = streamMock.mock.calls[0]?.[0]?.[1]?.content as string;
		expect(synthUserPrompt).toContain('- Valid question');
		expect(synthUserPrompt).not.toContain('-    ');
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

	it('plan·execute는 템플릿·커스텀 헤딩·추가 지시·언어 설정을 전 단계에 전달하고 현지화 헤딩으로 저장한다', async () => {
		const machine = new ResearchStateMachine();
		const chatMock = vi
			.fn()
			// plan
			.mockResolvedValueOnce({
				content: JSON.stringify({
					rationale: 'split',
					subQuestions: [{ question: 'Alpha Q', vaultQuery: 'alpha', webQuery: 'alpha' }],
				}),
			})
			// gap-analysis
			.mockResolvedValueOnce({
				content: JSON.stringify({
					followUpQueries: [],
					knowledgeGaps: ['GAP-1'],
				}),
			})
			// insights
			.mockResolvedValueOnce({
				content: JSON.stringify({
					conflicts: [{ claimA: 'A', sourceA: 'Doc1', claimB: 'B', sourceB: 'Doc2', summary: 'Diff' }],
					knowledgeGaps: ['GAP-2'],
				}),
			});

		const streamMock = vi.fn(async (_msgs, _opts, onChunk: (c: string) => void) => {
			onChunk('결과 본문 [E1].');
			return {};
		});

		const provider: ILLMProvider = {
			providerId: 'mock',
			listModels: vi.fn().mockResolvedValue(['m']),
			chat: chatMock,
			stream: streamMock,
			embed: vi.fn().mockResolvedValue([]),
		};

		const customTpl = '## 분석 범위\n설명\n\n## 핵심 비교\n비교표';
		const plan = await machine.plan({
			app: {} as App,
			provider,
			modelId: 'm',
			topic: '한국어 리서치',
			scope: 'web',
			limits: {
				maxSubQuestions: 3,
				maxVaultSources: 5,
				maxWebSources: 5,
				maxRounds: 2,
				enableWebFullExtract: false,
				enableInsightCallouts: true,
			},
			indexer: null,
			responseLanguage: 'ko',
			template: getResearchTemplateDefinition('custom'),
			customTemplateContent: customTpl,
			customInstructions: '개발자 관점 요약',
		});

		const planSys = chatMock.mock.calls[0][0][0].content as string;
		expect(planSys).toContain('Custom template sections to cover: 분석 범위, 핵심 비교');
		expect(planSys).toContain('개발자 관점 요약');

		const { draft } = await machine.execute({
			app: { vault: { getAbstractFileByPath: () => null, getFiles: () => [] } } as unknown as App,
			provider,
			modelId: 'm',
			indexer: null,
			webSearchSettings: WEB_SETTINGS,
			plan,
			scope: 'web',
			depth: 'standard',
			templateId: 'custom',
			template: getResearchTemplateDefinition('custom'),
			customTemplateContent: customTpl,
			customInstructions: '개발자 관점 요약',
			responseLanguage: 'ko',
			limits: {
				maxSubQuestions: 5,
				maxVaultSources: 10,
				maxWebSources: 10,
				maxRounds: 2,
				enableWebFullExtract: false,
				enableInsightCallouts: true,
			},
			webProviderFactory: () => ({
				search: vi.fn().mockResolvedValue([
					{ title: 'Doc1', url: 'https://doc1.example.com', content: 'Content 1' },
					{ title: 'Doc2', url: 'https://doc2.example.com', content: 'Content 2' },
				]),
			}),
		});

		const gapSys = chatMock.mock.calls[1][0][0].content as string;
		expect(gapSys).toContain('Custom template sections requiring evidence: 분석 범위, 핵심 비교');
		expect(gapSys).toContain('개발자 관점 요약');

		expect(draft.referencesMarkdown).toContain('## 참고 자료');
		expect(draft.referencesMarkdown).toContain('### 웹 출처');
		expect(draft.fullMarkdown).toContain('> [!warning] 상충 가능성');
		expect(draft.fullMarkdown).toContain('> [!info] 지식 빈틈 및 미검증 항목');
	});

	it('computeRoundMaxVaultSources는 라운드별 누적 상한을 배분하고 Deep 3라운드에서 reranker 패스스루와 후속 유입을 수행한다', async () => {
		expect(computeRoundMaxVaultSources(8, 1, 1)).toBe(8);
		expect(computeRoundMaxVaultSources(16, 1, 1)).toBe(16);
		expect(computeRoundMaxVaultSources(24, 1, 2)).toBe(17);
		expect(computeRoundMaxVaultSources(24, 2, 2)).toBe(24);
		expect(computeRoundMaxVaultSources(40, 1, 3)).toBe(26);
		expect(computeRoundMaxVaultSources(40, 2, 3)).toBe(34);
		expect(computeRoundMaxVaultSources(40, 3, 3)).toBe(40);
		expect(computeRoundMaxVaultSources(0, 1, 3)).toBe(0);

		const maxVaultPerRound: number[] = [];
		const seenRerankers: unknown[] = [];
		vi.spyOn(researchCollector, 'collectEvidenceForQuestions').mockImplementation(async (params) => {
			maxVaultPerRound.push(params.maxVaultSources);
			seenRerankers.push(params.reranker);
			const roundIdx = maxVaultPerRound.length;
			const start = roundIdx === 1 ? 1 : roundIdx === 2 ? 27 : 35;
			const end = params.maxVaultSources;
			for (let i = start; i <= end; i++) {
				params.evidenceStore.addVaultEvidence(
					{
						title: `Note${i}`,
						path: `Notes/Note${i}.md`,
						content: `Content ${i}`,
						score: 0.5 + (i % 4) * 0.1,
						subQuestionId: params.questions[0].id,
					},
					params.maxVaultSources,
					{ allowScoreEviction: true },
				);
			}
			return { vaultAdded: end - start + 1, webAdded: 0, stoppedEarly: false };
		});

		const chatMock = vi
			.fn()
			// R1 gap analysis → R2 follow-up
			.mockResolvedValueOnce({
				content: JSON.stringify({
					followUpQueries: [{ subQuestionId: 'q1', vaultQuery: 'r2 vault', webQuery: '' }],
					knowledgeGaps: ['Gap R1'],
				}),
			})
			// R2 gap analysis → R3 follow-up
			.mockResolvedValueOnce({
				content: JSON.stringify({
					followUpQueries: [{ subQuestionId: 'q2', vaultQuery: 'r3 vault', webQuery: '' }],
					knowledgeGaps: ['Gap R2'],
				}),
			})
			// Map-Reduce 요약 배치 기본 응답 (40개 근거 수집 시 자동 전환)
			.mockResolvedValue({
				content: 'Batch summary [E1] [E27] [E35].',
			});

		const provider: ILLMProvider = {
			providerId: 'mock',
			listModels: vi.fn().mockResolvedValue(['m']),
			chat: chatMock,
			stream: vi.fn(async (_msgs, _opts, onChunk: (c: string) => void) => {
				onChunk('Deep report [E1] [E27] [E35].');
				return {};
			}),
			embed: vi.fn().mockResolvedValue([]),
		};

		const reranker = {
			providerConfig: { id: 'p-rerank', type: 'openai' as const, credential: 'sk', availableModels: ['gpt-4o-mini'], isVerified: true },
			modelId: 'gpt-4o-mini',
		};

		const machine = new ResearchStateMachine();
		const { evidence } = await machine.execute({
			app: { vault: { getAbstractFileByPath: () => null, getFiles: () => [] } } as unknown as App,
			provider,
			modelId: 'm',
			indexer: null,
			plan: BASE_PLAN,
			scope: 'vault',
			depth: 'deep',
			templateId: 'briefing',
			template: getResearchTemplateDefinition('briefing'),
			reranker,
			limits: {
				maxSubQuestions: 8,
				maxVaultSources: 40,
				maxWebSources: 0,
				maxRounds: 3,
				enableWebFullExtract: false,
				enableInsightCallouts: false,
			},
		});

		expect(maxVaultPerRound).toEqual([26, 34, 40]);
		expect(seenRerankers).toEqual([reranker, reranker, reranker]);
		expect(evidence).toHaveLength(40);
		expect(evidence.some((e) => e.path === 'Notes/Note27.md')).toBe(true);
		expect(evidence.some((e) => e.path === 'Notes/Note35.md')).toBe(true);
	});

	it('collect()는 LLM 없이 단일 라운드 수집하거나 갭 분석 결과를 독립 반환한다', async () => {
		const machine = new ResearchStateMachine();
		const chatSpy = vi.fn().mockResolvedValue({
			content: JSON.stringify({
				followUpQueries: [],
				knowledgeGaps: ['Need benchmark data'],
			}),
		});
		const provider: ILLMProvider = {
			providerId: 'mock',
			listModels: vi.fn().mockResolvedValue(['m']),
			chat: chatSpy,
			stream: vi.fn(),
			embed: vi.fn().mockResolvedValue([]),
		};

		// 0-LLM 순수 수집 모드
		const noLlmResult = await machine.collect({
			app: { vault: { getAbstractFileByPath: () => null, getFiles: () => [] } } as unknown as App,
			indexer: null,
			webSearchSettings: WEB_SETTINGS,
			scope: 'web',
			questions: BASE_PLAN.subQuestions,
			limits: {
				maxSubQuestions: 3,
				maxVaultSources: 0,
				maxWebSources: 5,
				maxRounds: 1,
				enableWebFullExtract: false,
				enableInsightCallouts: false,
			},
			runGapAnalysis: false,
			webProviderFactory: () => ({
				search: vi.fn(async () => [{ title: 'W1', url: 'https://w1.example.com', content: 'Data' }]),
			}),
		});
		expect(noLlmResult.evidence).toHaveLength(1);
		expect(noLlmResult.roundsCompleted).toBe(1);
		expect(noLlmResult.knowledgeGaps).toEqual([]);
		expect(chatSpy).not.toHaveBeenCalled();

		// 단일 라운드 + 갭 분석 활성 모드
		const withGapResult = await machine.collect({
			app: { vault: { getAbstractFileByPath: () => null, getFiles: () => [] } } as unknown as App,
			indexer: null,
			webSearchSettings: WEB_SETTINGS,
			scope: 'web',
			questions: BASE_PLAN.subQuestions,
			provider,
			modelId: 'm',
			topic: 'Topic',
			limits: {
				maxSubQuestions: 3,
				maxVaultSources: 0,
				maxWebSources: 5,
				maxRounds: 1,
				enableWebFullExtract: false,
				enableInsightCallouts: false,
			},
			runGapAnalysis: true,
			webProviderFactory: () => ({
				search: vi.fn(async () => [{ title: 'W2', url: 'https://w2.example.com', content: 'Data' }]),
			}),
		});
		expect(withGapResult.evidence).toHaveLength(1);
		expect(withGapResult.knowledgeGaps).toEqual(['Need benchmark data']);
		expect(chatSpy).toHaveBeenCalledTimes(1);
	});

	it('gap-analyzing 중 requestStopAndSynthesize() 호출 시 즉시 부분 합성으로 전환한다', async () => {
		const machine = new ResearchStateMachine();
		let gapCalled = false;
		const provider: ILLMProvider = {
			providerId: 'mock',
			listModels: vi.fn().mockResolvedValue(['m']),
			chat: vi.fn(async (_msgs, opts) => {
				if (!gapCalled) {
					gapCalled = true;
					const stopped = machine.requestStopAndSynthesize();
					expect(stopped).toBe(true);
					expect(opts?.signal?.aborted).toBe(true);
					return { content: '{"followUpQueries":[{"question":"More"}],"knowledgeGaps":["gap"]}' };
				}
				return { content: '{"conflicts":[],"knowledgeGaps":[]}' };
			}),
			stream: vi.fn(async (_msgs, _opts, onChunk: (c: string) => void) => {
				onChunk('Synthesized from round 1 [E1].');
				return {};
			}),
			embed: vi.fn().mockResolvedValue([]),
		};

		const searchMock = vi.fn(async () => [{ title: 'Doc 1', url: 'https://d1.example.com', content: 'Info' }]);
		const collectingRounds = new Set<number>();
		const result = await machine.execute({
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
				maxVaultSources: 0,
				maxWebSources: 5,
				maxRounds: 2,
				enableWebFullExtract: false,
				enableInsightCallouts: false,
			},
			callbacks: {
				onPhaseChange: (phase, _msg, round) => {
					if (phase === 'collecting' && round !== undefined) {
						collectingRounds.add(round);
					}
				},
			},
			webProviderFactory: () => ({ search: searchMock }),
		});

		expect(gapCalled).toBe(true);
		expect(Array.from(collectingRounds)).toEqual([1]);
		// 1라운드의 하위 질문 2건만 검색하고 2라운드 followUpQueries는 실행하지 않음
		expect(searchMock).toHaveBeenCalledTimes(2);
		expect(result.draft.bodyMarkdown).toContain('[1]');
	});

	it('외부 signal이 중단되면 execute()를 즉시 취소한다', async () => {
		const machine = new ResearchStateMachine();
		const externalAbort = new AbortController();
		const provider: ILLMProvider = {
			providerId: 'mock',
			listModels: vi.fn().mockResolvedValue(['m']),
			chat: vi.fn(),
			stream: vi.fn(),
			embed: vi.fn().mockResolvedValue([]),
		};
		externalAbort.abort();

		await expect(
			machine.execute({
				app: { vault: { getAbstractFileByPath: () => null, getFiles: () => [] } } as unknown as App,
				provider,
				modelId: 'm',
				indexer: null,
				plan: BASE_PLAN,
				scope: 'vault',
				depth: 'quick',
				templateId: 'briefing',
				template: getResearchTemplateDefinition('briefing'),
				limits: {
					maxSubQuestions: 3,
					maxVaultSources: 8,
					maxWebSources: 0,
					maxRounds: 1,
					enableWebFullExtract: false,
					enableInsightCallouts: false,
				},
				signal: externalAbort.signal,
			}),
		).rejects.toThrow('Research cancelled');
	});

	it('execute 및 resynthesize는 reduceReasoning을 합성에 전달하고 잘림 시 draft.truncated를 설정한다', async () => {
		const machine = new ResearchStateMachine();
		const streamMock = vi
			.fn()
			.mockImplementationOnce(async (_msgs: unknown, _opts: unknown, onChunk: (c: string) => void) => {
				onChunk('Partial draft 1 [E1]');
				return { finishReason: 'length' };
			})
			.mockImplementationOnce(async (_msgs: unknown, _opts: unknown, onChunk: (c: string) => void) => {
				onChunk('Longer partial draft 2 [E1]');
				return { finishReason: 'length' };
			})
			.mockImplementationOnce(async (_msgs: unknown, _opts: unknown, onChunk: (c: string) => void) => {
				onChunk('Clean resynth [E1]');
				return { finishReason: 'stop' };
			});
		const provider: ILLMProvider = {
			providerId: 'ollama-1',
			listModels: vi.fn().mockResolvedValue(['qwen4:35b-a3b']),
			chat: vi.fn(),
			stream: streamMock,
			embed: vi.fn().mockResolvedValue([]),
		};

		const { evidence, draft } = await machine.execute({
			app: { vault: { getAbstractFileByPath: () => null, getFiles: () => [] } } as unknown as App,
			provider,
			modelId: 'qwen4:35b-a3b',
			indexer: null,
			webSearchSettings: WEB_SETTINGS,
			plan: BASE_PLAN,
			scope: 'web',
			depth: 'quick',
			templateId: 'briefing',
			template: getResearchTemplateDefinition('briefing'),
			limits: {
				maxSubQuestions: 3,
				maxVaultSources: 0,
				maxWebSources: 5,
				maxRounds: 1,
				enableWebFullExtract: false,
				enableInsightCallouts: false,
			},
			reduceReasoning: { effort: 'off' },
			webProviderFactory: () => ({
				search: vi.fn().mockResolvedValue([
					{ title: 'Doc', url: 'https://example.com/a', content: 'Evidence text' },
				]),
			}),
		});

		expect(streamMock.mock.calls[0][1].reasoning).toEqual({ effort: 'off' });
		expect(draft.truncated).toBe(true);

		const resynthDraft = await machine.resynthesize({
			provider,
			modelId: 'qwen4:35b-a3b',
			topic: BASE_PLAN.topic,
			scope: 'web',
			depth: 'quick',
			templateId: 'briefing',
			template: getResearchTemplateDefinition('briefing'),
			subQuestions: BASE_PLAN.subQuestions,
			selectedEvidence: evidence,
			enableInsightCallouts: false,
			reduceReasoning: { effort: 'off' },
		});

		expect(streamMock.mock.calls[2][1].reasoning).toEqual({ effort: 'off' });
		expect(resynthDraft.truncated).toBeUndefined();
	});

	it('computeRoundMaxWebSources는 라운드별 웹 누적 상한을 배분해 후속 라운드 웹 근거 유입을 보장한다', async () => {
		expect(computeRoundMaxWebSources(5, 1, 1)).toBe(5);
		expect(computeRoundMaxWebSources(12, 1, 2)).toBe(8);
		expect(computeRoundMaxWebSources(12, 2, 2)).toBe(12);
		expect(computeRoundMaxWebSources(20, 1, 3)).toBe(13);
		expect(computeRoundMaxWebSources(20, 2, 3)).toBe(17);
		expect(computeRoundMaxWebSources(20, 3, 3)).toBe(20);
		expect(computeRoundMaxWebSources(0, 1, 3)).toBe(0);

		const maxWebPerRound: number[] = [];
		vi.spyOn(researchCollector, 'collectEvidenceForQuestions').mockImplementation(async (params) => {
			maxWebPerRound.push(params.maxWebSources);
			const roundIdx = maxWebPerRound.length;
			const start = roundIdx === 1 ? 1 : roundIdx === 2 ? 14 : 18;
			for (let i = start; i <= params.maxWebSources; i++) {
				params.evidenceStore.addWebEvidence(
					{
						title: `Web${i}`,
						url: `https://site${i}.example.com/article`,
						content: `Content ${i}`,
						extractStatus: 'snippet',
						subQuestionId: params.questions[0].id,
					},
					params.maxWebSources,
				);
			}
			return { vaultAdded: 0, webAdded: params.maxWebSources - start + 1, stoppedEarly: false };
		});

		const chatMock = vi
			.fn()
			.mockResolvedValueOnce({
				content: JSON.stringify({
					followUpQueries: [{ subQuestionId: 'q1', vaultQuery: '', webQuery: 'r2 web' }],
					knowledgeGaps: ['Gap R1'],
				}),
			})
			.mockResolvedValueOnce({
				content: JSON.stringify({
					followUpQueries: [{ subQuestionId: 'q2', vaultQuery: '', webQuery: 'r3 web' }],
					knowledgeGaps: ['Gap R2'],
				}),
			})
			.mockResolvedValue({ content: 'Batch digest [E1] [E14] [E18].' });

		const provider: ILLMProvider = {
			providerId: 'mock',
			listModels: vi.fn().mockResolvedValue(['m']),
			chat: chatMock,
			stream: vi.fn(async (_msgs, _opts, onChunk: (c: string) => void) => {
				onChunk('Multi-round web report [E1] [E14] [E18].');
				return {};
			}),
			embed: vi.fn().mockResolvedValue([]),
		};

		const machine = new ResearchStateMachine();
		const { evidence } = await machine.execute({
			app: { vault: { getAbstractFileByPath: () => null, getFiles: () => [] } } as unknown as App,
			provider,
			modelId: 'm',
			indexer: null,
			webSearchSettings: WEB_SETTINGS,
			plan: BASE_PLAN,
			scope: 'web',
			depth: 'deep',
			templateId: 'briefing',
			template: getResearchTemplateDefinition('briefing'),
			limits: {
				maxSubQuestions: 8,
				maxVaultSources: 0,
				maxWebSources: 20,
				maxRounds: 3,
				enableWebFullExtract: false,
				enableInsightCallouts: false,
			},
		});

		expect(maxWebPerRound).toEqual([13, 17, 20]);
		expect(evidence).toHaveLength(20);
		expect(evidence.some((e) => e.url === 'https://site14.example.com/article')).toBe(true);
		expect(evidence.some((e) => e.url === 'https://site18.example.com/article')).toBe(true);
	});

	it('볼트+웹 및 웹만 실행 중 웹 검색이 전부 실패하면 합성 전에 실제 원인으로 중단하고 수집된 볼트 근거는 보존한다', async () => {
		const streamMock = vi.fn();
		const provider: ILLMProvider = {
			providerId: 'mock',
			listModels: vi.fn().mockResolvedValue(['m']),
			chat: vi.fn(),
			stream: streamMock,
			embed: vi.fn().mockResolvedValue([]),
		};

		// 1) 볼트+웹: 볼트 근거는 수집됐지만 웹 검색이 전부 실패 → 합성 미호출 + 실제 원인 에러
		let lastUpdatedEvidence: ResearchEvidenceItem[] = [];
		vi.spyOn(researchCollector, 'collectEvidenceForQuestions').mockImplementationOnce(async (p) => {
			p.evidenceStore.addVaultEvidence(
				{
					title: 'Saved Vault Note',
					path: 'Notes/Saved.md',
					content: 'Vault content',
					score: 0.9,
					subQuestionId: 'q1',
				},
				p.maxVaultSources,
			);
			p.onEvidenceUpdated?.(p.evidenceStore.toArray());
			return {
				vaultAdded: 1,
				webAdded: 0,
				webError: 'Tavily API 401 Unauthorized',
				stoppedEarly: false,
			};
		});

		const machine = new ResearchStateMachine();
		await expect(
			machine.execute({
				app: { vault: { getAbstractFileByPath: () => null, getFiles: () => [] } } as unknown as App,
				provider,
				modelId: 'm',
				indexer: null,
				webSearchSettings: WEB_SETTINGS,
				plan: BASE_PLAN,
				scope: 'vault-web',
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
				callbacks: {
					onEvidenceUpdated: (items) => {
						lastUpdatedEvidence = items;
					},
				},
			}),
		).rejects.toThrow(/Tavily API 401 Unauthorized/);

		expect(streamMock).not.toHaveBeenCalled();
		expect(lastUpdatedEvidence).toHaveLength(1);
		expect(lastUpdatedEvidence[0].sourceType).toBe('vault');

		// 2) 웹만: 일반 'No evidence' 대신 실제 웹 프로바이더 오류 전파
		vi.spyOn(researchCollector, 'collectEvidenceForQuestions').mockResolvedValueOnce({
			vaultAdded: 0,
			webAdded: 0,
			webError: 'ECONNREFUSED localhost:8080',
			stoppedEarly: false,
		});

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
					maxVaultSources: 0,
					maxWebSources: 5,
					maxRounds: 1,
					enableWebFullExtract: false,
					enableInsightCallouts: false,
				},
			}),
		).rejects.toThrow(/ECONNREFUSED localhost:8080/);
		expect(streamMock).not.toHaveBeenCalled();
	});
});

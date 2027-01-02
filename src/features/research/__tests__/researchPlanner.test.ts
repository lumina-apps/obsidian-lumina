import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { App } from 'obsidian';
import type { ILLMProvider } from '../../../shared/types/llm.types';
import type { VaultIndexer } from '../../rag/indexer';
import { searchVault } from '../../rag/search';
import {
	buildFallbackPlan,
	estimatePlanCalls,
	generateResearchPlan,
	runVaultPreflightCheck,
} from '../engine/researchPlanner';
import { extractJsonObject } from '../engine/researchJsonUtils';
import { getResearchTemplateDefinition } from '../templates/researchTemplates';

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
			responseLanguage: 'en',
		});

		const fallback = buildFallbackPlan('Zettelkasten', 3, { responseLanguage: 'en' });
		expect(plan.usedFallback).toBe(true);
		expect(plan.subQuestions).toHaveLength(fallback.subQuestions.length);
		expect(plan.subQuestions[0].question).toContain('core concepts');
		expect(plan.estimatedWebCalls).toBe(3);

		const koFallback = buildFallbackPlan('제텔카스텐', 3, { responseLanguage: 'ko' });
		expect(koFallback.subQuestions[0].question).toContain('핵심 개념');
	});

	it('LLM 호출 예외(인증/429/네트워크 등)는 폴백으로 삼키지 않고 즉시 전파한다', async () => {
		const failingProvider: ILLMProvider = {
			providerId: 'mock',
			listModels: vi.fn().mockResolvedValue(['m']),
			chat: vi.fn().mockRejectedValue(new Error('401 Unauthorized')),
			stream: vi.fn().mockResolvedValue({}),
			embed: vi.fn().mockResolvedValue([]),
		};

		await expect(
			generateResearchPlan({
				app: { vault: { getAbstractFileByPath: vi.fn() } } as unknown as App,
				provider: failingProvider,
				modelId: 'm',
				topic: 'Fail Fast',
				scope: 'vault',
				maxSubQuestions: 3,
				maxRounds: 1,
				enableInsightCallouts: false,
				indexer: null,
			}),
		).rejects.toThrow('401 Unauthorized');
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

	it('runVaultPreflightCheck는 질문별 히트·매칭 노트 경로와 고유 볼트 경로를 집계하고 abort 시 조기 중단한다', async () => {
		vi.mocked(searchVault)
			.mockResolvedValueOnce([
				{ chunk: { path: 'Folder/A.md' } },
				{ chunk: { path: 'Folder/A.md' } },
				{ chunk: { path: 'B.md' } },
			] as never)
			.mockResolvedValueOnce([
				{ chunk: { path: 'B.md' } },
				{ chunk: { path: 'C.md' } },
			] as never);

		const indexer = {
			oramaDb: {},
			indexedParentChunks: [{ path: 'Folder/A.md' }],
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
		expect(res.updatedQuestions.map((q) => q.preflightVaultPaths)).toEqual([
			['Folder/A.md', 'B.md'],
			['B.md', 'C.md'],
		]);
		expect(res.totalUniquePaths).toBe(3);

		// 인덱서가 없으면 0건 및 빈 경로 배열 반환
		const emptyRes = await runVaultPreflightCheck({
			app: {} as App,
			indexer: null,
			subQuestions,
		});
		expect(emptyRes.updatedQuestions.map((q) => q.preflightVaultPaths)).toEqual([[], []]);
		expect(emptyRes.totalUniquePaths).toBe(0);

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

	it('vault 전용 및 웹 미연결 vault-web에서는 스키마와 결과에서 webQuery를 제외하고 예상 웹 호출을 0으로 계산한다', async () => {
		const vaultOnlyProvider = createMockProvider(
			JSON.stringify({
				title: 'Vault Study',
				rationale: 'vault only',
				subQuestions: [{ question: 'Core architecture?', vaultQuery: 'architecture' }],
			}),
		);
		const vaultPlan = await generateResearchPlan({
			app: { vault: { getAbstractFileByPath: vi.fn() } } as unknown as App,
			provider: vaultOnlyProvider,
			modelId: 'm',
			topic: 'Obsidian sync',
			scope: 'vault',
			maxSubQuestions: 3,
			maxRounds: 2,
			enableInsightCallouts: false,
			indexer: null,
		});

		const vaultCallArgs = (vaultOnlyProvider.chat as ReturnType<typeof vi.fn>).mock.calls[0];
		const vaultSchema = vaultCallArgs[1].responseFormat.jsonSchema.schema.properties.subQuestions.items;
		expect(vaultSchema.required).toEqual(['question', 'vaultQuery']);
		expect(vaultSchema.properties).not.toHaveProperty('webQuery');
		expect(vaultCallArgs[0][0].content).toContain('Do NOT repeat or copy the original user topic verbatim');
		expect(vaultPlan.subQuestions[0].webQuery).toBe('');
		expect(vaultPlan.estimatedWebCalls).toBe(0);

		// vault-web이지만 웹 미연결 시에도 webQuery 생략 및 예상 웹 호출 0
		const fallbackProvider = createMockProvider(
			JSON.stringify({
				rationale: 'vault fallback',
				subQuestions: [{ question: 'Local patterns?', vaultQuery: 'local patterns' }],
			}),
		);
		const unconfiguredPlan = await generateResearchPlan({
			app: { vault: { getAbstractFileByPath: vi.fn() } } as unknown as App,
			provider: fallbackProvider,
			modelId: 'm',
			topic: 'Obsidian sync',
			scope: 'vault-web',
			maxSubQuestions: 3,
			maxRounds: 2,
			enableInsightCallouts: false,
			indexer: null,
			isWebConfigured: false,
		});
		const unconfCallArgs = (fallbackProvider.chat as ReturnType<typeof vi.fn>).mock.calls[0];
		const unconfSchema = unconfCallArgs[1].responseFormat.jsonSchema.schema.properties.subQuestions.items;
		expect(unconfSchema.required).toEqual(['question', 'vaultQuery']);
		expect(unconfiguredPlan.subQuestions[0].webQuery).toBe('');
		expect(unconfiguredPlan.estimatedWebCalls).toBe(0);

		// web 전용에서는 vaultQuery 제외
		const webOnlyProvider = createMockProvider(
			JSON.stringify({
				rationale: 'web only',
				subQuestions: [{ question: 'Latest benchmarks?', webQuery: 'latest benchmarks' }],
			}),
		);
		const webPlan = await generateResearchPlan({
			app: { vault: { getAbstractFileByPath: vi.fn() } } as unknown as App,
			provider: webOnlyProvider,
			modelId: 'm',
			topic: 'RAG benchmarks',
			scope: 'web',
			maxSubQuestions: 3,
			maxRounds: 1,
			enableInsightCallouts: false,
			indexer: null,
			isWebConfigured: true,
		});
		const webCallArgs = (webOnlyProvider.chat as ReturnType<typeof vi.fn>).mock.calls[0];
		const webSchema = webCallArgs[1].responseFormat.jsonSchema.schema.properties.subQuestions.items;
		expect(webSchema.required).toEqual(['question', 'webQuery']);
		expect(webSchema.properties).not.toHaveProperty('vaultQuery');
		expect(webPlan.subQuestions[0].vaultQuery).toBe('');
		expect(webPlan.estimatedWebCalls).toBe(1);
	});

	it('템플릿 plannerGuidance, 커스텀 템플릿 헤딩 및 추가 지시를 시스템 프롬프트에 주입한다', async () => {
		const compProvider = createMockProvider(
			JSON.stringify({
				rationale: 'compare',
				subQuestions: [{ question: 'Compare A vs B?', vaultQuery: 'a b', webQuery: 'a vs b' }],
			}),
		);
		await generateResearchPlan({
			app: { vault: { getAbstractFileByPath: vi.fn() } } as unknown as App,
			provider: compProvider,
			modelId: 'm',
			topic: 'DB A vs DB B',
			scope: 'vault',
			maxSubQuestions: 3,
			maxRounds: 1,
			enableInsightCallouts: false,
			indexer: null,
			template: getResearchTemplateDefinition('comparison'),
			customInstructions: 'Exclude enterprise pricing',
		});
		const compPrompt = (compProvider.chat as ReturnType<typeof vi.fn>).mock.calls[0][0][0].content as string;
		expect(compPrompt).toContain('Report template (comparison):');
		expect(compPrompt).toContain('Target report sections: Overview & Comparison Criteria');
		expect(compPrompt).toContain('Exclude enterprise pricing');

		const customProvider = createMockProvider(
			JSON.stringify({
				rationale: 'custom',
				subQuestions: [{ question: 'Section alpha?', vaultQuery: 'alpha' }],
			}),
		);
		await generateResearchPlan({
			app: { vault: { getAbstractFileByPath: vi.fn() } } as unknown as App,
			provider: customProvider,
			modelId: 'm',
			topic: 'Custom Report',
			scope: 'vault',
			maxSubQuestions: 3,
			maxRounds: 1,
			enableInsightCallouts: false,
			indexer: null,
			template: getResearchTemplateDefinition('custom'),
			customTemplateHeadings: ['Alpha Section', 'Beta Section'],
		});
		const customPrompt = (customProvider.chat as ReturnType<typeof vi.fn>).mock.calls[0][0][0].content as string;
		expect(customPrompt).toContain('Custom template sections to cover: Alpha Section, Beta Section');
	});

	it('reasoning: off와 4096 출력 토큰 하한을 전달하고 잘림 시 1회 재시도해 플랜을 복구한다', async () => {
		const chatSpy = vi
			.fn()
			.mockResolvedValueOnce({ content: '{"title":"Trunc', finishReason: 'MAX_TOKENS' })
			.mockResolvedValueOnce({
				content: JSON.stringify({
					title: 'Recovered Plan',
					rationale: 'retry worked',
					subQuestions: [{ question: 'Recovered Q1?', vaultQuery: 'q1' }],
				}),
				finishReason: 'stop',
			});
		const provider: ILLMProvider = {
			providerId: 'mock',
			listModels: vi.fn().mockResolvedValue(['m']),
			chat: chatSpy,
			stream: vi.fn().mockResolvedValue({}),
			embed: vi.fn().mockResolvedValue([]),
		};

		const plan = await generateResearchPlan({
			app: { vault: { getAbstractFileByPath: vi.fn() } } as unknown as App,
			provider,
			modelId: 'gemini-2.5-flash',
			topic: 'Retry topic',
			scope: 'vault',
			maxSubQuestions: 3,
			maxRounds: 1,
			enableInsightCallouts: false,
			indexer: null,
		});

		expect(chatSpy).toHaveBeenCalledTimes(2);
		expect(chatSpy.mock.calls[0][1]).toMatchObject({
			maxOutputTokens: 4096,
			reasoning: { effort: 'off' },
		});
		expect(plan.title).toBe('Recovered Plan');
		expect(plan.subQuestions[0].question).toBe('Recovered Q1?');
	});

	it('maxVaultSources/maxWebSources 기반 Map 배치 추정과 preflightChecked 플래그를 정확히 계산한다', async () => {
		// Deep Pro(40+20=60) → ceil(60/6)=10 Map 배치 + 1 Reduce + 2 gap + 1 insight = 14
		expect(
			estimatePlanCalls({
				subQuestionsCount: 6,
				scope: 'vault-web',
				maxRounds: 3,
				enableInsightCallouts: true,
				isWebConfigured: true,
				maxVaultSources: 40,
				maxWebSources: 20,
			}).estimatedLlmCalls,
		).toBe(14);

		// 볼트 전용에서는 웹 한도를 제외: 40 → ceil(40/6)=7 Map + 1 Reduce + 2 gap + 1 insight = 11
		expect(
			estimatePlanCalls({
				subQuestionsCount: 6,
				scope: 'vault',
				maxRounds: 3,
				enableInsightCallouts: true,
				isWebConfigured: true,
				maxVaultSources: 40,
				maxWebSources: 20,
			}),
		).toEqual({ estimatedLlmCalls: 11, estimatedWebCalls: 0 });

		// 웹 미연결 vault-web에서도 웹 한도 제외
		expect(
			estimatePlanCalls({
				subQuestionsCount: 4,
				scope: 'vault-web',
				maxRounds: 2,
				enableInsightCallouts: true,
				isWebConfigured: false,
				maxVaultSources: 24,
				maxWebSources: 12,
			}),
		).toEqual({ estimatedLlmCalls: 1 + 1 + 4 + 1, estimatedWebCalls: 0 });

		// Quick(5+3=8 <= 8) → Map 배치 0
		expect(
			estimatePlanCalls({
				subQuestionsCount: 3,
				scope: 'vault-web',
				maxRounds: 1,
				enableInsightCallouts: false,
				isWebConfigured: true,
				maxVaultSources: 5,
				maxWebSources: 3,
			}),
		).toEqual({ estimatedLlmCalls: 1, estimatedWebCalls: 3 });

		const jsonBody = JSON.stringify({
			title: 'Preflight Flag',
			rationale: 'Because',
			subQuestions: [{ question: 'Q1?', vaultQuery: 'v1', webQuery: 'w1' }],
		});
		const webPlan = await generateResearchPlan({
			app: { vault: { getAbstractFileByPath: vi.fn() } } as unknown as App,
			provider: createMockProvider(jsonBody),
			modelId: 'm',
			topic: 'Web only topic',
			scope: 'web',
			maxSubQuestions: 3,
			maxRounds: 1,
			enableInsightCallouts: false,
			maxVaultSources: 8,
			maxWebSources: 5,
			indexer: null,
		});
		expect(webPlan.preflightChecked).toBe(false);

		const vaultPlan = await generateResearchPlan({
			app: { vault: { getAbstractFileByPath: vi.fn() } } as unknown as App,
			provider: createMockProvider(jsonBody),
			modelId: 'm',
			topic: 'Vault topic',
			scope: 'vault',
			maxSubQuestions: 3,
			maxRounds: 1,
			enableInsightCallouts: false,
			maxVaultSources: 8,
			maxWebSources: 5,
			indexer: null,
		});
		expect(vaultPlan.preflightChecked).toBe(true);
	});
});

import { describe, it, expect, vi } from 'vitest';
import type { ILLMProvider } from '../../../shared/types/llm.types';
import type {
	ResearchEvidenceItem,
	ResearchSubQuestion,
} from '../../../shared/types/research.types';
import { analyzeResearchGaps } from '../engine/researchGapAnalyzer';
import { getResearchTemplateDefinition } from '../templates/researchTemplates';

function createMockProvider(chatImpl: ILLMProvider['chat']): ILLMProvider {
	return {
		providerId: 'mock',
		listModels: vi.fn().mockResolvedValue(['m']),
		chat: chatImpl,
		stream: vi.fn().mockResolvedValue({}),
		embed: vi.fn().mockResolvedValue([]),
	};
}

const SAMPLE_QUESTIONS: ResearchSubQuestion[] = [
	{ id: 'q1', question: 'What is RAG?', vaultQuery: 'rag', webQuery: 'rag', enabled: true },
	{ id: 'q2', question: 'How to evaluate RAG?', vaultQuery: 'rag eval', webQuery: 'rag eval', enabled: true },
	{ id: 'q3', question: 'Disabled question', vaultQuery: 'skip', webQuery: 'skip', enabled: false },
];

const SAMPLE_EVIDENCE: ResearchEvidenceItem[] = [
	{
		id: 'E1',
		sourceType: 'vault',
		title: 'RAG Overview',
		path: 'RAG Overview.md',
		content: 'RAG combines retrieval and generation.',
		snippet: 'RAG combines retrieval and generation.',
		extractStatus: 'full',
		subQuestionIds: ['q1'],
		selected: true,
	},
];

describe('researchGapAnalyzer', () => {
	it('정상 JSON 응답에서 추가 쿼리와 지식 빈틈을 파싱하고 잘못된 subQuestionId는 첫 활성 질문으로 폴백한다', async () => {
		const provider = createMockProvider(
			vi.fn().mockResolvedValue({
				content: JSON.stringify({
					followUpQueries: [
						{ subQuestionId: 'q2', vaultQuery: 'rag metrics', webQuery: 'rag benchmarks' },
						{ subQuestionId: 'unknown-id', vaultQuery: 'fallback vault', webQuery: '' },
						{ subQuestionId: 'q1', vaultQuery: '   ', webQuery: '   ' },
						{ subQuestionId: 'q1', vaultQuery: 'extra query', webQuery: 'extra web' },
					],
					knowledgeGaps: ['  Missing latency metrics  ', '', 'No ablation study'],
				}),
			}),
		);

		const result = await analyzeResearchGaps({
			provider,
			modelId: 'm',
			topic: 'RAG',
			scope: 'vault-web',
			subQuestions: SAMPLE_QUESTIONS,
			evidence: SAMPLE_EVIDENCE,
			maxFollowUps: 2,
			responseLanguage: 'ko',
		});

		expect(result.followUpQuestions).toHaveLength(2);
		expect(result.followUpQuestions[0]).toMatchObject({
			id: 'q2',
			question: 'How to evaluate RAG?',
			vaultQuery: 'rag metrics',
			webQuery: 'rag benchmarks',
			enabled: true,
		});
		expect(result.followUpQuestions[1]).toMatchObject({
			id: 'q1',
			question: 'What is RAG?',
			vaultQuery: 'fallback vault',
			webQuery: 'fallback vault',
			enabled: true,
		});
		expect(result.knowledgeGaps).toEqual(['Missing latency metrics', 'No ablation study']);

		const callArgs = (provider.chat as ReturnType<typeof vi.fn>).mock.calls[0];
		expect(callArgs[0][0].content).toContain('Write knowledgeGaps in ko.');
		expect(callArgs[0][1].content).not.toContain('Disabled question');
	});

	it('활성 질문이 없거나 이미 중단(aborted)된 경우 LLM을 호출하지 않고 빈 결과를 반환한다', async () => {
		const chatSpy = vi.fn();
		const provider = createMockProvider(chatSpy);

		const noActive = await analyzeResearchGaps({
			provider,
			modelId: 'm',
			topic: 'RAG',
			scope: 'vault',
			subQuestions: [{ id: 'q1', question: 'Q1', vaultQuery: 'v', webQuery: 'w', enabled: false }],
			evidence: SAMPLE_EVIDENCE,
		});
		expect(noActive).toEqual({ followUpQuestions: [], knowledgeGaps: [] });

		const ac = new AbortController();
		ac.abort();
		const aborted = await analyzeResearchGaps({
			provider,
			modelId: 'm',
			topic: 'RAG',
			scope: 'vault',
			subQuestions: SAMPLE_QUESTIONS,
			evidence: SAMPLE_EVIDENCE,
			signal: ac.signal,
		});
		expect(aborted).toEqual({ followUpQuestions: [], knowledgeGaps: [] });
		expect(chatSpy).not.toHaveBeenCalled();
	});

	it('잘못된 JSON 또는 LLM 호출 예외 시 빈 결과로 안전 폴백한다', async () => {
		const malformed = createMockProvider(vi.fn().mockResolvedValue({ content: 'not valid json' }));
		expect(
			await analyzeResearchGaps({
				provider: malformed,
				modelId: 'm',
				topic: 'RAG',
				scope: 'vault',
				subQuestions: SAMPLE_QUESTIONS,
				evidence: SAMPLE_EVIDENCE,
			}),
		).toEqual({ followUpQuestions: [], knowledgeGaps: [] });

		const throwing = createMockProvider(vi.fn().mockRejectedValue(new Error('network error')));
		expect(
			await analyzeResearchGaps({
				provider: throwing,
				modelId: 'm',
				topic: 'RAG',
				scope: 'web',
				subQuestions: SAMPLE_QUESTIONS,
				evidence: [],
			}),
		).toEqual({ followUpQuestions: [], knowledgeGaps: [] });
	});

	it('vault 전용 및 웹 미연결 vault-web에서는 갭 분석 스키마에서 webQuery를 제외하고 빈 webQuery로 반환한다', async () => {
		const chatMock = vi.fn().mockResolvedValue({
			content: JSON.stringify({
				followUpQueries: [{ subQuestionId: 'q2', vaultQuery: 'rag evaluation notes' }],
				knowledgeGaps: ['Need local benchmarks'],
			}),
		});
		const provider = createMockProvider(chatMock);

		const result = await analyzeResearchGaps({
			provider,
			modelId: 'm',
			topic: 'RAG',
			scope: 'vault-web',
			subQuestions: SAMPLE_QUESTIONS,
			evidence: SAMPLE_EVIDENCE,
			isWebConfigured: false,
		});

		const callArgs = chatMock.mock.calls[0];
		const itemSchema = callArgs[1].responseFormat.jsonSchema.schema.properties.followUpQueries.items;
		expect(itemSchema.required).toEqual(['subQuestionId', 'vaultQuery']);
		expect(itemSchema.properties).not.toHaveProperty('webQuery');
		expect(result.followUpQuestions).toEqual([
			{
				id: 'q2',
				question: 'How to evaluate RAG?',
				vaultQuery: 'rag evaluation notes',
				webQuery: '',
				enabled: true,
			},
		]);
	});

	it('템플릿 gapGuidance, 커스텀 헤딩 및 추가 지시를 시스템 프롬프트에 포함한다', async () => {
		const chatMock = vi.fn().mockResolvedValue({
			content: JSON.stringify({ followUpQueries: [], knowledgeGaps: [] }),
		});
		const provider = createMockProvider(chatMock);

		await analyzeResearchGaps({
			provider,
			modelId: 'm',
			topic: 'Migration Decision',
			scope: 'vault',
			subQuestions: SAMPLE_QUESTIONS,
			evidence: SAMPLE_EVIDENCE,
			template: getResearchTemplateDefinition('decision-memo'),
			customInstructions: 'Focus on migration rollback cost',
		});
		const sysPrompt = chatMock.mock.calls[0][0][0].content as string;
		expect(sysPrompt).toContain('Report template focus (decision-memo):');
		expect(sysPrompt).toContain('Focus on migration rollback cost');

		await analyzeResearchGaps({
			provider,
			modelId: 'm',
			topic: 'Custom Gap',
			scope: 'vault',
			subQuestions: SAMPLE_QUESTIONS,
			evidence: SAMPLE_EVIDENCE,
			template: getResearchTemplateDefinition('custom'),
			customTemplateHeadings: ['Security Audit', 'Rollout Plan'],
		});
		const customSysPrompt = chatMock.mock.calls[1][0][0].content as string;
		expect(customSysPrompt).toContain('Custom template sections requiring evidence: Security Audit, Rollout Plan');
	});

	it('reasoning: off와 4096 출력 토큰 하한을 전달하고 잘림 시 1회 재시도해 복구한다', async () => {
		const chatMock = vi
			.fn()
			.mockResolvedValueOnce({ content: '{"followUpQueries":[', finishReason: 'length' })
			.mockResolvedValueOnce({
				content: JSON.stringify({
					followUpQueries: [{ subQuestionId: 'q2', vaultQuery: 'recovered eval' }],
					knowledgeGaps: ['recovered gap'],
				}),
				finishReason: 'stop',
			});
		const provider = createMockProvider(chatMock);

		const result = await analyzeResearchGaps({
			provider,
			modelId: 'gpt-5',
			topic: 'RAG',
			scope: 'vault',
			subQuestions: SAMPLE_QUESTIONS,
			evidence: SAMPLE_EVIDENCE,
		});

		expect(chatMock).toHaveBeenCalledTimes(2);
		expect(chatMock.mock.calls[0][1]).toMatchObject({
			maxOutputTokens: 4096,
			reasoning: { effort: 'off' },
		});
		expect(result.knowledgeGaps).toEqual(['recovered gap']);
		expect(result.followUpQuestions[0].vaultQuery).toBe('recovered eval');
	});

	it('대용량 vault+web 근거에서 앞쪽 볼트 슬라이스 편향 없이 웹 출처를 갭 분석에 포함한다', async () => {
		const largeEvidence: ResearchEvidenceItem[] = [
			...Array.from({ length: 40 }, (_, i) => ({
				id: `E${i + 1}`,
				sourceType: 'vault' as const,
				title: `Vault ${i + 1}`,
				path: `V/${i + 1}.md`,
				content: 'c',
				snippet: 's',
				extractStatus: 'full' as const,
				subQuestionIds: ['q1'],
				selected: true,
			})),
			...Array.from({ length: 20 }, (_, i) => ({
				id: `E${41 + i}`,
				sourceType: 'web' as const,
				title: `Web ${i + 1}`,
				url: `https://w${i + 1}.example.com`,
				content: 'c',
				snippet: 's',
				extractStatus: 'full' as const,
				subQuestionIds: ['q2'],
				selected: true,
			})),
		];
		const chatMock = vi.fn().mockResolvedValue({
			content: '{"followUpQueries":[],"knowledgeGaps":[]}',
		});
		const provider = createMockProvider(chatMock);

		await analyzeResearchGaps({
			provider,
			modelId: 'm',
			topic: 'Balanced Gap',
			scope: 'vault-web',
			subQuestions: SAMPLE_QUESTIONS,
			evidence: largeEvidence,
		});

		const userPrompt = chatMock.mock.calls[0][0][1].content as string;
		expect(userPrompt).toContain('(vault)');
		expect(userPrompt).toContain('(web)');
		expect(userPrompt).toContain('[E41] (web)');
		expect(userPrompt).toContain('[E60] (web)');
	});
});

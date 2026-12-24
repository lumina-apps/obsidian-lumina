/**
 * researchGapAnalyzer.ts
 *
 * Standard / Deep 모드(Pro 전용)에서 현재 수집된 근거의 부족한 부분을 평가하고,
 * 추가 탐색이 필요한 하위 질문의 보강 검색 쿼리·상충 후보·지식 빈틈을 도출합니다.
 */

import type { ILLMProvider, ResponseFormatOptions } from '../../../shared/types/llm.types';
import type {
	ResearchEvidenceItem,
	ResearchScope,
	ResearchSubQuestion,
} from '../../../shared/types/research.types';
import { extractJsonObject } from './researchJsonUtils';

const GAP_MAX_OUTPUT_TOKENS = 1200;

const GAP_RESPONSE_FORMAT: ResponseFormatOptions = {
	type: 'json_schema',
	jsonSchema: {
		name: 'research_gap_analysis',
		description: 'Evaluation of missing evidence and follow-up search queries',
		schema: {
			type: 'object',
			properties: {
				followUpQueries: {
					type: 'array',
					items: {
						type: 'object',
						properties: {
							subQuestionId: { type: 'string' },
							vaultQuery: { type: 'string' },
							webQuery: { type: 'string' },
						},
						required: ['subQuestionId', 'vaultQuery', 'webQuery'],
						additionalProperties: false,
					},
				},
				knowledgeGaps: {
					type: 'array',
					items: { type: 'string' },
				},
			},
			required: ['followUpQueries', 'knowledgeGaps'],
			additionalProperties: false,
		},
		strict: true,
	},
};

/** 갭 분석 결과 */
export interface GapAnalysisResult {
	/** 다음 라운드에서 검색할 추가 쿼리 목록 */
	followUpQuestions: ResearchSubQuestion[];
	/** 현재 근거만으로 해결되지 않은 지식 빈틈 목록 */
	knowledgeGaps: string[];
}

/** 갭 분석 입력 파라미터 */
export interface AnalyzeResearchGapsParams {
	provider: ILLMProvider;
	modelId: string;
	topic: string;
	scope: ResearchScope;
	subQuestions: readonly ResearchSubQuestion[];
	evidence: readonly ResearchEvidenceItem[];
	maxFollowUps?: number;
	responseLanguage?: string;
	signal?: AbortSignal;
}

/**
 * 현재 수집된 근거 요약을 평가해 부족한 질문에 대한 추가 쿼리와 지식 빈틈을 반환합니다.
 * JSON 파싱/호출 실패 시 안전하게 빈 결과를 반환해 합성 단계로 이어집니다.
 */
export async function analyzeResearchGaps(
	params: AnalyzeResearchGapsParams,
): Promise<GapAnalysisResult> {
	const enabled = params.subQuestions.filter((q) => q.enabled);
	if (enabled.length === 0 || params.signal?.aborted) {
		return { followUpQuestions: [], knowledgeGaps: [] };
	}

	const maxFollowUps = params.maxFollowUps ?? 3;
	const evidenceDigest = params.evidence
		.slice(0, 30)
		.map(
			(item) =>
				`- [${item.id}] (${item.sourceType}) ${item.title} | Q: ${item.subQuestionIds.join(',')} | ${item.snippet.slice(0, 160)}`,
		)
		.join('\n');

	const questionsDigest = enabled
		.map((q) => `- ${q.id}: ${q.question}`)
		.join('\n');

	const langHint = params.responseLanguage && params.responseLanguage !== 'auto'
		? `Write knowledgeGaps in ${params.responseLanguage}.`
		: 'Write knowledgeGaps in the same language as the topic.';

	const systemPrompt = [
		'You are a strict research gap analyzer.',
		`Given the sub-questions and collected evidence, identify up to ${maxFollowUps} targeted follow-up search queries for weak or unsupported sub-questions.`,
		'If all sub-questions are already well supported, return an empty followUpQueries array.',
		'List concrete unanswered aspects in knowledgeGaps.',
		langHint,
		'Return strictly JSON matching the schema.',
	].join('\n');

	try {
		const res = await params.provider.chat(
			[
				{ role: 'system', content: systemPrompt },
				{
					role: 'user',
					content: [
						`Topic: ${params.topic}`,
						`Scope: ${params.scope}`,
						'',
						'Sub-questions:',
						questionsDigest,
						'',
						'Collected evidence:',
						evidenceDigest || '(none)',
					].join('\n'),
				},
			],
			{
				model: params.modelId,
				temperature: 0.2,
				maxOutputTokens: GAP_MAX_OUTPUT_TOKENS,
				responseFormat: GAP_RESPONSE_FORMAT,
				signal: params.signal,
			},
		);

		const json = extractJsonObject(res.content);
		if (!json) return { followUpQuestions: [], knowledgeGaps: [] };

		const validIds = new Set(enabled.map((q) => q.id));
		const followUpQuestions: ResearchSubQuestion[] = [];
		if (Array.isArray(json.followUpQueries)) {
			for (const entry of json.followUpQueries) {
				if (!entry || typeof entry !== 'object') continue;
				const rec = entry as Record<string, unknown>;
				const subId = typeof rec.subQuestionId === 'string' && validIds.has(rec.subQuestionId)
					? rec.subQuestionId
					: enabled[0].id;
				const vaultQuery = typeof rec.vaultQuery === 'string' ? rec.vaultQuery.trim() : '';
				const webQuery = typeof rec.webQuery === 'string' ? rec.webQuery.trim() : '';
				if (!vaultQuery && !webQuery) continue;
				const parent = enabled.find((q) => q.id === subId);
				followUpQuestions.push({
					id: subId,
					question: parent?.question ?? params.topic,
					vaultQuery: vaultQuery || webQuery,
					webQuery: webQuery || vaultQuery,
					enabled: true,
				});
				if (followUpQuestions.length >= maxFollowUps) break;
			}
		}

		const knowledgeGaps: string[] = [];
		if (Array.isArray(json.knowledgeGaps)) {
			for (const gap of json.knowledgeGaps) {
				if (typeof gap === 'string' && gap.trim()) {
					knowledgeGaps.push(gap.trim());
				}
			}
		}

		return { followUpQuestions, knowledgeGaps };
	} catch {
		return { followUpQuestions: [], knowledgeGaps: [] };
	}
}

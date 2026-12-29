/**
 * researchGapAnalyzer.ts
 *
 * Standard / Deep 모드(Pro 전용)에서 현재 수집된 근거의 부족한 부분을 평가하고,
 * 추가 탐색이 필요한 하위 질문의 보강 검색 쿼리·상충 후보·지식 빈틈을 도출합니다.
 */

import { chatWithTruncationRetry } from '../../../core/llm-providers/reasoningSafeCall';
import type { ILLMProvider, ResponseFormatOptions } from '../../../shared/types/llm.types';
import type {
	ResearchEvidenceItem,
	ResearchScope,
	ResearchSubQuestion,
} from '../../../shared/types/research.types';
import type { ResearchTemplateDefinition } from '../templates/researchTemplates';
import { selectBalancedEvidenceSample } from './evidenceStore';
import { extractJsonObject } from './researchJsonUtils';

const GAP_MAX_OUTPUT_TOKENS = 4096;

/** 검색 범위에 맞춰 필요한 쿼리 필드만 포함한 갭 분석 JSON 스키마를 생성합니다. */
function buildGapResponseFormat(includeVault: boolean, includeWeb: boolean): ResponseFormatOptions {
	const itemProperties: Record<string, { type: string }> = {
		subQuestionId: { type: 'string' },
	};
	const itemRequired: string[] = ['subQuestionId'];
	if (includeVault) {
		itemProperties.vaultQuery = { type: 'string' };
		itemRequired.push('vaultQuery');
	}
	if (includeWeb) {
		itemProperties.webQuery = { type: 'string' };
		itemRequired.push('webQuery');
	}
	return {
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
							properties: itemProperties,
							required: itemRequired,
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
}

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
	/** 웹 검색 프로바이더 연결 여부 (생략 시 기존 호환성을 위해 true로 간주) */
	isWebConfigured?: boolean;
	/** 선택된 리서치 보고서 템플릿 정의 (부족 근거 평가 관점 연동용) */
	template?: ResearchTemplateDefinition;
	/** 커스텀 템플릿(`custom`)에서 추출한 섹션 헤딩 목록 */
	customTemplateHeadings?: readonly string[];
	/** 사용자 추가 지시 사항 */
	customInstructions?: string;
	/** 첫 토큰 대기 타임아웃(ms) */
	ttftTimeoutMs?: number;
	/** 스트림 토큰 간 유휴 타임아웃(ms) */
	interTokenTimeoutMs?: number;
	signal?: AbortSignal;
}

/**
 * 현재 수집된 근거 요약을 평가해 부족한 질문에 대한 추가 쿼리와 지식 빈틈을 반환합니다.
 * JSON 파싱/호출 실패 시 안전하게 빈 결과를 반환해 합성 단계로 이어집니다.
 */
export async function analyzeResearchGaps(
	params: AnalyzeResearchGapsParams,
): Promise<GapAnalysisResult> {
	const enabled = params.subQuestions.filter((q) => q.enabled && q.question.trim().length > 0);
	if (enabled.length === 0 || params.signal?.aborted) {
		return { followUpQuestions: [], knowledgeGaps: [] };
	}

	const includeVault = params.scope !== 'web';
	const includeWeb = params.scope !== 'vault' && (params.isWebConfigured ?? true);
	const effectiveScopeLabel = includeVault && includeWeb ? 'vault-web' : includeWeb ? 'web' : 'vault';

	const maxFollowUps = params.maxFollowUps ?? 3;
	const evidenceDigest = selectBalancedEvidenceSample(params.evidence, 30)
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

	const templateLines: string[] = [];
	if (params.template) {
		templateLines.push(`Report template focus (${params.template.id}): ${params.template.gapGuidance}`);
		if (params.template.id === 'custom' && params.customTemplateHeadings && params.customTemplateHeadings.length > 0) {
			templateLines.push(`Custom template sections requiring evidence: ${params.customTemplateHeadings.join(', ')}`);
		}
	}
	const trimmedInstructions = params.customInstructions?.trim();

	const systemPrompt = [
		'You are a strict research gap analyzer.',
		`Given the sub-questions and collected evidence, identify up to ${maxFollowUps} targeted follow-up search queries for weak or unsupported sub-questions.`,
		...templateLines,
		...(trimmedInstructions ? [`Additional user instructions: ${trimmedInstructions}`] : []),
		'If all sub-questions are already well supported, return an empty followUpQueries array.',
		'List concrete unanswered aspects in knowledgeGaps.',
		langHint,
		'Return strictly JSON matching the schema.',
	].join('\n');

	try {
		const res = await chatWithTruncationRetry({
			provider: params.provider,
			messages: [
				{ role: 'system', content: systemPrompt },
				{
					role: 'user',
					content: [
						`Topic: ${params.topic}`,
						`Scope: ${effectiveScopeLabel}`,
						'',
						'Sub-questions:',
						questionsDigest,
						'',
						'Collected evidence:',
						evidenceDigest || '(none)',
					].join('\n'),
				},
			],
			options: {
				model: params.modelId,
				temperature: 0.2,
				maxOutputTokens: GAP_MAX_OUTPUT_TOKENS,
				reasoning: { effort: 'off' },
				responseFormat: buildGapResponseFormat(includeVault, includeWeb),
				...(params.ttftTimeoutMs !== undefined ? { ttftTimeoutMs: params.ttftTimeoutMs } : {}),
				...(params.interTokenTimeoutMs !== undefined ? { interTokenTimeoutMs: params.interTokenTimeoutMs } : {}),
				signal: params.signal,
			},
		});

		const json = extractJsonObject(res.cleanedContent);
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
				const rawVault = includeVault && typeof rec.vaultQuery === 'string' ? rec.vaultQuery.trim() : '';
				const rawWeb = includeWeb && typeof rec.webQuery === 'string' ? rec.webQuery.trim() : '';
				if (!rawVault && !rawWeb) continue;
				const parent = enabled.find((q) => q.id === subId);
				followUpQuestions.push({
					id: subId,
					question: parent?.question ?? params.topic,
					vaultQuery: includeVault ? (rawVault || rawWeb) : '',
					webQuery: includeWeb ? (rawWeb || rawVault) : '',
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

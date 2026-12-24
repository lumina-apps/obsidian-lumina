/**
 * researchPlanner.ts
 *
 * 사용자 주제를 편집 가능한 하위 질문 및 볼트/웹 검색 쿼리로 분해합니다.
 * - 네이티브 Structured Output(`json_schema`) 우선 시도 → 텍스트 JSON 추출 → 결정론적 기본 플랜 폴백
 * - LLM 호출 없이 가벼운 볼트 검색(Pre-flight)으로 하위 질문별 매칭 노트 수를 미리 집계합니다.
 */

import type { App } from 'obsidian';
import type { ILLMProvider, ResponseFormatOptions } from '../../../shared/types/llm.types';
import type {
	ResearchPlan,
	ResearchScope,
	ResearchSubQuestion,
} from '../../../shared/types/research.types';
import { stripAllReasoningBlocks } from '../../../shared/utils/llmTextSanitizer';
import type { VaultIndexer } from '../../rag/indexer';
import { searchVault } from '../../rag/search';
import { cleanReportTitle } from '../writer/researchNoteWriter';

const PLAN_MAX_OUTPUT_TOKENS = 1800;
const PREFLIGHT_TOP_K = 8;

const PLAN_RESPONSE_FORMAT: ResponseFormatOptions = {
	type: 'json_schema',
	jsonSchema: {
		name: 'deep_research_plan',
		description: 'Decomposed sub-questions and search queries for deep research',
		schema: {
			type: 'object',
			properties: {
				title: { type: 'string' },
				rationale: { type: 'string' },
				subQuestions: {
					type: 'array',
					items: {
						type: 'object',
						properties: {
							question: { type: 'string' },
							vaultQuery: { type: 'string' },
							webQuery: { type: 'string' },
						},
						required: ['question', 'vaultQuery', 'webQuery'],
						additionalProperties: false,
					},
				},
			},
			required: ['title', 'rationale', 'subQuestions'],
			additionalProperties: false,
		},
		strict: true,
	},
};

interface RawPlanJson {
	title?: unknown;
	rationale?: unknown;
	subQuestions?: unknown;
}

/**
 * 응답 텍스트에서 JSON 객체를 안전하게 추출합니다 (코드펜스·앞뒤 설명문 허용).
 */
export function extractJsonObject(rawText: string): Record<string, unknown> | null {
	const cleaned = stripAllReasoningBlocks(rawText).trim();
	if (!cleaned) return null;

	const candidates: string[] = [cleaned];
	const fenceMatch = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/i);
	if (fenceMatch && fenceMatch[1]) {
		candidates.unshift(fenceMatch[1].trim());
	}
	const firstBrace = cleaned.indexOf('{');
	const lastBrace = cleaned.lastIndexOf('}');
	if (firstBrace !== -1 && lastBrace > firstBrace) {
		candidates.push(cleaned.slice(firstBrace, lastBrace + 1));
	}

	for (const candidate of candidates) {
		try {
			const parsed: unknown = JSON.parse(candidate);
			if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
				return parsed as Record<string, unknown>;
			}
		} catch {
			// 다음 후보 시도
		}
	}
	return null;
}

/**
 * JSON 응답에서 하위 질문 목록을 정규화해 추출합니다.
 */
function parseSubQuestionsFromJson(
	parsed: Record<string, unknown>,
	maxSubQuestions: number,
): { title?: string; rationale: string; subQuestions: ResearchSubQuestion[] } | null {
	const raw = parsed as RawPlanJson;
	if (!Array.isArray(raw.subQuestions) || raw.subQuestions.length === 0) {
		return null;
	}

	const subQuestions: ResearchSubQuestion[] = [];
	for (const entry of raw.subQuestions) {
		if (!entry || typeof entry !== 'object') continue;
		const rec = entry as Record<string, unknown>;
		const question = typeof rec.question === 'string' ? rec.question.trim() : '';
		if (!question) continue;
		const vaultQuery =
			typeof rec.vaultQuery === 'string' && rec.vaultQuery.trim()
				? rec.vaultQuery.trim()
				: question;
		const webQuery =
			typeof rec.webQuery === 'string' && rec.webQuery.trim()
				? rec.webQuery.trim()
				: question;
		subQuestions.push({
			id: `q${subQuestions.length + 1}`,
			question,
			vaultQuery,
			webQuery,
			enabled: true,
		});
		if (subQuestions.length >= maxSubQuestions) break;
	}

	if (subQuestions.length === 0) return null;
	const title = typeof raw.title === 'string' ? cleanReportTitle(raw.title) : '';
	const rationale = typeof raw.rationale === 'string' ? raw.rationale.trim() : '';
	return { ...(title ? { title } : {}), rationale, subQuestions };
}

/**
 * LLM JSON 파싱 실패 시에도 플랜 검토 단계가 멈추지 않도록 결정론적 기본 플랜을 생성합니다.
 */
export function buildFallbackPlan(topic: string, maxSubQuestions: number): {
	title: string;
	rationale: string;
	subQuestions: ResearchSubQuestion[];
} {
	const clean = topic.trim();
	const templates = [
		`${clean} — 핵심 개념과 현재 맥락`,
		`${clean} — 주요 근거, 사례, 상충하는 관점`,
		`${clean} — 실무 적용 방안 및 한계점`,
	];
	const subQuestions = templates.slice(0, Math.max(1, maxSubQuestions)).map((question, idx) => ({
		id: `q${idx + 1}`,
		question,
		vaultQuery: clean,
		webQuery: clean,
		enabled: true,
	}));
	return { title: cleanReportTitle(clean), rationale: '', subQuestions };
}

/** 예상 LLM/웹 호출 횟수를 계산합니다. */
export function estimatePlanCalls(params: {
	subQuestionsCount: number;
	scope: ResearchScope;
	maxRounds: number;
	enableInsightCallouts: boolean;
}): { estimatedLlmCalls: number; estimatedWebCalls: number } {
	const { subQuestionsCount, scope, maxRounds, enableInsightCallouts } = params;
	const activeQ = Math.max(1, subQuestionsCount);
	const gapRounds = Math.max(0, maxRounds - 1);
	const mapCalls = activeQ > 4 ? Math.ceil(activeQ / 2) : 0;
	const synthCalls = 1 + mapCalls;
	const insightCalls = enableInsightCallouts ? 1 : 0;
	const estimatedLlmCalls = gapRounds + synthCalls + insightCalls;

	const estimatedWebCalls = scope === 'vault' ? 0 : activeQ * maxRounds;
	return { estimatedLlmCalls, estimatedWebCalls };
}

/** 볼트 사전진단(Pre-flight) 입력 파라미터 */
export interface RunPreflightCheckParams {
	app: App;
	indexer: VaultIndexer | null;
	subQuestions: ResearchSubQuestion[];
	allowedPaths?: string[] | null;
	minSimilarity?: number;
	hybridAlpha?: number;
	signal?: AbortSignal;
}

/**
 * LLM 호출 없이 각 하위 질문의 볼트 검색 매칭 노트 수를 계산합니다.
 */
export async function runVaultPreflightCheck(
	params: RunPreflightCheckParams,
): Promise<{ updatedQuestions: ResearchSubQuestion[]; totalUniquePaths: number }> {
	const { indexer, subQuestions, allowedPaths, minSimilarity = 0.0, hybridAlpha = 0.5, signal } = params;
	if (!indexer || !indexer.oramaDb || indexer.indexedParentChunks.length === 0) {
		return {
			updatedQuestions: subQuestions.map((q) => ({ ...q, preflightVaultHits: 0 })),
			totalUniquePaths: 0,
		};
	}

	const uniqueAllPaths = new Set<string>();
	const corpusDf = indexer.getCorpusTokenDf?.();
	const updatedQuestions: ResearchSubQuestion[] = [];

	for (const q of subQuestions) {
		if (signal?.aborted) break;
		try {
			const results = await searchVault(
				q.vaultQuery || q.question,
				indexer.indexedParentChunks,
				indexer.oramaDb,
				(texts: string[]) => indexer.embed(texts),
				PREFLIGHT_TOP_K,
				minSimilarity,
				hybridAlpha,
				allowedPaths ?? undefined,
				{
					app: params.app,
					enableLinkExpansion: false,
					maxChunksPerPath: 1,
					...(corpusDf ? { corpusDf } : {}),
				},
			);
			const qPaths = new Set<string>();
			for (const r of results) {
				qPaths.add(r.chunk.path);
				uniqueAllPaths.add(r.chunk.path);
			}
			updatedQuestions.push({ ...q, preflightVaultHits: qPaths.size });
		} catch {
			updatedQuestions.push({ ...q, preflightVaultHits: 0 });
		}
	}

	return {
		updatedQuestions: updatedQuestions.length === subQuestions.length ? updatedQuestions : subQuestions,
		totalUniquePaths: uniqueAllPaths.size,
	};
}

/** 리서치 플랜 생성 파라미터 */
export interface GenerateResearchPlanParams {
	app: App;
	provider: ILLMProvider;
	modelId: string;
	topic: string;
	scope: ResearchScope;
	maxSubQuestions: number;
	maxRounds: number;
	enableInsightCallouts: boolean;
	indexer: VaultIndexer | null;
	allowedPaths?: string[] | null;
	responseLanguage?: string;
	minSimilarity?: number;
	hybridAlpha?: number;
	signal?: AbortSignal;
}

/**
 * 주제를 하위 질문과 검색 쿼리로 분해하고 볼트 사전진단을 수행해 플랜을 반환합니다.
 */
export async function generateResearchPlan(
	params: GenerateResearchPlanParams,
): Promise<ResearchPlan> {
	const cleanTopic = params.topic.trim();
	const targetCount = Math.max(2, Math.min(params.maxSubQuestions, 8));
	const langInstruction = params.responseLanguage && params.responseLanguage !== 'auto'
		? `Write questions and rationale in ${params.responseLanguage}.`
		: 'Write questions and rationale in the same language as the topic.';

	const systemPrompt = [
		'You are a careful research planner for a personal knowledge base (Obsidian vault) and web search assistant.',
		'Provide a concise, editorial noun-phrase report title (15-50 chars, suitable as a note filename, without conversational requests or trailing question marks).',
		`Decompose the user topic into 3 to ${targetCount} distinct, non-overlapping sub-questions (never exceed ${targetCount}).`,
		'For each sub-question provide:',
		'- question: concise research sub-question',
		'- vaultQuery: focused semantic keywords suited for searching personal notes',
		'- webQuery: crisp search-engine query suited for web search',
		langInstruction,
		'Return strictly JSON matching the requested schema.',
	].join('\n');

	let parsedPlan: { title?: string; rationale: string; subQuestions: ResearchSubQuestion[] } | null = null;

	try {
		const res = await params.provider.chat(
			[
				{ role: 'system', content: systemPrompt },
				{ role: 'user', content: `Research topic: ${cleanTopic}\nSearch scope: ${params.scope}` },
			],
			{
				model: params.modelId,
				temperature: 0.2,
				maxOutputTokens: PLAN_MAX_OUTPUT_TOKENS,
				responseFormat: PLAN_RESPONSE_FORMAT,
				signal: params.signal,
			},
		);
		const json = extractJsonObject(res.content);
		if (json) {
			parsedPlan = parseSubQuestionsFromJson(json, params.maxSubQuestions);
		}
	} catch {
		if (params.signal?.aborted) throw new Error('Planning aborted');
		parsedPlan = null;
	}

	const finalPlan = parsedPlan ?? buildFallbackPlan(cleanTopic, params.maxSubQuestions);
	let subQuestions = finalPlan.subQuestions;
	let totalPreflightVaultHits = 0;

	if (params.scope !== 'web' && !params.signal?.aborted) {
		const preflight = await runVaultPreflightCheck({
			app: params.app,
			indexer: params.indexer,
			subQuestions,
			allowedPaths: params.allowedPaths,
			minSimilarity: params.minSimilarity,
			hybridAlpha: params.hybridAlpha,
			signal: params.signal,
		});
		subQuestions = preflight.updatedQuestions;
		totalPreflightVaultHits = preflight.totalUniquePaths;
	}

	const { estimatedLlmCalls, estimatedWebCalls } = estimatePlanCalls({
		subQuestionsCount: subQuestions.length,
		scope: params.scope,
		maxRounds: params.maxRounds,
		enableInsightCallouts: params.enableInsightCallouts,
	});

	return {
		topic: cleanTopic,
		title: finalPlan.title || cleanReportTitle(cleanTopic),
		rationale: finalPlan.rationale,
		subQuestions,
		estimatedLlmCalls,
		estimatedWebCalls,
		totalPreflightVaultHits,
	};
}

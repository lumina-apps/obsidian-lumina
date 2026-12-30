/**
 * researchPlanner.ts
 *
 * 사용자 주제를 편집 가능한 하위 질문 및 볼트/웹 검색 쿼리로 분해합니다.
 * - 네이티브 Structured Output(`json_schema`) 우선 시도 → 텍스트 JSON 추출 → 결정론적 기본 플랜 폴백
 * - LLM 호출 없이 가벼운 볼트 검색(Pre-flight)으로 하위 질문별 매칭 노트 수를 미리 집계합니다.
 */

import type { App } from 'obsidian';
import { chatWithTruncationRetry } from '../../../core/llm-providers/reasoningSafeCall';
import { debugLogger } from '../../../shared/debugLogger';
import { t } from '../../../shared/locales/helpers';
import type { ILLMProvider, ResponseFormatOptions } from '../../../shared/types/llm.types';
import type {
	ResearchPlan,
	ResearchScope,
	ResearchSubQuestion,
} from '../../../shared/types/research.types';
import type { VaultIndexer } from '../../rag/indexer';
import { searchVault } from '../../rag/search';
import { cleanReportTitle } from '../writer/researchNoteWriter';
import type { ResearchTemplateDefinition } from '../templates/researchTemplates';
import { extractJsonObject } from './researchJsonUtils';
import { MAP_BATCH_SIZE, SINGLE_PASS_MAX_ITEMS } from './researchSynthesizer';

export { extractJsonObject } from './researchJsonUtils';

const PLAN_MAX_OUTPUT_TOKENS = 4096;
const PREFLIGHT_TOP_K = 8;

/** 검색 범위에 맞춰 필요한 쿼리 필드만 포함한 플랜 JSON 스키마를 생성합니다. */
function buildPlanResponseFormat(includeVault: boolean, includeWeb: boolean): ResponseFormatOptions {
	const itemProperties: Record<string, { type: string }> = {
		question: { type: 'string' },
	};
	const itemRequired: string[] = ['question'];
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
							properties: itemProperties,
							required: itemRequired,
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
}

interface RawPlanJson {
	title?: unknown;
	rationale?: unknown;
	subQuestions?: unknown;
}

/**
 * JSON 응답에서 하위 질문 목록을 정규화해 추출합니다.
 */
function parseSubQuestionsFromJson(
	parsed: Record<string, unknown>,
	maxSubQuestions: number,
	options?: { includeVault?: boolean; includeWeb?: boolean },
): { title?: string; rationale: string; subQuestions: ResearchSubQuestion[] } | null {
	const raw = parsed as RawPlanJson;
	if (!Array.isArray(raw.subQuestions) || raw.subQuestions.length === 0) {
		return null;
	}

	const includeVault = options?.includeVault ?? true;
	const includeWeb = options?.includeWeb ?? true;
	const subQuestions: ResearchSubQuestion[] = [];
	for (const entry of raw.subQuestions) {
		if (!entry || typeof entry !== 'object') continue;
		const rec = entry as Record<string, unknown>;
		const question = typeof rec.question === 'string' ? rec.question.trim() : '';
		if (!question) continue;
		const vaultQuery = includeVault
			? typeof rec.vaultQuery === 'string' && rec.vaultQuery.trim()
				? rec.vaultQuery.trim()
				: question
			: '';
		const webQuery = includeWeb
			? typeof rec.webQuery === 'string' && rec.webQuery.trim()
				? rec.webQuery.trim()
				: question
			: '';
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

/** 11개 지원 언어별 폴백 하위 질문 템플릿 */
const FALLBACK_TEMPLATES_BY_LANG: Readonly<Record<string, readonly [string, string, string]>> = {
	en: [
		'{{topic}} — core concepts and current context',
		'{{topic}} — key evidence, examples, and contrasting perspectives',
		'{{topic}} — practical applications and limitations',
	],
	ko: [
		'{{topic}} — 핵심 개념과 현재 맥락',
		'{{topic}} — 주요 근거, 사례, 상충하는 관점',
		'{{topic}} — 실무 적용 방안 및 한계점',
	],
	ja: [
		'{{topic}} — 核心概念と現在の文脈',
		'{{topic}} — 主な根拠・事例・相反する視点',
		'{{topic}} — 実務への適用と限界',
	],
	zh: [
		'{{topic}} — 核心概念与当前背景',
		'{{topic}} — 主要依据、案例与对立观点',
		'{{topic}} — 实际应用与局限性',
	],
	'zh-tw': [
		'{{topic}} — 核心概念與當前背景',
		'{{topic}} — 主要依據、案例與對立觀點',
		'{{topic}} — 實際應用與局限性',
	],
	es: [
		'{{topic}} — conceptos clave y contexto actual',
		'{{topic}} — evidencia principal, ejemplos y perspectivas opuestas',
		'{{topic}} — aplicaciones prácticas y limitaciones',
	],
	pt: [
		'{{topic}} — conceitos centrais e contexto atual',
		'{{topic}} — evidências principais, exemplos e perspectivas contrastantes',
		'{{topic}} — aplicações práticas e limitações',
	],
	de: [
		'{{topic}} — Kernkonzepte und aktueller Kontext',
		'{{topic}} — zentrale Belege, Beispiele und gegensätzliche Perspektiven',
		'{{topic}} — praktische Anwendung und Grenzen',
	],
	fr: [
		'{{topic}} — concepts clés et contexte actuel',
		'{{topic}} — preuves principales, exemples et points de vue divergents',
		'{{topic}} — applications pratiques et limites',
	],
	ru: [
		'{{topic}} — ключевые понятия и текущий контекст',
		'{{topic}} — основные факты, примеры и альтернативные точки зрения',
		'{{topic}} — практическое применение и ограничения',
	],
	it: [
		'{{topic}} — concetti chiave e contesto attuale',
		'{{topic}} — evidenze principali, esempi e prospettive contrastanti',
		'{{topic}} — applicazioni pratiche e limiti',
	],
};

function resolveFallbackTemplates(cleanTopic: string, responseLanguage?: string): string[] {
	const rawLang = responseLanguage?.trim().toLowerCase();
	if (rawLang && rawLang !== 'auto') {
		const normalized =
			rawLang === 'zh-hant' || rawLang === 'zh-hk' || rawLang === 'zh-mo'
				? 'zh-tw'
				: rawLang.startsWith('zh') && rawLang !== 'zh-tw'
					? 'zh'
					: (FALLBACK_TEMPLATES_BY_LANG[rawLang] ? rawLang : rawLang.split('-')[0]);
		const langSet = FALLBACK_TEMPLATES_BY_LANG[normalized];
		if (langSet) {
			return langSet.map((tpl) => tpl.replace('{{topic}}', cleanTopic));
		}
	}
	return [
		t('deepResearch.plan.fallbackQ1', { topic: cleanTopic }),
		t('deepResearch.plan.fallbackQ2', { topic: cleanTopic }),
		t('deepResearch.plan.fallbackQ3', { topic: cleanTopic }),
	];
}

/**
 * LLM JSON 파싱 실패 시에도 플랜 검토 단계가 멈추지 않도록 결정론적 기본 플랜을 생성합니다.
 */
export function buildFallbackPlan(
	topic: string,
	maxSubQuestions: number,
	options?: { includeVault?: boolean; includeWeb?: boolean; responseLanguage?: string },
): {
	title: string;
	rationale: string;
	subQuestions: ResearchSubQuestion[];
} {
	const includeVault = options?.includeVault ?? true;
	const includeWeb = options?.includeWeb ?? true;
	const clean = topic.trim();
	const templates = resolveFallbackTemplates(clean, options?.responseLanguage);
	const subQuestions = templates.slice(0, Math.max(1, maxSubQuestions)).map((question, idx) => ({
		id: `q${idx + 1}`,
		question,
		vaultQuery: includeVault ? clean : '',
		webQuery: includeWeb ? clean : '',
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
	/** 웹 검색 프로바이더 연결 여부 (생략 시 기존 호환성을 위해 true로 간주) */
	isWebConfigured?: boolean;
	/** 볼트 출처 최대 수집 한도 (제공 시 실제 Map-Reduce 배치 수 기준으로 추정) */
	maxVaultSources?: number;
	/** 웹 출처 최대 수집 한도 (제공 시 실제 Map-Reduce 배치 수 기준으로 추정) */
	maxWebSources?: number;
}): { estimatedLlmCalls: number; estimatedWebCalls: number } {
	const { subQuestionsCount, scope, maxRounds, enableInsightCallouts, isWebConfigured = true } = params;
	const activeQ = Math.max(1, subQuestionsCount);
	const gapRounds = Math.max(0, maxRounds - 1);
	let mapCalls: number;
	if (params.maxVaultSources !== undefined || params.maxWebSources !== undefined) {
		const effectiveVault = scope === 'web' ? 0 : Math.max(0, params.maxVaultSources ?? 0);
		const effectiveWeb = scope === 'vault' || !isWebConfigured ? 0 : Math.max(0, params.maxWebSources ?? 0);
		const maxTotalSources = effectiveVault + effectiveWeb;
		mapCalls = maxTotalSources > SINGLE_PASS_MAX_ITEMS ? Math.ceil(maxTotalSources / MAP_BATCH_SIZE) : 0;
	} else {
		mapCalls = activeQ > 4 ? Math.ceil(activeQ / 2) : 0;
	}
	const synthCalls = 1 + mapCalls;
	const insightCalls = enableInsightCallouts ? 1 : 0;
	const estimatedLlmCalls = gapRounds + synthCalls + insightCalls;

	const estimatedWebCalls = scope === 'vault' || !isWebConfigured ? 0 : activeQ * maxRounds;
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
			updatedQuestions: subQuestions.map((q) => ({
				...q,
				preflightVaultHits: 0,
				preflightVaultPaths: [],
			})),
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
			const paths = Array.from(qPaths);
			updatedQuestions.push({
				...q,
				preflightVaultHits: paths.length,
				preflightVaultPaths: paths,
			});
		} catch {
			updatedQuestions.push({ ...q, preflightVaultHits: 0, preflightVaultPaths: [] });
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
	/** 볼트 출처 최대 수집 한도 (예상 Map 배치 수 산정용) */
	maxVaultSources?: number;
	/** 웹 출처 최대 수집 한도 (예상 Map 배치 수 산정용) */
	maxWebSources?: number;
	indexer: VaultIndexer | null;
	allowedPaths?: string[] | null;
	responseLanguage?: string;
	minSimilarity?: number;
	hybridAlpha?: number;
	/** 웹 검색 프로바이더 연결 여부 (생략 시 기존 호환성을 위해 true로 간주) */
	isWebConfigured?: boolean;
	/** 선택된 리서치 보고서 템플릿 정의 (하위 질문 분해 관점 연동용) */
	template?: ResearchTemplateDefinition;
	/** 커스텀 템플릿(`custom`)에서 추출한 섹션 헤딩 목록 */
	customTemplateHeadings?: readonly string[];
	/** 사용자 추가 지시 사항 (독자·톤·분량·제외 항목 등) */
	customInstructions?: string;
	/** 첫 토큰 대기 타임아웃(ms) */
	ttftTimeoutMs?: number;
	/** 스트림 토큰 간 유휴 타임아웃(ms) */
	interTokenTimeoutMs?: number;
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
	const includeVault = params.scope !== 'web';
	const webReady = params.isWebConfigured ?? true;
	const includeWeb = params.scope !== 'vault' && webReady;
	const effectiveScopeLabel = includeVault && includeWeb ? 'vault-web' : includeWeb ? 'web' : 'vault';

	const langInstruction = params.responseLanguage && params.responseLanguage !== 'auto'
		? `Write questions and rationale in ${params.responseLanguage}.`
		: 'Write questions and rationale in the same language as the topic.';

	const fieldInstructions = [
		'- question: concise research sub-question',
		...(includeVault ? ['- vaultQuery: focused semantic keywords suited for searching personal notes'] : []),
		...(includeWeb ? ['- webQuery: crisp search-engine query suited for web search'] : []),
	];

	const templateLines: string[] = [];
	if (params.template) {
		templateLines.push(`Report template (${params.template.id}): ${params.template.plannerGuidance}`);
		if (params.template.id === 'custom' && params.customTemplateHeadings && params.customTemplateHeadings.length > 0) {
			templateLines.push(`Custom template sections to cover: ${params.customTemplateHeadings.join(', ')}`);
		} else if (params.template.sectionOutline.length > 0) {
			templateLines.push(`Target report sections: ${params.template.sectionOutline.join(' | ')}`);
		}
	}
	const trimmedInstructions = params.customInstructions?.trim();
	const customInstructionsLine = trimmedInstructions
		? `Additional user instructions (respect these constraints when planning): ${trimmedInstructions}`
		: '';

	const systemPrompt = [
		'You are a careful research planner for a personal knowledge base (Obsidian vault) and web search assistant.',
		'Provide a concise, editorial noun-phrase report title (15-50 chars, suitable as a note filename, without conversational requests or trailing question marks).',
		`Decompose the user topic into 3 to ${targetCount} distinct, non-overlapping sub-questions (never exceed ${targetCount}).`,
		'Do NOT repeat or copy the original user topic verbatim as a sub-question; each sub-question must investigate a distinct angle, dimension, or concrete aspect.',
		...templateLines,
		...(customInstructionsLine ? [customInstructionsLine] : []),
		'For each sub-question provide:',
		...fieldInstructions,
		langInstruction,
		'Return strictly JSON matching the requested schema.',
	].join('\n');

	let parsedPlan: { title?: string; rationale: string; subQuestions: ResearchSubQuestion[] } | null = null;

	// 네트워크·인증·쿼터 등 LLM 호출 예외는 삼키지 않고 상위로 전파해 즉시 사용자에게 안내합니다.
	const res = await chatWithTruncationRetry({
		provider: params.provider,
		messages: [
			{ role: 'system', content: systemPrompt },
			{ role: 'user', content: `Research topic: ${cleanTopic}\nSearch scope: ${effectiveScopeLabel}` },
		],
		options: {
			model: params.modelId,
			temperature: 0.2,
			maxOutputTokens: PLAN_MAX_OUTPUT_TOKENS,
			reasoning: { effort: 'off' },
			responseFormat: buildPlanResponseFormat(includeVault, includeWeb),
			...(params.ttftTimeoutMs !== undefined ? { ttftTimeoutMs: params.ttftTimeoutMs } : {}),
			...(params.interTokenTimeoutMs !== undefined ? { interTokenTimeoutMs: params.interTokenTimeoutMs } : {}),
			signal: params.signal,
		},
	});
	if (params.signal?.aborted) throw new Error('Planning aborted');

	// LLM 응답은 정상 수신했으나 JSON 구조 추출·파싱만 실패한 경우에만 기본 플랜으로 폴백합니다.
	try {
		const json = extractJsonObject(res.cleanedContent);
		if (json) {
			parsedPlan = parseSubQuestionsFromJson(json, params.maxSubQuestions, {
				includeVault,
				includeWeb,
			});
		}
	} catch {
		parsedPlan = null;
	}

	const usedFallback = parsedPlan === null;
	if (usedFallback) {
		debugLogger.logWarn('research', 'Planner returned unparseable JSON; using localized fallback plan.');
	}

	const finalPlan = parsedPlan ?? buildFallbackPlan(cleanTopic, params.maxSubQuestions, {
		includeVault,
		includeWeb,
		responseLanguage: params.responseLanguage,
	});
	let subQuestions = finalPlan.subQuestions;
	let totalPreflightVaultHits = 0;
	let preflightChecked = false;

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
		preflightChecked = true;
	}

	const { estimatedLlmCalls, estimatedWebCalls } = estimatePlanCalls({
		subQuestionsCount: subQuestions.length,
		scope: params.scope,
		maxRounds: params.maxRounds,
		enableInsightCallouts: params.enableInsightCallouts,
		isWebConfigured: webReady,
		...(params.maxVaultSources !== undefined ? { maxVaultSources: params.maxVaultSources } : {}),
		...(params.maxWebSources !== undefined ? { maxWebSources: params.maxWebSources } : {}),
	});

	return {
		topic: cleanTopic,
		title: finalPlan.title || cleanReportTitle(cleanTopic),
		rationale: finalPlan.rationale,
		subQuestions,
		estimatedLlmCalls,
		estimatedWebCalls,
		totalPreflightVaultHits,
		preflightChecked,
		...(usedFallback ? { usedFallback: true } : {}),
	};
}

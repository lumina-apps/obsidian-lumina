/**
 * 경량/저성능/추론형 태스크 모델 오동작으로부터 사용자 경험을 보호하는
 * Fail-Safe 쿼리 최적화기 및 경량 CRAG 재검색 쿼리 생성기.
 *
 * 7중 가드레일:
 * 1. Opt-in 전용 (기본 비활성화)
 * 2. 하드 타임아웃 (기본 8000ms) + AbortController 연동
 * 3. 세션 서킷 브레이커 (연속 3회 실패 시 2분간 0ms 바이패스)
 * 4. 엄격한 출력 살균 (<think> 블록·코드펜스·거절·사족·초장문 폐기)
 * 5. 원본 쿼리 불변 + Additive-only 가중 RRF
 * 6. LLM 검색 스킵 권한 배제
 * 7. 비파괴적(Non-Destructive) CRAG 폴백
 */

import type { LLMProviderConfig } from '../../shared/types/settings.types';
import { createProvider } from '../../core/llm-providers';
import { debugLogger } from '../../shared/debugLogger';
import { normalizeError } from '../../shared/utils/errorUtils';
import { stripAllReasoningBlocks } from '../../shared/utils/llmTextSanitizer';
import type { WeightedSearchQuery } from './search';
import {
	TaskModelCircuitBreaker,
	taskModelCircuitBreaker,
	resetQueryOptimizerCircuitBreaker,
} from './utils/taskModelCircuitBreaker';
import {
	parseRewrittenQueries,
	parseCragFallbackPlan,
	sanitizeRewrittenQueries,
} from './utils/queryOutputParser';

export {
	TaskModelCircuitBreaker,
	taskModelCircuitBreaker,
	resetQueryOptimizerCircuitBreaker,
	sanitizeRewrittenQueries,
};

export interface ConversationTurnForQuery {
	role: 'user' | 'assistant';
	content: string;
}

export interface OptimizeQueryParams {
	userText: string;
	recentHistory?: ConversationTurnForQuery[];
	providerConfig: LLMProviderConfig;
	modelId: string;
	signal?: AbortSignal;
	timeoutMs?: number;
	/** CLI 에이전트 등 로컬 작업 디렉토리가 필요한 프로바이더용 경로 */
	cwd?: string;
}

export type QueryOptimizationStatus =
	| 'ok'
	| 'unchanged'
	| 'circuit_open'
	| 'timeout'
	| 'invalid_output'
	| 'error'
	| 'skipped';

export interface OptimizeQueryResult {
	extraQueries: WeightedSearchQuery[];
	status: QueryOptimizationStatus;
	/** 실패/차단 시 디버그 로그 진단을 위한 상세 사유 */
	reason?: string;
}

const DEFAULT_TIMEOUT_MS = 8000;
const QUERY_TASK_MAX_OUTPUT_TOKENS = 1536;

async function runChatWithHardTimeout(
	providerConfig: LLMProviderConfig,
	modelId: string,
	prompt: string,
	maxOutputTokens: number,
	timeoutMs: number,
	label: string,
	externalSignal?: AbortSignal,
	cwd?: string,
): Promise<{ content: string; timedOut: boolean }> {
	if (externalSignal?.aborted) {
		throw new DOMException('Aborted', 'AbortError');
	}

	const controller = new AbortController();
	let timedOut = false;

	const onExternalAbort = () => controller.abort();
	externalSignal?.addEventListener('abort', onExternalAbort, { once: true });

	const timerId = window.setTimeout(() => {
		timedOut = true;
		controller.abort();
	}, timeoutMs);

	const reqStart = Date.now();
	const requestId = debugLogger.logRequest({
		provider: providerConfig.type,
		model: modelId,
		temperature: 0.1,
		maxTokens: maxOutputTokens,
		stream: false,
		systemPrompt: `[${label}]`,
		messages: [{ role: 'user', content: prompt }],
	});

	try {
		const provider = createProvider(providerConfig);
		const response = await provider.chat(
			[{ role: 'user', content: prompt }],
			{
				model: modelId,
				temperature: 0.1,
				maxOutputTokens,
				reasoning: { effort: 'off' },
				signal: controller.signal,
				...(cwd ? { cwd } : {}),
			},
		);
		// CLI 에이전트 등 abort/timeout 시 예외를 던지지 않고 부분 출력으로 resolve하는 프로바이더 방어
		if (externalSignal?.aborted) {
			debugLogger.logResponse(requestId, {
				model: modelId,
				content: '❌ [Aborted by user]',
				durationMs: Date.now() - reqStart,
				stopReason: 'aborted',
			});
			const abortErr = new Error('Aborted');
			abortErr.name = 'AbortError';
			throw abortErr;
		}
		if (timedOut) {
			debugLogger.logResponse(requestId, {
				model: modelId,
				content: `⏱️ [Timeout after ${timeoutMs}ms]`,
				durationMs: Date.now() - reqStart,
				stopReason: 'timeout',
			});
			return { content: '', timedOut: true };
		}
		const content = response?.content ?? '';
		debugLogger.logResponse(requestId, {
			model: modelId,
			content: content.trim() || '(empty)',
			durationMs: Date.now() - reqStart,
			usage: response?.usage,
			...(response?.finishReason ? { stopReason: response.finishReason } : {}),
		});
		return { content, timedOut: false };
	} catch (err) {
		if (externalSignal?.aborted) {
			debugLogger.logResponse(requestId, {
				model: modelId,
				content: '❌ [Aborted by user]',
				durationMs: Date.now() - reqStart,
				stopReason: 'aborted',
			});
			throw err;
		}
		if (timedOut) {
			debugLogger.logResponse(requestId, {
				model: modelId,
				content: `⏱️ [Timeout after ${timeoutMs}ms]`,
				durationMs: Date.now() - reqStart,
				stopReason: 'timeout',
			});
			return { content: '', timedOut: true };
		}
		debugLogger.logResponse(requestId, {
			model: modelId,
			content: `❌ [Error] ${err instanceof Error ? err.message : String(err)}`,
			durationMs: Date.now() - reqStart,
			stopReason: 'error',
		});
		throw err;
	} finally {
		window.clearTimeout(timerId);
		externalSignal?.removeEventListener('abort', onExternalAbort);
	}
}

interface GuardedQueryTaskOutcome {
	queries: string[];
	status: QueryOptimizationStatus;
	reason?: string;
}

/**
 * 서킷 브레이커, 하드 타임아웃, 출력 파싱 및 Abort 전파를 통합 처리하는 공통 실행기입니다.
 */
async function executeGuardedQueryTask(params: {
	trimmedQuery: string;
	prompt: string;
	maxQueries: number;
	label: string;
	providerConfig: LLMProviderConfig;
	modelId: string;
	signal?: AbortSignal;
	timeoutMs: number;
	cwd?: string;
	logTag: string;
}): Promise<GuardedQueryTaskOutcome> {
	const {
		trimmedQuery,
		prompt,
		maxQueries,
		label,
		providerConfig,
		modelId,
		signal,
		timeoutMs,
		cwd,
		logTag,
	} = params;

	if (taskModelCircuitBreaker.isOpen(providerConfig.id, modelId)) {
		const lastReason = taskModelCircuitBreaker.getLastReason(providerConfig.id, modelId);
		debugLogger.logDebug('rag', `${logTag} circuit open for ${providerConfig.id}/${modelId} (${lastReason ?? 'unknown'})`);
		return { queries: [], status: 'circuit_open', reason: lastReason };
	}

	try {
		const { content, timedOut } = await runChatWithHardTimeout(
			providerConfig,
			modelId,
			prompt,
			QUERY_TASK_MAX_OUTPUT_TOKENS,
			timeoutMs,
			label,
			signal,
			cwd,
		);

		if (timedOut) {
			const reason = `timeout(${timeoutMs}ms)`;
			taskModelCircuitBreaker.recordFailure(providerConfig.id, modelId, Date.now(), reason);
			debugLogger.logDebug('rag', `${logTag} timed out after ${timeoutMs}ms (${modelId})`);
			return { queries: [], status: 'timeout', reason };
		}

		const parsed = parseRewrittenQueries(content, trimmedQuery, maxQueries);
		if (parsed.queries.length === 0) {
			// 원문과 동일한 정상 쿼리를 반환한 경우는 실패(서킷 브레이커 대상)가 아닌 정상 unchanged로 처리
			if (parsed.matchedOriginalOnly) {
				taskModelCircuitBreaker.recordSuccess(providerConfig.id, modelId);
				return { queries: [], status: 'unchanged' };
			}
			const reason = parsed.thinkingOnly
				? 'thinking_only_truncated'
				: content.trim()
					? `filtered_invalid_output: "${parsed.cleanedPreview}"`
					: 'empty_response';
			taskModelCircuitBreaker.recordFailure(providerConfig.id, modelId, Date.now(), reason);
			debugLogger.logDebug('rag', `${logTag} fallback to original (${modelId}, ${reason})`);
			return { queries: [], status: 'invalid_output', reason };
		}

		taskModelCircuitBreaker.recordSuccess(providerConfig.id, modelId);
		return { queries: parsed.queries, status: 'ok' };
	} catch (err) {
		if (signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
			throw err;
		}
		const msg = normalizeError(err).message;
		taskModelCircuitBreaker.recordFailure(providerConfig.id, modelId, Date.now(), msg);
		debugLogger.logDebug('rag', `${logTag} error fallback (${modelId}): ${msg}`);
		return { queries: [], status: 'error', reason: msg };
	}
}

function formatRecentHistorySnippet(history?: ConversationTurnForQuery[]): string {
	if (!history || history.length === 0) return '';
	const recent = history.slice(-4);
	return recent
		.map(turn => {
			const label = turn.role === 'user' ? 'User' : 'Assistant';
			// 이전 어시스턴트 추론 블록이 히스토리 요약을 잠식하지 않도록 먼저 제거
			const stripped = stripAllReasoningBlocks(turn.content);
			const text = stripped.replace(/\s+/g, ' ').trim().slice(0, 250);
			return text ? `${label}: ${text}` : '';
		})
		.filter(Boolean)
		.join('\n');
}

/**
 * 대화 맥락을 반영해 검색용 보조 쿼리(최대 2개)를 생성합니다.
 * 타임아웃·파싱 실패·서킷 오픈 시 예외를 던지지 않고 빈 배열로 안전하게 폴백합니다.
 */
export async function optimizeSearchQueries(
	params: OptimizeQueryParams,
): Promise<OptimizeQueryResult> {
	const {
		userText,
		recentHistory,
		providerConfig,
		modelId,
		signal,
		timeoutMs = DEFAULT_TIMEOUT_MS,
		cwd,
	} = params;

	const trimmedQuery = userText.trim();
	if (!trimmedQuery) {
		return { extraQueries: [], status: 'skipped' };
	}

	const historyText = formatRecentHistorySnippet(recentHistory);
	const prompt = `Generate 1 or 2 search queries for an Obsidian knowledge base.
Resolve pronouns from conversation context and keep exact proper nouns/terms.
Wrap each search query in <q>...</q> tags.

Example:
Context: User: Tell me about Q3 launch plan
Question: When is its deadline?
Output: <q>Q3 launch plan deadline</q>
${historyText ? `\nContext:\n${historyText}` : ''}
Question: ${trimmedQuery}
Output:`;

	const outcome = await executeGuardedQueryTask({
		trimmedQuery,
		prompt,
		maxQueries: 2,
		label: 'RAG Query Optimizer',
		providerConfig,
		modelId,
		signal,
		timeoutMs,
		cwd,
		logTag: 'Query optimizer',
	});

	if (outcome.status !== 'ok') {
		return {
			extraQueries: [],
			status: outcome.status,
			...(outcome.reason ? { reason: outcome.reason } : {}),
		};
	}

	// 짧은 후속 지시어 질문일수록 재작성 쿼리 비중을 높임
	const isShortFollowUp = Boolean(historyText) && trimmedQuery.length <= 40;
	const weight = isShortFollowUp ? 0.85 : 0.6;
	return {
		extraQueries: outcome.queries.map(q => ({ query: q, weight })),
		status: 'ok',
	};
}

/**
 * 1차 검색 결과가 없거나 신뢰도가 매우 낮을 때(경량 CRAG) 1회 재검색을 위한
 * 넓은 핵심 키워드 쿼리 1개를 생성합니다. 실패 시 null을 반환합니다.
 */
export async function generateBroadFallbackQuery(
	params: Omit<OptimizeQueryParams, 'recentHistory'>,
): Promise<string | null> {
	const {
		userText,
		providerConfig,
		modelId,
		signal,
		timeoutMs = DEFAULT_TIMEOUT_MS,
		cwd,
	} = params;

	const trimmedQuery = userText.trim();
	if (!trimmedQuery) return null;

	const prompt = `Extract core keywords and broader synonyms as 1 concise search query wrapped in <q>...</q>.

Example:
Question: How long do we keep archived logs?
Output: <q>log retention period archive policy</q>

Question: ${trimmedQuery}
Output:`;

	const outcome = await executeGuardedQueryTask({
		trimmedQuery,
		prompt,
		maxQueries: 1,
		label: 'RAG CRAG Fallback',
		providerConfig,
		modelId,
		signal,
		timeoutMs,
		cwd,
		logTag: 'CRAG fallback',
	});

	return outcome.status === 'ok' ? (outcome.queries[0] ?? null) : null;
}

export interface CragFallbackPlan {
	broadQuery: string | null;
	hydeDocument: string | null;
}

/**
 * 1차 검색 결과가 없거나 저신뢰일 때(경량 CRAG) 1회 LLM 호출로
 * 넓은 키워드 쿼리(`<q>`)와 선택적 개념 보강용 가상 노트 발췌(`<hyde>`)를 생성합니다.
 * 타임아웃·서킷 오픈·실패 시 예외 없이 null을 반환합니다.
 */
export async function generateCragFallbackPlan(
	params: Omit<OptimizeQueryParams, 'recentHistory'>,
): Promise<CragFallbackPlan | null> {
	const {
		userText,
		providerConfig,
		modelId,
		signal,
		timeoutMs = DEFAULT_TIMEOUT_MS,
		cwd,
	} = params;

	const trimmedQuery = userText.trim();
	if (!trimmedQuery) return null;

	const prompt = `1. Extract core keywords and broader synonyms as 1 concise search query wrapped in <q>...</q>.
2. Optionally, ONLY if the question is conceptual or explanatory (NOT for specific personal names, exact dates, file names, or event lookups), write a concise 1-2 sentence hypothetical note excerpt in the SAME language as the question wrapped in <hyde>...</hyde>. Avoid fabricating specific dates or proper nouns.

Example:
Question: How long do we keep archived logs?
Output:
<q>log retention period archive policy</q>
<hyde>Archived application logs are retained according to the configured retention policy before automatic rotation or deletion.</hyde>

Question: ${trimmedQuery}
Output:`;

	if (taskModelCircuitBreaker.isOpen(providerConfig.id, modelId)) {
		const lastReason = taskModelCircuitBreaker.getLastReason(providerConfig.id, modelId);
		debugLogger.logDebug('rag', `CRAG fallback circuit open for ${providerConfig.id}/${modelId} (${lastReason ?? 'unknown'})`);
		return null;
	}

	try {
		const { content, timedOut } = await runChatWithHardTimeout(
			providerConfig,
			modelId,
			prompt,
			QUERY_TASK_MAX_OUTPUT_TOKENS,
			timeoutMs,
			'RAG CRAG Fallback',
			signal,
			cwd,
		);

		if (timedOut) {
			const reason = `timeout(${timeoutMs}ms)`;
			taskModelCircuitBreaker.recordFailure(providerConfig.id, modelId, Date.now(), reason);
			debugLogger.logDebug('rag', `CRAG fallback timed out after ${timeoutMs}ms (${modelId})`);
			return null;
		}

		const parsed = parseCragFallbackPlan(content, trimmedQuery);
		if (!parsed.broadQuery && !parsed.hydeDocument) {
			if (parsed.matchedOriginalOnly) {
				taskModelCircuitBreaker.recordSuccess(providerConfig.id, modelId);
				return null;
			}
			const reason = parsed.thinkingOnly
				? 'thinking_only_truncated'
				: content.trim()
					? `filtered_invalid_output: "${parsed.cleanedPreview}"`
					: 'empty_response';
			taskModelCircuitBreaker.recordFailure(providerConfig.id, modelId, Date.now(), reason);
			debugLogger.logDebug('rag', `CRAG fallback invalid output (${modelId}, ${reason})`);
			return null;
		}

		taskModelCircuitBreaker.recordSuccess(providerConfig.id, modelId);
		return {
			broadQuery: parsed.broadQuery,
			hydeDocument: parsed.hydeDocument,
		};
	} catch (err) {
		if (signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
			throw err;
		}
		const msg = normalizeError(err).message;
		taskModelCircuitBreaker.recordFailure(providerConfig.id, modelId, Date.now(), msg);
		debugLogger.logDebug('rag', `CRAG fallback error (${modelId}): ${msg}`);
		return null;
	}
}

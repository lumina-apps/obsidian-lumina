/**
 * vaultLlmHelper.ts
 *
 * Batch Studio 레시피, AI 폴더 분류 및 Vault Health 치유 엔진이 공유하는
 * LLM 프로바이더 선택, 호출, Rate Limit 판별 및 JSON 추출 공용 헬퍼.
 */

import type LuminaPlugin from '../../main';
import type { LuminaSettings } from '../settings/settings.types';
import { getActiveProject } from '../store/projectStore';
import { debugLogger } from '../../shared/debugLogger';
import { t } from '../../shared/locales/helpers';
import type { BatchRecipeOptions } from '../../shared/types/batch.types';
import type { ChatResponse, ReasoningOptions, ResponseFormatOptions } from '../../shared/types/llm.types';
import { isCliProvider, PROVIDER_LABELS, type LLMProviderConfig } from '../../shared/types/settings.types';
import {
	isTruncatedFinishReason,
	stripAllReasoningBlocks,
} from '../../shared/utils/llmTextSanitizer';

export { isTruncatedFinishReason };
import { isNonChatModel, isProviderSupportedOnCurrentPlatform } from '../../shared/utils/modelUtils';
import { createProvider } from '../llm-providers';
import { DEFAULT_NON_STREAMING_MIN_TIMEOUT_MS } from '../llm-providers/provider-helpers';

/** 배치/볼트 LLM 호출 시 출력 잘림을 방지하기 위한 기본 최대 출력 토큰 */
export const BATCH_DEFAULT_MAX_OUTPUT_TOKENS = 1200;

/**
 * 배치·볼트 비스트리밍 LLM 호출에 적용할 전체 응답 타임아웃(ms)을 계산합니다.
 * - `overrideTimeoutMs`가 유한 숫자로 전달되면 해당 값을 우선 사용합니다(0 이하이면 비활성화).
 * - 사용자 설정 `chat.ttftTimeoutMs`가 0이면 타임아웃을 비활성화합니다.
 * - 양수이면 최소 120초와 사용자 설정값 중 큰 값을 사용합니다.
 */
export function resolveBatchRequestTimeoutMs(
	plugin: LuminaPlugin,
	overrideTimeoutMs?: number,
): number {
	if (typeof overrideTimeoutMs === 'number' && Number.isFinite(overrideTimeoutMs)) {
		return overrideTimeoutMs > 0 ? overrideTimeoutMs : 0;
	}
	const configured = plugin.settings?.chat?.ttftTimeoutMs;
	if (configured === 0) {
		return 0;
	}
	if (typeof configured === 'number' && Number.isFinite(configured) && configured > 0) {
		return Math.max(configured, DEFAULT_NON_STREAMING_MIN_TIMEOUT_MS);
	}
	return DEFAULT_NON_STREAMING_MIN_TIMEOUT_MS;
}

/**
 * 활성 프로젝트 설정(또는 projectStore)에서 기본 채팅 프로바이더·모델을 읽어 반환합니다.
 */
export function getActiveProjectDefaultChatModel(
	settings?: LuminaSettings,
): { providerId: string; modelId: string } | null {
	const storeProject = getActiveProject();
	const projects = settings?.projects;
	const settingsProject = projects?.list?.find(
		(p) => p.id === (projects.activeProjectId || storeProject?.id),
	) ?? projects?.list?.[0];
	const target = settingsProject ?? storeProject;
	if (!target?.defaultProviderId || !target?.defaultModelId) return null;
	return {
		providerId: target.defaultProviderId,
		modelId: target.defaultModelId,
	};
}

/**
 * 배치 및 볼트 작업에서 사용 가능한 비-CLI 검증 완료 LLM 프로바이더 목록을 반환합니다.
 * 임베딩·리랭커·비텍스트 모델은 제외하며, 사용 가능한 채팅 모델이 없는 프로바이더도 걸러냅니다.
 */
export function getBatchEligibleProviders(
	providers: readonly LLMProviderConfig[],
): LLMProviderConfig[] {
	return providers
		.filter(
			(p) =>
				!isCliProvider(p.type) &&
				isProviderSupportedOnCurrentPlatform(p.type) &&
				p.isVerified &&
				p.availableModels.length > 0,
		)
		.map((p) => ({
			...p,
			availableModels: p.availableModels.filter((m) => !isNonChatModel(p.type, m)),
		}))
		.filter((p) => p.availableModels.length > 0);
}

/**
 * 레시피 옵션 또는 플러그인 Task/기본 설정에서 실행할 프로바이더와 모델 ID를 결정합니다.
 */
export function resolveBatchProviderAndModel(
	plugin: LuminaPlugin,
	options: Pick<BatchRecipeOptions, 'providerId' | 'modelId'>,
): { providerConfig: LLMProviderConfig; modelId: string } {
	const connections = plugin.settings.connections;
	const eligible = getBatchEligibleProviders(connections.providers);
	if (eligible.length === 0) {
		throw new Error(t('batchStudio.options.noModelConfigured'));
	}

	// 1. 사용자가 UI에서 명시적으로 고른 모델 우선
	if (options.providerId && options.modelId) {
		const explicit = eligible.find((p) => p.id === options.providerId);
		if (explicit) {
			return { providerConfig: explicit, modelId: options.modelId };
		}
	}

	// 2. 설정의 Task 전용 모델 우선
	if (connections.taskProviderId && connections.taskModelId) {
		const taskProv = eligible.find((p) => p.id === connections.taskProviderId);
		if (taskProv) {
			return { providerConfig: taskProv, modelId: connections.taskModelId };
		}
	}

	// 3. 퀵 액션 모델 폴백
	if (connections.quickActionProviderId && connections.quickActionModelId) {
		const qaProv = eligible.find((p) => p.id === connections.quickActionProviderId);
		if (qaProv) {
			return { providerConfig: qaProv, modelId: connections.quickActionModelId };
		}
	}

	// 4. 활성 프로젝트 기본 채팅 모델 폴백
	const projectDefault = getActiveProjectDefaultChatModel(plugin.settings);
	if (projectDefault) {
		const projProv = eligible.find((p) => p.id === projectDefault.providerId);
		if (projProv && !isNonChatModel(projProv.type, projectDefault.modelId)) {
			return { providerConfig: projProv, modelId: projectDefault.modelId };
		}
	}

	// 5. 첫 번째 검증된 채팅 모델 폴백
	const first = eligible[0];
	return { providerConfig: first, modelId: first.availableModels[0] };
}

/** UI 표시용 배치 자동 해석 LLM 모델 정보 */
export interface ResolvedBatchLlmInfo {
	providerId: string;
	providerName: string;
	modelId: string;
}

/**
 * 배치 및 자동 감시 UI의 "자동" 옵션에 실제 해석될 LLM 모델명을 표시하기 위한 무예외 조회 헬퍼입니다.
 * 사용 가능한 검증 완료 모델이 없으면 `null`을 반환합니다.
 */
export function getResolvedBatchAutoLlmInfo(plugin: LuminaPlugin): ResolvedBatchLlmInfo | null {
	try {
		const resolved = resolveBatchProviderAndModel(plugin, { providerId: '', modelId: '' });
		return {
			providerId: resolved.providerConfig.id,
			providerName: PROVIDER_LABELS[resolved.providerConfig.type] ?? resolved.providerConfig.type,
			modelId: resolved.modelId,
		};
	} catch {
		return null;
	}
}

/** 마크다운 원문에서 선행 YAML 프론트매터 블록과 본문을 분리합니다. */
export function splitFrontmatterAndBody(rawContent: string): {
	frontmatterBlock: string;
	body: string;
} {
	const match = rawContent.match(/^(---\r?\n(?:[\s\S]*?\r?\n)?---\r?\n?)/);
	if (!match) {
		return { frontmatterBlock: '', body: rawContent };
	}
	const frontmatterBlock = match[1];
	const body = rawContent.slice(frontmatterBlock.length);
	return { frontmatterBlock, body };
}

/** Rate limit(429) 오류인지 판별합니다. */
export function isRateLimitError(err: unknown): boolean {
	const msg = err instanceof Error ? err.message : String(err);
	const status =
		typeof err === 'object' && err !== null && 'status' in err ? Number(err.status) : null;
	return status === 429 || msg.includes('HTTP 429') || /\b429\b/.test(msg) || /rate\s*limit/i.test(msg);
}

/** 마크다운 코드펜스를 벗기고 JSON 객체를 추출합니다. */
export function extractJsonObject(text: string): unknown {
	const stripped = text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
	const match = stripped.match(/\{[\s\S]*\}/);
	if (!match) {
		throw new Error('LLM did not return a valid JSON object.');
	}
	return JSON.parse(match[0]) as unknown;
}

/**
 * `callBatchLlm`이 출력 토큰 한도 잘림으로 발생시킨 오류인지 판별합니다.
 */
export function isBatchLlmTruncatedError(err: unknown): boolean {
	const msg = err instanceof Error ? err.message : String(err);
	return msg.includes('max output token limit') || msg.includes('finishReason: length');
}

/** 공통 LLM 호출 및 디버그 로깅 헬퍼 */
export async function callBatchLlm(
	plugin: LuminaPlugin,
	options: Pick<BatchRecipeOptions, 'providerId' | 'modelId'>,
	filePath: string,
	recipeLabel: string,
	prompt: string,
	signal?: AbortSignal,
	maxOutputTokens: number = BATCH_DEFAULT_MAX_OUTPUT_TOKENS,
	extraOptions?: {
		responseFormat?: ResponseFormatOptions;
		reasoning?: ReasoningOptions;
		failOnTruncated?: boolean;
		timeoutMs?: number;
	},
): Promise<{ text: string; tokensUsed: number; truncated?: boolean }> {
	const { providerConfig, modelId } = resolveBatchProviderAndModel(plugin, options);
	const requestTimeoutMs = resolveBatchRequestTimeoutMs(plugin, extraOptions?.timeoutMs);
	const reqStart = Date.now();
	const requestId = debugLogger.logRequest({
		provider: providerConfig.type,
		model: modelId,
		temperature: 0.2,
		maxTokens: maxOutputTokens,
		stream: false,
		systemPrompt: `[Batch ${recipeLabel} — ${filePath}]`,
		messages: [{ role: 'user', content: prompt }],
	});

	const provider = createProvider(providerConfig);
	let response: ChatResponse;
	try {
		response = await provider.chat([{ role: 'user', content: prompt }], {
			model: modelId,
			temperature: 0.2,
			maxOutputTokens,
			signal,
			requestTimeoutMs,
			// 429 대기는 Batch Studio / FolderWatch의 전용 카운트다운 재시도가 전담하고, 5xx 일시 장애만 공통 백오프 재시도 적용
			retry: { retryOnRateLimit: false },
			...(extraOptions?.responseFormat ? { responseFormat: extraOptions.responseFormat } : {}),
			...(extraOptions?.reasoning ? { reasoning: extraOptions.reasoning } : {}),
		});
		debugLogger.logResponse(requestId, {
			model: modelId,
			content: response.content,
			durationMs: Date.now() - reqStart,
			usage: response.usage,
			...(response.finishReason ? { stopReason: response.finishReason } : {}),
		});
		const isTruncated = isTruncatedFinishReason(response.finishReason);
		if (extraOptions?.failOnTruncated && isTruncated) {
			throw new Error(
				`LLM output was truncated due to max output token limit (finishReason: ${response.finishReason}).`,
			);
		}
		const cleaned = stripAllReasoningBlocks(response.content);

		return {
			text: cleaned,
			tokensUsed: response.usage?.totalTokens ?? 0,
			...(isTruncated ? { truncated: true } : {}),
		};
	} catch (err) {
		debugLogger.logResponse(requestId, {
			model: modelId,
			content: `❌ [Error] ${err instanceof Error ? err.message : String(err)}`,
			durationMs: Date.now() - reqStart,
			stopReason: 'error',
		});
		throw err;
	}
}

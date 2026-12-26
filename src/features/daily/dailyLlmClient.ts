/**
 * dailyLlmClient.ts
 *
 * 데일리노트 AI 작업(브리핑·랩업·회고) 전용 LLM 프로바이더/모델 선택,
 * 출력 언어 지시문, 및 무잘림(자동 1회 복구 재시도) 호출 헬퍼.
 */

import { Notice } from 'obsidian';
import { get } from 'svelte/store';
import type LuminaPlugin from '../../main';
import { createProvider, isLocalProvider } from '../../core/llm-providers';
import { streamWithTruncationRetry } from '../../core/llm-providers/reasoningSafeCall';
import { sessionModelId, sessionProviderId } from '../../core/store/chatStore';
import {
	callBatchLlm,
	getActiveProjectDefaultChatModel,
	getBatchEligibleProviders,
	isBatchLlmTruncatedError,
	resolveBatchProviderAndModel,
} from '../../core/vault/vaultLlmHelper';
import { debugLogger } from '../../shared/debugLogger';
import { t } from '../../shared/locales/helpers';
import type { DailyNotePreferences } from '../../shared/types/daily.types';
import { PROVIDER_LABELS, type LLMProviderConfig } from '../../shared/types/settings.types';
import { isAbortError } from '../../shared/utils/errorUtils';

/** 데일리노트 AI 작업의 최대 출력 토큰 상한 (사용자 설정 과도치 보호) */
const DAILY_MAX_OUTPUT_TOKENS_CEILING = 32_768;

/** 잘림·빈 응답 시 1회 복구 재시도에 덧붙이는 간결 출력 지시문 */
const DAILY_TRUNCATION_RETRY_INSTRUCTION =
	'\n\nCRITICAL: Keep internal thinking minimal and output the complete Markdown response directly so it fits comfortably within the output limit without truncation.';

/**
 * 데일리노트 AI 작업에 사용할 출력 언어 지시문을 반환합니다.
 */
export function getDailyOutputLanguageInstruction(plugin: LuminaPlugin): string {
	const lang = plugin.settings?.chat?.responseLanguage;
	if (!lang || lang === 'auto') {
		return 'Respond in the exact same language as the user’s notes (default to Korean if notes are mostly Korean, otherwise English).';
	}
	return `Write the output in language code "${lang}".`;
}

/**
 * 데일리노트 AI 작업에 사용할 수 있는 비-CLI 검증 완료 프로바이더 목록을 반환합니다.
 */
export function getDailyEligibleLlmProviders(
	providers: readonly LLMProviderConfig[],
): LLMProviderConfig[] {
	return getBatchEligibleProviders(providers);
}

/**
 * 전용 설정 또는 현재 채팅/프로젝트 기본 모델 → Task 모델 순으로 데일리노트 AI 작업용 프로바이더·모델을 결정합니다.
 */
export function resolveDailyLlmProviderAndModel(
	plugin: LuminaPlugin,
	prefs: Required<DailyNotePreferences>,
	eligibleOverride?: readonly LLMProviderConfig[],
): { providerConfig: LLMProviderConfig; modelId: string } {
	const connections = plugin.settings?.connections;
	const eligible = eligibleOverride ?? getDailyEligibleLlmProviders(connections?.providers ?? []);
	if (eligible.length === 0) {
		throw new Error(t('batchStudio.options.noModelConfigured'));
	}

	const findExact = (providerId?: string | null, modelId?: string | null) => {
		if (!providerId || !modelId) return null;
		const prov = eligible.find((p) => p.id === providerId);
		if (!prov || !prov.availableModels.includes(modelId)) return null;
		return { providerConfig: prov, modelId };
	};

	// 1. 데일리노트 전용 설정 모델 우선
	const fromPrefs = findExact(prefs.llmProviderId, prefs.llmModelId);
	if (fromPrefs) return fromPrefs;

	// 2. 현재 활성 채팅 세션 → 프로젝트 기본 채팅 모델 → Task 모델 → 퀵 액션 모델 (비-CLI 우선)
	const projectDefault = getActiveProjectDefaultChatModel(plugin.settings);
	const candidates = [
		findExact(get(sessionProviderId), get(sessionModelId)),
		findExact(projectDefault?.providerId, projectDefault?.modelId),
		findExact(connections?.taskProviderId, connections?.taskModelId),
		findExact(connections?.quickActionProviderId, connections?.quickActionModelId),
	];
	for (const candidate of candidates) {
		if (candidate) return candidate;
	}

	// 3. 첫 번째 검증된 비-CLI 모델 폴백
	const first = eligible[0];
	return { providerConfig: first, modelId: first.availableModels[0] };
}

/**
 * 데일리노트 AI 작업에 사용할 최대 출력 토큰을 계산합니다.
 * 추론(`auto`) 토큰 소비에 따른 본문 잘림을 막기 위해 `minTokens` 이상을 보장합니다.
 */
export function resolveDailyMaxOutputTokens(plugin: LuminaPlugin, minTokens: number): number {
	const configured = plugin.settings?.chat?.maxOutputTokens;
	if (typeof configured === 'number' && Number.isFinite(configured) && configured > 0) {
		return Math.min(DAILY_MAX_OUTPUT_TOKENS_CEILING, Math.max(minTokens, Math.trunc(configured)));
	}
	return minTokens;
}

/**
 * 데일리노트 브리핑/랩업/회고용 무잘림 LLM 호출 헬퍼.
 * 로컬 프로바이더는 1차 호출부터 추론을 비활성화(`reasoning: off`)해 사고 토큰 폭주·타임아웃을 방지하며,
 * 클라우드 모델은 1차에서 추론(`auto`)을 유지한 채 충분한 출력 상한 + 잘림 감지로 호출하고
 * 출력 토큰 잘림 또는 사고 토큰 소진으로 인한 빈 본문일 때만 `reasoning: off`로 1회 복구 재시도합니다.
 * `onChunk` 콜백이 전달되면 실시간 스트리밍(`streamWithTruncationRetry`)으로 누적 본문을 흘려보냅니다.
 */
export async function callDailyLlmSafely(
	plugin: LuminaPlugin,
	options: { providerId: string; modelId: string },
	filePath: string,
	recipeLabel: string,
	prompt: string,
	minOutputTokens: number,
	signal?: AbortSignal,
	onChunk?: (cleanedAccumulated: string) => void,
): Promise<{ text: string; tokensUsed: number }> {
	const maxOutputTokens = resolveDailyMaxOutputTokens(plugin, minOutputTokens);

	if (onChunk) {
		const { providerConfig, modelId } = resolveBatchProviderAndModel(plugin, options);
		const isLocal = isLocalProvider(providerConfig.type, providerConfig.baseUrl);
		const reqStart = Date.now();
		const requestId = debugLogger.logRequest({
			provider: providerConfig.type,
			model: modelId,
			temperature: 0.2,
			maxTokens: maxOutputTokens,
			stream: true,
			systemPrompt: `[Daily ${recipeLabel} — ${filePath}]`,
			messages: [{ role: 'user', content: prompt }],
		});

		const provider = createProvider(providerConfig);
		try {
			const streamResult = await streamWithTruncationRetry({
				provider,
				messages: [{ role: 'user', content: prompt }],
				options: {
					model: modelId,
					temperature: 0.2,
					maxOutputTokens,
					signal,
					ttftTimeoutMs: plugin.settings?.chat?.ttftTimeoutMs,
					interTokenTimeoutMs: plugin.settings?.chat?.interTokenTimeoutMs,
					retry: { retryOnRateLimit: false },
					...(isLocal ? { reasoning: { effort: 'off' } } : {}),
				},
				retryInstruction: DAILY_TRUNCATION_RETRY_INSTRUCTION.trim(),
				onChunk,
			});

			debugLogger.logResponse(requestId, {
				model: modelId,
				content: streamResult.rawContent,
				durationMs: Date.now() - reqStart,
				usage: streamResult.usage,
				...(streamResult.finishReason ? { stopReason: streamResult.finishReason } : {}),
			});

			if (signal?.aborted) {
				const abortErr = new Error('Operation aborted');
				abortErr.name = 'AbortError';
				throw abortErr;
			}
			if (!streamResult.cleanedContent) {
				throw new Error(
					'LLM returned an empty response after spending output tokens on reasoning. Please try again or increase max output tokens.',
				);
			}
			if (streamResult.truncated) {
				debugLogger.logWarn(
					'daily-note',
					`Streaming ${recipeLabel} (${filePath}) remained truncated after recovery retry.`,
				);
				new Notice(t('dailyNote.common.truncatedNotice'), 6000);
			}
			return {
				text: streamResult.cleanedContent,
				tokensUsed: streamResult.usage?.totalTokens ?? 0,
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

	// 스트리밍 경로와 일관되게 실제 폴백 프로바이더 기준으로 로컬 여부를 판별합니다.
	let isLocal = false;
	try {
		const resolved = resolveBatchProviderAndModel(plugin, options);
		isLocal = isLocalProvider(resolved.providerConfig.type, resolved.providerConfig.baseUrl);
	} catch {
		const fallbackCfg = plugin.settings?.connections?.providers?.find(
			(p) => p.id === options.providerId,
		);
		isLocal = fallbackCfg
			? isLocalProvider(fallbackCfg.type, fallbackCfg.baseUrl)
			: false;
	}

	try {
		const res = await callBatchLlm(
			plugin,
			options,
			filePath,
			recipeLabel,
			prompt,
			signal,
			maxOutputTokens,
			{
				failOnTruncated: true,
				...(isLocal ? { reasoning: { effort: 'off' } } : {}),
			},
		);
		if (res.text.trim().length > 0) {
			return res;
		}
	} catch (err) {
		if (isAbortError(err, signal) || !isBatchLlmTruncatedError(err)) {
			throw err;
		}
	}

	if (signal?.aborted) {
		const abortErr = new Error('Operation aborted');
		abortErr.name = 'AbortError';
		throw abortErr;
	}

	// 2차 복구 재시도에서도 잘릴 경우 스트리밍 경로와 동일하게 본문을 보존하고 경고 로그·알림을 남깁니다.
	const retryRes = await callBatchLlm(
		plugin,
		options,
		`${filePath}:retry`,
		`${recipeLabel} (Retry)`,
		`${prompt}${DAILY_TRUNCATION_RETRY_INSTRUCTION}`,
		signal,
		maxOutputTokens,
		{ reasoning: { effort: 'off' } },
	);
	if (!retryRes.text.trim()) {
		throw new Error(
			'LLM returned an empty response after spending output tokens on reasoning. Please try again or increase max output tokens.',
		);
	}
	if (retryRes.truncated) {
		debugLogger.logWarn(
			'daily-note',
			`Non-streaming ${recipeLabel} (${filePath}) remained truncated after recovery retry.`,
		);
		new Notice(t('dailyNote.common.truncatedNotice'), 6000);
	}
	return {
		text: retryRes.text,
		tokensUsed: retryRes.tokensUsed,
	};
}

/** UI 표시용 데일리노트 AI 해석 모델 정보 */
export interface ResolvedDailyLlmInfo {
	providerId: string;
	providerName: string;
	modelId: string;
	/** 전용 설정(llmProviderId/llmModelId)으로 지정된 모델인지 여부 */
	isDedicated: boolean;
}

/**
 * 허브 UI에 현재 실행될 LLM 모델 정보를 표시하기 위한 무예외 조회 헬퍼.
 * 사용 가능한 비-CLI 검증 모델이 없으면 `null`을 반환합니다.
 */
export function getResolvedDailyLlmInfo(
	plugin: LuminaPlugin,
	prefs: Required<DailyNotePreferences>,
): ResolvedDailyLlmInfo | null {
	const eligible = getDailyEligibleLlmProviders(plugin.settings?.connections?.providers ?? []);
	if (eligible.length === 0) {
		return null;
	}
	try {
		const resolved = resolveDailyLlmProviderAndModel(plugin, prefs, eligible);
		const isDedicated =
			Boolean(prefs.llmProviderId && prefs.llmModelId) &&
			resolved.providerConfig.id === prefs.llmProviderId &&
			resolved.modelId === prefs.llmModelId;
		return {
			providerId: resolved.providerConfig.id,
			providerName: PROVIDER_LABELS[resolved.providerConfig.type] ?? resolved.providerConfig.type,
			modelId: resolved.modelId,
			isDedicated,
		};
	} catch {
		return null;
	}
}

/**
 * callBatchLlm에 전달할 데일리노트용 프로바이더·모델 옵션을 계산합니다.
 * 프로바이더가 미구성된 환경에서는 설정값을 그대로 전달해 기존 오류 처리 및 테스트 모킹과 호환됩니다.
 */
export function resolveDailyLlmCallOptions(
	plugin: LuminaPlugin,
	prefs: Required<DailyNotePreferences>,
): { providerId: string; modelId: string } {
	const eligible = getDailyEligibleLlmProviders(plugin.settings?.connections?.providers ?? []);
	if (eligible.length === 0) {
		return { providerId: prefs.llmProviderId, modelId: prefs.llmModelId };
	}
	const resolved = resolveDailyLlmProviderAndModel(plugin, prefs, eligible);
	return {
		providerId: resolved.providerConfig.id,
		modelId: resolved.modelId,
	};
}

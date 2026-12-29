/**
 * dailyPreferences.ts
 *
 * 사용자 설정(plugin.settings.dailyNote) 기본값 메모리 머지 및 안전 저장 헬퍼.
 */

import { get } from 'svelte/store';
import type LuminaPlugin from '../../main';
import type { LuminaSettings } from '../../core/settings/settings.types';
import { sessionModelId, sessionProviderId } from '../../core/store/chatStore';
import { syncSettingsStore } from '../../core/store/settingsStore';
import {
	getActiveProjectDefaultChatModel,
	getBatchEligibleProviders,
} from '../../core/vault/vaultLlmHelper';
import { t } from '../../shared/locales/helpers';
import type { DailyNotePreferences } from '../../shared/types/daily.types';
import { PROVIDER_LABELS, type LLMProviderConfig } from '../../shared/types/settings.types';

/** 데일리노트 숫자 설정 허용 범위 */
export const DAILY_LOOKBACK_DAYS_MIN = 1;
export const DAILY_LOOKBACK_DAYS_MAX = 14;
export const DAILY_MAX_RECENT_NOTES_MIN = 1;
export const DAILY_MAX_RECENT_NOTES_MAX = 30;

/** 데일리노트 기본 설정값 (메모리 머지 전용, data.json에 자동 기록하지 않음) */
export const DEFAULT_DAILY_NOTE_PREFERENCES: Required<DailyNotePreferences> = {
	briefingLookbackDays: 3,
	briefingHeading: '',
	wrapupHeading: '',
	includeMemoryInBriefing: true,
	maxRecentNotes: 10,
	rollupOutputFolder: '',
	customBriefingTemplatePath: '',
	customWrapupTemplatePath: '',
	customRollupTemplatePath: '',
	llmProviderId: '',
	llmModelId: '',
	showRibbonIcon: false,
};

function clampInt(raw: number | undefined, min: number, max: number, fallback: number): number {
	if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback;
	return Math.min(max, Math.max(min, Math.trunc(raw)));
}

/**
 * 현재 설정에서 Daily Note 유효 설정 복사본을 반환합니다.
 */
export function resolveDailyNotePreferences(
	settingsOrRaw?: LuminaSettings | DailyNotePreferences,
): Required<DailyNotePreferences> {
	const saved: DailyNotePreferences | undefined =
		settingsOrRaw && ('connections' in settingsOrRaw || 'dailyNote' in settingsOrRaw)
			? (settingsOrRaw as LuminaSettings).dailyNote
			: settingsOrRaw;

	if (!saved) {
		return { ...DEFAULT_DAILY_NOTE_PREFERENCES };
	}

	return {
		briefingLookbackDays: clampInt(
			saved.briefingLookbackDays,
			DAILY_LOOKBACK_DAYS_MIN,
			DAILY_LOOKBACK_DAYS_MAX,
			DEFAULT_DAILY_NOTE_PREFERENCES.briefingLookbackDays,
		),
		briefingHeading: saved.briefingHeading?.trim() ?? DEFAULT_DAILY_NOTE_PREFERENCES.briefingHeading,
		wrapupHeading: saved.wrapupHeading?.trim() ?? DEFAULT_DAILY_NOTE_PREFERENCES.wrapupHeading,
		includeMemoryInBriefing:
			saved.includeMemoryInBriefing ?? DEFAULT_DAILY_NOTE_PREFERENCES.includeMemoryInBriefing,
		maxRecentNotes: clampInt(
			saved.maxRecentNotes,
			DAILY_MAX_RECENT_NOTES_MIN,
			DAILY_MAX_RECENT_NOTES_MAX,
			DEFAULT_DAILY_NOTE_PREFERENCES.maxRecentNotes,
		),
		rollupOutputFolder:
			saved.rollupOutputFolder?.trim() ?? DEFAULT_DAILY_NOTE_PREFERENCES.rollupOutputFolder,
		customBriefingTemplatePath:
			saved.customBriefingTemplatePath?.trim() ??
			DEFAULT_DAILY_NOTE_PREFERENCES.customBriefingTemplatePath,
		customWrapupTemplatePath:
			saved.customWrapupTemplatePath?.trim() ??
			DEFAULT_DAILY_NOTE_PREFERENCES.customWrapupTemplatePath,
		customRollupTemplatePath:
			saved.customRollupTemplatePath?.trim() ??
			DEFAULT_DAILY_NOTE_PREFERENCES.customRollupTemplatePath,
		llmProviderId: saved.llmProviderId ?? DEFAULT_DAILY_NOTE_PREFERENCES.llmProviderId,
		llmModelId: saved.llmModelId ?? DEFAULT_DAILY_NOTE_PREFERENCES.llmModelId,
		showRibbonIcon: saved.showRibbonIcon ?? DEFAULT_DAILY_NOTE_PREFERENCES.showRibbonIcon,
	};
}

/**
 * Daily Note 설정 일부를 저장하고 반응형 스토어를 동기화합니다.
 */
export async function updateDailyNotePreferences(
	plugin: LuminaPlugin,
	patch: Partial<DailyNotePreferences>,
): Promise<void> {
	const current = plugin.settings.dailyNote ? { ...plugin.settings.dailyNote } : {};
	// 숫자 필드는 저장 시점에도 허용 범위와 정수로 보정해 설정·스토어 불일치를 방지한다
	const sanitizedPatch: Partial<DailyNotePreferences> = { ...patch };
	if ('briefingLookbackDays' in sanitizedPatch && sanitizedPatch.briefingLookbackDays !== undefined) {
		sanitizedPatch.briefingLookbackDays = clampInt(
			sanitizedPatch.briefingLookbackDays,
			DAILY_LOOKBACK_DAYS_MIN,
			DAILY_LOOKBACK_DAYS_MAX,
			DEFAULT_DAILY_NOTE_PREFERENCES.briefingLookbackDays,
		);
	}
	if ('maxRecentNotes' in sanitizedPatch && sanitizedPatch.maxRecentNotes !== undefined) {
		sanitizedPatch.maxRecentNotes = clampInt(
			sanitizedPatch.maxRecentNotes,
			DAILY_MAX_RECENT_NOTES_MIN,
			DAILY_MAX_RECENT_NOTES_MAX,
			DEFAULT_DAILY_NOTE_PREFERENCES.maxRecentNotes,
		);
	}
	plugin.settings.dailyNote = {
		...current,
		...sanitizedPatch,
	};
	syncSettingsStore(plugin.settings);
	await plugin.settingsManager.saveSettings();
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

/** UI 표시용 데일리노트 AI 해석 모델 정보 */
export interface ResolvedDailyLlmInfo {
	providerId: string;
	providerName: string;
	modelId: string;
	/** 전용 설정(llmProviderId/llmModelId)으로 지정된 모델인지 여부 */
	isDedicated: boolean;
}

/**
 * 설정·허브 UI에 현재 실행될 LLM 모델 정보를 표시하기 위한 무예외 조회 헬퍼.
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

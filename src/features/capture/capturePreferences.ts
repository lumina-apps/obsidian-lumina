/**
 * capturePreferences.ts
 *
 * 사용자 설정(plugin.settings.sourceCapture)의 기본값 머지·저장 및 LLM 모델 자동 선택 헬퍼.
 * 기존 사용자의 data.json을 오염시키지 않기 위해 명시적으로 변경할 때만 설정 필드를 기록합니다.
 */

import { get } from 'svelte/store';
import type LuminaPlugin from '../../main';
import type { LuminaSettings } from '../../core/settings/settings.types';
import { sessionModelId, sessionProviderId } from '../../core/store/chatStore';
import { syncSettingsStore } from '../../core/store/settingsStore';
import { getActiveProjectDefaultChatModel } from '../../core/vault/vaultLlmHelper';
import type { SourceCapturePreferences } from '../../shared/types/capture.types';
import { isCliProvider, PROVIDER_LABELS, type LLMProviderConfig } from '../../shared/types/settings.types';
import { isEmbeddingModel, isProviderSupportedOnCurrentPlatform } from '../../shared/utils/modelUtils';

/** Source-to-Note 기본 설정값 (메모리 머지 전용) */
export const DEFAULT_CAPTURE_PREFERENCES: Required<SourceCapturePreferences> = {
	defaultFolder: '',
	defaultTemplate: 'summary',
	autoWikiLink: true,
	llmProviderId: '',
	llmModelId: '',
	showRibbonIcon: false,
	customTemplatePath: '',
	customTemplateFolder: '',
	customFrontmatterMode: 'merge',
	filenamePattern: '',
	dailyNoteHeading: '',
};

/**
 * 현재 설정에서 Source-to-Note 유효 설정을 복사본으로 반환합니다.
 */
export function resolveSourceCapturePreferences(
	settingsOrRaw?: LuminaSettings | SourceCapturePreferences,
): Required<SourceCapturePreferences> {
	const saved: SourceCapturePreferences | undefined =
		settingsOrRaw && 'connections' in settingsOrRaw
			? settingsOrRaw.sourceCapture
			: settingsOrRaw;

	if (!saved) {
		return { ...DEFAULT_CAPTURE_PREFERENCES };
	}

	return {
		defaultFolder: saved.defaultFolder?.trim() ?? DEFAULT_CAPTURE_PREFERENCES.defaultFolder,
		defaultTemplate: saved.defaultTemplate ?? DEFAULT_CAPTURE_PREFERENCES.defaultTemplate,
		autoWikiLink: saved.autoWikiLink ?? DEFAULT_CAPTURE_PREFERENCES.autoWikiLink,
		llmProviderId: saved.llmProviderId ?? DEFAULT_CAPTURE_PREFERENCES.llmProviderId,
		llmModelId: saved.llmModelId ?? DEFAULT_CAPTURE_PREFERENCES.llmModelId,
		showRibbonIcon: saved.showRibbonIcon ?? DEFAULT_CAPTURE_PREFERENCES.showRibbonIcon,
		customTemplatePath: saved.customTemplatePath?.trim() ?? DEFAULT_CAPTURE_PREFERENCES.customTemplatePath,
		customTemplateFolder: saved.customTemplateFolder?.trim() ?? DEFAULT_CAPTURE_PREFERENCES.customTemplateFolder,
		customFrontmatterMode: saved.customFrontmatterMode === 'template-only' ? 'template-only' : 'merge',
		filenamePattern: saved.filenamePattern?.trim() ?? DEFAULT_CAPTURE_PREFERENCES.filenamePattern,
		dailyNoteHeading: saved.dailyNoteHeading?.trim() ?? DEFAULT_CAPTURE_PREFERENCES.dailyNoteHeading,
	};
}

/**
 * Source-to-Note 설정 일부를 저장하고 반응형 스토어를 동기화합니다.
 */
export async function updateSourceCapturePreferences(
	plugin: LuminaPlugin,
	patch: Partial<SourceCapturePreferences>,
): Promise<void> {
	const current = plugin.settings.sourceCapture ? { ...plugin.settings.sourceCapture } : {};
	plugin.settings.sourceCapture = {
		...current,
		...patch,
	};
	syncSettingsStore(plugin.settings);
	await plugin.settingsManager.saveSettings();
}

/**
 * Source-to-Note 생성에 사용 가능한(검증 완료 + 현재 플랫폼 지원 + 채팅 모델 보유) 프로바이더 목록을 반환합니다.
 */
export function getCaptureEligibleLlmProviders(
	providers: readonly LLMProviderConfig[],
): LLMProviderConfig[] {
	return providers
		.filter((p) => {
			if (!p.isVerified || !isProviderSupportedOnCurrentPlatform(p.type)) return false;
			return p.availableModels.some((m) => !isEmbeddingModel(p.type, m));
		})
		.map((p) => ({
			...p,
			availableModels: p.availableModels.filter((m) => !isEmbeddingModel(p.type, m)),
		}));
}

function isSlowReasoningModel(modelId: string): boolean {
	const lower = modelId.toLowerCase();
	return (
		/(?:^|[_\W/-])(r1|o1|o3|o4)(?:$|[_\W/-])/.test(lower) ||
		lower.includes('qwq') ||
		lower.includes('reasoning') ||
		lower.includes('reasoner') ||
		lower.includes('thinking')
	);
}

/**
 * 사용자 지정 모델 또는 현재 연결된 최적의 비-CLI/비-추론 LLM 프로바이더·모델을 선택합니다.
 */
export function resolveCaptureLlmProviderAndModel(
	plugin: LuminaPlugin,
	prefs: Required<SourceCapturePreferences>,
): { providerConfig: LLMProviderConfig; modelId: string } | null {
	const eligible = getCaptureEligibleLlmProviders(plugin.settings.connections.providers);
	if (eligible.length === 0) return null;

	const findExact = (
		providerId?: string,
		modelId?: string,
		opts?: { excludeCli?: boolean; excludeReasoning?: boolean },
	) => {
		if (!providerId || !modelId) return null;
		const prov = eligible.find((p) => p.id === providerId);
		if (!prov || !prov.availableModels.includes(modelId)) return null;
		if (opts?.excludeCli && isCliProvider(prov.type)) return null;
		if (opts?.excludeReasoning && isSlowReasoningModel(modelId)) return null;
		return { providerConfig: prov, modelId };
	};

	// 1. 전용 설정 모델 우선
	const fromPrefs = findExact(prefs.llmProviderId, prefs.llmModelId);
	if (fromPrefs) return fromPrefs;

	const { connections } = plugin.settings;
	const activeSessionId = get(sessionProviderId) ?? undefined;
	const activeModelId = get(sessionModelId) ?? undefined;
	const projectDefault = getActiveProjectDefaultChatModel(plugin.settings);

	// 2. 현재 채팅 세션 → 프로젝트 기본 채팅 모델 → Task → QuickAction (비-CLI/비-추론 우선)
	const fastSession = findExact(activeSessionId, activeModelId, {
		excludeCli: true,
		excludeReasoning: true,
	});
	if (fastSession) return fastSession;

	const fastProjectDefault = findExact(projectDefault?.providerId, projectDefault?.modelId, {
		excludeCli: true,
		excludeReasoning: true,
	});
	if (fastProjectDefault) return fastProjectDefault;

	const fromTask = findExact(connections.taskProviderId, connections.taskModelId, {
		excludeCli: true,
		excludeReasoning: true,
	});
	if (fromTask) return fromTask;

	const fromQa = findExact(connections.quickActionProviderId, connections.quickActionModelId, {
		excludeCli: true,
		excludeReasoning: true,
	});
	if (fromQa) return fromQa;

	// 3. 임의의 비-CLI/비-추론 모델
	for (const prov of eligible) {
		if (isCliProvider(prov.type)) continue;
		const fastModel = prov.availableModels.find((m) => !isSlowReasoningModel(m));
		if (fastModel) {
			return { providerConfig: prov, modelId: fastModel };
		}
	}

	// 4. 최후 폴백
	const anySession = findExact(activeSessionId, activeModelId);
	if (anySession) return anySession;

	const anyProjectDefault = findExact(projectDefault?.providerId, projectDefault?.modelId);
	if (anyProjectDefault) return anyProjectDefault;

	const nonCli = eligible.find((p) => !isCliProvider(p.type));
	const chosen = nonCli ?? eligible[0];
	return { providerConfig: chosen, modelId: chosen.availableModels[0] };
}

/** UI 표시용 Source-to-Note 해석 LLM 모델 정보 */
export interface ResolvedCaptureLlmInfo {
	providerId: string;
	providerName: string;
	modelId: string;
	/** 전용 설정(llmProviderId/llmModelId)으로 지정된 모델인지 여부 */
	isDedicated: boolean;
}

/**
 * Source-to-Note Studio 헤더에 현재 실행될 LLM 모델 정보를 표시하기 위한 무예외 조회 헬퍼입니다.
 * 사용 가능한 검증 완료 모델이 없으면 `null`을 반환합니다.
 */
export function getResolvedCaptureLlmInfo(
	plugin: LuminaPlugin,
	prefs: Required<SourceCapturePreferences>,
): ResolvedCaptureLlmInfo | null {
	const resolved = resolveCaptureLlmProviderAndModel(plugin, prefs);
	if (!resolved) return null;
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
}

/**
 * researchPreferences.ts
 *
 * 사용자 설정(`plugin.settings.deepResearch`)의 기본값 머지·저장 및 LLM 모델 자동 선택 헬퍼.
 * 기존 사용자의 `data.json`을 오염시키지 않기 위해 명시적으로 변경할 때만 필드를 기록합니다.
 */

import { get } from 'svelte/store';
import type LuminaPlugin from '../../main';
import type { LuminaSettings } from '../../core/settings/settings.types';
import { sessionModelId, sessionProviderId } from '../../core/store/chatStore';
import { syncSettingsStore } from '../../core/store/settingsStore';
import { getActiveProjectDefaultChatModel } from '../../core/vault/vaultLlmHelper';
import type { DeepResearchPreferences } from '../../shared/types/research.types';
import { isCliProvider, type LLMProviderConfig } from '../../shared/types/settings.types';
import { isEmbeddingModel, isProviderSupportedOnCurrentPlatform } from '../../shared/utils/modelUtils';

/** 딥리서치 기본 환경설정 (메모리 머지 전용) */
export const DEFAULT_RESEARCH_PREFERENCES: Required<DeepResearchPreferences> = {
	defaultFolder: '',
	defaultScope: 'vault',
	defaultDepth: 'quick',
	defaultTemplate: 'briefing',
	llmProviderId: '',
	llmModelId: '',
	showRibbonIcon: false,
	customTemplatePath: '',
	customTemplateFolder: '',
};

/**
 * 현재 설정에서 딥리서치 유효 설정을 복사본으로 반환합니다.
 */
export function resolveDeepResearchPreferences(
	settingsOrRaw?: LuminaSettings | DeepResearchPreferences,
): Required<DeepResearchPreferences> {
	const saved: DeepResearchPreferences | undefined =
		settingsOrRaw && 'deepResearch' in settingsOrRaw
			? settingsOrRaw.deepResearch
			: (settingsOrRaw as DeepResearchPreferences | undefined);
	return {
		...DEFAULT_RESEARCH_PREFERENCES,
		...(saved ?? {}),
	};
}

/**
 * 변경된 딥리서치 설정 항목만 `plugin.settings.deepResearch`에 병합해 저장합니다.
 */
export async function updateDeepResearchPreferences(
	plugin: LuminaPlugin,
	patch: Partial<DeepResearchPreferences>,
): Promise<void> {
	const current = plugin.settings.deepResearch ?? {};
	plugin.settings.deepResearch = {
		...current,
		...patch,
	};
	syncSettingsStore(plugin.settings);
	await plugin.saveSettings();
}

/**
 * 현재 플랫폼에서 딥리서치에 사용할 수 있는 LLM 프로바이더 목록을 반환합니다.
 */
export function getResearchEligibleLlmProviders(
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

/**
 * 전용 설정 모델 또는 현재 연결된 최적의 비-CLI LLM 프로바이더·모델을 선택합니다.
 */
export function resolveResearchLlmProviderAndModel(
	plugin: LuminaPlugin,
	prefs: Required<DeepResearchPreferences>,
): { providerConfig: LLMProviderConfig; modelId: string } | null {
	const eligible = getResearchEligibleLlmProviders(plugin.settings.connections.providers);
	if (eligible.length === 0) return null;

	const findExact = (
		providerId?: string,
		modelId?: string,
		opts?: { excludeCli?: boolean },
	) => {
		if (!providerId || !modelId) return null;
		const prov = eligible.find((p) => p.id === providerId);
		if (!prov || !prov.availableModels.includes(modelId)) return null;
		if (opts?.excludeCli && isCliProvider(prov.type)) return null;
		return { providerConfig: prov, modelId };
	};

	// 1. 전용 설정 모델 우선
	const fromPrefs = findExact(prefs.llmProviderId, prefs.llmModelId);
	if (fromPrefs) return fromPrefs;

	const { connections } = plugin.settings;
	const activeSessionId = get(sessionProviderId) ?? undefined;
	const activeModelId = get(sessionModelId) ?? undefined;
	const projectDefault = getActiveProjectDefaultChatModel(plugin.settings);

	// 2. 현재 채팅 세션 → 프로젝트 기본 채팅 모델 → Task → QuickAction (비-CLI 우선)
	const candidates = [
		findExact(activeSessionId, activeModelId, { excludeCli: true }),
		findExact(projectDefault?.providerId, projectDefault?.modelId, { excludeCli: true }),
		findExact(connections.taskProviderId, connections.taskModelId, { excludeCli: true }),
		findExact(connections.quickActionProviderId, connections.quickActionModelId, { excludeCli: true }),
	];
	for (const candidate of candidates) {
		if (candidate) return candidate;
	}

	// 3. 임의의 비-CLI 모델
	const nonCli = eligible.find((p) => !isCliProvider(p.type));
	if (nonCli) {
		return { providerConfig: nonCli, modelId: nonCli.availableModels[0] };
	}

	// 4. 최후 폴백
	const anySession = findExact(activeSessionId, activeModelId);
	if (anySession) return anySession;
	const anyProjectDefault = findExact(projectDefault?.providerId, projectDefault?.modelId);
	if (anyProjectDefault) return anyProjectDefault;
	return { providerConfig: eligible[0], modelId: eligible[0].availableModels[0] };
}

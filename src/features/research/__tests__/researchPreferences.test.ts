import { describe, it, expect, vi, beforeEach } from 'vitest';
import { get } from 'svelte/store';
import type LuminaPlugin from '../../../main';
import { DEFAULT_SETTINGS } from '../../../core/settings/defaultSettings';
import { sessionModelId, sessionProviderId } from '../../../core/store/chatStore';
import { settingsStore } from '../../../core/store/settingsStore';
import { PROVIDER_LABELS, type LLMProviderConfig } from '../../../shared/types/settings.types';
import {
	DEFAULT_RESEARCH_PREFERENCES,
	getResearchEligibleLlmProviders,
	getResolvedResearchLlmInfo,
	resolveDeepResearchPreferences,
	resolveResearchLlmProviderAndModel,
	updateDeepResearchPreferences,
} from '../researchPreferences';

function makeProvider(overrides: Partial<LLMProviderConfig>): LLMProviderConfig {
	return {
		id: 'prov-1',
		type: 'openai',
		credential: 'sk-test',
		availableModels: ['gpt-4o-mini'],
		isVerified: true,
		...overrides,
	};
}

function makePlugin(providers: LLMProviderConfig[], extra?: Partial<LuminaPlugin['settings']['connections']>): LuminaPlugin {
	const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as LuminaPlugin['settings'];
	settings.connections.providers = providers;
	Object.assign(settings.connections, extra);
	return {
		settings,
		saveSettings: vi.fn().mockResolvedValue(undefined),
	} as unknown as LuminaPlugin;
}

describe('researchPreferences', () => {
	beforeEach(() => {
		sessionProviderId.set(null);
		sessionModelId.set(null);
	});

	it('LuminaSettings와 raw 객체 모두에서 기본값을 안전하게 머지한다', () => {
		const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as LuminaPlugin['settings'];
		settings.deepResearch = { defaultDepth: 'deep', defaultFolder: 'Research' };

		expect(resolveDeepResearchPreferences(settings)).toEqual({
			...DEFAULT_RESEARCH_PREFERENCES,
			defaultDepth: 'deep',
			defaultFolder: 'Research',
		});
		expect(resolveDeepResearchPreferences({ showRibbonIcon: true })).toEqual({
			...DEFAULT_RESEARCH_PREFERENCES,
			showRibbonIcon: true,
		});
		expect(resolveDeepResearchPreferences(undefined)).toEqual(DEFAULT_RESEARCH_PREFERENCES);
	});

	it('updateDeepResearchPreferences는 변경된 필드만 병합하고 스토어 동기화 및 저장을 호출한다', async () => {
		const plugin = makePlugin([]);
		plugin.settings.deepResearch = { defaultFolder: 'Old', defaultScope: 'vault-web' };

		await updateDeepResearchPreferences(plugin, { defaultFolder: 'NewFolder' });

		expect(plugin.settings.deepResearch).toEqual({
			defaultFolder: 'NewFolder',
			defaultScope: 'vault-web',
		});
		expect(get(settingsStore)?.deepResearch?.defaultFolder).toBe('NewFolder');
		expect(plugin.saveSettings).toHaveBeenCalledTimes(1);
	});

	it('getResearchEligibleLlmProviders는 미검증 프로바이더와 임베딩 모델을 필터링한다', () => {
		const eligible = getResearchEligibleLlmProviders([
			makeProvider({ id: 'unverified', isVerified: false }),
			makeProvider({ id: 'embed-only', availableModels: ['text-embedding-3-small'] }),
			makeProvider({ id: 'mixed', availableModels: ['text-embedding-3-large', 'gpt-4o-mini'] }),
		]);

		expect(eligible).toHaveLength(1);
		expect(eligible[0].id).toBe('mixed');
		expect(eligible[0].availableModels).toEqual(['gpt-4o-mini']);
	});

	it('resolveResearchLlmProviderAndModel은 전용 → 비-CLI 세션/Task/QuickAction → 임의 비-CLI → CLI 폴백 우선순위를 따른다', () => {
		const cliProv = makeProvider({ id: 'cli', type: 'cli-claude-code', availableModels: ['claude-cli'] });
		const apiA = makeProvider({ id: 'api-a', type: 'openai', availableModels: ['gpt-4o-mini'] });
		const apiB = makeProvider({ id: 'api-b', type: 'anthropic', availableModels: ['claude-sonnet'] });

		// 사용 가능한 프로바이더 없음
		expect(resolveResearchLlmProviderAndModel(makePlugin([]), DEFAULT_RESEARCH_PREFERENCES)).toBeNull();

		// 1. 전용 설정 모델 우선
		const plugin1 = makePlugin([cliProv, apiA, apiB]);
		expect(
			resolveResearchLlmProviderAndModel(plugin1, {
				...DEFAULT_RESEARCH_PREFERENCES,
				llmProviderId: 'api-b',
				llmModelId: 'claude-sonnet',
			}),
		).toMatchObject({ modelId: 'claude-sonnet', providerConfig: { id: 'api-b' } });

		// 2. 세션이 CLI이면 비-CLI Task 모델 선택
		sessionProviderId.set('cli');
		sessionModelId.set('claude-cli');
		const plugin2 = makePlugin([cliProv, apiA, apiB], {
			taskProviderId: 'api-b',
			taskModelId: 'claude-sonnet',
		});
		expect(resolveResearchLlmProviderAndModel(plugin2, DEFAULT_RESEARCH_PREFERENCES)).toMatchObject({
			providerConfig: { id: 'api-b' },
			modelId: 'claude-sonnet',
		});

		// 2-1. 세션이 없고 프로젝트 기본 채팅 모델이 설정되어 있으면 Task 모델보다 우선
		sessionProviderId.set(null);
		sessionModelId.set(null);
		const plugin2Proj = makePlugin([cliProv, apiA, apiB], {
			taskProviderId: 'api-a',
			taskModelId: 'gpt-4o-mini',
		});
		plugin2Proj.settings.projects.list[0].defaultProviderId = 'api-b';
		plugin2Proj.settings.projects.list[0].defaultModelId = 'claude-sonnet';
		expect(resolveResearchLlmProviderAndModel(plugin2Proj, DEFAULT_RESEARCH_PREFERENCES)).toMatchObject({
			providerConfig: { id: 'api-b' },
			modelId: 'claude-sonnet',
		});

		// 3. 세션·Task·QuickAction 없으면 임의 비-CLI 모델 선택
		sessionProviderId.set('cli');
		sessionModelId.set('claude-cli');
		const plugin3 = makePlugin([cliProv, apiA]);
		expect(resolveResearchLlmProviderAndModel(plugin3, DEFAULT_RESEARCH_PREFERENCES)).toMatchObject({
			providerConfig: { id: 'api-a' },
			modelId: 'gpt-4o-mini',
		});

		// 4. 비-CLI가 전혀 없을 때만 CLI 최후 폴백
		const plugin4 = makePlugin([cliProv]);
		expect(resolveResearchLlmProviderAndModel(plugin4, DEFAULT_RESEARCH_PREFERENCES)).toMatchObject({
			providerConfig: { id: 'cli' },
			modelId: 'claude-cli',
		});
	});

	it('getResolvedResearchLlmInfo는 UI 표시용 모델 정보와 전용 설정 여부를 반환하고 미설정 시 null을 반환한다', () => {
		const apiA = makeProvider({ id: 'api-a', type: 'openai', availableModels: ['gpt-4o-mini'] });
		const apiB = makeProvider({ id: 'api-b', type: 'anthropic', availableModels: ['claude-sonnet-4'] });

		// 프로바이더 없음 또는 connections 미정의
		expect(getResolvedResearchLlmInfo(makePlugin([]), DEFAULT_RESEARCH_PREFERENCES)).toBeNull();
		expect(
			getResolvedResearchLlmInfo({ settings: {} } as unknown as LuminaPlugin, DEFAULT_RESEARCH_PREFERENCES),
		).toBeNull();

		// 자동 선택 (isDedicated: false)
		const pluginAuto = makePlugin([apiA, apiB]);
		expect(getResolvedResearchLlmInfo(pluginAuto, DEFAULT_RESEARCH_PREFERENCES)).toEqual({
			providerId: 'api-a',
			providerName: PROVIDER_LABELS.openai,
			modelId: 'gpt-4o-mini',
			isDedicated: false,
		});

		// 전용 설정 모델 (isDedicated: true)
		expect(
			getResolvedResearchLlmInfo(pluginAuto, {
				...DEFAULT_RESEARCH_PREFERENCES,
				llmProviderId: 'api-b',
				llmModelId: 'claude-sonnet-4',
			}),
		).toEqual({
			providerId: 'api-b',
			providerName: PROVIDER_LABELS.anthropic,
			modelId: 'claude-sonnet-4',
			isDedicated: true,
		});
	});
});

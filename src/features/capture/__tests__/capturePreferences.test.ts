import { describe, it, expect, beforeEach } from 'vitest';
import type LuminaPlugin from '../../../main';
import { DEFAULT_SETTINGS } from '../../../core/settings/defaultSettings';
import { sessionModelId, sessionProviderId } from '../../../core/store/chatStore';
import { PROVIDER_LABELS, type LLMProviderConfig } from '../../../shared/types/settings.types';
import {
	DEFAULT_CAPTURE_PREFERENCES,
	getResolvedCaptureLlmInfo,
	resolveCaptureLlmProviderAndModel,
} from '../capturePreferences';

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

function makePlugin(
	providers: LLMProviderConfig[],
	extra?: {
		connections?: Partial<LuminaPlugin['settings']['connections']>;
		defaultChatModel?: { providerId: string; modelId: string };
	},
): LuminaPlugin {
	const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as LuminaPlugin['settings'];
	settings.connections.providers = providers;
	if (extra?.connections) {
		Object.assign(settings.connections, extra.connections);
	}
	if (extra?.defaultChatModel && settings.projects.list[0]) {
		settings.projects.list[0].defaultProviderId = extra.defaultChatModel.providerId;
		settings.projects.list[0].defaultModelId = extra.defaultChatModel.modelId;
	}
	return { settings } as unknown as LuminaPlugin;
}

describe('capturePreferences LLM 모델 선택', () => {
	beforeEach(() => {
		sessionProviderId.set(null);
		sessionModelId.set(null);
	});

	it('전용 모델 → 활성 채팅 세션(비-추론) → 프로젝트 기본 채팅 모델(비-추론) → Task 모델 순으로 선택한다', () => {
		const mainProv = makeProvider({
			id: 'main',
			type: 'anthropic',
			availableModels: ['claude-sonnet-4'],
		});
		const projProv = makeProvider({
			id: 'proj',
			type: 'google',
			availableModels: ['gemini-2.5-pro'],
		});
		const taskProv = makeProvider({
			id: 'task',
			type: 'openai',
			availableModels: ['gpt-4o-mini', 'o3-mini'],
		});

		const plugin = makePlugin([mainProv, projProv, taskProv], {
			connections: {
				taskProviderId: 'task',
				taskModelId: 'gpt-4o-mini',
			},
			defaultChatModel: { providerId: 'proj', modelId: 'gemini-2.5-pro' },
		});

		// 1. 활성 채팅 세션(비-추론)이 Task 모델보다 우선
		sessionProviderId.set('main');
		sessionModelId.set('claude-sonnet-4');
		expect(resolveCaptureLlmProviderAndModel(plugin, DEFAULT_CAPTURE_PREFERENCES)).toMatchObject({
			providerConfig: { id: 'main' },
			modelId: 'claude-sonnet-4',
		});

		// 2. 활성 세션이 느린 추론 모델이면 프로젝트 기본 채팅 모델(비-추론)로 우회
		sessionProviderId.set('task');
		sessionModelId.set('o3-mini');
		expect(resolveCaptureLlmProviderAndModel(plugin, DEFAULT_CAPTURE_PREFERENCES)).toMatchObject({
			providerConfig: { id: 'proj' },
			modelId: 'gemini-2.5-pro',
		});

		// 3. 프로젝트 기본 모델도 없으면 Task 모델 선택
		plugin.settings.projects.list[0].defaultProviderId = '';
		plugin.settings.projects.list[0].defaultModelId = '';
		expect(resolveCaptureLlmProviderAndModel(plugin, DEFAULT_CAPTURE_PREFERENCES)).toMatchObject({
			providerConfig: { id: 'task' },
			modelId: 'gpt-4o-mini',
		});
	});

	it('getResolvedCaptureLlmInfo는 전용 설정 여부와 프로바이더 라벨을 반환하고 미설정 시 null을 반환한다', () => {
		const openai = makeProvider({
			id: 'prov-openai',
			type: 'openai',
			availableModels: ['gpt-4o-mini'],
		});
		const anthropic = makeProvider({
			id: 'prov-anthropic',
			type: 'anthropic',
			availableModels: ['claude-sonnet-4'],
		});
		const plugin = makePlugin([openai, anthropic]);

		// 자동 선택 폴백 (isDedicated: false)
		expect(getResolvedCaptureLlmInfo(plugin, DEFAULT_CAPTURE_PREFERENCES)).toEqual({
			providerId: 'prov-openai',
			providerName: PROVIDER_LABELS.openai,
			modelId: 'gpt-4o-mini',
			isDedicated: false,
		});

		// 전용 설정 지정 (isDedicated: true)
		expect(
			getResolvedCaptureLlmInfo(plugin, {
				...DEFAULT_CAPTURE_PREFERENCES,
				llmProviderId: 'prov-anthropic',
				llmModelId: 'claude-sonnet-4',
			}),
		).toEqual({
			providerId: 'prov-anthropic',
			providerName: PROVIDER_LABELS.anthropic,
			modelId: 'claude-sonnet-4',
			isDedicated: true,
		});

		// 사용 가능한 프로바이더 없음 -> null
		const emptyPlugin = makePlugin([]);
		expect(getResolvedCaptureLlmInfo(emptyPlugin, DEFAULT_CAPTURE_PREFERENCES)).toBeNull();
	});
});

import { describe, it, expect, beforeEach } from 'vitest';
import type LuminaPlugin from '../../main';
import { DEFAULT_SETTINGS } from '../../core/settings/defaultSettings';
import { sessionModelId, sessionProviderId } from '../../core/store/chatStore';
import type { LLMProviderConfig } from '../../shared/types/settings.types';
import {
	getDailyOutputLanguageInstruction,
	resolveDailyLlmCallOptions,
	resolveDailyLlmProviderAndModel,
} from './dailyLlmClient';
import { DEFAULT_DAILY_NOTE_PREFERENCES } from './dailyPreferences';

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

describe('dailyLlmClient LLM 모델 선택', () => {
	beforeEach(() => {
		sessionProviderId.set(null);
		sessionModelId.set(null);
	});

	it('전용 모델 → 활성 채팅 세션 → 프로젝트 기본 채팅 모델 → Task 모델 → 퀵 액션 모델 → 첫 비-CLI 모델 순으로 선택한다', () => {
		const cliProv = makeProvider({ id: 'cli', type: 'cli-claude-code', availableModels: ['claude-cli'] });
		const mainProv = makeProvider({ id: 'main', type: 'anthropic', availableModels: ['claude-sonnet-4'] });
		const projProv = makeProvider({ id: 'proj', type: 'google', availableModels: ['gemini-2.5-pro'] });
		const taskProv = makeProvider({ id: 'task', type: 'openai', availableModels: ['gpt-4o-mini'] });
		const qaProv = makeProvider({ id: 'qa', type: 'openai', availableModels: ['gpt-4.1-nano'] });

		const plugin = makePlugin([cliProv, mainProv, projProv, taskProv, qaProv], {
			connections: {
				taskProviderId: 'task',
				taskModelId: 'gpt-4o-mini',
				quickActionProviderId: 'qa',
				quickActionModelId: 'gpt-4.1-nano',
			},
			defaultChatModel: { providerId: 'proj', modelId: 'gemini-2.5-pro' },
		});

		// 1. 전용 설정 모델 최우선
		sessionProviderId.set('main');
		sessionModelId.set('claude-sonnet-4');
		expect(
			resolveDailyLlmProviderAndModel(plugin, {
				...DEFAULT_DAILY_NOTE_PREFERENCES,
				llmProviderId: 'qa',
				llmModelId: 'gpt-4.1-nano',
			}),
		).toMatchObject({ providerConfig: { id: 'qa' }, modelId: 'gpt-4.1-nano' });

		// 2. 자동 모드: 활성 채팅 세션(비-CLI)이 Task 모델보다 우선
		expect(resolveDailyLlmProviderAndModel(plugin, DEFAULT_DAILY_NOTE_PREFERENCES)).toMatchObject({
			providerConfig: { id: 'main' },
			modelId: 'claude-sonnet-4',
		});

		// 3. 활성 세션이 없거나 CLI인 경우 프로젝트 기본 채팅 모델이 Task 모델보다 우선
		sessionProviderId.set('cli');
		sessionModelId.set('claude-cli');
		expect(resolveDailyLlmProviderAndModel(plugin, DEFAULT_DAILY_NOTE_PREFERENCES)).toMatchObject({
			providerConfig: { id: 'proj' },
			modelId: 'gemini-2.5-pro',
		});

		// 4. 세션·프로젝트 기본 모델이 모두 없으면 Task 모델 선택
		sessionProviderId.set(null);
		sessionModelId.set(null);
		plugin.settings.projects.list[0].defaultProviderId = '';
		plugin.settings.projects.list[0].defaultModelId = '';
		expect(resolveDailyLlmProviderAndModel(plugin, DEFAULT_DAILY_NOTE_PREFERENCES)).toMatchObject({
			providerConfig: { id: 'task' },
			modelId: 'gpt-4o-mini',
		});

		// 5. Task 모델도 없으면 퀵 액션 모델 선택
		plugin.settings.connections.taskProviderId = '';
		plugin.settings.connections.taskModelId = '';
		expect(resolveDailyLlmProviderAndModel(plugin, DEFAULT_DAILY_NOTE_PREFERENCES)).toMatchObject({
			providerConfig: { id: 'qa' },
			modelId: 'gpt-4.1-nano',
		});

		// 6. 모두 없으면 첫 번째 검증된 비-CLI 모델 선택
		plugin.settings.connections.quickActionProviderId = '';
		plugin.settings.connections.quickActionModelId = '';
		expect(resolveDailyLlmProviderAndModel(plugin, DEFAULT_DAILY_NOTE_PREFERENCES)).toMatchObject({
			providerConfig: { id: 'main' },
			modelId: 'claude-sonnet-4',
		});
	});

	it('resolveDailyLlmCallOptions는 프로바이더 미구성 시 설정값을 그대로 반환한다', () => {
		const plugin = makePlugin([]);
		expect(resolveDailyLlmCallOptions(plugin, DEFAULT_DAILY_NOTE_PREFERENCES)).toEqual({
			providerId: '',
			modelId: '',
		});
	});

	it('getDailyOutputLanguageInstruction은 responseLanguage 설정에 맞는 지시문을 반환한다', () => {
		const autoPlugin = makePlugin([]);
		autoPlugin.settings.chat.responseLanguage = 'auto';
		expect(getDailyOutputLanguageInstruction(autoPlugin)).toContain('same language');

		const koPlugin = makePlugin([]);
		koPlugin.settings.chat.responseLanguage = 'ko';
		expect(getDailyOutputLanguageInstruction(koPlugin)).toContain('"ko"');
	});
});

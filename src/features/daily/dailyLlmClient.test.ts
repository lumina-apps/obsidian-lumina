import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type LuminaPlugin from '../../main';
import * as llmProviders from '../../core/llm-providers';
import { debugLogger } from '../../shared/debugLogger';
import { DEFAULT_SETTINGS } from '../../core/settings/defaultSettings';
import { sessionModelId, sessionProviderId } from '../../core/store/chatStore';
import * as vaultLlmHelper from '../../core/vault/vaultLlmHelper';
import type { ILLMProvider } from '../../shared/types/llm.types';
import type { LLMProviderConfig } from '../../shared/types/settings.types';
import {
	callDailyLlmSafely,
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

	afterEach(() => {
		vi.restoreAllMocks();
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

	it('callDailyLlmSafely는 로컬 프로바이더일 때 1차 호출부터 reasoning: off를 적용하고 클라우드는 유지한다', async () => {
		const callSpy = vi
			.spyOn(vaultLlmHelper, 'callBatchLlm')
			.mockResolvedValue({ text: 'Briefing body', tokensUsed: 100 });

		const cloudProv = makeProvider({ id: 'cloud-1', type: 'openai', availableModels: ['gpt-4o'] });
		const localProv = makeProvider({
			id: 'local-1',
			type: 'ollama',
			baseUrl: 'http://localhost:11434',
			credential: '',
			availableModels: ['qwen4:35b-a3b'],
		});
		const plugin = makePlugin([cloudProv, localProv]);

		await callDailyLlmSafely(
			plugin,
			{ providerId: 'cloud-1', modelId: 'gpt-4o' },
			'Daily/2026-12-26.md',
			'Daily Briefing',
			'Prompt',
			8192,
		);
		expect(callSpy.mock.calls[0]?.[7]).toEqual({ failOnTruncated: true });

		callSpy.mockClear();
		await callDailyLlmSafely(
			plugin,
			{ providerId: 'local-1', modelId: 'qwen4:35b-a3b' },
			'Daily/2026-12-26.md',
			'Daily Briefing',
			'Prompt',
			8192,
		);
		expect(callSpy.mock.calls[0]?.[7]).toEqual({
			failOnTruncated: true,
			reasoning: { effort: 'off' },
		});
	});

	it('callDailyLlmSafely는 onChunk 전달 시 실시간 스트리밍으로 추론 태그를 제거해 흘려보내고 잘림 시 1회 복구 재시도한다', async () => {
		const streamSpy = vi
			.fn()
			.mockImplementationOnce(async (_messages, _opts, onToken) => {
				onToken?.('<think>내부 사고</think>첫 번째 ');
				onToken?.('문단');
				return { finishReason: 'length', usage: { totalTokens: 50 } };
			})
			.mockImplementationOnce(async (_messages, _opts, onToken) => {
				onToken?.('완성된 ');
				onToken?.('브리핑 본문');
				return { finishReason: 'stop', usage: { totalTokens: 120 } };
			});

		vi.spyOn(llmProviders, 'createProvider').mockReturnValue({
			stream: streamSpy,
			chat: vi.fn(),
			testConnection: vi.fn(),
			listModels: vi.fn(),
		} as unknown as ILLMProvider);

		const cloudProv = makeProvider({ id: 'cloud-1', type: 'openai', availableModels: ['gpt-4o'] });
		const plugin = makePlugin([cloudProv]);

		const chunks: string[] = [];
		const result = await callDailyLlmSafely(
			plugin,
			{ providerId: 'cloud-1', modelId: 'gpt-4o' },
			'Daily/2026-12-26.md',
			'Morning Briefing',
			'Prompt',
			8192,
			undefined,
			(acc) => chunks.push(acc),
		);

		expect(streamSpy).toHaveBeenCalledTimes(2);
		expect(streamSpy.mock.calls[1]?.[1]).toMatchObject({ reasoning: { effort: 'off' } });
		expect(chunks).toContain('첫 번째');
		expect(chunks).toContain('첫 번째 문단');
		expect(chunks[chunks.length - 1]).toBe('완성된 브리핑 본문');
		expect(chunks.some((c) => c.includes('<think>'))).toBe(false);
		expect(result).toEqual({ text: '완성된 브리핑 본문', tokensUsed: 120 });
	});

	it('callDailyLlmSafely 스트리밍 1회 복구 재시도 후에도 truncated이면 경고 로그를 남기고 본문을 반환한다', async () => {
		const warnSpy = vi.spyOn(debugLogger, 'logWarn').mockImplementation(() => {});
		const streamSpy = vi
			.fn()
			.mockImplementationOnce(async (_messages, _opts, onToken) => {
				onToken?.('일부만 생성됨 1');
				return { finishReason: 'length', usage: { totalTokens: 100 } };
			})
			.mockImplementationOnce(async (_messages, _opts, onToken) => {
				onToken?.('일부만 생성됨 2 더 긴 본문');
				return { finishReason: 'length', usage: { totalTokens: 120 } };
			});

		vi.spyOn(llmProviders, 'createProvider').mockReturnValue({
			stream: streamSpy,
			chat: vi.fn(),
			testConnection: vi.fn(),
			listModels: vi.fn(),
		} as unknown as ILLMProvider);

		const cloudProv = makeProvider({ id: 'cloud-1', type: 'openai', availableModels: ['gpt-4o'] });
		const plugin = makePlugin([cloudProv]);

		const res = await callDailyLlmSafely(
			plugin,
			{ providerId: 'cloud-1', modelId: 'gpt-4o' },
			'Daily/2026-12-26.md',
			'Morning Briefing',
			'Prompt',
			8192,
			undefined,
			() => {},
		);

		expect(res).toEqual({ text: '일부만 생성됨 2 더 긴 본문', tokensUsed: 120 });
		expect(warnSpy).toHaveBeenCalledWith(
			'daily-note',
			expect.stringContaining('remained truncated'),
		);
	});

	it('비스트리밍 경로도 폴백 프로바이더 기준으로 로컬 여부를 판별하고 2차 재시도 잘림 시 본문을 보존한다', async () => {
		const warnSpy = vi.spyOn(debugLogger, 'logWarn').mockImplementation(() => {});
		const callSpy = vi
			.spyOn(vaultLlmHelper, 'callBatchLlm')
			.mockResolvedValueOnce({ text: 'Local result', tokensUsed: 40 });

		const localFallback = makeProvider({
			id: 'local-fallback',
			type: 'ollama',
			baseUrl: 'http://localhost:11434',
			credential: '',
			availableModels: ['qwen3:8b'],
		});
		const plugin = makePlugin([localFallback]);

		// options.providerId가 유효하지 않아 폴백으로 local-fallback이 선택되는 상황
		await callDailyLlmSafely(
			plugin,
			{ providerId: 'missing-id', modelId: 'missing-model' },
			'Daily/2026-12-26.md',
			'Morning Briefing',
			'Prompt',
			8192,
		);
		expect(callSpy.mock.calls[0]?.[7]).toEqual({
			failOnTruncated: true,
			reasoning: { effort: 'off' },
		});

		// 클라우드 비스트리밍: 1차 잘림 → 2차 재시도(failOnTruncated 미지정)에서도 truncated이면 경고 후 본문 보존
		callSpy.mockReset();
		callSpy
			.mockRejectedValueOnce(new Error('LLM output was truncated due to max output token limit (finishReason: length).'))
			.mockResolvedValueOnce({ text: 'Partial recovered body', tokensUsed: 99, truncated: true });
		const cloudProv = makeProvider({ id: 'cloud-1', type: 'openai', availableModels: ['gpt-4o'] });
		const cloudPlugin = makePlugin([cloudProv]);

		const res = await callDailyLlmSafely(
			cloudPlugin,
			{ providerId: 'cloud-1', modelId: 'gpt-4o' },
			'Daily/2026-12-26.md',
			'Morning Briefing',
			'Prompt',
			8192,
		);
		expect(callSpy.mock.calls[1]?.[7]).toEqual({ reasoning: { effort: 'off' } });
		expect(res).toEqual({ text: 'Partial recovered body', tokensUsed: 99 });
		expect(warnSpy).toHaveBeenCalledWith(
			'daily-note',
			expect.stringContaining('Non-streaming'),
		);
	});
});

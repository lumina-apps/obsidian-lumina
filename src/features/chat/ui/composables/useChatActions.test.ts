/** @vitest-environment jsdom */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { TFile } from 'obsidian';
import { get } from 'svelte/store';
import { useChatActions, type ChatActionsContext } from './useChatActions';
import type LuminaPlugin from '../../../../main';
import type { ChatController } from '../../chatController';
import type { LLMProviderConfig } from '../../../../shared/types/settings.types';
import { settingsStore } from '../../../../core/store/settingsStore';
import { toggleAgentSkills as toggleAgentSkillsState } from '../mcpPopupLogic';
import { toggleLongTermMemoryEnabled } from '../../../../core/memory/memorySettings';
import { resolveSafeLeafTarget, revealLeafOnMobile } from '../../../../shared/utils/workspaceNavUtils';

vi.mock('../mcpPopupLogic', () => ({
	toggleAgentSkills: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../../../../core/memory/memorySettings', () => ({
	toggleLongTermMemoryEnabled: vi.fn().mockResolvedValue(true),
}));

vi.mock('../../../../shared/utils/workspaceNavUtils', () => ({
	resolveSafeLeafTarget: vi.fn(() => 'tab'),
	revealLeafOnMobile: vi.fn(),
}));

/** 테스트용 ChatActionsContext 하네스 생성 */
function createHarness(overrides?: {
	selectedProviderId?: string;
	selectedModelId?: string;
	isLoading?: boolean;
	hasProvider?: boolean;
	isRagEnabled?: boolean;
	useRagContext?: boolean;
	includeActiveNote?: boolean;
	agentEnabled?: boolean;
	agentExecutionMode?: 'read' | 'edit';
	isCliSelected?: boolean;
	verifiedProviders?: LLMProviderConfig[];
	ctrl?: ChatController | null;
	runAbortableOperation?: <T>(op: (signal: AbortSignal) => Promise<T>) => Promise<T>;
	fileMap?: Record<string, TFile>;
}) {
	let useRagContext = overrides?.useRagContext ?? false;
	let includeActiveNote = overrides?.includeActiveNote ?? false;
	const saveSettings = vi.fn().mockResolvedValue(undefined);
	const saveSettingsManager = vi.fn().mockResolvedValue(undefined);
	const openFile = vi.fn().mockResolvedValue(undefined);
	const leaf = { openFile };
	const getLeaf = vi.fn(() => leaf);
	const fileMap = overrides?.fileMap ?? {};

	const plugin = {
		app: {
			vault: {
				getAbstractFileByPath: vi.fn((p: string) => fileMap[p] ?? null),
				adapter: { getBasePath: vi.fn(() => '/vault') },
			},
			workspace: { getLeaf },
		},
		settings: {
			misc: {
				debugMode: false,
			},
			chat: {
				agentExecutionMode: overrides?.agentExecutionMode ?? 'read',
			},
			webSearch: {
				enabled: false,
				activeProviderId: 'tavily',
				providers: [{ type: 'tavily', apiKey: '' }],
			},
			connections: {
				favoriteModels: [],
			},
		},
		saveSettings,
		settingsManager: {
			saveSettings: saveSettingsManager,
		},
	} as unknown as LuminaPlugin;

	const ctx: ChatActionsContext = {
		getPlugin: () => plugin,
		getCtrl: () => (overrides?.ctrl === undefined ? null : overrides.ctrl),
		getSelectedProviderId: () => overrides?.selectedProviderId ?? 'prov-openai',
		getSelectedModelId: () => overrides?.selectedModelId ?? 'gpt-4o',
		getIsLoading: () => overrides?.isLoading ?? false,
		getHasProvider: () => overrides?.hasProvider ?? true,
		getIsRagEnabled: () => overrides?.isRagEnabled ?? true,
		getUseRagContext: () => useRagContext,
		setUseRagContext: (v) => {
			useRagContext = v;
		},
		getIncludeActiveNote: () => includeActiveNote,
		setIncludeActiveNote: (v) => {
			includeActiveNote = v;
		},
		getAgentEnabled: () => overrides?.agentEnabled ?? true,
		getAgentExecutionMode: () => plugin.settings.chat.agentExecutionMode,
		getIsCliSelected: () => overrides?.isCliSelected ?? false,
		getVerifiedProviders: () =>
			overrides?.verifiedProviders ?? [
				{
					id: 'prov-openai',
					type: 'openai',
					credential: 'sk-1',
					availableModels: ['gpt-4o'],
					isVerified: true,
				},
				{
					id: 'prov-cli',
					type: 'cli-claude-code',
					credential: '',
					availableModels: ['default'],
					isVerified: true,
				},
			],
		runAbortableOperation: overrides?.runAbortableOperation,
	};

	return {
		actions: useChatActions(ctx),
		plugin,
		saveSettings,
		saveSettingsManager,
		getLeaf,
		openFile,
		leaf,
		getUseRagContext: () => useRagContext,
		getIncludeActiveNote: () => includeActiveNote,
	};
}

describe('useChatActions', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it('toggleActiveNote와 toggleRagMode가 상태 및 전역 RAG 가드를 따른다', () => {
		const disabledRag = createHarness({ isRagEnabled: false, useRagContext: false, includeActiveNote: false });
		disabledRag.actions.toggleActiveNote();
		expect(disabledRag.getIncludeActiveNote()).toBe(true);

		disabledRag.actions.toggleRagMode();
		expect(disabledRag.getUseRagContext()).toBe(false);

		const enabledRag = createHarness({ isRagEnabled: true, useRagContext: false });
		enabledRag.actions.toggleRagMode();
		expect(enabledRag.getUseRagContext()).toBe(true);
	});

	it('toggleAgentExecutionMode는 비활성 시 차단하고 일반/CLI 상태에서 read와 edit를 전환한다', async () => {
		const blocked = createHarness({ agentEnabled: false, isCliSelected: false });
		await blocked.actions.toggleAgentExecutionMode();
		expect(blocked.saveSettings).not.toHaveBeenCalled();

		const normal = createHarness({ agentEnabled: true, isCliSelected: false, agentExecutionMode: 'read' });
		await normal.actions.toggleAgentExecutionMode();
		expect(normal.plugin.settings.chat.agentExecutionMode).toBe('edit');
		expect(normal.saveSettings).toHaveBeenCalledTimes(1);
		expect(get(settingsStore)).toBe(normal.plugin.settings);

		await normal.actions.toggleAgentExecutionMode();
		expect(normal.plugin.settings.chat.agentExecutionMode).toBe('read');

		const cli = createHarness({ agentEnabled: false, isCliSelected: true, agentExecutionMode: 'read' });
		await cli.actions.toggleAgentExecutionMode();
		expect(cli.plugin.settings.chat.agentExecutionMode).toBe('edit');
		await cli.actions.toggleAgentExecutionMode();
		expect(cli.plugin.settings.chat.agentExecutionMode).toBe('read');
	});

	it('toggleWebSearch는 enabled를 전환·저장하고 미설정/설정 완료 분기를 정상 처리한다', async () => {
		const h = createHarness();
		// 활성화 + API 키 미설정
		await h.actions.toggleWebSearch();
		expect(h.plugin.settings.webSearch.enabled).toBe(true);
		expect(h.saveSettings).toHaveBeenCalledTimes(1);

		// 비활성화
		await h.actions.toggleWebSearch();
		expect(h.plugin.settings.webSearch.enabled).toBe(false);

		// 활성화 + API 키 설정 완료
		h.plugin.settings.webSearch.providers = [{ type: 'tavily', apiKey: 'tvly-key' }];
		await h.actions.toggleWebSearch();
		expect(h.plugin.settings.webSearch.enabled).toBe(true);
		expect(h.saveSettings).toHaveBeenCalledTimes(3);
	});

	it('toggleAgentSkills는 CLI 프로바이더를 차단하고 일반 프로바이더만 위임한다', async () => {
		const cli = createHarness({ selectedProviderId: 'prov-cli' });
		await cli.actions.toggleAgentSkills();
		expect(toggleAgentSkillsState).not.toHaveBeenCalled();

		const normal = createHarness({ selectedProviderId: 'prov-openai' });
		await normal.actions.toggleAgentSkills();
		expect(toggleAgentSkillsState).toHaveBeenCalledWith(normal.plugin);
	});

	it('toggleLongTermMemory는 활성/비활성 반환값을 모두 정상 처리한다', async () => {
		const h = createHarness();
		vi.mocked(toggleLongTermMemoryEnabled).mockResolvedValueOnce(true).mockResolvedValueOnce(false);

		await h.actions.toggleLongTermMemory();
		await h.actions.toggleLongTermMemory();
		expect(toggleLongTermMemoryEnabled).toHaveBeenCalledTimes(2);
		expect(toggleLongTermMemoryEnabled).toHaveBeenCalledWith(h.plugin);
	});

	it('exportChat은 컨트롤러 유무에 따라 내보내기를 호출한다', async () => {
		const noCtrl = createHarness({ ctrl: null });
		await noCtrl.actions.exportChat();

		const exportCurrentSession = vi.fn().mockResolvedValue(undefined);
		const ctrl = { history: { exportCurrentSession } } as unknown as ChatController;
		const withCtrl = createHarness({ ctrl, selectedProviderId: 'p1', selectedModelId: 'm1' });
		await withCtrl.actions.exportChat();
		expect(exportCurrentSession).toHaveBeenCalledWith('p1', 'm1');
	});

	it('compressContext는 가드 조건, abortable 래퍼, 모든 결과 status를 처리한다', async () => {
		const compress = vi.fn();
		const ctrl = { compressContext: compress } as unknown as ChatController;

		// 가드 조건
		await createHarness({ ctrl, isLoading: true }).actions.compressContext();
		await createHarness({ ctrl: null }).actions.compressContext();
		await createHarness({ ctrl, hasProvider: false }).actions.compressContext();
		expect(compress).not.toHaveBeenCalled();

		// runAbortableOperation 경유 + ok
		const abortController = new AbortController();
		const runAbortableOperation = vi.fn((op: (signal: AbortSignal) => Promise<unknown>) =>
			op(abortController.signal),
		);
		compress.mockResolvedValueOnce({ status: 'ok', messages: 10, tokens: 500 });
		const wrapped = createHarness({
			ctrl,
			selectedProviderId: 'p1',
			selectedModelId: 'm1',
			runAbortableOperation: <T>(op: (signal: AbortSignal) => Promise<T>) =>
				runAbortableOperation(op) as Promise<T>,
		});
		await wrapped.actions.compressContext();
		expect(runAbortableOperation).toHaveBeenCalledTimes(1);
		expect(compress).toHaveBeenCalledWith('p1', 'm1', abortController.signal);

		// 래퍼 미제공 + 나머지 상태 분기
		const direct = createHarness({ ctrl });
		compress
			.mockResolvedValueOnce({ status: 'too-short' })
			.mockResolvedValueOnce({ status: 'cancelled' })
			.mockResolvedValueOnce({ status: 'error', modelLabel: 'GPT-4o', reason: 'timeout' })
			.mockResolvedValueOnce({ status: 'error' });

		await direct.actions.compressContext();
		await direct.actions.compressContext();
		await direct.actions.compressContext();
		await direct.actions.compressContext();
		expect(compress).toHaveBeenCalledTimes(5);
	});

	it('handleOpenFile은 TFile 존재 시 안전하게 열고 없으면 무시한다', async () => {
		const file = Object.assign(new TFile(), { path: 'Notes/a.md', basename: 'a', extension: 'md' });
		const h = createHarness({ fileMap: { 'Notes/a.md': file } });

		h.actions.handleOpenFile('Notes/a.md');
		await Promise.resolve();
		expect(resolveSafeLeafTarget).toHaveBeenCalledWith(h.plugin.app.workspace, false);
		expect(h.getLeaf).toHaveBeenCalledWith('tab');
		expect(h.openFile).toHaveBeenCalledWith(file);
		expect(revealLeafOnMobile).toHaveBeenCalledWith(h.plugin.app.workspace, h.leaf);

		h.actions.handleOpenFile('Notes/missing.md');
		expect(h.getLeaf).toHaveBeenCalledTimes(1);
	});

	it('handleToggleFavorite는 즐겨찾기 모델을 추가/제거하고 settingsManager로 저장한다', async () => {
		const h = createHarness();
		await h.actions.handleToggleFavorite('prov-openai', 'gpt-4o');
		expect(h.plugin.settings.connections.favoriteModels).toEqual([
			{ providerId: 'prov-openai', modelId: 'gpt-4o' },
		]);
		expect(h.saveSettingsManager).toHaveBeenCalledTimes(1);

		await h.actions.handleToggleFavorite('prov-openai', 'gpt-4o');
		expect(h.plugin.settings.connections.favoriteModels).toEqual([]);
		expect(h.saveSettingsManager).toHaveBeenCalledTimes(2);
	});
});

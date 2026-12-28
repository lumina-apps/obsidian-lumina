/** @vitest-environment jsdom */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
	getStatusColor,
	readPopupState,
	toggleAgent,
	toggleAgentSkills,
	toggleLocalServer,
	toggleServer,
} from './mcpPopupLogic';
import type LuminaPlugin from '../../../main';
import type { McpServerConfig } from '../../../shared/types/settings.types';
import { syncSettingsStore } from '../../../core/store/settingsStore';

vi.mock('../../../core/store/settingsStore', () => ({
	syncSettingsStore: vi.fn(),
}));

/** 테스트용 MCP 서버 설정 생성 */
function makeServer(overrides: Partial<McpServerConfig> = {}): McpServerConfig {
	return {
		id: 'srv-1',
		name: 'Test Server',
		transport: 'streamable-http',
		url: 'http://localhost:3001/mcp',
		enabled: false,
		status: 'disconnected',
		...overrides,
	};
}

/** 테스트용 mock LuminaPlugin 생성 */
function createMockPlugin(options?: {
	withMcpManager?: boolean;
	servers?: McpServerConfig[];
	serverEnabled?: boolean;
	serverAuthToken?: string;
	agentEnabled?: boolean;
	skills?: { enabled: boolean; paths: string[]; disabledSkills: string[] } | undefined;
}) {
	const syncServers = vi.fn().mockResolvedValue(undefined);
	const saveSettings = vi.fn().mockResolvedValue(undefined);
	const refresh = vi.fn().mockResolvedValue(undefined);
	const destroy = vi.fn();
	const ensureSkillManager = vi.fn().mockResolvedValue({ refresh });
	const syncSkillExcludedPathsToRag = vi.fn();

	const plugin = {
		settings: {
			mcp: {
				serverEnabled: options?.serverEnabled ?? false,
				serverPort: 3456,
				serverAuthToken: options?.serverAuthToken ?? '',
				servers: options?.servers ?? [makeServer()],
			},
			chat: {
				agentEnabled: options?.agentEnabled ?? false,
			},
			skills: options?.skills,
		},
		mcpManager: options?.withMcpManager === false ? null : { syncServers },
		skillManager: { destroy },
		saveSettings,
		ensureSkillManager,
		syncSkillExcludedPathsToRag,
	} as unknown as LuminaPlugin;

	return {
		plugin,
		syncServers,
		saveSettings,
		refresh,
		destroy,
		ensureSkillManager,
		syncSkillExcludedPathsToRag,
	};
}

describe('mcpPopupLogic', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it('getStatusColor는 상태별 CSS 변수를 반환한다', () => {
		expect(getStatusColor('connected')).toBe('var(--text-success)');
		expect(getStatusColor('connecting')).toBe('var(--text-warning)');
		expect(getStatusColor('error')).toBe('var(--text-error)');
		expect(getStatusColor('disconnected')).toBe('var(--text-muted)');
	});

	it('readPopupState는 최신 MCP/Agent/Skills 설정을 읽고 skills 미정의 시 false로 처리한다', () => {
		const { plugin: withoutSkills } = createMockPlugin({
			serverEnabled: true,
			agentEnabled: true,
			skills: undefined,
		});
		expect(readPopupState(withoutSkills)).toEqual({
			serverEnabled: true,
			serverPort: 3456,
			agentEnabled: true,
			skillsEnabled: false,
		});

		const { plugin: withSkills } = createMockPlugin({
			skills: { enabled: true, paths: [], disabledSkills: [] },
		});
		expect(readPopupState(withSkills).skillsEnabled).toBe(true);
	});

	it('toggleServer는 mcpManager 미초기화 또는 없는 서버 ID일 때 변경 없이 반환한다', async () => {
		const { plugin: noMgr, saveSettings } = createMockPlugin({ withMcpManager: false });
		const resNoMgr = await toggleServer(noMgr, 'srv-1');
		expect(resNoMgr[0].enabled).toBe(false);
		expect(saveSettings).not.toHaveBeenCalled();

		const { plugin: missing, syncServers, saveSettings: saveMissing } = createMockPlugin();
		const resMissing = await toggleServer(missing, 'unknown');
		expect(resMissing[0].enabled).toBe(false);
		expect(syncServers).not.toHaveBeenCalled();
		expect(saveMissing).not.toHaveBeenCalled();
	});

	it('toggleServer는 정상 토글 시 새 객체 참조 배열을 반환하고 실패 시 enabled를 롤백한다', async () => {
		const original = makeServer({ enabled: false });
		const { plugin, syncServers, saveSettings } = createMockPlugin({ servers: [original] });

		const next = await toggleServer(plugin, 'srv-1');
		expect(next[0].enabled).toBe(true);
		expect(next[0]).not.toBe(original);
		expect(syncServers).toHaveBeenCalledTimes(1);
		expect(saveSettings).toHaveBeenCalledTimes(1);

		syncServers.mockRejectedValueOnce(new Error('connect failed'));
		const rolledBack = await toggleServer(plugin, 'srv-1');
		expect(rolledBack[0].enabled).toBe(true);
		expect(plugin.settings.mcp.servers[0].enabled).toBe(true);
		expect(saveSettings).toHaveBeenCalledTimes(2);
	});

	it('toggleLocalServer는 mcpManager 미초기화 시 조기 반환하고 활성화 시 토큰을 자동 생성한다', async () => {
		const { plugin: noMgr, saveSettings: saveNoMgr } = createMockPlugin({ withMcpManager: false });
		const resNoMgr = await toggleLocalServer(noMgr);
		expect(resNoMgr.state.serverEnabled).toBe(false);
		expect(saveNoMgr).not.toHaveBeenCalled();

		const { plugin, syncServers, saveSettings } = createMockPlugin({
			serverEnabled: false,
			serverAuthToken: '',
		});
		const enabledRes = await toggleLocalServer(plugin);
		expect(enabledRes.state.serverEnabled).toBe(true);
		expect(plugin.settings.mcp.serverAuthToken.length).toBeGreaterThan(0);
		expect(syncServers).toHaveBeenCalledTimes(1);
		expect(saveSettings).toHaveBeenCalledTimes(1);

		// 이미 토큰이 있으면 유지
		const existingToken = plugin.settings.mcp.serverAuthToken;
		await toggleLocalServer(plugin); // off
		await toggleLocalServer(plugin); // on
		expect(plugin.settings.mcp.serverAuthToken).toBe(existingToken);

		// syncServers 실패 시 serverEnabled 롤백
		syncServers.mockRejectedValueOnce(new Error('port busy'));
		const failedRes = await toggleLocalServer(plugin);
		expect(failedRes.state.serverEnabled).toBe(true);
	});

	it('toggleAgent는 agentEnabled를 반전하고 저장한다', async () => {
		const { plugin, saveSettings } = createMockPlugin({ agentEnabled: false });

		const res1 = await toggleAgent(plugin);
		expect(res1.agentEnabled).toBe(true);
		expect(saveSettings).toHaveBeenCalledTimes(1);

		const res2 = await toggleAgent(plugin);
		expect(res2.agentEnabled).toBe(false);
		expect(saveSettings).toHaveBeenCalledTimes(2);
	});

	it('toggleAgentSkills는 활성화 시 매니저를 갱신하고 비활성화 시 destroy 후 RAG 제외 경로를 동기화한다', async () => {
		const {
			plugin,
			saveSettings,
			ensureSkillManager,
			refresh,
			destroy,
			syncSkillExcludedPathsToRag,
		} = createMockPlugin({
			skills: { enabled: false, paths: ['Lumina/Skills'], disabledSkills: [] },
		});

		const enabledState = await toggleAgentSkills(plugin);
		await Promise.resolve();
		expect(enabledState.skillsEnabled).toBe(true);
		expect(saveSettings).toHaveBeenCalledTimes(1);
		expect(syncSettingsStore).toHaveBeenCalledWith(plugin.settings);
		expect(ensureSkillManager).toHaveBeenCalledTimes(1);
		expect(refresh).toHaveBeenCalledTimes(1);
		expect(syncSkillExcludedPathsToRag).toHaveBeenCalledTimes(1);

		const disabledState = await toggleAgentSkills(plugin);
		expect(disabledState.skillsEnabled).toBe(false);
		expect(destroy).toHaveBeenCalledTimes(1);
		expect(plugin.skillManager).toBeNull();
		expect(syncSkillExcludedPathsToRag).toHaveBeenCalledTimes(2);
	});
});

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { LocalServerLifecycle } from './localServerLifecycle';
import { debugLogger } from '../../shared/debugLogger';
import { DEFAULT_SETTINGS } from '../settings/defaultSettings';
import type LuminaPlugin from '../../main';
import type { McpSettings } from '../../shared/types/settings.types';

const mockStart = vi.fn<() => Promise<void>>();
const mockStop = vi.fn<() => Promise<void>>();
const mockServerInstances: Array<{
	plugin: LuminaPlugin;
	port: number;
	authToken: string;
	start: typeof mockStart;
	stop: typeof mockStop;
}> = [];

vi.mock('./server/luminaMcpServer', () => ({
	LuminaMcpServer: vi.fn().mockImplementation(function (
		this: {
			plugin: LuminaPlugin;
			port: number;
			authToken: string;
			start: typeof mockStart;
			stop: typeof mockStop;
		},
		plugin: LuminaPlugin,
		port: number,
		authToken: string,
	) {
		this.plugin = plugin;
		this.port = port;
		this.authToken = authToken;
		this.start = mockStart;
		this.stop = mockStop;
		mockServerInstances.push(this);
	}),
}));

const mockSync = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
const mockCleanup = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);

vi.mock('./cliMcpSync', () => ({
	CliMcpSync: vi.fn().mockImplementation(function (this: { sync: typeof mockSync; cleanup: typeof mockCleanup }) {
		this.sync = mockSync;
		this.cleanup = mockCleanup;
	}),
}));

/** 테스트용 기본 MCP 설정 생성 헬퍼 */
function createMcpSettings(overrides: Partial<McpSettings> = {}): McpSettings {
	return {
		...DEFAULT_SETTINGS.mcp,
		serverEnabled: true,
		serverPort: 27182,
		serverAuthToken: 'initial-token',
		syncCliMcp: true,
		...overrides,
	};
}

/** 테스트용 모의 LuminaPlugin 생성 헬퍼 */
function createMockPlugin(mcpOverrides: Partial<McpSettings> = {}): {
	plugin: LuminaPlugin;
	saveSettings: ReturnType<typeof vi.fn>;
	refreshSettingTab: ReturnType<typeof vi.fn>;
} {
	const saveSettings = vi.fn().mockResolvedValue(undefined);
	const refreshSettingTab = vi.fn();
	const plugin = {
		app: { vault: { adapter: {} } },
		settings: {
			mcp: createMcpSettings(mcpOverrides),
		},
		saveSettings,
		refreshSettingTab,
	} as unknown as LuminaPlugin;

	return { plugin, saveSettings, refreshSettingTab };
}

describe('LocalServerLifecycle', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockServerInstances.length = 0;
		mockStart.mockResolvedValue(undefined);
		mockStop.mockResolvedValue(undefined);
	});

	it('serverEnabled가 false이고 실행 중인 서버가 있으면 중지 및 CLI 설정을 정리한다', async () => {
		const { plugin } = createMockPlugin({ serverEnabled: true });
		const lifecycle = new LocalServerLifecycle(plugin);

		await lifecycle.syncServer();
		expect(lifecycle.server).not.toBeNull();

		plugin.settings.mcp.serverEnabled = false;
		await lifecycle.syncServer();

		expect(mockStop).toHaveBeenCalledTimes(1);
		expect(lifecycle.server).toBeNull();
		expect(mockCleanup).toHaveBeenCalledTimes(1);
	});

	it('serverAuthToken이 비어 있으면 UUID를 생성해 저장한 뒤 서버를 시작한다', async () => {
		const uuidSpy = vi
			.spyOn(globalThis.crypto, 'randomUUID')
			.mockReturnValue('11111111-2222-4333-8444-555555555555');
		const { plugin, saveSettings } = createMockPlugin({
			serverEnabled: true,
			serverAuthToken: '',
			syncCliMcp: true,
		});
		const lifecycle = new LocalServerLifecycle(plugin);

		try {
			await lifecycle.syncServer();
			expect(plugin.settings.mcp.serverAuthToken).toBe('11111111-2222-4333-8444-555555555555');
			expect(saveSettings).toHaveBeenCalledTimes(1);
			expect(mockStart).toHaveBeenCalledTimes(1);
			expect(mockSync).toHaveBeenCalledWith({
				port: 27182,
				authToken: '11111111-2222-4333-8444-555555555555',
			});
		} finally {
			uuidSpy.mockRestore();
		}
	});

	it('동일한 포트·토큰으로 이미 실행 중이면 재시작하지 않고 syncCliMcp에 따라 sync 또는 cleanup만 수행한다', async () => {
		const { plugin } = createMockPlugin({ serverEnabled: true, syncCliMcp: true });
		const lifecycle = new LocalServerLifecycle(plugin);

		await lifecycle.syncServer();
		expect(mockStart).toHaveBeenCalledTimes(1);
		mockSync.mockClear();
		mockCleanup.mockClear();

		await lifecycle.syncServer();
		expect(mockStart).toHaveBeenCalledTimes(1);
		expect(mockStop).not.toHaveBeenCalled();
		expect(mockSync).toHaveBeenCalledTimes(1);

		plugin.settings.mcp.syncCliMcp = false;
		await lifecycle.syncServer();
		expect(mockCleanup).toHaveBeenCalledTimes(1);
	});

	it('포트 또는 인증 토큰이 변경되면 기존 서버를 중지하고 새 설정으로 재시작한다', async () => {
		const { plugin } = createMockPlugin({ serverEnabled: true, serverPort: 27182 });
		const lifecycle = new LocalServerLifecycle(plugin);

		await lifecycle.syncServer();
		expect(mockServerInstances).toHaveLength(1);

		plugin.settings.mcp.serverPort = 27190;
		await lifecycle.syncServer();
		expect(mockStop).toHaveBeenCalledTimes(1);
		expect(mockServerInstances).toHaveLength(2);
		expect(mockServerInstances[1].port).toBe(27190);

		plugin.settings.mcp.serverAuthToken = 'rotated-token';
		await lifecycle.syncServer();
		expect(mockStop).toHaveBeenCalledTimes(2);
		expect(mockServerInstances).toHaveLength(3);
		expect(mockServerInstances[2].authToken).toBe('rotated-token');
	});

	it('바인딩된 실제 포트가 설정 포트와 다르면 설정 포트를 갱신하고 저장한다', async () => {
		mockStart.mockImplementationOnce(async () => {
			const latest = mockServerInstances[mockServerInstances.length - 1];
			latest.port = 39999;
		});
		const { plugin, saveSettings } = createMockPlugin({
			serverEnabled: true,
			serverPort: 27182,
			syncCliMcp: false,
		});
		const lifecycle = new LocalServerLifecycle(plugin);

		await lifecycle.syncServer();

		expect(plugin.settings.mcp.serverPort).toBe(39999);
		expect(saveSettings).toHaveBeenCalledTimes(1);
		expect(mockCleanup).toHaveBeenCalledTimes(1);
	});

	it('서버 시작 실패 시 serverEnabled를 false로 되돌리고 설정 저장 및 탭 갱신을 호출한다', async () => {
		mockStart.mockRejectedValueOnce(new Error('EADDRINUSE'));
		const { plugin, saveSettings, refreshSettingTab } = createMockPlugin({
			serverEnabled: true,
			serverPort: 27182,
		});
		const lifecycle = new LocalServerLifecycle(plugin);

		await lifecycle.syncServer();

		expect(lifecycle.server).toBeNull();
		expect(plugin.settings.mcp.serverEnabled).toBe(false);
		expect(saveSettings).toHaveBeenCalledTimes(1);
		expect(refreshSettingTab).toHaveBeenCalledTimes(1);
	});

	it('stopServer 중 오류가 발생해도 debugLogger에 기록하고 서버 참조를 비운다', async () => {
		mockStop.mockRejectedValueOnce(new Error('close failure'));
		const logErrorSpy = vi.spyOn(debugLogger, 'logError').mockImplementation(() => {});
		const { plugin } = createMockPlugin({ serverEnabled: true });
		const lifecycle = new LocalServerLifecycle(plugin);

		try {
			await lifecycle.syncServer();
			await lifecycle.stopServer();

			expect(logErrorSpy).toHaveBeenCalledWith('mcp', expect.any(Error));
			expect(lifecycle.server).toBeNull();
			expect(mockCleanup).toHaveBeenCalledTimes(1);
		} finally {
			logErrorSpy.mockRestore();
		}
	});

	it('teardownServer는 서버를 비활성화하고 중지한 뒤 설정을 저장하고 탭을 새로고침한다', async () => {
		const { plugin, saveSettings, refreshSettingTab } = createMockPlugin({ serverEnabled: true });
		const lifecycle = new LocalServerLifecycle(plugin);

		await lifecycle.syncServer();
		await lifecycle.teardownServer();

		expect(plugin.settings.mcp.serverEnabled).toBe(false);
		expect(lifecycle.server).toBeNull();
		expect(saveSettings).toHaveBeenCalledTimes(1);
		expect(refreshSettingTab).toHaveBeenCalledTimes(1);
	});
});

import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as obsidian from 'obsidian';
import { t } from '../../shared/locales/helpers';
import { SettingsManager, buildSecretStorageKey } from './settingsManager';
import { DEFAULT_SETTINGS } from './defaultSettings';
import type LuminaPlugin from '../../main';
import type { LuminaSettings } from './settings.types';
import type { LLMProviderConfig } from '../../shared/types/settings.types';

describe('SettingsManager', () => {
	let mockPlugin: LuminaPlugin;
	let mockSecretStore: Map<string, string>;
	let mockSecretStorage: {
		getSecret: ReturnType<typeof vi.fn>;
		setSecret: ReturnType<typeof vi.fn>;
		listSecrets: ReturnType<typeof vi.fn>;
	};
	let savedDataPayload: LuminaSettings | null = null;

	beforeEach(() => {
		mockSecretStore = new Map<string, string>();
		savedDataPayload = null;

		mockSecretStorage = {
			getSecret: vi.fn((key: string) => mockSecretStore.get(key) ?? null),
			setSecret: vi.fn((key: string, val: string) => {
				mockSecretStore.set(key, val);
			}),
			listSecrets: vi.fn(() => Array.from(mockSecretStore.keys())),
		};

		const defaultCopy = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as LuminaSettings;

		mockPlugin = {
			settings: defaultCopy,
			isFirstRun: false,
			app: {
				secretStorage: mockSecretStorage,
			},
			loadData: vi.fn().mockResolvedValue(null),
			saveData: vi.fn().mockImplementation((data: LuminaSettings) => {
				savedDataPayload = data;
				return Promise.resolve();
			}),
		} as unknown as LuminaPlugin;
	});

	describe('loadSettings', () => {
		it('저장된 데이터가 없으면 isFirstRun=true가 되고 언어를 자동 감지하여 저장한다', async () => {
			mockPlugin.loadData = vi.fn().mockResolvedValue(null);
			const manager = new SettingsManager(mockPlugin);

			await manager.loadSettings();

			expect(mockPlugin.isFirstRun).toBe(true);
			expect(mockPlugin.saveData).toHaveBeenCalled();
			expect(mockPlugin.settings.connections.language).toBeDefined();
		});

		it('저장된 데이터가 있으면 DEFAULT_SETTINGS와 깊은 병합(deepMerge)된다', async () => {
			mockPlugin.loadData = vi.fn().mockResolvedValue({
				connections: {
					language: 'ko',
				},
				mcp: {
					serverPort: 9999,
				},
			});
			const manager = new SettingsManager(mockPlugin);

			await manager.loadSettings();

			expect(mockPlugin.isFirstRun).toBe(false);
			expect(mockPlugin.settings.connections.language).toBe('ko');
			expect(mockPlugin.settings.mcp.serverPort).toBe(9999);
			// 병합되지 않은 기본값들은 그대로 보존
			expect(mockPlugin.settings.rag.topK).toBe(DEFAULT_SETTINGS.rag.topK);
		});

		it('loadSettings 이후 plugin.settings를 변경해도 DEFAULT_SETTINGS 원본이 오염되지 않아 재초기화 시 기본값으로 복원된다', async () => {
			mockPlugin.loadData = vi.fn().mockResolvedValue({});
			const manager = new SettingsManager(mockPlugin);

			await manager.loadSettings();

			// 런타임에서 중첩 객체 및 배열 변경
			mockPlugin.settings.connections.providers.push({
				id: 'p-mutated',
				type: 'openai',
				credential: 'sk-test',
				availableModels: ['gpt-4o'],
				isVerified: true,
			});
			mockPlugin.settings.chat.temperature = 1.9;
			mockPlugin.settings.canvas.depth = 5;
			mockPlugin.settings.projects.list.push({
				id: 'custom-proj',
				name: 'Custom',
				ragIncludedPaths: ['docs'],
				ragExcludedPaths: [],
				historySubfolder: 'custom',
				defaultProviderId: '',
				defaultModelId: '',
				systemPromptId: '',
				createdAt: 123,
			});

			// DEFAULT_SETTINGS 원본은 변형되지 않아야 함
			expect(DEFAULT_SETTINGS.connections.providers).toEqual([]);
			expect(DEFAULT_SETTINGS.chat.temperature).toBe(0.7);
			expect(DEFAULT_SETTINGS.canvas.depth).toBe(1);
			expect(DEFAULT_SETTINGS.projects.list).toHaveLength(1);

			// 빈 데이터({})로 다시 loadSettings 호출 시 초기 상태로 완전히 복원되어야 함
			await manager.loadSettings();
			expect(mockPlugin.settings.connections.providers).toEqual([]);
			expect(mockPlugin.settings.chat.temperature).toBe(0.7);
			expect(mockPlugin.settings.canvas.depth).toBe(1);
			expect(mockPlugin.settings.projects.list).toHaveLength(1);
			expect(mockPlugin.settings.projects.list[0].id).toBe('default');
		});

		it('__proto__, constructor, prototype 키가 포함된 data.json 병합 시 프로토타입 오염이 발생하지 않는다', async () => {
			const maliciousPayload = JSON.parse(
				'{"__proto__":{"polluted":true},"constructor":{"prototype":{"polluted":true}},"prototype":{"polluted":true},"connections":{"language":"ko"}}',
			) as Partial<LuminaSettings>;
			mockPlugin.loadData = vi.fn().mockResolvedValue(maliciousPayload);
			const manager = new SettingsManager(mockPlugin);

			await manager.loadSettings();

			expect(({} as Record<string, unknown>).polluted).toBeUndefined();
			expect(Object.prototype.hasOwnProperty.call(mockPlugin.settings, 'prototype')).toBe(false);
			expect(Object.prototype.hasOwnProperty.call(mockPlugin.settings, '__proto__')).toBe(false);
			expect(mockPlugin.settings.connections.language).toBe('ko');
		});
	});

	describe('saveSettings - SecretStorage 분리 및 평문 누출 방지', () => {
		it('secretStorage가 활성화되어 있으면 API 키와 자격 증명을 secretStorage에 저장하고 디스크 저장 객체에서는 제거한다', async () => {
			const manager = new SettingsManager(mockPlugin);

			// 테스트용 프로바이더 및 시크릿 설정
			const testProvider: LLMProviderConfig = {
				id: 'prov-openai-1',
				type: 'openai',
				credential: 'sk-secret-openai-api-key',
				availableModels: ['gpt-4o'],
				isVerified: true,
			};
			mockPlugin.settings.connections.providers = [testProvider];

			mockPlugin.settings.webSearch.providers = [
				{
					type: 'google',
					apiKey: 'google-api-key-1234',
					googleSearchEngineId: 'cx-engine-id-5678',
				},
			];

			mockPlugin.settings.mcp.serverAuthToken = 'mcp-secret-token-777';
			mockPlugin.settings.mcp.servers = [
				{
					id: 'remote-mcp-1',
					name: 'Remote Server',
					transport: 'sse',
					url: 'http://localhost:3000',
					authToken: 'remote-auth-secret-999',
					enabled: true,
					status: 'connected',
				},
			];

			await manager.saveSettings();

			// 1. SecretStorage에 올바른 키로 시크릿이 저장되었는지 검증
			expect(mockSecretStorage.setSecret).toHaveBeenCalledWith(
				'lumina-provider-prov-openai-1',
				'sk-secret-openai-api-key',
			);
			expect(mockSecretStorage.setSecret).toHaveBeenCalledWith(
				'lumina-websearch-apikey-google',
				'google-api-key-1234',
			);
			expect(mockSecretStorage.setSecret).toHaveBeenCalledWith(
				'lumina-websearch-cx-google',
				'cx-engine-id-5678',
			);
			expect(mockSecretStorage.setSecret).toHaveBeenCalledWith(
				'lumina-mcp-server-auth',
				'mcp-secret-token-777',
			);
			expect(mockSecretStorage.setSecret).toHaveBeenCalledWith(
				'lumina-mcp-client-remote-mcp-1',
				'remote-auth-secret-999',
			);

			// 2. 디스크에 저장되는 파일(saveData 페이로드)에는 민감 정보가 빈 문자열('')로 비워졌는지 엄격 검증
			expect(savedDataPayload).not.toBeNull();
			expect(savedDataPayload?.connections.providers[0].credential).toBe('');
			expect(savedDataPayload?.webSearch.providers[0].apiKey).toBe('');
			expect(savedDataPayload?.webSearch.providers[0].googleSearchEngineId).toBe('');
			expect(savedDataPayload?.mcp.serverAuthToken).toBe('');
			expect(savedDataPayload?.mcp.servers[0].authToken).toBe('');

			// 3. 하지만 런타임 메모리(plugin.settings)에는 원본 자격 증명이 유지되어야 함
			expect(mockPlugin.settings.connections.providers[0].credential).toBe('sk-secret-openai-api-key');
			expect(mockPlugin.settings.webSearch.providers[0].apiKey).toBe('google-api-key-1234');
		});

		it('secretStorage가 없는 환경에서는 fallback으로 디스크 저장 페이로드에 자격 증명을 보존한다', async () => {
			(mockPlugin.app as { secretStorage: unknown }).secretStorage = undefined;
			const manager = new SettingsManager(mockPlugin);

			mockPlugin.settings.connections.providers = [
				{
					id: 'prov-1',
					type: 'anthropic',
					credential: 'sk-ant-test',
					availableModels: [],
					isVerified: true,
				},
			];

			await manager.saveSettings();

			expect(savedDataPayload?.connections.providers[0].credential).toBe('sk-ant-test');
		});
	});

	describe('loadSecrets - SecretStorage에서 자격 증명 복원', () => {
		it('SecretStorage에 저장된 자격 증명을 읽어 plugin.settings에 올바르게 복원한다', async () => {
			mockSecretStore.set('lumina-provider-p1', 'sk-restored-provider-key');
			mockSecretStore.set('lumina-websearch-apikey-google', 'restored-google-key');
			mockSecretStore.set('lumina-websearch-cx-google', 'restored-cx-id');
			mockSecretStore.set('lumina-mcp-server-auth', 'restored-mcp-server-token');
			mockSecretStore.set('lumina-mcp-client-s1', 'restored-mcp-client-token');

			mockPlugin.settings.connections.providers = [
				{ id: 'p1', type: 'openai', credential: '', availableModels: [], isVerified: true },
			];
			mockPlugin.settings.webSearch.providers = [
				{ type: 'google', apiKey: '', googleSearchEngineId: '' },
			];
			mockPlugin.settings.mcp.serverAuthToken = '';
			mockPlugin.settings.mcp.servers = [
				{ id: 's1', name: 'Server 1', transport: 'sse', url: 'http://localhost', authToken: '', enabled: true, status: 'connected' },
			];

			const manager = new SettingsManager(mockPlugin);
			await manager.loadSecrets();

			expect(mockPlugin.settings.connections.providers[0].credential).toBe('sk-restored-provider-key');
			expect(mockPlugin.settings.webSearch.providers[0].apiKey).toBe('restored-google-key');
			expect(mockPlugin.settings.webSearch.providers[0].googleSearchEngineId).toBe('restored-cx-id');
			expect(mockPlugin.settings.mcp.serverAuthToken).toBe('restored-mcp-server-token');
			expect(mockPlugin.settings.mcp.servers[0].authToken).toBe('restored-mcp-client-token');
		});

		it('secretStorage 호출 중 예외가 발생하더라도 크래시 없이 건너뛴다', async () => {
			mockSecretStorage.getSecret.mockImplementation(() => {
				throw new Error('Keyring locked');
			});

			mockPlugin.settings.connections.providers = [
				{ id: 'p1', type: 'openai', credential: '', availableModels: [], isVerified: true },
			];

			const manager = new SettingsManager(mockPlugin);
			await expect(manager.loadSecrets()).resolves.not.toThrow();
		});
	});

	describe('clearAllSecrets - 전체 초기화 시 SecretStorage 일괄 제거', () => {
		it('등록된 프로바이더, 웹 검색, 내장/외부 MCP 시크릿을 모두 빈 문자열로 초기화한다', () => {
			mockSecretStore.set('lumina-provider-p1', 'sk-provider-1');
			mockSecretStore.set('lumina-provider-orphan', 'sk-orphan');
			mockSecretStore.set('lumina-websearch-apikey-tavily', 'tvly-key');
			mockSecretStore.set('lumina-websearch-apikey-google', 'g-key');
			mockSecretStore.set('lumina-websearch-cx-google', 'g-cx');
			mockSecretStore.set('lumina-mcp-server-auth', 'server-token');
			mockSecretStore.set('lumina-mcp-client-s1', 'client-token');
			mockSecretStore.set('lumina-pro-license-key', 'LUMI-KEEP-PRO-KEY');
			mockSecretStore.set('other-plugin-secret', 'keep-me');

			mockPlugin.settings.connections.providers = [
				{ id: 'p1', type: 'openai', credential: 'sk-provider-1', availableModels: [], isVerified: true },
			];
			mockPlugin.settings.mcp.servers = [
				{ id: 's1', name: 'S1', transport: 'sse', url: 'http://localhost', authToken: 'client-token', enabled: true, status: 'connected' },
			];

			const manager = new SettingsManager(mockPlugin);
			manager.clearAllSecrets();

			expect(mockSecretStore.get('lumina-provider-p1')).toBe('');
			expect(mockSecretStore.get('lumina-provider-orphan')).toBe('');
			expect(mockSecretStore.get('lumina-websearch-apikey-tavily')).toBe('');
			expect(mockSecretStore.get('lumina-websearch-apikey-google')).toBe('');
			expect(mockSecretStore.get('lumina-websearch-cx-google')).toBe('');
			expect(mockSecretStore.get('lumina-mcp-server-auth')).toBe('');
			expect(mockSecretStore.get('lumina-mcp-client-s1')).toBe('');
			// Pro 라이선스 키와 타 플러그인 시크릿은 Factory Reset 시에도 보존됨
			expect(mockSecretStore.get('lumina-pro-license-key')).toBe('LUMI-KEEP-PRO-KEY');
			expect(mockSecretStore.get('other-plugin-secret')).toBe('keep-me');
		});
	});

	describe('saveSettings - 직렬화 큐 및 SecretStorage 평문 폴백 안내', () => {
		it('동시 saveSettings() 호출 시 순차 실행되어 최신 설정이 구버전 스냅샷에 덮어씌워지지 않는다', async () => {
			const callOrder: string[] = [];
			let resolveFirstSave!: () => void;
			const firstSaveGate = new Promise<void>((resolve) => {
				resolveFirstSave = resolve;
			});

			let saveCount = 0;
			const savedSnapshots: LuminaSettings[] = [];
			mockPlugin.saveData = vi.fn().mockImplementation(async (data: LuminaSettings) => {
				saveCount++;
				const idx = saveCount;
				callOrder.push(`start-${idx}`);
				if (idx === 1) {
					await firstSaveGate;
				}
				savedSnapshots.push(data);
				callOrder.push(`end-${idx}`);
			});

			const manager = new SettingsManager(mockPlugin);
			mockPlugin.settings.chat.temperature = 0.3;
			const p1 = manager.saveSettings();

			// 첫 저장이 완료되기 전에 설정을 변경하고 두 번째 저장 요청
			mockPlugin.settings.chat.temperature = 1.2;
			const p2 = manager.saveSettings();

			await Promise.resolve();
			// 큐 직렬화로 인해 첫 저장이 끝나기 전에는 두 번째 saveData가 시작되지 않아야 함
			expect(callOrder).toEqual(['start-1']);

			resolveFirstSave();
			await Promise.all([p1, p2]);

			expect(callOrder).toEqual(['start-1', 'end-1', 'start-2', 'end-2']);
			expect(savedSnapshots).toHaveLength(2);
			expect(savedSnapshots[1].chat.temperature).toBe(1.2);
		});

		it('앞선 saveSettings()가 실패하더라도 후속 저장 큐는 중단되지 않고 정상 실행된다', async () => {
			let attempt = 0;
			mockPlugin.saveData = vi.fn().mockImplementation(async (data: LuminaSettings) => {
				attempt++;
				if (attempt === 1) {
					throw new Error('disk write failed');
				}
				savedDataPayload = data;
			});

			const manager = new SettingsManager(mockPlugin);
			mockPlugin.settings.chat.temperature = 0.5;
			const first = manager.saveSettings();

			mockPlugin.settings.chat.temperature = 0.9;
			const second = manager.saveSettings();

			await expect(first).rejects.toThrow('disk write failed');
			await expect(second).resolves.toBeUndefined();
			expect(savedDataPayload?.chat.temperature).toBe(0.9);
		});

		it('secretStorage 미지원 환경에서 비어 있지 않은 시크릿 저장 시 세션당 1회만 안내 Notice를 띄운다', async () => {
			(mockPlugin.app as { secretStorage: unknown }).secretStorage = undefined;
			const notices: string[] = [];
			const noticeSpy = vi.spyOn(obsidian, 'Notice').mockImplementation(function (this: unknown, msg?: string | DocumentFragment) {
				notices.push(typeof msg === 'string' ? msg : '');
				return {} as obsidian.Notice;
			});

			try {
				const manager = new SettingsManager(mockPlugin);

				// 1) 시크릿이 비어 있으면 안내 Notice가 뜨지 않음
				await manager.saveSettings();
				expect(notices).toHaveLength(0);

				// 2) 실제 시크릿이 평문 폴백되면 미지원 안내 Notice 1회 표시
				mockPlugin.settings.connections.providers = [
					{ id: 'prov-1', type: 'openai', credential: 'sk-plain-1', availableModels: [], isVerified: true },
				];
				await manager.saveSettings();
				expect(notices).toEqual([t('uiMessages.secretStorageUnsupportedFallback')]);

				// 3) 같은 세션 내 재저장 시 중복 Notice 미표시
				await manager.saveSettings();
				expect(notices).toHaveLength(1);
			} finally {
				noticeSpy.mockRestore();
			}
		});

		it('secretStorage.setSecret 예외 발생 시 오류 원인 안내 Notice를 세션당 1회만 띄운다', async () => {
			mockSecretStorage.setSecret.mockImplementation(() => {
				throw new Error('Keyring locked');
			});
			const notices: string[] = [];
			const noticeSpy = vi.spyOn(obsidian, 'Notice').mockImplementation(function (this: unknown, msg?: string | DocumentFragment) {
				notices.push(typeof msg === 'string' ? msg : '');
				return {} as obsidian.Notice;
			});

			try {
				const manager = new SettingsManager(mockPlugin);
				mockPlugin.settings.mcp.serverAuthToken = 'mcp-secret-token';

				await manager.saveSettings();
				await manager.saveSettings();

				expect(notices).toEqual([t('uiMessages.secretStorageErrorFallback')]);
			} finally {
				noticeSpy.mockRestore();
			}
		});
	});

	describe('buildSecretStorageKey 및 비규격 ID 정규화', () => {
		it('이미 규격에 맞는 소문자 영숫자·하이픈 ID는 하위 호환을 위해 원본 그대로 조합한다', () => {
			expect(buildSecretStorageKey('lumina-provider', '705147bb-32e1-49f8-8f2f-84713cb4f21a')).toBe(
				'lumina-provider-705147bb-32e1-49f8-8f2f-84713cb4f21a',
			);
			expect(buildSecretStorageKey('lumina-mcp-client', 'remote-mcp-1')).toBe('lumina-mcp-client-remote-mcp-1');
		});

		it('언더스코어·대문자 등 비규격 문자가 포함된 ID를 Obsidian SecretStorage 규격에 맞게 정규화하고 충돌을 방지한다', () => {
			const keyUnderscore = buildSecretStorageKey('lumina-provider', '__e2e_mock_prov__');
			const keyUpper = buildSecretStorageKey('lumina-provider', 'My_Provider_1');
			const keyHyphen = buildSecretStorageKey('lumina-provider', 'my-provider-1');
			const keyOnlySymbols = buildSecretStorageKey('lumina-provider', '___');

			for (const key of [keyUnderscore, keyUpper, keyHyphen, keyOnlySymbols]) {
				expect(key).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
			}
			expect(keyUpper).not.toBe(keyHyphen);
			expect(buildSecretStorageKey('lumina-provider', '__e2e_mock_prov__')).toBe(keyUnderscore);
		});

		it('비규격 ID를 가진 프로바이더·MCP 서버도 엄격한 SecretStorage 규격 검사에서 예외 없이 저장·복원·초기화된다', async () => {
			const strictKeyRegex = /^[a-z0-9-]+$/;
			mockSecretStorage.setSecret.mockImplementation((key: string, val: string) => {
				if (!strictKeyRegex.test(key)) {
					throw new Error(`Invalid secret ID: ${key}`);
				}
				mockSecretStore.set(key, val);
			});
			mockSecretStorage.getSecret.mockImplementation((key: string) => {
				if (!strictKeyRegex.test(key)) {
					throw new Error(`Invalid secret ID: ${key}`);
				}
				return mockSecretStore.get(key) ?? null;
			});

			const notices: string[] = [];
			const noticeSpy = vi.spyOn(obsidian, 'Notice').mockImplementation(function (this: unknown, msg?: string | DocumentFragment) {
				notices.push(typeof msg === 'string' ? msg : '');
				return {} as obsidian.Notice;
			});

			try {
				const manager = new SettingsManager(mockPlugin);
				mockPlugin.settings.connections.providers = [
					{
						id: '__e2e_mock_prov__',
						type: 'custom',
						credential: 'sk-nonstandard-prov',
						availableModels: [],
						isVerified: true,
					},
				];
				mockPlugin.settings.mcp.servers = [
					{
						id: 'MCP_Server_01',
						name: 'Legacy Server',
						transport: 'sse',
						url: 'http://localhost:3000',
						authToken: 'tok-nonstandard-mcp',
						enabled: true,
						status: 'connected',
					},
				];

				await manager.saveSettings();

				expect(notices).toHaveLength(0);
				expect(savedDataPayload?.connections.providers[0].credential).toBe('');
				expect(savedDataPayload?.mcp.servers[0].authToken).toBe('');

				// 메모리 자격 증명을 비운 뒤 loadSecrets()로 정상 복원되는지 확인
				mockPlugin.settings.connections.providers[0].credential = '';
				mockPlugin.settings.mcp.servers[0].authToken = '';
				await manager.loadSecrets();

				expect(mockPlugin.settings.connections.providers[0].credential).toBe('sk-nonstandard-prov');
				expect(mockPlugin.settings.mcp.servers[0].authToken).toBe('tok-nonstandard-mcp');

				// clearAllSecrets()로도 정규화 키가 정상 초기화되는지 확인
				manager.clearAllSecrets();
				expect(mockSecretStore.get(buildSecretStorageKey('lumina-provider', '__e2e_mock_prov__'))).toBe('');
				expect(mockSecretStore.get(buildSecretStorageKey('lumina-mcp-client', 'MCP_Server_01'))).toBe('');
			} finally {
				noticeSpy.mockRestore();
			}
		});
	});
});

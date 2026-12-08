import { App, Notice, moment, getLanguage } from 'obsidian';
import type LuminaPlugin from '../../main';
import { DEFAULT_SETTINGS } from './defaultSettings';
import type { LuminaSettings } from './settings.types';
import type { PluginLanguage } from '../../shared/types/settings.types';
import { initSettingsStore, syncSettingsStore } from '../store/settingsStore';
import { initProjectStore, syncProjectStore } from '../store/projectStore';
import { debugLogger } from '../../shared/debugLogger';
import { t } from '../../shared/locales/helpers';

/** 외부 data.json 병합 시 프로토타입 오염을 방지하기 위한 차단 키 목록 */
const FORBIDDEN_MERGE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export class SettingsManager {
	private plugin: LuminaPlugin;
	private app: App;
	/** 동시 saveSettings() 호출의 Lost Update를 방지하기 위한 직렬 저장 큐 */
	private saveQueue: Promise<void> = Promise.resolve();
	/** SecretStorage 폴백 안내를 세션당 1회만 표시하기 위한 플래그 */
	private hasWarnedSecretFallback = false;

	constructor(plugin: LuminaPlugin) {
		this.plugin = plugin;
		this.app = plugin.app;
	}

	private deepMergeSettings<T extends object>(defaultSettings: T, savedSettings: Partial<T>): T {
		const result = JSON.parse(JSON.stringify(defaultSettings)) as Record<string, unknown>;
		const saved = savedSettings as Record<string, unknown>;

		for (const key in saved) {
			if (!Object.prototype.hasOwnProperty.call(saved, key) || FORBIDDEN_MERGE_KEYS.has(key)) {
				continue;
			}
			const savedValue = saved[key];
			if (savedValue === undefined) continue;

			if (
				savedValue !== null &&
				typeof savedValue === 'object' &&
				!Array.isArray(savedValue)
			) {
				const defaultValue = result[key];
				const defaultObj = (defaultValue !== null && typeof defaultValue === 'object' && !Array.isArray(defaultValue))
					? defaultValue
					: {};
				result[key] = this.deepMergeSettings(defaultObj, savedValue);
			} else if (Array.isArray(savedValue)) {
				result[key] = JSON.parse(JSON.stringify(savedValue)) as unknown;
			} else {
				result[key] = savedValue;
			}
		}
		return result as T;
	}

	async loadSettings(): Promise<void> {
		const saved = (await this.plugin.loadData()) as Partial<LuminaSettings> | null;
		this.plugin.isFirstRun = !saved || Object.keys(saved).length === 0;
		const safeSaved = saved ?? {};

		this.plugin.settings = this.deepMergeSettings(DEFAULT_SETTINGS, safeSaved);

		if (this.plugin.isFirstRun) {
			this.plugin.settings.connections.language = this.detectSystemLanguage();
			await this.saveSettings();
		}
		
		// Initialize the settings store immediately after loading
		initSettingsStore(this.plugin.settings);
		// Initialize the project store
		const proj = this.plugin.settings.projects;
		initProjectStore(
			proj?.list ?? DEFAULT_SETTINGS.projects.list,
			proj?.activeProjectId ?? 'default',
		);
	}

	async loadSecrets(): Promise<void> {
		if (!this.app.secretStorage) {
			return;
		}

		// SecretStorage에서 자격 증명 로드 (LLM Provider)
		for (const provider of this.plugin.settings.connections.providers) {
			try {
				const storedSecret = this.app.secretStorage.getSecret(`lumina-provider-${provider.id}`);
				if (storedSecret !== null && storedSecret !== '') {
					provider.credential = storedSecret;
				}
			} catch (e) {
				debugLogger.logWarn('settings', `Failed to get secret for provider ${provider.id}: ${e}`);
			}
		}

		// SecretStorage에서 MCP 토큰 로드 (내장 서버)
		try {
			const mcpServerSecret = this.app.secretStorage.getSecret('lumina-mcp-server-auth');
			if (mcpServerSecret !== null && mcpServerSecret !== '') {
				this.plugin.settings.mcp.serverAuthToken = mcpServerSecret;
			}
		} catch (e) {
			debugLogger.logWarn('settings', `Failed to get mcp server auth secret: ${e}`);
		}

		// SecretStorage에서 MCP 토큰 로드 (외부 서버)
		for (const server of this.plugin.settings.mcp.servers) {
			try {
				const storedSecret = this.app.secretStorage.getSecret(`lumina-mcp-client-${server.id}`);
				if (storedSecret !== null && storedSecret !== '') {
					server.authToken = storedSecret;
				}
			} catch (e) {
				debugLogger.logWarn('settings', `Failed to get mcp client secret for ${server.id}: ${e}`);
			}
		}

		for (const provider of this.plugin.settings.webSearch.providers) {
			try {
				const apiKey = this.app.secretStorage.getSecret(`lumina-websearch-apikey-${provider.type}`);
				if (apiKey !== null && apiKey !== '') {
					provider.apiKey = apiKey;
				}
				if (provider.type === 'google') {
					const cx = this.app.secretStorage.getSecret(`lumina-websearch-cx-${provider.type}`);
					if (cx !== null && cx !== '') {
						provider.googleSearchEngineId = cx;
					}
				}
			} catch (e) {
				debugLogger.logWarn('settings', `Failed to get websearch secret for ${provider.type}: ${e}`);
			}
		}
		
		// Sync the store again after secrets are loaded
		syncSettingsStore(this.plugin.settings);
	}

	/**
	 * 현재 설정을 직렬 저장 큐를 통해 안전하게 저장합니다.
	 * 동시 호출 시 먼저 시작된 요청이 최신 설정을 덮어쓰지 않도록 순차 실행합니다.
	 */
	async saveSettings(): Promise<void> {
		const run = this.saveQueue.then(() => this.performSaveSettings());
		// 이전 저장 실패가 후속 저장 큐를 영구 중단시키지 않도록 꼬리 체인의 에러만 격리
		this.saveQueue = run.catch(() => {});
		return run;
	}

	private async performSaveSettings(): Promise<void> {
		const settingsToSave = JSON.parse(JSON.stringify(this.plugin.settings)) as LuminaSettings;
		const hasSecretStorage = !!this.app.secretStorage;
		let fallbackReason: 'unsupported' | 'error' | null = null;
		const markFallback = (reason: 'unsupported' | 'error', secretValue: string): void => {
			if (!secretValue) return;
			if (reason === 'error' || fallbackReason === null) {
				fallbackReason = reason;
			}
		};

		// 자격 증명은 SecretStorage에 저장하고, 파일 저장 객체에서는 제거 (LLM Provider)
		for (const provider of settingsToSave.connections.providers) {
			const originalProvider = this.plugin.settings.connections.providers.find((p) => p.id === provider.id);
			const credential = originalProvider?.credential || '';
			if (hasSecretStorage) {
				try {
					this.app.secretStorage.setSecret(
						`lumina-provider-${provider.id}`,
						credential,
					);
					provider.credential = '';
				} catch (e) {
					debugLogger.logWarn('settings', `Failed to save secret for provider ${provider.id}: ${e}`);
					provider.credential = credential;
					markFallback('error', credential);
				}
			} else {
				provider.credential = credential;
				markFallback('unsupported', credential);
			}
		}

		for (const provider of settingsToSave.webSearch.providers) {
			const originalProvider = this.plugin.settings.webSearch.providers.find((p) => p.type === provider.type);
			const apiKey = originalProvider?.apiKey || '';
			const cx = (originalProvider?.type === 'google' ? originalProvider.googleSearchEngineId : '') || '';

			if (hasSecretStorage) {
				try {
					this.app.secretStorage.setSecret(
						`lumina-websearch-apikey-${provider.type}`,
						apiKey,
					);
					provider.apiKey = '';
				} catch (e) {
					debugLogger.logWarn('settings', `Failed to save websearch apikey for ${provider.type}: ${e}`);
					provider.apiKey = apiKey;
					markFallback('error', apiKey);
				}

				if (provider.type === 'google') {
					try {
						this.app.secretStorage.setSecret(
							`lumina-websearch-cx-${provider.type}`,
							cx,
						);
						provider.googleSearchEngineId = '';
					} catch (e) {
						debugLogger.logWarn('settings', `Failed to save websearch cx for google: ${e}`);
						provider.googleSearchEngineId = cx;
						markFallback('error', cx);
					}
				}
			} else {
				provider.apiKey = apiKey;
				markFallback('unsupported', apiKey);
				if (provider.type === 'google') {
					provider.googleSearchEngineId = cx;
					markFallback('unsupported', cx);
				}
			}
		}

		// MCP 내장 서버 토큰
		const mcpToken = this.plugin.settings.mcp.serverAuthToken || '';
		if (hasSecretStorage) {
			try {
				this.app.secretStorage.setSecret('lumina-mcp-server-auth', mcpToken);
				settingsToSave.mcp.serverAuthToken = '';
			} catch (e) {
				debugLogger.logWarn('settings', `Failed to save mcp server auth token: ${e}`);
				settingsToSave.mcp.serverAuthToken = mcpToken;
				markFallback('error', mcpToken);
			}
		} else {
			settingsToSave.mcp.serverAuthToken = mcpToken;
			markFallback('unsupported', mcpToken);
		}

		// MCP 외부 서버 토큰
		for (const server of settingsToSave.mcp.servers) {
			const originalServer = this.plugin.settings.mcp.servers.find((s) => s.id === server.id);
			const authToken = originalServer?.authToken || '';
			if (hasSecretStorage) {
				try {
					this.app.secretStorage.setSecret(`lumina-mcp-client-${server.id}`, authToken);
					server.authToken = '';
				} catch (e) {
					debugLogger.logWarn('settings', `Failed to save mcp client secret for ${server.id}: ${e}`);
					server.authToken = authToken;
					markFallback('error', authToken);
				}
			} else {
				server.authToken = authToken;
				markFallback('unsupported', authToken);
			}
		}

		await this.plugin.saveData(settingsToSave);
		syncSettingsStore(this.plugin.settings);
		syncProjectStore(
			this.plugin.settings.projects.list,
			this.plugin.settings.projects.activeProjectId,
		);

		if (fallbackReason !== null && !this.hasWarnedSecretFallback) {
			this.hasWarnedSecretFallback = true;
			const noticeKey =
				fallbackReason === 'error'
					? 'uiMessages.secretStorageErrorFallback'
					: 'uiMessages.secretStorageUnsupportedFallback';
			new Notice(t(noticeKey), 8000);
		}
	}

	/**
	 * 플러그인 전체 초기화 시 SecretStorage에 저장된 API·MCP 자격 증명을 제거합니다.
	 * 단, 사용자의 Pro 라이선스 키(`lumina-pro-license-key`)는 Factory Reset 시 의도적으로 보존합니다.
	 */
	clearAllSecrets(): void {
		if (!this.app.secretStorage) {
			return;
		}

		const keysToClear = new Set<string>(['lumina-mcp-server-auth']);

		for (const provider of this.plugin.settings?.connections?.providers ?? []) {
			keysToClear.add(`lumina-provider-${provider.id}`);
		}

		for (const server of this.plugin.settings?.mcp?.servers ?? []) {
			keysToClear.add(`lumina-mcp-client-${server.id}`);
		}

		const webSearchTypes = new Set<string>([
			...DEFAULT_SETTINGS.webSearch.providers.map((p) => p.type),
			...(this.plugin.settings?.webSearch?.providers?.map((p) => p.type) ?? []),
		]);
		for (const type of webSearchTypes) {
			keysToClear.add(`lumina-websearch-apikey-${type}`);
			if (type === 'google') {
				keysToClear.add(`lumina-websearch-cx-${type}`);
			}
		}

		const storageWithList = this.app.secretStorage as {
			setSecret: (key: string, val: string) => void;
			listSecrets?: () => string[];
		};
		if (typeof storageWithList.listSecrets === 'function') {
			try {
				for (const key of storageWithList.listSecrets()) {
					if (
						key === 'lumina-mcp-server-auth' ||
						key.startsWith('lumina-provider-') ||
						key.startsWith('lumina-mcp-client-') ||
						key.startsWith('lumina-websearch-')
					) {
						keysToClear.add(key);
					}
				}
			} catch (e) {
				debugLogger.logWarn('settings', `Failed to list secrets during reset: ${e}`);
			}
		}

		for (const key of keysToClear) {
			try {
				this.app.secretStorage.setSecret(key, '');
			} catch (e) {
				debugLogger.logWarn('settings', `Failed to clear secret ${key}: ${e}`);
			}
		}
	}

	private detectSystemLanguage(): PluginLanguage {
		let obsLang = getLanguage();
		const momentLang = moment.locale();
		const navLangRaw = navigator.language;

		if (!obsLang) {
			obsLang = momentLang || navLangRaw;
		}
		const navLang = (obsLang || 'en').toLowerCase();
		const supportedLangs = ['en', 'ko', 'ja', 'zh', 'zh-tw', 'es', 'pt', 'de', 'fr', 'ru', 'it'];
		let detectLang = 'en';

		if (navLang.startsWith('zh')) {
			detectLang = navLang === 'zh-tw' || navLang === 'zh-hk' ? 'zh-tw' : 'zh';
		} else {
			const baseLang = navLang.split('-')[0];
			if (supportedLangs.includes(baseLang)) {
				detectLang = baseLang;
			}
		}

		return detectLang as PluginLanguage;
	}
}

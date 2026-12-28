/** @vitest-environment jsdom */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Notice, Platform, Setting } from 'obsidian';
import { renderProviderCard, testProvider } from './ProviderCard';
import { DEFAULT_SETTINGS } from '../../defaultSettings';
import type { LuminaSettingTab } from '../../settingTab';
import type { LLMProviderConfig, ProviderType } from '../../../../shared/types/settings.types';
import { DEFAULT_CLI_BINARIES, PROVIDER_BASE_URLS } from '../../../../shared/types/settings.types';
import { createProvider } from '../../../llm-providers/index';
import { nativeRerankFallbackCache } from '../../../llm-providers/rerank-fallback';
import { CliAgentProvider } from '../../../llm-providers/cli/cli-agent.provider';
import { resetQueryOptimizerCircuitBreaker } from '../../../../features/rag/queryOptimizer';
import { buildSecretStorageKey } from '../../settingsManager';
import { debugLogger } from '../../../../shared/debugLogger';

vi.mock('../../../llm-providers/index', async (importOriginal) => {
	const actual = await importOriginal<typeof import('../../../llm-providers/index')>();
	return {
		...actual,
		createProvider: vi.fn(),
	};
});

vi.mock('../../../llm-providers/rerank-fallback', () => ({
	nativeRerankFallbackCache: {
		clear: vi.fn(),
	},
}));

vi.mock('../../../../features/rag/queryOptimizer', () => ({
	resetQueryOptimizerCircuitBreaker: vi.fn(),
}));

/** 기본 테스트용 프로바이더 설정 생성 */
function makeProvider(overrides: Partial<LLMProviderConfig> = {}): LLMProviderConfig {
	return {
		id: 'prov-1',
		type: 'openai',
		credential: 'sk-test-key',
		availableModels: ['gpt-4o'],
		isVerified: true,
		...overrides,
	};
}

/** Setting.prototype의 onChange 콜백을 캡처하는 헬퍼 */
function captureSettingCallbacks() {
	const dropdownChanges: Array<(val: string) => void | Promise<void>> = [];
	const textChanges: Array<{ el: HTMLInputElement; onChange: (val: string) => void | Promise<void> }> = [];
	const toggleChanges: Array<(val: boolean) => void | Promise<void>> = [];

	const origDropdown = Setting.prototype.addDropdown;
	const origText = Setting.prototype.addText;
	const origToggle = Setting.prototype.addToggle;

	const ddSpy = vi.spyOn(Setting.prototype, 'addDropdown').mockImplementation(function (this: Setting, cb) {
		return origDropdown.call(this, (drop) => {
			const origOnChange = drop.onChange.bind(drop);
			drop.onChange = vi.fn((fn: (val: string) => void | Promise<void>) => {
				dropdownChanges.push(fn);
				return origOnChange(fn);
			});
			cb(drop);
		});
	});

	const textSpy = vi.spyOn(Setting.prototype, 'addText').mockImplementation(function (this: Setting, cb) {
		return origText.call(this, (text) => {
			const origOnChange = text.onChange.bind(text);
			text.onChange = vi.fn((fn: (val: string) => void | Promise<void>) => {
				textChanges.push({ el: text.inputEl, onChange: fn });
				return origOnChange(fn);
			});
			cb(text);
		});
	});

	const toggleSpy = vi.spyOn(Setting.prototype, 'addToggle').mockImplementation(function (this: Setting, cb) {
		return origToggle.call(this, (toggle) => {
			const origOnChange = toggle.onChange.bind(toggle);
			toggle.onChange = vi.fn((fn: (val: boolean) => void | Promise<void>) => {
				toggleChanges.push(fn);
				return origOnChange(fn);
			});
			cb(toggle);
		});
	});

	return {
		dropdownChanges,
		textChanges,
		toggleChanges,
		restore: () => {
			ddSpy.mockRestore();
			textSpy.mockRestore();
			toggleSpy.mockRestore();
		},
	};
}

/** ProviderCard 테스트용 mock LuminaSettingTab 생성 */
function createMockTab(provider: LLMProviderConfig, otherProviders: LLMProviderConfig[] = []) {
	const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as LuminaSettingTab['plugin']['settings'];
	settings.connections.providers = [provider, ...otherProviders];
	settings.connections.embedding = {
		mode: 'custom',
		providerId: provider.id,
		modelId: 'text-embedding-3-small',
	};
	settings.connections.quickActionProviderId = provider.id;
	settings.connections.quickActionModelId = 'gpt-4o-mini';
	settings.connections.taskProviderId = provider.id;
	settings.connections.taskModelId = 'gpt-4o-mini';
	settings.connections.rerankerProviderId = provider.id;
	settings.connections.rerankerModelId = 'rerank-v1';
	settings.connections.favoriteModels = [
		{ providerId: provider.id, modelId: 'gpt-4o' },
		{ providerId: 'prov-other', modelId: 'claude-3-5-sonnet' },
	];
	settings.rag.enableQueryOptimization = true;
	settings.rag.enableCragFallback = true;
	settings.projects.list = [
		{
			id: 'proj-1',
			name: 'Project 1',
			ragIncludedPaths: [],
			ragExcludedPaths: [],
			historySubfolder: '',
			defaultProviderId: provider.id,
			defaultModelId: 'gpt-4o',
			systemPromptId: '',
			createdAt: 0,
		},
		{
			id: 'proj-2',
			name: 'Project 2',
			ragIncludedPaths: [],
			ragExcludedPaths: [],
			historySubfolder: '',
			defaultProviderId: 'prov-other',
			defaultModelId: 'claude-3-5-sonnet',
			systemPromptId: '',
			createdAt: 0,
		},
	];

	const setSecret = vi.fn();
	const saveAndSync = vi.fn().mockResolvedValue(undefined);
	const refreshDisplay = vi.fn();
	const tab = {
		app: {
			secretStorage: {
				setSecret,
				getSecret: vi.fn(() => null),
				listSecrets: vi.fn(() => []),
			},
		},
		plugin: { settings },
		saveAndSync,
		refreshDisplay,
	} as unknown as LuminaSettingTab;

	return { tab, settings, setSecret, saveAndSync, refreshDisplay };
}

describe('ProviderCard', () => {
	const origIsMobile = Platform.isMobile;

	beforeEach(() => {
		vi.clearAllMocks();
	});

	afterEach(() => {
		(Platform as { isMobile: boolean }).isMobile = origIsMobile;
		vi.useRealTimers();
	});

	it('모바일에서 데스크탑 전용 프로바이더(ollama, cli-claude-code)는 읽기 전용 안내 카드만 렌더링한다', () => {
		(Platform as { isMobile: boolean }).isMobile = true;

		for (const type of ['ollama', 'cli-claude-code'] as ProviderType[]) {
			const provider = makeProvider({ type, credential: '' });
			const { tab } = createMockTab(provider);
			const host = document.createElement('div');

			renderProviderCard(tab, host, provider);

			const card = host.querySelector('.lumina-provider-card.is-desktop-only-mobile');
			expect(card).not.toBeNull();
			expect(host.querySelector('select')).toBeNull();
			expect(host.querySelector('button')).toBeNull();
		}
	});

	it('인증 완료/키 누락/미인증 상태에 따라 카드 클래스를 구분한다', () => {
		const verified = makeProvider({ isVerified: true, credential: 'sk-valid' });
		const missingKey = makeProvider({ id: 'prov-2', isVerified: true, credential: '   ' });
		const unverified = makeProvider({ id: 'prov-3', isVerified: false, credential: '' });

		const elVerified = document.createElement('div');
		renderProviderCard(createMockTab(verified).tab, elVerified, verified);
		expect(elVerified.querySelector('.lumina-provider-card')?.classList.contains('is-verified')).toBe(true);
		expect(elVerified.querySelector('.lumina-provider-card')?.classList.contains('is-missing-key')).toBe(false);

		const elMissing = document.createElement('div');
		renderProviderCard(createMockTab(missingKey).tab, elMissing, missingKey);
		expect(elMissing.querySelector('.lumina-provider-card')?.classList.contains('is-missing-key')).toBe(true);
		expect(elMissing.querySelector('.lumina-provider-card')?.classList.contains('is-verified')).toBe(false);

		const elUnverified = document.createElement('div');
		renderProviderCard(createMockTab(unverified).tab, elUnverified, unverified);
		expect(elUnverified.querySelector('.lumina-provider-card')?.classList.contains('is-verified')).toBe(false);
		expect(elUnverified.querySelector('.lumina-provider-card')?.classList.contains('is-missing-key')).toBe(false);
	});

	it('모바일 드롭다운에서는 local/cli 프로바이더 옵션을 제외한다', () => {
		(Platform as { isMobile: boolean }).isMobile = true;
		const provider = makeProvider({ type: 'openai' });
		const { tab } = createMockTab(provider);
		const host = document.createElement('div');

		renderProviderCard(tab, host, provider);

		const options = Array.from(host.querySelectorAll('select option')).map((o) => (o as HTMLOptionElement).value);
		expect(options).toContain('openai');
		expect(options).toContain('anthropic');
		expect(options).not.toContain('ollama');
		expect(options).not.toContain('lmstudio');
		expect(options).not.toContain('cli-claude-code');
		expect(options).not.toContain('cli-codex');
	});

	it('프로바이더 타입 변경 시 baseUrl/binaryPath 전환 및 모든 참조 설정을 연쇄 정리한다', async () => {
		const captured = captureSettingCallbacks();
		try {
			const provider = makeProvider({ type: 'openai', baseUrl: 'https://old.example.com' });
			const { tab, settings, saveAndSync, refreshDisplay } = createMockTab(provider);
			const host = document.createElement('div');

			renderProviderCard(tab, host, provider);

			// openai -> ollama (local 기본 baseUrl 설정, embedding은 modelId만 초기화)
			await captured.dropdownChanges[0]('ollama');
			expect(provider.type).toBe('ollama');
			expect(provider.baseUrl).toBe(PROVIDER_BASE_URLS.ollama);
			expect(provider.isVerified).toBe(false);
			expect(provider.availableModels).toEqual([]);
			expect(settings.connections.embedding).toEqual({
				mode: 'custom',
				providerId: provider.id,
				modelId: '',
			});
			expect(settings.connections.quickActionProviderId).toBe('');
			expect(settings.connections.quickActionModelId).toBe('');
			expect(settings.connections.taskProviderId).toBe('');
			expect(settings.connections.taskModelId).toBe('');
			expect(settings.rag.enableQueryOptimization).toBe(false);
			expect(settings.rag.enableCragFallback).toBe(false);
			expect(resetQueryOptimizerCircuitBreaker).toHaveBeenCalledTimes(1);
			expect(settings.connections.rerankerProviderId).toBe('');
			expect(settings.connections.rerankerModelId).toBe('');
			expect(settings.connections.favoriteModels).toEqual([
				{ providerId: 'prov-other', modelId: 'claude-3-5-sonnet' },
			]);
			expect(settings.projects.list[0].defaultProviderId).toBe('');
			expect(settings.projects.list[0].defaultModelId).toBe('');
			expect(settings.projects.list[1].defaultProviderId).toBe('prov-other');
			expect(nativeRerankFallbackCache.clear).toHaveBeenCalledTimes(1);
			expect(saveAndSync).toHaveBeenCalledTimes(1);
			expect(refreshDisplay).toHaveBeenCalledTimes(1);

			// ollama -> custom (local에서 custom 전환 시 baseUrl 빈 문자열 초기화)
			await captured.dropdownChanges[0]('custom');
			expect(provider.baseUrl).toBe('');

			// custom -> cli-claude-code (baseUrl undefined, binaryPath 기본값, embedding 전체 초기화)
			settings.connections.embedding = { mode: 'custom', providerId: provider.id, modelId: 'embed-x' };
			await captured.dropdownChanges[0]('cli-claude-code');
			expect(provider.baseUrl).toBeUndefined();
			expect(provider.binaryPath).toBe(DEFAULT_CLI_BINARIES['cli-claude-code']);
			expect(settings.connections.embedding).toEqual({ mode: 'auto', providerId: '', modelId: '' });

			// cli-claude-code -> anthropic (embedding 전체 초기화)
			settings.connections.embedding = { mode: 'custom', providerId: provider.id, modelId: 'embed-y' };
			await captured.dropdownChanges[0]('anthropic');
			expect(settings.connections.embedding).toEqual({ mode: 'auto', providerId: '', modelId: '' });
		} finally {
			captured.restore();
		}
	});

	it('CLI binaryPath 변경 시 trim + isVerified=false + 400ms 디바운스 저장된다', async () => {
		vi.useFakeTimers();
		const captured = captureSettingCallbacks();
		try {
			const provider = makeProvider({ type: 'cli-codex', credential: '', binaryPath: 'codex' });
			const { tab, saveAndSync } = createMockTab(provider);
			const host = document.createElement('div');

			renderProviderCard(tab, host, provider);
			expect(captured.textChanges).toHaveLength(1);

			await captured.textChanges[0].onChange('  /usr/local/bin/codex  ');
			expect(provider.binaryPath).toBe('/usr/local/bin/codex');
			expect(provider.isVerified).toBe(false);
			expect(saveAndSync).not.toHaveBeenCalled();

			await vi.advanceTimersByTimeAsync(400);
			expect(saveAndSync).toHaveBeenCalledTimes(1);
		} finally {
			captured.restore();
		}
	});

	it('Local/Custom baseUrl과 credential은 IME 조합 중 onChange를 무시하고 compositionend에서 반영한다', async () => {
		vi.useFakeTimers();
		const captured = captureSettingCallbacks();
		try {
			const provider = makeProvider({
				type: 'custom',
				baseUrl: 'http://localhost:8000',
				credential: 'sk-init',
			});
			const { tab, saveAndSync } = createMockTab(provider);
			const host = document.createElement('div');

			renderProviderCard(tab, host, provider);
			expect(captured.textChanges).toHaveLength(2);

			const [urlField, credField] = captured.textChanges;
			expect(credField.el.type).toBe('password');

			// baseUrl IME 조합 가드
			urlField.el.dispatchEvent(new Event('compositionstart'));
			await urlField.onChange('http://ignored');
			expect(provider.baseUrl).toBe('http://localhost:8000');
			urlField.el.value = '  http://localhost:9000  ';
			urlField.el.dispatchEvent(new Event('compositionend'));
			expect(provider.baseUrl).toBe('http://localhost:9000');
			expect(provider.isVerified).toBe(false);
			expect(nativeRerankFallbackCache.clear).toHaveBeenCalledTimes(1);

			// baseUrl 일반 onChange
			await urlField.onChange('  http://localhost:9001  ');
			expect(provider.baseUrl).toBe('http://localhost:9001');

			// credential IME 조합 가드
			credField.el.dispatchEvent(new Event('compositionstart'));
			await credField.onChange('sk-ignored');
			expect(provider.credential).toBe('sk-init');
			credField.el.value = '  sk-composed  ';
			credField.el.dispatchEvent(new Event('compositionend'));
			expect(provider.credential).toBe('sk-composed');

			// credential 일반 onChange
			await credField.onChange('  sk-final  ');
			expect(provider.credential).toBe('sk-final');

			await vi.advanceTimersByTimeAsync(400);
			expect(saveAndSync).toHaveBeenCalledTimes(1);
		} finally {
			captured.restore();
		}
	});

	it('Local 프로바이더의 useNativeTools 토글은 대기 중인 디바운스를 취소하고 즉시 저장한다', async () => {
		vi.useFakeTimers();
		const captured = captureSettingCallbacks();
		try {
			const provider = makeProvider({
				type: 'ollama',
				baseUrl: 'http://localhost:11434',
				credential: '',
				useNativeTools: false,
			});
			const { tab, saveAndSync } = createMockTab(provider);
			const host = document.createElement('div');

			renderProviderCard(tab, host, provider);
			expect(captured.toggleChanges).toHaveLength(1);

			// 디바운스 예약 후 토글 클릭
			await captured.textChanges[0].onChange('http://localhost:11435');
			await captured.toggleChanges[0](true);

			expect(provider.useNativeTools).toBe(true);
			expect(saveAndSync).toHaveBeenCalledTimes(1);

			// 디바운스 시간이 지나도 중복 저장되지 않음
			await vi.advanceTimersByTimeAsync(500);
			expect(saveAndSync).toHaveBeenCalledTimes(1);
		} finally {
			captured.restore();
		}
	});

	it('연결 테스트 버튼 클릭 시 실행 중 비활성화 후 testProvider/saveAndSync/refreshDisplay를 호출한다', async () => {
		let resolveModels!: (models: string[]) => void;
		vi.mocked(createProvider).mockReturnValue({
			listModels: () =>
				new Promise<string[]>((resolve) => {
					resolveModels = resolve;
				}),
		} as unknown as ReturnType<typeof createProvider>);

		// vitest.setup.ts의 addButton mock은 setDisabled 시 DOM disabled를 변경하지 않으므로 호출을 직접 캡처
		const disabledCalls: boolean[] = [];
		const origAddButton = Setting.prototype.addButton;
		const btnSpy = vi.spyOn(Setting.prototype, 'addButton').mockImplementation(function (this: Setting, cb) {
			return origAddButton.call(this, (btn) => {
				const origSetDisabled = btn.setDisabled.bind(btn);
				btn.setDisabled = vi.fn((disabled: boolean) => {
					disabledCalls.push(disabled);
					return origSetDisabled(disabled);
				});
				cb(btn);
			});
		});

		try {
			const provider = makeProvider({ type: 'openai', isVerified: false });
			const { tab, saveAndSync, refreshDisplay } = createMockTab(provider);
			const host = document.createElement('div');

			renderProviderCard(tab, host, provider);
			const testBtn = host.querySelector('.lumina-provider-card__actions-right button') as HTMLButtonElement;
			expect(testBtn).not.toBeNull();

			testBtn.click();
			await Promise.resolve();
			expect(disabledCalls).toEqual([true]);

			resolveModels(['gpt-4o', 'gpt-4o-mini']);
			await new Promise((resolve) => setTimeout(resolve, 0));

			expect(provider.isVerified).toBe(true);
			expect(provider.availableModels).toEqual(['gpt-4o', 'gpt-4o-mini']);
			expect(saveAndSync).toHaveBeenCalledTimes(1);
			expect(refreshDisplay).toHaveBeenCalledTimes(1);
			expect(disabledCalls).toEqual([true, false]);
		} finally {
			btnSpy.mockRestore();
		}
	});

	it('삭제 버튼 클릭 시 secretStorage 키와 모든 참조를 제거하고 secretStorage 예외에도 삭제를 계속한다', async () => {
		const warnSpy = vi.spyOn(debugLogger, 'logWarn').mockImplementation(() => {});
		const provider = makeProvider({ id: 'prov-del', type: 'openai' });
		const other = makeProvider({ id: 'prov-other', type: 'anthropic' });
		const { tab, settings, setSecret, saveAndSync, refreshDisplay } = createMockTab(provider, [other]);
		setSecret.mockImplementation(() => {
			throw new Error('keychain unavailable');
		});
		const host = document.createElement('div');

		renderProviderCard(tab, host, provider);
		const deleteBtn = host.querySelector('.lumina-provider-card__actions-right > div') as HTMLDivElement;
		expect(deleteBtn).not.toBeNull();

		deleteBtn.click();
		await new Promise((resolve) => setTimeout(resolve, 0));

		expect(settings.connections.providers.map((p) => p.id)).toEqual(['prov-other']);
		expect(setSecret).toHaveBeenCalledWith(buildSecretStorageKey('lumina-provider', 'prov-del'), '');
		expect(warnSpy).toHaveBeenCalledTimes(1);
		expect(settings.connections.embedding).toEqual({ mode: 'auto', providerId: '', modelId: '' });
		expect(settings.connections.quickActionProviderId).toBe('');
		expect(settings.connections.taskProviderId).toBe('');
		expect(settings.rag.enableQueryOptimization).toBe(false);
		expect(settings.rag.enableCragFallback).toBe(false);
		expect(resetQueryOptimizerCircuitBreaker).toHaveBeenCalledTimes(1);
		expect(settings.connections.rerankerProviderId).toBe('');
		expect(settings.connections.favoriteModels).toEqual([
			{ providerId: 'prov-other', modelId: 'claude-3-5-sonnet' },
		]);
		expect(settings.projects.list[0].defaultProviderId).toBe('');
		expect(settings.projects.list[0].defaultModelId).toBe('');
		expect(nativeRerankFallbackCache.clear).toHaveBeenCalledTimes(1);
		expect(saveAndSync).toHaveBeenCalledTimes(1);
		expect(refreshDisplay).toHaveBeenCalledTimes(1);
		warnSpy.mockRestore();
	});
});

describe('testProvider', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it('일반 프로바이더 성공 시 credential/baseUrl을 trim하고 isVerified와 availableModels를 설정한다', async () => {
		const provider = makeProvider({
			type: 'custom',
			credential: '  sk-trimmed  ',
			baseUrl: '  http://localhost:8080  ',
			isVerified: false,
			availableModels: [],
		});
		vi.mocked(createProvider).mockReturnValue({
			listModels: vi.fn().mockResolvedValue(['model-a', 'model-b']),
		} as unknown as ReturnType<typeof createProvider>);

		await testProvider(provider);

		expect(provider.credential).toBe('sk-trimmed');
		expect(provider.baseUrl).toBe('http://localhost:8080');
		expect(provider.isVerified).toBe(true);
		expect(provider.availableModels).toEqual(['model-a', 'model-b']);
		expect(nativeRerankFallbackCache.clear).toHaveBeenCalledTimes(1);
	});

	it('모델 목록이 비어 있거나 오류 시 isVerified=false로 두고 기존 availableModels는 보존한다', async () => {
		const withExisting = makeProvider({ isVerified: true, availableModels: ['cached-model'] });
		vi.mocked(createProvider).mockReturnValue({
			listModels: vi.fn().mockResolvedValue([]),
		} as unknown as ReturnType<typeof createProvider>);

		await testProvider(withExisting);
		expect(withExisting.isVerified).toBe(false);
		expect(withExisting.availableModels).toEqual(['cached-model']);

		const withoutExisting = makeProvider({ isVerified: true, availableModels: [] });
		vi.mocked(createProvider).mockReturnValue({
			listModels: vi.fn().mockRejectedValue(new Error('network error')),
		} as unknown as ReturnType<typeof createProvider>);

		await testProvider(withoutExisting);
		expect(withoutExisting.isVerified).toBe(false);
		expect(withoutExisting.availableModels).toEqual([]);
	});

	it('CLI 프로바이더 checkAvailability 실패 시 isVerified=false로 처리한다', async () => {
		const cliProvider = makeProvider({ type: 'cli-claude-code', credential: '', isVerified: true });
		const mockCli = Object.setPrototypeOf(
			{
				checkAvailability: vi.fn().mockResolvedValue({ available: false, error: 'binary missing' }),
				listModels: vi.fn(),
			},
			CliAgentProvider.prototype,
		) as CliAgentProvider;
		vi.mocked(createProvider).mockReturnValue(mockCli);

		await testProvider(cliProvider);

		expect(cliProvider.isVerified).toBe(false);
		expect(mockCli.listModels).not.toHaveBeenCalled();
	});

	it('CLI 프로바이더 성공 시 모델 목록이 비어 있으면 default로 폴백한다', async () => {
		const cliProvider = makeProvider({ type: 'cli-claude-code', credential: '', isVerified: false });
		const mockCli = Object.setPrototypeOf(
			{
				checkAvailability: vi.fn().mockResolvedValue({ available: true, version: '1.0.0' }),
				listModels: vi.fn().mockResolvedValue([]),
			},
			CliAgentProvider.prototype,
		) as CliAgentProvider;
		vi.mocked(createProvider).mockReturnValue(mockCli);

		await testProvider(cliProvider);

		expect(cliProvider.isVerified).toBe(true);
		expect(cliProvider.availableModels).toEqual(['default']);
		expect(Notice).toBeDefined();
	});
});

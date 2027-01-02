import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { App, Platform, type PluginManifest } from 'obsidian';
import { DEFAULT_SETTINGS } from './core/settings/defaultSettings';
import type { LuminaSettings } from './core/settings/settings.types';
import {
	resetEntitlementState,
	setEntitlementState,
	setReleasedFeatures,
} from './core/store/entitlementStore';
import { resetCaptureStore } from './core/store/captureStore';
import { resetResearchStore } from './core/store/researchStore';
import { resetDailyStore } from './core/store/dailyStore';
import { resetBatchStore } from './core/store/batchStore';
import { resetBatchWatchStore } from './core/store/batchWatchStore';
import { resetHealthStore } from './core/store/healthStore';
import { resetVoiceStore } from './core/store/voiceStore';
import * as viewHelper from './core/views/viewHelper';
import * as batchController from './features/batch/batchController';
import * as researchStoreModule from './core/store/researchStore';
import * as dailyStoreModule from './core/store/dailyStore';
import * as ragInitializer from './features/rag/ragInitializer';
import {
	BATCH_STUDIO_VIEW_TYPE,
	DAILY_HUB_VIEW_TYPE,
	DEEP_RESEARCH_VIEW_TYPE,
	SOURCE_CAPTURE_VIEW_TYPE,
	SPLIT_CHAT_VIEW_TYPE,
	VAULT_HEALTH_VIEW_TYPE,
	VOICE_STUDIO_VIEW_TYPE,
} from './shared/constants/viewTypes';
import LuminaPlugin from './main';

vi.mock('./features/rag/ragInitializer', () => ({
	initEmbeddingWorker: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('./features/batch/batchController', () => ({
	abortActiveBatchRun: vi.fn(),
	handleBatchProDowngrade: vi.fn(),
}));

/** 테스트에서 private 메서드에 타입 안전하게 접근하기 위한 인터페이스 */
interface LuminaPluginInternals {
	_unloaded: boolean;
	startRagOnStartup(): void;
	handleCaptureProtocol(params: Record<string, string>): Promise<void>;
	syncFeatureEntitlements(): void;
	unsubEntitlementSync: (() => void) | null;
	unsubHealthProject: (() => void) | null;
	eventManager: { destroy: ReturnType<typeof vi.fn>; syncPdfViewActions: ReturnType<typeof vi.fn> };
	ribbonManager: { destroy: ReturnType<typeof vi.fn>; updateRibbonIcons: ReturnType<typeof vi.fn> };
	ragExcludedPathSyncer: { destroy: ReturnType<typeof vi.fn> };
	commandManager: { syncProCommands: ReturnType<typeof vi.fn> };
	licenseManager: { destroy: ReturnType<typeof vi.fn> };
	watchManager: { clearWatchEvents: ReturnType<typeof vi.fn> };
	frontmatterManager: { destroy: ReturnType<typeof vi.fn> };
	canvasManager?: { destroy: ReturnType<typeof vi.fn> };
	mcpManager?: { destroy: ReturnType<typeof vi.fn> };
	voiceManagerSlot: { destroy: ReturnType<typeof vi.fn> };
	folderWatchSlot: { destroy: ReturnType<typeof vi.fn> };
	skillManagerSlot: { destroy: ReturnType<typeof vi.fn> };
	memoryManagerSlot: { destroy: ReturnType<typeof vi.fn> };
	sourceCaptureSlot: { destroy: ReturnType<typeof vi.fn> };
	deepResearchSlot: { destroy: ReturnType<typeof vi.fn> };
	dailyNoteManagerSlot: { destroy: ReturnType<typeof vi.fn> };
}

function createPluginHarness(settingsOverrides?: Partial<LuminaSettings>) {
	const app = new App();
	(app.vault.getMarkdownFiles as ReturnType<typeof vi.fn>).mockReturnValue([]);
	(app.workspace.onLayoutReady as ReturnType<typeof vi.fn>).mockImplementation((cb: () => void) => cb());
	const manifest = { id: 'lumina', name: 'Lumina', version: '1.7.1' } as PluginManifest;
	const plugin = new LuminaPlugin(app, manifest);
	const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as LuminaSettings;
	if (settingsOverrides) {
		Object.assign(settings, settingsOverrides);
	}
	plugin.settings = settings;

	const internals = plugin as unknown as LuminaPluginInternals;
	internals.commandManager = { syncProCommands: vi.fn() };
	internals.ribbonManager = { destroy: vi.fn(), updateRibbonIcons: vi.fn() };
	internals.eventManager = { destroy: vi.fn(), syncPdfViewActions: vi.fn() };
	internals.licenseManager = { destroy: vi.fn() };
	internals.watchManager = { clearWatchEvents: vi.fn() };
	internals.ragExcludedPathSyncer = { destroy: vi.fn() };
	internals.frontmatterManager = { destroy: vi.fn() };

	return { plugin, internals, app };
}

describe('LuminaPlugin (main.ts) 오케스트레이션', () => {
	const origIsMobile = Platform.isMobile;

	beforeEach(() => {
		vi.clearAllMocks();
		Platform.isMobile = false;
		resetEntitlementState();
		resetCaptureStore();
		resetResearchStore();
		resetDailyStore();
		resetBatchStore();
		resetBatchWatchStore();
		resetHealthStore();
		resetVoiceStore();
	});

	afterEach(() => {
		Platform.isMobile = origIsMobile;
		resetEntitlementState();
	});

	describe('startRagOnStartup', () => {
		it('ragEnabled가 false이면 ragInitializer를 호출하지 않는다', async () => {
			const { plugin, internals } = createPluginHarness();
			plugin.settings.connections.ragEnabled = false;

			internals.startRagOnStartup();
			await Promise.resolve();
			await Promise.resolve();

			expect(ragInitializer.initEmbeddingWorker).not.toHaveBeenCalled();
		});

		it('모바일에서 embedding.mode가 auto이면 워커 초기화를 건너뛴다', async () => {
			Platform.isMobile = true;
			const { plugin, internals } = createPluginHarness();
			plugin.isFirstRun = true;
			plugin.settings.connections.ragEnabled = true;
			plugin.settings.connections.embedding = {
				...plugin.settings.connections.embedding,
				mode: 'auto',
			};

			internals.startRagOnStartup();
			await Promise.resolve();
			await Promise.resolve();

			expect(ragInitializer.initEmbeddingWorker).not.toHaveBeenCalled();
		});

		it('모바일 custom 클라우드 임베딩 프로바이더의 API 키가 비어 있으면 워커 초기화를 건너뛴다', async () => {
			Platform.isMobile = true;
			const { plugin, internals } = createPluginHarness();
			plugin.settings.connections.ragEnabled = true;
			plugin.settings.connections.providers = [
				{
					id: 'prov-openai',
					type: 'openai',
					credential: '   ',
					availableModels: ['text-embedding-3-small'],
					isVerified: true,
				},
			];
			plugin.settings.connections.embedding = {
				...plugin.settings.connections.embedding,
				mode: 'custom',
				providerId: 'prov-openai',
				modelId: 'text-embedding-3-small',
			};

			internals.startRagOnStartup();
			await Promise.resolve();
			await Promise.resolve();

			expect(ragInitializer.initEmbeddingWorker).not.toHaveBeenCalled();
		});

		it('데스크탑에서 ragEnabled가 true이면 initEmbeddingWorker를 호출한다', async () => {
			const { plugin, internals } = createPluginHarness();
			plugin.isFirstRun = true;
			plugin.settings.connections.ragEnabled = true;

			internals.startRagOnStartup();
			await vi.waitFor(() => {
				expect(ragInitializer.initEmbeddingWorker).toHaveBeenCalledWith(plugin, true, true);
			});
		});

		it('동적 import 완료 전에 플러그인이 언로드되면 initEmbeddingWorker를 호출하지 않는다', async () => {
			const { plugin, internals } = createPluginHarness();
			plugin.settings.connections.ragEnabled = true;

			internals.startRagOnStartup();
			internals._unloaded = true;
			await Promise.resolve();
			await Promise.resolve();

			expect(ragInitializer.initEmbeddingWorker).not.toHaveBeenCalled();
		});
	});

	describe('handleCaptureProtocol', () => {
		it('source-capture 권한이 없거나 언로드 상태이면 즉시 반환한다', async () => {
			setReleasedFeatures([]);
			const { plugin, internals } = createPluginHarness();
			const ensureSpy = vi.spyOn(plugin, 'ensureSourceCaptureManager');

			await internals.handleCaptureProtocol({ url: 'https://example.com' });
			expect(ensureSpy).not.toHaveBeenCalled();

			setReleasedFeatures(['source-capture']);
			internals._unloaded = true;
			await internals.handleCaptureProtocol({ url: 'https://example.com' });
			expect(ensureSpy).not.toHaveBeenCalled();
		});

		it('유효하지 않은 URI(javascript: 등)는 차단하고 매니저를 로드하지 않는다', async () => {
			setReleasedFeatures(['source-capture']);
			const { plugin, internals } = createPluginHarness();
			const ensureSpy = vi.spyOn(plugin, 'ensureSourceCaptureManager');

			await internals.handleCaptureProtocol({ url: 'javascript:alert(1)' });
			expect(ensureSpy).not.toHaveBeenCalled();
		});

		it('유효한 https URL이면 onLayoutReady 대기 후 openStudioView에 정규화된 URL을 전달한다', async () => {
			setReleasedFeatures(['source-capture']);
			const { plugin, internals, app } = createPluginHarness();
			const openStudioView = vi.fn().mockResolvedValue(undefined);
			const ensureSpy = vi.spyOn(plugin, 'ensureSourceCaptureManager').mockResolvedValue({
				openStudioView,
			} as unknown as NonNullable<typeof plugin.sourceCaptureManager>);

			const layoutReady: { cb: (() => void) | null } = { cb: null };
			(app.workspace.onLayoutReady as ReturnType<typeof vi.fn>).mockImplementation((cb: () => void) => {
				layoutReady.cb = cb;
			});

			const promise = internals.handleCaptureProtocol({ url: '  https://example.com/article  ' });
			expect(ensureSpy).not.toHaveBeenCalled();
			layoutReady.cb?.();
			await promise;

			expect(ensureSpy).toHaveBeenCalledTimes(1);
			expect(openStudioView).toHaveBeenCalledWith({ initialUrl: 'https://example.com/article' });
		});

		it('url 파라미터가 비어 있어도 initialUrl undefined로 Studio를 연다', async () => {
			setReleasedFeatures(['source-capture']);
			const { plugin, internals } = createPluginHarness();
			const openStudioView = vi.fn().mockResolvedValue(undefined);
			vi.spyOn(plugin, 'ensureSourceCaptureManager').mockResolvedValue({
				openStudioView,
			} as unknown as NonNullable<typeof plugin.sourceCaptureManager>);

			await internals.handleCaptureProtocol({});

			expect(openStudioView).toHaveBeenCalledWith({ initialUrl: undefined });
		});
	});

	describe('syncFeatureEntitlements', () => {
		it('활성화된 기능 뷰를 중복 등록하지 않고 1회만 등록한다', () => {
			setEntitlementState({
				tier: 'pro',
				status: 'active',
				enabledFeatures: new Set([
					'split-chat',
					'batch-studio',
					'vault-health',
					'voice-note',
					'source-capture',
					'deep-research',
					'daily-note',
				]),
			});
			const { plugin, internals } = createPluginHarness();
			const registerViewSpy = vi.spyOn(plugin, 'registerView');
			vi.spyOn(plugin, 'ensureFolderWatchManager').mockResolvedValue(null);
			vi.spyOn(plugin, 'ensureVoiceNoteManager').mockResolvedValue(null);

			internals.syncFeatureEntitlements();
			expect(registerViewSpy).toHaveBeenCalledTimes(7);

			internals.syncFeatureEntitlements();
			expect(registerViewSpy).toHaveBeenCalledTimes(7);
			expect(internals.commandManager.syncProCommands).toHaveBeenCalledTimes(2);
			expect(internals.ribbonManager.updateRibbonIcons).toHaveBeenCalledTimes(2);
			expect(internals.eventManager.syncPdfViewActions).toHaveBeenCalledTimes(2);
		});

		it('권한이 회수되면 뷰를 닫고 배치 중단·매니저 정리·스토어 초기화를 수행한다', () => {
			setEntitlementState({
				tier: 'free',
				status: 'inactive',
				enabledFeatures: new Set(),
				releasedFeatures: new Set(),
			});
			const { internals } = createPluginHarness();
			const closeViewSpy = vi.spyOn(viewHelper, 'closeView').mockImplementation(() => {});
			const destroyVoiceSpy = vi.spyOn(internals.voiceManagerSlot, 'destroy');
			const destroyFolderWatchSpy = vi.spyOn(internals.folderWatchSlot, 'destroy');
			const destroyCaptureSpy = vi.spyOn(internals.sourceCaptureSlot, 'destroy');
			const destroyResearchSpy = vi.spyOn(internals.deepResearchSlot, 'destroy');
			const destroyDailySpy = vi.spyOn(internals.dailyNoteManagerSlot, 'destroy');

			internals.syncFeatureEntitlements();

			expect(batchController.abortActiveBatchRun).toHaveBeenCalledTimes(1);
			expect(batchController.handleBatchProDowngrade).toHaveBeenCalledTimes(1);
			expect(destroyVoiceSpy).toHaveBeenCalledTimes(1);
			expect(destroyFolderWatchSpy).toHaveBeenCalledTimes(1);
			expect(destroyCaptureSpy).toHaveBeenCalledTimes(1);
			expect(destroyResearchSpy).toHaveBeenCalledTimes(1);
			expect(destroyDailySpy).toHaveBeenCalledTimes(1);

			for (const viewType of [
				SPLIT_CHAT_VIEW_TYPE,
				BATCH_STUDIO_VIEW_TYPE,
				VAULT_HEALTH_VIEW_TYPE,
				VOICE_STUDIO_VIEW_TYPE,
				SOURCE_CAPTURE_VIEW_TYPE,
				DEEP_RESEARCH_VIEW_TYPE,
				DAILY_HUB_VIEW_TYPE,
			]) {
				expect(closeViewSpy).toHaveBeenCalledWith(expect.anything(), viewType);
			}
		});

		it('Free 티어에서 deep-research/daily-note가 오픈된 경우 매니저 유무에 따라 다운그레이드 처리를 분기한다', () => {
			setEntitlementState({
				tier: 'free',
				status: 'inactive',
				enabledFeatures: new Set(),
				releasedFeatures: new Set(['deep-research', 'daily-note']),
			});

			// 1) 매니저 미로드 상태 -> 스토어 정제 헬퍼 호출
			const { plugin, internals } = createPluginHarness();
			const sanitizeResearchSpy = vi.spyOn(researchStoreModule, 'sanitizeResearchStoreForFree');
			const resetDailyRangeSpy = vi.spyOn(dailyStoreModule, 'resetDailyRollupToFreeRange');

			internals.syncFeatureEntitlements();
			expect(sanitizeResearchSpy).toHaveBeenCalledTimes(1);
			expect(resetDailyRangeSpy).toHaveBeenCalledTimes(1);

			// 2) 매니저 로드 상태 -> 각 매니저의 handleProDowngrade 호출
			const researchDowngrade = vi.fn();
			const dailyDowngrade = vi.fn();
			plugin.deepResearchManager = { handleProDowngrade: researchDowngrade } as unknown as typeof plugin.deepResearchManager;
			plugin.dailyNoteManager = { handleProDowngrade: dailyDowngrade } as unknown as typeof plugin.dailyNoteManager;

			internals.syncFeatureEntitlements();
			expect(researchDowngrade).toHaveBeenCalledTimes(1);
			expect(dailyDowngrade).toHaveBeenCalledTimes(1);
		});
	});

	describe('onunload', () => {
		it('isUnloaded 플래그를 세우고 구독 해제 및 선택적 매니저를 안전하게 정리한다', () => {
			const { plugin, internals } = createPluginHarness();
			const unsubEntitlement = vi.fn();
			const unsubHealth = vi.fn();
			const canvasDestroy = vi.fn();
			const mcpDestroy = vi.fn().mockResolvedValue(undefined);
			const indexerDestroy = vi.fn();
			const workerTerminate = vi.fn();

			internals.unsubEntitlementSync = unsubEntitlement;
			internals.unsubHealthProject = unsubHealth;
			internals.canvasManager = { destroy: canvasDestroy };
			internals.mcpManager = { destroy: mcpDestroy };
			plugin.indexer = { destroy: indexerDestroy } as unknown as typeof plugin.indexer;
			plugin.embeddingWorker = { terminate: workerTerminate } as unknown as typeof plugin.embeddingWorker;

			plugin.onunload();

			expect(plugin.isUnloaded).toBe(true);
			expect(unsubEntitlement).toHaveBeenCalledTimes(1);
			expect(unsubHealth).toHaveBeenCalledTimes(1);
			expect(internals.unsubEntitlementSync).toBeNull();
			expect(internals.unsubHealthProject).toBeNull();
			expect(internals.licenseManager.destroy).toHaveBeenCalledTimes(1);
			expect(internals.eventManager.destroy).toHaveBeenCalledTimes(1);
			expect(internals.ribbonManager.destroy).toHaveBeenCalledTimes(1);
			expect(internals.frontmatterManager.destroy).toHaveBeenCalledTimes(1);
			expect(canvasDestroy).toHaveBeenCalledTimes(1);
			expect(mcpDestroy).toHaveBeenCalledTimes(1);
			expect(indexerDestroy).toHaveBeenCalledTimes(1);
			expect(workerTerminate).toHaveBeenCalledTimes(1);
		});
	});
});

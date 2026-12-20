import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { FileSystemAdapter, Platform } from 'obsidian';
import { get } from 'svelte/store';
import { DEFAULT_SETTINGS } from '../../core/settings/defaultSettings';
import { initProjectStore } from '../../core/store/projectStore';
import { indexingState, setIndexingStatus } from '../../core/store/ragStore';
import { createProvider } from '../../core/llm-providers';
import {
	markWebGpuHealthy,
	markWebGpuPending,
	markWebGpuTripped,
	resolveLocalInferenceDevice,
	rollbackWebGpuPending,
} from '../../core/inference/webgpuGuard';
import { WebGpuFallbackRequiredError } from '../../shared/utils/webgpuUtils';
import { projectIndexCache } from './projectIndexCache';
import { initEmbeddingWorker, switchProjectIndex } from './ragInitializer';
import type LuminaPlugin from '../../main';

interface DeferredControl {
	resolve: () => void;
	reject: (err: Error) => void;
}

const {
	mockEmbedFn,
	mockUpdateControl,
	mockCreatedIndexers,
	mockCreatedWorkers,
	mockWorkerConfig,
} = vi.hoisted(() => ({
	mockEmbedFn: vi.fn().mockResolvedValue([[0.1, 0.2]]),
	mockUpdateControl: {
		deferNextUpdate: false,
		deferredUpdates: [] as DeferredControl[],
	},
	mockCreatedIndexers: [] as Array<{
		indexedFileCount: number;
		destroy: ReturnType<typeof vi.fn>;
		indexVault: ReturnType<typeof vi.fn>;
		updateIndex: ReturnType<typeof vi.fn>;
		loadExistingIndex: ReturnType<typeof vi.fn>;
		setChatHistoryPath: ReturnType<typeof vi.fn>;
	}>,
	mockCreatedWorkers: [] as Array<{
		actualDevice: 'wasm' | 'webgpu';
		fallbackReason?: string;
		init: ReturnType<typeof vi.fn>;
		embed: ReturnType<typeof vi.fn>;
		parse: ReturnType<typeof vi.fn>;
		persistCache: ReturnType<typeof vi.fn>;
		terminate: ReturnType<typeof vi.fn>;
	}>,
	mockWorkerConfig: {
		actualDevice: 'wasm' as 'wasm' | 'webgpu',
		fallbackReason: undefined as string | undefined,
		initError: null as Error | null,
		warmupFallbackToWasm: false,
	},
}));

vi.mock('../../core/llm-providers', () => ({
	createProvider: vi.fn(() => ({
		embed: mockEmbedFn,
	})),
}));

vi.mock('../../core/inference/webgpuGuard', () => ({
	resolveLocalInferenceDevice: vi.fn(),
	markWebGpuPending: vi.fn(),
	markWebGpuHealthy: vi.fn(),
	markWebGpuTripped: vi.fn(),
	rollbackWebGpuPending: vi.fn(),
}));

vi.mock('./embeddingStore', () => ({
	EmbeddingStore: class MockEmbeddingStore {
		init = vi.fn().mockResolvedValue(undefined);
	},
}));

vi.mock('./indexer', () => ({
	VaultIndexer: class MockVaultIndexer {
		indexedFileCount = 3;
		destroy = vi.fn();
		indexVault = vi.fn().mockResolvedValue(undefined);
		updateIndex = vi.fn(() => new Promise<void>((resolve, reject) => {
			if (mockUpdateControl.deferNextUpdate) {
				mockUpdateControl.deferNextUpdate = false;
				mockUpdateControl.deferredUpdates.push({ resolve, reject });
				return;
			}
			resolve();
		}));
		loadExistingIndex = vi.fn().mockResolvedValue(undefined);
		setChatHistoryPath = vi.fn();

		constructor() {
			mockCreatedIndexers.push(this);
		}
	},
}));

vi.mock('./workerBridge', () => ({
	EmbeddingWorkerBridge: class MockEmbeddingWorkerBridge {
		actualDevice: 'wasm' | 'webgpu' = 'wasm';
		fallbackReason: string | undefined = undefined;
		init = vi.fn(async () => {
			if (mockWorkerConfig.initError) {
				throw mockWorkerConfig.initError;
			}
			this.actualDevice = mockWorkerConfig.actualDevice;
			this.fallbackReason = mockWorkerConfig.fallbackReason;
		});
		embed = vi.fn(async () => {
			if (mockWorkerConfig.warmupFallbackToWasm) {
				this.actualDevice = 'wasm';
				this.fallbackReason = 'warmup-fallback';
			}
			return [[0.1, 0.2]];
		});
		parse = vi.fn().mockResolvedValue('');
		persistCache = vi.fn().mockResolvedValue(undefined);
		terminate = vi.fn();

		constructor() {
			mockCreatedWorkers.push(this);
		}
	},
}));

async function flushMicrotasks(turns = 4): Promise<void> {
	for (let i = 0; i < turns; i++) {
		await Promise.resolve();
	}
}

describe('ragInitializer', () => {
	const origIsMobile = Platform.isMobile;
	const origIsDesktop = Platform.isDesktop;

	let mockPlugin: LuminaPlugin;

	beforeEach(() => {
		vi.clearAllMocks();
		projectIndexCache.destroyAll();
		setIndexingStatus('idle');
		mockUpdateControl.deferNextUpdate = false;
		mockUpdateControl.deferredUpdates.length = 0;
		mockCreatedIndexers.length = 0;
		mockCreatedWorkers.length = 0;
		mockWorkerConfig.actualDevice = 'wasm';
		mockWorkerConfig.fallbackReason = undefined;
		mockWorkerConfig.initError = null;
		mockWorkerConfig.warmupFallbackToWasm = false;

		vi.mocked(resolveLocalInferenceDevice).mockResolvedValue({
			device: 'wasm',
			source: 'forced-wasm',
		});
		vi.mocked(markWebGpuPending).mockReturnValue(true);

		const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as LuminaPlugin['settings'];
		settings.connections.ragEnabled = true;
		settings.projects.list = [
			{
				id: 'default',
				name: 'Default',
				historySubfolder: '',
				ragIncludedPaths: [],
				ragExcludedPaths: [],
				defaultProviderId: '',
				defaultModelId: '',
				systemPromptId: '',
				createdAt: 0,
			},
			{
				id: 'proj-2',
				name: 'Second',
				historySubfolder: '',
				ragIncludedPaths: ['Notes'],
				ragExcludedPaths: [],
				defaultProviderId: '',
				defaultModelId: '',
				systemPromptId: '',
				createdAt: 0,
			},
		];
		settings.projects.activeProjectId = 'default';
		initProjectStore(settings.projects.list, 'default');

		mockPlugin = {
			app: {
				vault: {
					configDir: '.obsidian',
					adapter: Object.assign(new FileSystemAdapter(), {
						getResourcePath: vi.fn(() => ''),
						getBasePath: vi.fn(() => '/test-vault'),
					}),
					getName: () => 'TestVault',
				},
				// Node 테스트 환경에서 caches 미정의 오류를 피하기 위해 마이그레이션 완료 상태로 모킹
				loadLocalStorage: vi.fn((key: string) => (key === 'lumina-cache-cleared-v1.2.3' ? 'true' : null)),
				saveLocalStorage: vi.fn(),
			},
			manifest: { id: 'lumina', dir: '.obsidian/plugins/lumina' },
			settings,
			indexer: null,
			embeddingWorker: null,
			watchManager: {
				clearWatchEvents: vi.fn(),
				registerWatchEvents: vi.fn(),
			},
			saveSettings: vi.fn().mockResolvedValue(undefined),
			refreshSettingTab: vi.fn(),
		} as unknown as LuminaPlugin;
	});

	afterEach(() => {
		mockUpdateControl.deferNextUpdate = false;
		mockUpdateControl.deferredUpdates.length = 0;
		projectIndexCache.destroyAll();
		(Platform as { isMobile: boolean }).isMobile = origIsMobile;
		(Platform as { isDesktop: boolean }).isDesktop = origIsDesktop;
	});

	describe('mobile guards', () => {
		it('모바일 auto 모드에서는 로컬 임베딩 워커 초기화를 차단하되 동기화된 ragEnabled=true는 보존한다', async () => {
			(Platform as { isMobile: boolean }).isMobile = true;
			(Platform as { isDesktop: boolean }).isDesktop = false;
			mockPlugin.settings.connections.embedding = { mode: 'auto', providerId: '', modelId: '' };

			await initEmbeddingWorker(mockPlugin, false, false);

			expect(mockPlugin.embeddingWorker).toBeNull();
			expect(mockPlugin.indexer).toBeNull();
			expect(mockPlugin.settings.connections.ragEnabled).toBe(true);
			expect(get(indexingState).status).toBe('error');
		});

		it('모바일에서 동기화된 데스크탑 로컬 임베딩(ollama)을 custom으로 가리키면 차단한다', async () => {
			(Platform as { isMobile: boolean }).isMobile = true;
			(Platform as { isDesktop: boolean }).isDesktop = false;
			mockPlugin.settings.connections.providers = [
				{ id: 'ol', type: 'ollama', credential: '', baseUrl: 'http://localhost:11434', availableModels: ['nomic-embed-text'], isVerified: true },
			];
			mockPlugin.settings.connections.embedding = { mode: 'custom', providerId: 'ol', modelId: 'nomic-embed-text' };

			await initEmbeddingWorker(mockPlugin, false, false);

			expect(createProvider).not.toHaveBeenCalled();
			expect(mockPlugin.indexer).toBeNull();
			expect(get(indexingState).status).toBe('error');
		});

		it('모바일에서도 검증된 클라우드(OpenAI) 커스텀 임베딩이 설정되면 워커 없이 인덱서를 초기화한다', async () => {
			(Platform as { isMobile: boolean }).isMobile = true;
			(Platform as { isDesktop: boolean }).isDesktop = false;
			mockPlugin.settings.connections.providers = [
				{ id: 'oai', type: 'openai', credential: 'sk-test', availableModels: ['text-embedding-3-small'], isVerified: true },
			];
			mockPlugin.settings.connections.embedding = { mode: 'custom', providerId: 'oai', modelId: 'text-embedding-3-small' };
			mockPlugin.settings.rag.syncMode = 'manual';

			await initEmbeddingWorker(mockPlugin, false, false);

			expect(createProvider).toHaveBeenCalledWith(expect.objectContaining({ id: 'oai', type: 'openai' }));
			expect(mockPlugin.embeddingWorker).toBeNull();
			expect(mockPlugin.indexer).not.toBeNull();
			expect(get(indexingState).status).toBe('ready');
		});

		it('switchProjectIndex는 모바일 auto 모드나 데스크탑 전용 로컬 임베딩 상태에서 워커 오류 없이 조기 반환한다', async () => {
			(Platform as { isMobile: boolean }).isMobile = true;
			(Platform as { isDesktop: boolean }).isDesktop = false;

			mockPlugin.settings.connections.ragEnabled = true;
			mockPlugin.settings.connections.embedding = { mode: 'auto', providerId: '', modelId: '' };

			await switchProjectIndex(mockPlugin, 'proj-2');

			expect(mockPlugin.watchManager.clearWatchEvents).not.toHaveBeenCalled();
			expect(mockPlugin.indexer).toBeNull();
			expect(get(indexingState).status).toBe('idle');
		});
	});

	describe('desktop auto mode & WebGPU lifecycle', () => {
		beforeEach(() => {
			(Platform as { isMobile: boolean }).isMobile = false;
			(Platform as { isDesktop: boolean }).isDesktop = true;
			mockPlugin.settings.connections.embedding = { mode: 'auto', providerId: '', modelId: '' };
		});

		it('isFirstRun=true이면 indexVault를 호출하고 완료 후 watch 이벤트를 등록한다', async () => {
			mockPlugin.settings.rag.syncMode = 'watch';

			await initEmbeddingWorker(mockPlugin, false, true);
			await flushMicrotasks();

			expect(mockCreatedIndexers).toHaveLength(1);
			expect(mockCreatedIndexers[0].indexVault).toHaveBeenCalledTimes(1);
			expect(mockCreatedIndexers[0].updateIndex).not.toHaveBeenCalled();
			expect(mockPlugin.watchManager.registerWatchEvents).toHaveBeenCalledTimes(1);
		});

		it('manual 모드에서는 loadExistingIndex만 호출하고 ready 상태로 전환한다', async () => {
			mockPlugin.settings.rag.syncMode = 'manual';

			await initEmbeddingWorker(mockPlugin, false, false);

			expect(mockCreatedIndexers).toHaveLength(1);
			expect(mockCreatedIndexers[0].loadExistingIndex).toHaveBeenCalledTimes(1);
			expect(mockCreatedIndexers[0].indexVault).not.toHaveBeenCalled();
			expect(mockCreatedIndexers[0].updateIndex).not.toHaveBeenCalled();
			expect(get(indexingState).status).toBe('ready');
			expect(mockPlugin.watchManager.registerWatchEvents).not.toHaveBeenCalled();
		});

		it('WebGPU 워밍업 성공 시 healthy 마커를 기록한다', async () => {
			mockPlugin.settings.rag.syncMode = 'manual';
			mockWorkerConfig.actualDevice = 'webgpu';
			vi.mocked(resolveLocalInferenceDevice).mockResolvedValue({
				device: 'webgpu',
				source: 'auto-whitelisted',
				fingerprint: 'fp-1',
			});
			vi.mocked(markWebGpuPending).mockReturnValue(true);

			await initEmbeddingWorker(mockPlugin, false, false);

			expect(mockCreatedWorkers).toHaveLength(1);
			expect(mockCreatedWorkers[0].embed).toHaveBeenCalledWith(['warmup']);
			expect(markWebGpuHealthy).toHaveBeenCalledWith(mockPlugin.app, 'embedding', 'fp-1');
			expect(markWebGpuTripped).not.toHaveBeenCalled();
		});

		it('WebGPU 워밍업 중 WASM으로 폴백되면 tripped 마커를 기록한다', async () => {
			mockPlugin.settings.rag.syncMode = 'manual';
			mockWorkerConfig.actualDevice = 'webgpu';
			mockWorkerConfig.warmupFallbackToWasm = true;
			vi.mocked(resolveLocalInferenceDevice).mockResolvedValue({
				device: 'webgpu',
				source: 'auto-whitelisted',
				fingerprint: 'fp-1',
			});
			vi.mocked(markWebGpuPending).mockReturnValue(true);

			await initEmbeddingWorker(mockPlugin, false, false);

			expect(mockCreatedWorkers[0].embed).toHaveBeenCalledWith(['warmup']);
			expect(markWebGpuTripped).toHaveBeenCalledWith(mockPlugin.app, 'embedding', 'fp-1', 'warmup-fallback');
			expect(markWebGpuHealthy).not.toHaveBeenCalled();
		});

		it('WebGPU 초기화 시점에 WASM으로 폴백되면 워밍업 없이 tripped 마커를 기록한다', async () => {
			mockPlugin.settings.rag.syncMode = 'manual';
			mockWorkerConfig.actualDevice = 'wasm';
			mockWorkerConfig.fallbackReason = 'no-adapter';
			vi.mocked(resolveLocalInferenceDevice).mockResolvedValue({
				device: 'webgpu',
				source: 'auto-whitelisted',
				fingerprint: 'fp-1',
			});

			await initEmbeddingWorker(mockPlugin, false, false);

			expect(mockCreatedWorkers[0].embed).not.toHaveBeenCalled();
			expect(markWebGpuTripped).toHaveBeenCalledWith(mockPlugin.app, 'embedding', 'fp-1', 'no-adapter');
		});

		it('수동 초기화 중 WebGpuFallbackRequiredError 발생 시 tripped 기록과 ragEnabled=false 롤백을 수행한다', async () => {
			mockWorkerConfig.initError = new WebGpuFallbackRequiredError('gpu lost');
			vi.mocked(resolveLocalInferenceDevice).mockResolvedValue({
				device: 'webgpu',
				source: 'auto-whitelisted',
				fingerprint: 'fp-1',
			});

			await initEmbeddingWorker(mockPlugin, false, false);

			expect(markWebGpuTripped).toHaveBeenCalledWith(mockPlugin.app, 'embedding', 'fp-1', 'gpu lost');
			expect(mockPlugin.embeddingWorker).toBeNull();
			expect(mockPlugin.settings.connections.ragEnabled).toBe(false);
			expect(mockPlugin.saveSettings).toHaveBeenCalledTimes(1);
			expect(mockPlugin.refreshSettingTab).toHaveBeenCalledTimes(1);
			expect(get(indexingState).status).toBe('error');
		});

		it('시작 시(isStartup=true) 일반 오류 발생 시 pending 마커를 롤백하고 ragEnabled=true를 유지한다', async () => {
			mockWorkerConfig.initError = new Error('network timeout');
			vi.mocked(resolveLocalInferenceDevice).mockResolvedValue({
				device: 'webgpu',
				source: 'auto-whitelisted',
				fingerprint: 'fp-1',
			});

			await initEmbeddingWorker(mockPlugin, true, false);

			expect(rollbackWebGpuPending).toHaveBeenCalledWith(mockPlugin.app, 'embedding');
			expect(markWebGpuTripped).not.toHaveBeenCalled();
			expect(mockPlugin.embeddingWorker).toBeNull();
			expect(mockPlugin.settings.connections.ragEnabled).toBe(true);
			expect(mockPlugin.saveSettings).not.toHaveBeenCalled();
			expect(get(indexingState).status).toBe('error');
		});
	});

	describe('indexing race conditions & syncMode changes', () => {
		beforeEach(() => {
			(Platform as { isMobile: boolean }).isMobile = false;
			(Platform as { isDesktop: boolean }).isDesktop = true;
			mockPlugin.settings.connections.ragEnabled = true;
			mockPlugin.settings.connections.embedding = { mode: 'auto', providerId: '', modelId: '' };
			mockPlugin.settings.rag.syncMode = 'watch';
		});

		it('switchProjectIndex 백그라운드 인덱싱이 완료되기 전에 다른 프로젝트로 전환되면 watch 이벤트를 재등록하지 않는다', async () => {
			mockPlugin.embeddingWorker = {
				embed: vi.fn().mockResolvedValue([[0.1, 0.2]]),
				parse: vi.fn().mockResolvedValue(''),
				persistCache: vi.fn().mockResolvedValue(undefined),
				terminate: vi.fn(),
			} as unknown as LuminaPlugin['embeddingWorker'];

			// 기존 default 인덱서를 캐시에 등록
			const defaultIndexer = { indexedFileCount: 5, destroy: vi.fn() } as unknown as NonNullable<LuminaPlugin['indexer']>;
			projectIndexCache.set('default', defaultIndexer, 'default');
			mockPlugin.indexer = defaultIndexer;

			// proj-2의 updateIndex 1회만 지연되도록 명시적 플래그 설정
			mockUpdateControl.deferNextUpdate = true;
			await switchProjectIndex(mockPlugin, 'proj-2');
			expect(mockPlugin.indexer).not.toBe(defaultIndexer);
			expect(mockUpdateControl.deferredUpdates).toHaveLength(1);
			const staleUpdate = mockUpdateControl.deferredUpdates.pop();

			// proj-2 인덱싱 완료 전에 default 프로젝트로 복귀
			vi.mocked(mockPlugin.watchManager.registerWatchEvents).mockClear();
			await switchProjectIndex(mockPlugin, 'default');
			expect(mockPlugin.indexer).toBe(defaultIndexer);
			expect(mockPlugin.watchManager.registerWatchEvents).toHaveBeenCalledTimes(1);

			// 지연되었던 proj-2의 updateIndex가 뒤늦게 완료되어도 registerWatchEvents를 다시 호출하지 않아야 함
			vi.mocked(mockPlugin.watchManager.registerWatchEvents).mockClear();
			staleUpdate?.resolve();
			await flushMicrotasks();
			expect(mockPlugin.watchManager.registerWatchEvents).not.toHaveBeenCalled();
		});

		it('initEmbeddingWorker 백그라운드 인덱싱 중 다른 인덱서로 교체되면 완료/실패 시 상태와 watch 이벤트를 건드리지 않는다', async () => {
			// 완료 경합 시나리오
			mockUpdateControl.deferNextUpdate = true;
			await initEmbeddingWorker(mockPlugin, false, false);
			expect(mockUpdateControl.deferredUpdates).toHaveLength(1);
			const staleResolve = mockUpdateControl.deferredUpdates.pop();

			const replacementIndexer = { indexedFileCount: 10, destroy: vi.fn() } as unknown as NonNullable<LuminaPlugin['indexer']>;
			mockPlugin.indexer = replacementIndexer;

			staleResolve?.resolve();
			await flushMicrotasks();
			expect(mockPlugin.watchManager.registerWatchEvents).not.toHaveBeenCalled();

			// 실패 경합 시나리오
			setIndexingStatus('ready');
			mockUpdateControl.deferNextUpdate = true;
			await initEmbeddingWorker(mockPlugin, false, false);
			expect(mockUpdateControl.deferredUpdates).toHaveLength(1);
			const staleReject = mockUpdateControl.deferredUpdates.pop();

			mockPlugin.indexer = replacementIndexer;
			staleReject?.reject(new Error('stale index error'));
			await flushMicrotasks();
			expect(get(indexingState).status).not.toBe('error');
			expect(mockPlugin.watchManager.registerWatchEvents).not.toHaveBeenCalled();
		});

		it('initEmbeddingWorker 인덱싱 도중 syncMode가 manual로 변경되면 완료 시 watch 이벤트를 등록하지 않는다', async () => {
			mockUpdateControl.deferNextUpdate = true;
			await initEmbeddingWorker(mockPlugin, false, false);
			expect(mockUpdateControl.deferredUpdates).toHaveLength(1);
			const deferred = mockUpdateControl.deferredUpdates.pop();

			// 인덱싱 완료 전에 watch → manual 전환
			mockPlugin.settings.rag.syncMode = 'manual';
			deferred?.resolve();
			await flushMicrotasks();

			expect(mockPlugin.watchManager.registerWatchEvents).not.toHaveBeenCalled();
		});

		it('switchProjectIndex 인덱싱 도중 syncMode가 manual로 변경되면 완료 시 watch 이벤트를 등록하지 않는다', async () => {
			mockPlugin.embeddingWorker = {
				embed: vi.fn().mockResolvedValue([[0.1, 0.2]]),
				parse: vi.fn().mockResolvedValue(''),
				persistCache: vi.fn().mockResolvedValue(undefined),
				terminate: vi.fn(),
			} as unknown as LuminaPlugin['embeddingWorker'];

			mockUpdateControl.deferNextUpdate = true;
			await switchProjectIndex(mockPlugin, 'proj-2');
			expect(mockUpdateControl.deferredUpdates).toHaveLength(1);
			const deferred = mockUpdateControl.deferredUpdates.pop();

			// 인덱싱 완료 전에 watch → manual 전환
			mockPlugin.settings.rag.syncMode = 'manual';
			deferred?.resolve();
			await flushMicrotasks();

			expect(mockPlugin.watchManager.registerWatchEvents).not.toHaveBeenCalled();
		});
	});
});

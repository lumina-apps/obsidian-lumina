/**
 * RAG 임베딩 워커 + 인덱서 초기화 모듈.
 * 임베딩 워커(auto/custom) 초기화, VaultIndexer 생성, 동기화 모드(watch/on-start/manual) 처리를 담당합니다.
 * 프로젝트별 인덱서 hot-swap을 지원합니다.
 */

import { Notice, Platform } from 'obsidian';
import { t } from '../../shared/locales/helpers';
import { createProvider } from '../../core/llm-providers';
import { EmbeddingWorkerBridge } from './workerBridge';
import { getModelCacheDir, getVaultId } from './storage';
import { VaultIndexer } from './indexer';
import { EmbeddingStore } from './embeddingStore';
import { DocumentParserRouter } from './parsers/DocumentParserRouter';
import { setIndexingStatus } from '../../core/store/ragStore';
import { projectIndexCache } from './projectIndexCache';
import { getActiveProject } from '../../core/store/projectStore';
import { debugLogger } from '../../shared/debugLogger';
import { normalizeError } from '../../shared/utils/errorUtils';
import { normalizeHistoryRootPath } from '../../shared/utils/historyPathUtils';
import { getEffectiveSkillExcludedPaths } from '../../core/skills/skillSettings';
import { getEffectiveMemoryExcludedPaths } from '../../core/memory/memorySettings';
import type { LLMProviderConfig, LocalInferenceDevice } from '../../shared/types/settings.types';
import type { ProjectConfig } from '../../shared/types/project.types';
import {
	isWebGpuRuntimeError,
	WebGpuFallbackRequiredError,
} from '../../shared/utils/webgpuUtils';
import {
	markWebGpuHealthy,
	markWebGpuPending,
	markWebGpuTripped,
	resolveLocalInferenceDevice,
	rollbackWebGpuPending,
} from '../../core/inference/webgpuGuard';
import {
	DEFAULT_EMBEDDING_MODEL,
	isProviderSupportedOnCurrentPlatform,
	isRagEffectiveOnCurrentPlatform,
} from '../../shared/utils/modelUtils';
import { clearContextResultCache } from './utils/discoveryContext';
import type LuminaPlugin from '../../main';

export { DEFAULT_EMBEDDING_MODEL };

/** 진행 중인 초기화/전환 작업 세대 카운터 (중복 실행·경합 덮어쓰기 방지) */
let initGeneration = 0;
let switchGeneration = 0;

/** 진행 중인 임베딩 워커 초기화 및 프로젝트 인덱스 전환 작업을 무효화합니다. */
export function cancelPendingRagOperations(): void {
	initGeneration++;
	switchGeneration++;
}

/** RAG 비활성화 또는 플랫폼 미지원 전환 시 진행 중 초기화·캐시·감시기·인덱서·워커를 일괄 정리합니다. */
export function shutdownRagRuntime(plugin: LuminaPlugin): void {
	cancelPendingRagOperations();
	clearContextResultCache();
	plugin.watchManager?.clearWatchEvents?.();
	projectIndexCache.destroyAll();
	if (plugin.indexer) {
		plugin.indexer.destroy();
		plugin.indexer = null;
	}
	if (plugin.embeddingWorker) {
		plugin.embeddingWorker.terminate();
		plugin.embeddingWorker = null;
	}
	setIndexingStatus('idle');
}

/** 기존 활성 인덱서/워커/캐시/watch 리소스를 정리합니다. */
function teardownActiveRuntime(plugin: LuminaPlugin): void {
	projectIndexCache.destroyAll();
	if (plugin.indexer) {
		plugin.indexer.destroy();
		plugin.indexer = null;
	}
	if (plugin.embeddingWorker) {
		plugin.embeddingWorker.terminate();
		plugin.embeddingWorker = null;
	}
	plugin.watchManager.clearWatchEvents();
}

/** 커스텀 프로바이더 기반 임베딩 함수를 생성합니다 (플랫폼 미지원 시 예외 발생). */
function createCustomEmbedFn(
	providerConfig: LLMProviderConfig,
	modelName: string,
): (texts: string[], signal?: AbortSignal) => Promise<number[][]> {
	// 모바일에서는 데스크탑 전용 로컬 임베딩 프로바이더(Ollama/LM Studio 등) 차단
	if (!isProviderSupportedOnCurrentPlatform(providerConfig.type)) {
		throw new Error(t('settings.connections.customEmbedding.mobileWarn'));
	}
	const provider = createProvider(providerConfig);
	return (texts: string[], signal?: AbortSignal) => provider.embed(texts, { model: modelName, signal });
}

interface LocalWorkerInitState {
	activeLocalDevice: LocalInferenceDevice;
	activeWebGpuFingerprint: string | undefined;
	worker: EmbeddingWorkerBridge | null;
}

/**
 * 로컬 WASM/WebGPU 임베딩 워커를 초기화하고 WebGPU 워밍업 및 크래시 가드 마커를 갱신합니다.
 */
async function initLocalEmbeddingWorker(
	plugin: LuminaPlugin,
	modelName: string,
	isStartup: boolean,
	isStale: () => boolean,
	progressNotice: Notice | null,
	state: LocalWorkerInitState,
): Promise<EmbeddingWorkerBridge | null> {
	const cacheDir = getModelCacheDir(plugin.app);

	if (!plugin.app.loadLocalStorage('lumina-cache-cleared-v1.2.3')) {
		try {
			await caches.delete('transformers-cache');
			plugin.app.saveLocalStorage('lumina-cache-cleared-v1.2.3', 'true');
			debugLogger.logSystem('rag', 'Cleared transformers-cache for migration');
		} catch (e) {
			debugLogger.logError('rag', normalizeError(e, `Failed to clear transformers-cache: ${e}`));
		}
		if (isStale()) return null;
	}

	const localWorker = new EmbeddingWorkerBridge();
	state.worker = localWorker;

	// 로컬에 WASM 파일 우선, 없으면 Worker에서 CDN 폴백
	const pluginDir = plugin.app.vault.adapter.getResourcePath(plugin.manifest.dir || '');

	let isModelLoading = true;
	const devicePref = plugin.settings.connections.localEmbeddingDevice ?? 'auto';
	const resolved = await resolveLocalInferenceDevice(plugin.app, devicePref, 'embedding');
	if (isStale()) return null;

	const localDevice = resolved.device;
	state.activeLocalDevice = localDevice;
	state.activeWebGpuFingerprint = resolved.fingerprint;
	let needsWarmup = false;
	if (localDevice === 'webgpu' && state.activeWebGpuFingerprint) {
		needsWarmup = markWebGpuPending(plugin.app, 'embedding', state.activeWebGpuFingerprint);
	}
	const fingerprintForFallback = state.activeWebGpuFingerprint;

	try {
		await localWorker.init(
			modelName,
			cacheDir,
			pluginDir,
			(progress, _status) => {
				if (!isModelLoading || isStale()) return;
				const pct = Math.round(progress * 100);
				if (!isStartup) progressNotice?.setMessage(t('settings.rag.init.loadingProgress', { pct }));
				setIndexingStatus('loading-model', { progressPct: pct });
			},
			localDevice,
			(reason) => {
				if (isStale()) return;
				if (fingerprintForFallback) {
					markWebGpuTripped(plugin.app, 'embedding', fingerprintForFallback, reason);
				}
			},
		);
	} finally {
		isModelLoading = false;
	}
	if (isStale()) return null;

	if (localDevice === 'webgpu' && localWorker.actualDevice === 'webgpu' && state.activeWebGpuFingerprint) {
		if (needsWarmup) {
			// 최초 실행 또는 환경 변경 시 초경량 워밍업 추론 성공 여부를 확인한 뒤 healthy 확정
			await localWorker.embed(['warmup']);
			if (isStale()) return null;
			if (localWorker.actualDevice === 'webgpu') {
				markWebGpuHealthy(plugin.app, 'embedding', state.activeWebGpuFingerprint);
			} else {
				markWebGpuTripped(
					plugin.app,
					'embedding',
					state.activeWebGpuFingerprint,
					localWorker.fallbackReason ?? 'warmup-fallback',
				);
			}
		}
	} else if (localDevice === 'webgpu' && localWorker.actualDevice === 'wasm') {
		if (state.activeWebGpuFingerprint) {
			markWebGpuTripped(
				plugin.app,
				'embedding',
				state.activeWebGpuFingerprint,
				localWorker.fallbackReason ?? 'init-fallback',
			);
		}
		debugLogger.logWarn(
			'rag',
			`WebGPU embedding unavailable; using CPU(WASM) fallback (${localWorker.fallbackReason ?? 'unknown'})`,
		);
		if (!isStartup) {
			new Notice(t('settings.connections.localEmbeddingWebgpu.fallbackNotice'), 5000);
		}
	}

	return localWorker;
}

/**
 * 프로젝트별 EmbeddingStore를 초기화하고 VaultIndexer를 생성해 캐시에 등록합니다.
 */
async function createAndCacheProjectIndexer(
	plugin: LuminaPlugin,
	project: ProjectConfig,
	modelName: string,
	embedFn: (texts: string[], signal?: AbortSignal) => Promise<number[][]>,
	isStale: () => boolean,
	cacheActiveProjectId?: string,
	onStoreCreated?: (store: EmbeddingStore | null) => void,
): Promise<VaultIndexer | null> {
	const vaultId = getVaultId(plugin.app);
	const embeddingStore = new EmbeddingStore(project.id, vaultId);
	onStoreCreated?.(embeddingStore);
	await embeddingStore.init(modelName, project.id, vaultId);
	if (isStale()) {
		embeddingStore.close();
		onStoreCreated?.(null);
		return null;
	}
	onStoreCreated?.(null);

	const activeWorker = plugin.embeddingWorker;
	const indexer = new VaultIndexer({
		app: plugin.app,
		embedFn,
		parseBinaryFn: (buffer, ext) => DocumentParserRouter.parseBinary(buffer, ext),
		settings: plugin.settings.rag,
		includedPaths: project.ragIncludedPaths,
		excludedPaths: project.ragExcludedPaths,
		chatHistoryPath: normalizeHistoryRootPath(plugin.settings.chat.historyPath),
		skillExcludedPaths: getEffectiveSkillExcludedPaths(plugin.settings.skills),
		memoryExcludedPaths: getEffectiveMemoryExcludedPaths(plugin.settings.memory),
		modelName,
		projectId: project.id,
		embeddingStore,
		persistCacheFn: activeWorker ? () => activeWorker.persistCache() : undefined,
	});

	plugin.indexer = indexer;
	projectIndexCache.set(project.id, indexer, cacheActiveProjectId);
	return indexer;
}

/**
 * 현재 `syncMode`(watch / on-start / manual)에 따라 인덱서를 실행하거나 기존 인덱스를 로드합니다.
 */
async function startIndexerBySyncMode(
	plugin: LuminaPlugin,
	targetIndexer: VaultIndexer,
	options: {
		isFirstRun: boolean;
		isStartup: boolean;
		isStale: () => boolean;
		showManualNotice: boolean;
		formatIndexError?: boolean;
	},
): Promise<void> {
	const { syncMode } = plugin.settings.rag;

	if (syncMode === 'watch' || syncMode === 'on-start') {
		if (!options.isStartup || options.isFirstRun) {
			new Notice(t('settings.rag.init.indexingVault'), 2000);
		}

		// 최초 실행 시 전체 인덱싱, 아니면 증분 업데이트
		const indexPromise = options.isFirstRun ? targetIndexer.indexVault() : targetIndexer.updateIndex();

		indexPromise
			.then(() => {
				if (plugin.indexer !== targetIndexer) return;
				const failedCount = targetIndexer.failedFilesCount ?? 0;
				if (failedCount === 0 && (!options.isStartup || options.isFirstRun)) {
					new Notice(t('settings.rag.init.ready'), 3000);
				}
			})
			.catch((err: Error) => {
				if (plugin.indexer !== targetIndexer) return;
				setIndexingStatus('error', { errorMessage: err.message });
				new Notice(t('settings.rag.init.indexFail', { error: err.message }), 5000);
				if (options.formatIndexError) {
					debugLogger.logError('rag', normalizeError(err, `인덱싱 실패: ${err}`));
				} else {
					debugLogger.logError('rag', err);
				}
			})
			.finally(() => {
				// 활성 인덱서가 이미 다른 프로젝트로 전환된 경우 기존 watch 디바운스 타이머를 덮어쓰지 않음
				if (plugin.indexer !== targetIndexer) return;
				// watch 모드: 초기 인덱싱 완료 후 파일 변경 이벤트 등록
				if (plugin.settings.rag.syncMode === 'watch') {
					plugin.watchManager.registerWatchEvents();
				}
			});
		return;
	}

	// manual 모드: 디스크에 저장된 인덱스가 있으면 로드한 뒤 ready 상태로 설정
	await targetIndexer.loadExistingIndex().catch((err: unknown) => {
		debugLogger.logError('rag', normalizeError(err, `manual 모드 기존 인덱스 로드 실패: ${err}`));
	});
	if (options.isStale() || plugin.indexer !== targetIndexer) return;
	setIndexingStatus('ready', {
		totalFiles: targetIndexer.indexedFileCount,
		processedFiles: targetIndexer.indexedFileCount,
		failedFilesCount: targetIndexer.failedFilesCount ?? 0,
		failedFilePaths: targetIndexer.failedFilePaths ? [...targetIndexer.failedFilePaths].slice(0, 20) : [],
		needsReindexReason: targetIndexer.getNeedsReindexReason?.() ?? null,
	});
	if (options.showManualNotice && !options.isStartup) {
		new Notice(t('settings.rag.init.readyManual'), 3000);
	}
}

/**
 * RAG 임베딩 워커 초기화 후 VaultIndexer를 생성하여 인덱싱을 시작합니다.
 * 초기 실행 시 호출됩니다. 프로젝트 전환은 switchProjectIndex()를 사용하세요.
 */
export async function initEmbeddingWorker(
	plugin: LuminaPlugin,
	isStartup: boolean = false,
	isFirstRun: boolean = false,
): Promise<void> {
	const myInitGen = ++initGeneration;
	switchGeneration++;
	const isStale = (): boolean => myInitGen !== initGeneration;

	teardownActiveRuntime(plugin);

	const { embedding, providers } = plugin.settings.connections;
	let progressNotice: Notice | null = null;
	const workerState: LocalWorkerInitState = {
		activeLocalDevice: 'wasm',
		activeWebGpuFingerprint: undefined,
		worker: null,
	};
	let localEmbeddingStore: EmbeddingStore | null = null;

	const cleanupLocalResources = (): void => {
		progressNotice?.hide();
		progressNotice = null;
		if (workerState.worker) {
			workerState.worker.terminate();
			workerState.worker = null;
		}
		if (localEmbeddingStore) {
			localEmbeddingStore.close();
			localEmbeddingStore = null;
		}
	};

	try {
		if (!isStartup) {
			progressNotice = new Notice(t('settings.rag.init.loadingModel'), 0);
		}
		setIndexingStatus('loading-model');

		let embedFn: (texts: string[], signal?: AbortSignal) => Promise<number[][]>;
		let modelName = DEFAULT_EMBEDDING_MODEL;

		const hasCustom = embedding.mode === 'custom' && embedding.providerId && embedding.modelId;
		const providerConfig = hasCustom ? providers.find(p => p.id === embedding.providerId) : undefined;

		if (hasCustom && !providerConfig) {
			if (Platform.isMobile) {
				throw new Error(t('uiMessages.errMobileAuto'));
			}
			debugLogger.logWarn('rag', `임베딩 프로바이더(${embedding.providerId})를 찾을 수 없어 auto 모드로 폴백합니다.`);
			embedding.mode = 'auto';
			embedding.providerId = '';
			embedding.modelId = '';
			try {
				await plugin.saveSettings();
			} catch (e) {
				debugLogger.logError('rag', normalizeError(e, `Failed to save settings during fallback: ${e}`));
			}
			if (isStale()) {
				cleanupLocalResources();
				return;
			}
		}

		if (providerConfig && embedding.modelId) {
			modelName = embedding.modelId;
			embedFn = createCustomEmbedFn(providerConfig, modelName);
			progressNotice?.setMessage(t('settings.rag.init.cloudSuccess'));
		} else {
			if (Platform.isMobile) {
				throw new Error(t('uiMessages.errMobileAuto'));
			}
			modelName = DEFAULT_EMBEDDING_MODEL;
			const worker = await initLocalEmbeddingWorker(
				plugin,
				modelName,
				isStartup,
				isStale,
				progressNotice,
				workerState,
			);
			if (!worker) {
				cleanupLocalResources();
				return;
			}
			plugin.embeddingWorker = worker;
			workerState.worker = null;
			embedFn = (texts: string[]) => {
				if (!worker) throw new Error('임베딩 워커가 종료되었습니다.');
				return worker.embed(texts);
			};
		}

		progressNotice?.hide();
		progressNotice = null;

		const activeProject = getActiveProject();
		debugLogger.logSystem('rag', `initEmbeddingWorker: Creating VaultIndexer for project '${activeProject.id}'. Included: ${JSON.stringify(activeProject.ragIncludedPaths)}, Excluded: ${JSON.stringify(activeProject.ragExcludedPaths)}`);

		const targetIndexer = await createAndCacheProjectIndexer(
			plugin,
			activeProject,
			modelName,
			embedFn,
			isStale,
			undefined,
			(store) => { localEmbeddingStore = store; },
		);
		if (!targetIndexer) {
			cleanupLocalResources();
			return;
		}

		await startIndexerBySyncMode(plugin, targetIndexer, {
			isFirstRun,
			isStartup,
			isStale,
			showManualNotice: true,
			formatIndexError: true,
		});
	} catch (err) {
		if (isStale()) {
			// 구 세대 초기화 실패가 새 정상 워커나 설정 상태를 오염시키지 않도록 로컬 리소스만 정리
			cleanupLocalResources();
			return;
		}
		if (workerState.activeLocalDevice === 'webgpu' && workerState.activeWebGpuFingerprint) {
			if (err instanceof WebGpuFallbackRequiredError || isWebGpuRuntimeError(err)) {
				markWebGpuTripped(
					plugin.app,
					'embedding',
					workerState.activeWebGpuFingerprint,
					err instanceof Error ? err.message : String(err),
				);
			} else {
				rollbackWebGpuPending(plugin.app, 'embedding');
			}
		}
		cleanupLocalResources();
		setIndexingStatus('error', { errorMessage: (err as Error).message });
		new Notice(t('settings.rag.init.initFail', { error: (err as Error).message }), 5000);
		debugLogger.logError('rag', normalizeError(err, `embedding worker init failed: ${err}`));
		plugin.embeddingWorker?.terminate();
		plugin.embeddingWorker = null;
		// 시작 시 또는 모바일 환경에서는 동기화된 데스크탑 ragEnabled 설정을 덮어쓰지 않고 오류 상태만 표시
		if (plugin.settings.connections.ragEnabled && !isStartup && !Platform.isMobile) {
			plugin.settings.connections.ragEnabled = false;
			await plugin.saveSettings();
			plugin.refreshSettingTab();
		}
	}
}

/**
 * 프로젝트 전환 시 인덱서를 hot-swap합니다.
 * - 캐시에 대상 프로젝트 인덱서가 있으면 즉시 교체 (재인덱싱 없음)
 * - 없으면 새 인덱서 생성 후 인덱싱 시작
 *
 * 전제 조건: projectStore의 activeProjectId가 이미 newProjectId로 업데이트된 상태.
 */
export async function switchProjectIndex(
	plugin: LuminaPlugin,
	newProjectId: string,
): Promise<void> {
	// 모바일 auto 또는 데스크탑 전용 로컬 임베딩 상태에서는 프로젝트 전환 시 워커 초기화를 시도하지 않음
	if (!isRagEffectiveOnCurrentPlatform(plugin.settings.connections)) return;

	const myInitGen = initGeneration;
	const mySwitchGen = ++switchGeneration;
	const isStale = (): boolean =>
		myInitGen !== initGeneration
		|| mySwitchGen !== switchGeneration
		|| getActiveProject().id !== newProjectId;

	// 현재 인덱서 watch 이벤트 해제
	plugin.watchManager.clearWatchEvents();

	// 캐시에서 대상 프로젝트 인덱서 조회 (파괴된 인스턴스는 폐기 후 재 생성)
	const cached = projectIndexCache.get(newProjectId);
	if (cached && !cached.isDestroyed) {
		// hot-swap: 캐시 히트
		plugin.indexer = cached;
		if (cached.indexing) {
			// 백그라운드 인덱싱이 진행 중이면 ready로 덮어쓰지 않고 진행 상태 유지 (완료 시 watch 등록)
			setIndexingStatus('indexing');
			debugLogger.logSystem('rag', `Project index hot-swap: ${newProjectId} (cached, indexing in progress)`);
			return;
		}
		if (cached.lastIndexError) {
			setIndexingStatus('error', { errorMessage: cached.lastIndexError });
			debugLogger.logSystem('rag', `Project index hot-swap: ${newProjectId} (cached, error state)`);
			return;
		}
		setIndexingStatus('ready', {
			totalFiles: cached.indexedFileCount,
			processedFiles: cached.indexedFileCount,
			failedFilesCount: cached.failedFilesCount ?? 0,
			failedFilePaths: cached.failedFilePaths ? [...cached.failedFilePaths].slice(0, 20) : [],
			needsReindexReason: cached.getNeedsReindexReason?.() ?? null,
		});
		debugLogger.logSystem('rag', `Project index hot-swap: ${newProjectId} (cached)`);

		// watch 모드면 이벤트 재등록
		if (plugin.settings.rag.syncMode === 'watch') {
			plugin.watchManager.registerWatchEvents();
		}
		return;
	}
	if (cached?.isDestroyed) {
		projectIndexCache.delete(newProjectId);
	}

	// 캐시 미스: 새 인덱서 생성
	// embeddingWorker가 있으면 재사용, 없으면 전체 초기화
	if (!plugin.embeddingWorker && plugin.settings.connections.embedding.mode !== 'custom') {
		await initEmbeddingWorker(plugin, false, false);
		return;
	}

	const { embedding, providers } = plugin.settings.connections;
	let embedFn: (texts: string[], signal?: AbortSignal) => Promise<number[][]>;
	let modelName = DEFAULT_EMBEDDING_MODEL;

	if (embedding.mode === 'custom' && embedding.providerId && embedding.modelId) {
		const providerConfig = providers.find(p => p.id === embedding.providerId);
		if (providerConfig && isProviderSupportedOnCurrentPlatform(providerConfig.type)) {
			modelName = embedding.modelId;
			embedFn = createCustomEmbedFn(providerConfig, modelName);
		} else {
			if (Platform.isMobile) {
				plugin.indexer = null;
				setIndexingStatus('error', { errorMessage: t('settings.connections.customEmbedding.mobileWarn') });
				return;
			}
			debugLogger.logWarn('rag', `switchProjectIndex: 임베딩 프로바이더(${embedding.providerId})를 찾을 수 없어 auto 워커로 폴백합니다.`);
			const worker = plugin.embeddingWorker;
			if (!worker) {
				await initEmbeddingWorker(plugin, false, false);
				return;
			}
			embedFn = (texts: string[]) => worker.embed(texts);
		}
	} else {
		const worker = plugin.embeddingWorker;
		if (!worker) {
			if (Platform.isMobile) {
				plugin.indexer = null;
				setIndexingStatus('error', { errorMessage: t('uiMessages.errMobileAuto') });
				return;
			}
			await initEmbeddingWorker(plugin, false, false);
			return;
		}
		embedFn = (texts: string[]) => worker.embed(texts);
	}

	const project = plugin.settings.projects.list.find(p => p.id === newProjectId) ?? getActiveProject();
	debugLogger.logSystem('rag', `switchProjectIndex: Cache miss for '${newProjectId}'. Current active project in store is '${project.id}'. Included: ${JSON.stringify(project.ragIncludedPaths)}, Excluded: ${JSON.stringify(project.ragExcludedPaths)}`);

	const newIndexer = await createAndCacheProjectIndexer(
		plugin,
		project,
		modelName,
		embedFn,
		isStale,
		newProjectId,
	);
	if (!newIndexer) return;

	await startIndexerBySyncMode(plugin, newIndexer, {
		isFirstRun: false,
		isStartup: false,
		isStale,
		showManualNotice: false,
		formatIndexError: false,
	});
}

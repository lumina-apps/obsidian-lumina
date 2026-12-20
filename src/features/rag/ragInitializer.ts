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
import type { LocalInferenceDevice } from '../../shared/types/settings.types';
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
	isProviderSupportedOnCurrentPlatform,
	isRagEffectiveOnCurrentPlatform,
} from '../../shared/utils/modelUtils';
import type LuminaPlugin from '../../main';

/** 기본 임베딩 모델 (auto 모드). 다국어 지원. */
export const DEFAULT_EMBEDDING_MODEL = 'ibm-granite/granite-embedding-97m-multilingual-r2';



/**
 * RAG 임베딩 워커 초기화 후 VaultIndexer를 생성하여 인덱싱을 시작합니다.
 * 초기 실행 시 호출됩니다. 프로젝트 전환은 switchProjectIndex()를 사용하세요.
 */
export async function initEmbeddingWorker(
	plugin: LuminaPlugin,
	isStartup: boolean = false,
	isFirstRun: boolean = false,
): Promise<void> {
	// 기존에 실행 중인 워커 및 캐시된 인덱서가 있으면 먼저 정리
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

	const { embedding, providers } = plugin.settings.connections;
	let progressNotice: Notice | null = null;
	let activeLocalDevice: LocalInferenceDevice = 'wasm';
	let activeWebGpuFingerprint: string | undefined;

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
		}

		if (providerConfig && embedding.modelId) {
			// 모바일에서는 데스크탑 전용 로컬 임베딩 프로바이더(Ollama/LM Studio 등) 차단
			if (!isProviderSupportedOnCurrentPlatform(providerConfig.type)) {
				throw new Error(t('settings.connections.customEmbedding.mobileWarn'));
			}
			modelName = embedding.modelId;
			const provider = createProvider(providerConfig);
			embedFn = (texts: string[], signal?: AbortSignal) => provider.embed(texts, { model: modelName, signal });
			progressNotice?.setMessage(t('settings.rag.init.cloudSuccess'));
		} else {
			if (Platform.isMobile) {
				throw new Error(t('uiMessages.errMobileAuto'));
			}
			modelName = DEFAULT_EMBEDDING_MODEL;
			const cacheDir = getModelCacheDir(plugin.app);

			if (!plugin.app.loadLocalStorage('lumina-cache-cleared-v1.2.3')) {
				try {
					await caches.delete('transformers-cache');
					plugin.app.saveLocalStorage('lumina-cache-cleared-v1.2.3', 'true');
					debugLogger.logSystem('rag', 'Cleared transformers-cache for migration');
				} catch (e) {
					debugLogger.logError('rag', normalizeError(e, `Failed to clear transformers-cache: ${e}`));
				}
			}

			plugin.embeddingWorker = new EmbeddingWorkerBridge();

			// 로컬에 WASM 파일 우선, 없으면 Worker에서 CDN 폴백
			const pluginDir = plugin.app.vault.adapter.getResourcePath(plugin.manifest.dir || '');

			let isModelLoading = true;
			const devicePref = plugin.settings.connections.localEmbeddingDevice ?? 'auto';
			const resolved = await resolveLocalInferenceDevice(plugin.app, devicePref, 'embedding');
			const localDevice = resolved.device;
			activeLocalDevice = localDevice;
			activeWebGpuFingerprint = resolved.fingerprint;
			let needsWarmup = false;
			if (localDevice === 'webgpu' && activeWebGpuFingerprint) {
				needsWarmup = markWebGpuPending(plugin.app, 'embedding', activeWebGpuFingerprint);
			}
			const fingerprintForFallback = activeWebGpuFingerprint;

			try {
				await plugin.embeddingWorker.init(
					modelName,
					cacheDir,
					pluginDir,
					(progress, _status) => {
						if (!isModelLoading) return;
						const pct = Math.round(progress * 100);
						if (!isStartup) progressNotice?.setMessage(t('settings.rag.init.loadingProgress', { pct: pct }));
						setIndexingStatus('loading-model', { progressPct: pct });
					},
					localDevice,
					(reason) => {
						if (fingerprintForFallback) {
							markWebGpuTripped(plugin.app, 'embedding', fingerprintForFallback, reason);
						}
					},
				);
			} finally {
				isModelLoading = false;
			}
			if (localDevice === 'webgpu' && plugin.embeddingWorker.actualDevice === 'webgpu' && activeWebGpuFingerprint) {
				if (needsWarmup) {
					// 최초 실행 또는 환경 변경 시 초경량 워밍업 추론 성공 여부를 확인한 뒤 healthy 확정
					await plugin.embeddingWorker.embed(['warmup']);
					if (plugin.embeddingWorker.actualDevice === 'webgpu') {
						markWebGpuHealthy(plugin.app, 'embedding', activeWebGpuFingerprint);
					} else {
						markWebGpuTripped(
							plugin.app,
							'embedding',
							activeWebGpuFingerprint,
							plugin.embeddingWorker.fallbackReason ?? 'warmup-fallback',
						);
					}
				}
			} else if (localDevice === 'webgpu' && plugin.embeddingWorker.actualDevice === 'wasm') {
				if (activeWebGpuFingerprint) {
					markWebGpuTripped(
						plugin.app,
						'embedding',
						activeWebGpuFingerprint,
						plugin.embeddingWorker.fallbackReason ?? 'init-fallback',
					);
				}
				debugLogger.logWarn(
					'rag',
					`WebGPU embedding unavailable; using CPU(WASM) fallback (${plugin.embeddingWorker.fallbackReason ?? 'unknown'})`,
				);
				if (!isStartup) {
					new Notice(t('settings.connections.localEmbeddingWebgpu.fallbackNotice'), 5000);
				}
			}
			const worker = plugin.embeddingWorker;
			embedFn = (texts: string[]) => {
				if (!worker) throw new Error('임베딩 워커가 종료되었습니다.');
				return worker.embed(texts);
			};
		}

		progressNotice?.hide();

		// 활성 프로젝트 RAG 설정 적용
		const ragSettings = plugin.settings.rag;
		const activeProject = getActiveProject();

		// IndexedDB 임베딩 저장소 초기화 (볼트 및 프로젝트별 격리)
		const vaultId = getVaultId(plugin.app);
		const embeddingStore = new EmbeddingStore(activeProject.id, vaultId);
		await embeddingStore.init(modelName, activeProject.id, vaultId);

		debugLogger.logSystem('rag', `initEmbeddingWorker: Creating VaultIndexer for project '${activeProject.id}'. Included: ${JSON.stringify(activeProject.ragIncludedPaths)}, Excluded: ${JSON.stringify(activeProject.ragExcludedPaths)}`);

		// 인덱서 생성 (modelName + projectId 전달로 프로젝트별 인덱스 분리)
		plugin.indexer = new VaultIndexer({
			app: plugin.app,
			embedFn,
			parseBinaryFn: async (buffer, ext) => {
				if (plugin.embeddingWorker) {
					try {
						return await plugin.embeddingWorker.parse(buffer.slice(0), ext);
					} catch {
						return await DocumentParserRouter.parseBinary(buffer, ext);
					}
				}
				return await DocumentParserRouter.parseBinary(buffer, ext);
			},
			settings: ragSettings,
			includedPaths: activeProject.ragIncludedPaths,
			excludedPaths: activeProject.ragExcludedPaths,
			chatHistoryPath: normalizeHistoryRootPath(plugin.settings.chat.historyPath),
			skillExcludedPaths: getEffectiveSkillExcludedPaths(plugin.settings.skills),
			memoryExcludedPaths: getEffectiveMemoryExcludedPaths(plugin.settings.memory),
			modelName,
			projectId: activeProject.id,
			embeddingStore,
			persistCacheFn: plugin.embeddingWorker ? () => plugin.embeddingWorker!.persistCache() : undefined,
		});

		// 현재 활성 프로젝트로 캐시에 등록
		projectIndexCache.set(activeProject.id, plugin.indexer);

		if (!isStartup) progressNotice?.setMessage(t('settings.rag.init.indexingVault'));

		const { syncMode } = plugin.settings.rag;

		if (syncMode === 'watch' || syncMode === 'on-start') {
			if (!isStartup || isFirstRun) new Notice(t('settings.rag.init.indexingVault'), 2000);

			// 최초 실행 시 전체 인덱싱, 아니면 증분 업데이트
			const targetIndexer = plugin.indexer;
			const indexPromise = isFirstRun ? targetIndexer.indexVault() : targetIndexer.updateIndex();

			indexPromise
				.then(() => {
					if (plugin.indexer !== targetIndexer) return;
					if (!isStartup || isFirstRun) new Notice(t('settings.rag.init.ready'), 3000);
				})
				.catch((err: Error) => {
					if (plugin.indexer !== targetIndexer) return;
					setIndexingStatus('error', { errorMessage: err.message });
					new Notice(t('settings.rag.init.indexFail', { error: err.message }), 5000);
					debugLogger.logError('rag', normalizeError(err, `인덱싱 실패: ${err}`));
				})
				.finally(() => {
					// 활성 인덱서가 이미 다른 프로젝트로 전환된 경우 기존 watch 디바운스 타이머를 덮어쓰지 않음
					if (plugin.indexer !== targetIndexer) return;
					// watch 모드: 초기 인덱싱 완료 후 파일 변경 이벤트 등록
					if (plugin.settings.rag.syncMode === 'watch') {
						plugin.watchManager.registerWatchEvents();
					}
				});
		} else {
			// manual 모드: 디스크에 저장된 인덱스가 있으면 로드한 뒤 ready 상태로 설정
			await plugin.indexer.loadExistingIndex().catch((err: unknown) => {
				debugLogger.logError('rag', normalizeError(err, `manual 모드 기존 인덱스 로드 실패: ${err}`));
			});
			setIndexingStatus('ready', {
				totalFiles: plugin.indexer.indexedFileCount,
				processedFiles: plugin.indexer.indexedFileCount,
			});
			if (!isStartup) new Notice(t('settings.rag.init.readyManual'), 3000);
		}
	} catch (err) {
		if (activeLocalDevice === 'webgpu' && activeWebGpuFingerprint) {
			if (err instanceof WebGpuFallbackRequiredError || isWebGpuRuntimeError(err)) {
				markWebGpuTripped(
					plugin.app,
					'embedding',
					activeWebGpuFingerprint,
					err instanceof Error ? err.message : String(err),
				);
			} else {
				rollbackWebGpuPending(plugin.app, 'embedding');
			}
		}
		if (progressNotice) {
			progressNotice.hide();
		}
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

	// 현재 인덱서 watch 이벤트 해제
	plugin.watchManager.clearWatchEvents();

	// 캐시에서 대상 프로젝트 인덱서 조회
	const cached = projectIndexCache.get(newProjectId);
	if (cached) {
		// hot-swap: 캐시 히트
		plugin.indexer = cached;
		setIndexingStatus('ready', {
			totalFiles: cached.indexedFileCount,
			processedFiles: cached.indexedFileCount,
		});
		debugLogger.logSystem('rag', `Project index hot-swap: ${newProjectId} (cached)`);

		// watch 모드면 이벤트 재등록
		if (plugin.settings.rag.syncMode === 'watch') {
			plugin.watchManager.registerWatchEvents();
		}
		return;
	}

	// 캐시 미스: 새 인덱서 생성
	// embeddingWorker가 있으면 재사용, 없으면 전체 초기화
	if (!plugin.embeddingWorker && plugin.settings.connections.embedding.mode !== 'custom') {
		// auto 모드 & 워커 없음 → 전체 재초기화 (isFirstRun=false로 증분 업데이트 유지)
		await initEmbeddingWorker(plugin, false, false);
		return;
	}

	// 워커는 살아있으므로 인덱서만 새로 생성
	const { embedding, providers } = plugin.settings.connections;
	let embedFn: (texts: string[], signal?: AbortSignal) => Promise<number[][]>;
	let modelName = DEFAULT_EMBEDDING_MODEL;

	if (embedding.mode === 'custom' && embedding.providerId && embedding.modelId) {
		const providerConfig = providers.find(p => p.id === embedding.providerId);
		if (providerConfig && isProviderSupportedOnCurrentPlatform(providerConfig.type)) {
			modelName = embedding.modelId;
			const provider = createProvider(providerConfig);
			embedFn = (texts: string[], signal?: AbortSignal) => provider.embed(texts, { model: modelName, signal });
		} else {
			debugLogger.logWarn('rag', `switchProjectIndex: 임베딩 프로바이더(${embedding.providerId})를 찾을 수 없어 auto 워커로 폴백합니다.`);
			const worker = plugin.embeddingWorker;
			if (!worker) return;
			embedFn = (texts: string[]) => worker.embed(texts);
		}
	} else {
		const worker = plugin.embeddingWorker;
		if (!worker) return;
		embedFn = (texts: string[]) => worker.embed(texts);
	}

	const project = plugin.settings.projects.list.find(p => p.id === newProjectId) ?? getActiveProject();

	debugLogger.logSystem('rag', `switchProjectIndex: Cache miss for '${newProjectId}'. Current active project in store is '${project.id}'. Included: ${JSON.stringify(project.ragIncludedPaths)}, Excluded: ${JSON.stringify(project.ragExcludedPaths)}`);

	// IndexedDB 임베딩 저장소 초기화 (볼트 및 프로젝트별 격리)
	const vaultId = getVaultId(plugin.app);
	const embeddingStore = new EmbeddingStore(newProjectId, vaultId);
	await embeddingStore.init(modelName, newProjectId, vaultId);

	const newIndexer = new VaultIndexer({
		app: plugin.app,
		embedFn,
		parseBinaryFn: async (buffer, ext) => {
			if (plugin.embeddingWorker) {
				try {
					return await plugin.embeddingWorker.parse(buffer.slice(0), ext);
				} catch {
					return await DocumentParserRouter.parseBinary(buffer, ext);
				}
			}
			return await DocumentParserRouter.parseBinary(buffer, ext);
		},
		settings: plugin.settings.rag,
		includedPaths: project.ragIncludedPaths,
		excludedPaths: project.ragExcludedPaths,
		chatHistoryPath: normalizeHistoryRootPath(plugin.settings.chat.historyPath),
		skillExcludedPaths: getEffectiveSkillExcludedPaths(plugin.settings.skills),
		memoryExcludedPaths: getEffectiveMemoryExcludedPaths(plugin.settings.memory),
		modelName,
		projectId: newProjectId,
		embeddingStore,
		persistCacheFn: plugin.embeddingWorker ? () => plugin.embeddingWorker!.persistCache() : undefined,
	});

	plugin.indexer = newIndexer;
	projectIndexCache.set(newProjectId, newIndexer, newProjectId);

	const { syncMode } = plugin.settings.rag;
	if (syncMode === 'manual') {
		await newIndexer.loadExistingIndex().catch((err: unknown) => {
			debugLogger.logError('rag', normalizeError(err, `manual 모드 기존 인덱스 로드 실패: ${err}`));
		});
		setIndexingStatus('ready', {
			totalFiles: newIndexer.indexedFileCount,
			processedFiles: newIndexer.indexedFileCount,
		});
		return;
	}

	new Notice(t('settings.rag.init.indexingVault'), 2000);

	const indexPromise = newIndexer.updateIndex();
	indexPromise
		.then(() => {
			if (plugin.indexer !== newIndexer) return;
			new Notice(t('settings.rag.init.ready'), 3000);
		})
		.catch((err: Error) => {
			if (plugin.indexer !== newIndexer) return;
			setIndexingStatus('error', { errorMessage: err.message });
			new Notice(t('settings.rag.init.indexFail', { error: err.message }), 5000);
			debugLogger.logError('rag', err);
		})
		.finally(() => {
			// 인덱싱 도중 다른 프로젝트로 전환된 경우 활성 프로젝트의 watch 타이머를 취소하지 않음
			if (plugin.indexer !== newIndexer) return;
			if (plugin.settings.rag.syncMode === 'watch') {
				plugin.watchManager.registerWatchEvents();
			}
		});
}
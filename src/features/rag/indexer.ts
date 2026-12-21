/**
 * 볼트 파일을 청킹 + 임베딩하여 벡터 인덱스를 관리합니다.
 */

/**
 * ## VaultIndexer
 * 
 * 볼트 파일을 청킹 + 임베딩하여 벡터 인덱스를 생성/관리하는 핵심 클래스입니다.
 * 
 * ### 주요 역할
 * - **전체 인덱싱 (indexVault)**: 볼트의 모든 대상 파일을 청킹 → 임베딩 → 인덱스 저장
 * - **증분 업데이트 (updateIndex)**: 파일 변경/삭제를 감지하고 변경분만 재처리
 * - **체크포인트 복구**: 이전 인덱싱 진행 상태에서 재개 가능
 * - **Orama BM25 + 벡터 검색 통합**: 하이브리드 검색을 위한 이중 인덱스 관리
 * 
 * ### 라이프사이클
 * 1. `constructor` → `indexVault()` 또는 `updateIndex()` 호출
 * 2. 내부에서 `restoreFromCheckpoint` → `processFiles` → `persist()` 순서로 진행
 * 3. `destroy()` 호출 시 임베딩 DB 연결 해제
 */

import { App, TFile } from 'obsidian';
import type { ParentChunk, ChildChunk, EmbedFn, ParseBinaryFn } from '../../shared/types/rag.types';
import type { RagSettings } from '../../core/settings/settings.types';
import { setIndexingStatus, resetIndexing, resumedFromCheckpoint, setTotalFiles } from '../../core/store/ragStore';
import { loadIndex, saveIndex, deleteCheckpoint, type LoadResult } from './indexPersistence';
import { getTargetFiles } from './fileFilter';
import { restoreFromCheckpoint } from './checkpointManager';
import { processFiles } from './indexProcessing';
import type { EmbeddingStore } from './embeddingStore';
import { OramaStore } from './oramaStore';
import { IndexState, safeNormalizePath } from './utils/indexState';
import { calculateIndexDiff } from './utils/indexDiff';
import { debugLogger } from '../../shared/debugLogger';
import { normalizeError } from '../../shared/utils/errorUtils';

/** resetIndex가 진행 중인 인덱싱 종료를 기다리는 최대 시간 (ms) */
const RESET_WAIT_TIMEOUT_MS = 30_000;

export interface VaultIndexerConfig {
	app: App;
	embedFn: EmbedFn;
	parseBinaryFn: ParseBinaryFn;
	settings: RagSettings;
	includedPaths: string[];
	excludedPaths: string[];
	chatHistoryPath: string;
	skillExcludedPaths?: string[];
	memoryExcludedPaths?: string[];
	modelName: string;
	projectId: string;
	embeddingStore: EmbeddingStore;
	persistCacheFn?: () => Promise<void>;
}

export class VaultIndexer {
	/** Obsidian 앱 인스턴스 */
	private readonly app: App;
	/** 임베딩 함수 (텍스트 → 벡터) */
	private readonly embedFn: EmbedFn;
	/** 바이너리 파일 파서 (PDF, DOCX, XLSX 등) */
	private readonly parseBinaryFn: ParseBinaryFn;
	/** RAG 설정 (청크 크기, Top-K 등) */
	private readonly settings: RagSettings;
	/** 인덱싱 포함 경로 목록 */
	private readonly includedPaths: string[];
	/** 인덱싱 제외 경로 목록 */
	private readonly excludedPaths: string[];
	/** 채팅 기록 저장 경로 (인덱싱 제외 대상) */
	private chatHistoryPath: string;
	/** Agent Skills 저장 경로 목록 (활성 시 인덱싱 제외 대상) */
	private skillExcludedPaths: string[];
	/** 크로스세션 장기메모리 저장 경로 목록 (활성 시 인덱싱 제외 대상) */
	private memoryExcludedPaths: string[];
	/** 사용 중인 임베딩 모델명 */
	private readonly modelName: string;
	/** 프로젝트 식별자 (멀티 프로젝트 지원) */
	public readonly projectId: string;
	/** 임베딩 벡터 영구 저장소 (IndexedDB/SQLite) */
	private readonly embeddingStore: EmbeddingStore;
	/** Orama 하이브리드 검색 인덱스 (BM25 + 벡터) */
	private oramaStore: OramaStore | null = null;
	/** 임베딩 캐시 디스크 저장 콜백 */
	private persistCacheFn?: () => Promise<void>;
	/** 인덱싱 상태 (청크, 파일 메타데이터 등) */
	private state: IndexState = new IndexState();
	/** 인덱스가 이미 메모리에 로드되었는지 여부 */
	public isLoaded = false;
	/** 인스턴스 파괴 여부 — true면 모든 작업 중단 */
	public isDestroyed = false;
	/** 현재 실행 중인 처리 프로세스 ID (중복 실행 방지) */
	public currentProcessId = 0;
	/** 인덱싱 시작 타임스탬프 (소요 시간 측정용) */
	private indexingStartedAt = 0;
	/** 인덱싱 진행 중 여부 (중복 호출 방지 잠금) */
	private isIndexing = false;
	/** 실제 파일 처리 루프 진행 중 여부 */
	private isProcessingFiles = false;
	/** 인덱싱 중 발생한 증분 업데이트 대기 플래그 */
	private pendingUpdate = false;
	/** OramaStore 동시 초기화 방지 Promise */
	private oramaInitPromise: Promise<OramaStore> | null = null;
	/** 현재 실행 중인 클라우드 임베딩/인덱싱 중단용 AbortController */
	private indexAbortController: AbortController | null = null;
	/** 마지막 인덱싱 오류 메시지 (프로젝트 전환 캐시 히트 시 상태 복원용) */
	private lastError: string | null = null;

	constructor(config: VaultIndexerConfig) {
		this.app = config.app;
		this.embedFn = config.embedFn;
		this.parseBinaryFn = config.parseBinaryFn;
		this.settings = config.settings;
		this.includedPaths = config.includedPaths;
		this.excludedPaths = config.excludedPaths;
		this.chatHistoryPath = config.chatHistoryPath;
		this.skillExcludedPaths = [...(config.skillExcludedPaths ?? [])];
		this.memoryExcludedPaths = [...(config.memoryExcludedPaths ?? [])];
		this.modelName = config.modelName;
		this.projectId = config.projectId;
		this.embeddingStore = config.embeddingStore;
		this.persistCacheFn = config.persistCacheFn;
	}

	public destroy(): void {
		this.isDestroyed = true;
		this.indexAbortController?.abort();
		this.indexAbortController = null;
		if (this.embeddingStore) {
			this.embeddingStore.close();
		}
		// 메모리 해제를 위해 인메모리 상태와 검색 인덱스 참조 비우기
		this.state.clear();
		this.oramaStore = null;
	}

	/** 실행 중 채팅 히스토리 저장 경로 변경 시 인덱서 제외 경로를 즉시 갱신합니다. */
	public setChatHistoryPath(chatHistoryPath: string): void {
		this.chatHistoryPath = chatHistoryPath;
	}

	/** 실행 중 Agent Skills 경로 또는 활성화 상태 변경 시 제외 경로를 즉시 갱신합니다. */
	public setSkillExcludedPaths(paths: readonly string[]): void {
		this.skillExcludedPaths = [...paths];
	}

	/** 실행 중 장기메모리 경로 또는 활성화 상태 변경 시 제외 경로를 즉시 갱신합니다. */
	public setMemoryExcludedPaths(paths: readonly string[]): void {
		this.memoryExcludedPaths = [...paths];
	}

	get indexedParentChunks(): ParentChunk[] { return this.state.parentChunks; }
	get indexedChildChunks(): ChildChunk[] { return this.state.childChunks; }
	get indexedFileCount(): number { return this.state.indexedFileCount; }
	get indexedPaths(): Set<string> { return this.state.indexedPaths; }
	get fileMtimes(): Record<string, number> { return this.state.fileMtimes; }
	get fileHashes(): Record<string, number> { return this.state.fileHashes; }
	get oramaDb(): OramaStore | null { return this.oramaStore; }
	get indexing(): boolean { return this.isIndexing; }
	/** 마지막 인덱싱 오류 메시지 (없으면 null) */
	get lastIndexError(): string | null { return this.lastError; }
	/** 문서 경로별(정규화된 path) L2 정규화 Mean-Pooled Centroid 벡터 캐시 */
	get documentCentroids(): ReadonlyMap<string, Float32Array> { return this.state.documentCentroids; }

	/** 전체 코퍼스 기준 BM25 토큰 문서 빈도(DF) 맵을 반환합니다. */
	public getCorpusTokenDf(): ReadonlyMap<string, number> {
		return this.state.getCorpusTokenDf();
	}
	
	async embed(texts: string[], signal?: AbortSignal): Promise<number[][]> { return this.embedFn(texts, signal); }

	private async getDimension(): Promise<number> {
		if (this.state.embeddingDimension !== null && this.state.embeddingDimension > 0) {
			return this.state.embeddingDimension;
		}
		if (this.state.childChunks.length > 0 && this.state.childChunks[0].embedding) {
			return this.state.childChunks[0].embedding.length;
		}
		const testEmbed = await this.embedFn(["test"]);
		if (!testEmbed || !testEmbed[0] || testEmbed[0].length === 0) {
			throw new Error('임베딩 모델에서 유효한 벡터 차원을 가져올 수 없습니다.');
		}
		return testEmbed[0].length;
	}

	public async initOramaStore(): Promise<OramaStore> {
		if (this.oramaStore) return this.oramaStore;
		if (this.oramaInitPromise) {
			return this.oramaInitPromise;
		}
		this.oramaInitPromise = (async () => {
			if (!this.oramaStore) {
				const dim = await this.getDimension();
				const store = new OramaStore(dim);
				await store.init();
				if (this.state.childChunks.length > 0) {
					await store.insertChunks(this.state.childChunks);
				}
				this.oramaStore = store;
			}
			return this.oramaStore;
		})().finally(() => {
			this.oramaInitPromise = null;
		});
		return this.oramaInitPromise;
	}

	/** 인덱싱 잠금·오류 기록·대기 업데이트 재실행을 통합 관리합니다. */
	private async runWithIndexLock(isUpdate: boolean): Promise<void> {
		if (this.isIndexing) {
			if (isUpdate && this.isProcessingFiles) {
				this.pendingUpdate = true;
			}
			return;
		}
		this.isIndexing = true;
		this.lastError = null;
		try {
			await this.processSync(isUpdate);
		} catch (err) {
			if (!this.isDestroyed) {
				const errMsg = err instanceof Error ? err.message : String(err);
				this.lastError = errMsg;
				setIndexingStatus('error', { errorMessage: errMsg });
			}
			throw err;
		} finally {
			this.isIndexing = false;
			if (this.pendingUpdate && !this.isDestroyed) {
				this.pendingUpdate = false;
				await this.updateIndex();
			}
		}
	}

	/**
	 * 디스크 인덱스를 상태에 적재하고 임베딩 복원 → 누락 경로 자가 복구 → Orama 적재 → Centroid 재구축을 수행합니다.
	 */
	private async hydrateStateFromLoadResult(
		loadResult: LoadResult,
		options: {
			logLabel: string;
			activePathSet?: ReadonlySet<string>;
			extraProcessedPaths?: readonly string[];
			removeStalePaths?: boolean;
		},
	): Promise<Set<string>> {
		this.state.loadFrom(loadResult);
		await this.embeddingStore.loadEmbeddings(this.state.childChunks).catch((e) => {
			debugLogger.logError('rag', normalizeError(e, `${options.logLabel} failed: ${e}`));
		});

		if (options.removeStalePaths && options.activePathSet) {
			const pathsToDelete = new Set(
				Object.keys(this.state.fileMtimes).filter(p => !options.activePathSet?.has(p)),
			);
			if (pathsToDelete.size > 0) {
				await this.removePaths(pathsToDelete);
			}
		}

		const missingPaths = this.state.getPathsWithMissingEmbeddings();
		// cachePersistCheckpointInterval > 1 환경에서 체크포인트에만 기록되고 index.json 저장 전에 종료된 경로도 재처리 대상에 포함
		if (options.extraProcessedPaths && options.activePathSet) {
			for (const p of options.extraProcessedPaths) {
				if (this.state.fileMtimes[p] === undefined && options.activePathSet.has(p)) {
					missingPaths.add(p);
				}
			}
		}

		const pathsToHeal = options.activePathSet
			? new Set([...missingPaths].filter(p => options.activePathSet?.has(p)))
			: missingPaths;
		if (pathsToHeal.size > 0) {
			this.state.invalidatePathsForReembed(pathsToHeal);
		}
		return pathsToHeal;
	}

	async indexVault(): Promise<void> {
		await this.runWithIndexLock(false);
	}

	async updateIndex(): Promise<void> {
		await this.runWithIndexLock(true);
	}

	/**
	 * 디스크에 저장된 인덱스와 임베딩만 메모리에 로드하고(재인덱싱 없음) OramaStore를 초기화합니다.
	 * syncMode === 'manual' 시작 시 저장된 인덱스를 즉시 사용할 수 있도록 합니다.
	 */
	async loadExistingIndex(): Promise<void> {
		if (this.isLoaded || this.isIndexing) return;
		const loadResult = await loadIndex(this.app, this.modelName, this.projectId);
		if (!loadResult.needsFullReindex) {
			const missingPaths = await this.hydrateStateFromLoadResult(loadResult, {
				logLabel: 'loadEmbeddings (loadExistingIndex)',
			});
			if (missingPaths.size > 0) {
				debugLogger.logWarn('rag', `loadExistingIndex: ${missingPaths.size} paths have missing embeddings and will be re-embedded on next sync.`);
			}
			await this.initOramaStore();
			// Orama 적재와 누락 임베딩 검사가 끝난 뒤 Centroid만 남기고 인메모리 청크 벡터 참조 해제
			this.state.rebuildCentroidsAndReleaseEmbeddings();
			this.isLoaded = true;
		}
	}

	/**
	 * 필터 결과가 0개일 때, 옵시디언 볼트가 아직 초기화 중이라 파일 목록이 비어 보이는지 판별합니다.
	 * 볼트에 다른 파일이 있거나 기존 인덱싱 파일이 디스크에서 실제로 사라진 경우에는 false를 반환해 인덱스를 비웁니다.
	 */
	private async isVaultLikelyNotReady(): Promise<boolean> {
		const vault = this.app.vault;
		const vaultFiles = typeof vault?.getFiles === 'function' ? vault.getFiles() : null;
		if (vaultFiles === null) return false;
		if (vaultFiles.length > 0) return false;

		if (typeof vault?.adapter?.exists !== 'function') {
			return true;
		}
		for (const indexedPath of this.state.indexedPaths) {
			try {
				if (await vault.adapter.exists(indexedPath)) {
					return true;
				}
			} catch {
				return true;
			}
		}
		return false;
	}

	private async processSync(isUpdate: boolean): Promise<void> {
		const extraExcluded = [...this.skillExcludedPaths, ...this.memoryExcludedPaths];
		const files = extraExcluded.length > 0
			? getTargetFiles(
				this.app,
				this.settings,
				this.chatHistoryPath,
				this.includedPaths,
				this.excludedPaths,
				extraExcluded,
			)
			: getTargetFiles(
				this.app,
				this.settings,
				this.chatHistoryPath,
				this.includedPaths,
				this.excludedPaths,
			);
		if (!isUpdate) {
			debugLogger.logSystem('rag', `VaultIndexer.processSync (project=${this.projectId}): found ${files.length} target files. Included=${JSON.stringify(this.includedPaths)}, Excluded=${JSON.stringify(this.excludedPaths)}`);
		}

		if (isUpdate) {
			if (!this.isLoaded) {
				const loadResult = await loadIndex(this.app, this.modelName, this.projectId);
				if (loadResult.needsFullReindex) {
					this.state.clear();
					await this.embeddingStore.clear();
					// Full reindex -> proceed with normal indexing flow below
				} else {
					const currentPathSet = new Set(files.map(f => f.path));
					const activeMissingPaths = await this.hydrateStateFromLoadResult(loadResult, {
						logLabel: 'loadEmbeddings',
						activePathSet: currentPathSet,
					});
					if (activeMissingPaths.size > 0) {
						debugLogger.logSystem('rag', `updateIndex: invalidated ${activeMissingPaths.size} paths with missing embeddings for self-healing.`);
					}
					const withEmb = this.state.childChunks.filter(c => c.embedding && c.embedding.length > 0).length;
					debugLogger.logSystem('rag', `updateIndex: childChunks=${this.state.childChunks.length}, with embedding=${withEmb}`);
					await this.initOramaStore();
					this.state.rebuildCentroidsAndReleaseEmbeddings();
					this.isLoaded = true;
				}
			}

			if (this.isLoaded) {
				if (files.length === 0 && this.state.indexedFileCount > 0 && (await this.isVaultLikelyNotReady())) {
					setIndexingStatus('ready', { totalFiles: this.state.indexedFileCount, processedFiles: this.state.indexedFileCount });
					return;
				}

				const { pathsToDelete, changedFiles } = await calculateIndexDiff(this.app, files, this.state.fileMtimes);
				
				if (pathsToDelete.size > 0 || changedFiles.length > 0) {
					debugLogger.logSystem(
						'rag',
						`VaultIndexer.processSync (project=${this.projectId}): incremental diff (changed=${changedFiles.length}, deleted=${pathsToDelete.size}, totalTarget=${files.length})`,
					);
				}

				if (pathsToDelete.size > 0) {
					await this.removePaths(pathsToDelete);
				}

				if (changedFiles.length === 0) {
					if (pathsToDelete.size > 0) {
						await this.persist();
					}
					setIndexingStatus('ready', { totalFiles: files.length, processedFiles: files.length });
					return;
				}

				const restoreResult = await restoreFromCheckpoint(
					this.app,
					this.modelName,
					files,
					false,
					this.projectId,
					this.state.parentChunks.length,
				);
				const changedSet = new Set(changedFiles.map(f => f.path));
				const filesToProcess = restoreResult.filesToProcess.filter(f => changedSet.has(f.path));

				if (filesToProcess.length === 0) {
					await deleteCheckpoint(this.app, this.projectId);
					await this.persist();
					setIndexingStatus('ready', { totalFiles: files.length, processedFiles: files.length });
					return;
				}

				this.indexingStartedAt = restoreResult.alreadyProcessed > 0 ? restoreResult.startedAt : Date.now();
				await this.runProcessing(files, filesToProcess, restoreResult.alreadyProcessed, restoreResult.processedPaths);
				return;
			}
		}

		// Initial Indexing Flow (or Fallback from needsFullReindex)
		const restoreResult = await restoreFromCheckpoint(this.app, this.modelName, files, true, this.projectId);

		if (restoreResult.filesToProcess.length === 0) { 
			setIndexingStatus('ready', { totalFiles: files.length, processedFiles: files.length });
			return; 
		}

		const filesToProcess = restoreResult.filesToProcess;
		let processedPaths = restoreResult.processedPaths;
		let alreadyProcessed = restoreResult.alreadyProcessed;

		if (restoreResult.indexRestored) {
			const loadResult = await loadIndex(this.app, this.modelName, this.projectId);
			const currentPaths = new Set(files.map(f => f.path));
			const missingPaths = await this.hydrateStateFromLoadResult(loadResult, {
				logLabel: 'loadEmbeddings (indexVault path)',
				activePathSet: currentPaths,
				extraProcessedPaths: processedPaths,
				removeStalePaths: true,
			});
			if (missingPaths.size > 0) {
				const toProcessSet = new Set(filesToProcess.map(f => f.path));
				for (const f of files) {
					if (missingPaths.has(f.path) && !toProcessSet.has(f.path)) {
						filesToProcess.push(f);
						toProcessSet.add(f.path);
					}
				}
				processedPaths = processedPaths.filter(p => !missingPaths.has(p));
				alreadyProcessed = Math.max(0, files.length - filesToProcess.length);
			}
			const withEmb = this.state.childChunks.filter(c => c.embedding && c.embedding.length > 0).length;
			debugLogger.logSystem('rag', `indexVault (restored): childChunks=${this.state.childChunks.length}, with embedding=${withEmb}`);
		} else {
			this.state.clear();
			await this.embeddingStore.clear();
		}
		
		await this.initOramaStore();
		this.state.rebuildCentroidsAndReleaseEmbeddings();

		this.indexingStartedAt = alreadyProcessed > 0 ? restoreResult.startedAt : Date.now();
		await this.runProcessing(
			files,
			filesToProcess,
			alreadyProcessed,
			processedPaths,
		);
	}

	/**
	 * 콘텐츠 필터 설정 변경 시 파일 mtime을 0으로 초기화하여
	 * 다음 updateIndex() 호출 시 모든 파일의 전처리 해시(contentHash)를 재검사하도록 합니다.
	 * (실제 전처리 결과가 달라진 파일만 재임베딩되고 나머지는 해시 일치로 skip됩니다.)
	 */
	public invalidateMtimesForContentFilter(): void {
		for (const key of Object.keys(this.state.fileMtimes)) {
			this.state.fileMtimes[key] = 0;
		}
	}

	async resetIndex(): Promise<void> {
		if (this.isDestroyed) return;
		this.currentProcessId++;
		this.indexAbortController?.abort();
		this.indexAbortController = null;
		this.pendingUpdate = false;
		const waitStartedAt = Date.now();
		while (this.isIndexing && !this.isDestroyed) {
			if (Date.now() - waitStartedAt >= RESET_WAIT_TIMEOUT_MS) {
				debugLogger.logWarn(
					'rag',
					`VaultIndexer.resetIndex (project=${this.projectId}): timed out waiting for active indexing after ${RESET_WAIT_TIMEOUT_MS}ms; forcing reset.`,
				);
				break;
			}
			await new Promise<void>(resolve => window.setTimeout(resolve, 50));
		}
		if (this.isDestroyed) return;
		this.isIndexing = true;
		this.lastError = null;
		try {
			this.state.clear();
			this.isLoaded = false;
			if (this.oramaStore) {
				await this.oramaStore.clear();
			}
			resetIndexing();
			await deleteCheckpoint(this.app, this.projectId);
			await this.embeddingStore.clear();
			await this.persist();
		} finally {
			this.isIndexing = false;
		}
	}

	private async removePaths(paths: Set<string>): Promise<void> {
		const removedChildChunks = this.state.getRemovedChildChunks(paths);
		
		this.state.removePaths(paths);
		
		if (this.oramaStore && removedChildChunks.length > 0) {
			try {
				await this.oramaStore.deleteByIds(removedChildChunks.map(c => c.id));
			} catch (err) {
				debugLogger.logError('rag', normalizeError(err, `Orama delete failed: ${err}`));
			}
		}
		
		if (removedChildChunks.length > 0) {
			try {
				await this.embeddingStore.deleteEmbeddings(removedChildChunks.map(c => c.id));
			} catch (err) {
				debugLogger.logError('rag', normalizeError(err, `Embedding DB delete failed: ${err}`));
			}
		}
	}

	private async runProcessing(
		totalFiles: TFile[],
		filesToProcess: TFile[],
		alreadyProcessed: number = 0,
		previousProcessedPaths: string[] = [],
	): Promise<void> {
		const oramaStore = this.oramaStore ?? await this.initOramaStore();
		const processId = ++this.currentProcessId;
		this.indexAbortController?.abort();
		const abortController = new AbortController();
		this.indexAbortController = abortController;
		this.isProcessingFiles = true;
		setTotalFiles(totalFiles.length, totalFiles.length - filesToProcess.length, this.indexingStartedAt);

		try {
			await processFiles(filesToProcess, {
				app: this.app, embedFn: this.embedFn, parseBinaryFn: this.parseBinaryFn,
				parentChunkSize: this.settings.parentChunkSize, parentChunkOverlap: this.settings.parentChunkOverlap,
				childChunkSize: this.settings.childChunkSize, childChunkOverlap: this.settings.childChunkOverlap,
				modelName: this.modelName, projectId: this.projectId, parentChunks: this.state.parentChunks, childChunks: this.state.childChunks,
				oramaStore, indexedPaths: this.state.indexedPaths,
				fileMtimes: this.state.fileMtimes, fileHashes: this.state.fileHashes,
				getIsDestroyed: () => this.isDestroyed, getCurrentProcessId: () => this.currentProcessId,
				signal: abortController.signal,
				persistCache: this.persistCacheFn,
				cachePersistCheckpointInterval: this.settings.cachePersistCheckpointInterval,
				totalFileCount: totalFiles.length,
				embeddingStore: this.embeddingStore,
				filterOptions: {
					excludeCodeBlocks: this.settings.excludeCodeBlocks,
					excludeImages: this.settings.excludeImages,
					excludeComments: this.settings.excludeComments,
					excludeContentPatterns: this.settings.excludeContentPatterns,
				},
				onDocumentEmbedded: (path, chunks) => {
					this.state.updateDocumentCentroid(path, chunks);
				},
				onDocumentRemoved: (path) => {
					this.state.documentCentroids.delete(safeNormalizePath(path));
				},
			}, this.indexingStartedAt, previousProcessedPaths);
		} finally {
			if (this.indexAbortController === abortController) {
				this.indexAbortController = null;
			}
			this.isProcessingFiles = false;
			this.state.markCorpusDfDirty();
			if (this.currentProcessId === processId && !this.isDestroyed) {
				await this.persist();
			}
		}

		if (this.currentProcessId === processId && !this.isDestroyed) {
			this.isLoaded = true;
			setIndexingStatus('ready', { totalFiles: totalFiles.length, processedFiles: totalFiles.length });
			await deleteCheckpoint(this.app, this.projectId);
			resumedFromCheckpoint.set(false);
		}
	}

	private async persist(): Promise<void> {
		await saveIndex(this.app, this.modelName, this.state.parentChunks, this.state.childChunks, this.state.fileMtimes, this.state.fileHashes, this.projectId);
	}
}
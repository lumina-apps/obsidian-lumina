import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { VaultIndexer } from './indexer';
import { App, TFile } from 'obsidian';
import * as indexPersistence from './indexPersistence';
import * as fileFilter from './fileFilter';
import * as checkpointManager from './checkpointManager';
import * as indexProcessing from './indexProcessing';
import * as indexDiff from './utils/indexDiff';
import { EmbeddingStore } from './embeddingStore';
import type { RagSettings } from '../../core/settings/settings.types';
import * as ragStore from '../../core/store/ragStore';

vi.mock('obsidian');
vi.mock('./indexPersistence');
vi.mock('./fileFilter');
vi.mock('./checkpointManager');
vi.mock('./indexProcessing');
vi.mock('./utils/indexDiff');
vi.mock('../../core/store/ragStore');
vi.mock('../../shared/debugLogger', () => ({
	debugLogger: { logWarn: vi.fn(), logInfo: vi.fn(), logError: vi.fn(), logSystem: vi.fn() }
}));

const mockOramaInit = vi.fn();
const mockOramaInsert = vi.fn();
const mockOramaClear = vi.fn();
const mockOramaDelete = vi.fn().mockResolvedValue(undefined);

vi.mock('./oramaStore', () => {
	return {
		OramaStore: class {
			init = mockOramaInit;
			insertChunks = mockOramaInsert;
			clear = mockOramaClear;
			deleteByIds = mockOramaDelete;
		}
	};
});

describe('VaultIndexer', () => {
	let mockApp: App;
	let mockEmbedFn: any;
	let mockParseBinaryFn: any;
	let mockSettings: RagSettings;
	let mockEmbeddingStore: any;
	let indexer: VaultIndexer;

	beforeEach(() => {
		vi.useFakeTimers();
		mockApp = {} as App;
		mockEmbedFn = vi.fn().mockResolvedValue([[0.1, 0.2, 0.3]]);
		mockParseBinaryFn = vi.fn();
		mockSettings = {} as RagSettings;
		mockEmbeddingStore = {
			clear: vi.fn().mockResolvedValue(undefined),
			loadEmbeddings: vi.fn().mockResolvedValue(undefined),
			storeEmbeddings: vi.fn().mockResolvedValue(undefined),
			deleteEmbeddings: vi.fn().mockResolvedValue(undefined),
			close: vi.fn()
		};

		indexer = new VaultIndexer({
			app: mockApp,
			embedFn: mockEmbedFn,
			parseBinaryFn: mockParseBinaryFn,
			settings: mockSettings,
			includedPaths: [],
			excludedPaths: [],
			chatHistoryPath: '',
			modelName: 'test-model',
			projectId: 'default',
			embeddingStore: mockEmbeddingStore as unknown as EmbeddingStore
		});
	});

	afterEach(() => {
		vi.useRealTimers();
		vi.clearAllMocks();
	});

	it('should init OramaStore and use dimension from embedFn if no chunks exist', async () => {
		await indexer.initOramaStore();
		expect(mockEmbedFn).toHaveBeenCalledWith(['test']);
		expect(mockOramaInit).toHaveBeenCalled();
	});

	it('should prevent concurrent indexing', async () => {
		vi.mocked(fileFilter.getTargetFiles).mockReturnValue([]);
		vi.mocked(checkpointManager.restoreFromCheckpoint).mockResolvedValue({
			filesToProcess: [], alreadyProcessed: 0, indexRestored: false, processedPaths: [], startedAt: 0
		});

		const p1 = indexer.indexVault();
		const p2 = indexer.indexVault(); // Should return immediately
		const p3 = indexer.updateIndex(); // Should return immediately
		
		await Promise.all([p1, p2, p3]);
		
		expect(fileFilter.getTargetFiles).toHaveBeenCalledTimes(1);
	});

	it('should destroy properly', () => {
		indexer.destroy();
		expect(indexer.isDestroyed).toBe(true);
		expect(mockEmbeddingStore.close).toHaveBeenCalled();
	});

	describe('indexVault', () => {
		it('should early return if no files to process', async () => {
			vi.mocked(fileFilter.getTargetFiles).mockReturnValue([]);
			vi.mocked(checkpointManager.restoreFromCheckpoint).mockResolvedValue({
				filesToProcess: [], alreadyProcessed: 0, indexRestored: false, processedPaths: [], startedAt: 0
			});

			await indexer.indexVault();

			expect(ragStore.setIndexingStatus).toHaveBeenCalledWith('ready', { totalFiles: 0, processedFiles: 0 });
			expect(indexProcessing.processFiles).not.toHaveBeenCalled();
		});

		it('should load index if indexRestored is true', async () => {
			vi.mocked(fileFilter.getTargetFiles).mockReturnValue([{ path: 'test.md' } as TFile]);
			vi.mocked(checkpointManager.restoreFromCheckpoint).mockResolvedValue({
				filesToProcess: [{ path: 'test.md' } as TFile], alreadyProcessed: 0, indexRestored: true, processedPaths: [], startedAt: 0
			});
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			vi.mocked(indexPersistence.loadIndex).mockResolvedValue({ needsFullReindex: false, chunks: [], childChunks: [{id: '1', embedding: [0.1]} as any], fileMtimes: {}, fileHashes: {}, indexedPaths: new Set() });

			await indexer.indexVault();

			// Because indexRestored is true, it calls loadIndex and initOramaStore without calling embedFn for test
			expect(mockEmbedFn).not.toHaveBeenCalled(); // dimension taken from childChunks[0]
			expect(mockOramaInsert).toHaveBeenCalled();
			expect(indexProcessing.processFiles).toHaveBeenCalled();
			expect(indexPersistence.saveIndex).toHaveBeenCalled();
		});

		it('should set indexing status to error when processSync throws', async () => {
			vi.mocked(fileFilter.getTargetFiles).mockReturnValue([{ path: 'test.md' } as TFile]);
			vi.mocked(checkpointManager.restoreFromCheckpoint).mockRejectedValue(new Error('Embed failed'));

			await expect(indexer.indexVault()).rejects.toThrow('Embed failed');
			expect(ragStore.setIndexingStatus).toHaveBeenCalledWith('error', { errorMessage: 'Embed failed' });
		});
	});

	describe('updateIndex', () => {
		it('should perform full reindex if loadIndex returns needsFullReindex', async () => {
			vi.mocked(fileFilter.getTargetFiles).mockReturnValue([{ path: 'test.md' } as TFile]);
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			vi.mocked(indexPersistence.loadIndex).mockResolvedValue({ needsFullReindex: true, chunks: [], childChunks: [], fileMtimes: {}, fileHashes: {}, indexedPaths: new Set() });
			vi.mocked(checkpointManager.restoreFromCheckpoint).mockResolvedValue({
				filesToProcess: [{ path: 'test.md' } as TFile], alreadyProcessed: 0, indexRestored: false, processedPaths: [], startedAt: 0
			});

			await indexer.updateIndex();

			expect(mockEmbeddingStore.clear).toHaveBeenCalled();
			expect(indexProcessing.processFiles).toHaveBeenCalled();
		});

		it('should early return if target files is 0 but indexedFileCount > 0', async () => {
			vi.mocked(fileFilter.getTargetFiles).mockReturnValue([]);
			// Mocking fileMtimes with 1 item so indexedFileCount > 0
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			vi.mocked(indexPersistence.loadIndex).mockResolvedValue({ needsFullReindex: false, chunks: [], childChunks: [], fileMtimes: { 'old.md': 1000 }, fileHashes: {}, indexedPaths: new Set(['old.md']) });

			await indexer.updateIndex();

			expect(ragStore.setIndexingStatus).toHaveBeenCalledWith('ready', { totalFiles: 1, processedFiles: 1 });
			expect(indexDiff.calculateIndexDiff).not.toHaveBeenCalled();
		});

		it('should call removePaths and delete embeddings when pathsToDelete > 0', async () => {
			const targetFile = { path: 'new.md' } as TFile;
			vi.mocked(fileFilter.getTargetFiles).mockReturnValue([targetFile]);
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			vi.mocked(indexPersistence.loadIndex).mockResolvedValue({ 
				needsFullReindex: false, chunks: [], childChunks: [{id: 'child1', path: 'old.md'} as any], 
				fileMtimes: {}, fileHashes: {}, indexedPaths: new Set(['old.md']) 
			});
			
			vi.mocked(indexDiff.calculateIndexDiff).mockResolvedValue({ pathsToDelete: new Set(['old.md']), changedFiles: [targetFile] });
			vi.mocked(checkpointManager.restoreFromCheckpoint).mockResolvedValue({
				filesToProcess: [targetFile], alreadyProcessed: 0, indexRestored: false, processedPaths: [], startedAt: 0
			});

			await indexer.updateIndex();

			expect(mockOramaDelete).toHaveBeenCalledWith(['child1']);
			expect(mockEmbeddingStore.deleteEmbeddings).toHaveBeenCalledWith(['child1']);
		});

		it('should early return if changedFiles is empty', async () => {
			const targetFile = { path: 'unchanged.md' } as TFile;
			vi.mocked(fileFilter.getTargetFiles).mockReturnValue([targetFile]);
			vi.mocked(indexPersistence.loadIndex).mockResolvedValue({ needsFullReindex: false, chunks: [], childChunks: [], fileMtimes: {}, fileHashes: {}, indexedPaths: new Set() });
			vi.mocked(indexDiff.calculateIndexDiff).mockResolvedValue({ pathsToDelete: new Set(), changedFiles: [] });

			await indexer.updateIndex();

			expect(ragStore.setIndexingStatus).toHaveBeenCalledWith('ready', { totalFiles: 1, processedFiles: 1 });
			expect(checkpointManager.restoreFromCheckpoint).not.toHaveBeenCalled();
		});

		it('should skip loadIndex and loadEmbeddings if index is already loaded in memory', async () => {
			const targetFile = { path: 'unchanged.md' } as TFile;
			vi.mocked(fileFilter.getTargetFiles).mockReturnValue([targetFile]);
			vi.mocked(indexDiff.calculateIndexDiff).mockResolvedValue({ pathsToDelete: new Set(), changedFiles: [] });

			// Set isLoaded = true manually
			indexer.isLoaded = true;

			await indexer.updateIndex();

			expect(indexPersistence.loadIndex).not.toHaveBeenCalled();
			expect(mockEmbeddingStore.loadEmbeddings).not.toHaveBeenCalled();
			expect(ragStore.setIndexingStatus).toHaveBeenCalledWith('ready', { totalFiles: 1, processedFiles: 1 });
		});

		it('should clear checkpoint and early return if filesToProcess is empty after changedFiles intersection', async () => {
			const targetFile = { path: 'changed.md' } as TFile;
			vi.mocked(fileFilter.getTargetFiles).mockReturnValue([targetFile]);
			vi.mocked(indexPersistence.loadIndex).mockResolvedValue({ needsFullReindex: false, chunks: [], childChunks: [], fileMtimes: {}, fileHashes: {}, indexedPaths: new Set() });
			vi.mocked(indexDiff.calculateIndexDiff).mockResolvedValue({ pathsToDelete: new Set(), changedFiles: [targetFile] });
			
			// checkpoint says it doesn't need to process 'changed.md'
			vi.mocked(checkpointManager.restoreFromCheckpoint).mockResolvedValue({
				filesToProcess: [], alreadyProcessed: 1, indexRestored: false, processedPaths: ['changed.md'], startedAt: 0
			});

			await indexer.updateIndex();

			expect(indexPersistence.deleteCheckpoint).toHaveBeenCalled();
			expect(indexPersistence.saveIndex).toHaveBeenCalled(); // via persist()
			expect(ragStore.setIndexingStatus).toHaveBeenCalledWith('ready', { totalFiles: 1, processedFiles: 1 });
		});

		it('should persist index when paths are deleted even if no files changed', async () => {
			const targetFile = { path: 'file1.md', stat: { mtime: 1000 } } as TFile;
			vi.mocked(fileFilter.getTargetFiles).mockReturnValue([targetFile]);
			vi.mocked(indexPersistence.loadIndex).mockResolvedValue({
				needsFullReindex: false,
				chunks: [{ id: 'p_del', path: 'deleted.md', text: 'txt', chunkIndex: 0 }],
				childChunks: [{ id: 'c_del', path: 'deleted.md', text: 'txt', parentId: 'p_del', chunkIndex: 0 }],
				fileMtimes: { 'deleted.md': 500, 'file1.md': 1000 },
				fileHashes: {},
				indexedPaths: new Set(['deleted.md', 'file1.md'])
			});
			vi.mocked(indexDiff.calculateIndexDiff).mockResolvedValue({
				pathsToDelete: new Set(['deleted.md']),
				changedFiles: [] // no changed files
			});

			await indexer.updateIndex();

			expect(mockEmbeddingStore.deleteEmbeddings).toHaveBeenCalledWith(['c_del']);
			expect(indexPersistence.saveIndex).toHaveBeenCalled(); // via persist()
			expect(ragStore.setIndexingStatus).toHaveBeenCalledWith('ready', { totalFiles: 1, processedFiles: 1 });
		});

		it('should invalidate fileMtimes for active files with missing embeddings after loadEmbeddings (self-healing)', async () => {
			const targetFile = { path: 'missing_emb.md', stat: { mtime: 1000 } } as TFile;
			vi.mocked(fileFilter.getTargetFiles).mockReturnValue([targetFile]);
			vi.mocked(indexPersistence.loadIndex).mockResolvedValue({
				needsFullReindex: false,
				chunks: [{ id: 'p1', path: 'missing_emb.md', text: 'txt', chunkIndex: 0 }],
				childChunks: [{ id: 'c1', path: 'missing_emb.md', text: 'txt', parentId: 'p1', chunkIndex: 0 }],
				fileMtimes: { 'missing_emb.md': 1000 },
				fileHashes: { 'missing_emb.md': 999 },
				indexedPaths: new Set(['missing_emb.md'])
			});
			vi.mocked(indexDiff.calculateIndexDiff).mockImplementation(async (_app, files, mtimes) => {
				// missing_emb.md should have been removed from mtimes before calculateIndexDiff
				expect(mtimes['missing_emb.md']).toBeUndefined();
				return { pathsToDelete: new Set(), changedFiles: files };
			});
			vi.mocked(checkpointManager.restoreFromCheckpoint).mockResolvedValue({
				filesToProcess: [targetFile], alreadyProcessed: 0, indexRestored: false, processedPaths: [], startedAt: 0
			});

			await indexer.updateIndex();

			expect(indexProcessing.processFiles).toHaveBeenCalled();
		});
	});

	describe('resetIndex', () => {
		it('should clear everything and reset states', async () => {
			await indexer.initOramaStore(); // so oramaStore is populated
			const p = indexer.resetIndex();
			vi.runAllTimers();
			await p;

			expect(mockOramaClear).toHaveBeenCalled();
			expect(ragStore.resetIndexing).toHaveBeenCalled();
			expect(indexPersistence.deleteCheckpoint).toHaveBeenCalled();
			expect(mockEmbeddingStore.clear).toHaveBeenCalled();
			expect(indexPersistence.saveIndex).toHaveBeenCalled();
		});

		it('should wait for isIndexing to finish before clearing state', async () => {
			await indexer.initOramaStore();
			// simulate active indexing
			(indexer as unknown as { isIndexing: boolean }).isIndexing = true;
			let cleared = false;
			mockOramaClear.mockImplementation(() => { cleared = true; });

			const resetPromise = indexer.resetIndex();
			// Advance timer while isIndexing is still true
			vi.advanceTimersByTime(100);
			expect(cleared).toBe(false);

			// Release indexing lock
			(indexer as unknown as { isIndexing: boolean }).isIndexing = false;
			vi.advanceTimersByTime(100);
			await resetPromise;

			expect(cleared).toBe(true);
			expect((indexer as unknown as { isIndexing: boolean }).isIndexing).toBe(false);
		});

		it('대기 중 destroy()가 호출되면 무한 대기하지 않고 즉시 종료하며 초기화를 건너뛴다', async () => {
			await indexer.initOramaStore();
			(indexer as unknown as { isIndexing: boolean }).isIndexing = true;

			const resetPromise = indexer.resetIndex();
			await vi.advanceTimersByTimeAsync(100);
			indexer.destroy();
			await vi.advanceTimersByTimeAsync(100);
			await resetPromise;

			expect(mockOramaClear).not.toHaveBeenCalled();
			expect(mockEmbeddingStore.clear).not.toHaveBeenCalled();
			expect(indexPersistence.saveIndex).not.toHaveBeenCalled();
		});

		it('isIndexing이 해제되지 않으면 타임아웃 후 경고를 남기고 강제 초기화를 진행한다', async () => {
			const { debugLogger } = await import('../../shared/debugLogger');
			await indexer.initOramaStore();
			(indexer as unknown as { isIndexing: boolean }).isIndexing = true;

			const resetPromise = indexer.resetIndex();
			await vi.advanceTimersByTimeAsync(30_050);
			await resetPromise;

			expect(debugLogger.logWarn).toHaveBeenCalled();
			expect(mockOramaClear).toHaveBeenCalled();
			expect(mockEmbeddingStore.clear).toHaveBeenCalled();
			expect(indexPersistence.saveIndex).toHaveBeenCalled();
			expect((indexer as unknown as { isIndexing: boolean }).isIndexing).toBe(false);
		});
	});

	it('should apply updated chatHistoryPath on subsequent syncs after setChatHistoryPath', async () => {
		vi.mocked(fileFilter.getTargetFiles).mockReturnValue([]);
		vi.mocked(checkpointManager.restoreFromCheckpoint).mockResolvedValue({
			filesToProcess: [], alreadyProcessed: 0, indexRestored: false, processedPaths: [], startedAt: 0
		});

		indexer.setChatHistoryPath('NewChats');
		await indexer.indexVault();

		expect(fileFilter.getTargetFiles).toHaveBeenCalledWith(
			mockApp,
			mockSettings,
			'NewChats',
			[],
			[],
		);
	});

	it('setSkillExcludedPaths 호출 후 다음 sync에서 스킬 경로 목록을 getTargetFiles에 전달한다', async () => {
		vi.mocked(fileFilter.getTargetFiles).mockReturnValue([]);
		vi.mocked(checkpointManager.restoreFromCheckpoint).mockResolvedValue({
			filesToProcess: [], alreadyProcessed: 0, indexRestored: false, processedPaths: [], startedAt: 0
		});

		indexer.setSkillExcludedPaths(['Lumina/Skills', 'Custom/Skills']);
		await indexer.indexVault();

		expect(fileFilter.getTargetFiles).toHaveBeenCalledWith(
			mockApp,
			mockSettings,
			'',
			[],
			[],
			['Lumina/Skills', 'Custom/Skills'],
		);
	});

	it('setMemoryExcludedPaths 호출 후 다음 sync에서 메모리 경로 목록을 getTargetFiles에 전달한다', async () => {
		vi.mocked(fileFilter.getTargetFiles).mockReturnValue([]);
		vi.mocked(checkpointManager.restoreFromCheckpoint).mockResolvedValue({
			filesToProcess: [], alreadyProcessed: 0, indexRestored: false, processedPaths: [], startedAt: 0
		});

		indexer.setMemoryExcludedPaths(['Lumina/Memory']);
		await indexer.indexVault();

		expect(fileFilter.getTargetFiles).toHaveBeenCalledWith(
			mockApp,
			mockSettings,
			'',
			[],
			[],
			['Lumina/Memory'],
		);
	});
});

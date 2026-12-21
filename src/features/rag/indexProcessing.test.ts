import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { processFiles, type ProcessContext } from './indexProcessing';
import { App, TFile, Notice } from 'obsidian';
import * as fileProcessor from './fileProcessor';
import * as ragStore from '../../core/store/ragStore';
import * as checkpointManager from './checkpointManager';

vi.mock('obsidian', () => ({
	Notice: vi.fn(),
	Platform: { isMobile: false, isTablet: false, isDesktop: true },
}));
vi.mock('./fileProcessor');
vi.mock('../../core/store/ragStore');
vi.mock('./checkpointManager');
vi.mock('../../shared/debugLogger', () => ({
	debugLogger: { logError: vi.fn(), logWarn: vi.fn(), logInfo: vi.fn() }
}));

describe('indexProcessing', () => {
	let mockApp: App;
	let mockOramaStore: any;
	let ctx: ProcessContext;
	let isDestroyed = false;
	let currentProcessId = 1;

	beforeEach(() => {
		mockApp = {} as App;
		mockOramaStore = {
			insertChunks: vi.fn().mockResolvedValue(undefined),
			deleteByIds: vi.fn().mockResolvedValue(undefined)
		};
		isDestroyed = false;
		currentProcessId = 1;

		ctx = {
			app: mockApp,
			embedFn: vi.fn().mockResolvedValue([[0.1]]),
			parseBinaryFn: vi.fn(),
			parentChunkSize: 100,
			parentChunkOverlap: 10,
			childChunkSize: 50,
			childChunkOverlap: 5,
			modelName: 'test',
			projectId: 'default',
			parentChunks: [],
			childChunks: [],
			oramaStore: mockOramaStore,
			indexedPaths: new Set(),
			fileMtimes: {},
			fileHashes: {},
			getIsDestroyed: () => isDestroyed,
			getCurrentProcessId: () => currentProcessId,
			persistCache: vi.fn().mockResolvedValue(undefined),
			cachePersistCheckpointInterval: 10,
			totalFileCount: 100
		};
	});

	afterEach(() => {
		vi.clearAllMocks();
	});

	it('should process files sequentially if file count <= 50', async () => {
		const files = [
			{ path: 'file1.md', stat: { mtime: 1000 } } as TFile,
			{ path: 'file2.md', stat: { mtime: 2000 } } as TFile
		];
		
		 
		vi.mocked(fileProcessor.readAndPrepareFile).mockResolvedValue({
			parentChunks: [{ id: 'p1', path: 'file1.md', text: 'parent' } as any],
			childChunks: [{ id: 'c1', path: 'file1.md', text: 'child', parentId: 'p1', embedding: null as any } as any],
			contentHash: 1234,
			skip: false
		});
		vi.mocked(checkpointManager.saveCheckpointIfNeeded).mockResolvedValue(1);

		await processFiles(files, ctx, 0, []);

		expect(fileProcessor.readAndPrepareFile).toHaveBeenCalledTimes(2);
		expect(ctx.embedFn).toHaveBeenCalledTimes(2); // One for each file (since we mocked readAndPrepareFile to always return 1 childChunk)
		expect(ctx.parentChunks.length).toBe(2);
		expect(ctx.childChunks.length).toBe(2);
		expect(ragStore.incrementProcessed).toHaveBeenCalledTimes(2);
	});

	it('should process files in batches if file count > 50', async () => {
		const files: TFile[] = [];
		for (let i = 0; i < 55; i++) {
			files.push({ path: `file${i}.md`, stat: { mtime: 1000 } } as TFile);
		}
		
		 
		vi.mocked(fileProcessor.readAndPrepareFile).mockResolvedValue({
			parentChunks: [{ id: 'p1', path: 'mock', text: 'parent' } as any],
			childChunks: [{ id: 'c1', path: 'mock', text: 'child', parentId: 'p1', embedding: null as any } as any],
			contentHash: 123,
			skip: false
		});
		vi.mocked(ctx.embedFn).mockResolvedValue(Array(32).fill([0.1]));

		await processFiles(files, ctx, 0, []);

		expect(fileProcessor.readAndPrepareFile).toHaveBeenCalledTimes(55);
		// Batches are 32. 55 files -> 2 batches (32, 23). Each batch triggers embedding.
		expect(ctx.embedFn).toHaveBeenCalledTimes(2);
		expect(ctx.parentChunks.length).toBe(55);
		expect(ctx.childChunks.length).toBe(55);
		expect(ragStore.incrementProcessedBy).toHaveBeenCalledTimes(2); // One per batch
	});

	it('should handle read error in batch gracefully', async () => {
		const files = Array.from({ length: 55 }).map((_, i) => ({ path: `file${i}.md`, stat: { mtime: 1000 } } as TFile));
		
		vi.mocked(fileProcessor.readAndPrepareFile).mockImplementation(async (f) => {
			if (f.path === 'file10.md') throw new Error('Read failed');
			 
			return { parentChunks: [], childChunks: [], contentHash: 123, skip: true }; // skip others to test error handling specifically
		});

		await processFiles(files, ctx, 0, []);

		// 읽기 실패한 파일은 mtime을 기록하지 않아 다음 증분 인덱싱 시 재시도 가능해야 함
		expect(ctx.fileMtimes['file10.md']).toBeUndefined();
		expect(ctx.fileMtimes['file0.md']).toBe(1000);
		expect(ragStore.incrementProcessedBy).toHaveBeenCalledTimes(2);
	});

	it('should skip file if skip is true or chunks are empty', async () => {
		const files = [
			{ path: 'empty.md', stat: { mtime: 1000 } } as TFile
		];
		
		vi.mocked(fileProcessor.readAndPrepareFile).mockResolvedValue({
			parentChunks: [], childChunks: [], contentHash: 0, skip: true
		});

		await processFiles(files, ctx, 0, []);

		expect(ctx.embedFn).not.toHaveBeenCalled();
		expect(ctx.fileMtimes['empty.md']).toBe(1000);
	});

	it('should handle embedFn error in sequential mode, preserve existing chunks, and continue', async () => {
		const files = [
			{ path: 'err.md', stat: { mtime: 2000 } } as TFile,
			{ path: 'ok.md', stat: { mtime: 1000 } } as TFile
		];
		
		// err.md가 이전에 인덱싱되어 있던 상태 시뮬레이션
		ctx.parentChunks = [{ id: 'old_p', path: 'err.md', text: 'old text', chunkIndex: 0 }];
		ctx.childChunks = [{ id: 'old_c', path: 'err.md', text: 'old text', parentId: 'old_p', chunkIndex: 0 }];
		ctx.fileMtimes['err.md'] = 1000;

		 
		vi.mocked(fileProcessor.readAndPrepareFile).mockImplementation(async (f) => ({
			parentChunks: [{ id: `p_${f.path}`, path: f.path, text: 't' } as any],
			childChunks: [{ id: `c_${f.path}`, path: f.path, text: 't', parentId: `p_${f.path}`, embedding: null as any } as any],
			contentHash: 1, skip: false
		}));
		
		vi.mocked(ctx.embedFn).mockRejectedValueOnce(new Error('API Error')).mockResolvedValueOnce([[0.2]]);

		await processFiles(files, ctx, 0, []);

		expect(Notice).toHaveBeenCalledWith(expect.stringContaining('API Error'));
		// 실패한 err.md는 새 mtime(2000)으로 덮어쓰지 않고 이전 mtime(1000)과 기존 청크를 유지해야 함
		expect(ctx.fileMtimes['err.md']).toBe(1000);
		expect(ctx.fileMtimes['ok.md']).toBe(1000);
		expect(ctx.childChunks.map(c => c.id)).toEqual(['old_c', 'c_ok.md']);
		expect(mockOramaStore.deleteByIds).not.toHaveBeenCalledWith(['old_c']);
	});

	it('전역 배치 임베딩 오류 시 이진 분할 후 3회 연속 단일 파일 실패에서 예외를 전파하고 실패 파일을 기록하지 않는다', async () => {
		const files = Array.from({ length: 55 }).map((_, i) => ({ path: `file${i}.md`, stat: { mtime: 1000 } } as TFile));

		vi.mocked(fileProcessor.readAndPrepareFile).mockImplementation(async (f) => ({
			parentChunks: [{ id: `p_${f.path}`, path: f.path, text: 't' } as any],
			childChunks: [{ id: `c_${f.path}`, path: f.path, text: 't', parentId: `p_${f.path}`, embedding: null as any } as any],
			contentHash: 1,
			skip: false,
		}));

		vi.mocked(ctx.embedFn).mockRejectedValue(new Error('Batch Embed Error'));

		await expect(processFiles(files, ctx, 0, [])).rejects.toThrow('Batch Embed Error');

		expect(Notice).toHaveBeenCalledTimes(1);
		expect(Notice).toHaveBeenCalledWith(expect.stringContaining('Batch Embed Error'));
		expect(ctx.childChunks.length).toBe(0);
		expect(ctx.fileMtimes['file0.md']).toBeUndefined();
	});

	it('배치 중 독(poison) 파일 1개만 임베딩 오류를 내면 이진 분할로 정상 54개를 구출하고 실패 파일 1개만 반환한다', async () => {
		const files = Array.from({ length: 55 }).map((_, i) => ({ path: `file${i}.md`, stat: { mtime: 1000 } } as TFile));

		vi.mocked(fileProcessor.readAndPrepareFile).mockImplementation(async (f) => ({
			parentChunks: [{ id: `p_${f.path}`, path: f.path, text: f.path } as any],
			childChunks: [{ id: `c_${f.path}`, path: f.path, text: f.path, parentId: `p_${f.path}`, embedding: null as any } as any],
			contentHash: 1,
			skip: false,
		}));

		vi.mocked(ctx.embedFn).mockImplementation(async (texts: string[]) => {
			if (texts.some(t => t === 'file7.md')) {
				throw new Error('token limit exceeded');
			}
			return texts.map(() => [0.1, 0.2]);
		});

		const result = await processFiles(files, ctx, 0, []);

		expect(result.cancelled).toBe(false);
		expect(result.failedPaths).toEqual(['file7.md']);
		expect(ctx.fileMtimes['file7.md']).toBeUndefined();
		expect(ctx.fileMtimes['file0.md']).toBe(1000);
		expect(ctx.fileMtimes['file54.md']).toBe(1000);
		expect(ctx.childChunks.length).toBe(54);
	});

	it('일시적 배치 임베딩 오류(1회) 발생 시 이진 분할 재시도로 모든 파일을 정상 복구한다', async () => {
		const files = Array.from({ length: 55 }).map((_, i) => ({ path: `file${i}.md`, stat: { mtime: 1000 } } as TFile));

		vi.mocked(fileProcessor.readAndPrepareFile).mockImplementation(async (f) => ({
			parentChunks: [{ id: `p_${f.path}`, path: f.path, text: f.path } as any],
			childChunks: [{ id: `c_${f.path}`, path: f.path, text: f.path, parentId: `p_${f.path}`, embedding: null as any } as any],
			contentHash: 1,
			skip: false,
		}));

		vi.mocked(ctx.embedFn).mockImplementationOnce(async () => {
			throw new Error('Transient network error');
		}).mockImplementation(async (texts: string[]) => texts.map(() => [0.1, 0.2]));

		const result = await processFiles(files, ctx, 0, []);

		expect(result.cancelled).toBe(false);
		expect(result.failedPaths).toEqual([]);
		expect(ctx.childChunks.length).toBe(55);
	});

	it('should stop processing if cancelled (getIsDestroyed)', async () => {
		const files = [
			{ path: 'f1.md', stat: { mtime: 1000 } } as TFile,
			{ path: 'f2.md', stat: { mtime: 1000 } } as TFile
		];

		 
		vi.mocked(fileProcessor.readAndPrepareFile).mockResolvedValue({
			parentChunks: [{ id: 'p', path: 'any', text: 't' } as any],
			childChunks: [{ id: 'c', path: 'any', text: 't', parentId: 'p', embedding: null as any } as any],
			contentHash: 1, skip: false
		});

		isDestroyed = true; // Set to true immediately

		await processFiles(files, ctx, 0, []);

		// Should exit early without calling fileProcessor
		expect(fileProcessor.readAndPrepareFile).not.toHaveBeenCalled();
	});

	it('should stop processing if cancelled (processId changed)', async () => {
		const files = [
			{ path: 'f1.md', stat: { mtime: 1000 } } as TFile,
			{ path: 'f2.md', stat: { mtime: 1000 } } as TFile
		];
		
		vi.mocked(fileProcessor.readAndPrepareFile).mockImplementation(async () => {
			currentProcessId = 2; // Simulate a newer process started
			 
			return { parentChunks: [], childChunks: [], contentHash: 1, skip: false } as any;
		});

		await processFiles(files, ctx, 0, []);

		// Should only be called once because it cancelled before the second file
		expect(fileProcessor.readAndPrepareFile).toHaveBeenCalledTimes(1);
	});

	it('should incrementally store embeddings to embeddingStore and delete old embeddings when file is modified', async () => {
		const mockEmbeddingStore = {
			storeEmbeddings: vi.fn().mockResolvedValue(undefined),
			deleteEmbeddings: vi.fn().mockResolvedValue(undefined),
		};
		ctx.embeddingStore = mockEmbeddingStore as any;

		// Pre-populate ctx with an existing chunk for file1.md
		ctx.childChunks = [{ id: 'old_c1', path: 'file1.md', text: 'old', parentId: 'old_p1', chunkIndex: 0 }];
		ctx.parentChunks = [{ id: 'old_p1', path: 'file1.md', text: 'old', chunkIndex: 0 }];

		const files = [
			{ path: 'file1.md', stat: { mtime: 2000 } } as TFile
		];

		 
		vi.mocked(fileProcessor.readAndPrepareFile).mockResolvedValue({
			parentChunks: [{ id: 'new_p1', path: 'file1.md', text: 'new parent' } as any],
			childChunks: [{ id: 'new_c1', path: 'file1.md', text: 'new child', parentId: 'new_p1', embedding: null as any } as any],
			contentHash: 5678,
			skip: false
		});

		await processFiles(files, ctx, 0, []);

		// Old embedding should have been deleted from embeddingStore
		expect(mockEmbeddingStore.deleteEmbeddings).toHaveBeenCalledWith(['old_c1']);
		// New embedding should have been stored to embeddingStore
		expect(mockEmbeddingStore.storeEmbeddings).toHaveBeenCalled();
	});

	it('ctx.signal을 embedFn에 전달하고 AbortError 발생 시 실패 알림 없이 조용히 중단한다', async () => {
		const controller = new AbortController();
		ctx.signal = controller.signal;
		const abortErr = new Error('Aborted');
		abortErr.name = 'AbortError';
		ctx.embedFn = vi.fn().mockRejectedValue(abortErr);

		const files = [{ path: 'file1.md', stat: { mtime: 1000 } } as TFile];
		 
		vi.mocked(fileProcessor.readAndPrepareFile).mockResolvedValue({
			parentChunks: [{ id: 'p1', path: 'file1.md', text: 'parent' } as any],
			childChunks: [{ id: 'c1', path: 'file1.md', text: 'child', parentId: 'p1', embedding: null as any } as any],
			contentHash: 1234,
			skip: false,
		});

		await processFiles(files, ctx, 0, []);

		expect(ctx.embedFn).toHaveBeenCalledWith(['child'], controller.signal);
		expect(Notice).not.toHaveBeenCalled();
	});

	it('치명적 임베딩 오류(401) 발생 시 성공 분량을 체크포인트에 플러시하고 예외를 전파한다', async () => {
		const files = [
			{ path: 'ok.md', stat: { mtime: 1000 } } as TFile,
			{ path: 'unauth.md', stat: { mtime: 1000 } } as TFile,
		];
		vi.mocked(fileProcessor.readAndPrepareFile).mockImplementation(async (f) => ({
			parentChunks: [{ id: `p_${f.path}`, path: f.path, text: 'p' } as any],
			childChunks: [{ id: `c_${f.path}`, path: f.path, text: 'c', parentId: `p_${f.path}`, embedding: null as any } as any],
			contentHash: 1,
			skip: false,
		}));
		vi.mocked(checkpointManager.saveCheckpointIfNeeded).mockResolvedValue(0);
		vi.mocked(checkpointManager.flushCheckpoint).mockResolvedValue(1);
		vi.mocked(ctx.embedFn)
			.mockResolvedValueOnce([[0.1]])
			.mockRejectedValueOnce(new Error('401 Unauthorized'));

		await expect(processFiles(files, ctx, 0, [])).rejects.toThrow('401 Unauthorized');
		expect(checkpointManager.flushCheckpoint).toHaveBeenCalled();
		expect(ctx.persistCache).toHaveBeenCalled();
		expect(ragStore.incrementProcessed).toHaveBeenCalledTimes(1);
	});

	it('순차 모드에서 3회 연속 임베딩 실패 시 체크포인트를 플러시하고 예외를 전파한다', async () => {
		const files = [
			{ path: 'f1.md', stat: { mtime: 1000 } } as TFile,
			{ path: 'f2.md', stat: { mtime: 1000 } } as TFile,
			{ path: 'f3.md', stat: { mtime: 1000 } } as TFile,
		];
		vi.mocked(fileProcessor.readAndPrepareFile).mockImplementation(async (f) => ({
			parentChunks: [{ id: `p_${f.path}`, path: f.path, text: 'p' } as any],
			childChunks: [{ id: `c_${f.path}`, path: f.path, text: 'c', parentId: `p_${f.path}`, embedding: null as any } as any],
			contentHash: 1,
			skip: false,
		}));
		vi.mocked(checkpointManager.flushCheckpoint).mockResolvedValue(0);
		vi.mocked(ctx.embedFn).mockRejectedValue(new Error('500 Server Error'));

		await expect(processFiles(files, ctx, 0, [])).rejects.toThrow('500 Server Error');
		expect(ctx.embedFn).toHaveBeenCalledTimes(3);
		expect(checkpointManager.flushCheckpoint).toHaveBeenCalled();
	});

	it('배치 모드(50개 초과)에서도 체크포인트 갱신 시 persistCache를 호출한다', async () => {
		const files = Array.from({ length: 55 }).map((_, i) => ({ path: `b${i}.md`, stat: { mtime: 1000 } } as TFile));
		vi.mocked(fileProcessor.readAndPrepareFile).mockResolvedValue({
			parentChunks: [{ id: 'p', path: 'mock', text: 'parent' } as any],
			childChunks: [{ id: 'c', path: 'mock', text: 'child', parentId: 'p', embedding: null as any } as any],
			contentHash: 1,
			skip: false,
		});
		vi.mocked(ctx.embedFn).mockResolvedValue(Array(32).fill([0.1]));
		vi.mocked(checkpointManager.saveCheckpointIfNeeded).mockResolvedValue(32);

		await processFiles(files, ctx, 0, []);

		expect(ctx.persistCache).toHaveBeenCalled();
	});

	it('onDocumentEmbedded 콜백이 제공되면 Orama 적재 직후 Centroid를 갱신하고 childChunks.embedding 참조를 해제한다', async () => {
		const onDocumentEmbedded = vi.fn();
		const onDocumentRemoved = vi.fn();
		ctx.onDocumentEmbedded = onDocumentEmbedded;
		ctx.onDocumentRemoved = onDocumentRemoved;
		ctx.childChunks = [{ id: 'old_c', path: 'doc.md', text: 'old', parentId: 'old_p', chunkIndex: 0 }];
		ctx.parentChunks = [{ id: 'old_p', path: 'doc.md', text: 'old', chunkIndex: 0 }];

		vi.mocked(fileProcessor.readAndPrepareFile).mockResolvedValue({
			parentChunks: [{ id: 'new_p', path: 'doc.md', text: 'new', chunkIndex: 0 }],
			childChunks: [{ id: 'new_c', path: 'doc.md', text: 'new', parentId: 'new_p', chunkIndex: 0 }],
			contentHash: 99,
			skip: false,
		});

		await processFiles([{ path: 'doc.md', stat: { mtime: 2000 } } as TFile], ctx, 0, []);

		expect(onDocumentRemoved).toHaveBeenCalledWith('doc.md');
		expect(onDocumentEmbedded).toHaveBeenCalledWith('doc.md', expect.any(Array));
		expect(ctx.childChunks[0].embedding).toBeUndefined();
	});

	it('순차 모드에서도 단일 파일의 청크가 512개를 초과하면 CHUNK_EMBED_BATCH 단위로 분할 임베딩한다', async () => {
		const bigChildren = Array.from({ length: 600 }, (_, i) => ({
			id: `c_${i}`,
			path: 'big.pdf',
			text: `chunk ${i}`,
			parentId: 'p_0',
			chunkIndex: i,
		}));
		ctx.embedFn = vi.fn().mockImplementation(async (texts: string[]) => texts.map(() => [0.1]));
		vi.mocked(fileProcessor.readAndPrepareFile).mockResolvedValue({
			parentChunks: [{ id: 'p_0', path: 'big.pdf', text: 'parent', chunkIndex: 0 }],
			childChunks: bigChildren,
			contentHash: 777,
			skip: false,
		});

		await processFiles([{ path: 'big.pdf', stat: { mtime: 1000 } } as TFile], ctx, 0, []);

		expect(ctx.embedFn).toHaveBeenCalledTimes(2);
		expect(vi.mocked(ctx.embedFn).mock.calls[0][0]).toHaveLength(512);
		expect(vi.mocked(ctx.embedFn).mock.calls[1][0]).toHaveLength(88);
	});
});

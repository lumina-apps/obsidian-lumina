import { describe, it, expect, vi, beforeEach } from 'vitest';
import { loadIndex, saveIndex, saveCheckpoint, loadCheckpoint, deleteCheckpoint } from './indexPersistence';
import { App } from 'obsidian';
import { SCHEMA_VERSION } from '../../shared/types/rag.types';
import * as debugLoggerModule from '../../shared/debugLogger';

vi.mock('../../shared/debugLogger', () => ({
	debugLogger: {
		logError: vi.fn(),
		logWarn: vi.fn(),
		logSystem: vi.fn()
	}
}));
vi.mock('obsidian', () => ({
	normalizePath: vi.fn((p) => p)
}));

describe('indexPersistence', () => {
	const mockApp = {
		vault: {
			configDir: '.obsidian',
			adapter: {
				exists: vi.fn(),
				read: vi.fn(),
				write: vi.fn(),
				mkdir: vi.fn(),
				remove: vi.fn(),
			}
		}
	} as unknown as App;

	beforeEach(() => {
		vi.clearAllMocks();
	});

	describe('loadIndex', () => {
		it('should return empty result if file does not exist', async () => {
			vi.mocked(mockApp.vault.adapter.exists).mockResolvedValue(false);
			const result = await loadIndex(mockApp, 'test-model', 'proj');
			expect(result.chunks).toEqual([]);
			expect(result.needsFullReindex).toBe(false);
		});

		it('should trigger full reindex if schema version mismatch', async () => {
			vi.mocked(mockApp.vault.adapter.exists).mockResolvedValue(true);
			vi.mocked(mockApp.vault.adapter.read).mockResolvedValue(JSON.stringify({
				version: SCHEMA_VERSION - 1,
				modelName: 'test-model'
			}));
			const result = await loadIndex(mockApp, 'test-model', 'proj');
			expect(result.needsFullReindex).toBe(true);
			expect(debugLoggerModule.debugLogger.logSystem).toHaveBeenCalled();
		});

		it('should trigger full reindex if model name mismatch', async () => {
			vi.mocked(mockApp.vault.adapter.exists).mockResolvedValue(true);
			vi.mocked(mockApp.vault.adapter.read).mockResolvedValue(JSON.stringify({
				version: SCHEMA_VERSION,
				modelName: 'old-model'
			}));
			const result = await loadIndex(mockApp, 'new-model', 'proj');
			expect(result.needsFullReindex).toBe(true);
		});

		it('should load data correctly', async () => {
			vi.mocked(mockApp.vault.adapter.exists).mockResolvedValue(true);
			const data = {
				version: SCHEMA_VERSION,
				modelName: 'model',
				chunks: [{ path: 'a.md', content: 'test' }],
				childChunks: [],
				fileMtimes: { 'a.md': 100 },
				fileHashes: { 'a.md': 999 }
			};
			vi.mocked(mockApp.vault.adapter.read).mockResolvedValue(JSON.stringify(data));
			
			const result = await loadIndex(mockApp, 'model', 'proj');
			expect(result.needsFullReindex).toBe(false);
			expect(result.indexedPaths.has('a.md')).toBe(true);
			expect(result.fileMtimes['a.md']).toBe(100);
		});

		it('should recover from .bak when primary index is corrupted', async () => {
			const validBackup = JSON.stringify({
				version: SCHEMA_VERSION,
				modelName: 'model',
				chunks: [{ path: 'recovered.md', content: 'backup' }],
				childChunks: [],
				fileMtimes: { 'recovered.md': 200 },
				fileHashes: { 'recovered.md': 888 }
			});
			vi.mocked(mockApp.vault.adapter.exists).mockResolvedValue(true);
			vi.mocked(mockApp.vault.adapter.read)
				.mockResolvedValueOnce('{corrupted-json')
				.mockResolvedValueOnce(validBackup);

			const result = await loadIndex(mockApp, 'model', 'proj');
			expect(result.needsFullReindex).toBe(false);
			expect(result.indexedPaths.has('recovered.md')).toBe(true);
		});

		it('should return needsFullReindex if both primary and backup fail', async () => {
			vi.mocked(mockApp.vault.adapter.exists).mockImplementation(async (p: string) => !p.endsWith('.bak'));
			vi.mocked(mockApp.vault.adapter.read).mockResolvedValueOnce('{corrupted-json');

			const result = await loadIndex(mockApp, 'model', 'proj');
			expect(result.needsFullReindex).toBe(true);
		});
	});

	describe('saveIndex', () => {
		it('should write data to adapter and remove child chunk embeddings', async () => {
			vi.mocked(mockApp.vault.adapter.exists).mockResolvedValue(true);
			
			const chunks = [{ path: 'a.md', id: 'p1', content: 'c1' }] as any;
			const childChunks = [{ id: 'c1', parentId: 'p1', content: 'c1', embedding: [0.1] }] as any;
			
			await saveIndex(mockApp, 'model', chunks, childChunks, { 'a.md': 100 }, { 'a.md': 999 }, 'proj');
			
			expect(mockApp.vault.adapter.write).toHaveBeenCalled();
			const writeCall = vi.mocked(mockApp.vault.adapter.write).mock.calls[0];
			const writtenData = JSON.parse(writeCall[1] as string);
			expect(writtenData.childChunks[0].embedding).toBeUndefined(); // Embedding removed
		});

		it('should perform atomic write via .tmp and rename when adapter.rename is available', async () => {
			const renameMock = vi.fn().mockResolvedValue(undefined);
			(mockApp.vault.adapter as unknown as { rename?: typeof renameMock }).rename = renameMock;
			vi.mocked(mockApp.vault.adapter.exists).mockResolvedValue(true);

			await saveIndex(mockApp, 'model', [], [], {}, {}, 'proj');

			expect(mockApp.vault.adapter.write).toHaveBeenCalledWith(
				expect.stringMatching(/\.tmp$/),
				expect.any(String)
			);
			expect(renameMock).toHaveBeenCalled();
			delete (mockApp.vault.adapter as unknown as { rename?: typeof renameMock }).rename;
		});

		it('rename(tmp -> index) 실패 시 직접 쓰기 폴백을 수행하고 .tmp 파일을 정리한다', async () => {
			const renameMock = vi.fn()
				.mockRejectedValueOnce(new Error('EPERM bak'))
				.mockRejectedValueOnce(new Error('EPERM primary'));
			(mockApp.vault.adapter as unknown as { rename?: typeof renameMock }).rename = renameMock;
			vi.mocked(mockApp.vault.adapter.exists).mockResolvedValue(true);
			vi.mocked(mockApp.vault.adapter.write).mockResolvedValue(undefined);
			vi.mocked(mockApp.vault.adapter.remove).mockResolvedValue(undefined);

			await saveIndex(mockApp, 'model', [], [], {}, {}, 'proj');

			expect(mockApp.vault.adapter.write).toHaveBeenCalledWith(
				expect.stringMatching(/index_proj\.json$/),
				expect.any(String),
			);
			expect(mockApp.vault.adapter.remove).toHaveBeenCalledWith(
				expect.stringMatching(/index_proj\.json\.tmp$/),
			);
			delete (mockApp.vault.adapter as unknown as { rename?: typeof renameMock }).rename;
		});

		it('rename과 직접 쓰기 폴백이 모두 실패하면 예외를 호출부로 전파한다', async () => {
			const renameMock = vi.fn().mockRejectedValue(new Error('EPERM'));
			(mockApp.vault.adapter as unknown as { rename?: typeof renameMock }).rename = renameMock;
			vi.mocked(mockApp.vault.adapter.exists).mockResolvedValue(true);
			vi.mocked(mockApp.vault.adapter.write)
				.mockResolvedValueOnce(undefined) // .tmp write 성공
				.mockRejectedValueOnce(new Error('Disk full')); // 직접 쓰기 폴백 실패

			await expect(saveIndex(mockApp, 'model', [], [], {}, {}, 'proj')).rejects.toThrow('Disk full');
			delete (mockApp.vault.adapter as unknown as { rename?: typeof renameMock }).rename;
		});

		it('chunkConfig가 전달되면 저장 및 로드 결과에 그대로 보존된다', async () => {
			const chunkConfig = {
				parentChunkSize: 1800,
				parentChunkOverlap: 150,
				childChunkSize: 240,
				childChunkOverlap: 30,
			};
			vi.mocked(mockApp.vault.adapter.exists).mockResolvedValue(true);
			vi.mocked(mockApp.vault.adapter.write).mockResolvedValue(undefined);

			await saveIndex(mockApp, 'model', [], [], {}, {}, 'proj', chunkConfig);

			const written = vi.mocked(mockApp.vault.adapter.write).mock.calls[0][1] as string;
			vi.mocked(mockApp.vault.adapter.read).mockResolvedValue(written);
			const loaded = await loadIndex(mockApp, 'model', 'proj');
			expect(loaded.chunkConfig).toEqual(chunkConfig);
		});
	});

	describe('Checkpoints', () => {
		it('should save checkpoint correctly', async () => {
			vi.mocked(mockApp.vault.adapter.exists).mockResolvedValue(false);
			await saveCheckpoint(mockApp, ['a.md'], 1, 1000, 'proj');
			expect(mockApp.vault.adapter.mkdir).toHaveBeenCalled();
			expect(mockApp.vault.adapter.write).toHaveBeenCalled();
		});

		it('should load checkpoint correctly', async () => {
			vi.mocked(mockApp.vault.adapter.exists).mockResolvedValue(true);
			vi.mocked(mockApp.vault.adapter.read).mockResolvedValue(JSON.stringify({
				processedPaths: ['a.md'],
				totalFiles: 1,
				startedAt: 1000,
				lastSavedAt: 2000
			}));
			const cp = await loadCheckpoint(mockApp, 'proj');
			expect(cp?.processedPaths).toEqual(['a.md']);
		});

		it('should return null for invalid checkpoint', async () => {
			vi.mocked(mockApp.vault.adapter.exists).mockResolvedValue(true);
			vi.mocked(mockApp.vault.adapter.read).mockResolvedValue(JSON.stringify({ invalid: true }));
			const cp = await loadCheckpoint(mockApp, 'proj');
			expect(cp).toBeNull();
		});

		it('should delete checkpoint if exists', async () => {
			vi.mocked(mockApp.vault.adapter.exists).mockResolvedValue(true);
			await deleteCheckpoint(mockApp, 'proj');
			expect(mockApp.vault.adapter.remove).toHaveBeenCalled();
		});
	});
});

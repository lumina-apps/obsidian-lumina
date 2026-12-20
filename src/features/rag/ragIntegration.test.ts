import { describe, it, expect, vi, beforeEach } from 'vitest';
import { VaultIndexer } from './indexer';
import { searchVault } from './search';
import { App, TFile } from 'obsidian';
import { EmbeddingStore } from './embeddingStore';

class FakeEmbeddingStore {
	private store = new Map<string, { id: string; modelName: string; embedding: number[]; dim: number }>();
	private modelName: string = '';
	private projectId: string = '';

	async init(modelName: string, projectId?: string) {
		this.modelName = modelName;
		this.projectId = projectId || 'default';
	}

	async storeEmbeddings(chunks: Array<{ id: string; embedding?: number[] | Float32Array }>) {
		for (const chunk of chunks) {
			if (chunk.embedding) {
				const embeddingArr = Array.isArray(chunk.embedding)
					? chunk.embedding
					: Array.from(chunk.embedding);
				this.store.set(chunk.id, {
					id: chunk.id,
					modelName: this.modelName,
					embedding: embeddingArr,
					dim: embeddingArr.length,
				});
			}
		}
	}

	async loadEmbeddings(chunks: Array<{ id: string; embedding?: number[] | Float32Array }>): Promise<void> {
		for (const chunk of chunks) {
			const record = this.store.get(chunk.id);
			if (record) {
				chunk.embedding = record.embedding;
			}
		}
	}

	async deleteEmbeddings(chunkIds: string[]) {
		for (const id of chunkIds) {
			this.store.delete(id);
		}
	}

	async clear() {
		this.store.clear();
	}

	close() {}
}

describe('RAG Pipeline Integration', () => {
	let fakeFiles: Map<string, string>;
	let fakeMtimes: Map<string, number>;
	let mockApp: any;
	let mockEmbedFn: any;
	let mockParseBinaryFn: any;
	let mockSettings: any;
	let fakeEmbeddingStore: FakeEmbeddingStore;

	beforeEach(() => {
		fakeFiles = new Map();
		fakeMtimes = new Map();

		// 가상 파일 시스템 셋업
		fakeFiles.set('test_vault/note1.md', '# Hello World\nThis is the first note containing important project info.');
		fakeMtimes.set('test_vault/note1.md', 1000);

		fakeFiles.set('test_vault/note2.md', '# RAG Integration\nLet us verify that indexing works correctly with embedding stores.');
		fakeMtimes.set('test_vault/note2.md', 1000);

		mockEmbedFn = vi.fn().mockImplementation(async (texts: string[]) => {
			// 의미적으로 구별 가능한 단위 직교 벡터 생성 (변별력 보장)
			return texts.map(text => {
				const lower = text.toLowerCase();
				if (lower.includes('rag') || lower.includes('integration')) {
					return [0.1, 0.95, 0.1];
				}
				if (lower.includes('hello') || lower.includes('important')) {
					return [0.95, 0.1, 0.1];
				}
				if (lower.includes('feature') || lower.includes('new')) {
					return [0.1, 0.1, 0.95];
				}
				return [0.5, 0.5, 0.5];
			});
		});

		mockParseBinaryFn = vi.fn().mockResolvedValue('');

		mockSettings = {
			parentChunkSize: 1000,
			parentChunkOverlap: 200,
			childChunkSize: 200,
			childChunkOverlap: 40,
			syncMode: 'watch',
			maxFileSizeMB: 10,
			excludedFolders: [],
		};

		fakeEmbeddingStore = new FakeEmbeddingStore();

		// Obsidian App Mock
		const mockVault = {
			configDir: '.obsidian',
			getFiles: () => {
				const files: TFile[] = [];
				for (const [path] of fakeFiles.entries()) {
					if (path.includes('.obsidian')) continue;
					const ext = path.split('.').pop() || '';
					files.push({
						path,
						name: path.split('/').pop() || '',
						extension: ext,
						vault: mockVault,
						stat: {
							size: fakeFiles.get(path)?.length || 0,
							mtime: fakeMtimes.get(path) || 1000,
						},
					} as unknown as TFile);
				}
				return files;
			},
			getMarkdownFiles: () => {
				const files: TFile[] = [];
				for (const [path] of fakeFiles.entries()) {
					if (path.endsWith('.md') && !path.includes('.obsidian')) {
						files.push({
							path,
							name: path.split('/').pop() || '',
							extension: 'md',
							vault: mockVault,
							stat: {
								size: fakeFiles.get(path)?.length || 0,
								mtime: fakeMtimes.get(path) || 1000,
							},
						} as unknown as TFile);
					}
				}
				return files;
			},
			read: async (file: TFile) => {
				return fakeFiles.get(file.path) || '';
			},
			adapter: {
				exists: async (path: string) => {
					return fakeFiles.has(path);
				},
				read: async (path: string) => {
					if (!fakeFiles.has(path)) throw new Error(`File not found: ${path}`);
					return fakeFiles.get(path)!;
				},
				write: async (path: string, content: string) => {
					fakeFiles.set(path, content);
				},
				remove: async (path: string) => {
					fakeFiles.delete(path);
				},
				mkdir: async (_path: string) => {},
			},
		};

		mockApp = {
			vault: mockVault,
		};
	});

	it('should run indexVault, persist index state, and retrieve results via hybridSearch', async () => {
		const indexer = new VaultIndexer({
			app: mockApp as unknown as App,
			embedFn: mockEmbedFn,
			parseBinaryFn: mockParseBinaryFn,
			settings: mockSettings,
			includedPaths: [],
			excludedPaths: [],
			chatHistoryPath: 'chat_history',
			modelName: 'test-embedding-model',
			projectId: 'test_project',
			embeddingStore: fakeEmbeddingStore as unknown as EmbeddingStore,
		});

		// 1. Orama 초기화 및 전체 인덱싱 수행
		await indexer.initOramaStore();
		await indexer.indexVault();

		// 인덱스 생성 확인
		expect(indexer.indexedParentChunks.length).toBe(2);
		expect(indexer.indexedChildChunks.length).toBe(2);
		expect(indexer.indexedFileCount).toBe(2);
		expect(mockEmbedFn).toHaveBeenCalled();

		// 2. 디스크에 index.json이 저장되었는지 가상 파일 시스템 검증
		const persistedPath = '.obsidian/plugins/lumina/storage/index_test_project.json';
		expect(fakeFiles.has(persistedPath)).toBe(true);

		const rawPersisted = fakeFiles.get(persistedPath)!;
		const parsed = JSON.parse(rawPersisted);
		expect(parsed.modelName).toBe('test-embedding-model');
		expect(parsed.chunks.length).toBe(2);

		// 3. 하이브리드 검색 실행 검증
		const searchResults = await searchVault(
			'RAG Integration',
			indexer.indexedParentChunks,
			indexer.oramaDb,
			mockEmbedFn,
			5,
			0.1, // 코사인 유사도 하한 임계값을 낮춰 결과 검증이 잘 되도록 설정
			0.5,
		);

		expect(searchResults.length).toBeGreaterThan(0);
		// 'RAG Integration' 관련 컨텐츠가 가장 상위에 오는지 확인
		expect(searchResults[0].chunk.text).toContain('RAG Integration');

		// 4. 새 파일 추가 시 증분 업데이트 검증
		fakeFiles.set('test_vault/note3.md', '# New Feature\nThis is a newly added feature note for verification.');
		fakeMtimes.set('test_vault/note3.md', 1000);

		// indexer의 updateIndex 호출
		await indexer.updateIndex();

		expect(indexer.indexedFileCount).toBe(3);
		expect(indexer.indexedParentChunks.length).toBe(3);

		// 5. 새로운 인덱서 인스턴스에서 디스크에 저장된 인덱스 및 EmbeddingStore 복원 검증
		mockEmbedFn.mockClear();
		const newIndexer = new VaultIndexer({
			app: mockApp as unknown as App,
			embedFn: mockEmbedFn,
			parseBinaryFn: mockParseBinaryFn,
			settings: mockSettings,
			includedPaths: [],
			excludedPaths: [],
			chatHistoryPath: 'chat_history',
			modelName: 'test-embedding-model',
			projectId: 'test_project',
			embeddingStore: fakeEmbeddingStore as unknown as EmbeddingStore,
		});

		await newIndexer.loadExistingIndex();

		// 이미 저장된 3개 파일이 디스크에서 복원되고, FakeEmbeddingStore.loadEmbeddings가 실행되어 재임베딩이 발생하지 않음
		expect(newIndexer.indexedFileCount).toBe(3);
		expect(newIndexer.indexedParentChunks.length).toBe(3);
		expect(mockEmbedFn).not.toHaveBeenCalled();

		// Orama 적재 이후 메모리 이중 점유 해제를 위해 childChunks.embedding은 비워지고 documentCentroids만 유지되는지 확인
		expect(newIndexer.documentCentroids.size).toBe(3);
		for (const centroid of newIndexer.documentCentroids.values()) {
			expect(centroid).toBeInstanceOf(Float32Array);
			expect(centroid.length).toBeGreaterThan(0);
		}
		for (const chunk of newIndexer.indexedChildChunks) {
			expect(chunk.embedding).toBeUndefined();
		}
	});

	it('파일 수정(내용/mtime 변경) 후 updateIndex 호출 시 해당 파일만 재색인하고 검색·centroid를 갱신한다', async () => {
		const indexer = new VaultIndexer({
			app: mockApp as unknown as App,
			embedFn: mockEmbedFn,
			parseBinaryFn: mockParseBinaryFn,
			settings: mockSettings,
			includedPaths: [],
			excludedPaths: [],
			chatHistoryPath: 'chat_history',
			modelName: 'test-embedding-model',
			projectId: 'test_project_modify',
			embeddingStore: fakeEmbeddingStore as unknown as EmbeddingStore,
		});

		await indexer.initOramaStore();
		await indexer.indexVault();
		const prevCentroid = indexer.documentCentroids.get('test_vault/note1.md');
		expect(prevCentroid).toBeInstanceOf(Float32Array);

		// note1의 내용과 mtime을 변경 (새 키워드 'feature'로 다른 벡터 방향 유도)
		fakeFiles.set('test_vault/note1.md', '# New Feature Update\nCompletely rewritten new feature specification.');
		fakeMtimes.set('test_vault/note1.md', 2000);
		mockEmbedFn.mockClear();

		await indexer.updateIndex();

		// 수정된 note1만 재임베딩되어야 함
		expect(mockEmbedFn).toHaveBeenCalledTimes(1);
		const embeddedTexts = mockEmbedFn.mock.calls[0][0] as string[];
		expect(embeddedTexts.some(t => t.includes('New Feature Update'))).toBe(true);
		expect(embeddedTexts.some(t => t.includes('RAG Integration'))).toBe(false);

		const results = await searchVault(
			'New Feature Update',
			indexer.indexedParentChunks,
			indexer.oramaDb,
			mockEmbedFn,
			5,
			0.1,
			0.5,
		);
		expect(results.length).toBeGreaterThan(0);
		expect(results[0].chunk.path).toBe('test_vault/note1.md');

		const updatedCentroid = indexer.documentCentroids.get('test_vault/note1.md');
		expect(updatedCentroid).toBeInstanceOf(Float32Array);
		expect(Array.from(updatedCentroid ?? [])).not.toEqual(Array.from(prevCentroid ?? []));
	});

	it('파일 삭제 후 updateIndex 호출 시 청크·centroid·검색 결과에서 제거된다', async () => {
		const indexer = new VaultIndexer({
			app: mockApp as unknown as App,
			embedFn: mockEmbedFn,
			parseBinaryFn: mockParseBinaryFn,
			settings: mockSettings,
			includedPaths: [],
			excludedPaths: [],
			chatHistoryPath: 'chat_history',
			modelName: 'test-embedding-model',
			projectId: 'test_project_delete',
			embeddingStore: fakeEmbeddingStore as unknown as EmbeddingStore,
		});

		await indexer.initOramaStore();
		await indexer.indexVault();
		expect(indexer.indexedFileCount).toBe(2);

		fakeFiles.delete('test_vault/note2.md');
		fakeMtimes.delete('test_vault/note2.md');

		await indexer.updateIndex();

		expect(indexer.indexedFileCount).toBe(1);
		expect(indexer.indexedParentChunks.some(c => c.path === 'test_vault/note2.md')).toBe(false);
		expect(indexer.documentCentroids.has('test_vault/note2.md')).toBe(false);

		const results = await searchVault(
			'RAG Integration',
			indexer.indexedParentChunks,
			indexer.oramaDb,
			mockEmbedFn,
			5,
			0.0,
			0.5,
		);
		expect(results.some(r => r.chunk.path === 'test_vault/note2.md')).toBe(false);
	});

	it('excludedPaths에 지정된 폴더의 문서는 인덱싱·centroid·검색 결과에서 제외된다', async () => {
		fakeFiles.set('private/secret.md', '# Secret Feature\nConfidential private rag integration document.');
		fakeMtimes.set('private/secret.md', 1000);

		const indexer = new VaultIndexer({
			app: mockApp as unknown as App,
			embedFn: mockEmbedFn,
			parseBinaryFn: mockParseBinaryFn,
			settings: mockSettings,
			includedPaths: [],
			excludedPaths: ['private'],
			chatHistoryPath: 'chat_history',
			modelName: 'test-embedding-model',
			projectId: 'test_project_exclude',
			embeddingStore: fakeEmbeddingStore as unknown as EmbeddingStore,
		});

		await indexer.initOramaStore();
		await indexer.indexVault();

		expect(indexer.indexedParentChunks.some(c => c.path === 'private/secret.md')).toBe(false);
		expect(indexer.documentCentroids.has('private/secret.md')).toBe(false);

		const results = await searchVault(
			'Confidential',
			indexer.indexedParentChunks,
			indexer.oramaDb,
			mockEmbedFn,
			5,
			0.0,
			0.5,
		);
		expect(results.some(r => r.chunk.path === 'private/secret.md')).toBe(false);
	});

	it('저장소에서 임베딩이 누락된 청크는 다음 인스턴스의 updateIndex에서 자가 복구된다', async () => {
		const indexer = new VaultIndexer({
			app: mockApp as unknown as App,
			embedFn: mockEmbedFn,
			parseBinaryFn: mockParseBinaryFn,
			settings: mockSettings,
			includedPaths: [],
			excludedPaths: [],
			chatHistoryPath: 'chat_history',
			modelName: 'test-embedding-model',
			projectId: 'test_project_heal',
			embeddingStore: fakeEmbeddingStore as unknown as EmbeddingStore,
		});

		await indexer.initOramaStore();
		await indexer.indexVault();

		// note2.md의 청크 임베딩만 저장소에서 제거하여 누락 상태 재현
		const note2ChunkIds = indexer.indexedChildChunks
			.filter(c => c.path === 'test_vault/note2.md')
			.map(c => c.id);
		expect(note2ChunkIds.length).toBeGreaterThan(0);
		await fakeEmbeddingStore.deleteEmbeddings(note2ChunkIds);

		mockEmbedFn.mockClear();
		const healedIndexer = new VaultIndexer({
			app: mockApp as unknown as App,
			embedFn: mockEmbedFn,
			parseBinaryFn: mockParseBinaryFn,
			settings: mockSettings,
			includedPaths: [],
			excludedPaths: [],
			chatHistoryPath: 'chat_history',
			modelName: 'test-embedding-model',
			projectId: 'test_project_heal',
			embeddingStore: fakeEmbeddingStore as unknown as EmbeddingStore,
		});

		await healedIndexer.updateIndex();

		// 누락된 note2.md만 재임베딩되어야 함
		expect(mockEmbedFn).toHaveBeenCalled();
		const allEmbeddedTexts = (mockEmbedFn.mock.calls as Array<[string[]]>).flatMap((call) => call[0]);
		expect(allEmbeddedTexts.some((t: string) => t.includes('RAG Integration'))).toBe(true);
		expect(allEmbeddedTexts.some((t: string) => t.includes('Hello World'))).toBe(false);
		expect(healedIndexer.documentCentroids.has('test_vault/note2.md')).toBe(true);

		const results = await searchVault(
			'RAG Integration',
			healedIndexer.indexedParentChunks,
			healedIndexer.oramaDb,
			mockEmbedFn,
			5,
			0.1,
			0.5,
		);
		expect(results.length).toBeGreaterThan(0);
		expect(results[0].chunk.path).toBe('test_vault/note2.md');
	});
});

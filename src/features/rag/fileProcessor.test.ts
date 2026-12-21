import { describe, it, expect, vi } from 'vitest';
import { readAndPrepareFile } from './fileProcessor';
import { App, TFile } from 'obsidian';
import * as DocumentParserRouter from './parsers/DocumentParserRouter';
import * as chunker from './chunker';
import * as hashModule from '../../shared/utils/hash';


vi.mock('./chunker', () => ({
	chunkDocument: vi.fn()
}));
vi.mock('./parsers/DocumentParserRouter', () => ({
	BINARY_EXTENSIONS: new Set(['pdf', 'docx', 'xlsx', 'xls', 'pptx', 'epub']),
	DocumentParserRouter: {
		parseText: vi.fn()
	}
}));
vi.mock('../../shared/utils/hash', () => ({
	hashString: vi.fn()
}));
vi.mock('../../shared/utils/markdownPreprocessor', () => ({
	preprocessMarkdown: vi.fn((text) => text)
}));

describe('fileProcessor', () => {
	const mockApp = {
		vault: {
			read: vi.fn(),
			readBinary: vi.fn(),
		}
	} as unknown as App;
	
	const parseBinaryFn = vi.fn();

	it('should skip if hash matches and path is indexed', async () => {
		const f = { path: 'skip.md', extension: 'md', stat: { mtime: 100 } } as TFile;
		vi.mocked(mockApp.vault.read).mockResolvedValue('same content');
		vi.mocked(DocumentParserRouter.DocumentParserRouter.parseText).mockResolvedValue('same content');
		vi.mocked(hashModule.hashString).mockReturnValue(12345);
		
		const indexedPaths = new Set(['skip.md']);
		const hashes = { 'skip.md': 12345 };

		const result = await readAndPrepareFile(f, mockApp, parseBinaryFn, 100, 10, 50, 5, hashes, indexedPaths);
		
		expect(result.skip).toBe(true);
		expect(result.contentHash).toBe(12345);
		expect(chunker.chunkDocument).not.toHaveBeenCalled();
	});

	it('should not skip if hash is different', async () => {
		const f = { path: 'noskip.md', extension: 'md', stat: { mtime: 100 } } as TFile;
		vi.mocked(mockApp.vault.read).mockResolvedValue('different content');
		vi.mocked(DocumentParserRouter.DocumentParserRouter.parseText).mockResolvedValue('different content');
		vi.mocked(hashModule.hashString).mockReturnValue(54321);
		vi.mocked(chunker.chunkDocument).mockReturnValue({ parentChunks: [], childChunks: [] } as any);
		
		const indexedPaths = new Set(['noskip.md']);
		const hashes = { 'noskip.md': 12345 };

		const result = await readAndPrepareFile(f, mockApp, parseBinaryFn, 100, 10, 50, 5, hashes, indexedPaths);
		
		expect(result.skip).toBe(false);
		expect(chunker.chunkDocument).toHaveBeenCalled();
	});

	it('should read binary files properly', async () => {
		const f = { path: 'test.pdf', extension: 'pdf', stat: { mtime: 100 } } as TFile;
		vi.mocked(mockApp.vault.readBinary).mockResolvedValue(new ArrayBuffer(8));
		parseBinaryFn.mockResolvedValue('pdf content');
		vi.mocked(chunker.chunkDocument).mockReturnValue({ parentChunks: [], childChunks: [] });
		vi.mocked(hashModule.hashString).mockReturnValue(111);
		
		const result = await readAndPrepareFile(f, mockApp, parseBinaryFn, 100, 10, 50, 5, {}, new Set());
		expect(mockApp.vault.readBinary).toHaveBeenCalledWith(f);
		expect(parseBinaryFn).toHaveBeenCalled();
		expect(result.skip).toBe(false);
	});

	it('should return empty and false for empty content', async () => {
		const f = { path: 'empty.md', extension: 'md', stat: { mtime: 100 } } as TFile;
		vi.mocked(mockApp.vault.read).mockResolvedValue('');
		vi.mocked(DocumentParserRouter.DocumentParserRouter.parseText).mockResolvedValue('');
		
		const result = await readAndPrepareFile(f, mockApp, parseBinaryFn, 100, 10, 50, 5, {}, new Set());
		expect(result.parentChunks).toEqual([]);
		expect(result.skip).toBe(false);
	});

	it('should handle undefined extension without throwing toLowerCase error', async () => {
		const f = { path: 'LICENSE', extension: undefined, stat: { mtime: 100 } } as unknown as TFile;
		vi.mocked(mockApp.vault.read).mockResolvedValue('MIT License');
		vi.mocked(DocumentParserRouter.DocumentParserRouter.parseText).mockResolvedValue('MIT License');
		vi.mocked(chunker.chunkDocument).mockReturnValue({ parentChunks: [], childChunks: [] });
		vi.mocked(hashModule.hashString).mockReturnValue(999);

		const result = await readAndPrepareFile(f, mockApp, parseBinaryFn, 100, 10, 50, 5, {}, new Set());
		expect(result.skip).toBe(false);
	});

	it('should exclude Lumina chat history files identified by serialization markers', async () => {
		const markers = [
			'<!-- LUMINA_HISTORY_DATA_V2: eyJpZCI6IjEifQ== -->',
			'<!-- LUMINA_HISTORY_DATA: {"id":"1"} -->',
			'<!-- LUMINA_SPLIT_HISTORY_V1: eyJpZCI6IjEifQ== -->',
		];

		for (const marker of markers) {
			vi.mocked(chunker.chunkDocument).mockClear();
			const f = { path: 'OldChats/session.md', extension: 'md', stat: { mtime: 100 } } as TFile;
			vi.mocked(mockApp.vault.read).mockResolvedValue(`# Session\n\n**👤 You**\nhello\n\n${marker}\n`);

			const result = await readAndPrepareFile(f, mockApp, parseBinaryFn, 100, 10, 50, 5, {}, new Set());
			expect(result).toEqual({ parentChunks: [], childChunks: [], contentHash: 0, skip: false });
			expect(chunker.chunkDocument).not.toHaveBeenCalled();
		}
	});

	it('should index exported chat markdown files that have no history serialization marker', async () => {
		vi.mocked(chunker.chunkDocument).mockClear();
		const f = { path: 'Lumina Exports/261122_0800 - Topic.md', extension: 'md', stat: { mtime: 100 } } as TFile;
		const exportedContent = '# Topic\n\n- **Date**: 2026-11-22\n\n---\n\n**👤 You**\n\nQuestion\n\n---\n\n**✦ Lumina**\n\nAnswer';
		vi.mocked(mockApp.vault.read).mockResolvedValue(exportedContent);
		vi.mocked(DocumentParserRouter.DocumentParserRouter.parseText).mockResolvedValue(exportedContent);
		vi.mocked(hashModule.hashString).mockReturnValue(777);
		vi.mocked(chunker.chunkDocument).mockReturnValue({
			parentChunks: [{ id: 'p1', path: f.path, text: exportedContent, chunkIndex: 0 }],
			childChunks: [],
		});

		const result = await readAndPrepareFile(f, mockApp, parseBinaryFn, 100, 10, 50, 5, {}, new Set());
		expect(result.skip).toBe(false);
		expect(result.parentChunks).toHaveLength(1);
		expect(chunker.chunkDocument).toHaveBeenCalledTimes(1);
	});

	it('빈 frontmatter(tags: null, aliases: null)는 null 문자열로 변환해 오염시키지 않는다', async () => {
		vi.mocked(chunker.chunkDocument).mockClear();
		const f = { path: 'empty-fm.md', extension: 'md', stat: { mtime: 200 } } as TFile;
		const appWithMeta = {
			vault: mockApp.vault,
			metadataCache: {
				getFileCache: vi.fn().mockReturnValue({
					frontmatter: { tags: null, aliases: [null, 'alias1'] },
				}),
			},
		} as unknown as App;
		vi.mocked(mockApp.vault.read).mockResolvedValue('body text');
		vi.mocked(DocumentParserRouter.DocumentParserRouter.parseText).mockResolvedValue('body text');
		vi.mocked(hashModule.hashString).mockReturnValue(888);
		vi.mocked(chunker.chunkDocument).mockReturnValue({ parentChunks: [], childChunks: [] });

		await readAndPrepareFile(f, appWithMeta, parseBinaryFn, 100, 10, 50, 5, {}, new Set());
		const passedMeta = vi.mocked(chunker.chunkDocument).mock.calls[0][6];
		expect(passedMeta).toEqual({ aliases: ['alias1'] });
		expect(passedMeta?.tags).toBeUndefined();
	});
});

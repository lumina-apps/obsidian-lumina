import { describe, it, expect, vi, beforeEach } from 'vitest';
import { App, TFile, TFolder, requestUrl, getAllTags } from 'obsidian';
import { ChatAttachmentHandler } from './ChatAttachmentHandler';
import type { ContextAttachment } from '../../../shared/types/chat.types';

vi.mock('../../../shared/locales/helpers', () => ({
	t: (key: string, vars?: Record<string, string | number>) => {
		if (vars?.name) return `${key}:${vars.name}`;
		return key;
	}
}));

vi.mock('../../../shared/debugLogger', () => ({
	debugLogger: {
		setEnabled: vi.fn(),
		logWarn: vi.fn(),
		logError: vi.fn(),
	}
}));

describe('ChatAttachmentHandler', () => {
	let mockVault: {
		read: ReturnType<typeof vi.fn>;
		readBinary: ReturnType<typeof vi.fn>;
		getAbstractFileByPath: ReturnType<typeof vi.fn>;
		getMarkdownFiles: ReturnType<typeof vi.fn>;
	};
	let mockWorkspace: {
		getActiveFile: ReturnType<typeof vi.fn>;
		activeEditor: null;
	};
	let mockMetadataCache: {
		getFileCache: ReturnType<typeof vi.fn>;
	};
	let mockApp: App;

	beforeEach(() => {
		mockVault = {
			read: vi.fn(),
			readBinary: vi.fn(),
			getAbstractFileByPath: vi.fn(),
			getMarkdownFiles: vi.fn(),
		};
		mockWorkspace = {
			getActiveFile: vi.fn(),
			activeEditor: null,
		};
		mockMetadataCache = {
			getFileCache: vi.fn(),
		};
		mockApp = {
			vault: mockVault,
			workspace: mockWorkspace,
			metadataCache: mockMetadataCache,
		} as unknown as App;
		vi.clearAllMocks();
	});

	describe('parseFileAttachment', () => {
		it('should parse markdown file content', async () => {
			const file = new TFile();
			file.path = 'Notes/Doc.md';
			file.name = 'Doc.md';
			file.basename = 'Doc';
			file.extension = 'md';

			mockVault.getAbstractFileByPath.mockReturnValue(file);
			mockVault.read.mockResolvedValue('# Hello World\nContent here');

			const att: ContextAttachment = {
				type: 'file',
				path: 'Notes/Doc.md',
				name: 'Doc',
			};

			const result = await ChatAttachmentHandler.parseAttachment(mockApp, att);
			expect(result).not.toBeNull();
			expect(result?.type).toBe('text');
			expect(result?.content).toContain('[첨부 파일: Doc]');
			expect(result?.content).toContain('# Hello World\nContent here');
		});

		it('should parse source code file (e.g. .ts, .py) from vault', async () => {
			const file = new TFile();
			file.path = 'src/main.ts';
			file.name = 'main.ts';
			file.basename = 'main';
			file.extension = 'ts';

			mockVault.getAbstractFileByPath.mockReturnValue(file);
			mockVault.read.mockResolvedValue('export const x = 42;');

			const att: ContextAttachment = {
				type: 'file',
				path: 'src/main.ts',
				name: 'main.ts',
			};

			const result = await ChatAttachmentHandler.parseAttachment(mockApp, att);
			expect(result).not.toBeNull();
			expect(result?.type).toBe('text');
			expect(result?.content).toContain('[첨부 파일: main.ts]');
			expect(result?.content).toContain('export const x = 42;');
		});

		it('should parse image file to base64 data url', async () => {
			const file = new TFile();
			file.path = 'Images/photo.png';
			file.name = 'photo.png';
			file.basename = 'photo';
			file.extension = 'png';

			mockVault.getAbstractFileByPath.mockReturnValue(file);
			// 4 bytes buffer
			const uint8 = new Uint8Array([72, 101, 108, 108]);
			mockVault.readBinary.mockResolvedValue(uint8.buffer);

			const att: ContextAttachment = {
				type: 'file',
				path: 'Images/photo.png',
				name: 'photo.png',
			};

			const result = await ChatAttachmentHandler.parseAttachment(mockApp, att);
			expect(result).not.toBeNull();
			expect(result?.type).toBe('image');
			expect(result?.content).toContain('data:image/png;base64,');
		});

		it('should return null for unsupported extensions', async () => {
			const file = new TFile();
			file.path = 'data.xyz';
			file.extension = 'xyz';

			mockVault.getAbstractFileByPath.mockReturnValue(file);

			const att: ContextAttachment = {
				type: 'file',
				path: 'data.xyz',
				name: 'data.xyz',
			};

			const result = await ChatAttachmentHandler.parseAttachment(mockApp, att);
			expect(result).toBeNull();
		});

		it('embeddingWorker 없이도 바이너리 문서(.docx/.pdf)를 DocumentParserRouter로 파싱한다', async () => {
			const { DocumentParserRouter } = await import('../../rag/parsers/DocumentParserRouter');
			const parseBinarySpy = vi.spyOn(DocumentParserRouter, 'parseBinary').mockResolvedValue('Extracted PDF text');

			const file = new TFile();
			file.path = 'Docs/spec.pdf';
			file.name = 'spec.pdf';
			file.basename = 'spec';
			file.extension = 'pdf';

			mockVault.getAbstractFileByPath.mockReturnValue(file);
			mockVault.readBinary.mockResolvedValue(new Uint8Array([1, 2, 3]).buffer);

			const att: ContextAttachment = {
				type: 'file',
				path: 'Docs/spec.pdf',
				name: 'spec.pdf',
			};
			const pluginWithoutWorker = { embeddingWorker: null } as unknown as import('../../../main').default;

			const result = await ChatAttachmentHandler.parseAttachment(mockApp, att, pluginWithoutWorker);
			expect(parseBinarySpy).toHaveBeenCalledWith(expect.any(ArrayBuffer), 'pdf');
			expect(result).toEqual({
				type: 'text',
				content: '[첨부 파일: spec.pdf]\nExtracted PDF text',
			});
			parseBinarySpy.mockRestore();
		});
	});

	describe('parseCanvasAttachment', () => {
		it('should parse canvas with text cards, file cards, link cards, group labels, and connections', async () => {
			const file = new TFile();
			file.path = 'Canvas/Flow.canvas';
			file.basename = 'Flow';
			file.extension = 'canvas';

			const canvasJson = {
				nodes: [
					{ id: 'node1', type: 'text', text: 'Important concept' },
					{ id: 'node2', type: 'file', file: 'Notes/Ref.md' },
					{ id: 'node3', type: 'link', url: 'https://example.com' },
					{ id: 'node4', type: 'group', label: 'Backend' },
				],
				edges: [
					{ fromNode: 'node1', toNode: 'node2', label: 'relates to' }
				]
			};

			mockVault.getAbstractFileByPath.mockReturnValue(file);
			mockVault.read.mockResolvedValue(JSON.stringify(canvasJson));

			const att: ContextAttachment = {
				type: 'canvas',
				path: 'Canvas/Flow.canvas',
				name: 'Flow',
			};

			const result = await ChatAttachmentHandler.parseAttachment(mockApp, att);
			expect(result).not.toBeNull();
			expect(result?.type).toBe('text');
			expect(result?.content).toContain('[Cards & Elements]');
			expect(result?.content).toContain('- [Text Card]: Important concept');
			expect(result?.content).toContain('- [Note/File]: [[Notes/Ref.md]]');
			expect(result?.content).toContain('- [Link]: https://example.com');
			expect(result?.content).toContain('- [Group]: Backend');
			expect(result?.content).toContain('[Connections]');
			expect(result?.content).toContain('relates to');
		});
	});

	describe('parseTagAttachment', () => {
		it('should match tags including subtags using getAllTags', async () => {
			const file1 = new TFile();
			file1.path = 'Notes/Work1.md';
			file1.basename = 'Work1';
			file1.extension = 'md';

			const file2 = new TFile();
			file2.path = 'Notes/Work2.md';
			file2.basename = 'Work2';
			file2.extension = 'md';

			const file3 = new TFile();
			file3.path = 'Notes/Personal.md';
			file3.basename = 'Personal';
			file3.extension = 'md';

			mockVault.getMarkdownFiles.mockReturnValue([file1, file2, file3]);

			vi.mocked(getAllTags).mockImplementation((cache: unknown) => {
				const c = cache as { id?: string };
				if (c?.id === '1') return ['#project'];
				if (c?.id === '2') return ['#project/lumina'];
				return ['#personal'];
			});

			mockMetadataCache.getFileCache.mockImplementation((file: TFile) => {
				if (file.path === 'Notes/Work1.md') return { id: '1' };
				if (file.path === 'Notes/Work2.md') return { id: '2' };
				return { id: '3' };
			});

			mockVault.read.mockImplementation(async (file: TFile) => `Content of ${file.basename}`);

			const att: ContextAttachment = {
				type: 'tag',
				path: '#project',
				name: '#project',
			};

			const result = await ChatAttachmentHandler.parseAttachment(mockApp, att);
			expect(result).not.toBeNull();
			expect(result?.content).toContain('Work1');
			expect(result?.content).toContain('Work2');
			expect(result?.content).not.toContain('Personal');
		});

		it('should exclude files in custom chat historyPath and files with Lumina history markers', async () => {
			const normalFile = new TFile();
			normalFile.path = 'Notes/Work.md';
			normalFile.basename = 'Work';
			normalFile.extension = 'md';

			const customHistoryFile = new TFile();
			customHistoryFile.path = 'MyCustomChats/session.md';
			customHistoryFile.basename = 'session';
			customHistoryFile.extension = 'md';

			const oldHistoryFile = new TFile();
			oldHistoryFile.path = 'OldChats/legacy.md';
			oldHistoryFile.basename = 'legacy';
			oldHistoryFile.extension = 'md';

			mockVault.getMarkdownFiles.mockReturnValue([normalFile, customHistoryFile, oldHistoryFile]);
			vi.mocked(getAllTags).mockReturnValue(['#project']);
			mockMetadataCache.getFileCache.mockReturnValue({ id: '1' });
			mockVault.read.mockImplementation(async (file: TFile) => {
				if (file.path === oldHistoryFile.path) {
					return '# Legacy\n\n<!-- LUMINA_HISTORY_DATA_V2: eyJpZCI6IjEifQ== -->\n';
				}
				return `Content of ${file.basename}`;
			});

			const mockPlugin = {
				settings: { chat: { historyPath: 'MyCustomChats' } },
			} as unknown as import('../../../main').default;

			const att: ContextAttachment = {
				type: 'tag',
				path: '#project',
				name: '#project',
			};

			const result = await ChatAttachmentHandler.parseAttachment(mockApp, att, mockPlugin);
			expect(result).not.toBeNull();
			expect(result?.content).toContain('Content of Work');
			expect(result?.content).not.toContain('Content of session');
			expect(result?.content).not.toContain('# Legacy');
		});
	});

	describe('parseFolderAttachment', () => {
		it('should recursively scan markdown files in folder and subfolders', async () => {
			const rootFolder = new TFolder();
			rootFolder.path = 'Projects';

			const subFolder = new TFolder();
			subFolder.path = 'Projects/Sub';

			const file1 = new TFile();
			file1.path = 'Projects/Note1.md';
			file1.extension = 'md';

			const file2 = new TFile();
			file2.path = 'Projects/Sub/Note2.md';
			file2.extension = 'md';

			rootFolder.children = [file1, subFolder];
			subFolder.children = [file2];

			mockVault.getAbstractFileByPath.mockReturnValue(rootFolder);
			mockVault.read.mockImplementation(async (file: TFile) => `Body of ${file.path}`);

			const att: ContextAttachment = {
				type: 'folder',
				path: 'Projects',
				name: 'Projects',
			};

			const result = await ChatAttachmentHandler.parseAttachment(mockApp, att);
			expect(result).not.toBeNull();
			expect(result?.content).toContain('--- Projects/Note1.md ---');
			expect(result?.content).toContain('--- Projects/Sub/Note2.md ---');
		});

		it('should collect more than 30 markdown files without arbitrary limits', async () => {
			const rootFolder = new TFolder();
			rootFolder.path = 'BigFolder';

			const files: TFile[] = [];
			for (let i = 1; i <= 35; i++) {
				const f = new TFile();
				f.path = `BigFolder/Note${i}.md`;
				f.extension = 'md';
				files.push(f);
			}
			rootFolder.children = files;

			mockVault.getAbstractFileByPath.mockReturnValue(rootFolder);
			mockVault.read.mockImplementation(async (file: TFile) => `Content of ${file.path}`);

			const att: ContextAttachment = {
				type: 'folder',
				path: 'BigFolder',
				name: 'BigFolder',
			};

			const result = await ChatAttachmentHandler.parseAttachment(mockApp, att);
			expect(result).not.toBeNull();
			// Should contain file 1 and file 35 (not cut off at 30)
			expect(result?.content).toContain('--- BigFolder/Note1.md ---');
			expect(result?.content).toContain('--- BigFolder/Note35.md ---');
		});

		it('should prevent circular symlink recursion without crashing', async () => {
			const rootFolder = new TFolder();
			rootFolder.path = 'CircularRoot';

			const childFolder = new TFolder();
			childFolder.path = 'CircularRoot/Child';

			const file = new TFile();
			file.path = 'CircularRoot/Note.md';
			file.extension = 'md';

			// Circular reference: childFolder contains rootFolder
			rootFolder.children = [file, childFolder];
			childFolder.children = [rootFolder];

			mockVault.getAbstractFileByPath.mockReturnValue(rootFolder);
			mockVault.read.mockResolvedValue('Safe content');

			const att: ContextAttachment = {
				type: 'folder',
				path: 'CircularRoot',
				name: 'CircularRoot',
			};

			// Must terminate without call stack overflow
			const result = await ChatAttachmentHandler.parseAttachment(mockApp, att);
			expect(result).not.toBeNull();
			expect(result?.content).toContain('--- CircularRoot/Note.md ---');
		});
	});

	describe('parseActiveNoteAttachment', () => {
		it('should parse active note when path is valid', async () => {
			const file = new TFile();
			file.path = 'Active.md';
			file.basename = 'Active';
			file.extension = 'md';

			mockVault.getAbstractFileByPath.mockReturnValue(file);
			mockVault.read.mockResolvedValue('Active note body');

			const att: ContextAttachment = {
				type: 'active_note',
				path: 'Active.md',
				name: 'Active',
			};

			const result = await ChatAttachmentHandler.parseAttachment(mockApp, att);
			expect(result).not.toBeNull();
			expect(result?.content).toContain('Active note body');
		});

		it('should return null and not fallback to arbitrary active file if specified path does not exist', async () => {
			const unrelatedActive = new TFile();
			unrelatedActive.path = 'Unrelated.md';
			unrelatedActive.basename = 'Unrelated';

			mockVault.getAbstractFileByPath.mockReturnValue(null);
			mockWorkspace.getActiveFile.mockReturnValue(unrelatedActive);

			const att: ContextAttachment = {
				type: 'active_note',
				path: 'DeletedOrMissing.md',
				name: 'Deleted',
			};

			const result = await ChatAttachmentHandler.parseAttachment(mockApp, att);
			expect(result).toBeNull();
		});

		it('should parse active note as image if active note is an image file', async () => {
			const file = new TFile();
			file.path = 'Images/active-photo.png';
			file.name = 'active-photo.png';
			file.basename = 'active-photo';
			file.extension = 'png';

			mockVault.getAbstractFileByPath.mockReturnValue(file);
			const uint8 = new Uint8Array([1, 2, 3, 4]);
			mockVault.readBinary.mockResolvedValue(uint8.buffer);

			const att: ContextAttachment = {
				type: 'active_note',
				path: 'Images/active-photo.png',
				name: 'active-photo',
			};

			const result = await ChatAttachmentHandler.parseAttachment(mockApp, att);
			expect(result).not.toBeNull();
			expect(result?.type).toBe('image');
			expect(result?.content).toContain('data:image/png;base64,');
		});
	});

	describe('parseUrlAttachment', () => {
		it('should extract title and clean HTML content', async () => {
			const html = `
				<!DOCTYPE html>
				<html>
					<head><title>My Article Title</title></head>
					<body>
						<script>console.log("bad");</script>
						<h1>Article Heading</h1>
						<p>Paragraph with text.</p>
					</body>
				</html>
			`;
			vi.mocked(requestUrl).mockResolvedValue({ text: html } as any);

			const att: ContextAttachment = {
				type: 'url',
				path: 'https://example.com/article',
				name: 'https://example.com/article',
			};

			const result = await ChatAttachmentHandler.parseAttachment(mockApp, att);
			expect(result).not.toBeNull();
			expect(result?.type).toBe('text');
			expect(result?.content).toContain('[외부 웹페이지: My Article Title (https://example.com/article)]');
			expect(result?.content).toContain('Article Heading');
			expect(result?.content).toContain('Paragraph with text.');
			expect(result?.content).not.toContain('console.log');
		});

		it('should reject non-http/https urls', async () => {
			const att: ContextAttachment = {
				type: 'url',
				path: 'file:///etc/passwd',
				name: 'file:///etc/passwd',
			};

			const result = await ChatAttachmentHandler.parseAttachment(mockApp, att);
			expect(result).toBeNull();
		});
	});

	describe('buildAttachmentContext', () => {
		it('should build combined context and collect multimodal images', async () => {
			const mdFile = new TFile();
			mdFile.path = 'Doc.md';
			mdFile.basename = 'Doc';
			mdFile.extension = 'md';

			const imgFile = new TFile();
			imgFile.path = 'Pic.jpg';
			imgFile.extension = 'jpg';

			mockVault.getAbstractFileByPath.mockImplementation((p: string) => {
				if (p === 'Doc.md') return mdFile;
				if (p === 'Pic.jpg') return imgFile;
				return null;
			});

			mockVault.read.mockResolvedValue('Markdown content');
			mockVault.readBinary.mockResolvedValue(new Uint8Array([1, 2, 3]).buffer);

			const attachments: ContextAttachment[] = [
				{ type: 'file', path: 'Doc.md', name: 'Doc' },
				{ type: 'file', path: 'Pic.jpg', name: 'Pic.jpg' },
			];

			const { attachmentContext, multimodalImages, failedAttachments } = await ChatAttachmentHandler.buildAttachmentContext(mockApp, attachments);

			expect(attachmentContext).toContain('Markdown content');
			expect(multimodalImages.length).toBe(1);
			expect(multimodalImages[0]).toContain('data:image/jpeg;base64,');
			expect(failedAttachments).toEqual([]);
		});

		it('tracks failedAttachments when file does not exist or cannot be parsed', async () => {
			mockVault.getAbstractFileByPath.mockReturnValue(null);

			const attachments: ContextAttachment[] = [
				{ type: 'file', path: 'NotFound.md', name: 'NotFound.md' },
				{ type: 'external_file', path: '', name: 'Empty.txt', content: '' },
			];

			const { attachmentContext, multimodalImages, failedAttachments } = await ChatAttachmentHandler.buildAttachmentContext(mockApp, attachments);

			expect(attachmentContext).toBe('');
			expect(multimodalImages).toEqual([]);
			expect(failedAttachments).toEqual(['NotFound.md', 'Empty.txt']);
		});
	});

	describe('collection direct read limits', () => {
		it('태그 첨부는 60,000자 상한을 초과하면 중단하고 생략 안내를 붙인다', async () => {
			const files = Array.from({ length: 5 }, (_, i) => {
				const f = new TFile();
				f.path = `Tags/note-${i}.md`;
				f.basename = `note-${i}`;
				f.extension = 'md';
				return f;
			});
			mockVault.getMarkdownFiles.mockReturnValue(files);
			mockMetadataCache.getFileCache.mockReturnValue({ id: 'tag' });
			vi.mocked(getAllTags).mockReturnValue(['#bulk']);
			mockVault.read.mockResolvedValue('y'.repeat(25_000));

			const matched = ChatAttachmentHandler.collectTagMatchedFiles(mockApp, '#bulk');
			expect(matched).toHaveLength(5);

			const res = await ChatAttachmentHandler.parseAttachment(mockApp, {
				type: 'tag',
				path: '#bulk',
				name: '#bulk',
			});
			expect(res?.type).toBe('text');
			expect(res?.content).toContain('more file(s) omitted to stay within context budget');
			expect(mockVault.read.mock.calls.length).toBeLessThan(5);
			expect((res?.content ?? '').length).toBeLessThan(61_000);
		});

		it('폴더 첨부는 60,000자 상한을 초과하면 중단하고 생략 안내를 붙인다', async () => {
			const folder = new TFolder();
			folder.path = 'BigFolder';
			folder.children = Array.from({ length: 5 }, (_, i) => {
				const f = new TFile();
				f.path = `BigFolder/big-${i}.md`;
				f.basename = `big-${i}`;
				f.extension = 'md';
				return f;
			});
			mockVault.getAbstractFileByPath.mockReturnValue(folder);
			mockVault.read.mockResolvedValue('x'.repeat(25_000));

			const res = await ChatAttachmentHandler.parseAttachment(mockApp, {
				type: 'folder',
				path: 'BigFolder',
				name: 'BigFolder',
			});
			expect(res?.type).toBe('text');
			expect(res?.content).toContain('more file(s) omitted to stay within context budget');
			expect(mockVault.read.mock.calls.length).toBeLessThan(5);
			expect((res?.content ?? '').length).toBeLessThan(61_000);
		});
	});
});

import { describe, it, expect, vi } from 'vitest';
import { getTargetFiles } from './fileFilter';
import { App, TFile } from 'obsidian';
import type { RagSettings } from '../../core/settings/settings.types';

describe('fileFilter', () => {
	const mockApp = {
		vault: {
			configDir: '.obsidian',
			getFiles: vi.fn(),
			adapter: {
				exists: vi.fn()
			}
		}
	} as unknown as App;

	const mockSettings: RagSettings = {
		enabled: true,
		embeddingModel: 'test',
		searchResultCount: 5,
		chunkSize: 500,
		chunkOverlap: 50,
		childChunkSize: 100,
		childChunkOverlap: 10,
		includedPaths: ['/'],
		excludedPaths: [],
		maxFileSizeMB: 1
	} as any;

	it('getTargetFiles should filter by extension and size', () => {
		const f1 = { path: 'a.md', extension: 'md', stat: { size: 100 } } as TFile;
		const f2 = { path: 'b.pdf', extension: 'pdf', stat: { size: 100 } } as TFile;
		const f3 = { path: 'c.png', extension: 'png', stat: { size: 100 } } as TFile;
		const f4 = { path: 'd.md', extension: 'md', stat: { size: 2 * 1024 * 1024 } } as TFile; // Exceeds 1MB

		vi.mocked(mockApp.vault.getFiles).mockReturnValue([f1, f2, f3, f4]);

		const result = getTargetFiles(mockApp, mockSettings, 'chatHistory.md', [], []);
		expect(result).toEqual([f1, f2]);
	});

	it('getTargetFiles should filter by configDir and chatHistoryPath', () => {
		const f1 = { path: 'a.md', extension: 'md', stat: { size: 100 } } as TFile;
		const f2 = { path: '.obsidian/config.md', extension: 'md', stat: { size: 100 } } as TFile;
		const f3 = { path: 'history.md', extension: 'md', stat: { size: 100 } } as TFile;

		vi.mocked(mockApp.vault.getFiles).mockReturnValue([f1, f2, f3]);

		const result = getTargetFiles(mockApp, mockSettings, 'history.md', [], []);
		expect(result).toEqual([f1]); // f2 in configDir, f3 is chatHistory
	});

	it('getTargetFiles should handle files with undefined or missing extension without throwing toLowerCase error', () => {
		const f1 = { path: 'a.md', extension: 'md', stat: { size: 100 } } as TFile;
		const f2 = { path: 'LICENSE', extension: undefined, stat: { size: 100 } } as unknown as TFile;
		const f3 = { path: 'Makefile', stat: { size: 100 } } as unknown as TFile;
		const f4 = { path: '.gitignore', extension: null, stat: { size: 100 } } as unknown as TFile;

		vi.mocked(mockApp.vault.getFiles).mockReturnValue([f1, f2, f3, f4]);

		const result = getTargetFiles(mockApp, mockSettings, 'chatHistory.md', [], []);
		expect(result).toEqual([f1]);
	});

	it('getTargetFiles should respect includedPaths even if vault has extensionless files', () => {
		const f1 = { path: 'docs/a.md', extension: 'md', stat: { size: 100 } } as TFile;
		const f2 = { path: 'other/b.md', extension: 'md', stat: { size: 100 } } as TFile;
		const f3 = { path: 'LICENSE', extension: undefined, stat: { size: 100 } } as unknown as TFile;

		vi.mocked(mockApp.vault.getFiles).mockReturnValue([f1, f2, f3]);

		const result = getTargetFiles(mockApp, mockSettings, 'chatHistory.md', ['docs'], []);
		expect(result).toEqual([f1]);
	});

	it('getTargetFiles는 extraExcludedPaths(스킬 폴더)에 포함된 파일을 인덱싱 대상에서 제외한다', () => {
		const f1 = { path: 'Notes/a.md', extension: 'md', stat: { size: 100 } } as TFile;
		const f2 = { path: 'Lumina/Skills/meeting/SKILL.md', extension: 'md', stat: { size: 100 } } as TFile;

		vi.mocked(mockApp.vault.getFiles).mockReturnValue([f1, f2]);

		const result = getTargetFiles(
			mockApp,
			mockSettings,
			'chatHistory',
			[],
			[],
			['Lumina/Skills'],
		);
		expect(result).toEqual([f1]);
	});
});

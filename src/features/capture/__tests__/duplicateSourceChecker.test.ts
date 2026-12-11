import { describe, it, expect, vi } from 'vitest';
import { TFile, type App } from 'obsidian';
import { findExistingCapturedNote, normalizeSourceKey } from '../writer/duplicateSourceChecker';

function makeMdFile(path: string): TFile {
	const file = new TFile();
	file.path = path;
	file.name = path.split('/').pop() ?? path;
	file.basename = file.name.replace(/\.md$/, '');
	file.extension = 'md';
	return file;
}

describe('duplicateSourceChecker', () => {
	it('동일한 YouTube 영상의 다양한 URL 형식을 같은 키로 정규화한다', () => {
		expect(normalizeSourceKey('https://www.youtube.com/watch?v=dQw4w9WgXcQ&si=tracking')).toBe('yt:dQw4w9WgXcQ');
		expect(normalizeSourceKey('https://youtu.be/dQw4w9WgXcQ?t=42')).toBe('yt:dQw4w9WgXcQ');
		expect(normalizeSourceKey('https://youtube.com/shorts/dQw4w9WgXcQ')).toBe('yt:dQw4w9WgXcQ');
	});

	it('일반 웹 URL의 트래킹 파라미터와 끝 슬래시를 제거하여 정규화한다', () => {
		const a = normalizeSourceKey('https://example.com/posts/intro/?utm_source=x&ref=home&fbclid=123');
		const b = normalizeSourceKey('https://EXAMPLE.COM/posts/intro?ref=home');
		expect(a).toBe(b);
		expect(a).toBe('https://example.com/posts/intro?ref=home');
	});

	it('볼트 내 마크다운 파일의 source 프론트매터와 일치하는 기존 노트를 찾는다', () => {
		const file1 = makeMdFile('Clippings/Other.md');
		const file2 = makeMdFile('Clippings/YouTubeNote.md');
		const file3 = makeMdFile('Clippings/MultiNote.md');

		const mockApp = {
			vault: {
				getMarkdownFiles: vi.fn(() => [file1, file2, file3]),
			},
			metadataCache: {
				getFileCache: vi.fn((file: TFile) => {
					if (file.path === file1.path) {
						return { frontmatter: { source: 'https://other.example/article' } };
					}
					if (file.path === file2.path) {
						return { frontmatter: { source: 'https://youtu.be/abc12345678' } };
					}
					if (file.path === file3.path) {
						return { frontmatter: { source: ['https://a.example/1', 'Papers/attention.pdf'] } };
					}
					return null;
				}),
			},
		} as unknown as App;

		expect(findExistingCapturedNote(mockApp, 'https://www.youtube.com/watch?v=abc12345678')?.path).toBe(
			'Clippings/YouTubeNote.md',
		);
		expect(findExistingCapturedNote(mockApp, 'https://a.example/1?utm_medium=social')?.path).toBe(
			'Clippings/MultiNote.md',
		);
		expect(findExistingCapturedNote(mockApp, 'Papers/attention.pdf')?.path).toBe('Clippings/MultiNote.md');
		expect(findExistingCapturedNote(mockApp, 'https://not-captured.example/page')).toBeNull();
	});

	it('쉼표로 구분된 단일 문자열 source 프론트매터에서도 개별 URL로 기존 노트를 찾는다', () => {
		const commaMultiFile = makeMdFile('Clippings/CommaMulti.md');
		const mockApp = {
			vault: {
				getMarkdownFiles: vi.fn(() => [commaMultiFile]),
			},
			metadataCache: {
				getFileCache: vi.fn(() => ({
					frontmatter: {
						source: 'https://a.example/1, https://youtu.be/abc12345678',
					},
				})),
			},
		} as unknown as App;

		expect(findExistingCapturedNote(mockApp, 'https://a.example/1?utm_source=test')?.path).toBe(
			'Clippings/CommaMulti.md',
		);
		expect(findExistingCapturedNote(mockApp, 'https://www.youtube.com/watch?v=abc12345678')?.path).toBe(
			'Clippings/CommaMulti.md',
		);
	});
});

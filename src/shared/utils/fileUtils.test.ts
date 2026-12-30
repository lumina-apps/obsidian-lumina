import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
	ensureFolderExists,
	hasVaultPathCollision,
	isMarkdownFile,
	getFileExtension,
	sanitizeFilename,
	truncateByUtf8Bytes,
	sanitizeGeneratedFilename,
	formatFilenameTimestamp,
	resolveUniqueVaultPath,
	enforceMarkdownExt,
	sanitizeFilePath,
	extractFileName,
	getVaultBasePath,
	toVaultRelativePath,
	joinSystemPath,
} from './fileUtils';
import { TFile, App, Platform } from 'obsidian';

describe('fileUtils', () => {
	let mockApp: App;
	
	beforeEach(() => {
		mockApp = {
			vault: {
				getAbstractFileByPath: vi.fn(),
				createFolder: vi.fn().mockResolvedValue(undefined),
			}
		} as unknown as App;
	});

	describe('ensureFolderExists', () => {
		it('최상위 경로인 경우 아무 것도 하지 않는다', async () => {
			await ensureFolderExists(mockApp, 'rootFile.md');
			expect(mockApp.vault.getAbstractFileByPath).not.toHaveBeenCalled();
		});

		it('폴더가 이미 존재하면 아무 것도 하지 않는다', async () => {
			vi.mocked(mockApp.vault.getAbstractFileByPath).mockReturnValue({} as any);
			await ensureFolderExists(mockApp, 'folder/file.md');
			expect(mockApp.vault.getAbstractFileByPath).toHaveBeenCalledWith('folder');
			expect(mockApp.vault.createFolder).not.toHaveBeenCalled();
		});

		it('폴더가 존재하지 않으면 생성한다', async () => {
			vi.mocked(mockApp.vault.getAbstractFileByPath).mockReturnValue(null);
			await ensureFolderExists(mockApp, 'folder/file.md');
			expect(mockApp.vault.createFolder).toHaveBeenCalledWith('folder');
		});

		it('중첩된 폴더가 존재하지 않으면 재귀적으로 생성한다', async () => {
			// 처음에는 두 폴더 모두 존재하지 않음
			vi.mocked(mockApp.vault.getAbstractFileByPath).mockReturnValue(null);
			
			await ensureFolderExists(mockApp, 'folder1/folder2/file.md');
			
			expect(mockApp.vault.createFolder).toHaveBeenCalledWith('folder1');
			expect(mockApp.vault.createFolder).toHaveBeenCalledWith('folder1/folder2');
		});

		it('대소문자만 다른 폴더가 디스크(adapter.exists)에 이미 있으면 createFolder를 호출하지 않는다', async () => {
			vi.mocked(mockApp.vault.getAbstractFileByPath).mockReturnValue(null);
			(mockApp.vault as unknown as { adapter?: { exists: (p: string) => Promise<boolean> } }).adapter = {
				exists: vi.fn(async (p: string) => p.toLowerCase() === 'attachments/voice'),
			};

			await ensureFolderExists(mockApp, 'Attachments/Voice/clip.webm');

			expect(mockApp.vault.createFolder).not.toHaveBeenCalled();
		});

		it('createFolder가 동시성/대소문자 충돌 오류를 던져도 adapter.exists가 true이면 예외를 무시한다', async () => {
			vi.mocked(mockApp.vault.getAbstractFileByPath).mockReturnValue(null);
			const existsMock = vi
				.fn()
				.mockResolvedValueOnce(false)
				.mockResolvedValueOnce(true);
			(mockApp.vault as unknown as { adapter?: { exists: (p: string) => Promise<boolean> } }).adapter = {
				exists: existsMock,
			};
			vi.mocked(mockApp.vault.createFolder).mockRejectedValueOnce(new Error('Folder already exists'));

			await expect(ensureFolderExists(mockApp, 'Attachments/clip.webm')).resolves.toBeUndefined();
			expect(mockApp.vault.createFolder).toHaveBeenCalledWith('Attachments');
		});
	});

	describe('hasVaultPathCollision', () => {
		it('부모 폴더 children 또는 getAllLoadedFiles/getFiles에서 대소문자 무시 충돌을 감지한다', () => {
			const childApp = {
				vault: {
					getAbstractFileByPath: vi.fn((p: string) => {
						if (p === 'Archive') {
							return { children: [{ path: 'Archive/note.md' }] };
						}
						return null;
					}),
				},
			} as unknown as App;
			expect(hasVaultPathCollision(childApp, 'Archive/Note.md')).toBe(true);
			expect(hasVaultPathCollision(childApp, 'Archive/Other.md')).toBe(false);

			const loadedApp = {
				vault: {
					getAbstractFileByPath: vi.fn().mockReturnValue(null),
					getAllLoadedFiles: vi.fn().mockReturnValue([{ path: 'attachments/voice/clip.webm' }]),
				},
			} as unknown as App;
			expect(hasVaultPathCollision(loadedApp, 'Attachments/Voice/Clip.webm')).toBe(true);

			const filesApp = {
				vault: {
					getAbstractFileByPath: vi.fn().mockReturnValue(null),
					getFiles: vi.fn().mockReturnValue([{ path: 'Notes/Meeting.md' }]),
				},
			} as unknown as App;
			expect(hasVaultPathCollision(filesApp, 'notes/meeting.md')).toBe(true);
			expect(hasVaultPathCollision(filesApp, 'notes/other.md')).toBe(false);
		});
	});

	describe('isMarkdownFile', () => {
		it('TFile 인스턴스이고 확장자가 md이면 true를 반환한다', () => {
			const file = new TFile();
			file.extension = 'md';
			expect(isMarkdownFile(file)).toBe(true);
		});

		it('TFile 인스턴스이지만 확장자가 md가 아니면 false를 반환한다', () => {
			const file = new TFile();
			file.extension = 'png';
			expect(isMarkdownFile(file)).toBe(false);
		});

		it('TFile 인스턴스가 아니면 false를 반환한다', () => {
			expect(isMarkdownFile({ extension: 'md' })).toBe(false);
			expect(isMarkdownFile(null)).toBe(false);
		});
	});

	describe('getFileExtension', () => {
		it('파일 확장자를 소문자로 반환한다', () => {
			expect(getFileExtension('image.PNG')).toBe('png');
			expect(getFileExtension('document.txt')).toBe('txt');
		});

		it('확장자가 없는 경우 빈 문자열을 반환한다', () => {
			expect(getFileExtension('filename')).toBe('');
		});
	});

	describe('sanitizeFilename', () => {
		it('특수문자를 _로 치환한다', () => {
			expect(sanitizeFilename('file*name?.md')).toBe('file_name_.md');
			expect(sanitizeFilename('my<new>file|')).toBe('my_new_file_');
		});

		it('Windows 예약어(CON, PRN, AUX, NUL, COM1, LPT1 등)에 선행 언더스코어를 부여한다', () => {
			expect(sanitizeFilename('con.md')).toBe('_con.md');
			expect(sanitizeFilename('CON.md')).toBe('_CON.md');
			expect(sanitizeFilename('aux')).toBe('_aux');
			expect(sanitizeFilename('nul.txt')).toBe('_nul.txt');
			expect(sanitizeFilename('com1.json')).toBe('_com1.json');
		});

		it('Windows에서 금지되는 후행 점과 공백을 제거한다', () => {
			expect(sanitizeFilename('test.')).toBe('test');
			expect(sanitizeFilename('test   ')).toBe('test');
		});

		it('Windows에서 금지되는 줄바꿈 및 제어문자를 언더스코어로 치환한다', () => {
			expect(sanitizeFilename('line1\nline2\r\ntab\t')).toBe('line1_line2__tab_');
			expect(sanitizeFilename('test\x00null')).toBe('test_null');
		});
	});

	describe('truncateByUtf8Bytes', () => {
		it('한글 및 이모지가 UTF-8 바이트 한도 내에서 깨지지 않게 절단된다', () => {
			const koreanLong = '가'.repeat(150);
			const truncated = truncateByUtf8Bytes(koreanLong, 160);
			expect(new TextEncoder().encode(truncated).length).toBeLessThanOrEqual(160);
			expect(truncated.length).toBe(53);

			const withEmoji = 'a😀b😀c';
			const truncatedEmoji = truncateByUtf8Bytes(withEmoji, 6);
			expect(truncatedEmoji).toBe('a😀b');
		});

		it('절단 직후 노출된 후행 점/공백/구분자를 제거한다', () => {
			expect(truncateByUtf8Bytes('hello...world', 8)).toBe('hello');
			expect(truncateByUtf8Bytes('abc___def', 5)).toBe('abc');
		});
	});

	describe('sanitizeGeneratedFilename', () => {
		it('공백·OS 금지문자·Obsidian 링크 충돌 문자를 _로 치환하고 연속 _를 압축한다', () => {
			expect(sanitizeGeneratedFilename('  [Arena] C# ^block *note?  ')).toBe('Arena_C_block_note');
			expect(sanitizeGeneratedFilename('Node.js v1.2 노트')).toBe('Node.js_v1.2_노트');
		});

		it('선행 점(숨김 파일)과 후행 점/구분자를 제거한다', () => {
			expect(sanitizeGeneratedFilename('.hidden')).toBe('hidden');
			expect(sanitizeGeneratedFilename('...요약...')).toBe('요약');
			expect(sanitizeGeneratedFilename('---_title_---')).toBe('title');
		});

		it('Windows 예약 디바이스 이름에 접두사 _를 붙인다', () => {
			expect(sanitizeGeneratedFilename('CON')).toBe('_CON');
			expect(sanitizeGeneratedFilename('nul')).toBe('_nul');
			expect(sanitizeGeneratedFilename('COM1')).toBe('_COM1');
		});

		it('한글 150자 + 이모지 조합을 UTF-8 바이트 상한 내로 절단하고 공백을 남기지 않는다', () => {
			const raw = `${'가나다라 '.repeat(40)}😀 #제목 [테스트]`;
			const result = sanitizeGeneratedFilename(raw, { maxBytes: 160 });
			expect(new TextEncoder().encode(result).length).toBeLessThanOrEqual(160);
			expect(result).not.toMatch(/\s/);
			expect(result).not.toMatch(/[#^[\]]/);
		});

		it('유효한 문자가 남지 않으면 fallback을 반환한다', () => {
			expect(sanitizeGeneratedFilename('...   []', { fallback: 'Default_Note' })).toBe('Default_Note');
			expect(sanitizeGeneratedFilename('', { fallback: 'Fallback' })).toBe('Fallback');
		});
	});

	describe('formatFilenameTimestamp', () => {
		it('지정된 스타일대로 로컬 시각 타임스탬프를 포맷한다', () => {
			const d = new Date(2026, 11, 31, 8, 2, 52);
			expect(formatFilenameTimestamp(d, 'date')).toBe('2026-12-31');
			expect(formatFilenameTimestamp(d, 'date-min')).toBe('2026-12-31_0802');
			expect(formatFilenameTimestamp(d, 'date-sec')).toBe('2026-12-31_080252');
			expect(formatFilenameTimestamp(d, 'compact-yymmdd')).toBe('261231_0802');
			expect(formatFilenameTimestamp(d, 'compact-sec')).toBe('20261231_080252');
		});
	});

	describe('resolveUniqueVaultPath', () => {
		it('충돌이 없으면 원래 경로를 반환한다', () => {
			const app = {
				vault: {
					getAbstractFileByPath: vi.fn().mockReturnValue(null),
					getFiles: vi.fn().mockReturnValue([]),
				},
			} as unknown as App;
			expect(resolveUniqueVaultPath(app, 'Notes/Doc.md')).toBe('Notes/Doc.md');
		});

		it('대소문자 무시 충돌 시 _2, _3 접미사를 부여한다', () => {
			const existing = new Set(['notes/doc.md', 'notes/doc_2.md']);
			const app = {
				vault: {
					getAbstractFileByPath: vi.fn().mockReturnValue(null),
					getFiles: vi.fn().mockReturnValue(
						Array.from(existing).map((path) => ({ path })),
					),
				},
			} as unknown as App;
			expect(resolveUniqueVaultPath(app, 'Notes/Doc.md')).toBe('Notes/Doc_3.md');
		});

		it('excludePath와 대소문자 무시 일치하면 충돌로 간주하지 않는다', () => {
			const app = {
				vault: {
					getAbstractFileByPath: vi.fn().mockReturnValue(null),
					getFiles: vi.fn().mockReturnValue([{ path: 'Notes/Doc.md' }]),
				},
			} as unknown as App;
			expect(
				resolveUniqueVaultPath(app, 'notes/doc.md', { excludePath: 'Notes/Doc.md' }),
			).toBe('notes/doc.md');
		});

		it('maxAttempts를 초과하면 타임스탬프+난수 폴백 경로를 반환한다', () => {
			const app = {
				vault: {
					getAbstractFileByPath: vi.fn().mockReturnValue({ path: 'exists' }),
				},
			} as unknown as App;
			const resolved = resolveUniqueVaultPath(app, 'Notes/Doc.md', { maxAttempts: 3 });
			expect(resolved).toMatch(/^Notes\/Doc_\d{8}_\d{6}_\d{3}\.md$/);
		});
	});

	describe('기존 sanitizeFilePath 하위 호환 회귀', () => {
		it('기존 노트의 공백, #, [대괄호] 경로 접근을 그대로 유지한다', () => {
			expect(sanitizeFilePath('My Notes/C# [Draft].md')).toBe('My Notes/C# [Draft].md');
		});
	});

	describe('enforceMarkdownExt', () => {
		it('.md 확장자가 없으면 추가한다', () => {
			expect(enforceMarkdownExt('folder/file')).toBe('folder/file.md');
		});

		it('이미 .md 확장자가 있으면 추가하지 않는다', () => {
			expect(enforceMarkdownExt('folder/file.md')).toBe('folder/file.md');
			expect(enforceMarkdownExt('folder/file.MD')).toBe('folder/file.MD');
		});
	});

	describe('sanitizeFilePath', () => {
		it('경로 순회(..)를 방지한다', () => {
			expect(sanitizeFilePath('../folder/file.md')).toBe('folder/file.md');
			expect(sanitizeFilePath('folder/../file.md')).toBe('folder/file.md');
		});

		it('파일명 특수문자를 치환한다', () => {
			expect(sanitizeFilePath('folder/file*name?.md')).toBe('folder/file_name_.md');
		});

		it('디렉토리 경로의 특수문자도 치환한다', () => {
			expect(sanitizeFilePath('folder:name/sub*dir/file.md')).toBe('folder_name/sub_dir/file.md');
		});

		it('appOrBasePath가 주어지면 볼트 절대 경로를 상대 경로로 자동 변환하여 정제한다', () => {
			expect(sanitizeFilePath('D:/MyVault/docs/notes.md', true, 'D:/MyVault')).toBe('docs/notes.md');
			expect(sanitizeFilePath('D:\\MyVault\\docs\\notes.md', true, 'D:/MyVault')).toBe('docs/notes.md');
		});

		it('enforceMd가 true이면 .md 확장자를 보장한다', () => {
			expect(sanitizeFilePath('folder/file')).toBe('folder/file.md');
		});

		it('enforceMd가 false이면 .md 확장자를 보장하지 않는다', () => {
			expect(sanitizeFilePath('folder/file', false)).toBe('folder/file');
		});

		it('대괄호로 감싸진 경로를 정제한다', () => {
			expect(sanitizeFilePath('[[folder/file]]')).toBe('folder/file.md');
			expect(sanitizeFilePath('[[folder/file.md]]')).toBe('folder/file.md');
		});

		it('짝이 맞지 않는 대괄호를 정제한다', () => {
			expect(sanitizeFilePath('[[folder/file.md')).toBe('folder/file.md');
			expect(sanitizeFilePath('folder/file.md]]')).toBe('folder/file.md');
		});

		it('빈 문자열이나 공백만 주어진 경우 빈 문자열을 반환한다', () => {
			expect(sanitizeFilePath('')).toBe('');
			expect(sanitizeFilePath('   ')).toBe('');
			expect(sanitizeFilePath('', false)).toBe('');
		});
	});

	describe('extractFileName', () => {
		it('경로에서 확장자가 제외된 파일명만 추출한다', () => {
			expect(extractFileName('folder/subfolder/my-file.md')).toBe('my-file');
			expect(extractFileName('my-file.md')).toBe('my-file');
			expect(extractFileName('my-file.MD')).toBe('my-file');
			expect(extractFileName('folder\\subfolder\\my-file.md')).toBe('my-file');
		});

		it('.md 확장자가 없는 경우 파일명 전체를 반환한다', () => {
			expect(extractFileName('folder/my-file.txt')).toBe('my-file.txt');
			expect(extractFileName('folder\\my-file.txt')).toBe('my-file.txt');
		});
	});

	describe('toVaultRelativePath & getVaultBasePath', () => {
		it('getVaultBasePath는 adapter.getBasePath()를 반환한다', () => {
			const app = {
				vault: {
					adapter: {
						getBasePath: () => '/path/to/vault',
					},
				},
			} as unknown as App;
			expect(getVaultBasePath(app)).toBe('/path/to/vault');
		});

		it('Windows 경로(역슬래시, 드라이브 문자 대소문자, 슬래시 혼용)를 올바르게 정규화한다', () => {
			const winApp = {
				vault: {
					adapter: {
						getBasePath: () => 'D:\\MyVault\\Project',
					},
				},
			} as unknown as App;

			// 1. 역슬래시 절대 경로
			expect(toVaultRelativePath(winApp, 'D:\\MyVault\\Project\\sub\\doc.md')).toBe('sub/doc.md');

			// 2. 슬래시 절대 경로
			expect(toVaultRelativePath(winApp, 'D:/MyVault/Project/sub/doc.md')).toBe('sub/doc.md');

			// 3. 소문자 드라이브 문자 (d:)
			expect(toVaultRelativePath(winApp, 'd:/myvault/project/sub/doc.md')).toBe('sub/doc.md');

			// 4. 역슬래시 상대 경로
			expect(toVaultRelativePath(winApp, 'sub\\doc.md')).toBe('sub/doc.md');

			// 5. 문자열 직접 인자 전달
			expect(toVaultRelativePath('D:\\MyVault\\Project', 'D:/MyVault/Project/sub/doc.md')).toBe('sub/doc.md');
		});

		it('볼트 이름과 앞부분이 유사하지만 다른 외부 폴더를 잘못 잘라내지 않는다', () => {
			// D:/MyVault vs D:/MyVaultBackup/doc.md
			expect(toVaultRelativePath('D:/MyVault', 'D:/MyVaultBackup/doc.md')).toBe('D:/MyVaultBackup/doc.md');
		});

		it('빈 문자열을 안전하게 처리한다', () => {
			expect(toVaultRelativePath('D:\\MyVault', '')).toBe('');
		});
	});

	describe('joinSystemPath', () => {
		it('경로 세그먼트를 안전하게 결합한다', () => {
			expect(joinSystemPath('/Users/test/vault', 'notes/daily.md')).toBe('/Users/test/vault/notes/daily.md');
			expect(joinSystemPath('/Users/test/vault/', '/notes/daily.md')).toBe('/Users/test/vault/notes/daily.md');
		});

		it('빈 세그먼트를 무시하고 모두 비어 있으면 빈 문자열을 반환한다', () => {
			expect(joinSystemPath('', '')).toBe('');
			expect(joinSystemPath('/vault', '')).toBe('/vault');
		});

		it('모바일 환경에서는 window.require("path")를 호출하지 않고 순수 문자열 결합만 수행한다', () => {
			const origIsMobile = Platform.isMobile;
			const winObj = window as unknown as { require?: (mod: string) => unknown };
			const origRequire = winObj.require;
			const requireSpy = vi.fn(() => {
				throw new Error('path should not be required on mobile');
			});
			winObj.require = requireSpy;
			(Platform as { isMobile: boolean }).isMobile = true;

			try {
				expect(joinSystemPath('/vault', '.obsidian', 'plugins', 'lumina')).toBe('/vault/.obsidian/plugins/lumina');
				expect(requireSpy).not.toHaveBeenCalled();
			} finally {
				(Platform as { isMobile: boolean }).isMobile = origIsMobile;
				winObj.require = origRequire;
			}
		});
	});

	describe('getVaultBasePath', () => {
		it('모바일 환경에서는 adapter.getBasePath를 호출하지 않고 빈 문자열을 반환한다', () => {
			const origIsMobile = Platform.isMobile;
			const getBasePathSpy = vi.fn(() => '/should/not/call');
			const mobileApp = {
				vault: {
					adapter: { getBasePath: getBasePathSpy },
				},
			} as unknown as App;

			(Platform as { isMobile: boolean }).isMobile = true;
			try {
				expect(getVaultBasePath(mobileApp)).toBe('');
				expect(getBasePathSpy).not.toHaveBeenCalled();
			} finally {
				(Platform as { isMobile: boolean }).isMobile = origIsMobile;
			}
		});
	});
});

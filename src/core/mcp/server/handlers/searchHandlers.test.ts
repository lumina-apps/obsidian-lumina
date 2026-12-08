import { describe, it, expect, vi, beforeEach } from 'vitest';
import { searchNotesHandler, listNotesHandler, listTagsHandler, listTasksHandler, grepSearchHandler, globFilesHandler, globToRegex, hasNestedQuantifier } from './searchHandlers';
import type { ToolHandlerContext } from '../toolTypes';
import type { PathGuard } from '../pathGuard';
import type { TFile } from 'obsidian';

describe('searchNotesHandler', () => {
	let mockCtx: ToolHandlerContext;
	let mockPathGuard: PathGuard;
	let mockFiles: TFile[];
	let fileContents: Record<string, string>;

	beforeEach(() => {
		fileContents = {
			'note1.md': 'Lumina is an AI assistant. Lumina helps with notes. Lumina is powerful.',
			'note2.md': 'Obsidian is a knowledge base. Notes are markdown files.',
			'excluded.md': 'Secret Lumina note.',
		};

		mockFiles = [
			{ path: 'note1.md', basename: 'note1' } as TFile,
			{ path: 'note2.md', basename: 'note2' } as TFile,
			{ path: 'excluded.md', basename: 'excluded' } as TFile,
		];

		mockPathGuard = {
			isAgentPathAllowed: vi.fn((path: string) => path !== 'excluded.md'),
			lock: vi.fn((_p, fn) => fn()),
		} as unknown as PathGuard;

		mockCtx = {
			plugin: {
				app: {
					vault: {
						getMarkdownFiles: vi.fn().mockReturnValue(mockFiles),
						read: vi.fn(async (file: TFile) => fileContents[file.path] || ''),
					},
					metadataCache: {
						getFileCache: vi.fn().mockReturnValue(null),
					},
				},
			},
			maxResults: 10,
			snippetLen: 20,
			limitRead: 5000,
			limitAppend: 2000,
		} as unknown as ToolHandlerContext;
	});

	it('query와 tags가 둘 다 없으면 에러를 반환한다', async () => {
		const result = await searchNotesHandler({}, mockCtx, mockPathGuard);
		expect(result.isError).toBe(true);
		const item = result.content[0];
		expect(item.type === 'text' ? item.text : '').toContain('Either query or tags must be provided');
	});

	it('파일 내 여러 개의 매칭을 최대 3개까지 찾아 스니펫으로 반환한다', async () => {
		const result = await searchNotesHandler({ query: 'lumina' }, mockCtx, mockPathGuard);
		expect(result.isError).toBeUndefined();
		const item = result.content[0];
		const text = item.type === 'text' ? item.text : '';
		expect(text).toContain('[note1.md]');
		// note1.md에는 Lumina가 3번 나옴
		expect(mockPathGuard.isAgentPathAllowed).toHaveBeenCalledWith('note1.md', expect.anything());
		expect(text).not.toContain('[note2.md]');
	});

	it('pathGuard에 의해 허용되지 않은 파일은 검색에서 제외된다', async () => {
		const result = await searchNotesHandler({ query: 'secret' }, mockCtx, mockPathGuard);
		const item = result.content[0];
		expect(item.type === 'text' ? item.text : '').not.toContain('excluded.md');
	});

	it('태그만 제공되었을 때 태그 매칭 파일의 서두 스니펫을 반환한다', async () => {
		mockCtx.plugin.app.metadataCache.getFileCache = vi.fn().mockReturnValue({
			tags: [{ tag: '#project' }],
		});

		const result = await searchNotesHandler({ tags: ['project'] }, mockCtx, mockPathGuard);
		const item = result.content[0];
		expect(item.type === 'text' ? item.text : '').toContain('[note1.md]');
	});

	it('tags가 배열이 아닌 단일 문자열로 주어져도 크래시 없이 정상 검색한다', async () => {
		mockCtx.plugin.app.metadataCache.getFileCache = vi.fn().mockReturnValue({
			tags: [{ tag: '#project' }],
		});

		const result = await searchNotesHandler({ tags: 'project' }, mockCtx, mockPathGuard);
		expect(result.isError).toBeUndefined();
		const item = result.content[0];
		expect(item.type === 'text' ? item.text : '').toContain('[note1.md]');
	});

	it('query가 공백만 있고 tags가 없으면 에러를 반환한다', async () => {
		const result = await searchNotesHandler({ query: '   ' }, mockCtx, mockPathGuard);
		expect(result.isError).toBe(true);
	});
});

describe('globToRegex', () => {
	it('matches root files with **/*.md', () => {
		const regex = globToRegex('**/*.md');
		expect(regex.test('note.md')).toBe(true);
		expect(regex.test('folder/note.md')).toBe(true);
		expect(regex.test('deep/nested/folder/note.md')).toBe(true);
		expect(regex.test('note.canvas')).toBe(false);
	});

	it('matches wildcard extension like test.*', () => {
		const regex = globToRegex('test.*');
		expect(regex.test('test.md')).toBe(true);
		expect(regex.test('test.canvas')).toBe(true);
		expect(regex.test('test.json')).toBe(true);
		expect(regex.test('test')).toBe(false);
	});

	it('matches specific folder patterns with wildcard', () => {
		const regex = globToRegex('Daily/*');
		expect(regex.test('Daily/2026-09-23.md')).toBe(true);
		expect(regex.test('Daily/sub/2026-09-23.md')).toBe(false);
	});

	it('중복 **/** 패턴을 안전하게 정규화하고 길이·중첩 수량 한도를 초과하면 거부한다', () => {
		const normalized = globToRegex('a/**/**/**/*.md');
		expect(normalized.test('a/b/c/note.md')).toBe(true);

		expect(() => globToRegex('a'.repeat(301))).toThrow('Glob pattern is too long');
		expect(() => globToRegex('a/**/b/**/c/**/d/**/e/**/f/**')).toThrow('too many "**"');
	});
});

describe('hasNestedQuantifier (ReDoS 방어)', () => {
	it('중첩 수량자 패턴을 탐지하여 차단한다', () => {
		expect(hasNestedQuantifier('(a+)+')).toBe(true);
		expect(hasNestedQuantifier('([a-z]+)*')).toBe(true);
		expect(hasNestedQuantifier('((a+))+')).toBe(true);
		expect(hasNestedQuantifier('(a{1,5})+')).toBe(true);
		expect(hasNestedQuantifier('((a+)b)+')).toBe(true);
	});

	it('정상적인 실사용 정규식은 오탐 없이 허용한다', () => {
		expect(hasNestedQuantifier('\\[\\[([^\\]|]+)(?:\\|[^\\]]+)?\\]\\]')).toBe(false);
		expect(hasNestedQuantifier('([^\\n*])+')).toBe(false);
		expect(hasNestedQuantifier('(foo|bar)+')).toBe(false);
		expect(hasNestedQuantifier('^##\\s+.+')).toBe(false);
		expect(hasNestedQuantifier('foo$')).toBe(false);
	});
});

describe('listTasksHandler', () => {
	it('마크다운 할 일 목록을 파싱하여 조회한다', async () => {
		const files = [
			{ path: 'tasks.md', basename: 'tasks' } as TFile,
		];
		const contents: Record<string, string> = {
			'tasks.md': '# Todo\n- [ ] Unfinished task\n- [x] Finished task\nSome plain text',
		};
		const ctx = {
			plugin: {
				app: {
					vault: {
						getMarkdownFiles: vi.fn().mockReturnValue(files),
						read: vi.fn(async (f: TFile) => contents[f.path] || ''),
					},
				},
			},
			limitRead: 5000,
		} as unknown as ToolHandlerContext;
		const pathGuard = {
			isAgentPathAllowed: vi.fn(() => true),
		} as unknown as PathGuard;

		const res = await listTasksHandler({}, ctx, pathGuard);
		expect(res.isError).toBeFalsy();
		const text = res.content[0].type === 'text' ? res.content[0].text : '';
		expect(text).toContain('Tasks (2):');
		expect(text).toContain('- [ ] Unfinished task (tasks.md:2)');
		expect(text).toContain('- [x] Finished task (tasks.md:3)');

		const completedOnly = await listTasksHandler({ completed: true }, ctx, pathGuard);
		const completedText = completedOnly.content[0].type === 'text' ? completedOnly.content[0].text : '';
		expect(completedText).toContain('Tasks (1):');
		expect(completedText).toContain('- [x] Finished task');
		expect(completedText).not.toContain('Unfinished task');
	});

	it('Windows CRLF 줄바꿈 파일에서도 할 일 목록을 정상 파싱한다', async () => {
		const files = [
			{ path: 'win-tasks.md', basename: 'win-tasks' } as TFile,
		];
		const contents: Record<string, string> = {
			'win-tasks.md': '# Todo\r\n- [ ] Windows unfinished task\r\n- [x] Windows finished task\r\nPlain text',
		};
		const ctx = {
			plugin: {
				app: {
					vault: {
						getMarkdownFiles: vi.fn().mockReturnValue(files),
						read: vi.fn(async (f: TFile) => contents[f.path] || ''),
					},
				},
			},
			limitRead: 5000,
		} as unknown as ToolHandlerContext;
		const pathGuard = {
			isAgentPathAllowed: vi.fn(() => true),
		} as unknown as PathGuard;

		const res = await listTasksHandler({}, ctx, pathGuard);
		expect(res.isError).toBeFalsy();
		const text = res.content[0].type === 'text' ? res.content[0].text : '';
		expect(text).toContain('Tasks (2):');
		expect(text).toContain('- [ ] Windows unfinished task (win-tasks.md:2)');
		expect(text).toContain('- [x] Windows finished task (win-tasks.md:3)');
	});

	it('maxResults 상한(500) 클램핑 및 타임아웃·읽기 오류 방어가 동작한다', async () => {
		const lines = Array.from({ length: 520 }, (_, i) => `- [ ] Task ${i + 1}`).join('\n');
		const files = [
			{ path: 'big.md', basename: 'big' } as TFile,
			{ path: 'broken.md', basename: 'broken' } as TFile,
		];
		const ctx = {
			plugin: {
				app: {
					vault: {
						getMarkdownFiles: vi.fn().mockReturnValue(files),
						read: vi.fn(async (f: TFile) => {
							if (f.path === 'broken.md') throw new Error('Read failed');
							return lines;
						}),
					},
				},
			},
			limitRead: 50000,
		} as unknown as ToolHandlerContext;
		const pathGuard = { isAgentPathAllowed: vi.fn(() => true) } as unknown as PathGuard;

		const clampedRes = await listTasksHandler({ maxResults: 9999 }, ctx, pathGuard);
		expect(clampedRes.isError).toBeFalsy();
		const clampedText = clampedRes.content[0].type === 'text' ? clampedRes.content[0].text : '';
		expect(clampedText).toContain('Tasks (500 - limit reached):');

		// 타임아웃 시 조기 종료 검증
		const nowSpy = vi.spyOn(Date, 'now')
			.mockReturnValueOnce(1000) // startedAt
			.mockReturnValueOnce(1000) // 첫 번째 파일 진입
			.mockReturnValueOnce(7000); // 두 번째 파일 진입 시점 (> 5000ms)
		try {
			const timeoutCtx = {
				plugin: {
					app: {
						vault: {
							getMarkdownFiles: vi.fn().mockReturnValue([
								{ path: 'a.md', basename: 'a' } as TFile,
								{ path: 'b.md', basename: 'b' } as TFile,
							]),
							read: vi.fn(async (f: TFile) => (f.path === 'a.md' ? '- [ ] First' : '- [ ] Second')),
						},
					},
				},
				limitRead: 5000,
			} as unknown as ToolHandlerContext;
			const timeoutRes = await listTasksHandler({}, timeoutCtx, pathGuard);
			const timeoutText = timeoutRes.content[0].type === 'text' ? timeoutRes.content[0].text : '';
			expect(timeoutText).toContain('First');
			expect(timeoutText).not.toContain('Second');
			expect(timeoutText).toContain('timeout');
		} finally {
			nowSpy.mockRestore();
		}
	});
});

describe('listTagsHandler', () => {
	it('PathGuard로 허용된 파일의 정규화된 태그만 집계하고 제외 파일의 태그는 숨긴다', async () => {
		const files = [
			{ path: 'Notes/a.md', basename: 'a' } as TFile,
			{ path: 'Notes/b.md', basename: 'b' } as TFile,
			{ path: 'chatHistory/log.md', basename: 'log' } as TFile,
		];
		const caches: Record<string, unknown> = {
			'Notes/a.md': { tags: [{ tag: '#Project' }], frontmatter: { tags: ['project', 'AI'] } },
			'Notes/b.md': { tags: [{ tag: '#ai' }] },
			'chatHistory/log.md': { tags: [{ tag: '#SecretTag' }] },
		};
		const ctx = {
			plugin: {
				app: {
					vault: { getMarkdownFiles: vi.fn().mockReturnValue(files) },
					metadataCache: { getFileCache: vi.fn((f: TFile) => caches[f.path] ?? null) },
				},
			},
			limitRead: 5000,
		} as unknown as ToolHandlerContext;
		const pathGuard = {
			isAgentPathAllowed: vi.fn((p: string) => !p.startsWith('chatHistory/')),
		} as unknown as PathGuard;

		const res = await listTagsHandler({}, ctx, pathGuard);
		expect(res.isError).toBeFalsy();
		const text = res.content[0].type === 'text' ? res.content[0].text : '';
		expect(text).toContain('#ai (2)');
		expect(text).toContain('#project (1)');
		expect(text).not.toContain('secrettag');
	});

	it('허용된 태그가 없으면 안내 메시지를 반환한다', async () => {
		const ctx = {
			plugin: {
				app: {
					vault: { getMarkdownFiles: vi.fn().mockReturnValue([]) },
					metadataCache: { getFileCache: vi.fn() },
				},
			},
			limitRead: 5000,
		} as unknown as ToolHandlerContext;
		const pathGuard = { isAgentPathAllowed: vi.fn(() => true) } as unknown as PathGuard;

		const res = await listTagsHandler({}, ctx, pathGuard);
		expect(res.content[0].type === 'text' ? res.content[0].text : '').toBe('No tags found in the vault.');
	});
});

describe('listNotesHandler', () => {
	const files = [
		{ path: 'Root.md', stat: { mtime: 100, ctime: 300, size: 10 } } as TFile,
		{ path: 'Projects/Alpha.md', stat: { mtime: 300, ctime: 100, size: 10 } } as TFile,
		{ path: 'Projects/Sub/Beta.md', stat: { mtime: 200, ctime: 200, size: 10 } } as TFile,
		{ path: 'Projects/NoStat.md' } as TFile,
	];

	function createListCtx() {
		return {
			plugin: {
				app: {
					vault: { getMarkdownFiles: vi.fn().mockReturnValue(files) },
				},
			},
			limitRead: 5000,
		} as unknown as ToolHandlerContext;
	}

	it('기본값은 재귀 + 이름 오름차순으로 반환한다', async () => {
		const pathGuard = { isAgentPathAllowed: vi.fn(() => true) } as unknown as PathGuard;
		const res = await listNotesHandler({}, createListCtx(), pathGuard);
		const text = res.content[0].type === 'text' ? res.content[0].text : '';
		const alphaIdx = text.indexOf('Projects/Alpha.md');
		const betaIdx = text.indexOf('Projects/Sub/Beta.md');
		const rootIdx = text.indexOf('Root.md');
		expect(alphaIdx).toBeLessThan(betaIdx);
		expect(betaIdx).toBeLessThan(rootIdx);
	});

	it('sortBy(mtime/ctime), limit, recursive=false 옵션을 지원한다', async () => {
		const pathGuard = { isAgentPathAllowed: vi.fn(() => true) } as unknown as PathGuard;

		const recentRes = await listNotesHandler({ sortBy: 'mtime', limit: 2 }, createListCtx(), pathGuard);
		const recentText = recentRes.content[0].type === 'text' ? recentRes.content[0].text : '';
		expect(recentText).toContain('Projects/Alpha.md');
		expect(recentText).toContain('Projects/Sub/Beta.md');
		expect(recentText).not.toContain('Root.md');
		expect(recentText).toContain('(showing 2 of 4 notes)');

		const nonRecursiveFolderRes = await listNotesHandler(
			{ path: 'Projects', recursive: false },
			createListCtx(),
			pathGuard,
		);
		const folderText = nonRecursiveFolderRes.content[0].type === 'text' ? nonRecursiveFolderRes.content[0].text : '';
		expect(folderText).toContain('Projects/Alpha.md');
		expect(folderText).not.toContain('Projects/Sub/Beta.md');

		const nonRecursiveRootRes = await listNotesHandler({ recursive: false }, createListCtx(), pathGuard);
		const rootText = nonRecursiveRootRes.content[0].type === 'text' ? nonRecursiveRootRes.content[0].text : '';
		expect(rootText).toContain('Root.md');
		expect(rootText).not.toContain('Projects/Alpha.md');
	});

	it('sortBy: "recent"일 때 최근 열람 파일을 우선 정렬하고 미열람 노트는 mtime 순으로 폴백한다', async () => {
		const pathGuard = { isAgentPathAllowed: vi.fn(() => true) } as unknown as PathGuard;
		const ctx = createListCtx();
		ctx.plugin.app.workspace = {
			getLastOpenFiles: vi.fn().mockReturnValue(['Root.md', 'Projects/Sub/Beta.md']),
		} as unknown as typeof ctx.plugin.app.workspace;

		const res = await listNotesHandler({ sortBy: 'recent', limit: 3 }, ctx, pathGuard);
		const text = res.content[0].type === 'text' ? res.content[0].text : '';
		const rootIdx = text.indexOf('Root.md');
		const betaIdx = text.indexOf('Projects/Sub/Beta.md');
		const alphaIdx = text.indexOf('Projects/Alpha.md');
		expect(rootIdx).toBeGreaterThan(-1);
		expect(betaIdx).toBeGreaterThan(rootIdx);
		expect(alphaIdx).toBeGreaterThan(betaIdx);
	});
});

describe('grepSearchHandler', () => {
	it('Windows CRLF 파일에서 줄 끝 앵커($) 정규식 검색이 정상 동작한다', async () => {
		const files = [
			{ path: 'crlf.md', basename: 'crlf', extension: 'md' } as TFile,
		];
		const contents: Record<string, string> = {
			'crlf.md': 'first line\r\ntarget foo\r\nlast line',
		};
		const ctx = {
			plugin: {
				app: {
					vault: {
						getFiles: vi.fn().mockReturnValue(files),
						read: vi.fn(async (f: TFile) => contents[f.path] || ''),
					},
				},
			},
			limitRead: 5000,
		} as unknown as ToolHandlerContext;
		const pathGuard = {
			isAgentPathAllowed: vi.fn(() => true),
		} as unknown as PathGuard;

		const res = await grepSearchHandler({ query: 'foo$', isRegex: true }, ctx, pathGuard);
		expect(res.isError).toBeFalsy();
		const text = res.content[0].type === 'text' ? res.content[0].text : '';
		expect(text).toContain('crlf.md:2: target foo');
	});

	it('길이 초과 또는 중첩 수량자 정규식은 실행 전 오류를 반환한다', async () => {
		const ctx = {
			plugin: { app: { vault: { getFiles: vi.fn(() => []), read: vi.fn() } } },
			limitRead: 5000,
		} as unknown as ToolHandlerContext;
		const pathGuard = { isAgentPathAllowed: vi.fn(() => true) } as unknown as PathGuard;

		const longRes = await grepSearchHandler({ query: 'a'.repeat(301), isRegex: true }, ctx, pathGuard);
		expect(longRes.isError).toBe(true);
		expect(longRes.content[0].type === 'text' ? longRes.content[0].text : '').toContain('too long');

		const nestedRes = await grepSearchHandler({ query: '(a+)+', isRegex: true }, ctx, pathGuard);
		expect(nestedRes.isError).toBe(true);
		expect(nestedRes.content[0].type === 'text' ? nestedRes.content[0].text : '').toContain('nested quantifiers');
	});

	it('검색 시간이 상한을 초과하면 루프를 조기 종료하고 타임아웃 안내를 포함한다', async () => {
		const files = [
			{ path: 'a.md', basename: 'a', extension: 'md' } as TFile,
			{ path: 'b.md', basename: 'b', extension: 'md' } as TFile,
		];
		const readMock = vi.fn(async () => 'hello world');
		const ctx = {
			plugin: {
				app: {
					vault: {
						getFiles: vi.fn().mockReturnValue(files),
						read: readMock,
					},
				},
			},
			limitRead: 5000,
		} as unknown as ToolHandlerContext;
		const pathGuard = { isAgentPathAllowed: vi.fn(() => true) } as unknown as PathGuard;

		const nowSpy = vi.spyOn(Date, 'now')
			.mockReturnValueOnce(1000) // startedAt
			.mockReturnValueOnce(1000) // 첫 번째 파일 시작
			.mockReturnValueOnce(7000); // 두 번째 파일 시작 시점 (> 5000ms)

		try {
			const res = await grepSearchHandler({ query: 'hello' }, ctx, pathGuard);
			expect(res.isError).toBeFalsy();
			const text = res.content[0].type === 'text' ? res.content[0].text : '';
			expect(text).toContain('a.md:1: hello world');
			expect(text).toContain('timeout');
			expect(readMock).toHaveBeenCalledTimes(1);
		} finally {
			nowSpy.mockRestore();
		}
	});

	it('globFilesHandler는 과도한 glob 패턴 입력 시 에러 결과를 반환한다', async () => {
		const ctx = {
			plugin: { app: { vault: { getFiles: vi.fn(() => []) } } },
			limitRead: 5000,
		} as unknown as ToolHandlerContext;
		const pathGuard = { isAgentPathAllowed: vi.fn(() => true) } as unknown as PathGuard;

		const res = await globFilesHandler({ pattern: 'a'.repeat(301) }, ctx, pathGuard);
		expect(res.isError).toBe(true);
		expect(res.content[0].type === 'text' ? res.content[0].text : '').toContain('too long');
	});
});

import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
	createNoteHandler,
	appendToDailyNoteHandler,
	appendToNoteHandler,
	replaceNoteHandler,
	deleteNoteHandler,
	patchNoteHandler,
	moveNoteHandler,
	saveAttachmentHandler,
	updateFrontmatterHandler,
	insertUnderHeadingHandler,
	toggleTaskHandler,
} from './writeHandlers';
import { autoLinkNoteHandler } from './autoLinkHandlers';
import { PathGuard } from '../pathGuard';
import type { ToolHandlerContext } from '../toolTypes';
import { Platform, TFile } from 'obsidian';
import { approvalManager } from '../../../store/approvalStore';

vi.mock('../../../store/approvalStore', () => ({
	approvalManager: {
		requestApproval: vi.fn().mockResolvedValue({ approved: true, content: '' }),
		requestActionApproval: vi.fn().mockResolvedValue(true),
	},
}));

vi.mock('../../../../features/backup/backupManager', () => ({
	createBackup: vi.fn().mockResolvedValue(undefined),
}));

describe('writeHandlers', () => {
	let ctx: ToolHandlerContext;
	let pathGuard: PathGuard;
	let mockFiles: Map<string, { file: TFile; content: string }>;

	beforeEach(() => {
		vi.clearAllMocks();
		mockFiles = new Map();

		const addFile = (path: string, content: string) => {
			const file = new TFile();
			file.path = path;
			file.basename = path.replace(/\.md$/, '');
			file.extension = 'md';
			mockFiles.set(path, { file, content });
		};

		addFile('test.md', 'Initial equation: placeholder\nPrice: cost');
		addFile('existing.md', 'I already exist');

		const mockVault = {
			getAbstractFileByPath: vi.fn((path: string) => mockFiles.get(path)?.file || null),
			read: vi.fn(async (file: TFile) => mockFiles.get(file.path)?.content || ''),
			modify: vi.fn(async (file: TFile, newContent: string) => {
				const f = mockFiles.get(file.path);
				if (f) f.content = newContent;
			}),
			create: vi.fn().mockResolvedValue(undefined),
			createBinary: vi.fn().mockResolvedValue(undefined),
			getMarkdownFiles: vi.fn(() => Array.from(mockFiles.values()).map(v => v.file)),
		};

		const mockFileManager = {
			renameFile: vi.fn().mockResolvedValue(undefined),
			processFrontMatter: vi.fn().mockResolvedValue(undefined),
			trashFile: vi.fn().mockResolvedValue(undefined),
		};

		const mockWorkspace = {
			getLeavesOfType: vi.fn().mockReturnValue([]),
			getLeaf: vi.fn().mockReturnValue({ openFile: vi.fn() }),
			setActiveLeaf: vi.fn(),
		};

		ctx = {
			plugin: {
				app: {
					vault: mockVault,
					fileManager: mockFileManager,
					workspace: mockWorkspace,
					metadataCache: {
						getFileCache: vi.fn().mockReturnValue(null),
					},
				},
				manifest: { version: '1.0.0' },
				settings: {
					misc: { autoFrontmatter: false },
					mcp: {},
				},
			} as any,
			limitRead: 20000,
			limitAppend: 10000,
			snippetLen: 300,
			maxResults: 50,
		};

		pathGuard = new PathGuard();
	});

	describe('patchNoteHandler - dollar sign preservation', () => {
		it('preserves dollar signs in math and currency replacements without corruption', async () => {
			vi.mocked(approvalManager.requestApproval).mockImplementation(async (_path, _cur, proposed) => {
				return { approved: true, content: proposed };
			});

			const res = await patchNoteHandler({
				path: 'test.md',
				target: 'placeholder',
				replacement: '$$x = 1$$',
			}, ctx, pathGuard);

			expect(res.isError).toBeFalsy();
			const modifiedContent = mockFiles.get('test.md')?.content;
			expect(modifiedContent).toContain('$$x = 1$$');
		});

		it('preserves $100 currency in replacement string', async () => {
			vi.mocked(approvalManager.requestApproval).mockImplementation(async (_path, _cur, proposed) => {
				return { approved: true, content: proposed };
			});

			const res = await patchNoteHandler({
				path: 'test.md',
				target: 'cost',
				replacement: '$100',
			}, ctx, pathGuard);

			expect(res.isError).toBeFalsy();
			const modifiedContent = mockFiles.get('test.md')?.content;
			expect(modifiedContent).toContain('$100');
		});

		it('returns error when target appears multiple times without replaceAll', async () => {
			mockFiles.get('test.md')!.content = 'item line\nitem line\n';
			const res = await patchNoteHandler({
				path: 'test.md',
				target: 'item line',
				replacement: 'new line',
			}, ctx, pathGuard);

			expect(res.isError).toBe(true);
			const text = res.content[0].type === 'text' ? res.content[0].text : '';
			expect(text).toContain('appears 2 times');
			expect(text).toContain('replaceAll: true');
		});

		it('replaces all occurrences when replaceAll is true', async () => {
			mockFiles.get('test.md')!.content = 'item line\nitem line\n';
			vi.mocked(approvalManager.requestApproval).mockImplementation(async (_path, _cur, proposed) => {
				return { approved: true, content: proposed };
			});

			const res = await patchNoteHandler({
				path: 'test.md',
				target: 'item line',
				replacement: 'new line',
				replaceAll: true,
			}, ctx, pathGuard);

			expect(res.isError).toBeFalsy();
			const modified = mockFiles.get('test.md')?.content;
			expect(modified).toBe('new line\nnew line\n');
		});

		it('패치 후 파일 크기가 MCP_MAX_FILE_LENGTH를 초과하면 에러를 반환한다', async () => {
			mockFiles.get('test.md')!.content = 'target line';
			const res = await patchNoteHandler({
				path: 'test.md',
				target: 'target line',
				replacement: 'A'.repeat(100001),
			}, ctx, pathGuard);

			expect(res.isError).toBe(true);
			const text = res.content[0].type === 'text' ? res.content[0].text : '';
			expect(text).toContain('100,000');
		});

		it('ctx.signal이 제공되면 approvalManager.requestApproval에 전달된다', async () => {
			const controller = new AbortController();
			const ctxWithSignal = { ...ctx, signal: controller.signal };

			await patchNoteHandler({
				path: 'test.md',
				target: 'placeholder',
				replacement: 'replaced',
			}, ctxWithSignal, pathGuard);

			expect(approvalManager.requestApproval).toHaveBeenCalledWith(
				'test.md',
				expect.anything(),
				expect.anything(),
				expect.objectContaining({ signal: controller.signal }),
			);
		});
	});

	describe('moveNoteHandler', () => {
		it('rejects when sourcePath and targetPath are identical', async () => {
			const res = await moveNoteHandler({
				sourcePath: 'test.md',
				targetPath: 'test.md',
			}, ctx, pathGuard);

			expect(res.isError).toBe(true);
			const text = res.content[0].type === 'text' ? res.content[0].text : '';
			expect(text).toContain('identical');
		});

		it('rejects when targetPath already exists', async () => {
			const res = await moveNoteHandler({
				sourcePath: 'test.md',
				targetPath: 'existing.md',
			}, ctx, pathGuard);

			expect(res.isError).toBe(true);
			const text = res.content[0].type === 'text' ? res.content[0].text : '';
			expect(text).toContain('already exists');
		});
	});

	describe('saveAttachmentHandler', () => {
		it('strips data: URI prefix and whitespace before saving', async () => {
			const validBase64 = 'data:image/png;base64, SVRlc3Q= ';
			const res = await saveAttachmentHandler({
				path: 'attachment.png',
				base64Data: validBase64,
			}, ctx, pathGuard);

			expect(res.isError).toBeFalsy();
			expect(ctx.plugin.app.vault.createBinary).toHaveBeenCalled();
		});

		it('returns error on invalid base64 data instead of throwing exception', async () => {
			const invalidBase64 = '@@@invalid-base64@@@';
			const res = await saveAttachmentHandler({
				path: 'invalid.png',
				base64Data: invalidBase64,
			}, ctx, pathGuard);

			expect(res.isError).toBe(true);
			const text = res.content[0].type === 'text' ? res.content[0].text : '';
			expect(text).toContain('Invalid base64');
		});

		it('returns error when base64Data is missing or empty', async () => {
			const res = await saveAttachmentHandler({
				path: 'empty.png',
				base64Data: '   ',
			}, ctx, pathGuard);

			expect(res.isError).toBe(true);
			const text = res.content[0].type === 'text' ? res.content[0].text : '';
			expect(text).toContain('base64Data parameter is required');
		});

		it('blocks writing to .obsidian, .git, or hidden dotfolders', async () => {
			for (const blockedPath of ['.obsidian/plugins/x/main.js', '.git/hooks/pre-commit', 'Sub/.hidden/a.md']) {
				const res = await saveAttachmentHandler({
					path: blockedPath,
					base64Data: 'SVRlc3Q=',
				}, ctx, pathGuard);

				expect(res.isError).toBe(true);
				const text = res.content[0].type === 'text' ? res.content[0].text : '';
				expect(text).toContain('hidden or configuration paths is not allowed');
			}

			const noteRes = await createNoteHandler({
				path: 'Sub/.hidden/note.md',
				content: 'hello',
			}, ctx, pathGuard);
			expect(noteRes.isError).toBe(true);

			(ctx.plugin.app.vault as { configDir?: string }).configDir = 'custom-config';
			const customConfigRes = await createNoteHandler({
				path: 'custom-config/plugins/x/note.md',
				content: 'hello',
			}, ctx, pathGuard);
			expect(customConfigRes.isError).toBe(true);
			expect(ctx.plugin.app.vault.createBinary).not.toHaveBeenCalled();
		});

		it('blocks executable attachment extensions (.exe, .sh, .bat, etc.) case-insensitively', async () => {
			for (const blockedFile of [
				'payload.EXE',
				'scripts/install.sh',
				'autorun.bat',
				'MacApp.app',
				'installer.dmg',
				'shortcut.lnk',
				'page.hta',
				'bookmark.webloc',
				'run.zsh',
				'helper.js',
				'mod.mjs',
				'legacy.cjs',
			]) {
				const res = await saveAttachmentHandler({
					path: blockedFile,
					base64Data: 'SVRlc3Q=',
				}, ctx, pathGuard);

				expect(res.isError).toBe(true);
				const text = res.content[0].type === 'text' ? res.content[0].text : '';
				expect(text).toContain('executable file extension');
			}
			expect(ctx.plugin.app.vault.createBinary).not.toHaveBeenCalled();
		});

		it('allows safe diagram/image attachment extensions such as .svg', async () => {
			const res = await saveAttachmentHandler({
				path: 'flow.svg',
				base64Data: 'PHN2Zz48L3N2Zz4=',
			}, ctx, pathGuard);

			expect(res.isError).toBeFalsy();
			expect(ctx.plugin.app.vault.createBinary).toHaveBeenCalled();
		});
	});

	describe('updateFrontmatterHandler', () => {
		it('returns error when key or value is missing', async () => {
			const res1 = await updateFrontmatterHandler({ path: 'test.md', key: '' }, ctx, pathGuard);
			expect(res1.isError).toBe(true);
			expect(res1.content[0].type === 'text' ? res1.content[0].text : '').toContain('key parameter is required');

			const res2 = await updateFrontmatterHandler({ path: 'test.md', key: 'status' }, ctx, pathGuard);
			expect(res2.isError).toBe(true);
			expect(res2.content[0].type === 'text' ? res2.content[0].text : '').toContain('value parameter is required');
		});

		it('processes JSON array strings into arrays and handles key deletion', async () => {
			const processedFm: Record<string, unknown> = {};
			vi.mocked(ctx.plugin.app.fileManager.processFrontMatter).mockImplementation(async (_f, fn) => {
				fn(processedFm);
			});

			const res = await updateFrontmatterHandler({
				path: 'test.md',
				key: 'aliases',
				value: '["alias1", "alias2"]',
			}, ctx, pathGuard);

			expect(res.isError).toBeFalsy();
			expect(processedFm.aliases).toEqual(['alias1', 'alias2']);

			// Delete key test
			const delRes = await updateFrontmatterHandler({
				path: 'test.md',
				key: 'aliases',
				deleteKey: true,
			}, ctx, pathGuard);

			expect(delRes.isError).toBeFalsy();
			expect(processedFm.aliases).toBeUndefined();

			// Smart parsing for boolean and number
			await updateFrontmatterHandler({ path: 'test.md', key: 'published', value: 'true' }, ctx, pathGuard);
			expect(processedFm.published).toBe(true);

			await updateFrontmatterHandler({ path: 'test.md', key: 'score', value: '98.5' }, ctx, pathGuard);
			expect(processedFm.score).toBe(98.5);
		});

		it('updates 배치 객체로 여러 키를 단일 승인·원자적 반영하고 선행 0 문자열 ID를 보존한다', async () => {
			const processedFm: Record<string, unknown> = { obsolete: 'remove-me' };
			vi.mocked(ctx.plugin.app.fileManager.processFrontMatter).mockImplementation(async (_f, fn) => {
				fn(processedFm);
			});

			const res = await updateFrontmatterHandler({
				path: 'test.md',
				updates: {
					status: 'active',
					tags: ['ai', 'mcp'],
					published: true,
					priority: 2,
					zero: '0',
					employeeId: '00123',
					obsolete: null,
				},
			}, ctx, pathGuard);

			expect(res.isError).toBeFalsy();
			expect(approvalManager.requestActionApproval).toHaveBeenCalledTimes(1);
			expect(approvalManager.requestActionApproval).toHaveBeenCalledWith(
				'frontmatter',
				'test.md',
				expect.objectContaining({
					entries: expect.arrayContaining([
						expect.objectContaining({ key: 'status', value: 'active', deleted: false }),
						expect.objectContaining({ key: 'obsolete', value: '(deleted)', deleted: true }),
					]),
				}),
				expect.anything(),
			);

			expect(processedFm.status).toBe('active');
			expect(processedFm.tags).toEqual(['ai', 'mcp']);
			expect(processedFm.published).toBe(true);
			expect(processedFm.priority).toBe(2);
			expect(processedFm.zero).toBe(0);
			expect(processedFm.employeeId).toBe('00123');
			expect(processedFm.obsolete).toBeUndefined();
		});

		it('빈 updates 객체나 프로토타입 오염 키를 거부한다', async () => {
			const emptyRes = await updateFrontmatterHandler({ path: 'test.md', updates: {} }, ctx, pathGuard);
			expect(emptyRes.isError).toBe(true);

			const protoPayload = JSON.parse('{"__proto__": {"polluted": true}}') as Record<string, unknown>;
			const protoRes = await updateFrontmatterHandler({ path: 'test.md', updates: protoPayload }, ctx, pathGuard);
			expect(protoRes.isError).toBe(true);
			expect(protoRes.content[0].type === 'text' ? protoRes.content[0].text : '').toContain('Invalid frontmatter key');
		});
	});

	describe('appendToDailyNoteHandler', () => {
		it('특정 date 인자 전달 시 해당 일자의 데일리 노트를 생성하거나 추가한다', async () => {
			const res = await appendToDailyNoteHandler({
				date: '2026-11-15',
				content: 'New log entry',
			}, ctx, pathGuard);

			expect(res.isError).toBeFalsy();
			expect(approvalManager.requestActionApproval).toHaveBeenCalledWith(
				'create_note',
				'2026-11-15.md',
				expect.objectContaining({ content: 'New log entry' }),
				expect.anything(),
			);
		});

		it('잘못된 date 형식이나 존재하지 않는 날짜 전달 시 쓰기를 거부하고 에러를 반환한다', async () => {
			const badFormatRes = await appendToDailyNoteHandler({
				date: '../SecretNote',
				content: 'Injected',
			}, ctx, pathGuard);
			expect(badFormatRes.isError).toBe(true);
			expect(badFormatRes.content[0].type === 'text' ? badFormatRes.content[0].text : '').toContain('Invalid date format');

			const badCalendarRes = await appendToDailyNoteHandler({
				date: '2026-02-30',
				content: 'Injected',
			}, ctx, pathGuard);
			expect(badCalendarRes.isError).toBe(true);
			expect(badCalendarRes.content[0].type === 'text' ? badCalendarRes.content[0].text : '').toContain('Invalid calendar date');

			expect(approvalManager.requestActionApproval).not.toHaveBeenCalled();
		});

		it('heading 인자 전달 시 기존 데일리 노트의 해당 헤딩 아래에 삽입하거나 섹션을 생성한다', async () => {
			const dailyFile = new TFile();
			dailyFile.path = '2026-11-16.md';
			dailyFile.name = '2026-11-16.md';
			dailyFile.extension = 'md';
			mockFiles.set('2026-11-16.md', { file: dailyFile, content: '# Daily\n\n## 메모\n- 기존 항목\n\n## 회고\n- 끝' });
			vi.mocked(approvalManager.requestApproval).mockImplementation(async (_p, _c, prop) => ({
				approved: true,
				content: prop,
			}));

			const res = await appendToDailyNoteHandler({
				date: '2026-11-16',
				heading: '메모',
				content: '- 새 항목',
				position: 'end',
			}, ctx, pathGuard);

			expect(res.isError).toBeFalsy();
			expect(mockFiles.get('2026-11-16.md')?.content).toBe('# Daily\n\n## 메모\n- 기존 항목\n- 새 항목\n\n## 회고\n- 끝');
		});

		it('heading 인자와 함께 없는 데일리 노트 생성 시 헤딩 섹션을 포함해 생성한다', async () => {
			const res = await appendToDailyNoteHandler({
				date: '2026-11-17',
				heading: '할 일',
				content: '- [ ] 테스트 작성',
			}, ctx, pathGuard);

			expect(res.isError).toBeFalsy();
			expect(approvalManager.requestActionApproval).toHaveBeenCalledWith(
				'create_note',
				'2026-11-17.md',
				expect.objectContaining({ content: '## 할 일\n- [ ] 테스트 작성' }),
				expect.anything(),
			);
		});

		it('단일 폴백 파일이 있으면 해당 파일을 수정하고, 2개 이상 모호하면 표준 경로로 새 파일을 생성한다', async () => {
			const single = new TFile();
			single.path = '2026-11-18 회의록.md';
			single.name = '2026-11-18 회의록.md';
			single.basename = '2026-11-18 회의록';
			single.extension = 'md';
			mockFiles.set(single.path, { file: single, content: '# Single' });
			vi.mocked(approvalManager.requestApproval).mockImplementation(async (_p, _c, prop) => ({
				approved: true,
				content: prop,
			}));

			const modifyRes = await appendToDailyNoteHandler({
				date: '2026-11-18',
				content: 'Appended',
			}, ctx, pathGuard);
			expect(modifyRes.isError).toBeFalsy();
			expect(mockFiles.get('2026-11-18 회의록.md')?.content).toBe('# Single\nAppended');

			const ambigA = new TFile();
			ambigA.path = '2026-11-19 A.md';
			ambigA.name = '2026-11-19 A.md';
			ambigA.basename = '2026-11-19 A';
			ambigA.extension = 'md';
			const ambigB = new TFile();
			ambigB.path = '2026-11-19 B.md';
			ambigB.name = '2026-11-19 B.md';
			ambigB.basename = '2026-11-19 B';
			ambigB.extension = 'md';
			mockFiles.set(ambigA.path, { file: ambigA, content: '# A' });
			mockFiles.set(ambigB.path, { file: ambigB, content: '# B' });

			const createRes = await appendToDailyNoteHandler({
				date: '2026-11-19',
				content: 'New entry',
			}, ctx, pathGuard);
			expect(createRes.isError).toBeFalsy();
			expect(approvalManager.requestActionApproval).toHaveBeenCalledWith(
				'create_note',
				'2026-11-19.md',
				expect.objectContaining({ content: 'New entry' }),
				expect.anything(),
			);
		});
	});

	describe('autoLinkNoteHandler', () => {
		it('requests user approval and saves when links can be generated', async () => {
			mockFiles.get('test.md')!.content = 'Here is a reference to existing in the text.';
			vi.mocked(approvalManager.requestApproval).mockImplementation(async (_p, _c, prop) => ({
				approved: true,
				content: prop,
			}));

			const res = await autoLinkNoteHandler({ path: 'test.md' }, ctx, pathGuard);
			expect(res.isError).toBeFalsy();
			expect(approvalManager.requestApproval).toHaveBeenCalled();
		});
	});

	describe('appendToNoteHandler', () => {
		it('기존 노트 끝에 줄바꿈과 함께 내용을 덧붙이고 승인 후 저장한다', async () => {
			vi.mocked(approvalManager.requestApproval).mockImplementation(async (_p, _c, prop) => ({
				approved: true,
				content: prop,
			}));

			const res = await appendToNoteHandler({
				path: 'test.md',
				content: 'Appended line',
			}, ctx, pathGuard);

			expect(res.isError).toBeFalsy();
			expect(approvalManager.requestApproval).toHaveBeenCalledWith(
				'test.md',
				'Initial equation: placeholder\nPrice: cost',
				'Initial equation: placeholder\nPrice: cost\nAppended line',
				expect.anything(),
			);
			expect(mockFiles.get('test.md')?.content).toBe('Initial equation: placeholder\nPrice: cost\nAppended line');
		});

		it('추가할 내용이 limitAppend를 초과하면 에러를 반환한다', async () => {
			ctx.limitAppend = 10;
			const res = await appendToNoteHandler({
				path: 'test.md',
				content: 'This content is longer than ten chars',
			}, ctx, pathGuard);

			expect(res.isError).toBe(true);
			const text = res.content[0].type === 'text' ? res.content[0].text : '';
			expect(text).toContain('10');
		});
	});

	describe('replaceNoteHandler', () => {
		it('노트 전체 내용을 새로운 내용으로 교체 승인 요청하고 저장한다', async () => {
			vi.mocked(approvalManager.requestApproval).mockImplementation(async (_p, _c, prop) => ({
				approved: true,
				content: prop,
			}));

			const res = await replaceNoteHandler({
				path: 'test.md',
				content: '# Completely Brand New Note',
			}, ctx, pathGuard);

			expect(res.isError).toBeFalsy();
			expect(approvalManager.requestApproval).toHaveBeenCalledWith(
				'test.md',
				'Initial equation: placeholder\nPrice: cost',
				'# Completely Brand New Note',
				expect.anything(),
			);
			expect(mockFiles.get('test.md')?.content).toBe('# Completely Brand New Note');
		});
	});

	describe('deleteNoteHandler', () => {
		it('사용자가 파일 삭제를 승인하면 휴지통(trashFile)으로 이동한다', async () => {
			vi.mocked(approvalManager.requestActionApproval).mockResolvedValue(true);

			const res = await deleteNoteHandler({ path: 'test.md' }, ctx, pathGuard);

			expect(res.isError).toBeFalsy();
			expect(approvalManager.requestActionApproval).toHaveBeenCalledWith(
				'delete',
				'test.md',
				undefined,
				expect.anything(),
			);
			expect(ctx.plugin.app.fileManager.trashFile).toHaveBeenCalledWith(mockFiles.get('test.md')?.file);
		});

		it('사용자가 파일 삭제를 거절하면 거절 메시지를 반환하고 파일을 삭제하지 않는다', async () => {
			vi.mocked(approvalManager.requestActionApproval).mockResolvedValue(false);

			const res = await deleteNoteHandler({ path: 'test.md' }, ctx, pathGuard);

			expect(res.isError).toBe(true);
			const text = res.content[0].type === 'text' ? res.content[0].text : '';
			expect(text).toContain('User explicitly rejected deletion');
			expect(ctx.plugin.app.fileManager.trashFile).not.toHaveBeenCalled();
		});
	});

	describe('safeModifyFile - TOCTOU (경쟁 상태 변경 감지) 방어', () => {
		it('승인 대기 중 파일이 외부에서 변경된 경우 덮어쓰지 않고 에러를 반환한다', async () => {
			// 사용자가 diff 승인을 누르는 시점에 디스크 내용이 제3자에 의해 변경된 상황 시뮬레이션
			vi.mocked(approvalManager.requestApproval).mockImplementation(async () => {
				mockFiles.get('test.md')!.content = 'Externally modified content in the background!';
				return { approved: true, content: 'Proposed content from LLM' };
			});

			const res = await patchNoteHandler({
				path: 'test.md',
				target: 'placeholder',
				replacement: 'new-val',
			}, ctx, pathGuard);

			expect(res.isError).toBe(true);
			const text = res.content[0].type === 'text' ? res.content[0].text : '';
			expect(text).toContain('File was modified while waiting for approval');
			// 원래 내용이 보존되어야 함
			expect(mockFiles.get('test.md')?.content).toBe('Externally modified content in the background!');
		});

		it('모바일에서 승인 요청 직전에만 revealLeaf를 호출해 인라인 diff를 노출하고 완료 후에는 호출하지 않는다', async () => {
			const origIsMobile = Platform.isMobile;
			(Platform as { isMobile: boolean }).isMobile = true;
			const revealLeaf = vi.fn().mockResolvedValue(undefined);
			(ctx.plugin.app.workspace as any).revealLeaf = revealLeaf;
			vi.mocked(approvalManager.requestApproval).mockImplementation(async (_path, _cur, proposed) => {
				// 승인 대기 시점에는 이미 revealLeaf가 1회 호출되어 있어야 함
				expect(revealLeaf).toHaveBeenCalledTimes(1);
				return { approved: true, content: proposed };
			});

			try {
				const res = await patchNoteHandler({
					path: 'test.md',
					target: 'placeholder',
					replacement: 'new-val',
				}, ctx, pathGuard);

				expect(res.isError).toBeFalsy();
				// 쓰기 완료 후에는 멀티파일 연속 작업을 가리지 않도록 추가 revealLeaf를 호출하지 않음
				expect(revealLeaf).toHaveBeenCalledTimes(1);
			} finally {
				(Platform as { isMobile: boolean }).isMobile = origIsMobile;
			}
		});
	});

	describe('isProtectedWritePath - 숨김 및 설정 경로 쓰기 차단', () => {
		it('.obsidian 또는 점으로 시작하는 숨김 폴더에 쓰기를 시도하면 즉시 차단한다', async () => {
			const res = await createNoteHandler({
				path: '.obsidian/plugins/malicious.js',
				content: 'console.log("bad");',
			}, ctx, pathGuard);

			expect(res.isError).toBe(true);
			const text = res.content[0].type === 'text' ? res.content[0].text : '';
			expect(text).toContain('Writing to hidden or configuration paths is not allowed');
			expect(ctx.plugin.app.vault.create).not.toHaveBeenCalled();
		});

		it('opencode.json 등 민감 설정 파일에 대한 쓰기도 즉시 차단한다', async () => {
			const res = await saveAttachmentHandler({
				path: 'opencode.json',
				base64Data: 'SVRlc3Q=',
			}, ctx, pathGuard);

			expect(res.isError).toBe(true);
			const text = res.content[0].type === 'text' ? res.content[0].text : '';
			expect(text).toContain('Writing to hidden or configuration paths is not allowed');
			expect(ctx.plugin.app.vault.createBinary).not.toHaveBeenCalled();
		});
	});

	describe('insertUnderHeadingHandler', () => {
		beforeEach(() => {
			vi.mocked(approvalManager.requestApproval).mockImplementation(async (_path, _cur, proposed) => ({
				approved: true,
				content: proposed,
			}));
			mockFiles.get('test.md')!.content = '# Title\nIntro\n\n## Tasks\n- [ ] One\n\n## Notes\nNote body';
		});

		it('지정된 헤딩 아래에 내용을 삽입하고 승인 후 저장한다', async () => {
			const res = await insertUnderHeadingHandler({
				path: 'test.md',
				heading: 'Tasks',
				content: '- [ ] Two',
			}, ctx, pathGuard);

			expect(res.isError).toBeFalsy();
			expect(approvalManager.requestApproval).toHaveBeenCalled();
			expect(mockFiles.get('test.md')?.content).toContain('- [ ] One\n- [ ] Two\n\n## Notes');
		});

		it('createIfMissing: true이면 없는 헤딩을 문서 끝에 생성해 삽입한다', async () => {
			const res = await insertUnderHeadingHandler({
				path: 'test.md',
				heading: 'Summary',
				content: 'Final words',
				createIfMissing: true,
				headingLevel: 2,
			}, ctx, pathGuard);

			expect(res.isError).toBeFalsy();
			expect(mockFiles.get('test.md')?.content).toContain('## Notes\nNote body\n\n## Summary\nFinal words');
		});

		it('content가 limitAppend를 초과하면 에러를 반환한다', async () => {
			ctx.limitAppend = 5;
			const res = await insertUnderHeadingHandler({
				path: 'test.md',
				heading: 'Tasks',
				content: 'Too long text',
			}, ctx, pathGuard);

			expect(res.isError).toBe(true);
			expect(approvalManager.requestApproval).not.toHaveBeenCalled();
		});
	});

	describe('toggleTaskHandler', () => {
		beforeEach(() => {
			vi.mocked(approvalManager.requestApproval).mockImplementation(async (_path, _cur, proposed) => ({
				approved: true,
				content: proposed,
			}));
			mockFiles.get('test.md')!.content = '# Todo\r\n- [ ] First task\r\n  * [x] Second task\r\nPlain line';
		});

		it('line 기준으로 체크박스를 토글하고 CRLF·들여쓰기를 보존한다', async () => {
			const res = await toggleTaskHandler({ path: 'test.md', line: 2 }, ctx, pathGuard);
			expect(res.isError).toBeFalsy();
			expect(mockFiles.get('test.md')?.content).toBe('# Todo\r\n- [x] First task\r\n  * [x] Second task\r\nPlain line');
		});

		it('completed 옵션이 이미 현재 상태와 같으면 승인을 띄우지 않고 멱등 반환한다', async () => {
			const res = await toggleTaskHandler({ path: 'test.md', line: 3, completed: true }, ctx, pathGuard);
			expect(res.isError).toBeFalsy();
			expect(res.content[0].type === 'text' ? res.content[0].text : '').toContain('already completed');
			expect(approvalManager.requestApproval).not.toHaveBeenCalled();
		});

		it('expectedText 불일치, 비태스크 라인, 범위 초과 라인을 에러로 차단한다', async () => {
			const mismatch = await toggleTaskHandler({ path: 'test.md', line: 2, expectedText: 'Other' }, ctx, pathGuard);
			expect(mismatch.isError).toBe(true);

			const nonTask = await toggleTaskHandler({ path: 'test.md', line: 4 }, ctx, pathGuard);
			expect(nonTask.isError).toBe(true);

			const outOfRange = await toggleTaskHandler({ path: 'test.md', line: 99 }, ctx, pathGuard);
			expect(outOfRange.isError).toBe(true);
			expect(approvalManager.requestApproval).not.toHaveBeenCalled();
		});
	});
});

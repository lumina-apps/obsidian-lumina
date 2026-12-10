import { describe, it, expect, vi, beforeEach } from 'vitest';
import { TFile, type App, type Editor } from 'obsidian';
import { SOURCE_CAPTURE_VIEW_TYPE } from '../../../shared/constants/viewTypes';
import {
	assembleCaptureMarkdown,
	buildCaptureFrontmatter,
	deriveNoteFilename,
	saveCaptureNote,
	undoSavedCapture,
} from '../writer/captureNoteWriter';

describe('captureNoteWriter', () => {
	beforeEach(() => {
		vi.restoreAllMocks();
	});

	it('프론트매터와 본문을 안전하게 직렬화한다', () => {
		const fm = buildCaptureFrontmatter(
			'Paper: Attention',
			[
				{
					sourceId: 's1',
					type: 'pdf',
					title: 'Paper: Attention',
					sourceRef: 'Papers/attention.pdf',
					author: 'Vaswani',
					numPages: 15,
					text: 'body',
				},
			],
			new Date('2026-12-10T10:00:00Z'),
		);

		const md = assembleCaptureMarkdown(fm, '# Paper: Attention\n\nSummary here.');
		expect(md).toContain('---');
		expect(md).toContain('source_type: pdf');
		expect(md).toContain('pages: 15');
		expect(md).toContain('# Paper: Attention');
	});

	it('새 노트 저장 시 폴더 생성·파일명 충돌 회피·오픈을 수행하고 Undo 시 휴지통으로 이동한다', async () => {
		const createdFile = new TFile();
		createdFile.path = 'Resources/Test Note_123.md';

		const openFileSpy = vi.fn().mockResolvedValue(undefined);
		const createSpy = vi.fn().mockResolvedValue(createdFile);
		const trashSpy = vi.fn().mockResolvedValue(undefined);
		const createFolderSpy = vi.fn().mockResolvedValue(undefined);

		const existingCollision = new TFile();
		existingCollision.path = 'Resources/Test Note.md';

		const app = {
			vault: {
				getAbstractFileByPath: vi.fn((p: string) => {
					if (p === 'Resources/Test Note.md') return existingCollision;
					if (p === createdFile.path) return createdFile;
					return null;
				}),
				getAllLoadedFiles: () => [existingCollision],
				createFolder: createFolderSpy,
				create: createSpy,
			},
			workspace: {
				getLeaf: vi.fn(() => ({ openFile: openFileSpy })),
			},
			fileManager: {
				trashFile: trashSpy,
			},
		} as unknown as App;

		const record = await saveCaptureNote({
			app,
			title: 'Test Note',
			bodyMarkdown: '# Body',
			fullMarkdown: '---\ntitle: Test Note\n---\n\n# Body\n',
			targetFolder: 'Resources',
			outputMode: 'new-note',
		});

		expect(createFolderSpy).toHaveBeenCalledWith('Resources');
		expect(createSpy).toHaveBeenCalledTimes(1);
		expect(createSpy.mock.calls[0]?.[0]).toMatch(/^Resources\/Test Note_\d+\.md$/);
		expect(openFileSpy).toHaveBeenCalledWith(createdFile);
		expect(record.createdNewFile).toBe(true);

		const undone = await undoSavedCapture(app, record);
		expect(undone).toBe(true);
		expect(trashSpy).toHaveBeenCalledWith(createdFile);
	});

	it('커서 삽입 모드에서 Windows CRLF 줄바꿈을 보존해 Undo 시 삽입 블록을 정확히 제거한다', async () => {
		const targetFile = new TFile();
		targetFile.path = 'Daily/2026-12-10.md';
		let storedContent = 'Existing line 1\r\n';

		const modifySpy = vi.fn(async (_f: TFile, next: string) => {
			storedContent = next;
		});

		const app = {
			vault: {
				getAbstractFileByPath: vi.fn(() => targetFile),
				read: vi.fn(async () => storedContent),
				modify: modifySpy,
			},
		} as unknown as App;

		const editor = {
			getCursor: () => ({ line: 1, ch: 0 }),
			replaceRange: vi.fn((text: string) => {
				storedContent = `${storedContent}${text.replace(/\n/g, '\r\n')}`;
			}),
		} as unknown as Editor;

		const record = await saveCaptureNote({
			app,
			title: 'Clip',
			bodyMarkdown: 'Line A\nLine B',
			fullMarkdown: 'Line A\nLine B',
			targetFolder: '',
			outputMode: 'cursor-insert',
			activeEditor: editor,
			activeFile: targetFile,
		});

		expect(record.createdNewFile).toBe(false);
		expect(storedContent).toContain('Line A\r\nLine B');

		const undone = await undoSavedCapture(app, record);
		expect(undone).toBe(true);
		expect(storedContent).toBe('Existing line 1\r\n');
	});

	it('deriveNoteFilename은 Pro 파일명 패턴({{date}}, {{title}}, {{type}}) 및 $ 특수문자 포함 제목을 안전하게 치환한다', () => {
		const name = deriveNoteFilename('My: Video?', new Date('2026-12-10T12:00:00Z'), {
			pattern: '{{date}} [{{type}}] - {{title}}',
			sourceType: 'youtube',
		});
		expect(name).toBe('2026-12-10 [youtube] - My_ Video_');

		const dollarName = deriveNoteFilename('$100 $$ $& Deal', new Date('2026-12-10T12:00:00Z'), {
			pattern: '{{date}} - {{title}}',
		});
		expect(dollarName).toBe('2026-12-10 - $100 $$ $& Deal');
	});

	it('SourceCaptureView가 활성 탭이면 new-note 저장 시 덮어쓰지 않고 새 탭(tab)에서 열며, 배치 Undo는 전체 파일을 휴지통으로 되돌린다', async () => {
		const fileA = new TFile();
		fileA.path = 'Captures/NoteA.md';
		const fileB = new TFile();
		fileB.path = 'Captures/NoteB.md';

		const getLeafSpy = vi.fn(() => ({ openFile: vi.fn().mockResolvedValue(undefined) }));
		const trashSpy = vi.fn().mockResolvedValue(undefined);

		const app = {
			vault: {
				getAbstractFileByPath: vi.fn((p: string) => {
					if (p === 'Captures/NoteA.md') return fileA;
					if (p === 'Captures/NoteB.md') return fileB;
					return null;
				}),
				createFolder: vi.fn().mockResolvedValue(undefined),
				create: vi.fn(async (p: string) => (p.includes('NoteA') ? fileA : fileB)),
			},
			fileManager: { trashFile: trashSpy },
			workspace: {
				activeLeaf: { view: { getViewType: () => SOURCE_CAPTURE_VIEW_TYPE } },
				getLeaf: getLeafSpy,
			},
		} as unknown as App;

		await saveCaptureNote({
			app,
			title: 'NoteA',
			bodyMarkdown: 'body',
			fullMarkdown: 'body',
			targetFolder: 'Captures',
			outputMode: 'new-note',
		});
		expect(getLeafSpy).toHaveBeenCalledWith('tab');

		const undone = await undoSavedCapture(app, {
			filePath: 'Captures/NoteA.md',
			outputMode: 'new-note',
			createdNewFile: true,
			batchRecords: [
				{ filePath: 'Captures/NoteA.md', outputMode: 'new-note', createdNewFile: true },
				{ filePath: 'Captures/NoteB.md', outputMode: 'save-only', createdNewFile: true },
			],
		});
		expect(undone).toBe(true);
		expect(trashSpy).toHaveBeenCalledTimes(2);
		expect(trashSpy).toHaveBeenCalledWith(fileA);
		expect(trashSpy).toHaveBeenCalledWith(fileB);
	});

	it('비마크다운(.pdf) 파일이 활성화된 상태에서 cursor-insert 호출 시 수정하지 않고 새 노트로 폴백하며 연속 충돌은 _2, _3으로 회피한다', async () => {
		const activePdf = new TFile();
		activePdf.path = 'Papers/book.pdf';
		activePdf.extension = 'pdf';

		const existing1 = new TFile();
		existing1.path = 'Captures/SameTitle.md';
		const existing2 = new TFile();
		existing2.path = 'Captures/SameTitle_2.md';

		const readSpy = vi.fn();
		const modifySpy = vi.fn();
		const createdPaths: string[] = [];

		const app = {
			vault: {
				getAbstractFileByPath: vi.fn((p: string) => {
					if (p === existing1.path) return existing1;
					if (p === existing2.path) return existing2;
					return null;
				}),
				getAllLoadedFiles: () => [existing1, existing2],
				read: readSpy,
				modify: modifySpy,
				createFolder: vi.fn().mockResolvedValue(undefined),
				create: vi.fn(async (p: string) => {
					createdPaths.push(p);
					const created = new TFile();
					created.path = p;
					created.extension = 'md';
					return created;
				}),
			},
			workspace: {
				getLeaf: vi.fn(() => ({ openFile: vi.fn().mockResolvedValue(undefined) })),
			},
		} as unknown as App;

		const record = await saveCaptureNote({
			app,
			title: 'SameTitle',
			bodyMarkdown: 'Clipped text',
			fullMarkdown: '# SameTitle\nClipped text',
			targetFolder: 'Captures',
			outputMode: 'cursor-insert',
			activeFile: activePdf,
		});

		expect(readSpy).not.toHaveBeenCalled();
		expect(modifySpy).not.toHaveBeenCalled();
		expect(record.createdNewFile).toBe(true);
		expect(record.filePath).toBe('Captures/SameTitle_3.md');
		expect(createdPaths).toEqual(['Captures/SameTitle_3.md']);
	});
});

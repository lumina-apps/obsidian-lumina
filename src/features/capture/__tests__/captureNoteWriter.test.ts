import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as obsidian from 'obsidian';
import { TFile, type App, type Editor } from 'obsidian';
import { SOURCE_CAPTURE_VIEW_TYPE } from '../../../shared/constants/viewTypes';
import {
	assembleCaptureMarkdown,
	buildCaptureFrontmatter,
	deriveNoteFilename,
	extractLeadingH1Title,
	saveCaptureNote,
	undoSavedCapture,
	updateSavedCaptureNote,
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

	it('빈 프론트매터 또는 stringifyYaml이 {}를 반환하는 경우 빈 YAML 블록(---\\n{}\\n---)을 생성하지 않는다', () => {
		expect(assembleCaptureMarkdown({}, '# Body')).toBe('# Body\n');
		expect(assembleCaptureMarkdown({ title: undefined }, '# Body')).toBe('# Body\n');
		expect(assembleCaptureMarkdown({}, '   ')).toBe('');

		// 실제 Obsidian의 stringifyYaml({})는 "{}\n"을 반환함
		const spy = vi.spyOn(obsidian, 'stringifyYaml').mockReturnValue('{}\n');
		expect(assembleCaptureMarkdown({ dummy: 'ignored-by-mock' }, '# Body')).toBe('# Body\n');
		expect(spy).toHaveBeenCalledTimes(1);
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

	it('열린 MarkdownView 에디터가 있으면 디스크 플러시 전이라도 에디터 버퍼에서 삽입 블록을 제거하고 vault.modify를 호출하지 않는다', async () => {
		const targetFile = new TFile();
		targetFile.path = 'Daily/2026-12-11.md';
		targetFile.extension = 'md';

		let editorBuffer = 'Header line\n\n';
		const diskContent = 'Header line\n\n';
		const modifySpy = vi.fn();

		const offsetToPos = (offset: number) => {
			const slice = editorBuffer.slice(0, offset);
			const lines = slice.split('\n');
			return { line: lines.length - 1, ch: lines[lines.length - 1]?.length ?? 0 };
		};
		const posToOffset = (pos: { line: number; ch: number }) => {
			const lines = editorBuffer.split('\n');
			let offset = 0;
			for (let i = 0; i < pos.line; i++) {
				offset += (lines[i]?.length ?? 0) + 1;
			}
			return offset + pos.ch;
		};

		const editor = {
			getCursor: () => offsetToPos(editorBuffer.length),
			getValue: () => editorBuffer,
			offsetToPos,
			replaceRange: vi.fn((text: string, from: { line: number; ch: number }, to?: { line: number; ch: number }) => {
				const start = posToOffset(from);
				const end = to ? posToOffset(to) : start;
				editorBuffer = `${editorBuffer.slice(0, start)}${text}${editorBuffer.slice(end)}`;
			}),
		} as unknown as Editor;

		const app = {
			vault: {
				getAbstractFileByPath: vi.fn(() => targetFile),
				read: vi.fn(async () => diskContent),
				modify: modifySpy,
			},
			workspace: {
				getActiveViewOfType: vi.fn(() => ({ file: targetFile, editor })),
				getLeavesOfType: vi.fn(() => []),
			},
		} as unknown as App;

		const record = await saveCaptureNote({
			app,
			title: 'Clip',
			bodyMarkdown: '## Inserted\nContent',
			fullMarkdown: '## Inserted\nContent',
			targetFolder: '',
			outputMode: 'cursor-insert',
			activeEditor: editor,
			activeFile: targetFile,
		});

		expect(editorBuffer).toBe('Header line\n\n## Inserted\nContent\n');

		const undone = await undoSavedCapture(app, record);
		expect(undone).toBe(true);
		expect(editorBuffer).toBe('Header line\n\n');
		expect(modifySpy).not.toHaveBeenCalled();
	});

	it('커서 삽입 대상 파일이 비활성 Markdown 탭에 열려 있어도 getLeavesOfType으로 찾아 에디터에서 Undo한다', async () => {
		const targetFile = new TFile();
		targetFile.path = 'Notes/Target.md';
		targetFile.extension = 'md';

		let editorBuffer = 'Existing note\n\nCaptured block\n';
		const modifySpy = vi.fn();
		const setValueSpy = vi.fn((next: string) => {
			editorBuffer = next;
		});

		const editor = {
			getValue: () => editorBuffer,
			setValue: setValueSpy,
		} as unknown as Editor;

		const app = {
			vault: {
				getAbstractFileByPath: vi.fn(() => targetFile),
				read: vi.fn(async () => 'Existing note\n'),
				modify: modifySpy,
			},
			workspace: {
				getActiveViewOfType: vi.fn(() => null),
				getLeavesOfType: vi.fn(() => [{ view: { file: targetFile, editor } }]),
			},
		} as unknown as App;

		const undone = await undoSavedCapture(app, {
			filePath: 'Notes/Target.md',
			outputMode: 'cursor-insert',
			createdNewFile: false,
			insertedBlock: 'Captured block\n',
		});

		expect(undone).toBe(true);
		expect(setValueSpy).toHaveBeenCalledTimes(1);
		expect(editorBuffer).toBe('Existing note\n\n');
		expect(modifySpy).not.toHaveBeenCalled();
	});

	it('updateSavedCaptureNote는 본문 수정 시 기존 파일을 제자리 갱신하고 제목 변경 시 리네임하며, 파일이 없으면 null을 반환한다', async () => {
		const existingFile = new TFile();
		existingFile.path = 'Captures/Original_2.md';
		existingFile.extension = 'md';

		const modifySpy = vi.fn().mockResolvedValue(undefined);
		const renameSpy = vi.fn(async (file: TFile, nextPath: string) => {
			file.path = nextPath;
		});

		const app = {
			vault: {
				getAbstractFileByPath: vi.fn((p: string) => (p === existingFile.path ? existingFile : null)),
				getAllLoadedFiles: () => [existingFile],
				createFolder: vi.fn().mockResolvedValue(undefined),
				modify: modifySpy,
			},
			fileManager: {
				renameFile: renameSpy,
			},
		} as unknown as App;

		// 1) 본문만 수정: 기존 _2 파일명을 유지하고 vault.modify만 호출
		const bodyUpdated = await updateSavedCaptureNote({
			app,
			previousRecord: {
				filePath: 'Captures/Original_2.md',
				outputMode: 'new-note',
				createdNewFile: true,
				savedTitle: 'Original',
			},
			title: 'Original',
			bodyMarkdown: 'Updated body',
			fullMarkdown: '---\ntitle: Original\n---\n\nUpdated body\n',
			targetFolder: 'Captures',
			outputMode: 'new-note',
		});

		expect(bodyUpdated?.filePath).toBe('Captures/Original_2.md');
		expect(modifySpy).toHaveBeenCalledWith(existingFile, '---\ntitle: Original\n---\n\nUpdated body\n');
		expect(renameSpy).not.toHaveBeenCalled();

		// 2) 제목 변경: vault.modify + fileManager.renameFile 수행
		const renamed = await updateSavedCaptureNote({
			app,
			previousRecord: {
				filePath: 'Captures/Original_2.md',
				outputMode: 'new-note',
				createdNewFile: true,
				savedTitle: 'Original',
			},
			title: 'Renamed Title',
			bodyMarkdown: 'Updated body',
			fullMarkdown: '---\ntitle: Renamed Title\n---\n\nUpdated body\n',
			targetFolder: 'Captures',
			outputMode: 'new-note',
		});

		expect(renameSpy).toHaveBeenCalledWith(existingFile, 'Captures/Renamed Title.md');
		expect(renamed?.filePath).toBe('Captures/Renamed Title.md');

		// 3) 대상 파일이 볼트에서 사라진 경우 null 반환 (새 파일 저장 폴백용)
		const missing = await updateSavedCaptureNote({
			app,
			previousRecord: {
				filePath: 'Captures/Deleted.md',
				outputMode: 'new-note',
				createdNewFile: true,
				savedTitle: 'Deleted',
			},
			title: 'Deleted',
			bodyMarkdown: 'Body',
			fullMarkdown: 'Body',
			targetFolder: 'Captures',
			outputMode: 'new-note',
		});
		expect(missing).toBeNull();
	});

	it('updateSavedCaptureNote는 cursor-insert 모드에서 직전 삽입 블록을 제자리 교체한다', async () => {
		const targetFile = new TFile();
		targetFile.path = 'Daily/Today.md';
		targetFile.extension = 'md';
		let stored = 'Intro\n\nFirst draft\n';

		const app = {
			vault: {
				getAbstractFileByPath: vi.fn((p: string) => (p === targetFile.path ? targetFile : null)),
				read: vi.fn(async () => stored),
				modify: vi.fn(async (_f: TFile, next: string) => {
					stored = next;
				}),
			},
			workspace: {
				getActiveViewOfType: vi.fn(() => null),
				getLeavesOfType: vi.fn(() => []),
			},
		} as unknown as App;

		const updated = await updateSavedCaptureNote({
			app,
			previousRecord: {
				filePath: 'Daily/Today.md',
				outputMode: 'cursor-insert',
				createdNewFile: false,
				insertedBlock: '\n\nFirst draft\n',
			},
			title: 'Today',
			bodyMarkdown: 'Edited draft',
			fullMarkdown: 'Edited draft',
			targetFolder: '',
			outputMode: 'cursor-insert',
		});

		expect(updated).toEqual({
			filePath: 'Daily/Today.md',
			outputMode: 'cursor-insert',
			createdNewFile: false,
			insertedBlock: '\n\nEdited draft\n',
		});
		expect(stored).toBe('Intro\n\nEdited draft\n');
	});

	it('buildCaptureFrontmatter는 유료 템플릿(paper/comparison/atomic)별 전용 type·태그를 부여하고 extractLeadingH1Title은 H1 제목을 추출한다', () => {
		const samplePayload = {
			sourceId: 's1',
			type: 'web' as const,
			title: 'Original Web Title',
			sourceRef: 'https://example.com',
			text: 'body',
		};

		const paperFm = buildCaptureFrontmatter('Paper Title', [samplePayload], new Date('2026-12-14T00:00:00Z'), {
			templateId: 'paper',
		});
		expect(paperFm.type).toBe('paper-review');
		expect(paperFm.tags).toEqual(['source-capture', 'paper-review']);

		const cmpFm = buildCaptureFrontmatter('Compare', [samplePayload], new Date('2026-12-14T00:00:00Z'), {
			templateId: 'comparison',
		});
		expect(cmpFm.type).toBe('comparison');
		expect(cmpFm.tags).toEqual(['source-capture', 'comparison']);

		const atomicFm = buildCaptureFrontmatter('Claim Title', [samplePayload], new Date('2026-12-14T00:00:00Z'), {
			templateId: 'atomic',
		});
		expect(atomicFm.type).toBe('atomic-note');
		expect(atomicFm.tags).toEqual(['source-capture', 'evergreen']);

		expect(extractLeadingH1Title('\n# **Evergreen** [[Concept|Idea]]\n\nBody')).toBe('Evergreen Idea');
		expect(extractLeadingH1Title('## Not H1\nBody')).toBeNull();
	});

	it('deriveNoteFilename은 신규 변수({{author}}, {{template}}, {{year}}, {{month}}, {{timestamp}})와 빈 변수 구분자를 정리한다', () => {
		const date = new Date(2026, 11, 14, 9, 7);
		const full = deriveNoteFilename('My Idea', date, {
			pattern: '{{year}}/{{month}} {{timestamp}} - {{author}} - {{template}} - {{title}}',
			author: 'Jane: Doe',
			templateId: 'atomic',
		});
		expect(full).toBe('2026_12 202612140907 - Jane_ Doe - atomic - My Idea');

		const emptyAuthor = deriveNoteFilename('My Idea', date, {
			pattern: '{{date}} - {{author}} - {{title}}',
			author: '',
		});
		expect(emptyAuthor).toBe('2026-12-14 - My Idea');
	});

	it('saveCaptureNote daily-note 모드는 데일리노트 헤딩 아래 삽입·제자리 업데이트·비삭제 Undo를 지원한다', async () => {
		let dailyContent = '# Daily\n\n## 캡처\n- 기존';
		const dailyFile = new TFile();
		dailyFile.path = '2026-12-25.md';
		dailyFile.name = '2026-12-25.md';
		dailyFile.extension = 'md';
		const trashSpy = vi.fn().mockResolvedValue(undefined);
		const app = {
			vault: {
				configDir: '',
				getAbstractFileByPath: vi.fn((p: string) => (p === dailyFile.path ? dailyFile : null)),
				read: vi.fn(async () => dailyContent),
				modify: vi.fn(async (_f: TFile, next: string) => {
					dailyContent = next;
				}),
				create: vi.fn(async (_p: string, initial: string) => {
					dailyContent = initial;
					return dailyFile;
				}),
				createFolder: vi.fn().mockResolvedValue(undefined),
			},
			fileManager: {
				trashFile: trashSpy,
			},
			workspace: {
				getActiveViewOfType: vi.fn(() => null),
				getLeavesOfType: vi.fn(() => []),
			},
		} as unknown as App;

		vi.useFakeTimers();
		vi.setSystemTime(new Date(2026, 11, 25, 14, 0, 0));
		try {
			const saved = await saveCaptureNote({
				app,
				title: '유용한 아티클',
				bodyMarkdown: '- 핵심 요약 1',
				fullMarkdown: '---\ntitle: 유용한 아티클\n---\n- 핵심 요약 1',
				targetFolder: 'Captures',
				outputMode: 'daily-note',
				dailyNoteHeading: '캡처',
			});

			expect(saved.createdNewFile).toBe(false);
			expect(saved.outputMode).toBe('daily-note');
			expect(saved.filePath).toBe('2026-12-25.md');
			expect(dailyContent).not.toContain('title: 유용한 아티클');
			expect(dailyContent).toContain('## 캡처\n- 기존\n### 유용한 아티클\n\n- 핵심 요약 1');

			const updated = await updateSavedCaptureNote({
				app,
				previousRecord: saved,
				title: '유용한 아티클 수정',
				bodyMarkdown: '- 수정된 요약',
				fullMarkdown: '---\ntitle: 유용한 아티클 수정\n---\n- 수정된 요약',
				targetFolder: 'Captures',
				outputMode: 'daily-note',
			});
			expect(updated).not.toBeNull();
			expect(dailyContent).toContain('### 유용한 아티클 수정\n\n- 수정된 요약');
			expect(dailyContent).not.toContain('- 핵심 요약 1');

			const undone = await undoSavedCapture(app, updated!);
			expect(undone).toBe(true);
			expect(trashSpy).not.toHaveBeenCalled();
			expect(dailyContent).toContain('- 기존');
			expect(dailyContent).not.toContain('### 유용한 아티클 수정');
		} finally {
			vi.useRealTimers();
		}
	});
});

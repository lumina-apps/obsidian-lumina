import { describe, it, expect, vi } from 'vitest';
import { insertLinkToActiveEditor, insertLinksAsListToActiveEditor } from './editorUtils';
import { TFile, type App } from 'obsidian';

describe('editorUtils - insertLinkToActiveEditor', () => {
	it('activeEditor가 있으면 generateMarkdownLink 결과를 커서 위치에 삽입한다', () => {
		const targetFile = new TFile();
		const mockEditor = {
			getCursor: vi.fn().mockReturnValue({ line: 1, ch: 0 }),
			replaceRange: vi.fn(),
		};
		const mockApp = {
			workspace: {
				activeEditor: { editor: mockEditor },
				getLeavesOfType: vi.fn().mockReturnValue([]),
			},
			vault: {
				getAbstractFileByPath: vi.fn().mockReturnValue(targetFile),
			},
			fileManager: {
				generateMarkdownLink: vi.fn().mockReturnValue('[[Notes/Target Note]]'),
			},
		} as unknown as App;

		const result = insertLinkToActiveEditor(mockApp, 'Notes/Target Note.md', 'Notes/Source.md');
		expect(result).toBe(true);
		expect(mockApp.fileManager.generateMarkdownLink).toHaveBeenCalledWith(targetFile, 'Notes/Source.md');
		expect(mockEditor.replaceRange).toHaveBeenCalledWith('[[Notes/Target Note]]', { line: 1, ch: 0 });
	});

	it('에디터가 없으면 false를 반환한다', () => {
		const mockApp = {
			workspace: {
				activeEditor: null,
				getLeavesOfType: vi.fn().mockReturnValue([]),
			},
			vault: {
				getAbstractFileByPath: vi.fn().mockReturnValue(null),
			},
		} as unknown as App;

		const result = insertLinkToActiveEditor(mockApp, 'Notes/Target.md');
		expect(result).toBe(false);
	});
});

describe('editorUtils - insertLinksAsListToActiveEditor', () => {
	function makeEditor(initialText: string, cursor = { line: 0, ch: 0 }) {
		const lines = initialText.split('\n');
		return {
			getCursor: vi.fn().mockReturnValue(cursor),
			getValue: vi.fn().mockReturnValue(initialText),
			getLine: vi.fn((idx: number) => lines[idx] ?? ''),
			replaceRange: vi.fn(),
		};
	}

	it('불릿 및 체크리스트 형식으로 링크 목록을 단일 replaceRange로 삽입한다', () => {
		const editor = makeEditor('Body heading\n', { line: 1, ch: 0 });
		const mockApp = {
			workspace: { activeEditor: { editor }, getLeavesOfType: vi.fn().mockReturnValue([]) },
			vault: { getAbstractFileByPath: vi.fn().mockReturnValue(null) },
			metadataCache: { resolvedLinks: {} },
		} as unknown as App;

		const bulletRes = insertLinksAsListToActiveEditor(mockApp, ['A.md', 'Folder/B.md'], 'MOC.md');
		expect(bulletRes).toEqual({ insertedCount: 2, skippedCount: 0 });
		expect(editor.replaceRange).toHaveBeenCalledWith('- [[A]]\n- [[B]]\n', { line: 1, ch: 0 });

		editor.replaceRange.mockClear();
		const checkRes = insertLinksAsListToActiveEditor(
			mockApp,
			['A.md', 'B.md'],
			'MOC.md',
			{ asChecklist: true },
		);
		expect(checkRes).toEqual({ insertedCount: 2, skippedCount: 0 });
		expect(editor.replaceRange).toHaveBeenCalledWith('- [ ] [[A]]\n- [ ] [[B]]\n', { line: 1, ch: 0 });
	});

	it('resolvedLinks 및 본문에 이미 연결된 노트는 중복 삽입하지 않고 건너뛴다', () => {
		const editor = makeEditor('See [[ExistingInBody]] here.\n', { line: 1, ch: 0 });
		const mockApp = {
			workspace: { activeEditor: { editor }, getLeavesOfType: vi.fn().mockReturnValue([]) },
			vault: { getAbstractFileByPath: vi.fn().mockReturnValue(null) },
			metadataCache: {
				resolvedLinks: {
					'MOC.md': { 'Notes/Resolved.md': 1 },
				},
			},
		} as unknown as App;

		const res = insertLinksAsListToActiveEditor(
			mockApp,
			['Notes/Resolved.md', 'Notes/ExistingInBody.md', 'Notes/NewNote.md'],
			'MOC.md',
		);
		expect(res).toEqual({ insertedCount: 1, skippedCount: 2 });
		expect(editor.replaceRange).toHaveBeenCalledWith('- [[NewNote]]\n', { line: 1, ch: 0 });
	});

	it('커서가 YAML 프론트매터 내부에 있으면 닫는 구분선 뒤로 안전하게 삽입한다', () => {
		const doc = '---\ntags:\n  - moc\n---\nIntro text';
		const editor = makeEditor(doc, { line: 1, ch: 2 });
		const mockApp = {
			workspace: { activeEditor: { editor }, getLeavesOfType: vi.fn().mockReturnValue([]) },
			vault: { getAbstractFileByPath: vi.fn().mockReturnValue(null) },
			metadataCache: { resolvedLinks: {} },
		} as unknown as App;

		const res = insertLinksAsListToActiveEditor(mockApp, ['Alpha.md'], 'AI MOC.md');
		expect(res).toEqual({ insertedCount: 1, skippedCount: 0 });
		expect(editor.replaceRange).toHaveBeenCalledWith('\n- [[Alpha]]\n\n', { line: 4, ch: 0 });
	});

	it('에디터가 없으면 null을 반환한다', () => {
		const mockApp = {
			workspace: { activeEditor: null, getLeavesOfType: vi.fn().mockReturnValue([]) },
			vault: { getAbstractFileByPath: vi.fn().mockReturnValue(null) },
			metadataCache: { resolvedLinks: {} },
		} as unknown as App;

		expect(insertLinksAsListToActiveEditor(mockApp, ['A.md'])).toBeNull();
	});
});

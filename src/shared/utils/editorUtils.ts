import { App, Editor, MarkdownView, TFile, normalizePath } from 'obsidian';
import { extractFileName } from './fileUtils';

export interface InsertLinksListResult {
	/** 새로 삽입된 링크 수 */
	insertedCount: number;
	/** 이미 연결되어 건너뛴 링크 수 */
	skippedCount: number;
}

/** 활성 또는 지정 경로의 마크다운 에디터를 탐색합니다. */
function resolveTargetEditor(app: App, sourcePath?: string): Editor | null {
	let editor = app.workspace.activeEditor?.editor;

	if (!editor && sourcePath) {
		const matchingLeaf = app.workspace.getLeavesOfType('markdown').find(leaf => {
			const view = leaf.view as MarkdownView;
			return view.file?.path === sourcePath && !!view.editor;
		});
		if (matchingLeaf) {
			editor = (matchingLeaf.view as MarkdownView).editor;
		}
	}

	if (!editor) {
		const mdView = app.workspace.getLeavesOfType('markdown')
			.map((leaf) => leaf.view as MarkdownView)
			.find((view) => view.editor);
		if (mdView) editor = mdView.editor;
	}

	return editor ?? null;
}

/** 볼트 링크 설정을 존중해 대상 파일의 마크다운/위키링크 문자열을 생성합니다. */
function formatVaultLink(app: App, path: string, sourcePath?: string): string {
	const targetFile = app.vault.getAbstractFileByPath(path);
	if (targetFile instanceof TFile && app.fileManager?.generateMarkdownLink) {
		return app.fileManager.generateMarkdownLink(targetFile, sourcePath ?? '');
	}
	const fileName = extractFileName(path);
	return `[[${fileName}]]`;
}

/** YAML 프론트매터가 존재할 경우 닫는 `---` 라인 번호(0-indexed)를 반환합니다. */
function findFrontmatterEndLine(editor: Editor): number {
	if (typeof editor.getValue !== 'function') return -1;
	const raw = editor.getValue();
	if (!raw) return -1;
	const lines = raw.split(/\r?\n/);
	if (lines[0]?.trim() !== '---') return -1;
	for (let i = 1; i < lines.length; i++) {
		const trimmed = lines[i].trim();
		if (trimmed === '---' || trimmed === '...') {
			return i;
		}
	}
	return -1;
}

/**
 * 활성 에디터의 커서 위치에 마크다운 파일 링크를 삽입합니다.
 * @param app Obsidian App 인스턴스
 * @param path 대상 파일의 경로
 * @param sourcePath 현재 편집 중인 파일의 경로 (선택적)
 * @returns 성공 여부 (에디터를 찾은 경우 true)
 */
export function insertLinkToActiveEditor(app: App, path: string, sourcePath?: string): boolean {
	const editor = resolveTargetEditor(app, sourcePath);
	if (!editor) return false;

	const linkText = formatVaultLink(app, path, sourcePath);
	const cursor = editor.getCursor();
	editor.replaceRange(linkText, cursor);
	return true;
}

/**
 * 활성 에디터에 여러 노트 링크를 불릿 또는 체크리스트 목록으로 단일 트랜잭션 삽입합니다.
 * 이미 연결된 링크는 중복 제외하며, 커서가 YAML 프론트매터 내부에 있으면 자동으로 본문 시작 위치로 이동합니다.
 * @returns 삽입/스킵 결과 객체 (에디터가 없으면 null)
 */
export function insertLinksAsListToActiveEditor(
	app: App,
	paths: readonly string[],
	sourcePath?: string,
	options?: { asChecklist?: boolean },
): InsertLinksListResult | null {
	const editor = resolveTargetEditor(app, sourcePath);
	if (!editor) return null;

	const existingLinkedPaths = new Set<string>();
	if (sourcePath) {
		const resolvedMap = app.metadataCache?.resolvedLinks?.[normalizePath(sourcePath)];
		if (resolvedMap && typeof resolvedMap === 'object') {
			for (const [targetPath, count] of Object.entries(resolvedMap)) {
				if (typeof count === 'number' && count > 0) {
					existingLinkedPaths.add(normalizePath(targetPath));
				}
			}
		}
	}

	const editorText = typeof editor.getValue === 'function' ? editor.getValue() : '';
	const editorTextLower = editorText.toLowerCase();
	const prefix = options?.asChecklist ? '- [ ] ' : '- ';
	const seenPaths = new Set<string>();
	const linesToInsert: string[] = [];
	let skippedCount = 0;

	for (const rawPath of paths) {
		const normalized = normalizePath(rawPath);
		if (!normalized || seenPaths.has(normalized)) continue;
		seenPaths.add(normalized);

		const linkText = formatVaultLink(app, rawPath, sourcePath);
		const fileNameLower = extractFileName(rawPath).toLowerCase();
		const isAlreadyLinked =
			existingLinkedPaths.has(normalized) ||
			(editorTextLower.length > 0 &&
				(editorTextLower.includes(linkText.toLowerCase()) ||
					editorTextLower.includes(`[[${fileNameLower}]]`) ||
					editorTextLower.includes(`[[${fileNameLower}|`) ||
					editorTextLower.includes(`[[${fileNameLower}#`)));

		if (isAlreadyLinked) {
			skippedCount++;
			continue;
		}
		linesToInsert.push(`${prefix}${linkText}`);
	}

	if (linesToInsert.length === 0) {
		return { insertedCount: 0, skippedCount };
	}

	const cursor = editor.getCursor();
	const fmEndLine = findFrontmatterEndLine(editor);
	const listBlock = linesToInsert.join('\n');

	let insertPos = { line: cursor.line, ch: cursor.ch };
	let textToInsert: string;

	if (fmEndLine >= 0 && cursor.line <= fmEndLine) {
		const fmLineText = typeof editor.getLine === 'function' ? editor.getLine(fmEndLine) : '---';
		const rawLines = typeof editor.getValue === 'function' ? editor.getValue().split(/\r?\n/) : [];
		const nextLine = rawLines[fmEndLine + 1];
		if (nextLine !== undefined) {
			insertPos = { line: fmEndLine + 1, ch: 0 };
			textToInsert = nextLine.trim().length > 0 ? `\n${listBlock}\n\n` : `\n${listBlock}\n`;
		} else {
			insertPos = { line: fmEndLine, ch: fmLineText.length };
			textToInsert = `\n\n${listBlock}\n`;
		}
	} else {
		const currentLine = typeof editor.getLine === 'function' ? editor.getLine(cursor.line) : '';
		const needsLeadingNewline = cursor.ch > 0 || currentLine.trim().length > 0;
		const leading = needsLeadingNewline ? '\n' : '';
		textToInsert = `${leading}${listBlock}\n`;
	}

	editor.replaceRange(textToInsert, insertPos);
	return { insertedCount: linesToInsert.length, skippedCount };
}

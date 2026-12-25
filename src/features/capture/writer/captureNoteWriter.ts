/**
 * captureNoteWriter.ts
 *
 * 생성된 Source-to-Note 초안을 YAML 프론트매터와 함께 볼트에 안전하게 저장하고,
 * 저장 직후 단일 파일 기준 Undo(휴지통 이동 또는 CRLF 보존 커서 구간 제거)를 제공합니다.
 */

import { Editor, MarkdownView, TFile, normalizePath, stringifyYaml, type App } from 'obsidian';
import { insertIntoDailyNote } from '../../../core/vault/dailyNoteService';
import type {
	CaptureOutputMode,
	CaptureSavedRecord,
	CaptureSourceType,
	CaptureTemplateId,
	ExtractedSourcePayload,
} from '../../../shared/types/capture.types';
import {
	ensureFolderExists,
	hasVaultPathCollision,
	sanitizeFilePath,
	sanitizeFilename,
} from '../../../shared/utils/fileUtils';
import { resolveSafeLeafTarget } from '../../../shared/utils/workspaceNavUtils';

/**
 * 노트의 기존 줄바꿈 형식(CRLF/LF)을 보존하면서 대상 블록의 문자열 범위(start, end)를 찾습니다.
 */
function findBlockRangePreservingEol(
	content: string,
	targetBlock: string,
): { start: number; end: number } | null {
	if (!targetBlock) {
		return null;
	}
	const directIdx = content.indexOf(targetBlock);
	if (directIdx >= 0) {
		return { start: directIdx, end: directIdx + targetBlock.length };
	}
	const eol = content.includes('\r\n') ? '\r\n' : '\n';
	const targetInFileEol = targetBlock.replace(/\r?\n/g, eol);
	const normalizedIdx = content.indexOf(targetInFileEol);
	if (normalizedIdx < 0) {
		return null;
	}
	return { start: normalizedIdx, end: normalizedIdx + targetInFileEol.length };
}

/**
 * 노트의 기존 줄바꿈 형식(CRLF/LF)을 보존하면서 마크다운 블록을 안전하게 치환합니다.
 */
function replaceBlockPreservingEol(
	content: string,
	targetBlock: string,
	replacement: string,
): { updated: string; replaced: boolean } {
	const range = findBlockRangePreservingEol(content, targetBlock);
	if (!range) {
		return { updated: content, replaced: false };
	}
	const eol = content.includes('\r\n') ? '\r\n' : '\n';
	const replacementInFileEol = replacement.replace(/\r?\n/g, eol);
	return {
		updated: `${content.slice(0, range.start)}${replacementInFileEol}${content.slice(range.end)}`,
		replaced: true,
	};
}

/**
 * 대상 마크다운 파일이 열린 편집기(`MarkdownView`)를 찾아 `Editor` 인스턴스를 반환합니다.
 */
function findOpenEditorForFile(app: App, target: TFile): Editor | null {
	const activeView = app.workspace?.getActiveViewOfType?.(MarkdownView);
	if (activeView?.file?.path === target.path && activeView.editor) {
		return activeView.editor;
	}
	const leaves = app.workspace?.getLeavesOfType?.('markdown') ?? [];
	for (const leaf of leaves) {
		const view = leaf?.view as MarkdownView | undefined;
		if (view?.file?.path === target.path && view.editor) {
			return view.editor;
		}
	}
	return null;
}

/**
 * 마크다운 본문의 첫 번째 H1(`# 제목`) 헤딩에서 정제된 노트 제목을 추출합니다 (`atomic` 템플릿 주장형 제목 승격용).
 */
export function extractLeadingH1Title(bodyMarkdown: string): string | null {
	const lines = bodyMarkdown.replace(/\r\n/g, '\n').split('\n');
	for (const line of lines) {
		const trimmed = line.trim();
		if (!trimmed) continue;
		const match = trimmed.match(/^#\s+(.+)$/);
		if (!match) {
			return null;
		}
		const cleaned = match[1]
			.replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_m, target: string, alias?: string) => alias || target)
			.replace(/[*_`]+/g, '')
			.replace(/\s+#+\s*$/, '')
			.trim();
		if (cleaned.length < 2 || cleaned.length > 140) {
			return null;
		}
		return cleaned;
	}
	return null;
}

/**
 * 추출된 소스 정보로부터 초기 프론트매터 속성 맵을 생성합니다.
 */
export function buildCaptureFrontmatter(
	title: string,
	sources: readonly ExtractedSourcePayload[],
	now: Date = new Date(),
	options?: { templateId?: CaptureTemplateId },
): Record<string, unknown> {
	const yyyy = now.getFullYear();
	const mm = String(now.getMonth() + 1).padStart(2, '0');
	const dd = String(now.getDate()).padStart(2, '0');
	const created = `${yyyy}-${mm}-${dd}`;

	const first = sources[0];
	const frontmatter: Record<string, unknown> = {
		title,
		created,
		source_type: sources.length > 1 ? 'multi-source' : (first?.type ?? 'web'),
		source: sources.length > 1 ? sources.map((s) => s.sourceRef) : (first?.sourceRef ?? ''),
	};

	if (first?.author && sources.length === 1) {
		frontmatter.author = first.author;
	}
	if (typeof first?.durationSec === 'number' && first.durationSec > 0 && sources.length === 1) {
		frontmatter.duration_sec = first.durationSec;
	}
	if (typeof first?.numPages === 'number' && first.numPages > 0 && sources.length === 1) {
		frontmatter.pages = first.numPages;
	}

	const tags = ['source-capture'];
	if (options?.templateId === 'paper') {
		frontmatter.type = 'paper-review';
		tags.push('paper-review');
	} else if (options?.templateId === 'comparison') {
		frontmatter.type = 'comparison';
		tags.push('comparison');
	} else if (options?.templateId === 'atomic') {
		frontmatter.type = 'atomic-note';
		tags.push('evergreen');
	}
	frontmatter.tags = tags;

	return frontmatter;
}

/**
 * 프론트매터 객체에 실제 직렬화할 속성이 하나 이상 있는지 확인합니다.
 */
function hasFrontmatterEntries(frontmatter: Record<string, unknown>): boolean {
	return Object.values(frontmatter).some((v) => v !== undefined);
}

/**
 * 프론트매터 객체와 마크다운 본문을 합쳐 최종 노트 문자열을 생성합니다.
 */
export function assembleCaptureMarkdown(
	frontmatter: Record<string, unknown>,
	bodyMarkdown: string,
): string {
	const cleanBody = bodyMarkdown.trim();
	if (!hasFrontmatterEntries(frontmatter)) {
		return cleanBody ? `${cleanBody}\n` : '';
	}
	const yaml = stringifyYaml(frontmatter).trimEnd();
	if (!yaml || yaml === '{}') {
		return cleanBody ? `${cleanBody}\n` : '';
	}
	return `---\n${yaml}\n---\n\n${cleanBody}\n`;
}

/**
 * 초안에서 파일명으로 사용할 안전한 노트 제목을 결정합니다.
 * 파일명 패턴(`{{date}}`, `{{title}}`, `{{type}}`, `{{author}}`, `{{template}}`, `{{year}}`, `{{month}}`, `{{timestamp}}`)이 지정된 경우 치환 후 정제합니다.
 */
export function deriveNoteFilename(
	title: string,
	now: Date = new Date(),
	options?: {
		pattern?: string;
		sourceType?: CaptureSourceType | 'multi-source';
		author?: string;
		templateId?: CaptureTemplateId;
	},
): string {
	const yyyy = String(now.getFullYear());
	const mm = String(now.getMonth() + 1).padStart(2, '0');
	const dd = String(now.getDate()).padStart(2, '0');
	const hh = String(now.getHours()).padStart(2, '0');
	const min = String(now.getMinutes()).padStart(2, '0');
	const ss = String(now.getSeconds()).padStart(2, '0');
	const dateStr = `${yyyy}-${mm}-${dd}`;
	const timestampStr = `${yyyy}${mm}${dd}${hh}${min}`;

	const safeTitle = sanitizeFilename(title.trim());
	const baseTitle =
		safeTitle && safeTitle !== '.' && safeTitle !== '..'
			? safeTitle
			: `Captured Note ${dateStr}_${hh}${min}${ss}`;

	const pattern = options?.pattern?.trim();
	if (pattern) {
		const sourceTypeStr = options?.sourceType ?? 'web';
		const safeAuthor = options?.author ? sanitizeFilename(options.author.trim()) : '';
		const templateStr = options?.templateId ?? '';
		const replaced = pattern
			.replace(/\{\{\s*date\s*\}\}/gi, () => dateStr)
			.replace(/\{\{\s*year\s*\}\}/gi, () => yyyy)
			.replace(/\{\{\s*month\s*\}\}/gi, () => mm)
			.replace(/\{\{\s*timestamp\s*\}\}/gi, () => timestampStr)
			.replace(/\{\{\s*title\s*\}\}/gi, () => baseTitle)
			.replace(/\{\{\s*type\s*\}\}/gi, () => sourceTypeStr)
			.replace(/\{\{\s*author\s*\}\}/gi, () => safeAuthor)
			.replace(/\{\{\s*template\s*\}\}/gi, () => templateStr);
		// 빈 변수 치환으로 생긴 연속 구분자(` -  - `)와 공백을 동반한 앞뒤 고아 구분자 정리
		const collapsed = replaced
			.replace(/\s+-\s+-\s+/g, ' - ')
			.replace(/^\s*-\s+|\s+-\s*$/g, '')
			.replace(/\s{2,}/g, ' ')
			.trim();
		const cleanedPattern = sanitizeFilename(collapsed);
		if (cleanedPattern && cleanedPattern !== '.' && cleanedPattern !== '..') {
			return cleanedPattern.slice(0, 120).trim();
		}
	}

	return baseTitle.slice(0, 120).trim();
}

/**
 * 대상 폴더와 기본 파일명을 기준으로 볼트 내 경로 충돌이 없는 고유 마크다운 경로를 결정합니다.
 */
function resolveUniqueMarkdownPath(
	app: App,
	safeFolder: string,
	baseName: string,
	excludePath?: string,
): string {
	const normalizedExclude = excludePath ? normalizePath(excludePath).toLowerCase() : null;
	const isSameAsExcluded = (candidate: string): boolean =>
		normalizedExclude !== null && normalizePath(candidate).toLowerCase() === normalizedExclude;

	let targetPath = normalizePath(safeFolder ? `${safeFolder}/${baseName}.md` : `${baseName}.md`);
	if (isSameAsExcluded(targetPath)) {
		return targetPath;
	}

	let counter = 2;
	while (hasVaultPathCollision(app, targetPath)) {
		if (counter <= 1000) {
			const nextCandidate = normalizePath(
				safeFolder ? `${safeFolder}/${baseName}_${counter}.md` : `${baseName}_${counter}.md`,
			);
			targetPath = nextCandidate;
			if (isSameAsExcluded(targetPath)) {
				return targetPath;
			}
			counter++;
		} else {
			const fallbackSuffix = `${Date.now().toString().slice(-6)}${Math.floor(Math.random() * 1000)}`;
			targetPath = normalizePath(
				safeFolder ? `${safeFolder}/${baseName}_${fallbackSuffix}.md` : `${baseName}_${fallbackSuffix}.md`,
			);
			break;
		}
	}

	return targetPath;
}

/**
 * 생성된 노트를 볼트에 저장하거나 활성 에디터 커서 위치에 삽입합니다.
 */
export async function saveCaptureNote(params: {
	app: App;
	title: string;
	bodyMarkdown: string;
	fullMarkdown: string;
	targetFolder: string;
	outputMode: CaptureOutputMode;
	filenamePattern?: string;
	sourceType?: CaptureSourceType | 'multi-source';
	author?: string;
	templateId?: CaptureTemplateId;
	activeEditor?: Editor | null;
	activeFile?: TFile | null;
	dailyNoteHeading?: string;
}): Promise<CaptureSavedRecord> {
	const {
		app,
		title,
		bodyMarkdown,
		fullMarkdown,
		targetFolder,
		outputMode,
		filenamePattern,
		sourceType,
		author,
		templateId,
		activeEditor,
		activeFile,
		dailyNoteHeading,
	} = params;

	// 0. 오늘 데일리노트에 추가 모드 (프론트매터 제외, 제목+본문 삽입, Undo 시 파일 삭제 방지 위해 createdNewFile=false)
	if (outputMode === 'daily-note') {
		const trimmedTitle = title.trim();
		const entryContent = trimmedTitle
			? `### ${trimmedTitle}\n\n${bodyMarkdown.trim()}`
			: bodyMarkdown.trim();
		const res = await insertIntoDailyNote(app, {
			content: entryContent,
			heading: dailyNoteHeading,
			position: 'end',
			createIfMissing: true,
		});
		return {
			filePath: res.path,
			outputMode: 'daily-note',
			createdNewFile: false,
			insertedBlock: res.insertedBlock,
		};
	}

	// 1. 커서 삽입 모드 (마크다운 파일만 허용 — PDF 등 바이너리 파일 손상 방지)
	const isMarkdownActiveFile = Boolean(activeFile && activeFile.extension?.toLowerCase() === 'md');
	if (outputMode === 'cursor-insert' && activeEditor && isMarkdownActiveFile && activeFile) {
		const cursor = activeEditor.getCursor();
		const prefix = cursor.ch > 0 ? '\n\n' : '';
		const block = `${prefix}${bodyMarkdown.trim()}\n`;
		activeEditor.replaceRange(block, cursor);
		return {
			filePath: activeFile.path,
			outputMode: 'cursor-insert',
			createdNewFile: false,
			insertedBlock: block,
		};
	}

	if (outputMode === 'cursor-insert' && isMarkdownActiveFile && activeFile) {
		const existing = await app.vault.read(activeFile);
		const eol = existing.includes('\r\n') ? '\r\n' : '\n';
		const separator = existing.trim() ? `${eol}${eol}` : '';
		const block = `${separator}${bodyMarkdown.trim().replace(/\r?\n/g, eol)}${eol}`;
		await app.vault.modify(activeFile, `${existing}${block}`);
		return {
			filePath: activeFile.path,
			outputMode: 'cursor-insert',
			createdNewFile: false,
			insertedBlock: block,
		};
	}

	// 2. 새 노트 생성 (new-note / save-only)
	const safeFolder = sanitizeFilePath(targetFolder || '', false);
	const baseName = deriveNoteFilename(title, new Date(), {
		pattern: filenamePattern,
		sourceType,
		author,
		templateId,
	});
	const targetPath = resolveUniqueMarkdownPath(app, safeFolder, baseName);

	await ensureFolderExists(app, targetPath);
	const createdFile = await app.vault.create(targetPath, fullMarkdown);

	if (outputMode === 'new-note') {
		const targetLeaf = resolveSafeLeafTarget(app.workspace, false);
		const leaf = app.workspace.getLeaf(targetLeaf);
		await leaf?.openFile?.(createdFile);
	}

	return {
		filePath: createdFile.path,
		outputMode: outputMode === 'save-only' ? 'save-only' : 'new-note',
		createdNewFile: true,
	};
}

/**
 * 같은 세션에서 이미 저장한 노트를 수정 후 재저장할 때 중복 파일(`_2.md`)을 만들지 않고 기존 파일을 제자리 갱신합니다.
 * 기존 파일이나 삽입 블록이 사라져 갱신할 수 없는 경우 `null`을 반환해 새 저장으로 폴백합니다.
 */
export async function updateSavedCaptureNote(params: {
	app: App;
	previousRecord: CaptureSavedRecord;
	title: string;
	bodyMarkdown: string;
	fullMarkdown: string;
	targetFolder: string;
	outputMode: CaptureOutputMode;
	filenamePattern?: string;
	sourceType?: CaptureSourceType | 'multi-source';
	author?: string;
	templateId?: CaptureTemplateId;
}): Promise<CaptureSavedRecord | null> {
	const {
		app,
		previousRecord,
		title,
		bodyMarkdown,
		fullMarkdown,
		targetFolder,
		outputMode,
		filenamePattern,
		sourceType,
		author,
		templateId,
	} = params;

	// 1. 이 세션에서 새로 만든 파일 갱신 (제목·폴더 변경 시 리네임 포함)
	if (previousRecord.createdNewFile && outputMode !== 'cursor-insert' && outputMode !== 'daily-note') {
		const existingFile = app.vault.getAbstractFileByPath(previousRecord.filePath);
		if (!(existingFile instanceof TFile)) {
			return null;
		}

		await app.vault.modify(existingFile, fullMarkdown);

		const safeFolder = sanitizeFilePath(targetFolder || '', false);
		const existingFolder = existingFile.path.includes('/')
			? existingFile.path.slice(0, existingFile.path.lastIndexOf('/'))
			: '';
		const titleChanged =
			previousRecord.savedTitle !== undefined && title !== previousRecord.savedTitle;
		const folderChanged = existingFolder !== safeFolder;

		let finalPath = existingFile.path;
		if (titleChanged || folderChanged) {
			const baseName = deriveNoteFilename(title, new Date(), {
				pattern: filenamePattern,
				sourceType,
				author,
				templateId,
			});
			const targetPath = resolveUniqueMarkdownPath(
				app,
				safeFolder,
				baseName,
				existingFile.path,
			);
			if (targetPath !== existingFile.path) {
				await ensureFolderExists(app, targetPath);
				if (typeof app.fileManager?.renameFile === 'function') {
					await app.fileManager.renameFile(existingFile, targetPath);
				} else if (typeof app.vault?.rename === 'function') {
					await app.vault.rename(existingFile, targetPath);
				}
				finalPath = existingFile.path && existingFile.path === targetPath ? existingFile.path : targetPath;
			}
		}

		return {
			filePath: finalPath,
			outputMode: outputMode === 'save-only' ? 'save-only' : 'new-note',
			createdNewFile: true,
		};
	}

	// 2. 커서 삽입 또는 데일리노트 추가 모드로 삽입했던 블록 제자리 교체
	if (
		!previousRecord.createdNewFile &&
		((previousRecord.outputMode === 'cursor-insert' && outputMode === 'cursor-insert') ||
			(previousRecord.outputMode === 'daily-note' && outputMode === 'daily-note')) &&
		previousRecord.insertedBlock
	) {
		const target = app.vault.getAbstractFileByPath(previousRecord.filePath);
		if (!(target instanceof TFile)) {
			return null;
		}

		const isDailyMode = outputMode === 'daily-note';
		const rawBody = isDailyMode && title.trim()
			? `### ${title.trim()}\n\n${bodyMarkdown.trim()}`
			: bodyMarkdown.trim();
		const leadingBreaks = previousRecord.insertedBlock.match(/^(\r?\n)+/)?.[0]?.replace(/\r\n/g, '\n') ?? '';
		const trailingBreak = previousRecord.insertedBlock.match(/(\r?\n)+$/)?.[0]?.replace(/\r\n/g, '\n') ?? (isDailyMode ? '' : '\n');
		const nextBlock = `${leadingBreaks}${rawBody}${trailingBreak}`;

		const openEditor = !isDailyMode ? findOpenEditorForFile(app, target) : null;
		if (openEditor && typeof openEditor.getValue === 'function') {
			const editorContent = openEditor.getValue();
			const range = findBlockRangePreservingEol(editorContent, previousRecord.insertedBlock);
			if (!range) {
				return null;
			}
			const eol = editorContent.includes('\r\n') ? '\r\n' : '\n';
			const replacementInEditorEol = nextBlock.replace(/\r?\n/g, eol);
			if (
				typeof openEditor.offsetToPos === 'function' &&
				typeof openEditor.replaceRange === 'function'
			) {
				openEditor.replaceRange(
					replacementInEditorEol,
					openEditor.offsetToPos(range.start),
					openEditor.offsetToPos(range.end),
				);
				return {
					filePath: target.path,
					outputMode,
					createdNewFile: false,
					insertedBlock: nextBlock,
				};
			}
			if (typeof openEditor.setValue === 'function') {
				openEditor.setValue(
					`${editorContent.slice(0, range.start)}${replacementInEditorEol}${editorContent.slice(range.end)}`,
				);
				return {
					filePath: target.path,
					outputMode,
					createdNewFile: false,
					insertedBlock: nextBlock,
				};
			}
		}

		const content = await app.vault.read(target);
		const res = replaceBlockPreservingEol(content, previousRecord.insertedBlock, nextBlock);
		if (!res.replaced) {
			return null;
		}
		await app.vault.modify(target, res.updated);
		return {
			filePath: target.path,
			outputMode,
			createdNewFile: false,
			insertedBlock: nextBlock,
		};
	}

	return null;
}

/**
 * 직전 저장된 캡처 노트를 안전하게 되돌립니다 (새 파일은 휴지통 이동, 삽입 본문은 CRLF 보존 제거).
 */
export async function undoSavedCapture(
	app: App,
	record: CaptureSavedRecord,
): Promise<boolean> {
	if (record.batchRecords && record.batchRecords.length > 0) {
		let anyUndone = false;
		for (const sub of record.batchRecords) {
			const res = await undoSavedCapture(app, { ...sub, batchRecords: undefined });
			if (res) anyUndone = true;
		}
		return anyUndone;
	}

	const target = app.vault.getAbstractFileByPath(record.filePath);
	if (!(target instanceof TFile)) {
		return false;
	}

	if (record.createdNewFile) {
		await app.fileManager.trashFile(target);
		return true;
	}

	if (record.insertedBlock) {
		const openEditor = findOpenEditorForFile(app, target);
		if (openEditor && typeof openEditor.getValue === 'function') {
			const editorContent = openEditor.getValue();
			const range = findBlockRangePreservingEol(editorContent, record.insertedBlock);
			if (!range) {
				// 열린 에디터 버퍼에 블록이 이미 없다면 디스크 덮어쓰기 경합을 막기 위해 중단
				return false;
			}
			if (
				typeof openEditor.offsetToPos === 'function' &&
				typeof openEditor.replaceRange === 'function'
			) {
				openEditor.replaceRange(
					'',
					openEditor.offsetToPos(range.start),
					openEditor.offsetToPos(range.end),
				);
				return true;
			}
			if (typeof openEditor.setValue === 'function') {
				openEditor.setValue(
					`${editorContent.slice(0, range.start)}${editorContent.slice(range.end)}`,
				);
				return true;
			}
		}

		const content = await app.vault.read(target);
		const res = replaceBlockPreservingEol(content, record.insertedBlock, '');
		if (res.replaced) {
			await app.vault.modify(target, res.updated);
			return true;
		}
	}

	return false;
}

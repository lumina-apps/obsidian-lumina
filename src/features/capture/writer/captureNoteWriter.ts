/**
 * captureNoteWriter.ts
 *
 * 생성된 Source-to-Note 초안을 YAML 프론트매터와 함께 볼트에 안전하게 저장하고,
 * 저장 직후 단일 파일 기준 Undo(휴지통 이동 또는 CRLF 보존 커서 구간 제거)를 제공합니다.
 */

import { Editor, TFile, normalizePath, stringifyYaml, type App } from 'obsidian';
import type {
	CaptureOutputMode,
	CaptureSavedRecord,
	CaptureSourceType,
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
 * 노트의 기존 줄바꿈 형식(CRLF/LF)을 보존하면서 마크다운 블록을 안전하게 치환합니다.
 */
function replaceBlockPreservingEol(
	content: string,
	targetBlock: string,
	replacement: string,
): { updated: string; replaced: boolean } {
	if (!targetBlock) {
		return { updated: content, replaced: false };
	}
	if (content.includes(targetBlock)) {
		return { updated: content.replace(targetBlock, replacement), replaced: true };
	}
	const eol = content.includes('\r\n') ? '\r\n' : '\n';
	const targetInFileEol = targetBlock.replace(/\r?\n/g, eol);
	if (!content.includes(targetInFileEol)) {
		return { updated: content, replaced: false };
	}
	const replacementInFileEol = replacement.replace(/\r?\n/g, eol);
	return {
		updated: content.replace(targetInFileEol, replacementInFileEol),
		replaced: true,
	};
}

/**
 * 추출된 소스 정보로부터 초기 프론트매터 속성 맵을 생성합니다.
 */
export function buildCaptureFrontmatter(
	title: string,
	sources: readonly ExtractedSourcePayload[],
	now: Date = new Date(),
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
	frontmatter.tags = ['source-capture'];

	return frontmatter;
}

/**
 * 프론트매터 객체와 마크다운 본문을 합쳐 최종 노트 문자열을 생성합니다.
 */
export function assembleCaptureMarkdown(
	frontmatter: Record<string, unknown>,
	bodyMarkdown: string,
): string {
	const yaml = stringifyYaml(frontmatter).trimEnd();
	const cleanBody = bodyMarkdown.trim();
	if (!yaml) {
		return cleanBody ? `${cleanBody}\n` : '';
	}
	return `---\n${yaml}\n---\n\n${cleanBody}\n`;
}

/**
 * 초안에서 파일명으로 사용할 안전한 노트 제목을 결정합니다.
 * Pro 파일명 패턴(`{{date}} - {{title}}`, `{{type}}`)이 지정된 경우 치환 후 정제합니다.
 */
export function deriveNoteFilename(
	title: string,
	now: Date = new Date(),
	options?: { pattern?: string; sourceType?: CaptureSourceType | 'multi-source' },
): string {
	const yyyy = now.getFullYear();
	const mm = String(now.getMonth() + 1).padStart(2, '0');
	const dd = String(now.getDate()).padStart(2, '0');
	const dateStr = `${yyyy}-${mm}-${dd}`;

	const safeTitle = sanitizeFilename(title.trim());
	const baseTitle =
		safeTitle && safeTitle !== '.' && safeTitle !== '..'
			? safeTitle
			: `Captured Note ${dateStr}_${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}${String(now.getSeconds()).padStart(2, '0')}`;

	const pattern = options?.pattern?.trim();
	if (pattern) {
		const sourceTypeStr = options?.sourceType ?? 'web';
		const replaced = pattern
			.replace(/\{\{\s*date\s*\}\}/gi, () => dateStr)
			.replace(/\{\{\s*title\s*\}\}/gi, () => baseTitle)
			.replace(/\{\{\s*type\s*\}\}/gi, () => sourceTypeStr);
		const cleanedPattern = sanitizeFilename(replaced);
		if (cleanedPattern && cleanedPattern !== '.' && cleanedPattern !== '..') {
			return cleanedPattern.slice(0, 120).trim();
		}
	}

	return baseTitle.slice(0, 120).trim();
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
	activeEditor?: Editor | null;
	activeFile?: TFile | null;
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
		activeEditor,
		activeFile,
	} = params;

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
	});
	let targetPath = normalizePath(safeFolder ? `${safeFolder}/${baseName}.md` : `${baseName}.md`);

	let counter = 2;
	while (hasVaultPathCollision(app, targetPath)) {
		if (counter <= 1000) {
			targetPath = normalizePath(
				safeFolder ? `${safeFolder}/${baseName}_${counter}.md` : `${baseName}_${counter}.md`,
			);
			counter++;
		} else {
			const fallbackSuffix = `${Date.now().toString().slice(-6)}${Math.floor(Math.random() * 1000)}`;
			targetPath = normalizePath(
				safeFolder ? `${safeFolder}/${baseName}_${fallbackSuffix}.md` : `${baseName}_${fallbackSuffix}.md`,
			);
			break;
		}
	}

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
		const content = await app.vault.read(target);
		const res = replaceBlockPreservingEol(content, record.insertedBlock, '');
		if (res.replaced) {
			await app.vault.modify(target, res.updated);
			return true;
		}
	}

	return false;
}

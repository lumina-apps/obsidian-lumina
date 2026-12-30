import { Notice } from "obsidian";
import type { ContextAttachment } from "../../../shared/types/chat.types";
import type LuminaPlugin from "../../../main";
import { debugLogger } from "../../../shared/debugLogger";
import { normalizeError } from "../../../shared/utils/errorUtils";
import { DocumentParserRouter } from "../../rag/parsers/DocumentParserRouter";

import { resizeImageDataUrl, MAX_ATTACHMENT_FILE_SIZE } from "./imageUtils";

export const IMAGE_EXTS = new Set(["png", "jpg", "jpeg", "webp", "gif", "heic", "heif"]);
export const TEXT_EXTS = new Set([
	"md", "markdown", "txt", "csv", "json", "jsonl", "html", "htm",
	"yaml", "yml", "py", "ts", "tsx", "js", "jsx", "mjs", "cjs", "svelte", "vue",
	"css", "scss", "sass", "less", "sh", "bash", "zsh", "sql", "xml", "rs", "go",
	"java", "c", "cpp", "h", "hpp", "rb", "php", "log", "toml", "ini", "kt", "swift",
	"lua", "dart", "r", "tex", "latex", "svg", "graphql", "gql", "proto", "scala",
	"dockerfile", "makefile", "env", "gitignore"
]);
export const DOC_EXTS = new Set(["pdf", "docx", "xlsx", "xls", "pptx", "epub"]);

export function getFileExtension(file: File): string {
	const name = file.name.trim();
	if (name.startsWith(".") && !name.slice(1).includes(".")) {
		return name.slice(1).toLowerCase();
	}
	const parts = name.split(".");
	if (parts.length > 1) {
		return parts.pop()?.toLowerCase() || "";
	}
	return name.toLowerCase();
}

// Android WebView(SAF)에서 .md 및 코드 파일이 비활성화되지 않도록 표준 MIME 타입을 함께 명시
export const FILE_INPUT_ACCEPT = [
	"image/*",
	"text/*",
	"application/pdf",
	...Array.from([
		...IMAGE_EXTS,
		...TEXT_EXTS,
		...DOC_EXTS,
	]).map((ext) => `.${ext}`),
].join(",");

export function getImageMimeType(ext: string): string {
	const lower = ext.toLowerCase();
	if (lower === "jpg" || lower === "jpeg") return "image/jpeg";
	if (lower === "png") return "image/png";
	if (lower === "webp") return "image/webp";
	if (lower === "gif") return "image/gif";
	if (lower === "heic") return "image/heic";
	if (lower === "heif") return "image/heif";
	return `image/${lower}`;
}

export async function readImageAsDataURL(file: File, ext?: string): Promise<string> {
	return new Promise((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = async () => {
			let result = reader.result as string;
			if (typeof result === "string" && !result.startsWith("data:image/") && ext) {
				const mime = getImageMimeType(ext);
				result = result.replace(/^data:[^;]*/, `data:${mime}`);
			}
			try {
				const resized = await resizeImageDataUrl(result);
				resolve(resized);
			} catch {
				resolve(result);
			}
		};
		reader.onerror = () => reject(reader.error ?? new Error(`Failed to read image: ${file.name}`));
		reader.onabort = () => reject(new Error(`Image reading aborted: ${file.name}`));
		reader.readAsDataURL(file);
	});
}

export async function readTextFile(file: File): Promise<string> {
	const buffer = await file.arrayBuffer();
	try {
		const text = new TextDecoder("utf-8", { fatal: true }).decode(buffer);
		return text.replace(/^\uFEFF/, "");
	} catch {
		try {
			const text = new TextDecoder("euc-kr").decode(buffer);
			return text.replace(/^\uFEFF/, "");
		} catch {
			return new TextDecoder().decode(buffer).replace(/^\uFEFF/, "");
		}
	}
}

export async function readBinaryDocument(
	file: File,
	ext: string,
	plugin?: LuminaPlugin,
	_t?: (key: string, vars?: Record<string, string>) => string,
): Promise<string | null> {
	try {
		const buffer = await file.arrayBuffer();
		// 워커가 준비된 경우 워커 경유 파싱, 미초기화(모바일·클라우드 임베딩 등) 시 메인 라우터로 직접 파싱
		if (plugin?.embeddingWorker) {
			return await plugin.embeddingWorker.parse(buffer, ext);
		}
		return await DocumentParserRouter.parseBinary(buffer, ext);
	} catch (err) {
		debugLogger.logWarn('file_attachment', `Failed to parse binary file (${file.name}): ${normalizeError(err).message}`);
		return null;
	}
}

export async function readFileContent(
	file: File, 
	ext: string, 
	t: (key: string, vars?: Record<string, string>) => string,
	plugin?: LuminaPlugin
): Promise<string | null> {
	if (file.size > MAX_ATTACHMENT_FILE_SIZE) {
		debugLogger.logWarn('file_attachment', `File exceeds max limit (20MB): ${file.name}`);
		new Notice(t('uiMessages.attachFileTooLarge', { max: '20MB', file: file.name }));
		return null;
	}

	let content: string | null = null;
	if (IMAGE_EXTS.has(ext)) {
		content = await readImageAsDataURL(file, ext);
	} else if (TEXT_EXTS.has(ext) || file.type.startsWith("text/") || file.type === "application/json" || file.type === "application/javascript") {
		content = await readTextFile(file);
	} else if (DOC_EXTS.has(ext)) {
		content = await readBinaryDocument(file, ext, plugin, t);
	} else {
		new Notice(t('uiMessages.unsupportedFileType', { ext }));
		return null;
	}

	if (content === null) {
		return null;
	}

	if (!content.trim()) {
		debugLogger.logWarn('file_attachment', `File content is empty: ${file.name}`);
		new Notice(t('uiMessages.attachFileEmpty', { file: file.name }));
		return null;
	}

	return content;
}

export function extractFileFromEntry(entry: File | DataTransferItem): File | null {
	if (entry instanceof File) return entry;
	if ("getAsFile" in entry && entry.kind === "file") {
		return entry.getAsFile();
	}
	return null;
}

export async function processFiles(
	files: FileList | File[] | DataTransferItemList,
	existingAttachments: ContextAttachment[],
	t: (key: string, vars?: Record<string, string>) => string,
	plugin?: LuminaPlugin
): Promise<ContextAttachment[]> {
	const newAttachments: ContextAttachment[] = [];

	for (let i = 0; i < files.length; i++) {
		const file = extractFileFromEntry(files[i]);
		if (!file) continue;

		const ext = getFileExtension(file);

		// Check if already exists
		if (
			existingAttachments.find((a) => a.name === file.name && a.type === "external_file") ||
			newAttachments.find((a) => a.name === file.name && a.type === "external_file")
		) {
			new Notice(t('uiMessages.attachDuplicate', { file: file.name }));
			continue;
		}

		// 이미지 파일인 경우: Obsidian 볼트의 첨부 파일 폴더에 저장하여 실제 디스크 경로를 확보 (CLI 비전 에이전트 및 옵시디언 뷰어 지원)
		if (IMAGE_EXTS.has(ext) && plugin?.app?.fileManager && plugin?.app?.vault) {
			try {
				const now = new Date();
				const pad = (n: number) => String(n).padStart(2, '0');
				const dateStr = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
				const isPasted = file.name.startsWith('Pasted_Image_') || file.name === 'image.png' || !file.name.includes('.');
				const candidateName = isPasted
					? `Pasted_Image_${dateStr}.${ext}`
					: file.name;

				const targetPath = await plugin.app.fileManager.getAvailablePathForAttachment(candidateName, '');
				const buffer = await file.arrayBuffer();
				const created = await plugin.app.vault.createBinary(targetPath, buffer);
				if (created) {
					newAttachments.push({
						type: 'file',
						path: created.path,
						name: created.name || created.basename,
					});
					continue;
				}
			} catch (err) {
				debugLogger.logWarn('file_attachment', `Failed to save image attachment to vault, falling back to inline data URL: ${err}`);
			}
		}

		try {
			const content = await readFileContent(file, ext, t, plugin);
			if (content === null) continue;

			newAttachments.push({
				type: "external_file",
				path: "",
				name: file.name,
				content,
			});
		} catch (error) {
			debugLogger.logError('file_attachment', error instanceof Error ? error : new Error(String(error)));
			new Notice(t('uiMessages.attachFileFailed', { file: file.name }));
		}
	}

	return newAttachments;
}

/**
 * 붙여넣기된 파일의 이름을 보정합니다. (클립보드 이미지 등)
 */
export function normalizePastedFile(file: File): File {
	const ext = file.type.split("/")[1] || "png";
	if (file.name === "image.png" || !file.name.includes(".")) {
		return new File([file], `Pasted_Image_${Date.now()}.${ext}`, {
			type: file.type,
		});
	}
	return file;
}

/**
 * 메시지 수정 재전송 시 이전 첨부 목록에서 자동 활성 노트와 본문이 유실된 스냅샷 첨부를 제외합니다.
 */
export function filterAttachmentsForResend(
	attachments: readonly ContextAttachment[] | undefined,
): { attachments: ContextAttachment[]; skippedNames: string[] } {
	const skippedNames: string[] = [];
	const filtered = (attachments || []).filter((a) => {
		if (a.type === 'active_note') return false;
		if ((a.type === 'external_file' || a.type === 'selection') && !a.content) {
			skippedNames.push(a.name);
			return false;
		}
		return true;
	});
	return { attachments: filtered, skippedNames };
}

export function getAttachmentIcon(type: string): string {
	switch (type) {
		case "file": return "file-text";
		case "folder": return "folder";
		case "active_note": return "file-edit";
		case "selection": return "mouse-pointer-2";
		case "canvas": return "layout";
		case "tag": return "hash";
		case "url": return "globe";
		case "external_file": return "paperclip";
		default: return "file";
	}
}

/**
 * 모든 ContextAttachment 타입을 텍스트/이미지(base64)로 변환하는 핸들러.
 */

import { App, TFile, TFolder, MarkdownView, requestUrl, getAllTags } from 'obsidian';
import { DocumentParserRouter, SUPPORTED_EXTENSIONS } from '../../rag/parsers/DocumentParserRouter';
import type { ContextAttachment } from '../../../shared/types/chat.types';
import type LuminaPlugin from '../../../main';
import { t } from '../../../shared/locales/helpers';
import { debugLogger } from '../../../shared/debugLogger';
import { resizeImageDataUrl } from './imageUtils';
import { TEXT_EXTS } from './fileAttachmentUtils';
import { get } from 'svelte/store';
import { getActiveProject } from '../../../core/store/projectStore';
import { settingsStore } from '../../../core/store/settingsStore';
import { isExcluded, isIncluded } from '../../../shared/utils/exclusions';
import {
	isLuminaHistoryContent,
	mergeExcludedPathsWithHistory,
} from '../../../shared/utils/historyPathUtils';

export const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'heic', 'heif']);
const MAX_TEXT_LENGTH = 2000000; // 물리적 텍스트 안전 상한선 (약 50만 토큰, OOM 힙 크래시 방지)
const MAX_URL_TEXT_LENGTH = 50000; // 외부 웹페이지 본문 최대 길이 (약 1.2만~1.5만 토큰)
/** 폴더·태그 등 컬렉션 첨부 직접 읽기 최대 글자 수 */
export const MAX_COLLECTION_DIRECT_READ_CHARS = 60_000;

export interface ParsedAttachment {
	type: 'text' | 'image';
	content: string; // text 내용 또는 base64 이미지 url
}

// canvas 파일 구조 타입
interface CanvasData {
	nodes?: Array<{
		id?: string;
		type: string;
		text?: string;
		file?: string;
		url?: string;
		label?: string;
	}>;
	edges?: Array<{
		id?: string;
		fromNode?: string;
		toNode?: string;
		label?: string;
	}>;
}

export class ChatAttachmentHandler {
	/**
	 * 단일 첨부 항목을 분석하여 텍스트 또는 이미지(base64)로 변환한다.
	 * 지원하지 않는 타입이거나 파싱 실패 시 null 반환.
	 */
	static async parseAttachment(app: App, att: ContextAttachment, plugin?: LuminaPlugin): Promise<ParsedAttachment | null> {
		try {
			switch (att.type) {
				case 'file':
					return await this.parseFileAttachment(app, att, plugin);

				case 'url':
					return await this.parseUrlAttachment(att);

				case 'external_file':
					return this.parseExternalFileAttachment(att);

				case 'folder':
					return await this.parseFolderAttachment(app, att, plugin);

				case 'selection':
					return this.parseSelectionAttachment(app, att);

				case 'active_note':
					return await this.parseActiveNoteAttachment(app, att, plugin);

				case 'canvas':
					return await this.parseCanvasAttachment(app, att);

				case 'tag':
					return await this.parseTagAttachment(app, att, plugin);

				default:
					return null;
			}
		} catch (error) {
			debugLogger.logWarn('chat_attachment', `첨부파일 파싱 실패: ${att.name} - ${error}`);
			return null;
		}
	}

	// ─── 개별 타입별 파싱 메서드 ─────────────────────────────────────────────────

	private static async parseFileAttachment(app: App, att: ContextAttachment, plugin?: LuminaPlugin): Promise<ParsedAttachment | null> {
		const file = app.vault.getAbstractFileByPath(att.path);
		if (!(file instanceof TFile)) return null;

		const ext = file.extension?.toLowerCase() ?? '';

		// 1. 이미지 파일 처리
		if (IMAGE_EXTENSIONS.has(ext)) {
			const buffer = await app.vault.readBinary(file);
			const base64 = this.arrayBufferToBase64(buffer);
			const mimeType = ext === 'jpg' ? 'image/jpeg' : `image/${ext}`;
			const dataUrl = `data:${mimeType};base64,${base64}`;
			const resized = await resizeImageDataUrl(dataUrl);
			return { type: 'image', content: resized };
		}

		// 2. 바이너리 문서 파일 처리 (워커 미사용 시 DocumentParserRouter 직접 폴백)
		if (['pdf', 'docx', 'xlsx', 'xls', 'pptx', 'epub'].includes(ext)) {
			const buffer = await app.vault.readBinary(file);
			const text = plugin?.embeddingWorker
				? await plugin.embeddingWorker.parse(buffer, ext)
				: await DocumentParserRouter.parseBinary(buffer, ext);
			return this.createTextPayload(`[첨부 파일: ${att.name}]\n${text}`);
		}

		// 3. 텍스트 및 소스 코드 파일 처리 (SUPPORTED_EXTENSIONS, TEXT_EXTS)
		if (SUPPORTED_EXTENSIONS.has(ext) || TEXT_EXTS.has(ext)) {
			const textContent = await app.vault.read(file);
			const text = await DocumentParserRouter.parseText(textContent, ext);
			return this.createTextPayload(`[첨부 파일: ${att.name}]\n${text}`);
		}

		// 지원하지 않는 확장자
		return null;
	}

	private static async parseUrlAttachment(att: ContextAttachment): Promise<ParsedAttachment | null> {
		// SSRF 방지: http/https 이외의 스킴 차단
		try {
			const parsed = new URL(att.path);
			if (!['http:', 'https:'].includes(parsed.protocol)) {
				debugLogger.logWarn('chat_attachment', `URL 첨부 차단: 허용되지 않는 프로토콜 (${parsed.protocol})`);
				return null;
			}
		} catch {
			debugLogger.logWarn('chat_attachment', `URL 첨부 차단: 유효하지 않은 URL (${att.path})`);
			return null;
		}

		const response = await requestUrl({ url: att.path });
		const html = response.text;

		const parser = new DOMParser();
		const doc = parser.parseFromString(html, 'text/html');

		// 1. 본문과 무관한 노드 전체 제거
		const selectorsToRemove = 'script, style, nav, footer, header, aside, noscript, iframe, svg';
		doc.querySelectorAll(selectorsToRemove).forEach(el => el.remove());

		// 2. 텍스트 추출 전, 단어 병합 방지를 위해 블록 요소 뒤에 줄바꿈 추가
		doc.querySelectorAll('br').forEach(el => el.replaceWith('\n'));
		doc.querySelectorAll('p, div, h1, h2, h3, h4, h5, h6, li, tr, td, article, section').forEach(el => {
			el.insertAdjacentText('afterend', '\n');
		});

		// 3. 텍스트 추출 (HTML 엔티티는 브라우저 엔진이 자동 디코딩함)
		let text = doc.body.textContent || '';

		// 4. 연속된 공백 및 빈 줄 정리
		text = text.replace(/[ \t]+/g, ' ');      // 가로 공백(스페이스, 탭)은 1개로 압축
		text = text.replace(/\n\s*\n/g, '\n\n');  // 빈 줄은 최대 1번만 연속되도록 정리
		text = text.trim();
		if (text.length > MAX_URL_TEXT_LENGTH) {
			text = text.substring(0, MAX_URL_TEXT_LENGTH) + '\n\n... (웹페이지 내용이 너무 길어 일부 생략됨)';
		}

		const pageTitle = doc.title?.trim();
		const headerLabel = pageTitle ? `[외부 웹페이지: ${pageTitle} (${att.path})]` : `[외부 웹페이지: ${att.path}]`;
		return this.createTextPayload(`${headerLabel}\n${text}`);
	}

	private static parseExternalFileAttachment(att: ContextAttachment): ParsedAttachment | null {
		if (!att.content) return null;
		// 이미 UI에서 파싱되어 내용이 채워진 경우
		if (att.content.startsWith('data:image/')) {
			return { type: 'image', content: att.content };
		}
		return this.createTextPayload(`[외부 파일: ${att.name}]\n${att.content}`);
	}

	private static async parseFolderAttachment(app: App, att: ContextAttachment, plugin?: LuminaPlugin): Promise<ParsedAttachment | null> {
		const folder = app.vault.getAbstractFileByPath(att.path);
		if (!(folder instanceof TFolder)) return null;

		const textFiles: TFile[] = [];
		const visitedFolders = new Set<string>();
		const MAX_DEPTH = 15;

		const project = getActiveProject();
		const excludedPaths = mergeExcludedPathsWithHistory(
			project?.ragExcludedPaths ?? [],
			plugin?.settings?.chat?.historyPath ?? get(settingsStore)?.chat?.historyPath,
		);

		const collectFiles = (f: TFolder, depth: number) => {
			if (depth > MAX_DEPTH || visitedFolders.has(f.path)) return;
			if (depth > 1 && isExcluded(f.path, excludedPaths)) return;
			visitedFolders.add(f.path);

			for (const child of f.children) {
				if (child instanceof TFile) {
					if (depth > 1 && isExcluded(child.path, excludedPaths)) continue;
					const childExt = child.extension?.toLowerCase() ?? '';
					if (childExt === 'md' || TEXT_EXTS.has(childExt) || SUPPORTED_EXTENSIONS.has(childExt)) {
						textFiles.push(child);
					}
				} else if (child instanceof TFolder) {
					collectFiles(child, depth + 1);
				}
			}
		};
		collectFiles(folder, 1);

		let folderContent = t('settings.chat.context.folderFiles', { name: att.name }) + '\n';
		let readCount = 0;
		let omittedCount = 0;
		for (let i = 0; i < textFiles.length; i++) {
			if (folderContent.length >= MAX_COLLECTION_DIRECT_READ_CHARS) {
				omittedCount = textFiles.length - i;
				break;
			}
			const file = textFiles[i];
			const content = await app.vault.read(file);
			if (isLuminaHistoryContent(content)) continue;
			folderContent += `--- ${file.path} ---\n${content}\n\n`;
			readCount++;
			if (readCount % 50 === 0) {
				await new Promise((resolve) => window.setTimeout(resolve, 0));
			}
		}
		return this.finalizeCollectionPayload(folderContent, omittedCount);
	}

	private static parseSelectionAttachment(app: App, att: ContextAttachment): ParsedAttachment | null {
		const activeEditor = app.workspace.activeEditor?.editor;
		const activeView = app.workspace.getActiveViewOfType(MarkdownView);
		const selection = att.content ??
			activeEditor?.getSelection() ??
			activeView?.editor?.getSelection();
		if (!selection) return null;
		return this.createTextPayload(`[${t('uiMessages.qaSelectedText')}]\n${selection}`);
	}

	private static async parseActiveNoteAttachment(app: App, att: ContextAttachment, plugin?: LuminaPlugin): Promise<ParsedAttachment | null> {
		let file: TFile | null = null;
		if (att.path) {
			const target = app.vault.getAbstractFileByPath(att.path);
			if (target instanceof TFile) {
				file = target;
			} else {
				debugLogger.logWarn('chat_attachment', `Active note path not found: ${att.path}`);
				return null;
			}
		} else {
			const current = app.workspace.getActiveFile() ?? app.workspace.activeEditor?.file;
			if (current instanceof TFile) {
				file = current;
			}
		}
		if (!file) return null;

		const ext = file.extension?.toLowerCase() ?? '';

		if (IMAGE_EXTENSIONS.has(ext)) {
			const buffer = await app.vault.readBinary(file);
			const base64 = this.arrayBufferToBase64(buffer);
			const mimeType = ext === 'jpg' ? 'image/jpeg' : `image/${ext}`;
			const dataUrl = `data:${mimeType};base64,${base64}`;
			const resized = await resizeImageDataUrl(dataUrl);
			return { type: 'image', content: resized };
		}

		if (['pdf', 'docx', 'xlsx', 'xls', 'pptx', 'epub'].includes(ext)) {
			const buffer = await app.vault.readBinary(file);
			const text = plugin?.embeddingWorker
				? await plugin.embeddingWorker.parse(buffer, ext)
				: await DocumentParserRouter.parseBinary(buffer, ext);
			return this.createTextPayload(
				t('settings.chat.context.activeNotePrefix', { name: file.basename }) + '\n' + text,
			);
		}

		const content = await app.vault.read(file);
		return this.createTextPayload(
			t('settings.chat.context.activeNotePrefix', { name: file.basename }) + '\n' + content,
		);
	}

	private static async parseCanvasAttachment(app: App, att: ContextAttachment): Promise<ParsedAttachment | null> {
		const file = app.vault.getAbstractFileByPath(att.path);
		if (!(file instanceof TFile)) return null;

		const content = await app.vault.read(file);
		try {
			const canvasData = JSON.parse(content) as CanvasData;
			let canvasText = t('settings.chat.context.canvasFile', { name: att.name }) + '\n';

			const nodeMap = new Map<string, string>();

			if (canvasData.nodes && canvasData.nodes.length > 0) {
				canvasText += '\n[Cards & Elements]\n';
				for (const node of canvasData.nodes) {
					if (node.type === 'text' && node.text) {
						canvasText += `- [Text Card]: ${node.text.replace(/\n+/g, ' ')}\n`;
						if (node.id) nodeMap.set(node.id, `Text: ${node.text.slice(0, 20)}...`);
					} else if (node.type === 'file' && node.file) {
						canvasText += `- [Note/File]: [[${node.file}]]\n`;
						if (node.id) nodeMap.set(node.id, `Note: ${node.file}`);
					} else if (node.type === 'link' && node.url) {
						canvasText += `- [Link]: ${node.url}\n`;
						if (node.id) nodeMap.set(node.id, `Link: ${node.url}`);
					} else if (node.type === 'group' && node.label) {
						canvasText += `- [Group]: ${node.label}\n`;
						if (node.id) nodeMap.set(node.id, `Group: ${node.label}`);
					}
				}
			}

			if (canvasData.edges && canvasData.edges.length > 0) {
				canvasText += '\n[Connections]\n';
				for (const edge of canvasData.edges) {
					const from = (edge.fromNode && nodeMap.get(edge.fromNode)) || edge.fromNode || 'Unknown';
					const to = (edge.toNode && nodeMap.get(edge.toNode)) || edge.toNode || 'Unknown';
					const labelInfo = edge.label ? ` (${edge.label})` : '';
					canvasText += `- [${from}] --> [${to}]${labelInfo}\n`;
				}
			}

			return this.createTextPayload(canvasText);
		} catch (e) {
			debugLogger.logWarn('chat_attachment', `Failed to parse canvas: ${e}`);
			return null;
		}
	}

	/**
	 * 지정된 태그(하위 태그 포함)와 일치하는 프로젝트 허용 마크다운 파일 목록을 반환한다.
	 */
	static collectTagMatchedFiles(app: App, tagName: string, plugin?: LuminaPlugin): TFile[] {
		const files = app.vault.getMarkdownFiles();
		const targetTag = tagName.startsWith('#') ? tagName : `#${tagName}`;
		const matched: TFile[] = [];

		const project = getActiveProject();
		const includedPaths = project?.ragIncludedPaths ?? [];
		const excludedPaths = mergeExcludedPathsWithHistory(
			project?.ragExcludedPaths ?? [],
			plugin?.settings?.chat?.historyPath ?? get(settingsStore)?.chat?.historyPath,
		);

		for (const file of files) {
			if (!isIncluded(file.path, includedPaths) || isExcluded(file.path, excludedPaths)) {
				continue;
			}
			const cache = app.metadataCache.getFileCache(file);
			const allTags = cache ? (getAllTags(cache) || []) : [];
			const hasTag = allTags.some(tg => tg === targetTag || tg.startsWith(targetTag + '/'));
			if (hasTag) {
				matched.push(file);
			}
		}

		return matched;
	}

	private static async parseTagAttachment(app: App, att: ContextAttachment, plugin?: LuminaPlugin): Promise<ParsedAttachment | null> {
		const matchedFiles = this.collectTagMatchedFiles(app, att.name, plugin);
		let tagContent = t('settings.chat.context.tagFiles', { name: att.name }) + '\n';
		let readCount = 0;
		let omittedCount = 0;

		for (let i = 0; i < matchedFiles.length; i++) {
			if (tagContent.length >= MAX_COLLECTION_DIRECT_READ_CHARS) {
				omittedCount = matchedFiles.length - i;
				break;
			}
			const file = matchedFiles[i];
			const content = await app.vault.read(file);
			if (isLuminaHistoryContent(content)) continue;
			tagContent += `--- ${file.basename} ---\n${content}\n\n`;
			readCount++;
			if (readCount % 50 === 0) {
				await new Promise((resolve) => window.setTimeout(resolve, 0));
			}
		}

		return this.finalizeCollectionPayload(tagContent, omittedCount);
	}

	// ─── 공통 유틸 ───────────────────────────────────────────────────────────────

	/**
	 * 첨부파일 배열 전체를 처리하여 컨텍스트 텍스트와 멀티모달 이미지 목록을 반환한다.
	 *
	 * @returns { attachmentContext, multimodalImages, failedAttachments }
	 */
	static async buildAttachmentContext(
		app: App,
		attachments: ContextAttachment[],
		plugin?: LuminaPlugin,
		options?: { skipFolders?: boolean }
	): Promise<{ attachmentContext: string; multimodalImages: string[]; failedAttachments: string[] }> {
		let attachmentContext = '';
		const multimodalImages: string[] = [];
		const failedAttachments: string[] = [];

		for (const att of attachments) {
			if (options?.skipFolders && att.type === 'folder') {
				continue;
			}
			try {
				const parsed = await this.parseAttachment(app, att, plugin);
				if (!parsed) {
					failedAttachments.push(att.name);
					continue;
				}

				if (parsed.type === 'image') {
					multimodalImages.push(parsed.content);
				} else {
					attachmentContext += `${parsed.content}\n\n`;
				}
			} catch (e) {
				debugLogger.logWarn('chat_attachment', `Failed to read attachment: ${att.name} - ${e}`);
				failedAttachments.push(att.name);
			}
		}

		return { attachmentContext, multimodalImages, failedAttachments };
	}

	/** 컬렉션(폴더·태그) 직접 읽기 결과를 상한 내로 정리하고 생략 안내를 붙인다. */
	private static finalizeCollectionPayload(text: string, omittedCount: number): ParsedAttachment {
		const wasTruncated = text.length > MAX_COLLECTION_DIRECT_READ_CHARS;
		const body = wasTruncated ? text.slice(0, MAX_COLLECTION_DIRECT_READ_CHARS) : text;
		if (omittedCount > 0) {
			debugLogger.logWarn(
				'chat_attachment',
				`컬렉션 직접 읽기 상한 도달로 ${omittedCount}개 파일 생략됨`,
			);
			return {
				type: 'text',
				content: `${body}\n\n... (${omittedCount} more file(s) omitted to stay within context budget)`,
			};
		}
		if (wasTruncated) {
			debugLogger.logWarn('chat_attachment', '컬렉션 첨부 텍스트가 상한을 초과해 일부 잘렸습니다.');
			return {
				type: 'text',
				content: `${body}\n\n... (content truncated to stay within context budget)`,
			};
		}
		return this.createTextPayload(body);
	}

	private static createTextPayload(text: string): ParsedAttachment {
		if (text.length > MAX_TEXT_LENGTH) {
			debugLogger.logWarn('chat_attachment', '첨부 텍스트가 너무 길어 일부 잘렸습니다.');
			return { type: 'text', content: text.substring(0, MAX_TEXT_LENGTH) + '\n\n... (내용이 너무 길어 생략됨)' };
		}
		return { type: 'text', content: text };
	}

	private static arrayBufferToBase64(buffer: ArrayBuffer): string {
		let binary = '';
		const bytes = new Uint8Array(buffer);
		const CHUNK_SIZE = 8192;
		for (let i = 0; i < bytes.length; i += CHUNK_SIZE) {
			const chunk = bytes.subarray(i, Math.min(i + CHUNK_SIZE, bytes.length));
			binary += String.fromCharCode(...chunk);
		}
		// 모바일 환경(Capacitor)과 데스크톱 모두에서 btoa 사용 가능
		return btoa(binary);
	}
}

/**
 * resourceHandlers.ts
 * Lumina 내장 MCP 서버의 읽기 전용 Resources 핸들러.
 * 활성 노트(`obsidian://active`), 데일리 노트(`obsidian://daily/...`), 볼트 노트(`obsidian://note/...`)를 노출하며
 * 모든 경로는 민감 경로 검사(`isSensitiveConfigPath`) 및 `PathGuard`를 통과해야 합니다.
 */

import { TFile } from 'obsidian';
import {
	ErrorCode,
	McpError,
	type ListResourcesResult,
	type ListResourceTemplatesResult,
	type ReadResourceResult,
} from '@modelcontextprotocol/sdk/types.js';
import { isSensitiveConfigPath } from '../../../shared/utils/exclusions';
import { sanitizeFilePath } from '../../../shared/utils/fileUtils';
import { findDailyNoteFileForExactPath } from '../../vault/dailyNoteService';
import { applyReadLimit, getDailyNotePath } from './handlerHelpers';
import type { PathGuard } from './pathGuard';
import type { ToolHandlerContext } from './toolTypes';

/** resources/list에서 반환할 최근 수정 마크다운 노트 최대 개수 */
export const RECENT_RESOURCE_LIMIT = 20;

/** 읽기 전용 리소스로 허용하는 텍스트 파일 확장자 */
const TEXT_EXTENSIONS = new Set([
	'md',
	'markdown',
	'txt',
	'canvas',
	'json',
	'yaml',
	'yml',
	'css',
	'js',
	'ts',
	'jsx',
	'tsx',
	'html',
	'xml',
	'csv',
	'svg',
]);

/** 확장자 기반 MIME 타입 추정 */
function getMimeTypeForExtension(ext: string): string {
	switch (ext.toLowerCase()) {
		case 'md':
		case 'markdown':
			return 'text/markdown';
		case 'json':
		case 'canvas':
			return 'application/json';
		case 'yaml':
		case 'yml':
			return 'text/yaml';
		case 'html':
			return 'text/html';
		case 'css':
			return 'text/css';
		case 'csv':
			return 'text/csv';
		case 'xml':
			return 'application/xml';
		case 'svg':
			return 'image/svg+xml';
		default:
			return 'text/plain';
	}
}

/** 파일 접근 허용 여부 검증 (민감 경로 + PathGuard) */
function isResourceFileAllowed(
	filePath: string,
	ctx: ToolHandlerContext,
	pathGuard: PathGuard,
): boolean {
	if (isSensitiveConfigPath(filePath, ctx.plugin.app?.vault?.configDir)) {
		return false;
	}
	return pathGuard.isAgentPathAllowed(filePath, ctx.plugin);
}

/** 허용된 텍스트 TFile인지 확인하고 내용(읽기 제한 적용)을 반환합니다. */
async function readAllowedTextFile(
	file: TFile,
	ctx: ToolHandlerContext,
	pathGuard: PathGuard,
): Promise<{ text: string; mimeType: string }> {
	if (!isResourceFileAllowed(file.path, ctx, pathGuard)) {
		throw new McpError(ErrorCode.InvalidRequest, `Access denied for path: ${file.path}`);
	}

	const ext = file.extension?.toLowerCase() ?? '';
	if (!TEXT_EXTENSIONS.has(ext) && ext !== '') {
		throw new McpError(
			ErrorCode.InvalidRequest,
			`Binary or unsupported file type for resource reading: ${file.path}`,
		);
	}

	const content = await ctx.plugin.app.vault.read(file);
	return {
		text: applyReadLimit(content, ctx.limitRead),
		mimeType: getMimeTypeForExtension(ext),
	};
}

/** `resources/list`: 활성 노트, 오늘의 데일리 노트, 최근 수정된 허용 마크다운 노트 목록 반환 */
export function handleListResources(
	ctx: ToolHandlerContext,
	pathGuard: PathGuard,
): ListResourcesResult {
	const resources: ListResourcesResult['resources'] = [];
	const { app } = ctx.plugin;

	const activeFile = app.workspace.getActiveFile();
	if (activeFile && isResourceFileAllowed(activeFile.path, ctx, pathGuard)) {
		const ext = activeFile.extension?.toLowerCase() ?? '';
		if (TEXT_EXTENSIONS.has(ext) || ext === '') {
			resources.push({
				uri: 'obsidian://active',
				name: `Active Note: ${activeFile.path}`,
				description: 'Currently open active note in Obsidian.',
				mimeType: getMimeTypeForExtension(ext),
			});
		}
	}

	resources.push({
		uri: 'obsidian://daily/today',
		name: "Today's Daily Note",
		description: "Today's daily note resolved from Daily Notes / Periodic Notes settings.",
		mimeType: 'text/markdown',
	});

	const markdownFiles = app.vault
		.getMarkdownFiles()
		.filter((file) => isResourceFileAllowed(file.path, ctx, pathGuard))
		.sort((a, b) => (b.stat?.mtime ?? 0) - (a.stat?.mtime ?? 0))
		.slice(0, RECENT_RESOURCE_LIMIT);

	for (const file of markdownFiles) {
		resources.push({
			uri: `obsidian://note/${encodeURIComponent(file.path)}`,
			name: file.path,
			mimeType: 'text/markdown',
		});
	}

	return { resources };
}

/** `resources/templates/list`: 동적 볼트 노트 및 날짜별 데일리 노트 URI 템플릿 반환 */
export function handleListResourceTemplates(): ListResourceTemplatesResult {
	return {
		resourceTemplates: [
			{
				uriTemplate: 'obsidian://note/{path}',
				name: 'Vault Note',
				description: 'Read a text note by its URL-encoded vault-relative path.',
				mimeType: 'text/markdown',
			},
			{
				uriTemplate: 'obsidian://daily/{date}',
				name: 'Daily Note by Date',
				description: 'Read a daily note for a specific date (YYYY-MM-DD) or "today".',
				mimeType: 'text/markdown',
			},
		],
	};
}

/**
 * 디코딩된 볼트 경로 문자열에서 경로 탈출(상위 이동, 백슬래시, 이중 인코딩, 드라이브 접두사, 제어문자)을 차단합니다.
 */
function hasUnsafeResourcePathTraversal(decoded: string): boolean {
	if (!decoded.trim()) return true;
	if (decoded.includes('\0') || decoded.includes('\\')) return true;
	if (/^[a-zA-Z]:/.test(decoded)) return true;
	if (decoded.startsWith('/')) return true;
	const segments = decoded.split('/');
	if (segments.some((seg) => seg === '..')) return true;
	// 이중 인코딩(%252e%252e -> %2e%2e) 경로 탈출 시도 차단
	if (/(?:^|\/)%2e%2e(?:\/|$)/i.test(decoded)) return true;
	return false;
}

/** `resources/read`: 요청된 obsidian:// URI의 텍스트 내용을 보안 검증 후 반환 */
export async function handleReadResource(
	uri: string,
	ctx: ToolHandlerContext,
	pathGuard: PathGuard,
): Promise<ReadResourceResult> {
	const { app } = ctx.plugin;

	if (uri === 'obsidian://active') {
		const activeFile = app.workspace.getActiveFile();
		if (!activeFile) {
			throw new McpError(ErrorCode.InvalidRequest, 'No active note is currently open.');
		}
		const { text, mimeType } = await readAllowedTextFile(activeFile, ctx, pathGuard);
		return { contents: [{ uri, mimeType, text }] };
	}

	if (uri.startsWith('obsidian://daily/')) {
		const rawSegment = uri.slice('obsidian://daily/'.length);
		let decodedDate: string | undefined;
		if (rawSegment !== 'today') {
			try {
				decodedDate = decodeURIComponent(rawSegment);
			} catch {
				throw new McpError(ErrorCode.InvalidParams, 'Invalid URI encoding in daily note date.');
			}
		}

		let exactPath: string;
		try {
			exactPath = await getDailyNotePath(app, decodedDate);
		} catch (err) {
			const msg = err instanceof Error ? err.message : String(err);
			throw new McpError(ErrorCode.InvalidParams, msg);
		}

		const resolved = findDailyNoteFileForExactPath(app, exactPath);
		if (!resolved.file) {
			throw new McpError(ErrorCode.InvalidRequest, `Daily note not found: ${exactPath}`);
		}

		const { text, mimeType } = await readAllowedTextFile(resolved.file, ctx, pathGuard);
		return { contents: [{ uri, mimeType, text }] };
	}

	if (uri.startsWith('obsidian://note/')) {
		const rawEncoded = uri.slice('obsidian://note/'.length);
		let decoded: string;
		try {
			decoded = decodeURIComponent(rawEncoded);
		} catch {
			throw new McpError(ErrorCode.InvalidParams, 'Invalid URI encoding in note path.');
		}

		if (hasUnsafeResourcePathTraversal(decoded)) {
			throw new McpError(ErrorCode.InvalidParams, 'Invalid or unsafe note path.');
		}

		let safePath = sanitizeFilePath(decoded, false, app);
		if (!isResourceFileAllowed(safePath, ctx, pathGuard)) {
			throw new McpError(ErrorCode.InvalidRequest, `Access denied for path: ${safePath}`);
		}

		let file = app.vault.getAbstractFileByPath(safePath);
		if (!(file instanceof TFile) && !safePath.toLowerCase().endsWith('.md')) {
			const mdPath = `${safePath}.md`;
			if (isResourceFileAllowed(mdPath, ctx, pathGuard)) {
				const mdFile = app.vault.getAbstractFileByPath(mdPath);
				if (mdFile instanceof TFile) {
					safePath = mdPath;
					file = mdFile;
				}
			}
		}

		if (!(file instanceof TFile)) {
			throw new McpError(ErrorCode.InvalidRequest, `Note not found: ${safePath}`);
		}

		const { text, mimeType } = await readAllowedTextFile(file, ctx, pathGuard);
		return { contents: [{ uri, mimeType, text }] };
	}

	throw new McpError(ErrorCode.InvalidParams, `Unsupported resource URI: ${uri}`);
}

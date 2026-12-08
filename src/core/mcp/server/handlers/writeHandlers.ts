import { TFile } from 'obsidian';
import { t } from '../../../../shared/locales/helpers';
import { ensureFolderExists, getFileExtension } from '../../../../shared/utils/fileUtils';
import { MCP_MAX_FILE_LENGTH } from '../../../../shared/utils/mcpUtils';
import { getStringArg, getStringOptArg, blockIfPathNotAllowed, getDailyNotePath } from '../handlerHelpers';
import type { ToolArguments, ToolHandlerContext, ToolResult } from '../toolTypes';
import type { PathGuard } from '../pathGuard';
import {
	getRejectionResult,
	getValidatedPathAndFile,
	safeModifyFile,
	safeCreateFile,
	safeActionFile,
} from './utils/writeHandlerUtils';
import { approvalManager } from '../../../store/approvalStore';

/** 첨부 파일 승인 대기 최대 시간 (5분) */
const APPROVAL_TIMEOUT_MS = 5 * 60 * 1000;

export const createNoteHandler = async (
	args: ToolArguments,
	ctx: ToolHandlerContext,
	pathGuard: PathGuard,
): Promise<ToolResult> => {
	const rawContent = getStringArg(args, 'content');
	if (rawContent.length > ctx.limitAppend) {
		return { isError: true, content: [{ type: 'text', text: t('mcpServerTools.create_note.tooLong', { limit: ctx.limitAppend }) }] };
	}

	const { path, file, errorResult } = getValidatedPathAndFile(args, ctx, pathGuard, 'path', false);
	if (errorResult) return errorResult;

	if (file) {
		return { isError: true, content: [{ type: 'text', text: t('mcpServerTools.create_note.alreadyExists', { path }) }] };
	}

	return safeCreateFile(path, rawContent, t('mcpServerTools.create_note.success', { path }), ctx, pathGuard);
};

export const appendToNoteHandler = async (
	args: ToolArguments,
	ctx: ToolHandlerContext,
	pathGuard: PathGuard,
): Promise<ToolResult> => {
	const newContent = getStringArg(args, 'content');
	if (newContent.length > ctx.limitAppend) {
		return { isError: true, content: [{ type: 'text', text: t('mcpServerTools.append_to_note.tooLong', { limit: ctx.limitAppend }) }] };
	}

	const { path, file, errorResult } = getValidatedPathAndFile(args, ctx, pathGuard);
	if (errorResult) return errorResult;

	const currentContent = await ctx.plugin.app.vault.read(file!);
	const proposedContent = currentContent + '\n' + newContent;
	
	if (proposedContent.length > MCP_MAX_FILE_LENGTH) {
		return { isError: true, content: [{ type: 'text', text: t('mcpServerTools.append_to_note.maxLengthExceeded') }] };
	}

	return safeModifyFile(
		path,
		file!,
		currentContent,
		proposedContent,
		t('mcpServerTools.append_to_note.success', { path }),
		ctx,
		pathGuard
	);
};

export const appendToDailyNoteHandler = async (
	args: ToolArguments,
	ctx: ToolHandlerContext,
	pathGuard: PathGuard,
): Promise<ToolResult> => {
	const date = getStringOptArg(args, 'date');
	let path: string;
	try {
		path = await getDailyNotePath(ctx.plugin.app, date);
	} catch (err) {
		return {
			isError: true,
			content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }],
		};
	}
	const blocked = blockIfPathNotAllowed(path, ctx, pathGuard);
	if (blocked) return blocked;

	const newContent = getStringArg(args, 'content');

	if (newContent.length > ctx.limitAppend) {
		return { isError: true, content: [{ type: 'text', text: t('mcpServerTools.append_to_daily_note.tooLong', { limit: ctx.limitAppend }) }] };
	}

	const abstractFile = ctx.plugin.app.vault.getAbstractFileByPath(path);
	
	if (abstractFile instanceof TFile) {
		const currentContent = await ctx.plugin.app.vault.read(abstractFile);
		const proposedContent = currentContent + '\n' + newContent;
		if (proposedContent.length > MCP_MAX_FILE_LENGTH) {
			return { isError: true, content: [{ type: 'text', text: t('mcpServerTools.append_to_daily_note.maxLengthExceeded') }] };
		}
		
		return safeModifyFile(
			path,
			abstractFile,
			currentContent,
			proposedContent,
			t('mcpServerTools.append_to_daily_note.successAppend', { path }),
			ctx,
			pathGuard
		);
	} else {
		return safeCreateFile(
			path,
			newContent,
			t('mcpServerTools.append_to_daily_note.successCreate', { path }),
			ctx,
			pathGuard
		);
	}
};

export const replaceNoteHandler = async (
	args: ToolArguments,
	ctx: ToolHandlerContext,
	pathGuard: PathGuard,
): Promise<ToolResult> => {
	const newContent = getStringArg(args, 'content');
	if (newContent.length > MCP_MAX_FILE_LENGTH) {
		return { isError: true, content: [{ type: 'text', text: 'Content exceeds maximum allowed length.' }] };
	}

	const { path, file, errorResult } = getValidatedPathAndFile(args, ctx, pathGuard);
	if (errorResult) return errorResult;

	const currentContent = await ctx.plugin.app.vault.read(file!);
	
	return safeModifyFile(
		path,
		file!,
		currentContent,
		newContent,
		`Successfully replaced content in ${path}`,
		ctx,
		pathGuard
	);
};

function findOccurrenceLines(text: string, target: string): number[] {
	const lines: number[] = [];
	let index = text.indexOf(target);
	while (index !== -1) {
		const lineNumber = text.substring(0, index).split('\n').length;
		lines.push(lineNumber);
		index = text.indexOf(target, index + target.length);
	}
	return lines;
}

export const patchNoteHandler = async (
	args: ToolArguments,
	ctx: ToolHandlerContext,
	pathGuard: PathGuard,
): Promise<ToolResult> => {
	const { path, file, errorResult } = getValidatedPathAndFile(args, ctx, pathGuard);
	if (errorResult) return errorResult;

	const currentContent = await ctx.plugin.app.vault.read(file!);

	// Normalize to a patches array — supports both batch (patches: [...]) and single (target/replacement)
	type PatchItem = { target: string; replacement: string; replaceAll?: boolean };
	let patches: PatchItem[];

	if (Array.isArray(args.patches) && args.patches.length > 0) {
		patches = args.patches as PatchItem[];
	} else {
		const target = getStringArg(args, 'target');
		const replacement = getStringArg(args, 'replacement');
		if (!target) {
			return { isError: true, content: [{ type: 'text', text: 'Either patches array or target/replacement must be provided.' }] };
		}
		patches = [{ target, replacement }];
	}

	const topLevelReplaceAll = Boolean(args.replaceAll);

	// Apply patches sequentially to build the final proposed content
	let proposedContent = currentContent;
	const isCrlf = currentContent.includes('\r\n');

	for (const patch of patches) {
		let target = typeof patch.target === 'string' ? patch.target : String(patch.target ?? '');
		let replacement = typeof patch.replacement === 'string' ? patch.replacement : String(patch.replacement ?? '');
		if (!target) {
			return { isError: true, content: [{ type: 'text', text: 'Target text cannot be empty.' }] };
		}

		const itemReplaceAll = patch.replaceAll !== undefined ? Boolean(patch.replaceAll) : topLevelReplaceAll;

		// 개행 일치: 원본 파일이 CRLF인데 패치가 LF인 경우 (또는 그 반대)
		if (isCrlf) {
			if (!target.includes('\r\n')) {
				target = target.replace(/\n/g, '\r\n');
			}
			if (!replacement.includes('\r\n')) {
				replacement = replacement.replace(/\n/g, '\r\n');
			}
		} else {
			if (target.includes('\r\n')) {
				target = target.replace(/\r\n/g, '\n');
			}
			if (replacement.includes('\r\n')) {
				replacement = replacement.replace(/\r\n/g, '\n');
			}
		}

		if (!proposedContent.includes(target)) {
			// 폴백: 양쪽 모두 \n으로 정규화하여 매칭 시도
			const normProposed = proposedContent.replace(/\r\n/g, '\n');
			const normTarget = patch.target.replace(/\r\n/g, '\n');
			if (normProposed.includes(normTarget)) {
				const normReplacement = patch.replacement.replace(/\r\n/g, '\n');
				const occurrences = normProposed.split(normTarget).length - 1;
				if (!itemReplaceAll && occurrences > 1) {
					const lineNumbers = findOccurrenceLines(normProposed, normTarget);
					return {
						isError: true,
						content: [{
							type: 'text',
							text: `Target text appears ${occurrences} times in ${path} (lines: ${lineNumbers.join(', ')}). Provide more surrounding context to disambiguate, or set 'replaceAll: true'.`,
						}],
					};
				}
				const replacedNorm = itemReplaceAll
					? normProposed.split(normTarget).join(normReplacement)
					: normProposed.replace(normTarget, () => normReplacement);
				proposedContent = isCrlf ? replacedNorm.replace(/\n/g, '\r\n') : replacedNorm;
				continue;
			}

			return {
				isError: true,
				content: [{ type: 'text', text: `Target text not found in ${path}: "${patch.target.substring(0, 80)}${patch.target.length > 80 ? '...' : ''}". Ensure whitespace matches exactly.` }]
			};
		}

		const occurrences = proposedContent.split(target).length - 1;
		if (!itemReplaceAll && occurrences > 1) {
			const lineNumbers = findOccurrenceLines(proposedContent, target);
			return {
				isError: true,
				content: [{
					type: 'text',
					text: `Target text appears ${occurrences} times in ${path} (lines: ${lineNumbers.join(', ')}). Provide more surrounding context to disambiguate, or set 'replaceAll: true'.`,
				}],
			};
		}

		proposedContent = itemReplaceAll
			? proposedContent.split(target).join(replacement)
			: proposedContent.replace(target, () => replacement);
	}

	if (proposedContent.length > MCP_MAX_FILE_LENGTH) {
		return { isError: true, content: [{ type: 'text', text: t('mcpServerTools.append_to_note.maxLengthExceeded') }] };
	}

	return safeModifyFile(
		path,
		file!,
		currentContent,
		proposedContent,
		`Successfully patched ${path}`,
		ctx,
		pathGuard
	);
};

export const deleteNoteHandler = async (
	args: ToolArguments,
	ctx: ToolHandlerContext,
	pathGuard: PathGuard,
): Promise<ToolResult> => {
	const { path, file, errorResult } = getValidatedPathAndFile(args, ctx, pathGuard);
	if (errorResult) return errorResult;

	return safeActionFile(
		'delete',
		path,
		undefined,
		async () => {
			await ctx.plugin.app.fileManager.trashFile(file!);
			return `Successfully deleted ${path}`;
		},
		ctx,
		pathGuard,
		'User explicitly rejected deletion. DO NOT retry this action. Acknowledge the rejection and ask the user how to proceed.'
	);
};

export const moveNoteHandler = async (
	args: ToolArguments,
	ctx: ToolHandlerContext,
	pathGuard: PathGuard,
): Promise<ToolResult> => {
	const { path: sourcePath, file: sourceFile, errorResult: srcError } = getValidatedPathAndFile(args, ctx, pathGuard, 'sourcePath');
	if (srcError) return srcError;

	const { path: targetPath, errorResult: tgtError } = getValidatedPathAndFile(args, ctx, pathGuard, 'targetPath', false);
	if (tgtError) return tgtError;

	if (sourcePath === targetPath) {
		return { isError: true, content: [{ type: 'text', text: `Source and target path are identical: ${sourcePath}` }] };
	}

	const existingTarget = ctx.plugin.app.vault.getAbstractFileByPath(targetPath);
	if (existingTarget) {
		return { isError: true, content: [{ type: 'text', text: `Target file already exists: ${targetPath}` }] };
	}

	return safeActionFile(
		'rename',
		sourcePath,
		{ targetPath },
		async () => {
			await ensureFolderExists(ctx.plugin.app, targetPath);
			await ctx.plugin.app.fileManager.renameFile(sourceFile!, targetPath);
			return `Successfully moved to ${targetPath}`;
		},
		ctx,
		pathGuard,
		'User explicitly rejected move/rename. DO NOT retry this action. Acknowledge the rejection and ask the user how to proceed.'
	);
};

export const updateFrontmatterHandler = async (
	args: ToolArguments,
	ctx: ToolHandlerContext,
	pathGuard: PathGuard,
): Promise<ToolResult> => {
	const key = getStringArg(args, 'key');
	if (!key.trim()) {
		return { isError: true, content: [{ type: 'text', text: 'key parameter is required.' }] };
	}
	if (args.value === undefined && args.deleteKey !== true) {
		return { isError: true, content: [{ type: 'text', text: 'value parameter is required.' }] };
	}
	const rawValue = args.value;
	const shouldDelete = args.deleteKey === true || rawValue === null;

	let parsedValue: unknown = rawValue;
	if (typeof rawValue === 'string') {
		const trimmed = rawValue.trim();
		if (trimmed === 'null') {
			parsedValue = null;
		} else if (trimmed === 'true') {
			parsedValue = true;
		} else if (trimmed === 'false') {
			parsedValue = false;
		} else if ((trimmed.startsWith('[') && trimmed.endsWith(']')) || (trimmed.startsWith('{') && trimmed.endsWith('}'))) {
			try {
				parsedValue = JSON.parse(trimmed);
			} catch {
				parsedValue = rawValue;
			}
		} else if (/^-?\d+(\.\d+)?$/.test(trimmed)) {
			const n = Number(trimmed);
			if (!isNaN(n)) parsedValue = n;
		}
	}

	const isDeleting = shouldDelete || parsedValue === null;
	const displayValue = isDeleting
		? '(deleted)'
		: typeof parsedValue === 'object' && parsedValue !== null
			? JSON.stringify(parsedValue)
			: String(parsedValue ?? '');

	const { path, file, errorResult } = getValidatedPathAndFile(args, ctx, pathGuard);
	if (errorResult) return errorResult;

	return safeActionFile(
		'frontmatter',
		path,
		{ key, value: displayValue },
		async () => {
			await ctx.plugin.app.fileManager.processFrontMatter(file!, (fm) => {
				const record = fm as Record<string, unknown>;
				if (isDeleting) {
					delete record[key];
				} else {
					record[key] = parsedValue;
				}
			});
			return isDeleting
				? `Successfully removed frontmatter key ${key} from ${path}`
				: `Successfully updated frontmatter key ${key} in ${path}`;
		},
		ctx,
		pathGuard,
		'User explicitly rejected frontmatter update. DO NOT retry this action. Acknowledge the rejection and ask the user how to proceed.'
	);
};

/** 첨부 파일로 저장을 차단할 플랫폼 실행·설치·바로가기·스크립트 파일 확장자 목록 */
const BLOCKED_ATTACHMENT_EXTENSIONS = new Set([
	// 기존 차단 목록
	'exe',
	'bat',
	'cmd',
	'ps1',
	'vbs',
	'sh',
	'command',
	'jar',
	'msi',
	'dll',
	'scr',
	// macOS 실행·설치·바로가기·스크립트
	'app',
	'pkg',
	'dmg',
	'zsh',
	'bash',
	'scpt',
	'applescript',
	'workflow',
	'action',
	'webloc',
	'terminal',
	// Windows / WSH / JS 실행·바로가기·레지스트리
	'lnk',
	'url',
	'hta',
	'js',
	'mjs',
	'cjs',
	'jse',
	'wsf',
	'wsh',
	'vbe',
	'reg',
	'cpl',
	'com',
	'pif',
	'msc',
	'inf',
	'psm1',
	'psd1',
	'msp',
	'msu',
	// Linux / 기타 쉘
	'desktop',
	'appimage',
	'run',
	'ksh',
	'csh',
	'fish',
]);

export const saveAttachmentHandler = async (
	args: ToolArguments,
	ctx: ToolHandlerContext,
	pathGuard: PathGuard,
): Promise<ToolResult> => {
	const base64Data = getStringArg(args, 'base64Data');
	if (!base64Data.trim()) {
		return { isError: true, content: [{ type: 'text', text: 'base64Data parameter is required.' }] };
	}

	const { path, file, errorResult } = getValidatedPathAndFile(args, ctx, pathGuard, 'path', false, false);
	if (errorResult) return errorResult;

	const fileName = path.split('/').pop() ?? '';
	const ext = getFileExtension(fileName);
	if (BLOCKED_ATTACHMENT_EXTENSIONS.has(ext)) {
		return {
			isError: true,
			content: [{ type: 'text', text: `Saving executable file extension (.${ext}) is not allowed: ${path}` }],
		};
	}

	if (file) {
		return { isError: true, content: [{ type: 'text', text: `File already exists at ${path}` }] };
	}

	const MAX_BASE64_LENGTH = 70 * 1024 * 1024;
	if (base64Data.length > MAX_BASE64_LENGTH) {
		return { isError: true, content: [{ type: 'text', text: `Attachment is too large (max 50MB allowed)` }] };
	}

	let cleanedBase64 = base64Data.trim();
	const dataUrlMatch = cleanedBase64.match(/^data:[^;]+;base64,([\s\S]*)$/);
	if (dataUrlMatch) {
		cleanedBase64 = dataUrlMatch[1].trim();
	}
	cleanedBase64 = cleanedBase64.replace(/\s/g, '');

	let binaryString: string;
	try {
		binaryString = window.atob(cleanedBase64);
	} catch {
		return { isError: true, content: [{ type: 'text', text: 'Invalid base64 data provided.' }] };
	}
	const sizeBytes = binaryString.length;

	const approved = await approvalManager.requestActionApproval(
		'attachment',
		path,
		{ sizeBytes },
		{ timeoutMs: APPROVAL_TIMEOUT_MS, ...(ctx.signal ? { signal: ctx.signal } : {}) },
	);
	if (!approved) {
		return getRejectionResult('User explicitly rejected attachment saving. DO NOT retry this action. Acknowledge the rejection and ask the user how to proceed.');
	}

	const bytes = new Uint8Array(sizeBytes);
	for (let i = 0; i < sizeBytes; i++) {
		bytes[i] = binaryString.charCodeAt(i);
	}

	return await pathGuard.lock(path, async () => {
		await ensureFolderExists(ctx.plugin.app, path);
		await ctx.plugin.app.vault.createBinary(path, bytes.buffer);
		return { content: [{ type: 'text', text: `Successfully saved attachment to ${path}` }] };
	});
};
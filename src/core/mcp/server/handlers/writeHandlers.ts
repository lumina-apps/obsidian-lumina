import { TFile } from 'obsidian';
import { t } from '../../../../shared/locales/helpers';
import { ensureFolderExists, getFileExtension } from '../../../../shared/utils/fileUtils';
import { MCP_MAX_FILE_LENGTH } from '../../../../shared/utils/mcpUtils';
import { findDailyNoteFileForExactPath } from '../../../vault/dailyNoteService';
import { getStringArg, getStringOptArg, getNumberArg, blockIfPathNotAllowed, getDailyNotePath } from '../handlerHelpers';
import type { ToolArguments, ToolHandlerContext, ToolResult } from '../toolTypes';
import type { PathGuard } from '../pathGuard';
import {
	getRejectionResult,
	getValidatedPathAndFile,
	safeModifyFile,
	safeCreateFile,
	safeActionFile,
} from './utils/writeHandlerUtils';
import { applyHeadingEdit, type HeadingInsertPosition } from '../../../../shared/utils/headingUtils';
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
	let exactPath: string;
	try {
		exactPath = await getDailyNotePath(ctx.plugin.app, date);
	} catch (err) {
		return {
			isError: true,
			content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }],
		};
	}
	const { file: abstractFile } = findDailyNoteFileForExactPath(ctx.plugin.app, exactPath, {
		matchMode: 'unique',
	});
	const targetPath = abstractFile ? abstractFile.path : exactPath;
	const blocked = blockIfPathNotAllowed(targetPath, ctx, pathGuard);
	if (blocked) return blocked;

	const newContent = getStringArg(args, 'content');

	if (newContent.length > ctx.limitAppend) {
		return { isError: true, content: [{ type: 'text', text: t('mcpServerTools.append_to_note.tooLong', { limit: ctx.limitAppend }) }] };
	}

	const heading = getStringOptArg(args, 'heading')?.trim() ?? '';
	const rawPosition = getStringOptArg(args, 'position');
	if (heading && rawPosition && rawPosition !== 'end' && rawPosition !== 'start') {
		return {
			isError: true,
			content: [{ type: 'text', text: `Invalid position "${rawPosition}". Expected "end" or "start".` }],
		};
	}
	const position: 'end' | 'start' = rawPosition === 'start' ? 'start' : 'end';

	if (abstractFile instanceof TFile) {
		const currentContent = await ctx.plugin.app.vault.read(abstractFile);
		let proposedContent: string;
		if (heading) {
			const editResult = applyHeadingEdit(currentContent, {
				heading,
				insertContent: newContent,
				position,
				createIfMissing: true,
			});
			if (!editResult.ok) {
				return { isError: true, content: [{ type: 'text', text: editResult.message }] };
			}
			proposedContent = editResult.proposedContent;
		} else {
			proposedContent = currentContent + '\n' + newContent;
		}
		if (proposedContent.length > MCP_MAX_FILE_LENGTH) {
			return { isError: true, content: [{ type: 'text', text: t('mcpServerTools.append_to_daily_note.maxLengthExceeded') }] };
		}

		return safeModifyFile(
			targetPath,
			abstractFile,
			currentContent,
			proposedContent,
			t('mcpServerTools.append_to_daily_note.successAppend', { path: targetPath }),
			ctx,
			pathGuard
		);
	} else {
		let initialContent = newContent;
		if (heading) {
			const editResult = applyHeadingEdit('', {
				heading,
				insertContent: newContent,
				position,
				createIfMissing: true,
			});
			if (!editResult.ok) {
				return { isError: true, content: [{ type: 'text', text: editResult.message }] };
			}
			initialContent = editResult.proposedContent;
		}
		return safeCreateFile(
			targetPath,
			initialContent,
			t('mcpServerTools.append_to_daily_note.successCreate', { path: targetPath }),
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

const FORBIDDEN_FRONTMATTER_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/** 프론트매터 입력 값을 적절한 JS/YAML 타입으로 변환하되 선행 0 ID 문자열은 보존합니다. */
function parseFrontmatterValue(rawValue: unknown): unknown {
	if (typeof rawValue !== 'string') {
		return rawValue;
	}
	const trimmed = rawValue.trim();
	if (trimmed === 'null') return null;
	if (trimmed === 'true') return true;
	if (trimmed === 'false') return false;
	if ((trimmed.startsWith('[') && trimmed.endsWith(']')) || (trimmed.startsWith('{') && trimmed.endsWith('}'))) {
		try {
			return JSON.parse(trimmed);
		} catch {
			return rawValue;
		}
	}
	// 선행 0이 붙은 식별자 문자열(예: "00123", "01")은 문자열로 유지
	if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(trimmed)) {
		const n = Number(trimmed);
		if (Number.isFinite(n)) return n;
	}
	return rawValue;
}

/** 승인 모달 및 처리에 사용할 단일 프론트매터 변경 항목을 정규화합니다. */
function buildFrontmatterEntry(key: string, rawValue: unknown, forceDelete = false) {
	const parsedValue = forceDelete ? null : parseFrontmatterValue(rawValue);
	const isDeleting = forceDelete || rawValue === null || parsedValue === null;
	const displayValue = isDeleting
		? '(deleted)'
		: typeof parsedValue === 'object' && parsedValue !== null
			? JSON.stringify(parsedValue)
			: String(parsedValue ?? '');
	return { key, parsedValue, isDeleting, displayValue };
}

export const updateFrontmatterHandler = async (
	args: ToolArguments,
	ctx: ToolHandlerContext,
	pathGuard: PathGuard,
): Promise<ToolResult> => {
	interface NormalizedUpdateEntry {
		key: string;
		parsedValue: unknown;
		isDeleting: boolean;
		displayValue: string;
	}

	const entries: NormalizedUpdateEntry[] = [];

	if (args.updates !== undefined) {
		if (typeof args.updates !== 'object' || args.updates === null || Array.isArray(args.updates)) {
			return { isError: true, content: [{ type: 'text', text: 'updates parameter must be a non-empty object.' }] };
		}
		const rawEntries = Object.entries(args.updates as Record<string, unknown>);
		if (rawEntries.length === 0) {
			return { isError: true, content: [{ type: 'text', text: 'updates parameter must be a non-empty object.' }] };
		}
		for (const [rawKey, rawVal] of rawEntries) {
			const cleanKey = rawKey.trim();
			if (!cleanKey) {
				return { isError: true, content: [{ type: 'text', text: 'Frontmatter key cannot be empty.' }] };
			}
			if (FORBIDDEN_FRONTMATTER_KEYS.has(cleanKey)) {
				return { isError: true, content: [{ type: 'text', text: `Invalid frontmatter key: ${cleanKey}` }] };
			}
			if (rawVal === undefined) {
				return { isError: true, content: [{ type: 'text', text: `value parameter is required for key: ${cleanKey}` }] };
			}
			entries.push(buildFrontmatterEntry(cleanKey, rawVal));
		}
	} else {
		const key = getStringArg(args, 'key').trim();
		if (!key) {
			return { isError: true, content: [{ type: 'text', text: 'Either updates object or key parameter is required.' }] };
		}
		if (FORBIDDEN_FRONTMATTER_KEYS.has(key)) {
			return { isError: true, content: [{ type: 'text', text: `Invalid frontmatter key: ${key}` }] };
		}
		if (args.value === undefined && args.deleteKey !== true) {
			return { isError: true, content: [{ type: 'text', text: 'value parameter is required.' }] };
		}
		const forceDelete = args.deleteKey === true || args.value === null;
		entries.push(buildFrontmatterEntry(key, args.value, forceDelete));
	}

	const { path, file, errorResult } = getValidatedPathAndFile(args, ctx, pathGuard);
	if (errorResult) return errorResult;

	const approvalEntries = entries.map((e) => ({
		key: e.key,
		value: e.displayValue,
		deleted: e.isDeleting,
	}));
	const approvalMetadata: Record<string, unknown> =
		approvalEntries.length === 1
			? { key: approvalEntries[0].key, value: approvalEntries[0].value, entries: approvalEntries }
			: {
					key: approvalEntries.map((e) => e.key).join(', '),
					value: approvalEntries.map((e) => `${e.key}: ${e.value}`).join(', '),
					entries: approvalEntries,
				};

	return safeActionFile(
		'frontmatter',
		path,
		approvalMetadata,
		async () => {
			await ctx.plugin.app.fileManager.processFrontMatter(file!, (fm) => {
				const record = fm as Record<string, unknown>;
				for (const entry of entries) {
					if (entry.isDeleting) {
						delete record[entry.key];
					} else {
						record[entry.key] = entry.parsedValue;
					}
				}
			});
			if (entries.length === 1) {
				const single = entries[0];
				return single.isDeleting
					? `Successfully removed frontmatter key ${single.key} from ${path}`
					: `Successfully updated frontmatter key ${single.key} in ${path}`;
			}
			const updatedKeys = entries.map((e) => e.key).join(', ');
			return `Successfully updated ${entries.length} frontmatter keys (${updatedKeys}) in ${path}`;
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

const VALID_HEADING_POSITIONS = new Set<HeadingInsertPosition>(['end', 'start', 'replace']);

/**
 * 노트의 특정 헤딩(#) 섹션 아래에 내용을 삽입하거나 섹션 본문을 교체합니다.
 */
export const insertUnderHeadingHandler = async (
	args: ToolArguments,
	ctx: ToolHandlerContext,
	pathGuard: PathGuard,
): Promise<ToolResult> => {
	const heading = getStringArg(args, 'heading').trim();
	if (!heading) {
		return { isError: true, content: [{ type: 'text', text: 'heading parameter is required.' }] };
	}

	if (typeof args.content !== 'string') {
		return { isError: true, content: [{ type: 'text', text: 'content parameter is required.' }] };
	}
	const insertContent = args.content;
	if (insertContent.length > ctx.limitAppend) {
		return { isError: true, content: [{ type: 'text', text: t('mcpServerTools.append_to_note.tooLong', { limit: ctx.limitAppend }) }] };
	}

	const rawPosition = getStringOptArg(args, 'position');
	const position: HeadingInsertPosition = rawPosition ? (rawPosition as HeadingInsertPosition) : 'end';
	if (!VALID_HEADING_POSITIONS.has(position)) {
		return { isError: true, content: [{ type: 'text', text: `Invalid position "${rawPosition}". Expected "end", "start", or "replace".` }] };
	}

	const rawOccurrence = getNumberArg(args, 'occurrence');
	const occurrence = rawOccurrence !== undefined ? Math.floor(rawOccurrence) : undefined;
	const createIfMissing = Boolean(args.createIfMissing);
	const rawHeadingLevel = getNumberArg(args, 'headingLevel');
	const headingLevel = rawHeadingLevel !== undefined ? Math.floor(rawHeadingLevel) : undefined;

	const { path, file, errorResult } = getValidatedPathAndFile(args, ctx, pathGuard);
	if (errorResult) return errorResult;

	const currentContent = await ctx.plugin.app.vault.read(file!);
	const editResult = applyHeadingEdit(currentContent, {
		heading,
		insertContent,
		position,
		occurrence,
		createIfMissing,
		headingLevel,
	});

	if (!editResult.ok) {
		return { isError: true, content: [{ type: 'text', text: editResult.message }] };
	}

	if (editResult.proposedContent.length > MCP_MAX_FILE_LENGTH) {
		return { isError: true, content: [{ type: 'text', text: t('mcpServerTools.append_to_note.maxLengthExceeded') }] };
	}

	const actionDesc = editResult.createdHeading
		? `Created heading "${editResult.matchedHeading}" and inserted content in ${path}`
		: `Successfully updated section "${editResult.matchedHeading}" in ${path}`;

	return safeModifyFile(
		path,
		file!,
		currentContent,
		editResult.proposedContent,
		actionDesc,
		ctx,
		pathGuard,
	);
};

const TASK_LINE_REGEX = /^([\t ]*[-*+]\s+\[)([ xX])(\]\s+)(.*)$/;

/**
 * 노트의 특정 라인(1-based)에 있는 마크다운 태스크([ ] ↔ [x]) 상태를 토글하거나 지정 상태로 변경합니다.
 */
export const toggleTaskHandler = async (
	args: ToolArguments,
	ctx: ToolHandlerContext,
	pathGuard: PathGuard,
): Promise<ToolResult> => {
	const rawLine = getNumberArg(args, 'line');
	if (rawLine === undefined || !Number.isInteger(rawLine) || rawLine < 1) {
		return { isError: true, content: [{ type: 'text', text: 'line parameter must be a positive 1-indexed integer.' }] };
	}

	if (args.completed !== undefined && typeof args.completed !== 'boolean') {
		return { isError: true, content: [{ type: 'text', text: 'completed parameter must be a boolean if provided.' }] };
	}
	const desiredCompleted = typeof args.completed === 'boolean' ? args.completed : undefined;
	const expectedText = getStringOptArg(args, 'expectedText')?.trim();

	const { path, file, errorResult } = getValidatedPathAndFile(args, ctx, pathGuard);
	if (errorResult) return errorResult;

	const currentContent = await ctx.plugin.app.vault.read(file!);
	const eol = currentContent.includes('\r\n') ? '\r\n' : '\n';
	const lines = currentContent.split(/\r?\n/);

	if (rawLine > lines.length) {
		return {
			isError: true,
			content: [{ type: 'text', text: `Line ${rawLine} is out of range in ${path} (total lines: ${lines.length}).` }],
		};
	}

	const targetLine = lines[rawLine - 1];
	const match = TASK_LINE_REGEX.exec(targetLine);
	if (!match) {
		const preview = targetLine.trim().slice(0, 80);
		return {
			isError: true,
			content: [{ type: 'text', text: `Line ${rawLine} in ${path} is not a markdown task checkbox: "${preview}"` }],
		};
	}

	const taskText = match[4];
	if (expectedText && !taskText.toLowerCase().includes(expectedText.toLowerCase())) {
		return {
			isError: true,
			content: [{
				type: 'text',
				text: `Line ${rawLine} in ${path} does not match expectedText "${expectedText}". Actual task: "${taskText.trim()}"`,
			}],
		};
	}

	const currentCompleted = match[2].toLowerCase() === 'x';
	const nextCompleted = desiredCompleted !== undefined ? desiredCompleted : !currentCompleted;

	// 요청한 목표 상태와 이미 같으면 불필요한 승인 팝업 없이 멱등적으로 성공 반환
	if (nextCompleted === currentCompleted) {
		return {
			content: [{
				type: 'text',
				text: `Task at ${path}:${rawLine} is already ${currentCompleted ? 'completed' : 'uncompleted'}.`,
			}],
		};
	}

	const updatedLines = [...lines];
	updatedLines[rawLine - 1] = `${match[1]}${nextCompleted ? 'x' : ' '}${match[3]}${taskText}`;
	const proposedContent = updatedLines.join(eol);

	return safeModifyFile(
		path,
		file!,
		currentContent,
		proposedContent,
		`Successfully marked task at ${path}:${rawLine} as ${nextCompleted ? 'completed' : 'uncompleted'}.`,
		ctx,
		pathGuard,
	);
};
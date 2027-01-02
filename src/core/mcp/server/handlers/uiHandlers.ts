import { MarkdownView, Notice, TFile } from 'obsidian';
import type { ToolArguments, ToolResult, ToolHandlerContext } from '../toolTypes';
import type { PathGuard } from '../pathGuard';
import { isSensitiveConfigPath } from '../../../../shared/utils/exclusions';
import { sanitizeFilePath } from '../../../../shared/utils/fileUtils';
import { applyReadLimit, blockIfPathNotAllowed, getNumberArg } from '../handlerHelpers';
import { revealLeafOnMobile } from '../../../../shared/utils/workspaceNavUtils';

export async function showNoticeHandler(args: ToolArguments): Promise<ToolResult> {
	const message = typeof args.message === 'string' ? args.message : String(args.message ?? '');
	const duration = typeof args.duration === 'number' && args.duration > 0 ? args.duration : undefined;

	if (!message.trim()) {
		return {
			isError: true,
			content: [{ type: 'text', text: 'Message for notice is missing.' }],
		};
	}

	new Notice(message, duration);

	return {
		content: [{ type: 'text', text: 'Notice shown.' }],
	};
}

export async function openNoteHandler(
	args: ToolArguments,
	ctx: ToolHandlerContext,
	pathGuard: PathGuard,
): Promise<ToolResult> {
	const rawPath = typeof args.path === 'string' ? args.path : '';
	if (!rawPath.trim()) {
		return { isError: true, content: [{ type: 'text', text: 'path parameter is required.' }] };
	}

	let path = sanitizeFilePath(rawPath, false, ctx.plugin.app);
	let file = ctx.plugin.app.vault.getAbstractFileByPath(path);
	if (!(file instanceof TFile) && !path.toLowerCase().endsWith('.md')) {
		const mdPath = `${path}.md`;
		const mdFile = ctx.plugin.app.vault.getAbstractFileByPath(mdPath);
		if (mdFile instanceof TFile) {
			path = mdPath;
			file = mdFile;
		}
	}

	const blocked = blockIfPathNotAllowed(path, ctx, pathGuard);
	if (blocked) return blocked;

	if (!(file instanceof TFile)) {
		return { isError: true, content: [{ type: 'text', text: `File not found: ${path}` }] };
	}

	const newTab = Boolean(args.newTab);
	if (!newTab && typeof ctx.plugin.app.workspace.getLeavesOfType === 'function') {
		const leaves = ctx.plugin.app.workspace.getLeavesOfType('markdown');
		for (const l of leaves) {
			const view = l.view as { file?: { path?: string } };
			if (view.file?.path === file.path) {
				ctx.plugin.app.workspace.setActiveLeaf(l, { focus: true });
				await revealLeafOnMobile(ctx.plugin.app.workspace, l);
				return {
					content: [{ type: 'text', text: `Focused note "${path}" in existing editor leaf.` }],
				};
			}
		}
	}

	const leaf = ctx.plugin.app.workspace.getLeaf(newTab ? 'tab' : false);
	await leaf.openFile(file);
	ctx.plugin.app.workspace.setActiveLeaf(leaf, { focus: true });
	await revealLeafOnMobile(ctx.plugin.app.workspace, leaf);

	return {
		content: [{ type: 'text', text: `Opened note "${path}" in editor.` }],
	};
}

/**
 * 현재 Obsidian 에디터의 활성 파일, 커서 위치(1-based), 선택 텍스트, 열린 탭, 최근 열람 파일 목록을 반환합니다.
 */
export async function getEditorContextHandler(
	args: ToolArguments,
	ctx: ToolHandlerContext,
	pathGuard: PathGuard,
): Promise<ToolResult> {
	const includeRecentFiles = args.includeRecentFiles !== false;
	const rawMaxSelection = getNumberArg(args, 'maxSelectionChars');
	const maxSelectionChars =
		rawMaxSelection !== undefined && rawMaxSelection > 0
			? Math.min(Math.max(Math.floor(rawMaxSelection), 100), 20000)
			: 4000;

	const workspace = ctx.plugin.app.workspace;
	const configDir = ctx.plugin.app?.vault?.configDir;
	const activeFile = workspace?.getActiveFile?.() ?? workspace?.activeEditor?.file ?? null;

	let activeFilePath: string | null = null;
	let activeFileRestricted = false;
	let cursor: { line: number; ch: number } | null = null;
	let selection = '';
	let selectionTruncated = false;
	let selectionRange: {
		from: { line: number; ch: number };
		to: { line: number; ch: number };
	} | null = null;

	if (activeFile) {
		if (isSensitiveConfigPath(activeFile.path, configDir)) {
			// 민감 설정·숨김 파일은 파일 경로와 선택 영역 모두 노출하지 않음
			activeFileRestricted = true;
		} else {
			activeFilePath = activeFile.path;
			const activeEditor = workspace?.activeEditor?.editor;
			const activeView =
				typeof workspace?.getActiveViewOfType === 'function'
					? workspace.getActiveViewOfType(MarkdownView)
					: null;
			const editor = activeEditor ?? activeView?.editor ?? null;

			if (editor) {
				if (typeof editor.getCursor === 'function') {
					const pos = editor.getCursor();
					if (pos && typeof pos.line === 'number' && typeof pos.ch === 'number') {
						cursor = { line: pos.line + 1, ch: pos.ch };
					}
				}
				if (typeof editor.getSelection === 'function') {
					const rawSel = editor.getSelection() ?? '';
					if (rawSel.length > maxSelectionChars) {
						selection = rawSel.slice(0, maxSelectionChars);
						selectionTruncated = true;
					} else {
						selection = rawSel;
					}
					if (rawSel.length > 0 && typeof editor.getCursor === 'function') {
						const from = editor.getCursor('from');
						const to = editor.getCursor('to');
						if (from && to && typeof from.line === 'number' && typeof to.line === 'number') {
							selectionRange = {
								from: { line: from.line + 1, ch: from.ch },
								to: { line: to.line + 1, ch: to.ch },
							};
						}
					}
				}
			}
		}
	}

	const openTabsSet = new Set<string>();
	if (typeof workspace?.getLeavesOfType === 'function') {
		for (const leaf of workspace.getLeavesOfType('markdown')) {
			const view = leaf.view as { file?: { path?: string } } | undefined;
			const tabPath = view?.file?.path;
			if (tabPath && pathGuard.isAgentPathAllowed(tabPath, ctx.plugin)) {
				openTabsSet.add(tabPath);
			}
		}
	}

	const recentFiles: string[] = [];
	if (includeRecentFiles && typeof workspace?.getLastOpenFiles === 'function') {
		const seen = new Set<string>();
		for (const p of workspace.getLastOpenFiles()) {
			if (!p || seen.has(p)) continue;
			seen.add(p);
			if (!pathGuard.isAgentPathAllowed(p, ctx.plugin)) continue;
			if (ctx.plugin.app.vault.getAbstractFileByPath(p) instanceof TFile) {
				recentFiles.push(p);
				if (recentFiles.length >= 20) break;
			}
		}
	}

	const payload = {
		activeFile: activeFilePath,
		...(activeFileRestricted ? { activeFileRestricted: true } : {}),
		cursor,
		selection,
		...(selectionTruncated ? { selectionTruncated: true } : {}),
		selectionRange,
		openTabs: Array.from(openTabsSet),
		...(includeRecentFiles ? { recentFiles } : {}),
	};

	return {
		content: [{ type: 'text', text: applyReadLimit(JSON.stringify(payload, null, 2), ctx.limitRead) }],
	};
}

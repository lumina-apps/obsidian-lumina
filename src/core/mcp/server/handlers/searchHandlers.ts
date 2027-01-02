import { TFile, normalizePath } from 'obsidian';
import { t } from '../../../../shared/locales/helpers';
import { sanitizeFilePath } from '../../../../shared/utils/fileUtils';
import { applyReadLimit, getStringArg, getStringOptArg, getNumberArg, blockIfPathNotAllowed, getNormalizedFileTags, fileMatchesTags } from '../handlerHelpers';
import type { ToolArguments, ToolHandlerContext, ToolResult } from '../toolTypes';
import type { PathGuard } from '../pathGuard';

export const searchNotesHandler = async (
	args: ToolArguments,
	ctx: ToolHandlerContext,
	pathGuard: PathGuard,
): Promise<ToolResult> => {
	const rawQuery = getStringArg(args, 'query');
	const query = rawQuery.trim().toLowerCase();
	const rawTags = Array.isArray(args.tags)
		? (args.tags as unknown[])
		: typeof args.tags === 'string' && args.tags.trim()
			? [args.tags]
			: [];
	const tags = rawTags.map(t => String(t).trim()).filter(Boolean);
	const files = ctx.plugin.app.vault.getMarkdownFiles();
	const results: string[] = [];

	if (!query && tags.length === 0) {
		return { isError: true, content: [{ type: 'text', text: 'Either query or tags must be provided.' }] };
	}

	for (const file of files) {
		// 제외된 경로는 검색 대상에서 제외
		if (!pathGuard.isAgentPathAllowed(file.path, ctx.plugin)) {
			continue;
		}

		if (tags.length > 0) {
			const cache = ctx.plugin.app.metadataCache.getFileCache(file);
			const fileTags = getNormalizedFileTags(cache);
			if (!fileMatchesTags(fileTags, tags)) continue;
		}

		const content = await ctx.plugin.app.vault.read(file);
		const lowerContent = content.toLowerCase();

		const fileSnippets: string[] = [];
		if (query) {
			let pos = 0;
			const maxSnippetsPerFile = 3;
			while (pos < lowerContent.length && fileSnippets.length < maxSnippetsPerFile) {
				const index = lowerContent.indexOf(query, pos);
				if (index === -1) break;

				const start = Math.max(0, index - ctx.snippetLen);
				const end = Math.min(content.length, index + query.length + ctx.snippetLen);
				let snippet = content.substring(start, end).replace(/\n/g, ' ');
				if (start > 0) snippet = '...' + snippet;
				if (end < content.length) snippet = snippet + '...';

				fileSnippets.push(snippet);
				pos = Math.max(index + query.length, end);
			}
		} else {
			// query 없이 tags만 매칭된 경우 파일 서두 스니펫 제공
			const previewLen = ctx.snippetLen * 2;
			let snippet = content.substring(0, previewLen).replace(/\n/g, ' ');
			if (content.length > previewLen) snippet += '...';
			fileSnippets.push(snippet);
		}

		if (fileSnippets.length > 0) {
			results.push(`[${file.path}]\n${fileSnippets.join('\n')}\n`);
			if (results.length >= ctx.maxResults) break;
		}
	}
	return {
		content: [
			{
				type: 'text',
				text:
					results.length > 0
						? t('mcpServerTools.search_notes.foundPrefix', { max: ctx.maxResults }) + results.join('\n')
						: t('mcpServerTools.search_notes.noResults'),
			},
		],
	};
};

type ListNotesSortBy = 'name' | 'mtime' | 'ctime' | 'recent';
type SortOrder = 'asc' | 'desc';

export const listNotesHandler = async (
	args: ToolArguments,
	ctx: ToolHandlerContext,
	pathGuard: PathGuard,
): Promise<ToolResult> => {
	const folderPath = getStringOptArg(args, 'path');
	const recursive = args.recursive !== false;
	const rawSortBy = getStringOptArg(args, 'sortBy');
	const sortBy: ListNotesSortBy =
		rawSortBy === 'mtime' || rawSortBy === 'ctime' || rawSortBy === 'name' || rawSortBy === 'recent'
			? rawSortBy
			: 'name';
	const rawSortOrder = getStringOptArg(args, 'sortOrder');
	const defaultOrder: SortOrder = sortBy === 'name' ? 'asc' : 'desc';
	const sortOrder: SortOrder =
		rawSortOrder === 'asc' || rawSortOrder === 'desc' ? rawSortOrder : defaultOrder;
	const rawLimit = getNumberArg(args, 'limit');
	const limit = rawLimit !== undefined && rawLimit > 0 ? Math.min(Math.floor(rawLimit), 1000) : undefined;

	const allFiles: TFile[] = ctx.plugin.app.vault.getMarkdownFiles();

	let filteredFiles: TFile[] = allFiles;
	let displayPath = '';

	if (folderPath) {
		const normalized = normalizePath(folderPath);
		displayPath = ` in ${normalized}`;
		const prefix = `${normalized}/`;
		filteredFiles = allFiles.filter((f: TFile) => {
			const filePath = f.path;
			if (filePath === normalized) return true;
			if (!filePath.startsWith(prefix)) return false;
			return recursive ? true : !filePath.slice(prefix.length).includes('/');
		});
	} else if (!recursive) {
		filteredFiles = allFiles.filter((f: TFile) => !f.path.includes('/'));
	}

	// 제외된 경로 필터링 (화이트리스트 하위 폴더 보호를 위해 파일 단위로 검사)
	filteredFiles = filteredFiles.filter((f: TFile) => pathGuard.isAgentPathAllowed(f.path, ctx.plugin));

	if (filteredFiles.length === 0) {
		return { content: [{ type: 'text', text: t('mcpServerTools.list_notes.noNotes', { path: displayPath }) }] };
	}

	// sortBy === 'recent'일 때 최근 열람 이력 순위 맵 구성 (0이 가장 최근)
	const recentRankMap = new Map<string, number>();
	if (sortBy === 'recent' && typeof ctx.plugin.app.workspace?.getLastOpenFiles === 'function') {
		const lastOpen = ctx.plugin.app.workspace.getLastOpenFiles();
		lastOpen.forEach((filePath, idx) => {
			if (!recentRankMap.has(filePath)) {
				recentRankMap.set(filePath, idx);
			}
		});
	}

	const dir = sortOrder === 'asc' ? 1 : -1;
	const sortedFiles = [...filteredFiles].sort((a: TFile, b: TFile) => {
		if (sortBy === 'recent') {
			const rankA = recentRankMap.get(a.path);
			const rankB = recentRankMap.get(b.path);
			if (rankA !== undefined && rankB !== undefined) {
				if (rankA !== rankB) return sortOrder === 'desc' ? rankA - rankB : rankB - rankA;
			} else if (rankA !== undefined) {
				return -1;
			} else if (rankB !== undefined) {
				return 1;
			} else {
				const mtimeDiff = (a.stat?.mtime ?? 0) - (b.stat?.mtime ?? 0);
				if (mtimeDiff !== 0) return mtimeDiff * dir;
			}
		} else if (sortBy === 'mtime') {
			const diff = (a.stat?.mtime ?? 0) - (b.stat?.mtime ?? 0);
			if (diff !== 0) return diff * dir;
		} else if (sortBy === 'ctime') {
			const diff = (a.stat?.ctime ?? 0) - (b.stat?.ctime ?? 0);
			if (diff !== 0) return diff * dir;
		} else {
			if (a.path !== b.path) return (a.path < b.path ? -1 : 1) * dir;
			return 0;
		}
		return a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
	});

	const totalCount = sortedFiles.length;
	const displayFiles = limit !== undefined ? sortedFiles.slice(0, limit) : sortedFiles;
	const fileList = displayFiles.map((f: TFile) => f.path).join('\n');
	const limitSuffix = displayFiles.length < totalCount ? `\n\n(showing ${displayFiles.length} of ${totalCount} notes)` : '';
	const result = t('mcpServerTools.list_notes.listPrefix', { path: displayPath, count: totalCount }) + fileList + limitSuffix;
	return { content: [{ type: 'text', text: applyReadLimit(result, ctx.limitRead) }] };
};

export const listTagsHandler = async (
	_args: ToolArguments,
	ctx: ToolHandlerContext,
	pathGuard: PathGuard,
): Promise<ToolResult> => {
	// PathGuard로 허용된 마크다운 파일만 순회해 제외 폴더/채팅 히스토리 태그 노출 방지
	const files = ctx.plugin.app.vault.getMarkdownFiles();
	const tagCounts = new Map<string, number>();

	for (const file of files) {
		if (!pathGuard.isAgentPathAllowed(file.path, ctx.plugin)) continue;
		const cache = ctx.plugin.app.metadataCache.getFileCache(file);
		const fileTags = getNormalizedFileTags(cache);
		for (const tag of fileTags) {
			tagCounts.set(tag, (tagCounts.get(tag) ?? 0) + 1);
		}
	}

	if (tagCounts.size === 0) {
		return { content: [{ type: 'text', text: 'No tags found in the vault.' }] };
	}

	const tagsList = Array.from(tagCounts.entries())
		.map(([tag, count]) => `${tag} (${count})`)
		.sort((a, b) => a.localeCompare(b));
	const result = `Tags in vault:\n${tagsList.join('\n')}`;
	return { content: [{ type: 'text', text: applyReadLimit(result, ctx.limitRead) }] };
};

const BINARY_EXTENSIONS = new Set([
	'png', 'jpg', 'jpeg', 'gif', 'bmp', 'webp', 'svg', 'pdf',
	'mp3', 'mp4', 'wav', 'ogg', 'zip', 'tar', 'gz', 'wasm', 'ico'
]);

const MAX_REGEX_LENGTH = 300;
const MAX_GLOB_LENGTH = 300;
const MAX_GLOB_DOUBLESTARS = 5;
const MAX_SEARCH_DURATION_MS = 5000;

interface QuantifierMatch {
	isRepeatable: boolean;
	nextIndex: number;
}

/** 주어진 인덱스에서 정규식 수량자(*, +, ?, {m,n})를 파싱합니다. */
function readQuantifierAt(pattern: string, idx: number): QuantifierMatch | null {
	if (idx >= pattern.length) return null;
	const ch = pattern[idx];

	let isRepeatable: boolean;
	let nextIdx: number;

	if (ch === '*' || ch === '+') {
		isRepeatable = true;
		nextIdx = idx + 1;
	} else if (ch === '?') {
		isRepeatable = false;
		nextIdx = idx + 1;
	} else if (ch === '{') {
		const braceMatch = /^\{(\d+)(?:,(\d*))?\}/.exec(pattern.slice(idx));
		if (!braceMatch) return null;
		const minVal = Number(braceMatch[1]);
		const maxRaw = braceMatch[2];
		if (maxRaw === undefined) {
			isRepeatable = minVal > 1;
		} else if (maxRaw === '') {
			isRepeatable = true;
		} else {
			isRepeatable = Number(maxRaw) > 1;
		}
		nextIdx = idx + braceMatch[0].length;
	} else {
		return null;
	}

	// 비탐욕(?) 또는 소유(+) 수식어 건너뛰기
	if (nextIdx < pattern.length && (pattern[nextIdx] === '?' || pattern[nextIdx] === '+')) {
		nextIdx += 1;
	}
	return { isRepeatable, nextIndex: nextIdx };
}

/**
 * 문자 클래스([...])와 이스케이프(\x)를 제외한 구조에서
 * 중첩 수량자(catastrophic backtracking 위험 패턴)가 있는지 검사합니다.
 */
export function hasNestedQuantifier(pattern: string): boolean {
	let inCharClass = false;
	const groupStack: Array<{ hasQuantifier: boolean }> = [{ hasQuantifier: false }];

	let i = 0;
	while (i < pattern.length) {
		const ch = pattern[i];

		// 이스케이프 문자 건너뛰기
		if (ch === '\\') {
			i += 2;
			continue;
		}

		if (inCharClass) {
			if (ch === ']') {
				inCharClass = false;
			}
			i += 1;
			continue;
		}

		if (ch === '[') {
			inCharClass = true;
			i += 1;
			continue;
		}

		if (ch === '(') {
			groupStack.push({ hasQuantifier: false });
			i += 1;
			continue;
		}

		if (ch === ')') {
			const closed = groupStack.length > 1 ? groupStack.pop()! : { hasQuantifier: false };
			const q = readQuantifierAt(pattern, i + 1);
			if (q) {
				if (closed.hasQuantifier && q.isRepeatable) {
					return true;
				}
				if (closed.hasQuantifier || q.isRepeatable) {
					groupStack[groupStack.length - 1].hasQuantifier = true;
				}
				i = q.nextIndex;
			} else {
				if (closed.hasQuantifier) {
					groupStack[groupStack.length - 1].hasQuantifier = true;
				}
				i += 1;
			}
			continue;
		}

		const q = readQuantifierAt(pattern, i);
		if (q) {
			if (q.isRepeatable) {
				groupStack[groupStack.length - 1].hasQuantifier = true;
			}
			i = q.nextIndex;
			continue;
		}

		i += 1;
	}

	return false;
}

export function globToRegex(pattern: string): RegExp {
	if (pattern.length > MAX_GLOB_LENGTH) {
		throw new Error(`Glob pattern is too long (max ${MAX_GLOB_LENGTH} characters).`);
	}
	let p = pattern.replace(/\\/g, '/').replace(/\*{3,}/g, '**');
	while (p.includes('**/**')) {
		p = p.replace(/\*\*\/\*\*/g, '**');
	}
	const doubleStarCount = (p.match(/\*\*/g) ?? []).length;
	if (doubleStarCount > MAX_GLOB_DOUBLESTARS) {
		throw new Error(`Glob pattern contains too many "**" wildcards (max ${MAX_GLOB_DOUBLESTARS}).`);
	}

	let regexStr = '';
	let i = 0;
	while (i < p.length) {
		const c = p[i];
		if (c === '*' && p[i + 1] === '*') {
			if (p[i + 2] === '/') {
				regexStr += '(?:.*/)?';
				i += 3;
			} else {
				regexStr += '.*';
				i += 2;
			}
		} else if (c === '*') {
			regexStr += '[^/]*';
			i += 1;
		} else if (c === '?') {
			regexStr += '[^/]';
			i += 1;
		} else {
			if ('[()+^${}|.\\/]'.includes(c)) {
				regexStr += '\\' + c;
			} else {
				regexStr += c;
			}
			i += 1;
		}
	}
	return new RegExp(`^${regexStr}$`, 'i');
}

export const grepSearchHandler = async (
	args: ToolArguments,
	ctx: ToolHandlerContext,
	pathGuard: PathGuard,
): Promise<ToolResult> => {
	const rawQuery = getStringArg(args, 'query');
	if (!rawQuery) {
		return { isError: true, content: [{ type: 'text', text: 'query parameter is required.' }] };
	}

	const isRegex = Boolean(args.isRegex);
	const caseInsensitive = args.caseInsensitive !== false;
	const folderScope = getStringOptArg(args, 'path');
	const maxResults = typeof args.maxResults === 'number' && args.maxResults > 0 ? Math.min(args.maxResults, 200) : 50;

	let matcher: RegExp;
	try {
		if (isRegex) {
			if (rawQuery.length > MAX_REGEX_LENGTH) {
				return {
					isError: true,
					content: [{ type: 'text', text: `Regex pattern is too long (max ${MAX_REGEX_LENGTH} characters).` }],
				};
			}
			if (hasNestedQuantifier(rawQuery)) {
				return {
					isError: true,
					content: [{ type: 'text', text: 'Unsafe regex pattern rejected (nested quantifiers may cause catastrophic backtracking).' }],
				};
			}
			matcher = new RegExp(rawQuery, caseInsensitive ? 'i' : '');
		} else {
			const escaped = rawQuery.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
			matcher = new RegExp(escaped, caseInsensitive ? 'i' : '');
		}
	} catch (err) {
		return { isError: true, content: [{ type: 'text', text: `Invalid regex pattern: ${err instanceof Error ? err.message : String(err)}` }] };
	}

	const allFiles = ctx.plugin.app.vault.getFiles();
	let targetFiles = allFiles;
	if (folderScope) {
		const normalized = normalizePath(folderScope);
		targetFiles = allFiles.filter((f) => f.path === normalized || f.path.startsWith(normalized + '/'));
	}

	targetFiles = targetFiles.filter((f) => pathGuard.isAgentPathAllowed(f.path, ctx.plugin));

	const startedAt = Date.now();
	let timedOut = false;
	const matches: string[] = [];
	for (const file of targetFiles) {
		if (Date.now() - startedAt > MAX_SEARCH_DURATION_MS) {
			timedOut = true;
			break;
		}
		const ext = file.extension?.toLowerCase() ?? '';
		if (BINARY_EXTENSIONS.has(ext)) continue;

		try {
			const content = await ctx.plugin.app.vault.read(file);
			const lines = content.split(/\r?\n/);
			for (let i = 0; i < lines.length; i++) {
				if (i > 0 && i % 1000 === 0 && Date.now() - startedAt > MAX_SEARCH_DURATION_MS) {
					timedOut = true;
					break;
				}
				if (matcher.test(lines[i])) {
					matches.push(`${file.path}:${i + 1}: ${lines[i].trimEnd()}`);
					if (matches.length >= maxResults) break;
				}
			}
		} catch {
			// 읽기 불가 파일 무시
		}
		if (timedOut || matches.length >= maxResults) break;
	}

	if (matches.length === 0) {
		const msg = timedOut
			? `Search timed out after ${MAX_SEARCH_DURATION_MS}ms with no matches for query: "${rawQuery}"`
			: `No matches found for query: "${rawQuery}"`;
		return { content: [{ type: 'text', text: msg }] };
	}

	const suffix = timedOut ? `\n\n[Search stopped early after ${MAX_SEARCH_DURATION_MS}ms timeout]` : '';
	const resultText = `Found ${matches.length} matches (capped at ${maxResults}):\n\n` + matches.join('\n') + suffix;
	return { content: [{ type: 'text', text: applyReadLimit(resultText, ctx.limitRead) }] };
};

export const globFilesHandler = async (
	args: ToolArguments,
	ctx: ToolHandlerContext,
	pathGuard: PathGuard,
): Promise<ToolResult> => {
	const rawPattern = getStringArg(args, 'pattern');
	if (!rawPattern) {
		return { isError: true, content: [{ type: 'text', text: 'pattern parameter is required.' }] };
	}
	const pattern = rawPattern.replace(/\\/g, '/');

	const folderScope = getStringOptArg(args, 'path');
	const maxResults = typeof args.maxResults === 'number' && args.maxResults > 0 ? Math.min(args.maxResults, 500) : 100;

	let regex: RegExp;
	try {
		regex = globToRegex(pattern);
	} catch (err) {
		return {
			isError: true,
			content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }],
		};
	}

	const allFiles = ctx.plugin.app.vault.getFiles();
	let targetFiles = allFiles;
	if (folderScope) {
		const normalized = normalizePath(folderScope);
		targetFiles = allFiles.filter((f) => f.path === normalized || f.path.startsWith(normalized + '/'));
	}

	targetFiles = targetFiles.filter((f) => pathGuard.isAgentPathAllowed(f.path, ctx.plugin));

	const startedAt = Date.now();
	let timedOut = false;
	const matchedFiles: string[] = [];

	for (const file of targetFiles) {
		if (Date.now() - startedAt > MAX_SEARCH_DURATION_MS) {
			timedOut = true;
			break;
		}
		if (regex.test(file.path) || (folderScope && regex.test(file.path.replace(normalizePath(folderScope) + '/', '')))) {
			matchedFiles.push(file.path);
			if (matchedFiles.length >= maxResults) break;
		}
	}

	matchedFiles.sort();

	if (matchedFiles.length === 0) {
		const msg = timedOut
			? `File glob timed out after ${MAX_SEARCH_DURATION_MS}ms with no matches for pattern: "${pattern}"`
			: `No files found matching pattern: "${pattern}"`;
		return { content: [{ type: 'text', text: msg }] };
	}

	const suffix = timedOut ? `\n\n[Search stopped early after ${MAX_SEARCH_DURATION_MS}ms timeout]` : '';
	const resultText = `Found ${matchedFiles.length} files matching "${pattern}" (max: ${maxResults}):\n\n` + matchedFiles.join('\n') + suffix;
	return { content: [{ type: 'text', text: applyReadLimit(resultText, ctx.limitRead) }] };
};

const MAX_TASK_RESULTS = 500;

export const listTasksHandler = async (
	args: ToolArguments,
	ctx: ToolHandlerContext,
	pathGuard: PathGuard,
): Promise<ToolResult> => {
	const rawPath = getStringOptArg(args, 'path');
	const completedFilter = typeof args.completed === 'boolean' ? args.completed : undefined;
	const rawMaxResults = getNumberArg(args, 'maxResults');
	const maxResults =
		rawMaxResults !== undefined && rawMaxResults > 0
			? Math.min(Math.floor(rawMaxResults), MAX_TASK_RESULTS)
			: 100;

	const targetScope = rawPath ? sanitizeFilePath(rawPath, false, ctx.plugin.app) : undefined;
	if (targetScope) {
		const blocked = blockIfPathNotAllowed(targetScope, ctx, pathGuard);
		if (blocked) return blocked;
	}

	const files = ctx.plugin.app.vault.getMarkdownFiles().filter(f => {
		if (!pathGuard.isAgentPathAllowed(f.path, ctx.plugin)) return false;
		if (targetScope) {
			if (f.path === targetScope || f.path.startsWith(`${targetScope}/`)) return true;
			if (!targetScope.endsWith('.md') && f.path === `${targetScope}.md`) return true;
			return false;
		}
		return true;
	});

	interface TaskItem {
		file: string;
		line: number;
		completed: boolean;
		text: string;
	}
	const tasks: TaskItem[] = [];

	// Task regex: matches '- [ ] ...' or '- [x] ...' or '* [ ]' etc.
	const taskRegex = /^[\t ]*[-*+]\s+\[([ xX])\]\s+(.*)$/;
	const startedAt = Date.now();
	let timedOut = false;

	for (const file of files) {
		if (tasks.length >= maxResults) break;
		if (ctx.signal?.aborted || Date.now() - startedAt > MAX_SEARCH_DURATION_MS) {
			timedOut = true;
			break;
		}

		let content: string;
		try {
			content = await ctx.plugin.app.vault.read(file);
		} catch {
			// 읽기 불가 파일 무시
			continue;
		}
		const lines = content.split(/\r?\n/);

		for (let i = 0; i < lines.length; i++) {
			if (i > 0 && i % 1000 === 0 && (ctx.signal?.aborted || Date.now() - startedAt > MAX_SEARCH_DURATION_MS)) {
				timedOut = true;
				break;
			}
			const line = lines[i];
			const match = taskRegex.exec(line);
			if (match) {
				const isCompleted = match[1].toLowerCase() === 'x';
				if (completedFilter !== undefined && isCompleted !== completedFilter) {
					continue;
				}
				tasks.push({
					file: file.path,
					line: i + 1,
					completed: isCompleted,
					text: match[2].trim(),
				});
				if (tasks.length >= maxResults) break;
			}
		}
		if (timedOut) break;
	}

	if (tasks.length === 0) {
		const msg = timedOut
			? `Task search timed out after ${MAX_SEARCH_DURATION_MS}ms with no matches.`
			: 'No matching tasks found.';
		return { content: [{ type: 'text', text: msg }] };
	}

	const formatted = tasks.map(t => {
		const checkbox = t.completed ? '[x]' : '[ ]';
		return `- ${checkbox} ${t.text} (${t.file}:${t.line})`;
	}).join('\n');

	const suffix = timedOut ? `\n\n[Search stopped early after ${MAX_SEARCH_DURATION_MS}ms timeout]` : '';
	const header = `Tasks (${tasks.length}${tasks.length >= maxResults ? ' - limit reached' : ''}):\n`;
	return { content: [{ type: 'text', text: header + applyReadLimit(formatted + suffix, ctx.limitRead) }] };
};
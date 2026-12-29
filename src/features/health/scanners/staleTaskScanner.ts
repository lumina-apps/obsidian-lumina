/**
 * staleTaskScanner.ts
 *
 * `metadataCache.getFileCache(file)?.listItems`와 `file.stat.mtime`만을 사용해
 * 30일 이상 방치된 미완료 `- [ ]` 할 일과 장기 체류 인박스 노트를 0-I/O로 탐지합니다.
 * 실제 태스크 문장 텍스트는 사용자가 상세 항목을 펼칠 때만 `cachedRead()`로 지연 로드합니다.
 */

import { App, TFile, normalizePath } from 'obsidian';
import type { FolderWatchRule } from '../../../shared/types/batchWatch.types';
import type { StaleTaskFileItem } from '../../../shared/types/health.types';
import { isExcluded } from '../../../shared/utils/exclusions';
import {
	MS_PER_DAY,
	hasAnyIgnoredTag,
	matchesAnyFolderPrefix,
} from '../../../shared/utils/orphanUtils';
import { getParentFolder } from '../../../core/vault/safeFileMover';
import { listVaultFolders } from '../../../shared/utils/vaultQueryUtils';

export interface StaleTaskScanOptions {
	excludedPaths?: readonly string[];
	ignoredPaths?: readonly string[];
	ignoredFolders?: readonly string[];
	ignoredTags?: readonly string[];
	staleTaskDays?: number;
	inboxFolders?: readonly string[];
	watchRules?: readonly FolderWatchRule[];
	nowMs?: number;
}

/** 지연 로드된 개별 할 일 라인 정보 */
export interface LoadedStaleTaskLine {
	line: number;
	text: string;
}

/** 아카이브 루트 폴더명 목록 (자동 인박스 감지 제외 대상) */
const ARCHIVE_ROOT_SEGMENTS = new Set(['archive', 'archives', '_archive']);

/** 폴더 경로가 아카이브 루트(`Archive/...` 등) 하위인지 판별합니다. */
function isUnderArchiveRoot(folderPath: string): boolean {
	const cleaned = folderPath.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
	const firstSeg = cleaned.split('/')[0]?.toLowerCase() ?? '';
	return ARCHIVE_ROOT_SEGMENTS.has(firstSeg);
}

/**
 * 설정된 인박스 폴더 + 자동감시(BatchWatch) 소스 폴더 + 이름 기반 Inbox 폴더를 취합합니다.
 * 아카이브 루트 하위 폴더(`Archive/Inbox` 등)는 무한 재감지 루프를 막기 위해 자동 감지에서 제외합니다.
 */
export function resolveInboxFolders(
	app: App,
	configuredInboxFolders: readonly string[] = [],
	watchRules: readonly FolderWatchRule[] = [],
): string[] {
	const folderSet = new Set<string>();

	for (const raw of configuredInboxFolders) {
		const cleaned = raw.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
		if (cleaned) folderSet.add(normalizePath(cleaned));
	}

	for (const rule of watchRules) {
		if (!rule.sourceFolder) continue;
		const cleaned = rule.sourceFolder.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
		if (cleaned) folderSet.add(normalizePath(cleaned));
	}

	for (const folder of listVaultFolders(app)) {
		if (isUnderArchiveRoot(folder)) continue;
		const lastSeg = folder.split('/').pop()?.toLowerCase() ?? '';
		if (lastSeg === 'inbox' || lastSeg.endsWith('_inbox') || lastSeg.endsWith('-inbox')) {
			folderSet.add(normalizePath(folder));
		}
	}

	return Array.from(folderSet).sort((a, b) => a.localeCompare(b));
}

/**
 * 30일 이상(설정 가능) 방치된 미완료 `- [ ]` 할 일 노트 및 인박스 체류 노트를 스캔합니다.
 */
export function scanStaleTasksAndInbox(
	app: App,
	opts: StaleTaskScanOptions = {},
): StaleTaskFileItem[] {
	const excludedPaths = opts.excludedPaths ? [...opts.excludedPaths] : [];
	const ignoredSet = new Set((opts.ignoredPaths ?? []).map((p) => normalizePath(p)));
	const ignoredFolders = opts.ignoredFolders ?? [];
	const ignoredTags = opts.ignoredTags ?? [];
	const staleDays =
		typeof opts.staleTaskDays === 'number' && Number.isFinite(opts.staleTaskDays)
			? Math.max(1, Math.floor(opts.staleTaskDays))
			: 30;
	const nowMs = opts.nowMs ?? Date.now();
	const staleMs = staleDays * MS_PER_DAY;

	const inboxFolders = resolveInboxFolders(app, opts.inboxFolders, opts.watchRules);
	const markdownFiles = app.vault?.getMarkdownFiles?.() ?? [];
	const items: StaleTaskFileItem[] = [];

	for (const file of markdownFiles) {
		const normPath = normalizePath(file.path);
		if (isExcluded(normPath, excludedPaths)) continue;
		if (ignoredSet.has(normPath)) continue;
		if (matchesAnyFolderPrefix(normPath, ignoredFolders)) continue;
		if (hasAnyIgnoredTag(app, file, ignoredTags)) continue;

		const mtime = file.stat?.mtime ?? 0;
		const ageMs = Math.max(0, nowMs - mtime);
		if (ageMs < staleMs) continue;

		const cache = app.metadataCache?.getFileCache?.(file);
		const listItems = cache?.listItems ?? [];
		const taskLines: number[] = [];
		for (const item of listItems) {
			// Obsidian ListItemCache에서 task === ' '가 미완료 체크박스(- [ ])를 의미
			if (item.task === ' ') {
				const lineNum = (item.position?.start?.line ?? 0) + 1;
				if (lineNum > 0) {
					taskLines.push(lineNum);
				}
			}
		}

		const isInboxNote = matchesAnyFolderPrefix(normPath, inboxFolders);
		if (taskLines.length === 0 && !isInboxNote) {
			continue;
		}

		items.push({
			path: normPath,
			basename: file.basename,
			folder: getParentFolder(normPath),
			mtime,
			ageDays: Math.floor(ageMs / MS_PER_DAY),
			pendingTaskCount: taskLines.length,
			taskLines,
			isInboxNote,
		});
	}

	items.sort((a, b) => b.ageDays - a.ageDays || b.pendingTaskCount - a.pendingTaskCount || a.path.localeCompare(b.path));
	return items;
}

/**
 * 사용자가 특정 방치 할 일 노트를 펼칠 때만 `cachedRead()`로 실제 체크박스 텍스트를 지연 로드합니다.
 */
export async function loadStaleTaskLines(
	app: App,
	file: TFile,
	lineNumbers: readonly number[],
): Promise<LoadedStaleTaskLine[]> {
	if (lineNumbers.length === 0) return [];
	const raw = await (app.vault.cachedRead?.(file) ?? app.vault.read(file));
	const lines = raw.split(/\r?\n/);
	const result: LoadedStaleTaskLine[] = [];

	for (const lineNum of lineNumbers) {
		const idx = lineNum - 1;
		if (idx < 0 || idx >= lines.length) continue;
		const text = lines[idx].replace(/^[\t ]*[-*+]\s+\[\s\]\s*/, '').trim();
		result.push({ line: lineNum, text: text || lines[idx].trim() });
	}
	return result;
}

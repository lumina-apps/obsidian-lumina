/**
 * dailyContextCollector.ts
 *
 * 모닝 브리핑, 이브닝 랩업, 주간·월간 회고에 필요한 볼트 컨텍스트를 안전하게 수집합니다.
 * - 펜스 코드블록 내부를 제외한 마크다운 태스크 추출 및 중복 제거
 * - 최근/오늘 수정 노트 상한 및 RAG 제외 경로 필터링
 * - AI Memory 비활성/미로드 시 안전 폴백
 */

import { TFile } from 'obsidian';
import type LuminaPlugin from '../../main';
import { getActiveProject } from '../../core/store/projectStore';
import {
	findDailyNoteFileForDate,
	getTodayIsoDate,
	listDailyNotesInRange,
	parseStrictIsoDate,
	shiftIsoDate,
} from '../../core/vault/dailyNoteService';
import type { DailyNotePreferences } from '../../shared/types/daily.types';
import { isExcluded, isSensitiveConfigPath } from '../../shared/utils/exclusions';
import { normalizeHistoryRootPath } from '../../shared/utils/historyPathUtils';

/** 추출된 단일 마크다운 태스크 항목 */
export interface ExtractedTask {
	text: string;
	completed: boolean;
	sourceDate: string;
	sourcePath: string;
}

/** 요약 발췌된 볼트 노트 항목 */
export interface CollectedNoteExcerpt {
	path: string;
	basename: string;
	mtime: number;
	excerpt: string;
}

/** 요약 발췌된 데일리노트 항목 */
export interface CollectedDailyNote {
	date: string;
	path: string;
	basename: string;
	content: string;
	excerpt: string;
	openTasks: ExtractedTask[];
	completedTasks: ExtractedTask[];
}

/** 모닝 브리핑용 수집 컨텍스트 */
export interface MorningBriefingContext {
	targetDate: string;
	dailyNotes: CollectedDailyNote[];
	openTasks: ExtractedTask[];
	recentNotes: CollectedNoteExcerpt[];
	memoryLines: string[];
	hasAnyData: boolean;
}

/** 이브닝 랩업용 수집 컨텍스트 */
export interface EveningWrapupContext {
	targetDate: string;
	todayNote: CollectedDailyNote | null;
	modifiedTodayNotes: CollectedNoteExcerpt[];
	hasAnyData: boolean;
}

/** 일별 태스크 통계 */
export interface DailyTaskStat {
	date: string;
	basename: string;
	openCount: number;
	completedCount: number;
}

/** 반복 미완료(장기 이월) 태스크 후보 */
export interface RecurringOpenTask {
	text: string;
	occurrences: number;
	dates: string[];
}

/** 주간·월간 회고용 수집 컨텍스트 */
export interface PeriodicRollupContext {
	startDate: string;
	endDate: string;
	dailyNotes: CollectedDailyNote[];
	dailyStats: DailyTaskStat[];
	recurringOpenTasks: RecurringOpenTask[];
	totalChars: number;
}

const DAILY_EXCERPT_LIMIT = 1500;
const RECENT_NOTE_EXCERPT_LIMIT = 800;
const TASK_LINE_REGEX = /^[\t ]*[-*+]\s+\[([ xX])\]\s+(.+)$/;
const FENCE_REGEX = /^[\t ]{0,3}(`{3,}|~{3,})/;

function normalizeTaskKey(text: string): string {
	return text.trim().replace(/\s+/g, ' ').toLowerCase();
}

/**
 * 마크다운 본문에서 펜스 코드블록 내부를 제외하고 체크박스 태스크를 추출합니다.
 * 동일 문서 내 동일한 정규화 텍스트의 태스크는 중복 제거합니다.
 */
export function extractTasksFromMarkdown(
	content: string,
	sourceDate: string,
	sourcePath: string,
): ExtractedTask[] {
	const tasks: ExtractedTask[] = [];
	const seen = new Set<string>();
	const lines = content.split(/\r?\n/);

	let fenceChar: '`' | '~' | null = null;
	let fenceLen = 0;

	for (const line of lines) {
		const fenceMatch = FENCE_REGEX.exec(line);
		if (fenceMatch) {
			const seq = fenceMatch[1];
			const ch = seq[0] as '`' | '~';
			if (fenceChar === null) {
				fenceChar = ch;
				fenceLen = seq.length;
				continue;
			}
			const rest = line.slice(fenceMatch[0].length);
			if (fenceChar === ch && seq.length >= fenceLen && /^\s*$/.test(rest)) {
				fenceChar = null;
				fenceLen = 0;
				continue;
			}
		}
		if (fenceChar !== null) continue;

		const match = TASK_LINE_REGEX.exec(line);
		if (!match) continue;
		const completed = match[1].toLowerCase() === 'x';
		const text = match[2].trim();
		if (!text) continue;

		const key = `${completed ? '1' : '0'}:${normalizeTaskKey(text)}`;
		if (seen.has(key)) continue;
		seen.add(key);

		tasks.push({ text, completed, sourceDate, sourcePath });
	}

	return tasks;
}

function truncateExcerpt(raw: string, limit: number): string {
	const trimmed = raw.trim();
	if (trimmed.length <= limit) return trimmed;
	return `${trimmed.slice(0, limit).trimEnd()}...`;
}

function getExcludedPaths(plugin: LuminaPlugin): string[] {
	const projectExcluded = getActiveProject()?.ragExcludedPaths ?? [];
	const historyRoot = normalizeHistoryRootPath(plugin.settings?.chat?.historyPath);
	return projectExcluded.includes(historyRoot)
		? projectExcluded
		: [...projectExcluded, historyRoot];
}

function isFileAllowedForContext(
	file: TFile,
	plugin: LuminaPlugin,
	excludedDailyPaths: ReadonlySet<string>,
): boolean {
	if (file.extension?.toLowerCase() !== 'md') return false;
	if (excludedDailyPaths.has(file.path)) return false;
	const configDir = plugin.app.vault?.configDir;
	if (isSensitiveConfigPath(file.path, configDir)) return false;
	const excluded = getExcludedPaths(plugin);
	if (excluded.length > 0 && isExcluded(file.path, excluded)) return false;
	return true;
}

/**
 * 로컬 날짜(YYYY-MM-DD)의 시작(00:00:00.000)과 끝(23:59:59.999) Unix ms 범위를 반환합니다.
 */
function getLocalDayBoundsMs(isoDate: string): { startMs: number; endMs: number } {
	const [y, m, d] = isoDate.split('-').map(Number);
	const startMs = new Date(y, m - 1, d, 0, 0, 0, 0).getTime();
	const endMs = new Date(y, m - 1, d, 23, 59, 59, 999).getTime();
	return { startMs, endMs };
}

/**
 * 모닝 브리핑에 필요한 최근 데일리노트, 미완료 태스크, AI Memory, 최근 수정 노트를 수집합니다.
 */
export async function collectBriefingContext(
	plugin: LuminaPlugin,
	prefs: Required<DailyNotePreferences>,
	targetDate?: string,
): Promise<MorningBriefingContext> {
	const resolvedDate = targetDate?.trim() ? parseStrictIsoDate(targetDate) : getTodayIsoDate();
	const startDate = shiftIsoDate(resolvedDate, -prefs.briefingLookbackDays);
	const endDate = shiftIsoDate(resolvedDate, -1);

	const rawDailyEntries = await listDailyNotesInRange(plugin.app, startDate, endDate, {
		maxDays: 30,
	});

	const dailyNotes: CollectedDailyNote[] = [];
	const openTasks: ExtractedTask[] = [];
	const seenTaskKeys = new Set<string>();
	const excludedDailyPaths = new Set<string>();

	const todayResolved = await findDailyNoteFileForDate(plugin.app, resolvedDate, {
		matchMode: 'first',
	});
	excludedDailyPaths.add(todayResolved.exactPath);
	if (todayResolved.file) {
		excludedDailyPaths.add(todayResolved.file.path);
	}

	for (const entry of rawDailyEntries) {
		excludedDailyPaths.add(entry.path);
		const content = await plugin.app.vault.read(entry.file);
		const tasks = extractTasksFromMarkdown(content, entry.date, entry.path);
		const open = tasks.filter((t) => !t.completed);
		const completed = tasks.filter((t) => t.completed);

		for (const t of open) {
			const key = normalizeTaskKey(t.text);
			if (!seenTaskKeys.has(key)) {
				seenTaskKeys.add(key);
				openTasks.push(t);
			}
		}

		dailyNotes.push({
			date: entry.date,
			path: entry.path,
			basename: entry.file.basename || entry.date,
			content,
			excerpt: truncateExcerpt(content, DAILY_EXCERPT_LIMIT),
			openTasks: open,
			completedTasks: completed,
		});
	}

	// AI Memory 스냅샷 로드 (활성화 + 매니저 로드 시에만)
	const memoryLines: string[] = [];
	if (prefs.includeMemoryInBriefing && plugin.settings?.memory?.enabled && plugin.memoryManager) {
		try {
			const snapshot = await plugin.memoryManager.getSnapshot();
			for (const entry of snapshot.globalScope.entries) {
				memoryLines.push(`[Global] ${entry.content}`);
			}
			for (const entry of snapshot.projectScope.entries) {
				memoryLines.push(`[Project: ${snapshot.projectScope.projectName}] ${entry.content}`);
			}
		} catch {
			// 메모리 읽기 실패 시 브리핑 전체를 중단하지 않고 빈 목록으로 폴백
		}
	}

	// 최근 수정 노트 상위 maxRecentNotes개 수집
	const markdownFiles = plugin.app.vault.getMarkdownFiles?.() ?? [];
	const candidates = markdownFiles
		.filter((f) => isFileAllowedForContext(f, plugin, excludedDailyPaths))
		.sort((a, b) => (b.stat?.mtime ?? 0) - (a.stat?.mtime ?? 0))
		.slice(0, prefs.maxRecentNotes);

	const recentNotes: CollectedNoteExcerpt[] = [];
	for (const file of candidates) {
		const raw = await plugin.app.vault.read(file);
		if (!raw.trim()) continue;
		recentNotes.push({
			path: file.path,
			basename: file.basename,
			mtime: file.stat?.mtime ?? 0,
			excerpt: truncateExcerpt(raw, RECENT_NOTE_EXCERPT_LIMIT),
		});
	}

	const hasAnyData =
		dailyNotes.length > 0 ||
		openTasks.length > 0 ||
		recentNotes.length > 0 ||
		memoryLines.length > 0;

	return {
		targetDate: resolvedDate,
		dailyNotes,
		openTasks,
		recentNotes,
		memoryLines,
		hasAnyData,
	};
}

/**
 * 이브닝 랩업에 필요한 오늘 데일리노트 및 오늘 생성/수정된 볼트 노트를 수집합니다.
 */
export async function collectWrapupContext(
	plugin: LuminaPlugin,
	prefs: Required<DailyNotePreferences>,
	targetDate?: string,
): Promise<EveningWrapupContext> {
	const resolvedDate = targetDate?.trim() ? parseStrictIsoDate(targetDate) : getTodayIsoDate();
	const todayResolved = await findDailyNoteFileForDate(plugin.app, resolvedDate, {
		matchMode: 'first',
	});
	const todayAbs = todayResolved.file;

	let todayNote: CollectedDailyNote | null = null;
	if (todayAbs instanceof TFile) {
		const content = await plugin.app.vault.read(todayAbs);
		const tasks = extractTasksFromMarkdown(content, resolvedDate, todayAbs.path);
		todayNote = {
			date: resolvedDate,
			path: todayAbs.path,
			basename: todayAbs.basename || resolvedDate,
			content,
			excerpt: truncateExcerpt(content, DAILY_EXCERPT_LIMIT * 2),
			openTasks: tasks.filter((t) => !t.completed),
			completedTasks: tasks.filter((t) => t.completed),
		};
	}

	const { startMs, endMs } = getLocalDayBoundsMs(resolvedDate);
	const excludedDailyPaths = new Set<string>([todayResolved.exactPath]);
	if (todayAbs) {
		excludedDailyPaths.add(todayAbs.path);
	}
	const markdownFiles = plugin.app.vault.getMarkdownFiles?.() ?? [];
	const modifiedToday = markdownFiles
		.filter((f) => {
			if (!isFileAllowedForContext(f, plugin, excludedDailyPaths)) return false;
			const mtime = f.stat?.mtime ?? 0;
			const ctime = f.stat?.ctime ?? 0;
			return (mtime >= startMs && mtime <= endMs) || (ctime >= startMs && ctime <= endMs);
		})
		.sort((a, b) => (b.stat?.mtime ?? 0) - (a.stat?.mtime ?? 0))
		.slice(0, prefs.maxRecentNotes);

	const modifiedTodayNotes: CollectedNoteExcerpt[] = [];
	for (const file of modifiedToday) {
		const raw = await plugin.app.vault.read(file);
		if (!raw.trim()) continue;
		modifiedTodayNotes.push({
			path: file.path,
			basename: file.basename,
			mtime: file.stat?.mtime ?? 0,
			excerpt: truncateExcerpt(raw, RECENT_NOTE_EXCERPT_LIMIT),
		});
	}

	const hasAnyData =
		Boolean(todayNote && todayNote.content.trim().length > 0) ||
		modifiedTodayNotes.length > 0;

	return {
		targetDate: resolvedDate,
		todayNote,
		modifiedTodayNotes,
		hasAnyData,
	};
}

/**
 * 주간·월간 회고를 위해 기간 내 모든 데일리노트, 일별 태스크 통계, 반복 미완료 태스크를 수집합니다.
 */
export async function collectRollupContext(
	plugin: LuminaPlugin,
	startDate: string,
	endDate: string,
	maxDays = 90,
): Promise<PeriodicRollupContext> {
	const entries = await listDailyNotesInRange(plugin.app, startDate, endDate, { maxDays });
	const dailyNotes: CollectedDailyNote[] = [];
	const dailyStats: DailyTaskStat[] = [];
	const recurringMap = new Map<string, { text: string; dates: Set<string> }>();
	let totalChars = 0;

	for (const entry of entries) {
		const content = await plugin.app.vault.read(entry.file);
		totalChars += content.length;
		const tasks = extractTasksFromMarkdown(content, entry.date, entry.path);
		const open = tasks.filter((t) => !t.completed);
		const completed = tasks.filter((t) => t.completed);
		const basename = entry.file.basename || entry.date;

		dailyNotes.push({
			date: entry.date,
			path: entry.path,
			basename,
			content,
			excerpt: truncateExcerpt(content, DAILY_EXCERPT_LIMIT),
			openTasks: open,
			completedTasks: completed,
		});

		dailyStats.push({
			date: entry.date,
			basename,
			openCount: open.length,
			completedCount: completed.length,
		});

		for (const t of open) {
			const key = normalizeTaskKey(t.text);
			const prev = recurringMap.get(key);
			if (prev) {
				prev.dates.add(entry.date);
			} else {
				recurringMap.set(key, { text: t.text, dates: new Set([entry.date]) });
			}
		}
	}

	const recurringOpenTasks: RecurringOpenTask[] = Array.from(recurringMap.values())
		.filter((item) => item.dates.size >= 2)
		.map((item) => ({
			text: item.text,
			occurrences: item.dates.size,
			dates: Array.from(item.dates).sort(),
		}))
		.sort((a, b) => b.occurrences - a.occurrences);

	return {
		startDate: parseStrictIsoDate(startDate),
		endDate: parseStrictIsoDate(endDate),
		dailyNotes,
		dailyStats,
		recurringOpenTasks,
		totalChars,
	};
}

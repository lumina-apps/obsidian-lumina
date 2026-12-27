/**
 * dailyContextCollector.ts
 *
 * 모닝 브리핑, 이브닝 랩업, 주간·월간 회고에 필요한 볼트 컨텍스트를 안전하게 수집합니다.
 * - 펜스 코드블록 내부를 제외한 마크다운 태스크 추출 및 중복 제거
 * - 최근/오늘 수정 노트 상한 및 RAG 제외 경로 필터링
 * - AI Memory 비활성/미로드 시 안전 폴백
 */

import { TFile, type App } from 'obsidian';
import type LuminaPlugin from '../../main';
import { getActiveProject } from '../../core/store/projectStore';
import {
	findDailyNoteFileForDate,
	getTodayIsoDate,
	listDailyNotesInRange,
	parseStrictIsoDate,
	shiftIsoDate,
} from '../../core/vault/dailyNoteService';
import { splitFrontmatterAndBody } from '../../core/vault/vaultLlmHelper';
import type { DailyNotePreferences } from '../../shared/types/daily.types';
import { isExcluded, isSensitiveConfigPath } from '../../shared/utils/exclusions';
import { normalizeHistoryRootPath } from '../../shared/utils/historyPathUtils';

/** 추출된 단일 마크다운 태스크 항목 */
export interface ExtractedTask {
	text: string;
	completed: boolean;
	sourceDate: string;
	sourcePath: string;
	/** 실제 파일 basename (커스텀 날짜 포맷·제목 접미사 위키링크용) */
	sourceBasename?: string;
	/** 모닝 브리핑 콜아웃 내부에서 사용자가 완료 체크한 태스크인지 여부 */
	fromBriefingCallout?: boolean;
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
	/** 프론트매터·Lumina AI 브리핑/랩업 콜아웃을 제거한 회고용 정제 본문 */
	cleanedContent: string;
	excerpt: string;
	openTasks: ExtractedTask[];
	completedTasks: ExtractedTask[];
}

/**
 * 주간·월간 회고 LLM 입력 및 문자 수 집계에 사용할 정제 본문을 반환합니다.
 * - 프론트매터·AI 콜아웃 제거 후 사용자 본문이 남아 있으면 그대로 반환
 * - 비어 있으면 추출된 완료/미완료 태스크만 최소 폴백으로 사용(AI 콜아웃 원문 폴백 금지)
 * - 태스크도 없으면 `'(no user notes)'` 반환
 */
export function getRollupNoteBody(note: Pick<CollectedDailyNote, 'cleanedContent' | 'completedTasks' | 'openTasks'>): string {
	const cleaned = note.cleanedContent.trim();
	if (cleaned.length > 0) {
		return cleaned;
	}
	const taskLines = [
		...note.completedTasks.map((t) => `- [x] ${t.text}`),
		...note.openTasks.map((t) => `- [ ] ${t.text}`),
	];
	return taskLines.length > 0 ? taskLines.join('\n') : '(no user notes)';
}

/** 모닝 브리핑용 수집 컨텍스트 */
export interface MorningBriefingContext {
	targetDate: string;
	/** 오늘 이미 작성된 데일리노트 (프론트매터·기존 AI 콜아웃 제외 본문 및 태스크) */
	todayNote?: CollectedDailyNote | null;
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
	/** 날짜 오름차순과 대응되는 실제 파일 basename 목록 */
	basenames: string[];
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
/** Lumina가 삽입한 모닝 브리핑·이브닝 랩업 콜아웃 시작 줄 판별 정규식 */
const LUMINA_AI_CALLOUT_START_REGEX = /^>\s*\[!(?:tip|summary)\][+-]?\s+(?:Morning Briefing|Evening Wrap-up)\b/i;
/** 모닝 브리핑 콜아웃 시작 줄 판별 정규식 (콜아웃 내부 완료 체크박스 수집 전용) */
const MORNING_BRIEFING_CALLOUT_START_REGEX = /^>\s*\[!tip\][+-]?\s+Morning Briefing\b/i;
/** 모닝 브리핑 이월 태스크 끝부분의 출처 위키링크 접미사 제거 정규식 */
const TRAILING_BRIEFING_CITATION_REGEX = /\s*(?:\((?:from\s+)?\[\[[^\]]+\]\]\)|(?:[—–-]\s*)?\[\[[^\]]+\]\])$/i;

function normalizeTaskKey(text: string): string {
	return text.trim().replace(/\s+/g, ' ').toLowerCase();
}

/**
 * 모닝 브리핑 콜아웃 태스크 끝부분에 붙은 출처 접미사(예: `(from [[2026-12-24]])`)를 1회 제거합니다.
 */
function stripTrailingBriefingCitation(text: string): string {
	return text.replace(TRAILING_BRIEFING_CITATION_REGEX, '').trim();
}

/**
 * 완료 태스크와 과거 미완료 태스크를 대조할 정규화 키 목록을 반환합니다.
 * 모닝 브리핑 콜아웃에서 완료된 항목에 한해 출처 접미사 제거 키도 함께 포함합니다.
 */
function getCompletedTaskMatchKeys(task: ExtractedTask): string[] {
	const baseKey = normalizeTaskKey(task.text);
	if (!task.fromBriefingCallout) {
		return [baseKey];
	}
	const stripped = stripTrailingBriefingCitation(task.text);
	if (!stripped) {
		return [baseKey];
	}
	const strippedKey = normalizeTaskKey(stripped);
	return strippedKey && strippedKey !== baseKey ? [baseKey, strippedKey] : [baseKey];
}

/**
 * 발췌 효율을 높이기 위해 선행 YAML 프론트매터와 Lumina AI 브리핑·랩업 콜아웃 블록을 제거합니다.
 */
export function stripFrontmatterAndAiCalloutsForExcerpt(raw: string): string {
	const { body } = splitFrontmatterAndBody(raw);
	const lines = body.split(/\r?\n/);
	const kept: string[] = [];
	let skippingCallout = false;

	for (const line of lines) {
		if (skippingCallout) {
			if (/^>/.test(line)) {
				continue;
			}
			skippingCallout = false;
		}
		if (LUMINA_AI_CALLOUT_START_REGEX.test(line)) {
			skippingCallout = true;
			continue;
		}
		kept.push(line);
	}

	return kept.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * 마크다운 본문에서 펜스 코드블록 내부를 제외하고 체크박스 태스크를 추출합니다.
 * 동일 문서 내 동일한 정규화 텍스트의 태스크는 중복 제거합니다.
 */
export function extractTasksFromMarkdown(
	content: string,
	sourceDate: string,
	sourcePath: string,
	sourceBasename?: string,
): ExtractedTask[] {
	const tasks: ExtractedTask[] = [];
	const seen = new Set<string>();
	const lines = content.split(/\r?\n/);

	let fenceChar: '`' | '~' | null = null;
	let fenceLen = 0;
	let inMorningBriefingCallout = false;
	let calloutFenceChar: '`' | '~' | null = null;
	let calloutFenceLen = 0;

	const updateFenceState = (
		line: string,
		currentChar: '`' | '~' | null,
		currentLen: number,
	): { handled: boolean; char: '`' | '~' | null; len: number } => {
		const fenceMatch = FENCE_REGEX.exec(line);
		if (!fenceMatch) {
			return { handled: false, char: currentChar, len: currentLen };
		}
		const seq = fenceMatch[1];
		const ch = seq[0] as '`' | '~';
		if (currentChar === null) {
			return { handled: true, char: ch, len: seq.length };
		}
		const rest = line.slice(fenceMatch[0].length);
		if (currentChar === ch && seq.length >= currentLen && /^\s*$/.test(rest)) {
			return { handled: true, char: null, len: 0 };
		}
		return { handled: false, char: currentChar, len: currentLen };
	};

	for (const line of lines) {
		if (inMorningBriefingCallout) {
			if (/^>/.test(line)) {
				const innerLine = line.replace(/^>/, '');
				const fenceState = updateFenceState(innerLine, calloutFenceChar, calloutFenceLen);
				calloutFenceChar = fenceState.char;
				calloutFenceLen = fenceState.len;
				if (fenceState.handled || calloutFenceChar !== null) continue;

				// 모닝 브리핑 콜아웃 내부에서는 사용자가 직접 체크한 완료 항목만 선별 수집합니다.
				const calloutTaskMatch = TASK_LINE_REGEX.exec(innerLine);
				if (!calloutTaskMatch) continue;
				if (calloutTaskMatch[1].toLowerCase() !== 'x') continue;
				const text = calloutTaskMatch[2].trim();
				if (!text) continue;

				const baseKey = `1:${normalizeTaskKey(text)}`;
				const stripped = stripTrailingBriefingCitation(text);
				const strippedKey = stripped ? `1:${normalizeTaskKey(stripped)}` : '';
				if (seen.has(baseKey) || (strippedKey && seen.has(strippedKey))) continue;
				seen.add(baseKey);
				if (strippedKey) {
					seen.add(strippedKey);
				}

				tasks.push({
					text,
					completed: true,
					sourceDate,
					sourcePath,
					sourceBasename: sourceBasename ?? sourceDate,
					fromBriefingCallout: true,
				});
				continue;
			}
			// 콜아웃 이탈 시 콜아웃 내부 코드펜스 상태를 초기화한 뒤 현재 줄을 일반 본문으로 처리합니다.
			inMorningBriefingCallout = false;
			calloutFenceChar = null;
			calloutFenceLen = 0;
		}

		const fenceState = updateFenceState(line, fenceChar, fenceLen);
		fenceChar = fenceState.char;
		fenceLen = fenceState.len;
		if (fenceState.handled || fenceChar !== null) continue;

		if (MORNING_BRIEFING_CALLOUT_START_REGEX.test(line)) {
			inMorningBriefingCallout = true;
			calloutFenceChar = null;
			calloutFenceLen = 0;
			continue;
		}

		const match = TASK_LINE_REGEX.exec(line);
		if (!match) continue;
		const completed = match[1].toLowerCase() === 'x';
		const text = match[2].trim();
		if (!text) continue;

		const key = `${completed ? '1' : '0'}:${normalizeTaskKey(text)}`;
		if (seen.has(key)) continue;
		seen.add(key);

		tasks.push({
			text,
			completed,
			sourceDate,
			sourcePath,
			sourceBasename: sourceBasename ?? sourceDate,
		});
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

/** 컨텍스트 수집용 파일 필터 옵션 (루프 외부에서 1회 계산해 재사용) */
interface ContextFilterOptions {
	configDir: string | undefined;
	excludedPaths: string[];
	excludedDailyPaths: ReadonlySet<string>;
}

function buildContextFilterOptions(
	plugin: LuminaPlugin,
	excludedDailyPaths: ReadonlySet<string>,
): ContextFilterOptions {
	return {
		configDir: plugin.app.vault?.configDir,
		excludedPaths: getExcludedPaths(plugin),
		excludedDailyPaths,
	};
}

function isFileAllowedForContext(file: TFile, filterOpts: ContextFilterOptions): boolean {
	if (file.extension?.toLowerCase() !== 'md') return false;
	if (filterOpts.excludedDailyPaths.has(file.path)) return false;
	if (isSensitiveConfigPath(file.path, filterOpts.configDir)) return false;
	if (filterOpts.excludedPaths.length > 0 && isExcluded(file.path, filterOpts.excludedPaths)) {
		return false;
	}
	return true;
}

/**
 * 데일리노트 원문에서 태스크 분리·발췌를 수행해 CollectedDailyNote를 조립합니다.
 * `allowRawFallback: false`이면 프론트매터·AI 콜아웃 제거 후 본문이 빌 때 원문으로 폴백하지 않습니다.
 */
function buildCollectedDailyNote(
	date: string,
	file: TFile,
	content: string,
	excerptLimit: number,
	opts?: { allowRawFallback?: boolean },
): CollectedDailyNote {
	const basename = file.basename || date;
	const tasks = extractTasksFromMarkdown(content, date, file.path, basename);
	// 태스크 추출은 원문 기준 유지하고, 발췌문만 프론트매터·AI 콜아웃 제거 후 절단
	const excerptBody = stripFrontmatterAndAiCalloutsForExcerpt(content);
	const allowRawFallback = opts?.allowRawFallback !== false;
	const rawForExcerpt = excerptBody || (allowRawFallback ? content : '');
	return {
		date,
		path: file.path,
		basename,
		content,
		cleanedContent: excerptBody,
		excerpt: rawForExcerpt ? truncateExcerpt(rawForExcerpt, excerptLimit) : '',
		openTasks: tasks.filter((t) => !t.completed),
		completedTasks: tasks.filter((t) => t.completed),
	};
}

/**
 * 후보 볼트 노트를 읽어 공백 노트를 제외하고 발췌 목록을 반환합니다.
 */
async function readNoteExcerpts(
	app: App,
	files: readonly TFile[],
	limit: number,
): Promise<CollectedNoteExcerpt[]> {
	const excerpts: CollectedNoteExcerpt[] = [];
	for (const file of files) {
		const raw = await app.vault.read(file);
		const { body } = splitFrontmatterAndBody(raw);
		const textForExcerpt = body.trim() || raw.trim();
		if (!textForExcerpt) continue;
		excerpts.push({
			path: file.path,
			basename: file.basename,
			mtime: file.stat?.mtime ?? 0,
			excerpt: truncateExcerpt(textForExcerpt, limit),
		});
	}
	return excerpts;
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
	// 날짜 오름차순으로 최신 상태를 추적해 이후 날짜에 완료된 태스크는 제외하고, 다시 미완료로 등록된 루틴 태스크는 유지
	const openTaskMap = new Map<string, ExtractedTask>();
	const excludedDailyPaths = new Set<string>();

	const todayResolved = await findDailyNoteFileForDate(plugin.app, resolvedDate, {
		matchMode: 'unique',
	});
	excludedDailyPaths.add(todayResolved.exactPath);
	if (todayResolved.file) {
		excludedDailyPaths.add(todayResolved.file.path);
	}

	for (const entry of rawDailyEntries) {
		excludedDailyPaths.add(entry.path);
		const content = await plugin.app.vault.read(entry.file);
		const collected = buildCollectedDailyNote(entry.date, entry.file, content, DAILY_EXCERPT_LIMIT);

		const completedKeys = new Set(
			collected.completedTasks.flatMap((t) => getCompletedTaskMatchKeys(t)),
		);
		for (const t of collected.openTasks) {
			const key = normalizeTaskKey(t.text);
			if (!completedKeys.has(key) && !openTaskMap.has(key)) {
				openTaskMap.set(key, t);
			}
		}
		for (const key of completedKeys) {
			openTaskMap.delete(key);
		}

		dailyNotes.push(collected);
	}

	// 오늘 노트가 이미 존재하면 프론트매터·기존 AI 콜아웃을 제외한 본문과 태스크를 수집하고,
	// 오늘 완료 체크한 태스크는 과거 미완료 추천에서 제외합니다.
	let todayNote: CollectedDailyNote | null = null;
	if (todayResolved.file instanceof TFile) {
		try {
			const todayContent = await plugin.app.vault.read(todayResolved.file);
			todayNote = buildCollectedDailyNote(
				resolvedDate,
				todayResolved.file,
				todayContent,
				DAILY_EXCERPT_LIMIT,
				{ allowRawFallback: false },
			);
			for (const t of todayNote.completedTasks) {
				for (const key of getCompletedTaskMatchKeys(t)) {
					openTaskMap.delete(key);
				}
			}
		} catch {
			// 오늘 노트 읽기 실패 시 브리핑 전체를 중단하지 않고 기존 결과 유지
		}
	}

	const openTasks = Array.from(openTaskMap.values());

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
	const filterOpts = buildContextFilterOptions(plugin, excludedDailyPaths);
	const candidates = markdownFiles
		.filter((f) => isFileAllowedForContext(f, filterOpts))
		.sort((a, b) => (b.stat?.mtime ?? 0) - (a.stat?.mtime ?? 0))
		.slice(0, prefs.maxRecentNotes);

	const recentNotes = await readNoteExcerpts(plugin.app, candidates, RECENT_NOTE_EXCERPT_LIMIT);

	const hasTodayUserContent = Boolean(
		todayNote &&
		(todayNote.excerpt.trim().length > 0 ||
			todayNote.openTasks.length > 0 ||
			todayNote.completedTasks.length > 0),
	);
	const hasAnyData =
		hasTodayUserContent ||
		dailyNotes.length > 0 ||
		openTasks.length > 0 ||
		recentNotes.length > 0 ||
		memoryLines.length > 0;

	return {
		targetDate: resolvedDate,
		todayNote,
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
		matchMode: 'unique',
	});
	const todayAbs = todayResolved.file;

	let todayNote: CollectedDailyNote | null = null;
	if (todayAbs instanceof TFile) {
		const content = await plugin.app.vault.read(todayAbs);
		// 이브닝 랩업의 오늘 노트는 AI 모닝 브리핑만 있을 때 이를 오늘 성과로 오요약하지 않도록 원문 폴백을 끕니다.
		todayNote = buildCollectedDailyNote(resolvedDate, todayAbs, content, DAILY_EXCERPT_LIMIT * 2, {
			allowRawFallback: false,
		});
	}

	const { startMs, endMs } = getLocalDayBoundsMs(resolvedDate);
	const excludedDailyPaths = new Set<string>([todayResolved.exactPath]);
	if (todayAbs) {
		excludedDailyPaths.add(todayAbs.path);
	}
	const markdownFiles = plugin.app.vault.getMarkdownFiles?.() ?? [];
	const filterOpts = buildContextFilterOptions(plugin, excludedDailyPaths);
	const modifiedToday = markdownFiles
		.filter((f) => {
			if (!isFileAllowedForContext(f, filterOpts)) return false;
			const mtime = f.stat?.mtime ?? 0;
			const ctime = f.stat?.ctime ?? 0;
			return (mtime >= startMs && mtime <= endMs) || (ctime >= startMs && ctime <= endMs);
		})
		.sort((a, b) => (b.stat?.mtime ?? 0) - (a.stat?.mtime ?? 0))
		.slice(0, prefs.maxRecentNotes);

	const modifiedTodayNotes = await readNoteExcerpts(
		plugin.app,
		modifiedToday,
		RECENT_NOTE_EXCERPT_LIMIT,
	);

	const hasTodayUserContent = Boolean(
		todayNote &&
		(todayNote.excerpt.trim().length > 0 ||
			todayNote.openTasks.length > 0 ||
			todayNote.completedTasks.length > 0),
	);
	const hasAnyData = hasTodayUserContent || modifiedTodayNotes.length > 0;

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
	const recurringMap = new Map<string, { text: string; dateBasenames: Map<string, string> }>();
	// 태스크별 마지막 완료 날짜를 기록해 이후(또는 같은 날) 완료된 반복 태스크를 제외
	const lastCompletedDate = new Map<string, string>();
	let totalChars = 0;

	for (const entry of entries) {
		const content = await plugin.app.vault.read(entry.file);
		const collected = buildCollectedDailyNote(entry.date, entry.file, content, DAILY_EXCERPT_LIMIT);
		// AI 브리핑·랩업 콜아웃과 프론트매터로 인해 불필요하게 Map-Reduce로 전환되지 않도록 정제 본문 길이 기준 집계
		totalChars += getRollupNoteBody(collected).length;

		dailyNotes.push(collected);

		dailyStats.push({
			date: entry.date,
			basename: collected.basename,
			openCount: collected.openTasks.length,
			completedCount: collected.completedTasks.length,
		});

		for (const t of collected.completedTasks) {
			for (const key of getCompletedTaskMatchKeys(t)) {
				lastCompletedDate.set(key, entry.date);
			}
		}

		for (const t of collected.openTasks) {
			const key = normalizeTaskKey(t.text);
			const prev = recurringMap.get(key);
			if (prev) {
				if (!prev.dateBasenames.has(entry.date)) {
					prev.dateBasenames.set(entry.date, collected.basename);
				}
			} else {
				recurringMap.set(key, {
					text: t.text,
					dateBasenames: new Map([[entry.date, collected.basename]]),
				});
			}
		}
	}

	const recurringOpenTasks: RecurringOpenTask[] = Array.from(recurringMap.entries())
		.flatMap(([key, item]) => {
			if (item.dateBasenames.size < 2) return [];
			const sortedDates = Array.from(item.dateBasenames.keys()).sort();
			const lastOpenDate = sortedDates[sortedDates.length - 1];
			const completedDate = lastCompletedDate.get(key);
			if (completedDate !== undefined && completedDate >= lastOpenDate) {
				return [];
			}
			return [{
				text: item.text,
				occurrences: sortedDates.length,
				dates: sortedDates,
				basenames: sortedDates.map((d) => item.dateBasenames.get(d) ?? d),
			}];
		})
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

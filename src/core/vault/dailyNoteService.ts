/**
 * dailyNoteService.ts
 *
 * Obsidian 코어 Daily Notes 및 커뮤니티 Periodic Notes 플러그인 설정을 통합 해석하고,
 * 데일리·주기 노트 경로 계산, 날짜 범위 조회, 안전 생성 및 헤딩/끝 삽입을 제공하는 공용 서비스.
 */

import { TFile, normalizePath, type App } from 'obsidian';
import { ensureFolderExists } from '../../shared/utils/fileUtils';
import { applyHeadingEdit } from '../../shared/utils/headingUtils';

/** 데일리노트 설정 해석 출처 */
export type DailyNoteConfigSource = 'daily-notes' | 'periodic-notes' | 'default';

/** 날짜 접두사 폴백 탐색 매칭 모드 */
export type DailyNoteFallbackMatchMode = 'first' | 'unique';

/** 단일 날짜 데일리노트 탐색 결과 */
export interface ResolvedDailyNoteFile {
	/** 매칭된 실제 TFile 객체 (없거나 unique 모드에서 모호하면 null) */
	file: TFile | null;
	/** 설정 기준 표준 경로 */
	exactPath: string;
	/** 실제 매칭된 경로 (미매칭 시 exactPath) */
	path: string;
	/** 날짜 접두사 폴백 규칙으로 매칭되었는지 여부 */
	isFallback: boolean;
}

/** 해석된 데일리노트 설정 */
export interface DailyNoteConfig {
	folder: string;
	format: string;
	template: string;
	source: DailyNoteConfigSource;
}

/** 해석된 주기(주간/월간) 노트 설정 */
export interface PeriodicNoteConfig {
	period: 'weekly' | 'monthly';
	folder: string;
	format: string;
	template: string;
	source: 'periodic-notes' | 'default';
}

/** 기간 범위 내 존재하는 데일리노트 항목 */
export interface DailyNoteEntry {
	/** ISO 날짜 문자열 (YYYY-MM-DD) */
	date: string;
	/** 볼트 상대 경로 */
	path: string;
	/** 실제 TFile 객체 */
	file: TFile;
}

interface CoreDailyNotesJson {
	folder?: unknown;
	format?: unknown;
	template?: unknown;
}

interface PeriodicNotesSectionJson {
	enabled?: unknown;
	folder?: unknown;
	format?: unknown;
	template?: unknown;
}

interface PeriodicNotesDataJson {
	daily?: PeriodicNotesSectionJson;
	weekly?: PeriodicNotesSectionJson;
	monthly?: PeriodicNotesSectionJson;
}

interface MomentLike {
	isValid?: () => boolean;
	format: (fmt: string) => string;
}

/** 범위 조회 기본 최대 일수 (안전 상한) */
export const DEFAULT_MAX_DAILY_RANGE_DAYS = 90;

const DAY_MS = 24 * 60 * 60 * 1000;
/** 날짜 포맷 뒤에 제목을 덧붙일 때 허용하는 구분자 목록 (오탐 방지용) */
const FALLBACK_TITLE_SEPARATORS = new Set([' ', '-', '_', '.', '(', '[']);

/** 로컬 타임존 기준 오늘 날짜(YYYY-MM-DD)를 반환합니다. */
export function getTodayIsoDate(): string {
	const now = new Date();
	const year = now.getFullYear();
	const month = String(now.getMonth() + 1).padStart(2, '0');
	const day = String(now.getDate()).padStart(2, '0');
	return `${year}-${month}-${day}`;
}

/**
 * YYYY-MM-DD 형식 및 실제 달력상 유효한 날짜인지 엄격하게 검증합니다.
 */
export function parseStrictIsoDate(rawDate: string): string {
	const trimmed = rawDate.trim();
	const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
	if (!match) {
		throw new Error(`Invalid date format: "${rawDate}". Expected YYYY-MM-DD.`);
	}

	const year = Number(match[1]);
	const month = Number(match[2]);
	const day = Number(match[3]);
	const checkDate = new Date(Date.UTC(year, month - 1, day));
	if (
		checkDate.getUTCFullYear() !== year ||
		checkDate.getUTCMonth() !== month - 1 ||
		checkDate.getUTCDate() !== day
	) {
		throw new Error(`Invalid calendar date: "${rawDate}". Expected a valid YYYY-MM-DD date.`);
	}

	return trimmed;
}

/** YYYY-MM-DD 문자열을 UTC 자정 기준 타임스탬프로 변환합니다. */
function isoDateToUtcMs(isoDate: string): number {
	const [y, m, d] = isoDate.split('-').map(Number);
	return Date.UTC(y, m - 1, d);
}

/** UTC 자정 기준 타임스탬프를 YYYY-MM-DD 문자열로 변환합니다. */
function utcMsToIsoDate(utcMs: number): string {
	const d = new Date(utcMs);
	const year = d.getUTCFullYear();
	const month = String(d.getUTCMonth() + 1).padStart(2, '0');
	const day = String(d.getUTCDate()).padStart(2, '0');
	return `${year}-${month}-${day}`;
}

/**
 * 기준 날짜에서 지정 일수만큼 이동한 ISO 날짜(YYYY-MM-DD)를 반환합니다.
 */
export function shiftIsoDate(baseDate: string, deltaDays: number): string {
	const validated = parseStrictIsoDate(baseDate);
	return utcMsToIsoDate(isoDateToUtcMs(validated) + Math.trunc(deltaDays) * DAY_MS);
}

/**
 * 시작일~종료일(양끝 포함) 범위의 일수를 계산합니다.
 * 날짜 형식이 잘못되었거나 startDate > endDate이면 예외를 발생시킵니다.
 */
export function calculateInclusiveDateRangeDays(startDate: string, endDate: string): number {
	const start = parseStrictIsoDate(startDate);
	const end = parseStrictIsoDate(endDate);
	const startMs = isoDateToUtcMs(start);
	const endMs = isoDateToUtcMs(end);
	if (startMs > endMs) {
		throw new Error(`Invalid date range: startDate "${start}" is after endDate "${end}".`);
	}
	return Math.round((endMs - startMs) / DAY_MS) + 1;
}

function asTrimmedString(value: unknown): string {
	return typeof value === 'string' ? value.trim() : '';
}

function formatWithMoment(
	isoDate: string | undefined,
	format: string,
	fallback: string,
): string {
	const winMoment = typeof window !== 'undefined'
		? (window as unknown as { moment?: (date?: unknown, fmt?: unknown) => MomentLike }).moment
		: undefined;

	if (typeof winMoment === 'function') {
		try {
			const m = isoDate ? winMoment(isoDate, 'YYYY-MM-DD') : winMoment();
			if (m && typeof m.format === 'function' && (!m.isValid || m.isValid())) {
				return m.format(format);
			}
		} catch {
			return fallback;
		}
	}
	return fallback;
}

function formatPeriodicFallback(period: 'weekly' | 'monthly', isoDate: string): string {
	if (period === 'monthly') {
		return isoDate.slice(0, 7);
	}
	// ISO-8601 주차 계산 (moment 미지원 환경 폴백)
	const [y, m, d] = isoDate.split('-').map(Number);
	const date = new Date(Date.UTC(y, m - 1, d));
	const dayNum = date.getUTCDay() || 7;
	date.setUTCDate(date.getUTCDate() + 4 - dayNum);
	const yearStart = new Date(Date.UTC(date.getUTCFullYear(), 0, 1));
	const weekNo = Math.ceil((((date.getTime() - yearStart.getTime()) / DAY_MS) + 1) / 7);
	return `${date.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
}

async function readJsonFileIfExists(app: App, path: string): Promise<unknown | null> {
	try {
		if (!app.vault?.adapter) return null;
		const exists = await app.vault.adapter.exists(path);
		if (!exists) return null;
		const raw = await app.vault.adapter.read(path);
		return JSON.parse(raw) as unknown;
	} catch {
		return null;
	}
}

/**
 * `.obsidian/core-plugins.json`을 읽어 코어 플러그인 활성화 여부를 반환합니다.
 * - 객체 형식(`{ "daily-notes": true/false }`): 키가 boolean일 때만 해당 값 반환, 누락 시 `null`
 * - 구버전 배열 형식(`["daily-notes", ...]`): 포함 여부 반환
 * - 파일 없음/파싱 실패 시 `null`(알 수 없음)을 반환해 하위 호환을 유지합니다.
 */
export async function isCorePluginEnabled(
	app: App,
	pluginId: string,
): Promise<boolean | null> {
	const configDir = app.vault?.configDir;
	if (!configDir) return null;
	const raw = await readJsonFileIfExists(app, normalizePath(`${configDir}/core-plugins.json`));
	if (raw === null) return null;
	if (Array.isArray(raw)) {
		return raw.includes(pluginId);
	}
	if (typeof raw === 'object') {
		const value = (raw as Record<string, unknown>)[pluginId];
		return typeof value === 'boolean' ? value : null;
	}
	return null;
}

/**
 * `.obsidian/community-plugins.json` 배열을 읽어 커뮤니티 플러그인 활성화 여부를 반환합니다.
 * 파일이 없거나 배열 형식이 아니면 `null`(알 수 없음)을 반환합니다.
 */
export async function isCommunityPluginEnabled(
	app: App,
	pluginId: string,
): Promise<boolean | null> {
	const configDir = app.vault?.configDir;
	if (!configDir) return null;
	const raw = await readJsonFileIfExists(
		app,
		normalizePath(`${configDir}/community-plugins.json`),
	);
	if (!Array.isArray(raw)) return null;
	return raw.includes(pluginId);
}

/**
 * 코어 Daily Notes 설정과 Periodic Notes 설정을 순차 확인해 유효한 데일리노트 설정을 반환합니다.
 * 우선순위:
 * 1. 코어 daily-notes가 명시적으로 비활성(false)이 아니고 daily-notes.json이 있으면 코어 설정
 * 2. Periodic Notes가 명시적으로 비활성(false)이 아니고 daily.enabled !== false이면 Periodic Notes 설정
 * 3. 기본값(YYYY-MM-DD)
 */
export async function resolveDailyNoteConfig(app: App): Promise<DailyNoteConfig> {
	const configDir = app.vault?.configDir;
	if (!configDir) {
		return { folder: '', format: 'YYYY-MM-DD', template: '', source: 'default' };
	}

	const coreEnabled = await isCorePluginEnabled(app, 'daily-notes');
	if (coreEnabled !== false) {
		const coreConfigPath = normalizePath(`${configDir}/daily-notes.json`);
		const coreRaw = await readJsonFileIfExists(app, coreConfigPath);
		if (coreRaw && typeof coreRaw === 'object' && !Array.isArray(coreRaw)) {
			const core = coreRaw as CoreDailyNotesJson;
			return {
				folder: asTrimmedString(core.folder),
				format: asTrimmedString(core.format) || 'YYYY-MM-DD',
				template: asTrimmedString(core.template),
				source: 'daily-notes',
			};
		}
	}

	const periodicEnabled = await isCommunityPluginEnabled(app, 'periodic-notes');
	if (periodicEnabled !== false) {
		const periodicPath = normalizePath(`${configDir}/plugins/periodic-notes/data.json`);
		const periodicRaw = await readJsonFileIfExists(app, periodicPath);
		if (periodicRaw && typeof periodicRaw === 'object' && !Array.isArray(periodicRaw)) {
			const daily = (periodicRaw as PeriodicNotesDataJson).daily;
			if (daily && typeof daily === 'object' && !Array.isArray(daily) && daily.enabled !== false) {
				return {
					folder: asTrimmedString(daily.folder),
					format: asTrimmedString(daily.format) || 'YYYY-MM-DD',
					template: asTrimmedString(daily.template),
					source: 'periodic-notes',
				};
			}
		}
	}

	return { folder: '', format: 'YYYY-MM-DD', template: '', source: 'default' };
}

/**
 * Periodic Notes 설정을 기반으로 주간·월간 노트 설정을 반환합니다.
 * Periodic Notes 플러그인이 명시적으로 비활성(false)이면 기본값으로 폴백합니다.
 */
export async function resolvePeriodicNoteConfig(
	app: App,
	period: 'weekly' | 'monthly',
): Promise<PeriodicNoteConfig> {
	const defaultFormat = period === 'weekly' ? 'YYYY-[W]ww' : 'YYYY-MM';
	const configDir = app.vault?.configDir;
	if (!configDir) {
		return { period, folder: '', format: defaultFormat, template: '', source: 'default' };
	}

	const periodicEnabled = await isCommunityPluginEnabled(app, 'periodic-notes');
	if (periodicEnabled === false) {
		return { period, folder: '', format: defaultFormat, template: '', source: 'default' };
	}

	const periodicPath = normalizePath(`${configDir}/plugins/periodic-notes/data.json`);
	const periodicRaw = await readJsonFileIfExists(app, periodicPath);
	if (periodicRaw && typeof periodicRaw === 'object' && !Array.isArray(periodicRaw)) {
		const section = (periodicRaw as PeriodicNotesDataJson)[period];
		if (section && typeof section === 'object' && !Array.isArray(section) && section.enabled !== false) {
			return {
				period,
				folder: asTrimmedString(section.folder),
				format: asTrimmedString(section.format) || defaultFormat,
				template: asTrimmedString(section.template),
				source: 'periodic-notes',
			};
		}
	}

	return { period, folder: '', format: defaultFormat, template: '', source: 'default' };
}

/**
 * 볼트 상대 경로에서 부모 폴더 경로와 확장자를 제외한 basename을 분리합니다.
 * format에 하위 폴더('/')가 포함된 경우에도 exactPath 기준으로 정확히 부모 폴더를 구합니다.
 */
function splitParentAndBasename(filePath: string): { parentFolder: string; basename: string } {
	const normalized = normalizePath(filePath);
	const lastSlash = normalized.lastIndexOf('/');
	const parentFolder = lastSlash >= 0 ? normalized.slice(0, lastSlash) : '';
	const fileName = lastSlash >= 0 ? normalized.slice(lastSlash + 1) : normalized;
	return { parentFolder, basename: fileName.replace(/\.md$/i, '') };
}

/**
 * 후보 파일의 basename이 기대 날짜 basename + 허용 구분자로 시작하는지 검사합니다.
 * macOS 한글 파일명의 NFD/NFC 차이를 피하기 위해 양쪽 모두 NFC로 정규화합니다.
 */
function matchesDatePrefixWithSeparator(
	candidateBasename: string,
	expectedBasename: string,
): boolean {
	const expected = expectedBasename.normalize('NFC');
	const candidate = candidateBasename.normalize('NFC');
	if (!expected || candidate.length <= expected.length) return false;
	if (!candidate.startsWith(expected)) return false;
	return FALLBACK_TITLE_SEPARATORS.has(candidate.charAt(expected.length));
}

/**
 * 볼트 내 마크다운 파일을 부모 폴더 경로별로 1회 인덱싱합니다.
 */
function buildMarkdownFolderIndex(app: App): Map<string, TFile[]> {
	const index = new Map<string, TFile[]>();
	const files = app.vault?.getMarkdownFiles?.() ?? [];
	for (const file of files) {
		if (!(file instanceof TFile)) continue;
		const { parentFolder } = splitParentAndBasename(file.path);
		const bucket = index.get(parentFolder);
		if (bucket) {
			bucket.push(file);
		} else {
			index.set(parentFolder, [file]);
		}
	}
	return index;
}

/**
 * 표준 경로(`exactPath`)로 데일리노트를 찾고, 정확 일치가 없을 때만 동일 부모 폴더 내에서
 * 날짜 접두사 + 구분자 규칙으로 폴백 탐색합니다.
 */
export function findDailyNoteFileForExactPath(
	app: App,
	exactPath: string,
	opts?: { matchMode?: DailyNoteFallbackMatchMode; folderIndex?: Map<string, TFile[]> },
): { file: TFile | null; isFallback: boolean } {
	const exact = app.vault.getAbstractFileByPath(exactPath);
	if (exact instanceof TFile) {
		return { file: exact, isFallback: false };
	}

	const { parentFolder, basename: expectedBasename } = splitParentAndBasename(exactPath);
	const index = opts?.folderIndex ?? buildMarkdownFolderIndex(app);
	const siblings = index.get(parentFolder) ?? [];
	const matches = siblings
		.filter((f) => matchesDatePrefixWithSeparator(splitParentAndBasename(f.path).basename, expectedBasename))
		.sort((a, b) => a.path.localeCompare(b.path));

	if (matches.length === 0) {
		return { file: null, isFallback: false };
	}
	if ((opts?.matchMode ?? 'first') === 'unique') {
		return matches.length === 1
			? { file: matches[0], isFallback: true }
			: { file: null, isFallback: false };
	}
	return { file: matches[0], isFallback: true };
}

/**
 * 대상 날짜의 데일리노트를 설정 기반 표준 경로로 찾고, 없으면 날짜 접두사 폴백 규칙으로 탐색합니다.
 */
export async function findDailyNoteFileForDate(
	app: App,
	targetDate?: string,
	opts?: { matchMode?: DailyNoteFallbackMatchMode },
): Promise<ResolvedDailyNoteFile> {
	const exactPath = await getDailyNotePath(app, targetDate);
	const { file, isFallback } = findDailyNoteFileForExactPath(app, exactPath, {
		matchMode: opts?.matchMode ?? 'first',
	});
	return {
		file,
		exactPath,
		path: file ? file.path : exactPath,
		isFallback,
	};
}

function buildMarkdownPathFromConfig(folder: string, filename: string): string {
	const cleaned = filename.replace(/\.md$/i, '');
	return folder ? normalizePath(`${folder}/${cleaned}.md`) : normalizePath(`${cleaned}.md`);
}

/**
 * 이미 해석된 DailyNoteConfig와 대상 날짜로 데일리노트 표준 볼트 경로를 계산하는 순수 헬퍼.
 * targetDate가 비어 있지 않으면 YYYY-MM-DD 형식과 달력 유효성을 엄격히 검증합니다.
 */
export function resolveDailyNotePathFromConfig(
	config: DailyNoteConfig,
	targetDate?: string,
): string {
	const validatedDate =
		targetDate !== undefined && targetDate.trim() !== '' ? parseStrictIsoDate(targetDate) : undefined;
	const fallback = validatedDate ?? getTodayIsoDate();
	const filename = formatWithMoment(validatedDate, config.format, fallback);
	return buildMarkdownPathFromConfig(config.folder, filename);
}

/**
 * Obsidian Daily Notes / Periodic Notes 설정을 기반으로 데일리 노트 경로를 반환합니다.
 * targetDate가 전달되면 YYYY-MM-DD 형식과 달력 유효성을 검증하고, 생략 시 오늘의 노트를 반환합니다.
 */
export async function getDailyNotePath(app: App, targetDate?: string): Promise<string> {
	const config = await resolveDailyNoteConfig(app);
	return resolveDailyNotePathFromConfig(config, targetDate);
}

/**
 * Periodic Notes 설정을 기반으로 주간 또는 월간 노트 경로를 반환합니다.
 */
export async function getPeriodicNotePath(
	app: App,
	period: 'weekly' | 'monthly',
	referenceDate?: string,
): Promise<string> {
	const validatedDate =
		referenceDate !== undefined && referenceDate.trim() !== ''
			? parseStrictIsoDate(referenceDate)
			: getTodayIsoDate();
	const config = await resolvePeriodicNoteConfig(app, period);
	const fallback = formatPeriodicFallback(period, validatedDate);
	const filename = formatWithMoment(validatedDate, config.format, fallback);
	return buildMarkdownPathFromConfig(config.folder, filename);
}

/**
 * 지정된 날짜 범위(양끝 포함) 내 볼트에 실제 존재하는 데일리노트를 날짜 오름차순으로 수집합니다.
 */
export async function listDailyNotesInRange(
	app: App,
	startDate: string,
	endDate: string,
	opts?: { maxDays?: number },
): Promise<DailyNoteEntry[]> {
	const start = parseStrictIsoDate(startDate);
	const end = parseStrictIsoDate(endDate);
	const totalDays = calculateInclusiveDateRangeDays(start, end);
	const maxDays = opts?.maxDays ?? DEFAULT_MAX_DAILY_RANGE_DAYS;
	if (totalDays > maxDays) {
		throw new Error(`Date range too large: ${totalDays} days (maximum allowed: ${maxDays} days).`);
	}

	const config = await resolveDailyNoteConfig(app);
	const entries: DailyNoteEntry[] = [];
	const startMs = isoDateToUtcMs(start);
	// 첫 정확 일치 미스가 발생할 때만 1회 폴더별 파일 맵을 지연 생성합니다.
	let folderIndex: Map<string, TFile[]> | null = null;

	for (let offset = 0; offset < totalDays; offset++) {
		const dateStr = utcMsToIsoDate(startMs + offset * DAY_MS);
		const notePath = resolveDailyNotePathFromConfig(config, dateStr);
		const abs = app.vault.getAbstractFileByPath(notePath);
		if (abs instanceof TFile) {
			entries.push({ date: dateStr, path: abs.path, file: abs });
			continue;
		}
		if (folderIndex === null) {
			folderIndex = buildMarkdownFolderIndex(app);
		}
		const { file } = findDailyNoteFileForExactPath(app, notePath, {
			matchMode: 'first',
			folderIndex,
		});
		if (file) {
			entries.push({ date: dateStr, path: file.path, file });
		}
	}

	return entries;
}

/**
 * 데일리노트 템플릿의 코어 Daily Notes 변수(`{{title}}`, `{{date}}`, `{{date:FORMAT}}`, `{{time}}`, `{{time:FORMAT}}`)를 치환합니다.
 * `window.moment` 미지원 환경에서는 `YYYY-MM-DD` / `HH:mm` 기본 포맷으로 폴백합니다.
 */
export function renderDailyNoteTemplateVariables(
	rawTemplate: string,
	vars: { targetDate?: string; title?: string },
): string {
	if (!rawTemplate || !rawTemplate.includes('{{')) {
		return rawTemplate;
	}
	const validatedDate =
		vars.targetDate !== undefined && vars.targetDate.trim() !== ''
			? parseStrictIsoDate(vars.targetDate)
			: undefined;
	const fallbackDate = validatedDate ?? getTodayIsoDate();
	const now = new Date();
	const fallbackTime = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
	const title = vars.title ?? '';

	return rawTemplate.replace(
		/\{\{(title|date|time)(?::([^}]+))?\}\}/g,
		(_match, kind: string, customFormat?: string) => {
			if (kind === 'title') {
				return title;
			}
			const fmt = customFormat?.trim();
			if (kind === 'date') {
				return formatWithMoment(validatedDate, fmt || 'YYYY-MM-DD', fallbackDate);
			}
			// time 변수는 항상 현재 로컬 시각 기준으로 포맷팅합니다.
			return formatWithMoment(undefined, fmt || 'HH:mm', fallbackTime);
		},
	);
}

/**
 * 데일리노트 템플릿 경로가 볼트에 존재하면 원문을 읽어 반환합니다.
 * `vars`가 전달되면 코어 Daily Notes 템플릿 변수를 치환해 반환합니다.
 */
export async function readDailyNoteTemplateContent(
	app: App,
	templatePath: string,
	vars?: { targetDate?: string; title?: string },
): Promise<string> {
	if (!templatePath) return '';
	const normalized = templatePath.toLowerCase().endsWith('.md')
		? normalizePath(templatePath)
		: normalizePath(`${templatePath}.md`);
	const abs = app.vault.getAbstractFileByPath(normalized);
	if (abs instanceof TFile) {
		try {
			const raw = await app.vault.read(abs);
			return vars ? renderDailyNoteTemplateVariables(raw, vars) : raw;
		} catch {
			return '';
		}
	}
	return '';
}

const TEMPLATER_DEBOUNCE_MS = 150;
const TEMPLATER_MAX_WAIT_MS = 1200;

/**
 * 새 데일리노트 생성 직후 Templater 플러그인의 비동기 덮어쓰기와 경합하지 않도록 짧게 안정화 대기합니다.
 * Templater가 비활성이고 템플릿에 `<%` 구문도 없으면 즉시 반환합니다.
 */
export async function waitForTemplaterIfNeeded(
	app: App,
	file: TFile,
	rawTemplate?: string,
): Promise<void> {
	const hasTemplaterSyntax = Boolean(rawTemplate && rawTemplate.includes('<%'));
	const templaterEnabled = hasTemplaterSyntax
		? true
		: (await isCommunityPluginEnabled(app, 'templater-obsidian')) === true;

	if (!templaterEnabled) {
		return;
	}

	if (typeof app.vault?.on !== 'function') {
		return;
	}

	await new Promise<void>((resolve) => {
		let settled = false;
		let debounceTimer: number | null = null;
		let maxTimer: number | null = null;
		let modifyRef: ReturnType<App['vault']['on']> | null = null;

		const scheduleSettle = (fn: () => void, ms: number): number => {
			const win = typeof window !== 'undefined' ? window : globalThis;
			return win.setTimeout(fn, ms) as unknown as number;
		};

		const clearTimer = (id: number | null): void => {
			if (id === null) return;
			const win = typeof window !== 'undefined' ? window : globalThis;
			win.clearTimeout(id);
		};

		const finish = (): void => {
			if (settled) return;
			settled = true;
			clearTimer(debounceTimer);
			clearTimer(maxTimer);
			debounceTimer = null;
			maxTimer = null;
			if (modifyRef) {
				app.vault.offref?.(modifyRef);
				modifyRef = null;
			}
			resolve();
		};

		try {
			modifyRef = app.vault.on('modify', (modified) => {
				if (modified?.path !== file.path) return;
				clearTimer(debounceTimer);
				debounceTimer = scheduleSettle(finish, TEMPLATER_DEBOUNCE_MS);
			});
			maxTimer = scheduleSettle(finish, TEMPLATER_MAX_WAIT_MS);
		} catch {
			finish();
		}
	});
}

/**
 * 대상 날짜의 데일리노트가 있으면 반환하고, 없으면 부모 폴더 및 템플릿(변수 치환 포함)을 반영해 안전하게 생성합니다.
 * 이미 해석한 `resolvedConfig`가 전달되면 설정 파일 중복 읽기를 생략합니다.
 */
export async function ensureDailyNoteFile(
	app: App,
	targetDate?: string,
	resolvedConfig?: DailyNoteConfig,
): Promise<{ file: TFile; path: string; created: boolean; templateContent?: string }> {
	const config = resolvedConfig ?? (await resolveDailyNoteConfig(app));
	const notePath = resolveDailyNotePathFromConfig(config, targetDate);

	const { file: existing } = findDailyNoteFileForExactPath(app, notePath, {
		matchMode: 'unique',
	});
	if (existing) {
		return { file: existing, path: existing.path, created: false };
	}

	await ensureFolderExists(app, notePath);
	const { basename } = splitParentAndBasename(notePath);
	const rawTemplate = await readDailyNoteTemplateContent(app, config.template);
	const initialContent = rawTemplate
		? renderDailyNoteTemplateVariables(rawTemplate, { targetDate, title: basename })
		: '';
	const createdFile = await app.vault.create(notePath, initialContent);
	return { file: createdFile, path: notePath, created: true, templateContent: rawTemplate };
}

/** insertIntoDailyNote 실행 옵션 */
export interface InsertIntoDailyNoteParams {
	/** 대상 날짜(YYYY-MM-DD). 생략 시 오늘 */
	targetDate?: string;
	/** 삽입할 마크다운 본문 */
	content: string;
	/** 삽입 대상 헤딩 (생략 시 파일 끝 추가) */
	heading?: string;
	/** 헤딩 삽입 위치 (기본 'end') */
	position?: 'start' | 'end';
	/** 대상 데일리노트가 없을 때 자동 생성 여부 (기본 true) */
	createIfMissing?: boolean;
}

/** insertIntoDailyNote 실행 결과 */
export interface InsertIntoDailyNoteResult {
	file: TFile;
	path: string;
	createdNote: boolean;
	/** 파일에 실제 삽입된 블록(Undo/재저장 치환 시 EOL 보존 매칭용) */
	insertedBlock: string;
}

/**
 * 데일리노트의 지정 헤딩 아래 또는 파일 끝에 내용을 안전하게 삽입합니다.
 * 기존 파일의 줄바꿈 형식(CRLF/LF)을 보존하며, Undo에 사용할 수 있는 `insertedBlock`을 반환합니다.
 */
export async function insertIntoDailyNote(
	app: App,
	params: InsertIntoDailyNoteParams,
): Promise<InsertIntoDailyNoteResult> {
	const shouldCreate = params.createIfMissing !== false;
	const config = await resolveDailyNoteConfig(app);
	const notePath = resolveDailyNotePathFromConfig(config, params.targetDate);

	let file: TFile;
	let createdNote = false;
	let rawTemplateContent: string | undefined;
	const { file: existing } = findDailyNoteFileForExactPath(app, notePath, {
		matchMode: 'unique',
	});
	if (existing) {
		file = existing;
	} else if (shouldCreate) {
		const ensured = await ensureDailyNoteFile(app, params.targetDate, config);
		file = ensured.file;
		createdNote = ensured.created;
		rawTemplateContent = ensured.templateContent;
	} else {
		throw new Error(`Daily note does not exist: ${notePath}`);
	}

	if (createdNote) {
		await waitForTemplaterIfNeeded(app, file, rawTemplateContent);
	}

	const trimmedHeading = params.heading?.trim() ?? '';
	let insertedBlock = '';
	const computeNext = (currentContent: string): string => {
		const eol: '\n' | '\r\n' = currentContent.includes('\r\n') ? '\r\n' : '\n';
		const normalizedContent = params.content.replace(/\r?\n/g, eol);

		if (trimmedHeading) {
			const editResult = applyHeadingEdit(currentContent, {
				heading: trimmedHeading,
				insertContent: normalizedContent,
				position: params.position ?? 'end',
				createIfMissing: true,
			});
			if (!editResult.ok) {
				throw new Error(editResult.message);
			}
			insertedBlock = normalizedContent;
			return editResult.proposedContent;
		}

		const separator = currentContent.trim().length > 0 ? `${eol}${eol}` : '';
		insertedBlock = `${separator}${normalizedContent}${eol}`;
		return `${currentContent}${insertedBlock}`;
	};

	if (typeof app.vault.process === 'function') {
		await app.vault.process(file, computeNext);
	} else {
		const currentContent = await app.vault.read(file);
		const nextContent = computeNext(currentContent);
		await app.vault.modify(file, nextContent);
	}

	return {
		file,
		path: file.path,
		createdNote,
		insertedBlock,
	};
}

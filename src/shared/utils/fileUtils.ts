import { TFile, normalizePath, App, FileSystemAdapter, Platform } from 'obsidian';

/**
 * 볼트 파일 시스템의 로컬 절대 경로를 반환합니다.
 * 모바일 환경에서는 로컬 파일시스템 절대 경로를 사용하지 않으므로 빈 문자열을 반환합니다.
 */
export function getVaultBasePath(appOrPlugin: App | { app?: App; vault?: { adapter: unknown } }): string {
	if (typeof Platform !== 'undefined' && Boolean(Platform?.isMobile)) {
		return '';
	}
	const app = 'app' in appOrPlugin && appOrPlugin.app ? appOrPlugin.app : (appOrPlugin as App);
	const adapter = app?.vault?.adapter;
	try {
		if (typeof (adapter as unknown as { getBasePath?: () => string })?.getBasePath === 'function') {
			return (adapter as unknown as { getBasePath: () => string }).getBasePath();
		}
		if (typeof FileSystemAdapter !== 'undefined' && FileSystemAdapter && adapter instanceof FileSystemAdapter) {
			return adapter.getBasePath();
		}
	} catch {
		// FileSystemAdapter 미지원 또는 getBasePath 예외 환경 무시
	}
	return typeof process !== 'undefined' && typeof process.cwd === 'function' ? process.cwd() : '';
}

/**
 * 데스크탑(Electron/Node) 환경에서는 네이티브 `path.join`을 사용하고,
 * Node 모듈이 없는 모바일 환경에서는 순수 문자열 결합으로 안전하게 폴백합니다.
 */
export function joinSystemPath(...segments: string[]): string {
	const filtered = segments.filter((s) => s.length > 0);
	if (filtered.length === 0) return '';

	const isMobile = typeof Platform !== 'undefined' && Boolean(Platform?.isMobile);
	if (!isMobile) {
		try {
			const pathModName = ['pa', 'th'].join('');
			if (typeof window !== 'undefined') {
				const win = window as unknown as {
					require?: (mod: string) => { join?: (...args: string[]) => string };
				};
				if (typeof win.require === 'function') {
					const pathMod = win.require(pathModName);
					if (pathMod && typeof pathMod.join === 'function') {
						return pathMod.join(...filtered);
					}
				}
			}
			 
			const nodeRequire = typeof require === 'function'
				? (require as unknown as (mod: string) => { join?: (...args: string[]) => string })
				: undefined;
			if (typeof nodeRequire === 'function') {
				const pathMod = nodeRequire(pathModName);
				if (pathMod && typeof pathMod.join === 'function') {
					return pathMod.join(...filtered);
				}
			}
		} catch {
			// 모바일 등 path 모듈 미지원 환경에서는 아래 순수 JS 폴백 사용
		}
	}

	const sep = filtered[0].includes('\\') ? '\\' : '/';
	return filtered
		.map((seg, idx) => {
			let s = seg;
			if (idx > 0) s = s.replace(/^[/\\]+/, '');
			if (idx < filtered.length - 1) s = s.replace(/[/\\]+$/, '');
			return s;
		})
		.filter((s) => s.length > 0)
		.join(sep);
}

/**
 * 입력된 파일 경로(절대 경로 또는 상대 경로)를 볼트 루트 기준 상대 경로로 정규화합니다.
 * Windows 및 macOS/Linux의 경로 구분자(/ vs \), 드라이브 문자 대소문자(c: vs C:)를 완전하게 처리합니다.
 */
export function toVaultRelativePath(
	appOrBasePath: App | { app?: App; vault?: { adapter: unknown } } | string,
	inputPath: string,
): string {
	if (!inputPath) return '';

	const vaultBase = typeof appOrBasePath === 'string'
		? appOrBasePath
		: getVaultBasePath(appOrBasePath);

	// 경로 구분자를 모두 / 로 통일
	const normalizedInput = inputPath.replace(/\\/g, '/');
	const normalizedBase = vaultBase.replace(/\\/g, '/').replace(/\/+$/, '');

	if (normalizedBase) {
		// Windows 환경(드라이브 문자 포함) 고려하여 대소문자 무시 비교
		const isWin = (typeof process !== 'undefined' && process.platform === 'win32') || /^[a-zA-Z]:\//.test(normalizedBase);
		const inputToCompare = isWin ? normalizedInput.toLowerCase() : normalizedInput;
		const baseToCompare = isWin ? normalizedBase.toLowerCase() : normalizedBase;

		if (inputToCompare === baseToCompare || inputToCompare.startsWith(baseToCompare + '/')) {
			let rel = normalizedInput.slice(normalizedBase.length);
			if (rel.startsWith('/')) {
				rel = rel.slice(1);
			}
			return normalizePath(rel);
		}
	}

	return normalizePath(normalizedInput);
}

async function vaultPathExistsOnAdapter(app: App, targetPath: string): Promise<boolean> {
	const adapter = app.vault?.adapter as { exists?: (p: string) => Promise<boolean> } | undefined;
	if (typeof adapter?.exists !== 'function') return false;
	try {
		return await adapter.exists(targetPath);
	} catch {
		return false;
	}
}

/**
 * 볼트 내 경로(대소문자 무시) 충돌 여부를 확인합니다.
 * Windows NTFS / macOS APFS 환경에서 대소문자만 다른 기존 파일·폴더와의 충돌을 사전에 감지합니다.
 */
export function hasVaultPathCollision(app: App, targetPath: string): boolean {
	const normTarget = normalizePath(targetPath);
	if (!normTarget) return false;

	if (app.vault?.getAbstractFileByPath?.(normTarget)) {
		return true;
	}

	const targetLower = normTarget.toLowerCase();
	const lastSlash = normTarget.lastIndexOf('/');
	const parentPath = lastSlash > 0 ? normTarget.slice(0, lastSlash) : '/';
	const parent = app.vault?.getAbstractFileByPath?.(parentPath);
	const children = (parent as { children?: Array<{ path?: string }> } | null | undefined)?.children;
	if (Array.isArray(children)) {
		for (const child of children) {
			if (typeof child?.path === 'string' && normalizePath(child.path).toLowerCase() === targetLower) {
				return true;
			}
		}
	}

	const loadedFiles = app.vault?.getAllLoadedFiles?.();
	if (Array.isArray(loadedFiles) && loadedFiles.length > 0) {
		return loadedFiles.some(
			(f) => typeof f?.path === 'string' && normalizePath(f.path).toLowerCase() === targetLower,
		);
	}

	const files = app.vault?.getFiles?.();
	if (Array.isArray(files) && files.length > 0) {
		return files.some(
			(f) => typeof f?.path === 'string' && normalizePath(f.path).toLowerCase() === targetLower,
		);
	}

	return false;
}

/** 경로의 부모 폴더가 존재하지 않으면 재귀적으로 생성 */
export async function ensureFolderExists(app: App, filePath: string): Promise<void> {
	const normPath = normalizePath(filePath);
	const lastSlash = normPath.lastIndexOf('/');
	if (lastSlash === -1) return; // 최상위 경로

	const folderPath = normPath.substring(0, lastSlash);
	const folder = app.vault.getAbstractFileByPath(folderPath);

	if (!folder) {
		if (await vaultPathExistsOnAdapter(app, folderPath)) {
			return;
		}
		await ensureFolderExists(app, folderPath);
		try {
			await app.vault.createFolder(folderPath);
		} catch (err: unknown) {
			if (!(await vaultPathExistsOnAdapter(app, folderPath))) {
				throw err;
			}
		}
	}
}

/** 마크다운 파일(.md)인지 확인 */
export function isMarkdownFile(file: unknown): file is TFile {
	return file instanceof TFile && file.extension === 'md';
}

/** 파일명에서 확장자 추출 (소문자, 점 제외) */
export function getFileExtension(fileName: string): string {
	const lastDot = fileName.lastIndexOf('.');
	if (lastDot <= 0) return '';
	return fileName.slice(lastDot + 1).toLowerCase();
}

/** Windows 예약 디바이스 이름 패턴 (대소문자 무시, 확장자 포함 가능) */
const WINDOWS_RESERVED_NAMES = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(\..*)?$/i;

/** 자동 생성 파일명 기본(stem) 최대 UTF-8 바이트 수 (한글 macOS NFD 확장·확장자·충돌 접미사 여유 확보) */
export const DEFAULT_FILENAME_MAX_UTF8_BYTES = 160;

/** 자동 생성 파일명 타임스탬프 포맷 스타일 */
export type FilenameTimestampStyle =
	| 'date'
	| 'date-min'
	| 'date-sec'
	| 'compact-yymmdd'
	| 'compact-sec';

const utf8Encoder = new TextEncoder();

/**
 * 문자열을 UTF-8 바이트 한도 이내로 코드포인트 단위로 안전하게 절단합니다.
 * 서로게이트 페어(이모지 등)가 깨지지 않도록 보장하고, 절단 직후 노출된 후행 점/공백/구분자를 제거합니다.
 */
export function truncateByUtf8Bytes(
	input: string,
	maxBytes: number = DEFAULT_FILENAME_MAX_UTF8_BYTES,
): string {
	if (!input || maxBytes <= 0) return '';
	if (utf8Encoder.encode(input).length <= maxBytes) {
		return input.replace(/[._\s-]+$/, '');
	}

	let result = '';
	let usedBytes = 0;
	for (const ch of input) {
		const chBytes = utf8Encoder.encode(ch).length;
		if (usedBytes + chBytes > maxBytes) break;
		result += ch;
		usedBytes += chBytes;
	}
	return result.replace(/[._\s-]+$/, '');
}

/**
 * 새로 자동 생성되는 파일명의 기본명(확장자 제외 stem)을 크로스플랫폼 안전하고 공백 없는 문자열로 정제합니다.
 * - 제어문자, OS 금지문자, Obsidian 링크 충돌 문자(`#`, `^`, `[`, `]`), 모든 공백을 `_`로 치환
 * - 연속 `_` 압축 및 선행/후행 점·공백·구분자 제거 (숨김 파일·Windows 후행 점 오류 차단)
 * - UTF-8 바이트 상한 절단 및 Windows 예약 디바이스 이름 접두사 `_` 보정
 * - 기존 사용자 노트 탐색/읽기용 `sanitizeFilename()` / `sanitizeFilePath()` 동작에는 영향을 주지 않습니다.
 */
export function sanitizeGeneratedFilename(
	rawName: string,
	opts?: {
		fallback?: string;
		maxBytes?: number;
	},
): string {
	const fallback = opts?.fallback ?? '';
	const maxBytes = opts?.maxBytes ?? DEFAULT_FILENAME_MAX_UTF8_BYTES;

	if (!rawName) return fallback;

	let cleaned = rawName
		.replace(/[\r\n\t\p{Cc}]/gu, '_')
		.replace(/[\\/:*?"<>|#^[\]]/g, '_')
		.replace(/\s+/g, '_')
		.replace(/_+/g, '_')
		.replace(/^[._\s-]+/, '')
		.replace(/[._\s-]+$/, '');

	cleaned = truncateByUtf8Bytes(cleaned, maxBytes).replace(/[._\s-]+$/, '');

	if (!cleaned || cleaned === '.' || cleaned === '..') {
		return fallback;
	}

	if (WINDOWS_RESERVED_NAMES.test(cleaned)) {
		cleaned = `_${cleaned}`;
	}

	return cleaned;
}

/**
 * 자동 생성 파일명에 사용할 일관된 타임스탬프 문자열을 반환합니다.
 */
export function formatFilenameTimestamp(
	date: Date,
	style: FilenameTimestampStyle,
): string {
	const yyyy = String(date.getFullYear());
	const yy = yyyy.slice(2);
	const mm = String(date.getMonth() + 1).padStart(2, '0');
	const dd = String(date.getDate()).padStart(2, '0');
	const hh = String(date.getHours()).padStart(2, '0');
	const min = String(date.getMinutes()).padStart(2, '0');
	const ss = String(date.getSeconds()).padStart(2, '0');

	switch (style) {
		case 'date':
			return `${yyyy}-${mm}-${dd}`;
		case 'date-min':
			return `${yyyy}-${mm}-${dd}_${hh}${min}`;
		case 'date-sec':
			return `${yyyy}-${mm}-${dd}_${hh}${min}${ss}`;
		case 'compact-yymmdd':
			return `${yy}${mm}${dd}_${hh}${min}`;
		case 'compact-sec':
			return `${yyyy}${mm}${dd}_${hh}${min}${ss}`;
	}
}

/**
 * 볼트 내 경로 충돌(대소문자 무시)을 피해 `_2`, `_3` ... 접미사가 붙은 고유 경로를 반환합니다.
 * - `excludePath`와 대소문자 무시 일치하는 경로는 충돌로 간주하지 않습니다(제자리 업데이트 지원).
 * - 최대 시도 횟수(`maxAttempts`, 기본 999) 초과 시 타임스탬프+난수 접미사로 안전 폴백합니다.
 */
export function resolveUniqueVaultPath(
	app: App,
	desiredPath: string,
	opts?: {
		excludePath?: string;
		maxAttempts?: number;
	},
): string {
	const normDesired = normalizePath(desiredPath);
	const excludedLower = opts?.excludePath ? normalizePath(opts.excludePath).toLowerCase() : null;
	const maxAttempts = opts?.maxAttempts ?? 999;

	const isAvailable = (candidate: string): boolean => {
		const normCandidate = normalizePath(candidate);
		if (excludedLower !== null && normCandidate.toLowerCase() === excludedLower) {
			return true;
		}
		return !hasVaultPathCollision(app, normCandidate);
	};

	if (isAvailable(normDesired)) {
		return normDesired;
	}

	const lastSlash = normDesired.lastIndexOf('/');
	const dirPrefix = lastSlash > 0 ? `${normDesired.slice(0, lastSlash)}/` : '';
	const fileName = lastSlash > 0 ? normDesired.slice(lastSlash + 1) : normDesired;
	const lastDot = fileName.lastIndexOf('.');
	const baseName = lastDot > 0 ? fileName.slice(0, lastDot) : fileName;
	const extPart = lastDot > 0 ? fileName.slice(lastDot) : '';

	for (let i = 2; i <= maxAttempts; i++) {
		const candidate = normalizePath(`${dirPrefix}${baseName}_${i}${extPart}`);
		if (isAvailable(candidate)) {
			return candidate;
		}
	}

	const stamp = formatFilenameTimestamp(new Date(), 'compact-sec');
	const rand = Math.floor(Math.random() * 1000).toString().padStart(3, '0');
	return normalizePath(`${dirPrefix}${baseName}_${stamp}_${rand}${extPart}`);
}

/** 파일명 특수문자를 '_'로 치환하고 Windows 예약어, 제어문자 및 후행 점/공백을 안전하게 처리 */
export function sanitizeFilename(name: string): string {
	let sanitized = name
		.replace(/[\r\n\t\p{Cc}]/gu, '_')
		.replace(/[\\/:*?"<>|]/g, '_');
	// Windows에서 오류를 유발하는 후행 점 및 공백 제거
	sanitized = sanitized.replace(/[. ]+$/, '');

	// 예약된 디바이스 이름인 경우 접두사 추가
	if (WINDOWS_RESERVED_NAMES.test(sanitized)) {
		sanitized = `_${sanitized}`;
	}

	return sanitized;
}

/** .md 확장자가 없으면 추가 (대소문자 무시) */
export function enforceMarkdownExt(path: string): string {
	const norm = normalizePath(path);
	if (!norm.toLowerCase().endsWith('.md')) {
		return norm + '.md';
	}
	return norm;
}

/** 경로 전체 정제 (경로 순회 방지 + 폴더/파일명 특수문자 치환 + .md 확장자 보장) */
export function sanitizeFilePath(rawPath: string, enforceMd: boolean = true, appOrBasePath?: App | { app?: App; vault?: { adapter: unknown } } | string): string {
	let cleanedPath = rawPath.trim();
	if (!cleanedPath) return '';
	if (appOrBasePath) {
		cleanedPath = toVaultRelativePath(appOrBasePath, cleanedPath);
	}
	cleanedPath = cleanedPath.replace(/\\/g, '/');
	
	// 1. 전체가 대괄호로 감싸진 경우 ([[path]] 또는 [path]) 제거
	const wrapMatch = cleanedPath.match(/^\[+(.*?)\]+$/);
	if (wrapMatch) {
		cleanedPath = wrapMatch[1];
	} else {
		// 2. 짝이 맞지 않는 선행/후행 대괄호(LLM 오류)만 제거
		if (/^\[+/.test(cleanedPath) && !cleanedPath.includes(']')) {
			cleanedPath = cleanedPath.replace(/^\[+/, '');
		}
		if (/\]+$/.test(cleanedPath) && !cleanedPath.includes('[')) {
			cleanedPath = cleanedPath.replace(/\]+$/, '');
		}
	}

	const parts = cleanedPath.split('/');
	const safeParts = parts
		.filter((p) => p !== '..' && p !== '.')
		.map((p) => sanitizeFilename(p));
		
	const joined = safeParts.join('/');
	return enforceMd ? enforceMarkdownExt(joined) : normalizePath(joined);
}

/** 경로에서 .md를 제외한 파일명만 추출 (Windows 백슬래시 및 대소문자 지원) */
export function extractFileName(path: string): string {
	return path.replace(/\.md$/i, '').split(/[/\\]/).pop() ?? '';
}

/** 파일의 프론트매터에 태그를 추가합니다. */
export async function insertTagIntoFrontmatter(app: App, file: TFile, tag: string): Promise<void> {
	await app.fileManager.processFrontMatter(file, (frontmatter: unknown) => {
		const fm = frontmatter as Record<string, unknown>;
		const tagValue = tag.replace('#', '');

		if (!fm.tags) {
			fm.tags = [tagValue];
		} else if (Array.isArray(fm.tags)) {
			const tagsArray = fm.tags as unknown[];
			if (!tagsArray.includes(tagValue)) tagsArray.push(tagValue);
		} else {
			fm.tags = [fm.tags, tagValue];
		}
	});
}

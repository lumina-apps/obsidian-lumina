/**
 * vault.adapter 기반 Agent Skills 스캐너 및 안전 리소스 로더.
 * 일반 폴더와 점(.)으로 시작하는 숨김 폴더(.lumina/skills 등)를 데스크탑/모바일 동일하게 탐색합니다.
 */

import { normalizePath, type App } from 'obsidian';
import type { SkillMetadata, SkillScanResult, SkillSkippedEntry } from '../../shared/types/skill.types';
import { parseSkillMarkdown } from './skillParser';
import { normalizeSkillRootPath } from './skillSettings';

/** 단일 스킬 파일/리소스 최대 읽기 크기 (100 KB) */
export const MAX_SKILL_FILE_BYTES = 100 * 1024;
/** 스킬 루트 하위 최대 탐색 깊이 */
export const MAX_SCAN_DEPTH = 4;
/** 번들 리소스 탐색 최대 깊이 */
const MAX_RESOURCE_DEPTH = 3;
/** 단일 스킬당 수집할 최대 리소스 경로 수 */
export const MAX_RESOURCES_PER_SKILL = 100;

/** 텍스트 리소스로 안전하게 읽을 수 없는 바이너리 확장자 목록 */
const BINARY_RESOURCE_EXTENSIONS = new Set([
	'png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'ico', 'tiff',
	'pdf', 'zip', 'tar', 'gz', '7z', 'rar',
	'mp3', 'wav', 'ogg', 'm4a', 'mp4', 'webm', 'mov',
	'exe', 'dll', 'so', 'dylib', 'wasm', 'bin',
]);

/**
 * 스킬 디렉터리 내부의 상대 경로를 안전하게 해석합니다.
 * 상위 경로 이동('..'), 절대 경로, null 바이트, 디렉터리 탈출을 차단합니다.
 */
export function resolveSkillSubpath(skillDirPath: string, relativePath: string): string | null {
	if (typeof skillDirPath !== 'string' || typeof relativePath !== 'string') return null;
	if (!skillDirPath.trim() || !relativePath.trim()) return null;
	if (relativePath.includes('\0')) return null;

	const unifiedRel = relativePath.trim().replace(/\\/g, '/');
	if (unifiedRel.startsWith('/') || /^[a-zA-Z]:/.test(unifiedRel)) {
		return null;
	}

	const segments = unifiedRel.split('/');
	if (segments.some((seg) => seg === '' || seg === '.' || seg === '..')) {
		return null;
	}

	const normDir = normalizePath(skillDirPath);
	const resolved = normalizePath(`${normDir}/${unifiedRel}`);
	if (!resolved.startsWith(`${normDir}/`)) {
		return null;
	}

	return resolved;
}

/** 디렉터리 내 SKILL.md(대소문자 정확 일치 우선, skill.md 폴백) 경로 찾기 */
function findSkillMarkdownFile(files: readonly string[]): string | undefined {
	let exactMatch: string | undefined;
	let lowerMatch: string | undefined;
	for (const f of files) {
		const basename = f.split('/').pop() ?? '';
		if (basename === 'SKILL.md') {
			exactMatch = f;
			break;
		}
		if (basename.toLowerCase() === 'skill.md' && !lowerMatch) {
			lowerMatch = f;
		}
	}
	return exactMatch ?? lowerMatch;
}

/** 단일 탐색 루트 하위에서 SKILL.md 파일 경로를 재귀 수집 */
async function collectSkillFilesUnderRoot(
	app: App,
	dirPath: string,
	depth: number,
	outFiles: string[],
): Promise<void> {
	if (depth > MAX_SCAN_DEPTH) return;
	const adapter = app.vault.adapter;
	if (!(await adapter.exists(dirPath))) return;

	const listed = await adapter.list(dirPath);
	const skillFile = findSkillMarkdownFile(listed.files);
	if (skillFile) {
		outFiles.push(normalizePath(skillFile));
		// 스킬 폴더 내부의 references/ 등 하위 폴더에서 중첩 SKILL.md 탐색은 중단
		return;
	}

	for (const subFolder of listed.folders) {
		await collectSkillFilesUnderRoot(app, normalizePath(subFolder), depth + 1, outFiles);
	}
}

/**
 * 설정된 탐색 루트 경로 목록에서 모든 SKILL.md를 스캔해 메타데이터를 반환합니다.
 * - 동일 이름의 스킬이 여러 경로에 있으면 먼저 등록된 경로가 우선합니다.
 * - 결과 skills 배열은 프롬프트 캐시 안정성을 위해 이름순 정렬됩니다.
 */
export async function scanSkillsFromVault(
	app: App,
	rootPaths: readonly string[],
): Promise<SkillScanResult> {
	const skillsByName = new Map<string, SkillMetadata>();
	const skipped: SkillSkippedEntry[] = [];
	const adapter = app.vault.adapter;

	for (const rawRoot of rootPaths) {
		const rootPath = normalizeSkillRootPath(rawRoot);
		if (!rootPath) continue;

		const candidateFiles: string[] = [];
		try {
			await collectSkillFilesUnderRoot(app, rootPath, 0, candidateFiles);
		} catch (err: unknown) {
			skipped.push({
				path: rootPath,
				reason: err instanceof Error ? err.message : String(err),
			});
			continue;
		}

		for (const filePath of candidateFiles) {
			try {
				const stat = await adapter.stat(filePath);
				if (stat && stat.size > MAX_SKILL_FILE_BYTES) {
					skipped.push({
						path: filePath,
						reason: `File size (${stat.size} bytes) exceeds limit (${MAX_SKILL_FILE_BYTES} bytes).`,
					});
					continue;
				}

				const rawContent = await adapter.read(filePath);
				const parsed = parseSkillMarkdown(rawContent, filePath, rootPath);
				if ('error' in parsed) {
					skipped.push({ path: filePath, reason: parsed.error });
					continue;
				}

				const existing = skillsByName.get(parsed.meta.name);
				if (existing) {
					skipped.push({
						path: filePath,
						reason: `Duplicate skill name "${parsed.meta.name}" (keeping ${existing.skillFilePath}).`,
					});
					if (!existing.warnings.some((w) => w.code === 'duplicate_name')) {
						existing.warnings.push({
							code: 'duplicate_name',
							message: `Duplicate skill name "${parsed.meta.name}" also found at ${filePath}.`,
						});
					}
					continue;
				}

				skillsByName.set(parsed.meta.name, parsed.meta);
			} catch (err: unknown) {
				skipped.push({
					path: filePath,
					reason: err instanceof Error ? err.message : String(err),
				});
			}
		}
	}

	const skills = Array.from(skillsByName.values()).sort((a, b) =>
		a.name.localeCompare(b.name),
	);

	return {
		skills,
		skipped,
		scannedAt: Date.now(),
	};
}

/** 스킬 폴더 내 SKILL.md를 제외한 번들 리소스 상대 경로 목록 수집 */
export async function listSkillResources(
	app: App,
	skillDirPath: string,
): Promise<string[]> {
	const adapter = app.vault.adapter;
	const normDir = normalizePath(skillDirPath);
	if (!(await adapter.exists(normDir))) return [];

	const results: string[] = [];
	const walk = async (currentDir: string, depth: number): Promise<void> => {
		if (depth > MAX_RESOURCE_DEPTH || results.length >= MAX_RESOURCES_PER_SKILL) return;
		const listed = await adapter.list(currentDir);
		for (const filePath of listed.files) {
			if (results.length >= MAX_RESOURCES_PER_SKILL) break;
			const normFile = normalizePath(filePath);
			const basename = normFile.split('/').pop() ?? '';
			if (depth === 0 && basename.toLowerCase() === 'skill.md') continue;
			if (normFile.startsWith(`${normDir}/`)) {
				results.push(normFile.slice(normDir.length + 1));
			}
		}
		for (const subDir of listed.folders) {
			if (results.length >= MAX_RESOURCES_PER_SKILL) break;
			await walk(normalizePath(subDir), depth + 1);
		}
	};

	await walk(normDir, 0);
	return results.sort((a, b) => a.localeCompare(b));
}

/**
 * 스킬 폴더 내 번들 리소스 파일을 경로 탈출·크기·바이너리 검증 후 안전하게 읽습니다.
 */
export async function readSkillFileSafely(
	app: App,
	skillDirPath: string,
	relativePath: string,
): Promise<string> {
	const resolved = resolveSkillSubpath(skillDirPath, relativePath);
	if (!resolved) {
		throw new Error(`Invalid skill resource path: "${relativePath}".`);
	}

	const ext = resolved.split('.').pop()?.toLowerCase() ?? '';
	if (BINARY_RESOURCE_EXTENSIONS.has(ext)) {
		throw new Error(`Binary resource files (.${ext}) cannot be read as text.`);
	}

	const adapter = app.vault.adapter;
	if (!(await adapter.exists(resolved))) {
		throw new Error(`Skill resource not found: "${relativePath}".`);
	}

	const stat = await adapter.stat(resolved);
	if (stat && stat.size > MAX_SKILL_FILE_BYTES) {
		throw new Error(
			`Skill resource "${relativePath}" exceeds maximum size (${MAX_SKILL_FILE_BYTES} bytes).`,
		);
	}

	return adapter.read(resolved);
}

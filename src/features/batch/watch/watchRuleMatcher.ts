/**
 * watchRuleMatcher.ts
 *
 * 폴더 자동감시 규칙 매칭 및 대상 파일 필터링 순수/준순수 함수 모음.
 * - 제외 경로(프로젝트 제외, 채팅 히스토리 경로, .obsidian 설정 폴더) 조합
 * - 마크다운 적격성 검사 및 규칙 폴더/태그 필터 매칭
 * - FrontmatterManager 양보 여부(`isPathManagedByFrontmatterRule`) 판정
 */

import { TFile, normalizePath, type App, type TAbstractFile } from 'obsidian';
import type LuminaPlugin from '../../../main';
import { getActiveProject } from '../../../core/store/projectStore';
import type { FolderWatchRule } from '../../../shared/types/batchWatch.types';
import { isExcluded } from '../../../shared/utils/exclusions';
import { normalizeFrontmatterTags } from '../../../shared/utils/frontmatterSanitizer';
import { mergeExcludedPathsWithHistory } from '../../../shared/utils/historyPathUtils';
import { getParentFolder, sanitizeFolderPath } from './folderMover';

/**
 * 현재 활성 프로젝트 및 플러그인 설정 기준으로 감시에서 제외할 경로 목록을 반환합니다.
 */
export function getWatchExcludedPaths(app: App, plugin: LuminaPlugin): string[] {
	const projectExcluded = getActiveProject()?.ragExcludedPaths ?? [];
	const merged = mergeExcludedPathsWithHistory(
		projectExcluded,
		plugin.settings.chat?.historyPath,
	);
	const configDir = app.vault?.configDir;
	if (configDir && !merged.includes(configDir)) {
		merged.push(configDir);
	}
	return merged;
}

/**
 * 감시 대상이 될 수 있는 일반 마크다운 파일(숨김·제외 경로 제외)인지 판별합니다.
 */
export function isEligibleWatchMarkdownFile(
	file: TAbstractFile,
	excludedPaths: string[],
): file is TFile {
	if (!(file instanceof TFile)) return false;
	if (file.extension?.toLowerCase() !== 'md') return false;
	if (file.path.startsWith('.') || file.path.includes('/.')) return false;
	if (isExcluded(file.path, excludedPaths)) return false;
	return true;
}

/**
 * 파일 경로가 감시 규칙의 대상 폴더(하위 폴더 포함 옵션 반영)에 속하는지 확인합니다.
 */
export function matchesWatchRuleFolder(filePath: string, rule: FolderWatchRule): boolean {
	const srcFolder = sanitizeFolderPath(rule.sourceFolder);
	if (!srcFolder) return false;
	const normFile = normalizePath(filePath);
	if (rule.includeSubfolders) {
		return normFile.startsWith(`${srcFolder}/`);
	}
	return getParentFolder(normFile) === srcFolder;
}

/**
 * 파일의 프론트매터/인라인 태그가 감시 규칙의 태그 필터(계층 하위 태그 포함)에 일치하는지 확인합니다.
 */
export function matchesWatchRuleTagFilter(
	app: App,
	file: TFile,
	rawTagFilter: string,
): boolean {
	const target = rawTagFilter.trim().replace(/^#+/, '').toLowerCase();
	if (!target) return true;
	const cache = app.metadataCache?.getFileCache(file);
	if (!cache) return false;
	const fmTags = normalizeFrontmatterTags(cache.frontmatter?.tags).map((tag) =>
		tag.toLowerCase(),
	);
	const inlineTags = (cache.tags ?? []).map((tag) =>
		tag.tag.replace(/^#+/, '').toLowerCase(),
	);
	return [...fmTags, ...inlineTags].some(
		(tag) => tag === target || tag.startsWith(`${target}/`),
	);
}

/**
 * 활성화된 규칙 중 `frontmatter` 레시피를 포함한 규칙이 해당 파일 경로를 관리 중인지 판별합니다.
 */
export function isPathManagedByFrontmatterRule(
	filePath: string,
	enabledRules: readonly FolderWatchRule[],
	excludedPaths: string[],
): boolean {
	if (!filePath || isExcluded(filePath, excludedPaths)) return false;
	for (const rule of enabledRules) {
		if (!rule.recipes.includes('frontmatter')) continue;
		if (matchesWatchRuleFolder(filePath, rule)) {
			return true;
		}
	}
	return false;
}

/**
 * 볼트 전체 마크다운 파일 중 특정 감시 규칙 조건(적격성/폴더/태그)에 일치하는 파일 목록을 정렬해 반환합니다.
 */
export function collectMatchingWatchFiles(
	app: App,
	rule: FolderWatchRule,
	excludedPaths: string[],
): TFile[] {
	const files = app.vault.getMarkdownFiles();
	const matched: TFile[] = [];
	for (const file of files) {
		if (!isEligibleWatchMarkdownFile(file, excludedPaths)) continue;
		if (!matchesWatchRuleFolder(file.path, rule)) continue;
		if (rule.tagFilter.trim() && !matchesWatchRuleTagFilter(app, file, rule.tagFilter)) continue;
		matched.push(file);
	}
	return matched.sort((a, b) => a.path.localeCompare(b.path));
}

/**
 * batchTargetResolver.ts
 *
 * 볼트 내 마크다운 노트를 필터링(폴더·태그·최소 글자수·스마트 스킵)하고,
 * 예상 토큰/소요 시간 산출 및 줄 단위 Diff 계산을 담당합니다.
 */

import { App, TFile, TFolder, normalizePath } from 'obsidian';
import { diffLines } from 'diff';
import type {
	BatchDiffLine,
	BatchRecipeId,
	BatchRecipeOptions,
	BatchScopeConfig,
} from '../../shared/types/batch.types';
import type { OrphanNotesPreferences } from '../../shared/types/orphan.types';
import { isExcluded } from '../../shared/utils/exclusions';
import { normalizeFrontmatterTags } from '../../shared/utils/frontmatterSanitizer';
import {
	buildVaultLinkCounts,
	collectNormalizedTagsForFile,
	hasAnyIgnoredTag,
	isOrphanByCounts,
	matchesAnyFolderPrefix,
} from '../../shared/utils/orphanUtils';
import { estimateTokens } from '../../shared/utils/tokenEstimator';

/** 타겟 필터링 결과 */
export interface TargetResolutionResult {
	/** 최종 작업 대상 파일 목록 (경로 오름차순) */
	matched: TFile[];
	/** 스마트 필터/조건으로 제외된 파일 수 */
	skippedCount: number;
	/** 볼트 내 전체 마크다운 파일 수 */
	totalScanned: number;
}

/** 배치 리소스 예상치 */
export interface BatchResourceEstimate {
	estimatedTokens: number;
	estimatedSeconds: number;
}

/**
 * 볼트 내 모든 폴더 경로 목록을 정렬하여 반환합니다. (루트 제외)
 */
export function listVaultFolders(app: App): string[] {
	const folders = new Set<string>();
	const allLoaded = app.vault.getAllLoadedFiles?.() ?? [];
	for (const entry of allLoaded) {
		const isFolder =
			entry instanceof TFolder ||
			(typeof entry === 'object' &&
				entry !== null &&
				Array.isArray((entry as Partial<TFolder>).children));
		if (isFolder && entry.path && entry.path !== '/') {
			const norm = normalizePath(entry.path);
			if (!isExcluded(norm, [])) {
				folders.add(norm);
			}
		}
	}
	// getAllLoadedFiles가 비어 있거나 모킹된 환경에서는 마크다운 파일 경로에서 모든 상위 폴더를 추론
	if (folders.size === 0) {
		for (const file of app.vault.getMarkdownFiles()) {
			const parts = normalizePath(file.path).split('/');
			for (let i = 1; i < parts.length; i++) {
				const folder = normalizePath(parts.slice(0, i).join('/'));
				if (folder && !isExcluded(folder, [])) {
					folders.add(folder);
				}
			}
		}
	}
	return Array.from(folders).sort((a, b) => a.localeCompare(b));
}

/**
 * 볼트 내 모든 태그 목록(# 제외, 대소문자 기준 중복 제거)을 정렬하여 반환합니다.
 */
export function listVaultTags(app: App): string[] {
	const deduped = new Map<string, string>();
	const addTag = (raw: string) => {
		const cleaned = raw.trim().replace(/^#+/, '').trim();
		if (!cleaned) return;
		const lower = cleaned.toLowerCase();
		if (!deduped.has(lower)) {
			deduped.set(lower, cleaned);
		}
	};

	const cache = app.metadataCache as unknown as
		| { getTags?: () => Record<string, number> | null | undefined }
		| undefined;
	if (typeof cache?.getTags === 'function') {
		const tagsRecord = cache.getTags();
		if (tagsRecord && typeof tagsRecord === 'object') {
			for (const rawTag of Object.keys(tagsRecord)) {
				addTag(rawTag);
			}
		}
	}

	// getTags가 모킹되지 않았거나 비어 있는 환경에서는 마크다운 파일 캐시에서 태그를 수집
	if (deduped.size === 0) {
		for (const file of app.vault?.getMarkdownFiles?.() ?? []) {
			for (const tag of collectNormalizedTagsForFile(app, file)) {
				addTag(tag);
			}
		}
	}

	return Array.from(deduped.values()).sort((a, b) => a.localeCompare(b));
}

/**
 * 파일이 지정된 폴더 경로 하위에 속하는지 검사합니다.
 */
function matchesFolderScope(filePath: string, folderPath: string): boolean {
	const trimmed = folderPath.trim();
	if (!trimmed || trimmed === '/') return true;
	const normFolder = normalizePath(trimmed);
	const normFile = normalizePath(filePath);
	return normFile.startsWith(`${normFolder}/`);
}

/**
 * 파일이 지정된 태그 필터를 만족하는지 검사합니다. (프론트매터 + 인라인 태그 모두 검사)
 */
function matchesTagFilter(app: App, file: TFile, rawTagFilter: string): boolean {
	const target = rawTagFilter.trim().replace(/^#+/, '').toLowerCase();
	if (!target) return true;

	const cache = app.metadataCache?.getFileCache(file);
	if (!cache) return false;

	const fmTags = normalizeFrontmatterTags(cache.frontmatter?.tags).map((t) => t.toLowerCase());
	const inlineTags = (cache.tags ?? []).map((t) => t.tag.replace(/^#+/, '').toLowerCase());
	const allTags = [...fmTags, ...inlineTags];

	return allTags.some((tag) => tag === target || tag.startsWith(`${target}/`));
}

/**
 * 메타데이터 캐시만으로 즉시 판별 가능한 스마트 스킵 여부를 확인합니다.
 */
function shouldSmartSkipFromCache(
	app: App,
	file: TFile,
	recipeId: BatchRecipeId,
	options: BatchRecipeOptions,
): boolean {
	const cache = app.metadataCache?.getFileCache(file);
	const fm: Record<string, unknown> | undefined = cache?.frontmatter;

	if (recipeId === 'frontmatter' && options.fmMergeMode === 'empty-only') {
		const hasTags = normalizeFrontmatterTags(fm?.tags).length > 0;
		const hasDesc = typeof fm?.description === 'string' && fm.description.trim().length > 0;
		const tagsSatisfied = !options.generateTags || hasTags;
		const descSatisfied = !options.generateDescription || hasDesc;
		return tagsSatisfied && descSatisfied;
	}

	if (recipeId === 'custom-prompt' && options.customOutputMode === 'frontmatter-key') {
		const key = options.customFrontmatterKey.trim();
		if (!key || !fm) return false;
		const existing = fm[key];
		if (Array.isArray(existing)) return existing.length > 0;
		return existing !== undefined && existing !== null && String(existing).trim().length > 0;
	}

	if (recipeId === 'folder-move' && options.moveConfig?.mode === 'fixed') {
		const rawTarget = options.moveConfig.fixedTargetFolder.trim();
		if (!rawTarget) return false;
		const normTarget = normalizePath(rawTarget.replace(/^\/+|\/+$/g, ''));
		const normFile = normalizePath(file.path);
		const lastSlash = normFile.lastIndexOf('/');
		const currentFolder = lastSlash > 0 ? normFile.slice(0, lastSlash) : '';
		return currentFolder === normTarget;
	}

	return false;
}

/**
 * 마크다운 본문에 이미 요약 콜아웃(> [!summary])이 존재하는지 판별합니다.
 */
export function hasSummaryCallout(rawContent: string): boolean {
	const body = rawContent.replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, '').trim();
	return /^>\s*\[!summary\]/im.test(body);
}

/**
 * 요약 콜아웃 레시피에서 이미 > [!summary] 콜아웃이 있는 노트를 사전 제외합니다.
 * 무료 5개 상한 슬라이싱 전에 필터링해, 앞 5개 반영 후 다음 5개 노트가 정상 진입하도록 보장합니다.
 */
export async function filterOutExistingSummaryCallouts(
	app: App,
	files: readonly TFile[],
): Promise<TFile[]> {
	const readFn =
		typeof app.vault?.cachedRead === 'function'
			? (f: TFile) => app.vault.cachedRead(f)
			: typeof app.vault?.read === 'function'
				? (f: TFile) => app.vault.read(f)
				: null;
	if (!readFn || files.length === 0) {
		return [...files];
	}

	const kept: TFile[] = [];
	for (const file of files) {
		try {
			const raw = await readFn(file);
			if (!hasSummaryCallout(raw)) {
				kept.push(file);
			}
		} catch {
			kept.push(file);
		}
	}
	return kept;
}

/**
 * 범위·태그·최소 길이·스마트 스킵 조건에 따라 배치 대상 마크다운 파일 목록을 계산합니다.
 */
export function resolveTargetFiles(
	app: App,
	config: BatchScopeConfig,
	recipeId: BatchRecipeId,
	options: BatchRecipeOptions,
	excludedPaths: string[] = [],
	orphanPreferences?: Partial<OrphanNotesPreferences> | null,
): TargetResolutionResult {
	const allFiles = app.vault.getMarkdownFiles();
	const matched: TFile[] = [];
	let skippedCount = 0;

	const orphanMode =
		config.orphanFilter === 'isolated' || config.orphanFilter === 'no-backlinks'
			? config.orphanFilter
			: null;
	const linkCounts = orphanMode ? buildVaultLinkCounts(app) : null;
	const ignoredOrphanPaths =
		orphanMode && orphanPreferences?.ignoredPaths
			? new Set(orphanPreferences.ignoredPaths.map((p) => normalizePath(p)))
			: null;
	const ignoredOrphanFolders = orphanMode ? (orphanPreferences?.ignoredFolders ?? []) : [];
	const ignoredOrphanTags = orphanMode ? (orphanPreferences?.ignoredTags ?? []) : [];

	for (const file of allFiles) {
		// 백업/템플릿/채팅기록 등 시스템 제외 경로는 항상 보호
		if (isExcluded(file.path, excludedPaths)) {
			skippedCount++;
			continue;
		}

		// 고아노트 필터 (지정된 경우에만 검사, 고아노트 탭 제외 규칙도 동일 적용)
		if (orphanMode && linkCounts) {
			const normPath = normalizePath(file.path);
			if (
				ignoredOrphanPaths?.has(normPath) ||
				matchesAnyFolderPrefix(normPath, ignoredOrphanFolders) ||
				hasAnyIgnoredTag(app, file, ignoredOrphanTags)
			) {
				skippedCount++;
				continue;
			}
			const inCount = linkCounts.inlinks.get(normPath) ?? 0;
			const outCount = linkCounts.outlinks.get(normPath) ?? 0;
			if (!isOrphanByCounts(inCount, outCount, orphanMode)) {
				skippedCount++;
				continue;
			}
		}

		// 폴더 범위 필터
		if (config.scopeMode === 'folder' && !matchesFolderScope(file.path, config.folderPath)) {
			skippedCount++;
			continue;
		}

		// 태그 필터
		if (config.tagFilter.trim() && !matchesTagFilter(app, file, config.tagFilter)) {
			skippedCount++;
			continue;
		}

		// 최소 크기(글자 수) 필터
		if (config.minContentLength > 0 && (file.stat?.size ?? 0) < config.minContentLength) {
			skippedCount++;
			continue;
		}

		// 스마트 스킵 (이미 속성이 채워진 노트 제외)
		if (config.skipIfAlreadyHasTarget && shouldSmartSkipFromCache(app, file, recipeId, options)) {
			skippedCount++;
			continue;
		}

		matched.push(file);
	}

	matched.sort((a, b) => a.path.localeCompare(b.path));

	return {
		matched,
		skippedCount,
		totalScanned: allFiles.length,
	};
}

/**
 * 대상 파일 수와 레시피 종류를 바탕으로 예상 소비 토큰과 소요 시간을 추산합니다.
 */
export function estimateBatchResources(
	files: readonly TFile[],
	recipeId: BatchRecipeId,
	providerType?: string,
	moveMode?: string,
): BatchResourceEstimate {
	if (files.length === 0) {
		return { estimatedTokens: 0, estimatedSeconds: 0 };
	}

	if (recipeId === 'autolink' || (recipeId === 'folder-move' && moveMode !== 'ai-route')) {
		return {
			estimatedTokens: 0,
			estimatedSeconds: Math.max(1, Math.ceil(files.length * 0.05)),
		};
	}

	let totalTokens = 0;
	for (const file of files) {
		// 프롬프트에서 본문은 최대 3000자까지만 전송하므로 상한 적용
		const sampleChars = Math.min(Math.max(file.stat?.size ?? 800, 120), 3000);
		const placeholderText = 'a'.repeat(sampleChars);
		const inputTokens = estimateTokens(placeholderText, providerType) + 180;
		const outputTokens = recipeId === 'summary-callout' ? 180 : recipeId === 'folder-move' ? 80 : 140;
		totalTokens += inputTokens + outputTokens;
	}

	return {
		estimatedTokens: totalTokens,
		estimatedSeconds: Math.max(2, Math.ceil(files.length * 1.2)),
	};
}

/**
 * 변경 전/후 마크다운 텍스트를 줄 단위로 비교해 Diff 라인 배열을 생성합니다.
 */
export function computeLineDiff(beforeText: string, afterText: string): BatchDiffLine[] {
	const changes = diffLines(beforeText, afterText);
	const result: BatchDiffLine[] = [];

	for (const part of changes) {
		const normalized = part.value.replace(/\r\n/g, '\n');
		const lines = normalized.split('\n');
		// diffLines가 끝에 붙이는 마지막 빈 요소 제거
		if (lines.length > 0 && lines[lines.length - 1] === '') {
			lines.pop();
		}
		const type: BatchDiffLine['type'] = part.added
			? 'added'
			: part.removed
				? 'removed'
				: 'same';

		for (const line of lines) {
			result.push({ type, text: line });
		}
	}

	return result;
}

/**
 * batchTargetResolver.ts
 *
 * 볼트 내 마크다운 노트를 필터링(폴더·태그·최소 글자수·스마트 스킵)하고,
 * 예상 토큰/소요 시간 산출 및 줄 단위 Diff 계산을 담당합니다.
 */

import { App, TFile, normalizePath } from 'obsidian';
import { splitFrontmatterAndBody } from '../../core/vault/vaultLlmHelper';
import type {
	BatchRecipeId,
	BatchRecipeOptions,
	BatchScopeConfig,
} from '../../shared/types/batch.types';
import type { OrphanNotesPreferences } from '../../shared/types/orphan.types';
import { isExcluded } from '../../shared/utils/exclusions';
import { normalizeFrontmatterTags } from '../../shared/utils/frontmatterSanitizer';
import { computeLineDiff } from '../../shared/utils/lineDiff';
import {
	buildVaultLinkCounts,
	hasAnyIgnoredTag,
	isOrphanByCounts,
	matchesAnyFolderPrefix,
	resolveEffectiveHealthIgnoredFolders,
} from '../../shared/utils/orphanUtils';
import { estimateTokens } from '../../shared/utils/tokenEstimator';
import { listVaultFolders, listVaultTags } from '../../shared/utils/vaultQueryUtils';

export { computeLineDiff, listVaultFolders, listVaultTags };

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
 * 파일이 지정된 폴더 경로 하위에 속하는지 검사합니다.
 * 특정 폴더 모드에서 폴더가 비어 있거나 루트('/')이면 오동작 방지를 위해 매칭하지 않습니다.
 */
function matchesFolderScope(filePath: string, folderPath: string): boolean {
	const trimmed = folderPath.trim();
	if (!trimmed || trimmed === '/') return false;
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

/** 단일 프론트매터 속성 값이 비어 있지 않고 유효한지 판별합니다. */
function isNonEmptyFrontmatterValue(val: unknown): boolean {
	if (val === null || val === undefined) return false;
	if (typeof val === 'string') return val.trim().length > 0;
	if (Array.isArray(val)) {
		return val.some((item) =>
			typeof item === 'string' ? item.trim().length > 0 : item !== null && item !== undefined,
		);
	}
	return true;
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
		const hasInlineTags = (cache?.tags ?? []).some(
			(inline) =>
				inline &&
				typeof inline.tag === 'string' &&
				inline.tag.trim().replace(/^#+/, '').trim().length > 0,
		);
		const hasTags =
			normalizeFrontmatterTags(fm?.tags).length > 0 ||
			normalizeFrontmatterTags(fm?.tag).length > 0 ||
			hasInlineTags;
		const hasDesc = Boolean(fm && 'description' in fm && isNonEmptyFrontmatterValue(fm.description));
		const tagsSatisfied = !options.generateTags || hasTags;
		const descSatisfied = !options.generateDescription || hasDesc;
		return tagsSatisfied && descSatisfied;
	}

	if (recipeId === 'custom-prompt' && options.customOutputMode === 'frontmatter-key') {
		const key = options.customFrontmatterKey.trim();
		if (!key || !fm || !(key in fm)) return false;
		return isNonEmptyFrontmatterValue(fm[key]);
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
 * 선택적 `cache`를 전달하면 mtime이 동일한 파일의 디스크 재읽기를 생략합니다.
 */
export async function filterOutExistingSummaryCallouts(
	app: App,
	files: readonly TFile[],
	cache?: Map<string, { mtime: number; hasCallout: boolean }>,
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
		const mtime = file.stat?.mtime ?? -1;
		const cached = cache?.get(file.path);
		if (cached && cached.mtime === mtime) {
			if (!cached.hasCallout) {
				kept.push(file);
			}
			continue;
		}
		try {
			const raw = await readFn(file);
			const exists = hasSummaryCallout(raw);
			cache?.set(file.path, { mtime, hasCallout: exists });
			if (!exists) {
				kept.push(file);
			}
		} catch {
			kept.push(file);
		}
	}
	return kept;
}

/**
 * 프론트매터를 제외한 본문 글자 수 기준으로 최소 길이 미만 노트를 비동기 필터링합니다.
 * 선택적 `cache`를 전달하면 mtime이 동일한 파일의 디스크 재읽기를 생략합니다.
 */
export async function filterByMinBodyLength(
	app: App,
	files: readonly TFile[],
	minContentLength: number,
	cache?: Map<string, { mtime: number; bodyLength: number }>,
): Promise<TFile[]> {
	if (minContentLength <= 0 || files.length === 0) {
		return [...files];
	}
	const readFn =
		typeof app.vault?.cachedRead === 'function'
			? (f: TFile) => app.vault.cachedRead(f)
			: typeof app.vault?.read === 'function'
				? (f: TFile) => app.vault.read(f)
				: null;
	if (!readFn) {
		return [...files];
	}

	const kept: TFile[] = [];
	for (const file of files) {
		const mtime = file.stat?.mtime ?? -1;
		const cached = cache?.get(file.path);
		if (cached && cached.mtime === mtime) {
			if (cached.bodyLength >= minContentLength) {
				kept.push(file);
			}
			continue;
		}
		try {
			const raw = await readFn(file);
			const bodyLength = splitFrontmatterAndBody(raw).body.trim().length;
			cache?.set(file.path, { mtime, bodyLength });
			if (bodyLength >= minContentLength) {
				kept.push(file);
			}
		} catch {
			kept.push(file);
		}
	}
	return kept;
}

/**
 * 최소 본문 글자 수 필터와 요약 콜아웃 스마트 스킵 필터를 순차 적용하는 공통 비동기 타겟 파이프라인.
 */
export async function resolveAsyncTargetFiles(
	app: App,
	files: readonly TFile[],
	opts: {
		minContentLength: number;
		recipeId: BatchRecipeId;
		skipIfAlreadyHasTarget: boolean;
		bodyLengthCache?: Map<string, { mtime: number; bodyLength: number }>;
		summaryCalloutCache?: Map<string, { mtime: number; hasCallout: boolean }>;
	},
): Promise<TFile[]> {
	let matched: TFile[] = [...files];
	if (opts.minContentLength > 0 && matched.length > 0) {
		matched = await filterByMinBodyLength(
			app,
			matched,
			opts.minContentLength,
			opts.bodyLengthCache,
		);
	}
	if (opts.recipeId === 'summary-callout' && opts.skipIfAlreadyHasTarget && matched.length > 0) {
		matched = await filterOutExistingSummaryCallouts(app, matched, opts.summaryCalloutCache);
	}
	return matched;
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
	const applyHealthIgnore =
		config.applyHealthIgnoreRules !== undefined
			? config.applyHealthIgnoreRules
			: Boolean(orphanMode);
	const linkCounts = orphanMode ? buildVaultLinkCounts(app) : null;
	const ignoredOrphanPaths =
		applyHealthIgnore && orphanMode && orphanPreferences?.ignoredPaths
			? new Set(orphanPreferences.ignoredPaths.map((p) => normalizePath(p)))
			: null;
	const ignoredOrphanFolders = applyHealthIgnore
		? resolveEffectiveHealthIgnoredFolders(orphanPreferences)
		: [];
	const ignoredOrphanTags = applyHealthIgnore ? (orphanPreferences?.ignoredTags ?? []) : [];

	for (const file of allFiles) {
		// 백업/템플릿/채팅기록 등 시스템 제외 경로는 항상 보호
		if (isExcluded(file.path, excludedPaths)) {
			skippedCount++;
			continue;
		}

		const normPath = applyHealthIgnore || orphanMode ? normalizePath(file.path) : '';

		// 볼트 건강검진 제외 규칙 적용 (무시 폴더·무시 태그·고아 개별 무시 경로)
		if (applyHealthIgnore) {
			if (
				ignoredOrphanPaths?.has(normPath) ||
				matchesAnyFolderPrefix(normPath, ignoredOrphanFolders) ||
				hasAnyIgnoredTag(app, file, ignoredOrphanTags)
			) {
				skippedCount++;
				continue;
			}
		}

		// 고아노트 연결 상태 필터 (완전 고립 / 백링크 없음)
		if (orphanMode && linkCounts) {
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

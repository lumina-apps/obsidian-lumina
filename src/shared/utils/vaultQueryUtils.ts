/**
 * vaultQueryUtils.ts
 *
 * 볼트 내 폴더 목록 및 태그 목록을 조회하는 공용 메타데이터 쿼리 유틸리티.
 */

import { App, TFolder, normalizePath } from 'obsidian';
import { isExcluded } from './exclusions';
import { collectNormalizedTagsForFile } from './orphanUtils';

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
		for (const file of app.vault.getMarkdownFiles?.() ?? []) {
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

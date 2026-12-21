/**
 * 인덱싱 대상 파일 필터링 유틸.
 * 지원 확장자, 포함/제외 경로 필터, 삭제된 파일 감지를 수행합니다.
 */

import { App, TFile } from 'obsidian';
import type { RagSettings } from '../../core/settings/settings.types';
import { SUPPORTED_EXTENSIONS } from './parsers/DocumentParserRouter';
import { isExcluded, isIncluded, isSensitiveConfigPath } from './exclusions';

export interface FileFilterCriteria {
	configDir: string;
	includedPaths: readonly string[];
	effectiveExcludedPaths: readonly string[];
	maxSizeBytes: number;
}

/**
 * 프로젝트 제외 경로, 설정 디렉토리, 채팅 히스토리, 스킬/메모리 경로를 중복 없이 병합합니다.
 */
export function buildEffectiveExcludedPaths(
	configDir: string,
	chatHistoryPath: string,
	excludedPaths: readonly string[],
	extraExcludedPaths: readonly string[] = [],
): string[] {
	const finalExcludedPaths = [...excludedPaths];
	if (configDir && !finalExcludedPaths.includes(configDir)) {
		finalExcludedPaths.push(configDir);
	}
	if (chatHistoryPath && !finalExcludedPaths.includes(chatHistoryPath)) {
		finalExcludedPaths.push(chatHistoryPath);
	}
	for (const extra of extraExcludedPaths) {
		if (extra && !finalExcludedPaths.includes(extra)) {
			finalExcludedPaths.push(extra);
		}
	}
	return finalExcludedPaths;
}

/**
 * 단일 파일이 RAG 인덱싱 대상 조건(민감 경로, 확장자, 포함/제외 경로, 크기 제한)을 만족하는지 판별합니다.
 */
export function isIndexableFile(file: TFile | null | undefined, criteria: FileFilterCriteria): boolean {
	if (!file || !file.path) return false;
	if (isSensitiveConfigPath(file.path, criteria.configDir)) return false;
	if (!isIncluded(file.path, criteria.includedPaths as string[])) return false;
	if (isExcluded(file.path, criteria.effectiveExcludedPaths as string[])) return false;
	if (criteria.maxSizeBytes > 0 && file.stat && file.stat.size > criteria.maxSizeBytes) {
		return false;
	}
	const ext = file.extension?.toLowerCase();
	if (!ext || !SUPPORTED_EXTENSIONS.has(ext)) {
		return false;
	}
	return true;
}

/**
 * 지원 확장자 + 포함/제외 경로 필터를 적용해 인덱싱 대상 파일 목록을 반환합니다.
 */
export function getTargetFiles(
	app: App,
	settings: RagSettings,
	chatHistoryPath: string,
	includedPaths: string[],
	excludedPaths: string[],
	extraExcludedPaths: readonly string[] = [],
): TFile[] {
	const configDir = app.vault.configDir;
	const effectiveExcludedPaths = buildEffectiveExcludedPaths(
		configDir,
		chatHistoryPath,
		excludedPaths,
		extraExcludedPaths,
	);
	const maxSizeBytes = settings.maxFileSizeMB > 0 ? settings.maxFileSizeMB * 1024 * 1024 : 0;
	const criteria: FileFilterCriteria = {
		configDir,
		includedPaths,
		effectiveExcludedPaths,
		maxSizeBytes,
	};

	return app.vault.getFiles().filter(f => isIndexableFile(f, criteria));
}

/**
 * 볼트에서 삭제되었으나 인덱스에 남아있는 파일 경로를 감지합니다.
 * 옵시디언 캐시 지연으로 인한 오탐지를 막기 위해 adapter.exists()로 확인합니다.
 */
export async function detectDeletedPaths(
	app: App,
	currentPaths: Set<string>,
	indexedPaths: string[],
): Promise<Set<string>> {
	const pathsToDelete = new Set<string>();
	const lowerCurrentPaths = new Set(
		Array.from(currentPaths)
			.filter((p): p is string => typeof p === 'string' && p.length > 0)
			.map(p => p.toLowerCase()),
	);

	for (const path of indexedPaths) {
		if (!path || typeof path !== 'string') continue;
		if (!currentPaths.has(path)) {
			// Windows/macOS 대소문자 변경(rename) 대응: 대소문자만 다른 파일이 존재하면 이전 대소문자 경로는 삭제 대상
			if (lowerCurrentPaths.has(path.toLowerCase())) {
				pathsToDelete.add(path);
				continue;
			}

			const actuallyExists = await app.vault.adapter.exists(path);
			if (!actuallyExists) {
				pathsToDelete.add(path);
			}
		}
	}

	return pathsToDelete;
}

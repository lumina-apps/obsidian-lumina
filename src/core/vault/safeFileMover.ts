/**
 * safeFileMover.ts
 *
 * 볼트 내 파일 안전 이동·경로 정제·충돌 해결 공용 유틸리티.
 * - 경로 순회(`..`), 숨김/시스템 폴더(`.obsidian`), 제외 경로, 자기 자신 순환 이동 차단
 * - Batch Studio 자동감시와 Vault Health 아카이브/병합이 교차 의존성 없이 공유
 */

import { App, TFile, normalizePath } from 'obsidian';
import type { MoveConflictPolicy } from '../../shared/types/batchWatch.types';
import { isExcluded } from '../../shared/utils/exclusions';
import {
	ensureFolderExists,
	hasVaultPathCollision,
	sanitizeFilename,
	sanitizeFilePath,
} from '../../shared/utils/fileUtils';

/** 폴더 경로 정제 (선행/후행 슬래시 제거 및 특수문자/경로 순회 정제) */
export function sanitizeFolderPath(rawPath: string): string {
	const trimmed = rawPath.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
	if (!trimmed || trimmed === '/') return '';
	const sanitized = sanitizeFilePath(trimmed, false).replace(/^\/+|\/+$/g, '');
	if (!sanitized || sanitized === '.' || sanitized === '/') return '';
	return normalizePath(sanitized);
}

/** 파일 경로에서 부모 폴더 경로 추출 (루트 파일이면 빈 문자열) */
export function getParentFolder(filePath: string): string {
	const norm = normalizePath(filePath);
	const lastSlash = norm.lastIndexOf('/');
	return lastSlash > 0 ? norm.slice(0, lastSlash) : '';
}

/**
 * 이동 대상 폴더가 안전한지 검증합니다.
 * 경로 순회(`..`), 시스템 설정 폴더(`.obsidian`), 제외 경로(`backups`, `chatHistory` 등),
 * 그리고 자동감시 소스 폴더 자기 자신으로의 순환 이동을 차단합니다.
 */
export function validateMoveDestination(
	rawFolderPath: string,
	opts?: {
		excludedPaths?: string[];
		configDir?: string;
		disallowedSourceFolder?: string;
		includeSubfolders?: boolean;
	},
): { valid: boolean; normalizedFolder: string; reason?: string } {
	const rawNormalized = rawFolderPath.trim().replace(/\\/g, '/');
	if (!rawNormalized || rawNormalized === '/') {
		return { valid: false, normalizedFolder: '', reason: 'empty-folder' };
	}

	// 대괄호 래핑([[...]] 또는 짝이 맞지 않는 [...)을 먼저 벗겨 우회 입력에서도 순회/숨김 폴더를 탐지
	let unwrapped = rawNormalized;
	const wrapMatch = unwrapped.match(/^\[+(.*?)\]+$/);
	if (wrapMatch) {
		unwrapped = wrapMatch[1];
	} else {
		if (/^\[+/.test(unwrapped) && !unwrapped.includes(']')) {
			unwrapped = unwrapped.replace(/^\[+/, '');
		}
		if (/\]+$/.test(unwrapped) && !unwrapped.includes('[')) {
			unwrapped = unwrapped.replace(/\]+$/, '');
		}
	}

	const rawSegments = unwrapped.split('/').map((s) => s.trim()).filter((s) => s.length > 0);
	if (rawSegments.length === 0) {
		return { valid: false, normalizedFolder: '', reason: 'empty-folder' };
	}
	if (rawSegments.some((seg) => seg === '..' || seg === '.')) {
		return { valid: false, normalizedFolder: '', reason: 'path-traversal' };
	}
	if (rawSegments.some((seg) => seg.startsWith('.'))) {
		return { valid: false, normalizedFolder: '', reason: 'hidden-folder' };
	}

	const normalizedFolder = sanitizeFolderPath(rawNormalized);
	if (!normalizedFolder) {
		return { valid: false, normalizedFolder: '', reason: 'invalid-folder' };
	}

	// 정제 이후 결과에 대해서도 숨김 폴더/경로 순회 재검증
	const cleanSegments = normalizedFolder.split('/').map((s) => s.trim()).filter((s) => s.length > 0);
	if (cleanSegments.length === 0) {
		return { valid: false, normalizedFolder: '', reason: 'invalid-folder' };
	}
	if (cleanSegments.some((seg) => seg === '..' || seg === '.')) {
		return { valid: false, normalizedFolder: '', reason: 'path-traversal' };
	}
	if (cleanSegments.some((seg) => seg.startsWith('.'))) {
		return { valid: false, normalizedFolder: '', reason: 'hidden-folder' };
	}

	const configDir = opts?.configDir?.trim();
	if (
		configDir &&
		(normalizedFolder === configDir || normalizedFolder.startsWith(`${configDir}/`))
	) {
		return { valid: false, normalizedFolder, reason: 'system-folder' };
	}

	const excluded = opts?.excludedPaths ?? [];
	if (
		isExcluded(normalizedFolder, excluded) ||
		isExcluded(`${normalizedFolder}/__check__.md`, excluded)
	) {
		return { valid: false, normalizedFolder, reason: 'excluded-folder' };
	}

	if (opts?.disallowedSourceFolder) {
		const normSrc = sanitizeFolderPath(opts.disallowedSourceFolder);
		if (normSrc) {
			if (normalizedFolder === normSrc) {
				return { valid: false, normalizedFolder, reason: 'self-loop-folder' };
			}
			if (opts.includeSubfolders && normalizedFolder.startsWith(`${normSrc}/`)) {
				return { valid: false, normalizedFolder, reason: 'self-loop-folder' };
			}
		}
	}

	return { valid: true, normalizedFolder };
}

/**
 * 대상 경로에 이미 파일이 있을 때 충돌 정책에 따라 최종 경로를 결정합니다.
 * - `skip`: null 반환
 * - `rename-suffix`: `이름 (1).md`, `이름 (2).md` ... 형태로 미사용 경로 탐색
 */
export function resolveConflictTargetPath(
	app: App,
	desiredPath: string,
	conflictPolicy: MoveConflictPolicy,
): string | null {
	const normDesired = normalizePath(desiredPath);
	if (!hasVaultPathCollision(app, normDesired)) {
		return normDesired;
	}

	if (conflictPolicy === 'skip') {
		return null;
	}

	const lastSlash = normDesired.lastIndexOf('/');
	const dirPrefix = lastSlash > 0 ? `${normDesired.slice(0, lastSlash)}/` : '';
	const fileName = lastSlash > 0 ? normDesired.slice(lastSlash + 1) : normDesired;
	const lastDot = fileName.lastIndexOf('.');
	const baseName = lastDot > 0 ? fileName.slice(0, lastDot) : fileName;
	const extPart = lastDot > 0 ? fileName.slice(lastDot) : '';

	for (let i = 1; i <= 999; i++) {
		const candidate = normalizePath(`${dirPrefix}${baseName} (${i})${extPart}`);
		if (!hasVaultPathCollision(app, candidate)) {
			return candidate;
		}
	}

	return null;
}

/**
 * 사전 검증과 폴더 자동 생성 후 `fileManager.renameFile`을 이용해 안전하게 파일을 이동합니다.
 */
export async function executeSafeFileMove(
	app: App,
	file: TFile,
	targetPath: string,
	opts?: {
		conflictPolicy?: MoveConflictPolicy;
		createFolderIfMissing?: boolean;
		excludedPaths?: string[];
		useVaultRename?: boolean;
	},
): Promise<{ movedFromPath: string; movedToPath: string } | null> {
	const useVaultRename = opts?.useVaultRename === true;
	if (useVaultRename) {
		if (typeof app.vault?.rename !== 'function') {
			throw new Error('Obsidian vault.rename is unavailable.');
		}
	} else if (typeof app.fileManager?.renameFile !== 'function') {
		throw new Error('Obsidian fileManager.renameFile is unavailable.');
	}

	const targetFolder = getParentFolder(targetPath);
	const destCheck = validateMoveDestination(targetFolder, {
		excludedPaths: opts?.excludedPaths ?? [],
		configDir: app.vault?.configDir,
	});
	if (!destCheck.valid) {
		throw new Error(`Invalid move destination folder: ${targetFolder} (${destCheck.reason ?? 'invalid'})`);
	}

	const rawPathParts = targetPath.trim().replace(/\\/g, '/').split('/').filter((s) => s.length > 0);
	const rawFileName = rawPathParts[rawPathParts.length - 1]?.trim() ?? '';
	if (!rawFileName || rawFileName === '..' || rawFileName === '.' || rawFileName.startsWith('.')) {
		throw new Error(`Invalid move target filename: ${targetPath}`);
	}
	const safeFileName = sanitizeFilename(rawFileName);
	if (!safeFileName || safeFileName === '..' || safeFileName === '.') {
		throw new Error(`Invalid move target filename: ${targetPath}`);
	}

	const safeTargetPath = normalizePath(`${destCheck.normalizedFolder}/${safeFileName}`);
	const finalPath = resolveConflictTargetPath(
		app,
		safeTargetPath,
		opts?.conflictPolicy ?? 'rename-suffix',
	);
	if (!finalPath) {
		return null;
	}

	const movedFromPath = file.path;
	if (normalizePath(movedFromPath) === finalPath) {
		return null;
	}

	if (opts?.createFolderIfMissing !== false) {
		await ensureFolderExists(app, finalPath);
	}

	if (useVaultRename) {
		await app.vault.rename(file, finalPath);
	} else {
		await app.fileManager.renameFile(file, finalPath);
	}
	return { movedFromPath, movedToPath: finalPath };
}

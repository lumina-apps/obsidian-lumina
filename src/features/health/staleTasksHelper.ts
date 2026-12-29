/**
 * 방치 태스크·인박스 탭의 설정 정규화, 선택 집합 정리, 감시 규칙 초안 생성 헬퍼.
 */

import { normalizePath } from 'obsidian';
import type LuminaPlugin from '../../main';
import { createDefaultFolderMoveConfig } from '../../core/store/batchStore';
import { syncSettingsStore } from '../../core/store/settingsStore';
import { getParentFolder, sanitizeFolderPath } from '../../core/vault/safeFileMover';
import { debugLogger } from '../../shared/debugLogger';
import type { FolderWatchRule } from '../../shared/types/batchWatch.types';
import {
	resolveVaultHealthPreferences,
	type StaleTaskFileItem,
	type VaultHealthPreferences,
} from '../../shared/types/health.types';
import { normalizeError } from '../../shared/utils/errorUtils';
import { DEFAULT_INBOX_ARCHIVE_FOLDER } from './fixers/gardenerReportService';

/** 방치 기준 일수 입력값을 허용 범위(1~3650일) 내 정수로 보정합니다. */
export function clampStaleTaskDays(raw: number, fallback: number): number {
	return Number.isFinite(raw) ? Math.max(1, Math.min(3650, Math.floor(raw))) : fallback;
}

/** 추가 인박스 폴더 입력값을 볼트 상대 경로 형식으로 정규화합니다. */
export function normalizeInboxFolderPath(raw: string): string {
	const trimmed = raw.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
	return trimmed ? normalizePath(trimmed) : '';
}

/** 인박스 폴더 목록에 새 폴더를 중복 없이 추가한 다음 설정 객체를 계산합니다. */
export function computeAddedInboxFolder(
	prefs: VaultHealthPreferences,
	raw: string,
): { next: VaultHealthPreferences; added: boolean } {
	const norm = normalizeInboxFolderPath(raw);
	if (!norm || prefs.inboxFolders.includes(norm)) {
		return { next: prefs, added: false };
	}
	return {
		next: {
			...prefs,
			inboxFolders: [...prefs.inboxFolders, norm],
		},
		added: true,
	};
}

/** 인박스 폴더 목록에서 대상 폴더를 제거한 다음 설정 객체를 계산합니다. */
export function computeRemovedInboxFolder(
	prefs: VaultHealthPreferences,
	folder: string,
): VaultHealthPreferences {
	return {
		...prefs,
		inboxFolders: prefs.inboxFolders.filter((f) => f !== folder),
	};
}

/** 볼트 건강검진 설정의 변경된 필드만 최신 설정에 병합하여 저장하고 스토어를 동기화합니다. */
export async function persistVaultHealthPreferences(
	plugin: LuminaPlugin,
	patch: Partial<VaultHealthPreferences>,
): Promise<VaultHealthPreferences> {
	const base = resolveVaultHealthPreferences(plugin.settings?.vaultHealth);
	const resolved = resolveVaultHealthPreferences({ ...base, ...patch });
	if (plugin.settings) {
		plugin.settings.vaultHealth = { ...resolved };
		if (typeof plugin.saveSettings === 'function') {
			try {
				await plugin.saveSettings();
				syncSettingsStore(plugin.settings);
			} catch (err) {
				debugLogger.logError(
					'health',
					normalizeError(err, 'Vault health settings save failed'),
				);
			}
		}
	}
	return resolved;
}

/** 유효하지 않은 인박스 선택 경로를 제거하며, 변경 사항이 없으면 null을 반환합니다. */
export function pruneSelectedInboxPaths(
	selected: ReadonlySet<string>,
	validPaths: ReadonlySet<string>,
): Set<string> | null {
	if (selected.size === 0) return null;

	let changed = false;
	const next = new Set<string>();
	for (const p of selected) {
		if (validPaths.has(p)) {
			next.add(p);
		} else {
			changed = true;
		}
	}
	return changed ? next : null;
}

/** 방치 인박스 이관용 Batch Studio 자동감시 규칙 초안 객체를 생성합니다. */
export function buildInboxWatchRuleDraft(
	selectedPaths: ReadonlySet<string>,
	inboxItems: readonly StaleTaskFileItem[],
	targetFolderRaw: string,
): Partial<FolderWatchRule> {
	const firstPath = Array.from(selectedPaths)[0] ?? inboxItems[0]?.path ?? '';
	const sourceFolder = getParentFolder(firstPath) || 'Inbox';
	const target = sanitizeFolderPath(targetFolderRaw) || DEFAULT_INBOX_ARCHIVE_FOLDER;
	const moveAction = {
		...createDefaultFolderMoveConfig('fixed'),
		fixedTargetFolder: target,
	};

	return {
		name: `${sourceFolder} -> ${target}`,
		sourceFolder,
		tagFilter: '',
		minContentLength: 0,
		skipIfAlreadyHasTarget: false,
		recipes: [],
		moveAction,
	};
}

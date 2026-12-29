/**
 * 고아노트 탭 환경설정 정규화·포맷·제외 규칙 계산 및 영속화 헬퍼.
 */

import { normalizePath } from 'obsidian';
import type LuminaPlugin from '../../../main';
import { syncSettingsStore } from '../../../core/store/settingsStore';
import { debugLogger } from '../../../shared/debugLogger';
import type { OrphanNotesPreferences } from '../../../shared/types/orphan.types';
import { normalizeError } from '../../../shared/utils/errorUtils';
import { resolveOrphanPreferences } from '../../../shared/utils/orphanUtils';

/** 제외 폴더 입력값을 볼트 상대 경로 형식으로 정규화합니다. */
export function normalizeExcludeFolder(raw: string): string {
	const trimmed = raw.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
	return trimmed ? normalizePath(trimmed) : '';
}

/** 제외 태그 입력값에서 선행 `#`과 공백을 제거합니다. */
export function normalizeExcludeTag(raw: string): string {
	return raw.trim().replace(/^#+/, '').trim();
}

/** 바이트 단위 파일 크기를 읽기 쉬운 문자열로 포맷합니다. */
export function formatOrphanSize(bytes: number): string {
	if (bytes < 1024) return `${bytes} B`;
	return `${(bytes / 1024).toFixed(1)} KB`;
}

/** 타임스탬프를 로컬 날짜 문자열로 포맷합니다. */
export function formatOrphanDate(ts: number): string {
	if (!ts) return '-';
	return new Date(ts).toLocaleDateString();
}

/** 고아노트 환경설정의 변경된 필드만 최신 설정에 병합하여 반영·저장합니다. */
export async function persistOrphanPreferences(
	plugin: LuminaPlugin,
	patch: Partial<OrphanNotesPreferences>,
): Promise<OrphanNotesPreferences> {
	const base = resolveOrphanPreferences(plugin.settings?.orphanNotes);
	const resolved = resolveOrphanPreferences({ ...base, ...patch });
	if (!plugin.settings) return resolved;
	plugin.settings.orphanNotes = { ...resolved };
	if (typeof plugin.saveSettings === 'function') {
		try {
			await plugin.saveSettings();
			syncSettingsStore(plugin.settings);
		} catch (err) {
			debugLogger.logError('batch', normalizeError(err, 'Orphan settings save failed'));
		}
	}
	return resolved;
}

/** 제외 폴더 목록에 새 폴더를 중복 없이 추가한 다음 설정 객체를 계산합니다. */
export function computeAddedIgnoredFolder(
	prefs: OrphanNotesPreferences,
	raw: string,
): { next: OrphanNotesPreferences; added: boolean } {
	const norm = normalizeExcludeFolder(raw);
	if (!norm) return { next: prefs, added: false };
	const exists = prefs.ignoredFolders.some((f) => normalizeExcludeFolder(f) === norm);
	if (exists) return { next: prefs, added: false };
	return {
		next: {
			...prefs,
			ignoredFolders: [...prefs.ignoredFolders, norm],
		},
		added: true,
	};
}

/** 제외 폴더 목록에서 대상 폴더를 제거한 다음 설정 객체를 계산합니다. */
export function computeRemovedIgnoredFolder(
	prefs: OrphanNotesPreferences,
	folder: string,
): OrphanNotesPreferences {
	const target = normalizeExcludeFolder(folder);
	return {
		...prefs,
		ignoredFolders: prefs.ignoredFolders.filter((f) => normalizeExcludeFolder(f) !== target),
	};
}

/** 제외 태그 목록에 새 태그를 대소문자 구분 없이 중복 검사 후 추가한 설정 객체를 계산합니다. */
export function computeAddedIgnoredTag(
	prefs: OrphanNotesPreferences,
	raw: string,
): { next: OrphanNotesPreferences; added: boolean } {
	const norm = normalizeExcludeTag(raw);
	if (!norm) return { next: prefs, added: false };
	const lower = norm.toLowerCase();
	const exists = prefs.ignoredTags.some(
		(t) => normalizeExcludeTag(t).toLowerCase() === lower,
	);
	if (exists) return { next: prefs, added: false };
	return {
		next: {
			...prefs,
			ignoredTags: [...prefs.ignoredTags, norm],
		},
		added: true,
	};
}

/** 제외 태그 목록에서 대상 태그를 대소문자 무시 기준으로 제거한 설정 객체를 계산합니다. */
export function computeRemovedIgnoredTag(
	prefs: OrphanNotesPreferences,
	tag: string,
): OrphanNotesPreferences {
	const target = normalizeExcludeTag(tag).toLowerCase();
	return {
		...prefs,
		ignoredTags: prefs.ignoredTags.filter(
			(t) => normalizeExcludeTag(t).toLowerCase() !== target,
		),
	};
}

/** 무시 파일 경로 목록에서 대상 파일 경로를 토글한 설정 객체와 기존 포함 여부를 계산합니다. */
export function computeToggledIgnoredPath(
	prefs: OrphanNotesPreferences,
	rawPath: string,
): { next: OrphanNotesPreferences; existed: boolean } {
	const norm = normalizePath(rawPath);
	const existed = prefs.ignoredPaths.some((p) => normalizePath(p) === norm);
	const nextIgnored = existed
		? prefs.ignoredPaths.filter((p) => normalizePath(p) !== norm)
		: [...prefs.ignoredPaths, norm];
	return {
		next: {
			...prefs,
			ignoredPaths: nextIgnored,
		},
		existed,
	};
}

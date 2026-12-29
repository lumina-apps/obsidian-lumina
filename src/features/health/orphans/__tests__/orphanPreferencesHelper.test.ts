import { describe, it, expect, vi, beforeEach } from 'vitest';
import type LuminaPlugin from '../../../../main';
import { DEFAULT_SETTINGS } from '../../../../core/settings/defaultSettings';
import * as settingsStoreModule from '../../../../core/store/settingsStore';
import { debugLogger } from '../../../../shared/debugLogger';
import { DEFAULT_ORPHAN_PREFERENCES } from '../../../../shared/utils/orphanUtils';
import {
	computeAddedIgnoredFolder,
	computeAddedIgnoredTag,
	computeRemovedIgnoredFolder,
	computeRemovedIgnoredTag,
	computeToggledIgnoredPath,
	formatOrphanDate,
	formatOrphanSize,
	normalizeExcludeFolder,
	normalizeExcludeTag,
	persistOrphanPreferences,
} from '../orphanPreferencesHelper';

describe('orphanPreferencesHelper', () => {
	beforeEach(() => {
		vi.restoreAllMocks();
	});

	it('제외 폴더와 태그 입력을 정규화한다', () => {
		expect(normalizeExcludeFolder('  /Drafts\\Daily/  ')).toBe('Drafts/Daily');
		expect(normalizeExcludeFolder('   ///  ')).toBe('');
		expect(normalizeExcludeTag('  ##evergreen  ')).toBe('evergreen');
		expect(normalizeExcludeTag(' # ')).toBe('');
	});

	it('크기와 날짜를 경계값에 맞게 포맷한다', () => {
		expect(formatOrphanSize(0)).toBe('0 B');
		expect(formatOrphanSize(1023)).toBe('1023 B');
		expect(formatOrphanSize(1024)).toBe('1.0 KB');
		expect(formatOrphanSize(1536)).toBe('1.5 KB');
		expect(formatOrphanDate(0)).toBe('-');
		expect(formatOrphanDate(1_700_000_000_000)).not.toBe('-');
	});

	it('제외 폴더 추가/삭제 시 정규화 및 중복 방지를 수행한다', () => {
		const base = { ...DEFAULT_ORPHAN_PREFERENCES, ignoredFolders: ['Drafts'] };

		const emptyRes = computeAddedIgnoredFolder(base, ' / ');
		expect(emptyRes.added).toBe(false);
		expect(emptyRes.next).toBe(base);

		const dupRes = computeAddedIgnoredFolder(base, '\\Drafts/');
		expect(dupRes.added).toBe(false);
		expect(dupRes.next.ignoredFolders).toEqual(['Drafts']);

		const addedRes = computeAddedIgnoredFolder(base, '/Archive/2026/');
		expect(addedRes.added).toBe(true);
		expect(addedRes.next.ignoredFolders).toEqual(['Drafts', 'Archive/2026']);

		const removed = computeRemovedIgnoredFolder(addedRes.next, '\\Drafts/');
		expect(removed.ignoredFolders).toEqual(['Archive/2026']);
	});

	it('제외 태그 추가/삭제 시 대소문자 무시 중복 검사를 수행한다', () => {
		const base = { ...DEFAULT_ORPHAN_PREFERENCES, ignoredTags: ['MOC'] };

		const dupRes = computeAddedIgnoredTag(base, '#moc');
		expect(dupRes.added).toBe(false);

		const addedRes = computeAddedIgnoredTag(base, ' ##Evergreen ');
		expect(addedRes.added).toBe(true);
		expect(addedRes.next.ignoredTags).toEqual(['MOC', 'Evergreen']);

		const removed = computeRemovedIgnoredTag(addedRes.next, '#evergreen');
		expect(removed.ignoredTags).toEqual(['MOC']);
	});

	it('무시 파일 경로 토글 시 추가 및 제거를 전환한다', () => {
		const base = { ...DEFAULT_ORPHAN_PREFERENCES, ignoredPaths: [] };

		const added = computeToggledIgnoredPath(base, 'Orphan//note.md');
		expect(added.existed).toBe(false);
		expect(added.next.ignoredPaths).toEqual(['Orphan/note.md']);

		const removed = computeToggledIgnoredPath(added.next, 'Orphan/note.md');
		expect(removed.existed).toBe(true);
		expect(removed.next.ignoredPaths).toEqual([]);
	});

	it('환경설정을 저장하고 settingsStore를 동기화하며 저장 실패 시 에러를 로깅한다', async () => {
		const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as typeof DEFAULT_SETTINGS;
		const saveSettings = vi.fn(async () => undefined);
		const syncSpy = vi.spyOn(settingsStoreModule, 'syncSettingsStore');
		const plugin = { settings, saveSettings } as unknown as LuminaPlugin;
		const nextPrefs = { ...DEFAULT_ORPHAN_PREFERENCES, gracePeriodDays: 14 };

		await persistOrphanPreferences(plugin, nextPrefs);

		expect(settings.orphanNotes).toEqual(nextPrefs);
		expect(saveSettings).toHaveBeenCalledTimes(1);
		expect(syncSpy).toHaveBeenCalledWith(settings);

		const logSpy = vi.spyOn(debugLogger, 'logError').mockImplementation(() => undefined);
		const failingPlugin = {
			settings,
			saveSettings: vi.fn(async () => {
				throw new Error('disk full');
			}),
		} as unknown as LuminaPlugin;

		await persistOrphanPreferences(failingPlugin, nextPrefs);
		expect(logSpy).toHaveBeenCalledWith('batch', expect.any(Error));
	});

	it('부분 패치 저장 시 최신 orphanNotes의 다른 필드를 덮어쓰지 않고 보존한다', async () => {
		const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as typeof DEFAULT_SETTINGS;
		settings.orphanNotes = {
			...DEFAULT_ORPHAN_PREFERENCES,
			mode: 'no-backlinks',
			gracePeriodDays: 21,
			ignoredFolders: ['Drafts'],
			ignoredTags: ['moc'],
		};
		const saveSettings = vi.fn(async () => undefined);
		const plugin = { settings, saveSettings } as unknown as LuminaPlugin;

		const updated = await persistOrphanPreferences(plugin, { gracePeriodDays: 5 });
		expect(updated.mode).toBe('no-backlinks');
		expect(updated.gracePeriodDays).toBe(5);
		expect(updated.ignoredFolders).toEqual(['Drafts']);
		expect(updated.ignoredTags).toEqual(['moc']);
		expect(settings.orphanNotes).toEqual(updated);
	});
});

import { describe, it, expect, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../../core/settings/defaultSettings';
import type LuminaPlugin from '../../main';
import {
	DEFAULT_DAILY_NOTE_PREFERENCES,
	resolveDailyNotePreferences,
	updateDailyNotePreferences,
} from './dailyPreferences';

describe('dailyPreferences', () => {
	it('설정이 없으면 기본값을 복사해 반환한다', () => {
		const resolved = resolveDailyNotePreferences(undefined);
		expect(resolved).toEqual(DEFAULT_DAILY_NOTE_PREFERENCES);
		expect(resolved).not.toBe(DEFAULT_DAILY_NOTE_PREFERENCES);
	});

	it('숫자 범위 클램핑과 문자열 공백 트림을 적용한다', () => {
		const resolved = resolveDailyNotePreferences({
			briefingLookbackDays: 99,
			maxRecentNotes: 0,
			briefingHeading: '  오늘 브리핑  ',
			wrapupHeading: '  회고  ',
			rollupOutputFolder: '  Reviews  ',
			customBriefingTemplatePath: '  Templates/Morning.md  ',
		});

		expect(resolved.briefingLookbackDays).toBe(14);
		expect(resolved.maxRecentNotes).toBe(1);
		expect(resolved.briefingHeading).toBe('오늘 브리핑');
		expect(resolved.wrapupHeading).toBe('회고');
		expect(resolved.rollupOutputFolder).toBe('Reviews');
		expect(resolved.customBriefingTemplatePath).toBe('Templates/Morning.md');
	});

	it('updateDailyNotePreferences 저장 시에도 범위 밖·소수·비유한 숫자를 안전하게 보정한다', async () => {
		const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as LuminaPlugin['settings'];
		const saveSettings = vi.fn().mockResolvedValue(undefined);
		const plugin = {
			settings,
			settingsManager: { saveSettings },
		} as unknown as LuminaPlugin;

		await updateDailyNotePreferences(plugin, {
			briefingLookbackDays: 99,
			maxRecentNotes: 0,
		});
		expect(plugin.settings.dailyNote?.briefingLookbackDays).toBe(14);
		expect(plugin.settings.dailyNote?.maxRecentNotes).toBe(1);

		await updateDailyNotePreferences(plugin, {
			briefingLookbackDays: Number.NaN,
			maxRecentNotes: 12.9,
		});
		expect(plugin.settings.dailyNote?.briefingLookbackDays).toBe(
			DEFAULT_DAILY_NOTE_PREFERENCES.briefingLookbackDays,
		);
		expect(plugin.settings.dailyNote?.maxRecentNotes).toBe(12);
		expect(saveSettings).toHaveBeenCalledTimes(2);
	});
});

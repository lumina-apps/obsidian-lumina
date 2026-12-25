import { describe, it, expect } from 'vitest';
import { DEFAULT_DAILY_NOTE_PREFERENCES, resolveDailyNotePreferences } from './dailyPreferences';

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
});

import { describe, it, expect, beforeEach } from 'vitest';
import {
	createInitialDailyState,
	getDailyState,
	patchDailyState,
	resetDailyStore,
	setDailyActiveTab,
} from './dailyStore';
import { getTodayIsoDate, shiftIsoDate } from '../vault/dailyNoteService';

describe('dailyStore', () => {
	beforeEach(() => {
		resetDailyStore();
	});

	it('초기 상태는 오늘 기준 최근 7일 주간 회고와 briefing 탭으로 설정된다', () => {
		const today = getTodayIsoDate();
		const state = createInitialDailyState();
		expect(state.activeTab).toBe('briefing');
		expect(state.rollupPeriod).toBe('weekly');
		expect(state.startDate).toBe(shiftIsoDate(today, -6));
		expect(state.endDate).toBe(today);
		expect(state.isBriefingRunning).toBe(false);
		expect(state.isRollupRunning).toBe(false);
		expect(state.rollupProgress).toBeNull();
		expect(state.lastBriefingResult).toBeNull();
		expect(state.memoryCandidates).toEqual([]);
		expect(state.selectedCandidateIds).toEqual([]);
	});

	it('setDailyActiveTab과 patchDailyState로 상태를 갱신하고 resetDailyStore로 초기화한다', () => {
		setDailyActiveTab('rollup');
		expect(getDailyState().activeTab).toBe('rollup');

		patchDailyState({
			rollupTitle: 'Weekly Review',
			rollupMarkdown: '## Summary\n- Done',
			isRollupRunning: true,
			rollupProgress: { stage: 'chunk', current: 2, total: 5 },
			selectedCandidateIds: ['cand-1'],
		});

		const updated = getDailyState();
		expect(updated.rollupTitle).toBe('Weekly Review');
		expect(updated.rollupMarkdown).toBe('## Summary\n- Done');
		expect(updated.isRollupRunning).toBe(true);
		expect(updated.rollupProgress).toEqual({ stage: 'chunk', current: 2, total: 5 });
		expect(updated.selectedCandidateIds).toEqual(['cand-1']);

		resetDailyStore();
		const reset = getDailyState();
		expect(reset.activeTab).toBe('briefing');
		expect(reset.rollupTitle).toBe('');
		expect(reset.rollupMarkdown).toBe('');
		expect(reset.isRollupRunning).toBe(false);
		expect(reset.rollupProgress).toBeNull();
		expect(reset.selectedCandidateIds).toEqual([]);
	});
});

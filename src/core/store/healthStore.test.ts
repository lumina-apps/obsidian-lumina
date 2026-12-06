import { describe, it, expect, beforeEach } from 'vitest';
import type { HealthScanReport } from '../../shared/types/health.types';
import {
	getHealthState,
	healthStore,
	hydrateHealthReport,
	openVaultHealthAt,
	patchHealthState,
	resetHealthStore,
	setBrokenLinkRagCandidates,
	setHealthActiveTab,
	setHealthError,
	setHealthReport,
	setHealthScanning,
} from './healthStore';

describe('healthStore', () => {
	beforeEach(() => {
		resetHealthStore();
	});

	it('초기 activeTab은 overview이고 탭 전환·리포트·스캔 상태·초기화가 정상 동작한다', () => {
		expect(getHealthState().activeTab).toBe('overview');
		expect(getHealthState().report).toBeNull();

		setHealthActiveTab('history');
		expect(getHealthState().activeTab).toBe('history');

		patchHealthState({ activeTab: 'orphans' });
		expect(getHealthState().activeTab).toBe('orphans');

		setHealthScanning(true, { phase: 'orphans', percent: 25 });
		expect(getHealthState().isScanning).toBe(true);
		expect(getHealthState().scanProgress?.percent).toBe(25);

		const dummyReport = {
			scannedAt: 1000,
			totalMarkdown: 10,
			score: 88,
			totalIssues: 2,
			ragAvailable: false,
			duplicates: [],
			orphans: [],
			brokenLinks: [
				{
					targetLink: 'Still Broken',
					sourcePaths: ['a.md'],
					count: 1,
					candidates: [],
				},
			],
			tagFragments: [],
			missingFrontmatter: [],
			staleTasks: [],
			breakdown: {
				duplicates: { count: 0, penalty: 0, maxPenalty: 0, skipped: true },
				orphans: { count: 1, penalty: 6, maxPenalty: 25 },
				brokenLinks: { count: 1, penalty: 6, maxPenalty: 25 },
				tagHygiene: { count: 0, penalty: 0, maxPenalty: 25 },
				staleTasks: { count: 0, penalty: 0, maxPenalty: 25 },
			},
		} satisfies HealthScanReport;

		hydrateHealthReport(dummyReport, {
			'Still Broken': [
				{ path: 'Notes/Target.md', basename: 'Target', score: 0.9, reason: 'rag' },
			],
			'Fixed Link': [
				{ path: 'Notes/Old.md', basename: 'Old', score: 0.8, reason: 'rag' },
			],
		});
		expect(getHealthState().report?.score).toBe(88);
		expect(getHealthState().brokenLinkRagCandidates['Still Broken']).toHaveLength(1);

		setHealthReport(dummyReport);
		setHealthScanning(false, null);
		expect(getHealthState().brokenLinkRagCandidates['Still Broken']).toHaveLength(1);
		expect(getHealthState().brokenLinkRagCandidates['Fixed Link']).toBeUndefined();

		setBrokenLinkRagCandidates({
			'Still Broken': [
				{ path: 'Notes/New.md', basename: 'New', score: 0.95, reason: 'rag' },
			],
		});
		expect(getHealthState().brokenLinkRagCandidates['Still Broken']?.[0]?.basename).toBe('New');

		openVaultHealthAt('duplicates', 'Notes/a.md');
		expect(getHealthState().activeTab).toBe('duplicates');
		expect(getHealthState().focusedDuplicatePath).toBe('Notes/a.md');

		// 일반 탭 전환 시 이전 딥링크 강조 경로가 초기화되는지 검증
		setHealthActiveTab('duplicates');
		expect(getHealthState().focusedDuplicatePath).toBeNull();

		openVaultHealthAt('duplicates', 'Notes/b.md');
		expect(getHealthState().focusedDuplicatePath).toBe('Notes/b.md');

		setHealthActiveTab('tags');
		expect(getHealthState().activeTab).toBe('tags');
		expect(getHealthState().focusedDuplicatePath).toBeNull();

		setHealthError('boom');
		expect(getHealthState().lastError).toBe('boom');
		expect(getHealthState().isScanning).toBe(false);

		let observed = '';
		const unsub = healthStore.subscribe((s) => {
			observed = s.activeTab;
		});
		setHealthActiveTab('tags');
		expect(observed).toBe('tags');

		resetHealthStore();
		expect(getHealthState().activeTab).toBe('overview');
		expect(getHealthState().report).toBeNull();
		expect(getHealthState().brokenLinkRagCandidates).toEqual({});
		unsub();
	});
});

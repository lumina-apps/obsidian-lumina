import { describe, it, expect, beforeEach } from 'vitest';
import type { HealthScanReport } from '../../shared/types/health.types';
import {
	beginHealthScan,
	finishHealthScan,
	getHealthState,
	healthStore,
	hydrateHealthReport,
	isCurrentHealthScan,
	openVaultHealthAt,
	patchHealthState,
	resetHealthStore,
	setBrokenLinkRagCandidates,
	setHealthActiveTab,
	setHealthError,
	setHealthReport,
	setHealthScanning,
	syncHealthReportOrphans,
	updateHealthScanProgress,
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
		expect(getHealthState().reportProjectId).toBeNull();
		expect(getHealthState().brokenLinkRagCandidates).toEqual({});
		unsub();
	});

	it('스캔 시퀀스 가드와 프로젝트 ID 추적이 구 스캔·생략 인자 호출과 경합하지 않는다', () => {
		const scan1 = beginHealthScan({ phase: 'orphans', percent: 15 });
		expect(isCurrentHealthScan(scan1)).toBe(true);
		expect(getHealthState().isScanning).toBe(true);

		// 새 스캔이 시작되면 이전 스캔 ID의 진행률 갱신과 종료 호출은 무시되어야 함
		const scan2 = beginHealthScan({ phase: 'init', percent: 5 });
		expect(isCurrentHealthScan(scan1)).toBe(false);
		expect(isCurrentHealthScan(scan2)).toBe(true);

		updateHealthScanProgress(scan1, { phase: 'broken-links', percent: 90 });
		expect(getHealthState().scanProgress?.percent).toBe(5);

		finishHealthScan(scan1);
		expect(getHealthState().isScanning).toBe(true);

		updateHealthScanProgress(scan2, { phase: 'tags', percent: 55 });
		expect(getHealthState().scanProgress?.percent).toBe(55);

		finishHealthScan(scan2);
		expect(getHealthState().isScanning).toBe(false);
		expect(getHealthState().scanProgress).toBeNull();

		const baseReport = {
			scannedAt: 2000,
			totalMarkdown: 5,
			score: 90,
			totalIssues: 0,
			ragAvailable: false,
			duplicates: [],
			orphans: [],
			brokenLinks: [],
			tagFragments: [],
			missingFrontmatter: [],
			staleTasks: [],
			breakdown: {
				duplicates: { count: 0, penalty: 0, maxPenalty: 0, skipped: true },
				orphans: { count: 0, penalty: 0, maxPenalty: 25 },
				brokenLinks: { count: 0, penalty: 0, maxPenalty: 25 },
				tagHygiene: { count: 0, penalty: 0, maxPenalty: 25 },
				staleTasks: { count: 0, penalty: 0, maxPenalty: 25 },
			},
		} satisfies HealthScanReport;

		setHealthReport(baseReport, 'proj-a');
		expect(getHealthState().reportProjectId).toBe('proj-a');

		// projectId를 생략하고 setHealthReport 호출 시 기존 reportProjectId 유지
		setHealthReport({ ...baseReport, score: 95 });
		expect(getHealthState().reportProjectId).toBe('proj-a');

		setHealthReport(null);
		expect(getHealthState().report).toBeNull();
		expect(getHealthState().reportProjectId).toBeNull();

		hydrateHealthReport(baseReport, {}, 'proj-b');
		expect(getHealthState().reportProjectId).toBe('proj-b');
	});

	it('syncHealthReportOrphans는 리포트의 orphans, totalIssues, score만 부분 갱신하고 리포트 미존재 시 무시한다', () => {
		resetHealthStore();
		syncHealthReportOrphans(
			[
				{
					path: 'a.md',
					basename: 'a',
					folder: '',
					mtime: 0,
					size: 100,
					inlinkCount: 0,
					outlinkCount: 0,
					isEmpty: false,
					isIgnored: false,
					tags: [],
				},
			],
			10,
		);
		expect(getHealthState().report).toBeNull();

		setHealthReport({
			scannedAt: 3000,
			totalMarkdown: 10,
			score: 90,
			totalIssues: 2,
			ragAvailable: false,
			duplicates: [],
			orphans: [
				{
					path: 'a.md',
					basename: 'a',
					folder: '',
					mtime: 0,
					size: 100,
					inlinkCount: 0,
					outlinkCount: 0,
					isEmpty: false,
					isIgnored: false,
					tags: [],
				},
			],
			brokenLinks: [
				{ targetLink: 'Missing', sourcePaths: ['b.md'], count: 1, candidates: [] },
			],
			tagFragments: [],
			missingFrontmatter: [],
			staleTasks: [],
			breakdown: {
				duplicates: { count: 0, penalty: 0, maxPenalty: 0, skipped: true },
				orphans: { count: 1, penalty: 13, maxPenalty: 25 },
				brokenLinks: { count: 1, penalty: 17, maxPenalty: 25 },
				tagHygiene: { count: 0, penalty: 0, maxPenalty: 25 },
				staleTasks: { count: 0, penalty: 0, maxPenalty: 25 },
			},
		});

		syncHealthReportOrphans([], 10);
		const updated = getHealthState().report;
		expect(updated?.orphans).toEqual([]);
		expect(updated?.brokenLinks).toHaveLength(1);
		expect(updated?.totalIssues).toBe(1);
		expect(updated?.score).toBe(83);
	});
});

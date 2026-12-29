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
	patchDuplicateMergeOptions,
	patchDuplicateMergeSession,
	patchHealthState,
	resetHealthStore,
	setBrokenLinkRagCandidates,
	setDuplicateMergeSession,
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

	it('duplicateMergeSession은 탭 전환 시 유지되고 리포트 변경/파일 수정/초기화 시 안전하게 정리된다', () => {
		const baseReport: HealthScanReport = {
			scannedAt: 4000,
			totalMarkdown: 10,
			score: 85,
			totalIssues: 1,
			ragAvailable: true,
			duplicates: [
				{
					id: 'dup-1',
					pathA: 'Notes/A.md',
					pathB: 'Notes/B.md',
					basenameA: 'A',
					basenameB: 'B',
					similarity: 0.92,
					sizeA: 100,
					sizeB: 90,
					mtimeA: 1000,
					mtimeB: 2000,
				},
			],
			orphans: [],
			brokenLinks: [],
			tagFragments: [],
			missingFrontmatter: [],
			staleTasks: [],
			breakdown: {
				duplicates: { count: 1, penalty: 5, maxPenalty: 25 },
				orphans: { count: 0, penalty: 0, maxPenalty: 20 },
				brokenLinks: { count: 0, penalty: 0, maxPenalty: 25 },
				tagHygiene: { count: 0, penalty: 0, maxPenalty: 15 },
				staleTasks: { count: 0, penalty: 0, maxPenalty: 15 },
			},
		};

		setHealthReport(baseReport);
		setDuplicateMergeSession({
			pairId: 'dup-1',
			keepSide: 'A',
			showFullDiff: false,
			proposal: {
				pairId: 'dup-1',
				keepPath: 'Notes/A.md',
				archivePath: 'Notes/B.md',
				archiveFolder: 'Archive/Duplicates',
				originalKeepContent: 'a',
				mergedContent: 'ab',
				diffLines: [{ type: 'added', text: 'ab' }],
				backlinkPaths: [],
				tokensUsed: 12,
				preserveContextAlias: false,
				baselineKeepMtime: 1000,
				baselineArchiveMtime: 2000,
			},
		});

		// 탭 이동 후에도 초안 세션 유지 + 부분 갱신 확인
		patchDuplicateMergeSession({ showFullDiff: true });
		setHealthActiveTab('overview');
		setHealthActiveTab('duplicates');
		expect(getHealthState().duplicateMergeSession?.showFullDiff).toBe(true);
		expect(getHealthState().duplicateMergeSession?.proposal?.mergedContent).toBe('ab');

		// 공통 병합 설정 변경 시 열린 proposal 옵션까지 동기화되고, 재스캔 이후에도 공통 설정은 유지됨
		patchDuplicateMergeOptions({
			preserveContextAlias: true,
			archiveFolder: 'Archive/Custom',
			providerId: 'prov-1',
			modelId: 'gpt-4.1-mini',
		});
		expect(getHealthState().duplicateMergeOptions.preserveContextAlias).toBe(true);
		expect(getHealthState().duplicateMergeOptions.archiveFolder).toBe('Archive/Custom');
		expect(getHealthState().duplicateMergeOptions.modelId).toBe('gpt-4.1-mini');
		expect(getHealthState().duplicateMergeSession?.proposal?.preserveContextAlias).toBe(true);
		expect(getHealthState().duplicateMergeSession?.proposal?.archiveFolder).toBe('Archive/Custom');

		// 동일 pairId·동일 mtime으로 재스캔되면 초안 유지
		setHealthReport({ ...baseReport, scannedAt: 4100 });
		expect(getHealthState().duplicateMergeSession?.proposal?.mergedContent).toBe('ab');

		// 대상 파일 mtime이 변경된 리포트가 들어오면 stale proposal만 무효화
		setHealthReport({
			...baseReport,
			duplicates: [{ ...baseReport.duplicates[0], mtimeA: 1500 }],
		});
		expect(getHealthState().duplicateMergeSession?.pairId).toBe('dup-1');
		expect(getHealthState().duplicateMergeSession?.proposal).toBeNull();

		// pair가 목록에서 사라지면 세션만 정리되고 공통 병합 설정은 유지
		setHealthReport({ ...baseReport, duplicates: [] });
		expect(getHealthState().duplicateMergeSession).toBeNull();
		expect(getHealthState().duplicateMergeOptions.archiveFolder).toBe('Archive/Custom');
		expect(getHealthState().duplicateMergeOptions.preserveContextAlias).toBe(true);
	});
});

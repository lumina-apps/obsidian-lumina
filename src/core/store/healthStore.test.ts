import { describe, it, expect, beforeEach } from 'vitest';
import type { HealthScanReport } from '../../shared/types/health.types';
import {
	beginHealthScan,
	clearAllDuplicateMergeSessions,
	clearDuplicateMergeDraft,
	clearFocusedDuplicate,
	closeDuplicateMergeSession,
	finishHealthScan,
	getHealthState,
	healthStore,
	hydrateHealthReport,
	isCurrentHealthScan,
	openDuplicateMergeSession,
	openVaultHealthAt,
	patchDuplicateMergeDraft,
	patchDuplicateMergeOptions,
	patchDuplicateMergeSession,
	patchGardenerReportSession,
	patchHealthState,
	resetGardenerReportSession,
	resetHealthStore,
	setBrokenLinkRagCandidates,
	setDuplicateMergeSession,
	setGardenerReportFolder,
	setGardenerReportModel,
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
		expect(getHealthState().focusedDuplicateSourcePath).toBeNull();
		const seq1 = getHealthState().focusedDuplicateSeq;
		expect(seq1).toBe(1);

		// 동일 대상 재호출 시 시퀀스 증가 및 유사도 전달 확인
		openVaultHealthAt('duplicates', 'Notes/a.md', 'Notes/source.md', 0.94);
		expect(getHealthState().focusedDuplicatePath).toBe('Notes/a.md');
		expect(getHealthState().focusedDuplicateSourcePath).toBe('Notes/source.md');
		expect(getHealthState().focusedDuplicateSimilarity).toBe(0.94);
		expect(getHealthState().focusedDuplicateSeq).toBe(seq1 + 1);

		// clearFocusedDuplicate 호출 시 경로·원본 경로·유사도 모두 초기화
		clearFocusedDuplicate();
		expect(getHealthState().focusedDuplicatePath).toBeNull();
		expect(getHealthState().focusedDuplicateSourcePath).toBeNull();
		expect(getHealthState().focusedDuplicateSimilarity).toBeNull();

		// 일반 탭 전환 시 이전 딥링크 강조 경로가 초기화되는지 검증
		openVaultHealthAt('duplicates', 'Notes/c.md', 'Notes/origin.md');
		setHealthActiveTab('duplicates');
		expect(getHealthState().focusedDuplicatePath).toBeNull();
		expect(getHealthState().focusedDuplicateSourcePath).toBeNull();

		openVaultHealthAt('duplicates', 'Notes/b.md', 'Notes/origin2.md');
		expect(getHealthState().focusedDuplicatePath).toBe('Notes/b.md');
		expect(getHealthState().focusedDuplicateSourcePath).toBe('Notes/origin2.md');

		setHealthActiveTab('tags');
		expect(getHealthState().activeTab).toBe('tags');
		expect(getHealthState().focusedDuplicatePath).toBeNull();
		expect(getHealthState().focusedDuplicateSourcePath).toBeNull();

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

		// pair가 목록에서 사라지면 세션과 캐시가 정리되고 공통 병합 설정은 유지
		setHealthReport({ ...baseReport, duplicates: [] });
		expect(getHealthState().duplicateMergeSession).toBeNull();
		expect(getHealthState().duplicateMergeDrafts).toEqual({});
		expect(getHealthState().duplicateMergeOptions.archiveFolder).toBe('Archive/Custom');
		expect(getHealthState().duplicateMergeOptions.preserveContextAlias).toBe(true);
	});

	it('duplicateMergeDrafts는 패널을 닫거나 다른 쌍으로 전환해도 쌍별 초안을 유지하고 옵션 동기화·개별/일괄 정리를 지원한다', () => {
		const multiReport: HealthScanReport = {
			scannedAt: 5000,
			totalMarkdown: 10,
			score: 80,
			totalIssues: 2,
			ragAvailable: true,
			duplicates: [
				{
					id: 'dup-1',
					pathA: 'Notes/A.md',
					pathB: 'Notes/B.md',
					basenameA: 'A',
					basenameB: 'B',
					similarity: 0.95,
					sizeA: 100,
					sizeB: 90,
					mtimeA: 1000,
					mtimeB: 2000,
				},
				{
					id: 'dup-2',
					pathA: 'Notes/C.md',
					pathB: 'Notes/D.md',
					basenameA: 'C',
					basenameB: 'D',
					similarity: 0.91,
					sizeA: 120,
					sizeB: 110,
					mtimeA: 3000,
					mtimeB: 4000,
				},
			],
			orphans: [],
			brokenLinks: [],
			tagFragments: [],
			missingFrontmatter: [],
			staleTasks: [],
			breakdown: {
				duplicates: { count: 2, penalty: 10, maxPenalty: 25 },
				orphans: { count: 0, penalty: 0, maxPenalty: 20 },
				brokenLinks: { count: 0, penalty: 0, maxPenalty: 25 },
				tagHygiene: { count: 0, penalty: 0, maxPenalty: 15 },
				staleTasks: { count: 0, penalty: 0, maxPenalty: 15 },
			},
		};
		setHealthReport(multiReport);

		// dup-1 열고 초안 작성
		openDuplicateMergeSession('dup-1', 'A');
		patchDuplicateMergeSession({
			keepSide: 'B',
			proposal: {
				pairId: 'dup-1',
				keepPath: 'Notes/B.md',
				archivePath: 'Notes/A.md',
				archiveFolder: 'Archive/Duplicates',
				originalKeepContent: 'b',
				mergedContent: 'ba',
				diffLines: [{ type: 'added', text: 'ba' }],
				backlinkPaths: [],
				tokensUsed: 10,
				baselineKeepMtime: 2000,
				baselineArchiveMtime: 1000,
			},
		});

		// 패널을 닫았다가 다시 열어도 dup-1 초안과 keepSide 유지
		closeDuplicateMergeSession();
		expect(getHealthState().duplicateMergeSession).toBeNull();
		expect(getHealthState().duplicateMergeDrafts['dup-1']?.proposal?.mergedContent).toBe('ba');

		openDuplicateMergeSession('dup-1', 'A');
		expect(getHealthState().duplicateMergeSession?.keepSide).toBe('B');
		expect(getHealthState().duplicateMergeSession?.proposal?.mergedContent).toBe('ba');

		// dup-2로 전환해 초안 작성 후 공통 옵션 변경 시 두 쌍의 초안 모두 최신 옵션으로 동기화
		openDuplicateMergeSession('dup-2', 'A');
		patchDuplicateMergeSession({
			proposal: {
				pairId: 'dup-2',
				keepPath: 'Notes/C.md',
				archivePath: 'Notes/D.md',
				archiveFolder: 'Archive/Duplicates',
				originalKeepContent: 'c',
				mergedContent: 'cd',
				diffLines: [{ type: 'added', text: 'cd' }],
				backlinkPaths: [],
				tokensUsed: 15,
				baselineKeepMtime: 3000,
				baselineArchiveMtime: 4000,
			},
		});
		patchDuplicateMergeOptions({ cleanupMode: 'trash', preserveContextAlias: true });
		expect(getHealthState().duplicateMergeDrafts['dup-1']?.proposal?.cleanupMode).toBe('trash');
		expect(getHealthState().duplicateMergeDrafts['dup-2']?.proposal?.preserveContextAlias).toBe(true);

		// dup-1만 개별 정리해도 dup-2 초안은 유지
		clearDuplicateMergeDraft('dup-1');
		expect(getHealthState().duplicateMergeDrafts['dup-1']).toBeUndefined();
		expect(getHealthState().duplicateMergeDrafts['dup-2']?.proposal?.mergedContent).toBe('cd');

		// 패널이 닫혀 있거나 다른 쌍이 열려 있어도 patchDuplicateMergeDraft로 대상 쌍 캐시 갱신 가능
		closeDuplicateMergeSession();
		patchDuplicateMergeDraft('dup-2', { showFullDiff: true });
		expect(getHealthState().duplicateMergeSession).toBeNull();
		expect(getHealthState().duplicateMergeDrafts['dup-2']?.showFullDiff).toBe(true);

		// 전체 초기화 시 모든 초안 제거
		clearAllDuplicateMergeSessions();
		expect(getHealthState().duplicateMergeSession).toBeNull();
		expect(getHealthState().duplicateMergeDrafts).toEqual({});
	});

	it('gardenerReportSession은 탭 전환 시 유지되고 생성/저장 중 폴더 변경은 차단되며 완료 후 폴더 변경 시 초안을 유지한 채 경로만 갱신한다', () => {
		expect(getHealthState().gardenerReportSession.isOpen).toBe(false);
		expect(getHealthState().gardenerReportSession.reportFolder).toBe('Reports/Gardener');

		patchGardenerReportSession({
			isOpen: true,
			proposal: {
				targetPath: 'Reports/Gardener/Gardener Report 2026-12-29.md',
				folder: 'Reports/Gardener',
				content: '# Cleanup Report',
				diffLines: [{ type: 'added', text: '# Cleanup Report' }],
				tokensUsed: 42,
				taskSummaryCount: 2,
				inboxSummaryCount: 1,
			},
		});

		// 탭 전환 시 세션 유지
		setHealthActiveTab('stale-tasks');
		setHealthActiveTab('overview');
		expect(getHealthState().gardenerReportSession.isOpen).toBe(true);
		expect(getHealthState().gardenerReportSession.proposal?.content).toBe('# Cleanup Report');

		// 생성 중에는 폴더 및 모델 변경 무시
		patchGardenerReportSession({ isGenerating: true });
		setGardenerReportFolder('Reports/IgnoredDuringGen');
		setGardenerReportModel('prov-1', 'gpt-4o');
		expect(getHealthState().gardenerReportSession.reportFolder).toBe('Reports/Gardener');
		expect(getHealthState().gardenerReportSession.providerId).toBe('');
		expect(getHealthState().gardenerReportSession.modelId).toBe('');
		expect(getHealthState().gardenerReportSession.proposal?.targetPath).toBe(
			'Reports/Gardener/Gardener Report 2026-12-29.md',
		);

		// 저장 중에도 폴더 및 모델 변경 무시
		patchGardenerReportSession({ isGenerating: false, isSaving: true });
		setGardenerReportFolder('Reports/IgnoredDuringSave');
		setGardenerReportModel('prov-1', 'gpt-4o');
		expect(getHealthState().gardenerReportSession.reportFolder).toBe('Reports/Gardener');
		expect(getHealthState().gardenerReportSession.modelId).toBe('');

		// 완료 상태에서 모델 변경 시 저장 및 탭 이동 후에도 유지
		patchGardenerReportSession({ isSaving: false });
		setGardenerReportModel('prov-openai', 'gpt-4.1-mini');
		setHealthActiveTab('duplicates');
		setHealthActiveTab('overview');
		expect(getHealthState().gardenerReportSession.providerId).toBe('prov-openai');
		expect(getHealthState().gardenerReportSession.modelId).toBe('gpt-4.1-mini');

		// 완료 상태에서 폴더 변경 시 초안 본문은 유지하고 대상 경로만 새 폴더로 갱신
		setGardenerReportFolder('Archive/Weekly');
		expect(getHealthState().gardenerReportSession.reportFolder).toBe('Archive/Weekly');
		expect(getHealthState().gardenerReportSession.proposal?.content).toBe('# Cleanup Report');
		expect(getHealthState().gardenerReportSession.proposal?.folder).toBe('Archive/Weekly');
		expect(getHealthState().gardenerReportSession.proposal?.targetPath).toBe(
			'Archive/Weekly/Gardener Report 2026-12-29.md',
		);

		// 빈 문자열 입력 시 reportFolder는 입력값을 유지하되 proposal 대상 경로는 기본 폴더로 폴백
		setGardenerReportFolder('');
		expect(getHealthState().gardenerReportSession.reportFolder).toBe('');
		expect(getHealthState().gardenerReportSession.proposal?.folder).toBe('Reports/Gardener');
		expect(getHealthState().gardenerReportSession.proposal?.targetPath).toBe(
			'Reports/Gardener/Gardener Report 2026-12-29.md',
		);

		// 리포트 null 초기화 시 proposal 비움
		setHealthReport(null);
		expect(getHealthState().gardenerReportSession.proposal).toBeNull();

		// keepFolder 옵션으로 세션 리셋
		setGardenerReportFolder('Custom/Reports');
		patchGardenerReportSession({ isOpen: true });
		resetGardenerReportSession({ keepFolder: true });
		expect(getHealthState().gardenerReportSession.isOpen).toBe(false);
		expect(getHealthState().gardenerReportSession.reportFolder).toBe('Custom/Reports');
	});
});

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Platform, TFile, type WorkspaceLeaf } from 'obsidian';
import * as obsidian from 'obsidian';
import type LuminaPlugin from '../../main';
import { getDailyState, patchDailyState, resetDailyStore } from '../../core/store/dailyStore';
import { resetEntitlementState, setReleasedFeatures } from '../../core/store/entitlementStore';
import * as viewHelper from '../../core/views/viewHelper';
import { DAILY_HUB_VIEW_TYPE } from '../../shared/constants/viewTypes';
import { debugLogger } from '../../shared/debugLogger';
import { DailyNoteManager } from './dailyNoteManager';
import * as dailyBriefingService from './dailyBriefingService';
import * as dailyRollupService from './dailyRollupService';

function createMockPlugin(leaves: WorkspaceLeaf[] = []): LuminaPlugin {
	return {
		app: {
			vault: {
				getAbstractFileByPath: vi.fn(() => null),
			},
			workspace: {
				getLeavesOfType: vi.fn(() => leaves),
				getLeaf: vi.fn(() => ({ openFile: vi.fn().mockResolvedValue(undefined) })),
			},
		},
		settings: {},
	} as unknown as LuminaPlugin;
}

describe('DailyNoteManager', () => {
	beforeEach(() => {
		resetEntitlementState();
		resetDailyStore();
	});

	afterEach(() => {
		vi.restoreAllMocks();
		resetDailyStore();
	});

	it('openHub는 권한 활성 시 activeTab을 설정하고 메인 탭 뷰를 활성화한다', async () => {
		const activateSpy = vi.spyOn(viewHelper, 'activateMainView').mockResolvedValue(undefined);
		const plugin = createMockPlugin();
		const manager = new DailyNoteManager(plugin);
		manager.init();

		await manager.openHub('rollup');

		expect(getDailyState().activeTab).toBe('rollup');
		expect(activateSpy).toHaveBeenCalledWith(plugin.app.workspace, DAILY_HUB_VIEW_TYPE);
	});

	it('openHub는 daily-note 권한이 없으면 무시한다', async () => {
		setReleasedFeatures([]);
		const activateSpy = vi.spyOn(viewHelper, 'activateMainView').mockResolvedValue(undefined);
		const plugin = createMockPlugin();
		const manager = new DailyNoteManager(plugin);
		manager.init();

		await manager.openHub('rollup');

		expect(getDailyState().activeTab).toBe('briefing');
		expect(activateSpy).not.toHaveBeenCalled();
	});

	it('cancelActiveRunIfNoOtherViews는 다른 Daily Hub 탭이 없을 때만 진행 중인 실행을 중단한다', async () => {
		const leafA = { id: 'a' } as unknown as WorkspaceLeaf;
		const leafB = { id: 'b' } as unknown as WorkspaceLeaf;
		let capturedSignal: AbortSignal | undefined;

		vi.spyOn(dailyRollupService, 'generatePeriodicRollup').mockImplementation(
			async (_plugin, params) => {
				capturedSignal = params.signal;
				return new Promise((_resolve, reject) => {
					params.signal?.addEventListener('abort', () => {
						const err = new Error('aborted');
						err.name = 'AbortError';
						reject(err);
					});
				});
			},
		);

		// 다른 탭(leafB)이 열려 있으면 leafA를 닫아도 취소하지 않음
		const pluginWithTwo = createMockPlugin([leafA, leafB]);
		const manager = new DailyNoteManager(pluginWithTwo);
		manager.init();
		patchDailyState({ startDate: '2026-12-19', endDate: '2026-12-25', rollupPeriod: 'weekly' });
		const runPromise = manager.runRollupInHub();
		await Promise.resolve();

		manager.cancelActiveRunIfNoOtherViews(leafA);
		expect(capturedSignal?.aborted).toBe(false);

		// 마지막 탭만 남아 있으면 취소됨
		vi.mocked(pluginWithTwo.app.workspace.getLeavesOfType).mockReturnValue([leafA]);
		manager.cancelActiveRunIfNoOtherViews(leafA);
		expect(capturedSignal?.aborted).toBe(true);
		await runPromise;
	});

	it('허브와 커맨드 브리핑은 단일 락으로 동시 실행을 차단하고 탭 닫기는 허브 실행만 취소한다', async () => {
		const deferred: { resolve: (() => void) | null } = { resolve: null };
		let cmdSignal: AbortSignal | undefined;

		const genSpy = vi
			.spyOn(dailyBriefingService, 'generateDailyBriefing')
			.mockImplementation(async (_plugin, mode, opts) => {
				cmdSignal = opts?.signal;
				await new Promise<void>((resolve, reject) => {
					deferred.resolve = resolve;
					opts?.signal?.addEventListener('abort', () => {
						const err = new Error('aborted');
						err.name = 'AbortError';
						reject(err);
					});
				});
				return {
					mode,
					targetDate: '2026-12-25',
					emptyContext: true,
					markdown: '',
					tokensUsed: 0,
					dailyNotesCount: 0,
					recentNotesCount: 0,
					openTasksCount: 0,
					usedMemory: false,
				};
			});

		const leafA = { id: 'a' } as unknown as WorkspaceLeaf;
		const plugin = createMockPlugin([leafA]);
		const manager = new DailyNoteManager(plugin);
		manager.init();

		// 커맨드 브리핑 실행 중 허브 스토어 상태 동기화 및 중복 실행 차단
		const cmdPromise = manager.runBriefingCommand('morning');
		expect(getDailyState().isBriefingRunning).toBe(true);
		expect(getDailyState().activeBriefingMode).toBe('morning');
		await manager.runBriefingInHub('evening');
		expect(genSpy).toHaveBeenCalledTimes(1);

		// 마지막 허브 탭을 닫아도 커맨드 브리핑은 취소되지 않음
		manager.cancelActiveRunIfNoOtherViews(leafA);
		expect(cmdSignal?.aborted).toBe(false);

		// 사용자가 허브의 취소 버튼을 명시적으로 클릭하면 커맨드 브리핑도 중단됨
		manager.cancelBriefingInHub();
		expect(cmdSignal?.aborted).toBe(true);
		await cmdPromise;
		expect(getDailyState().isBriefingRunning).toBe(false);
		expect(getDailyState().activeBriefingMode).toBeNull();

		// 반대로 허브 브리핑 실행 중 커맨드 중복 실행 차단 및 허브 탭 닫기 시 취소됨
		deferred.resolve = null;
		let hubSignal: AbortSignal | undefined;
		genSpy.mockClear();
		genSpy.mockImplementation(async (_plugin, _mode, opts) => {
			hubSignal = opts?.signal;
			return new Promise((_resolve, reject) => {
				opts?.signal?.addEventListener('abort', () => {
					const err = new Error('aborted');
					err.name = 'AbortError';
					reject(err);
				});
			});
		});

		const hubPromise = manager.runBriefingInHub('morning');
		await manager.runBriefingCommand('evening');
		expect(genSpy).toHaveBeenCalledTimes(1);

		manager.cancelActiveRunIfNoOtherViews(leafA);
		expect(hubSignal?.aborted).toBe(true);
		await hubPromise;
		expect(getDailyState().isBriefingRunning).toBe(false);
	});

	it('runBriefingCommand 성공 시 노트를 열고 Notice Undo 버튼으로 직전 삽입 블록을 되돌린다', async () => {
		const file = new TFile();
		file.path = 'Daily/2026-12-25.md';
		file.extension = 'md';
		const openFileSpy = vi.fn().mockResolvedValue(undefined);
		const plugin = createMockPlugin();
		vi.mocked(plugin.app.workspace.getLeaf).mockReturnValue({
			openFile: openFileSpy,
		} as unknown as ReturnType<typeof plugin.app.workspace.getLeaf>);

		let capturedNoticeEl: unknown = null;
		vi.spyOn(dailyBriefingService, 'generateDailyBriefing').mockResolvedValueOnce({
			mode: 'morning',
			targetDate: '2026-12-25',
			emptyContext: false,
			markdown: '> [!tip]- Morning\n> - Item',
			tokensUsed: 10,
			dailyNotesCount: 1,
			recentNotesCount: 0,
			openTasksCount: 1,
			usedMemory: false,
		});
		vi.spyOn(dailyBriefingService, 'applyDailyBriefingToNote').mockResolvedValueOnce({
			file,
			path: file.path,
			insertedBlock: '> [!tip]- Morning\n> - Item\n',
		});
		const undoSpy = vi
			.spyOn(dailyBriefingService, 'undoDailyBriefingInsert')
			.mockResolvedValueOnce(true);

		const origCreateFrag = document.createDocumentFragment.bind(document);
		vi.spyOn(document, 'createDocumentFragment').mockImplementation(() => {
			const frag = origCreateFrag();
			capturedNoticeEl = frag;
			return frag;
		});

		const manager = new DailyNoteManager(plugin);
		manager.init();
		await manager.runBriefingCommand('morning');

		expect(openFileSpy).toHaveBeenCalledWith(file);
		// 커맨드 실행 결과가 Hub 스토어에도 동기화되어 미리보기·되돌리기가 가능해야 함
		expect(getDailyState().lastBriefingResult).toEqual({
			mode: 'morning',
			path: file.path,
			targetDate: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
			markdown: '> [!tip]- Morning\n> - Item',
			insertedBlock: '> [!tip]- Morning\n> - Item\n',
			undone: false,
		});
		const undoBtn = (capturedNoticeEl as DocumentFragment | null)?.querySelector?.(
			'.lumina-notice-btn',
		) as HTMLButtonElement | null;
		expect(undoBtn).not.toBeNull();
		undoBtn?.click();
		await Promise.resolve();
		expect(undoSpy).toHaveBeenCalledWith(
			plugin.app,
			file.path,
			'> [!tip]- Morning\n> - Item\n',
			{ mode: 'morning', targetDate: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) },
		);
		expect(getDailyState().lastBriefingResult?.undone).toBe(true);
	});

	it('runBriefingCommand는 emptyContext와 오류 발생 시 안전하게 종료하고 락을 해제한다', async () => {
		const errSpy = vi.spyOn(debugLogger, 'logError').mockImplementation(() => {});
		const genSpy = vi.spyOn(dailyBriefingService, 'generateDailyBriefing');
		const plugin = createMockPlugin();
		const manager = new DailyNoteManager(plugin);
		manager.init();

		genSpy.mockRejectedValueOnce(new Error('network down'));
		await manager.runBriefingCommand('evening');
		expect(errSpy).toHaveBeenCalledTimes(1);

		// 락이 정상 해제되어 다음 호출이 정상 실행되어야 함
		genSpy.mockResolvedValueOnce({
			mode: 'morning',
			targetDate: '2026-12-25',
			emptyContext: true,
			markdown: '',
			tokensUsed: 0,
			dailyNotesCount: 0,
			recentNotesCount: 0,
			openTasksCount: 0,
			usedMemory: false,
		});
		await manager.runBriefingCommand('morning');
		expect(genSpy).toHaveBeenCalledTimes(2);
	});

	it('saveRollupMemoryCandidates는 선택된 후보만 저장하고 미선택 후보를 유지하며 중복 저장을 막는다', async () => {
		const saveSpy = vi
			.spyOn(dailyRollupService, 'saveSelectedMemoryCandidates')
			.mockResolvedValue({ saved: 1, deduplicated: 0 });
		const plugin = createMockPlugin();
		const manager = new DailyNoteManager(plugin);
		manager.init();

		// 선택 없음 → 무시
		patchDailyState({
			memoryCandidates: [
				{ id: 'm1', scope: 'global', content: 'Goal A', reason: 'r1' },
				{ id: 'm2', scope: 'project', content: 'Goal B', reason: 'r2' },
			],
			selectedCandidateIds: [],
		});
		await manager.saveRollupMemoryCandidates();
		expect(saveSpy).not.toHaveBeenCalled();

		// 이미 저장 중 → 무시
		patchDailyState({ selectedCandidateIds: ['m1'], isSavingMemory: true });
		await manager.saveRollupMemoryCandidates();
		expect(saveSpy).not.toHaveBeenCalled();

		// 부분 저장 → 선택한 m2만 제거되고 m1은 유지
		patchDailyState({ selectedCandidateIds: ['m2'], isSavingMemory: false });
		await manager.saveRollupMemoryCandidates();
		expect(saveSpy).toHaveBeenCalledWith(plugin, [
			{ id: 'm2', scope: 'project', content: 'Goal B', reason: 'r2' },
		]);
		expect(getDailyState().memoryCandidates).toEqual([
			{ id: 'm1', scope: 'global', content: 'Goal A', reason: 'r1' },
		]);
		expect(getDailyState().selectedCandidateIds).toEqual([]);
		expect(getDailyState().isSavingMemory).toBe(false);

		// 남은 m1 저장 → 빈 배열
		patchDailyState({ selectedCandidateIds: ['m1'] });
		await manager.saveRollupMemoryCandidates();
		expect(getDailyState().memoryCandidates).toEqual([]);
		expect(getDailyState().selectedCandidateIds).toEqual([]);
	});

	it('runBriefingCommand는 실행 중 재호출 시 안내 Notice를 띄우고 진행 Notice 취소 버튼으로 중단할 수 있다', async () => {
		const noticeSpy = vi.spyOn(obsidian, 'Notice');
		let cmdSignal: AbortSignal | undefined;
		const capturedFragments: DocumentFragment[] = [];
		const origCreateFrag = document.createDocumentFragment.bind(document);
		vi.spyOn(document, 'createDocumentFragment').mockImplementation(() => {
			const frag = origCreateFrag();
			capturedFragments.push(frag);
			return frag;
		});

		vi.spyOn(dailyBriefingService, 'generateDailyBriefing').mockImplementationOnce(
			async (_plugin, _mode, opts) => {
				cmdSignal = opts?.signal;
				return new Promise((_resolve, reject) => {
					opts?.signal?.addEventListener('abort', () => {
						const err = new Error('aborted');
						err.name = 'AbortError';
						reject(err);
					});
				});
			},
		);

		const plugin = createMockPlugin();
		const manager = new DailyNoteManager(plugin);
		manager.init();

		const p = manager.runBriefingCommand('morning');
		expect(capturedFragments.length).toBeGreaterThanOrEqual(1);

		// 실행 중 재호출 시 이미 실행 중 안내 Notice 표시
		await manager.runBriefingCommand('evening');
		expect(noticeSpy).toHaveBeenCalledWith(
			expect.stringContaining('already being generated'),
			4000,
		);

		// 진행 Notice의 취소 버튼 클릭 → abort 신호 전달
		const cancelBtn = capturedFragments[0].querySelector('.lumina-notice-btn') as HTMLButtonElement | null;
		expect(cancelBtn).not.toBeNull();
		cancelBtn?.click();
		expect(cmdSignal?.aborted).toBe(true);
		await p;
		expect(getDailyState().isBriefingRunning).toBe(false);
	});

	it('undoLastBriefing은 replacedBlock이 있으면 restoreBlock을 전달하고 복원 안내 Notice를 띄운다', async () => {
		const noticeSpy = vi.spyOn(obsidian, 'Notice');
		const undoSpy = vi
			.spyOn(dailyBriefingService, 'undoDailyBriefingInsert')
			.mockResolvedValueOnce(true);
		const plugin = createMockPlugin();
		const manager = new DailyNoteManager(plugin);
		manager.init();

		patchDailyState({
			lastBriefingResult: {
				mode: 'morning',
				path: 'Daily/2026-12-26.md',
				targetDate: '2026-12-26',
				markdown: '> [!tip]- Morning Briefing (2026-12-26)\n> - New',
				insertedBlock: '> [!tip]- Morning Briefing (2026-12-26)\n> - New',
				replacedBlock: '> [!tip]- Morning Briefing (2026-12-26)\n> - Old',
				undone: false,
			},
		});

		await manager.undoLastBriefing();
		expect(undoSpy).toHaveBeenCalledWith(
			plugin.app,
			'Daily/2026-12-26.md',
			'> [!tip]- Morning Briefing (2026-12-26)\n> - New',
			{
				mode: 'morning',
				targetDate: '2026-12-26',
				restoreBlock: '> [!tip]- Morning Briefing (2026-12-26)\n> - Old',
			},
		);
		expect(getDailyState().lastBriefingResult?.undone).toBe(true);
		expect(noticeSpy).toHaveBeenCalledWith(
			expect.stringContaining('Restored the previous briefing block'),
		);
	});

	it('runBriefingCommand는 보호된 뷰 활성 상태에서 tab으로 열고 모바일에서 revealLeaf를 호출한다', async () => {
		const origIsMobile = Platform.isMobile;
		(Platform as { isMobile: boolean }).isMobile = true;
		try {
			const file = new TFile();
			file.path = 'Daily/2026-12-25.md';
			file.extension = 'md';
			const openFileSpy = vi.fn().mockResolvedValue(undefined);
			const openedLeaf = { openFile: openFileSpy } as unknown as WorkspaceLeaf;
			const revealLeafSpy = vi.fn().mockResolvedValue(undefined);
			const plugin = createMockPlugin();
			plugin.app.workspace.activeLeaf = {
				view: { getViewType: () => DAILY_HUB_VIEW_TYPE },
			} as unknown as WorkspaceLeaf;
			plugin.app.workspace.revealLeaf = revealLeafSpy;
			vi.mocked(plugin.app.workspace.getLeaf).mockReturnValue(openedLeaf);

			vi.spyOn(dailyBriefingService, 'generateDailyBriefing').mockResolvedValueOnce({
				mode: 'morning',
				targetDate: '2026-12-25',
				emptyContext: false,
				markdown: '> [!tip]- Morning\n> - Item',
				tokensUsed: 10,
				dailyNotesCount: 1,
				recentNotesCount: 0,
				openTasksCount: 1,
				usedMemory: false,
			});
			vi.spyOn(dailyBriefingService, 'applyDailyBriefingToNote').mockResolvedValueOnce({
				file,
				path: file.path,
				insertedBlock: '> [!tip]- Morning\n> - Item\n',
			});

			const manager = new DailyNoteManager(plugin);
			manager.init();
			await manager.runBriefingCommand('morning');

			expect(plugin.app.workspace.getLeaf).toHaveBeenCalledWith('tab');
			expect(openFileSpy).toHaveBeenCalledWith(file);
			expect(revealLeafSpy).toHaveBeenCalledWith(openedLeaf);
		} finally {
			(Platform as { isMobile: boolean }).isMobile = origIsMobile;
		}
	});

	it('destroy는 진행 중인 브리핑과 회고 작업을 모두 중단한다', async () => {
		let briefingSignal: AbortSignal | undefined;
		let rollupSignal: AbortSignal | undefined;

		vi.spyOn(dailyBriefingService, 'generateDailyBriefing').mockImplementation(
			async (_plugin, _mode, opts) => {
				briefingSignal = opts?.signal;
				return new Promise((_resolve, reject) => {
					opts?.signal?.addEventListener('abort', () => {
						const err = new Error('aborted');
						err.name = 'AbortError';
						reject(err);
					});
				});
			},
		);
		vi.spyOn(dailyRollupService, 'generatePeriodicRollup').mockImplementation(
			async (_plugin, params) => {
				rollupSignal = params.signal;
				return new Promise((_resolve, reject) => {
					params.signal?.addEventListener('abort', () => {
						const err = new Error('aborted');
						err.name = 'AbortError';
						reject(err);
					});
				});
			},
		);

		const plugin = createMockPlugin();
		const manager = new DailyNoteManager(plugin);
		manager.init();

		const p1 = manager.runBriefingCommand('morning');
		const p2 = manager.runRollupInHub();
		await Promise.resolve();

		manager.destroy();
		expect(briefingSignal?.aborted).toBe(true);
		expect(rollupSignal?.aborted).toBe(true);
		await Promise.all([p1, p2]);
	});

	it('허브 브리핑·랩업·회고 실행 중 스트리밍 청크를 스토어에 실시간 반영하고 완료 후 초기화한다', async () => {
		const plugin = createMockPlugin();
		const manager = new DailyNoteManager(plugin);
		manager.init();

		const briefingSeen: string[] = [];
		vi.spyOn(dailyBriefingService, 'generateDailyBriefing').mockImplementation(
			async (_plugin, mode, opts) => {
				opts?.onStreamChunk?.('브리핑 1단계');
				briefingSeen.push(getDailyState().briefingStreamingMarkdown);
				opts?.onStreamChunk?.('브리핑 1단계\n브리핑 2단계');
				briefingSeen.push(getDailyState().briefingStreamingMarkdown);
				return {
					mode,
					targetDate: '2026-12-26',
					emptyContext: false,
					markdown: '> [!tip]- Morning Briefing\n> 브리핑 1단계',
					tokensUsed: 80,
					dailyNotesCount: 1,
					recentNotesCount: 0,
					openTasksCount: 0,
					usedMemory: false,
				};
			},
		);
		vi.spyOn(dailyBriefingService, 'applyDailyBriefingToNote').mockResolvedValue({
			file: Object.assign(new TFile(), { path: '2026-12-26.md', basename: '2026-12-26' }),
			path: '2026-12-26.md',
			insertedBlock: '> [!tip]- Morning Briefing\n> 브리핑 1단계',
		});

		await manager.runBriefingInHub('morning');
		expect(briefingSeen).toEqual(['브리핑 1단계', '브리핑 1단계\n브리핑 2단계']);
		expect(getDailyState().briefingStreamingMarkdown).toBe('');

		briefingSeen.length = 0;
		await manager.runBriefingInHub('evening');
		expect(briefingSeen).toEqual(['브리핑 1단계', '브리핑 1단계\n브리핑 2단계']);
		expect(getDailyState().briefingStreamingMarkdown).toBe('');

		const rollupSeen: string[] = [];
		vi.spyOn(dailyRollupService, 'generatePeriodicRollup').mockImplementation(
			async (_plugin, params) => {
				params.onStreamChunk?.('## 성과\n- 항목 1');
				rollupSeen.push(getDailyState().rollupStreamingMarkdown);
				return {
					period: params.period,
					startDate: params.startDate,
					endDate: params.endDate,
					notesCount: 3,
					sourceBasenames: ['2026-12-24', '2026-12-25', '2026-12-26'],
					markdown: '## 성과\n- 항목 1',
					suggestedTitle: 'Weekly Review',
					usedMapReduce: false,
					tokensUsed: 150,
					memoryCandidates: [],
				};
			},
		);

		await manager.runRollupInHub();
		expect(rollupSeen).toEqual(['## 성과\n- 항목 1']);
		expect(getDailyState().rollupStreamingMarkdown).toBe('');
		expect(getDailyState().rollupMarkdown).toBe('## 성과\n- 항목 1');
	});

	it('브리핑 생성 직후 signal.aborted 상태이면 applyDailyBriefingToNote를 호출하지 않는다', async () => {
		const plugin = createMockPlugin();
		const manager = new DailyNoteManager(plugin);
		manager.init();

		const applySpy = vi.spyOn(dailyBriefingService, 'applyDailyBriefingToNote');
		vi.spyOn(dailyBriefingService, 'generateDailyBriefing').mockImplementationOnce(
			async (_plugin, mode) => {
				manager.cancelBriefingInHub();
				return {
					mode,
					targetDate: '2026-12-26',
					emptyContext: false,
					markdown: '> [!tip]- Late Briefing',
					tokensUsed: 10,
					dailyNotesCount: 1,
					recentNotesCount: 0,
					openTasksCount: 0,
					usedMemory: false,
				};
			},
		);

		await manager.runBriefingInHub('morning');
		expect(applySpy).not.toHaveBeenCalled();
		expect(getDailyState().lastBriefingResult).toBeNull();
	});

	it('saveRollupNote는 동시 중복 호출을 1회로 차단하고 완료 후 isSavingRollup을 해제한다', async () => {
		const plugin = createMockPlugin();
		const manager = new DailyNoteManager(plugin);
		manager.init();
		const file = new TFile();
		file.path = 'Reviews/Weekly.md';

		const deferred: { resolve: (() => void) | null } = { resolve: null };
		const saveSpy = vi
			.spyOn(dailyRollupService, 'saveRollupNoteToVault')
			.mockImplementationOnce(
				async () =>
					new Promise((resolve) => {
						deferred.resolve = () => resolve({ file, path: file.path });
					}),
			);

		patchDailyState({
			rollupTitle: 'Weekly',
			rollupMarkdown: '## Summary',
		});

		const p1 = manager.saveRollupNote();
		expect(getDailyState().isSavingRollup).toBe(true);
		const p2 = manager.saveRollupNote();
		expect(saveSpy).toHaveBeenCalledTimes(1);

		deferred.resolve?.();
		const [r1, r2] = await Promise.all([p1, p2]);
		expect(r1).toBe(file);
		expect(r2).toBeNull();
		expect(getDailyState().isSavingRollup).toBe(false);
	});

	it('handleProDowngrade는 Pro 전용 회고를 중단하고 무료 주간 7일 범위로 초기화하며, 재생성 취소 시 기존 savedRollupPath를 보존한다', async () => {
		const plugin = createMockPlugin();
		const manager = new DailyNoteManager(plugin);
		manager.init();

		let capturedSignal: AbortSignal | undefined;
		vi.spyOn(dailyRollupService, 'generatePeriodicRollup').mockImplementationOnce(
			async (_plugin, params) => {
				capturedSignal = params.signal;
				return new Promise((_resolve, reject) => {
					params.signal?.addEventListener('abort', () => {
						const err = new Error('aborted');
						err.name = 'AbortError';
						reject(err);
					});
				});
			},
		);

		patchDailyState({
			rollupPeriod: 'monthly',
			startDate: '2026-11-27',
			endDate: '2026-12-26',
			rollupMarkdown: '## Existing',
			savedRollupPath: 'Reviews/Existing.md',
			savedRollupSnapshot: { title: 'Existing', markdown: '## Existing' },
		});

		const runPromise = manager.runRollupInHub();
		await Promise.resolve();

		manager.handleProDowngrade();
		expect(capturedSignal?.aborted).toBe(true);
		await runPromise;

		expect(getDailyState().rollupPeriod).toBe('weekly');
		expect(getDailyState().savedRollupPath).toBe('Reviews/Existing.md');
	});

	it('memory 단계에서 취소되면 onDraftReady로 커밋된 롤업 초안을 보존하고 건너뜀 안내 Notice를 표시한다', async () => {
		const noticeSpy = vi.spyOn(obsidian, 'Notice');
		const plugin = createMockPlugin();
		const manager = new DailyNoteManager(plugin);
		manager.init();

		vi.spyOn(dailyRollupService, 'generatePeriodicRollup').mockImplementationOnce(
			async (_plugin, params) => {
				params.onDraftReady?.({
					period: params.period,
					startDate: params.startDate,
					endDate: params.endDate,
					notesCount: 3,
					sourceBasenames: ['2026-12-24', '2026-12-25', '2026-12-26'],
					markdown: '## 완성된 롤업 초안',
					suggestedTitle: 'Weekly Review',
					usedMapReduce: true,
				});
				params.onProgress?.({ stage: 'memory', current: 1, total: 1 });
				manager.cancelRollupInHub();
				const err = new Error('Operation aborted');
				err.name = 'AbortError';
				throw err;
			},
		);

		await manager.runRollupInHub();

		expect(getDailyState().rollupMarkdown).toBe('## 완성된 롤업 초안');
		expect(getDailyState().rollupTitle).toBe('Weekly Review');
		expect(getDailyState().rollupUsedMapReduce).toBe(true);
		expect(getDailyState().isRollupRunning).toBe(false);
		expect(noticeSpy).toHaveBeenCalledWith(
			expect.stringContaining('Skipped AI Memory suggestions'),
			5000,
		);
	});

	it('runBriefingInHub 재실행이 취소되거나 실패해도 직전 브리핑 결과와 Undo 상태를 보존한다', async () => {
		const errSpy = vi.spyOn(debugLogger, 'logError').mockImplementation(() => {});
		const plugin = createMockPlugin();
		const manager = new DailyNoteManager(plugin);
		manager.init();

		const previous = {
			mode: 'morning' as const,
			path: 'Daily/2026-12-26.md',
			targetDate: '2026-12-26',
			markdown: '> [!tip]- Morning Briefing (2026-12-26)\n> - Previous',
			insertedBlock: '> [!tip]- Morning Briefing (2026-12-26)\n> - Previous\n',
			undone: false,
		};
		patchDailyState({ lastBriefingResult: previous });

		vi.spyOn(dailyBriefingService, 'generateDailyBriefing')
			.mockImplementationOnce(async () => {
				const err = new Error('aborted');
				err.name = 'AbortError';
				throw err;
			})
			.mockRejectedValueOnce(new Error('rate limited'));

		await manager.runBriefingInHub('morning');
		expect(getDailyState().lastBriefingResult).toEqual(previous);

		await manager.runBriefingInHub('evening');
		expect(errSpy).toHaveBeenCalledTimes(1);
		expect(getDailyState().lastBriefingResult).toEqual(previous);
		expect(getDailyState().briefingError).toBe('rate limited');
	});

	it('cancelActiveRunIfNoOtherViews는 마지막 허브 탭 닫기로 실제 허브 작업을 중단할 때만 Notice를 띄운다', async () => {
		const noticeSpy = vi.spyOn(obsidian, 'Notice');
		const leafA = { id: 'a' } as unknown as WorkspaceLeaf;
		const plugin = createMockPlugin([leafA]);
		const manager = new DailyNoteManager(plugin);
		manager.init();

		vi.spyOn(dailyRollupService, 'generatePeriodicRollup').mockImplementationOnce(
			async (_plugin, params) =>
				new Promise((_resolve, reject) => {
					params.signal?.addEventListener('abort', () => {
						const err = new Error('aborted');
						err.name = 'AbortError';
						reject(err);
					});
				}),
		);

		const runPromise = manager.runRollupInHub();
		await Promise.resolve();
		manager.cancelActiveRunIfNoOtherViews(leafA);
		await runPromise;

		expect(noticeSpy).toHaveBeenCalledWith(
			expect.stringContaining('Daily Note AI generation was cancelled'),
			5000,
		);

		// destroy 이후에는 Notice를 띄우지 않음
		noticeSpy.mockClear();
		manager.destroy();
		manager.cancelActiveRunIfNoOtherViews(leafA);
		expect(noticeSpy).not.toHaveBeenCalled();
	});

	it('saveRollupNote는 기존 savedRollupPath를 updateExistingPath로 전달하고 savedRollupSnapshot.folder를 기록한다', async () => {
		const plugin = createMockPlugin();
		const manager = new DailyNoteManager(plugin);
		manager.init();
		const file = new TFile();
		file.path = 'Reviews/Weekly.md';

		const saveSpy = vi
			.spyOn(dailyRollupService, 'saveRollupNoteToVault')
			.mockResolvedValueOnce({ file, path: file.path, updated: true });

		patchDailyState({
			rollupTitle: 'Weekly',
			rollupMarkdown: '## Updated',
			savedRollupPath: 'Reviews/Weekly.md',
		});

		await manager.saveRollupNote();
		expect(saveSpy).toHaveBeenCalledWith(
			plugin.app,
			plugin,
			expect.objectContaining({ updateExistingPath: 'Reviews/Weekly.md' }),
		);
		expect(getDailyState().savedRollupSnapshot).toEqual({
			folder: 'Reviews',
			title: 'Weekly',
			markdown: '## Updated',
		});

		// 충돌 회피(_2.md)로 저장된 뒤 재저장 시 previousDesiredPath도 함께 전달
		const suffixed = new TFile();
		suffixed.path = 'Reviews/Weekly_2.md';
		saveSpy.mockResolvedValueOnce({ file: suffixed, path: suffixed.path, updated: true });
		patchDailyState({
			rollupTitle: 'Weekly',
			rollupMarkdown: '## Updated v2',
			savedRollupPath: 'Reviews/Weekly_2.md',
			savedRollupSnapshot: { folder: 'Reviews', title: 'Weekly', markdown: '## v1' },
		});
		await manager.saveRollupNote();
		expect(saveSpy).toHaveBeenLastCalledWith(
			plugin.app,
			plugin,
			expect.objectContaining({
				updateExistingPath: 'Reviews/Weekly_2.md',
				previousDesiredPath: 'Reviews/Weekly.md',
			}),
		);
	});

	it('회고 생성 중에는 saveRollupNote와 saveRollupMemoryCandidates를 차단하고, 완료 후 기간 선택기를 바꿔도 초안 생성 시점 기간으로 저장한다', async () => {
		const plugin = createMockPlugin();
		const manager = new DailyNoteManager(plugin);
		manager.init();
		const file = new TFile();
		file.path = 'Reviews/Weekly.md';

		const saveRollupSpy = vi
			.spyOn(dailyRollupService, 'saveRollupNoteToVault')
			.mockResolvedValue({ file, path: file.path });
		const saveMemSpy = vi
			.spyOn(dailyRollupService, 'saveSelectedMemoryCandidates')
			.mockResolvedValue({ saved: 1, deduplicated: 0 });

		// 1) isRollupRunning === true 동안 회고 노트 및 메모리 후보 저장 차단
		patchDailyState({
			isRollupRunning: true,
			rollupTitle: 'Old Draft',
			rollupMarkdown: '## Old',
			memoryCandidates: [{ id: 'm1', scope: 'global', content: 'Goal', reason: 'r1' }],
			selectedCandidateIds: ['m1'],
		});
		expect(await manager.saveRollupNote()).toBeNull();
		await manager.saveRollupMemoryCandidates();
		expect(saveRollupSpy).not.toHaveBeenCalled();
		expect(saveMemSpy).not.toHaveBeenCalled();

		// 2) 주간(weekly) 초안 생성 완료 후 스토어 선택기를 monthly로 바꿔도 초안 생성 시점(weekly)으로 저장
		patchDailyState({
			isRollupRunning: false,
			rollupPeriod: 'weekly',
			startDate: '2026-12-20',
			endDate: '2026-12-26',
		});
		vi.spyOn(dailyRollupService, 'generatePeriodicRollup').mockResolvedValueOnce({
			period: 'weekly',
			startDate: '2026-12-20',
			endDate: '2026-12-26',
			notesCount: 2,
			sourceBasenames: ['2026-12-25', '2026-12-26'],
			markdown: '## Weekly Body',
			suggestedTitle: '',
			usedMapReduce: false,
			tokensUsed: 100,
			memoryCandidates: [],
		});

		await manager.runRollupInHub();
		expect(getDailyState().rollupDraftPeriod).toBe('weekly');
		expect(getDailyState().rollupDraftStartDate).toBe('2026-12-20');
		expect(getDailyState().rollupDraftEndDate).toBe('2026-12-26');

		// 사용자가 저장 전에 기간 프리셋과 날짜를 월간으로 변경
		patchDailyState({
			rollupPeriod: 'monthly',
			startDate: '2026-11-27',
			endDate: '2026-12-26',
			rollupTitle: '',
		});
		await manager.saveRollupNote();
		expect(saveRollupSpy).toHaveBeenCalledWith(
			plugin.app,
			plugin,
			expect.objectContaining({
				period: 'weekly',
				title: 'Review 2026-12-20 ~ 2026-12-26',
				markdown: '## Weekly Body',
			}),
		);
	});
});

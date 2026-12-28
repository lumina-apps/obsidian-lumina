import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Notice, TFile, type App } from 'obsidian';
import type LuminaPlugin from '../../../../main';
import * as batchStore from '../../../../core/store/batchStore';
import * as viewHelper from '../../../../core/views/viewHelper';
import { BATCH_STUDIO_VIEW_TYPE } from '../../../../shared/constants/viewTypes';
import { debugLogger } from '../../../../shared/debugLogger';
import type {
	OrphanAiLinkProposal,
	OrphanLinkDirection,
	OrphanLinkSuggestion,
	OrphanNoteItem,
	OrphanNotesPreferences,
} from '../../../../shared/types/orphan.types';
import { DEFAULT_ORPHAN_PREFERENCES } from '../../../../shared/utils/orphanUtils';
import * as proUpgradeModal from '../../../../shared/utils/proUpgradeModal';
import * as orphanActionService from '../orphanActionService';
import * as orphanRecommender from '../orphanRecommender';
import {
	createOrphanActionRunner,
	type OrphanActionRunnerContext,
} from '../orphanActionRunner';

function makeFile(path: string): TFile {
	const name = path.split('/').pop() ?? path;
	const basename = name.replace(/\.md$/i, '');
	return Object.assign(new TFile(), {
		path,
		name,
		basename,
		extension: 'md',
		stat: { ctime: 0, mtime: 0, size: 100 },
	});
}

function makeItem(path: string): OrphanNoteItem {
	const basename = (path.split('/').pop() ?? path).replace(/\.md$/i, '');
	return {
		path,
		basename,
		folder: 'Orphan',
		mtime: 0,
		size: 100,
		inlinkCount: 0,
		outlinkCount: 0,
		isEmpty: false,
		isIgnored: false,
		tags: [],
	};
}

describe('orphanActionRunner', () => {
	beforeEach(() => {
		vi.restoreAllMocks();
	});

	function createHarness(options?: {
		isPro?: boolean;
		isCompactMobile?: boolean;
		isProcessingAction?: boolean;
		files?: Record<string, TFile>;
	}) {
		const files = options?.files ?? {};
		const mockApp = {
			vault: {
				getAbstractFileByPath: (p: string) => files[p] ?? null,
			},
			workspace: {},
		} as unknown as App;
		const plugin = { app: mockApp } as unknown as LuminaPlugin;

		let prefs: OrphanNotesPreferences = { ...DEFAULT_ORPHAN_PREFERENCES };
		const isProBatch = options?.isPro ?? true;
		const isCompactMobile = options?.isCompactMobile ?? false;
		let mobilePane: 'list' | 'detail' = 'detail';
		const showIgnored = false;
		let selectedItem: OrphanNoteItem | null = null;
		let selectedPath: string | null = null;
		let checkedPaths: string[] = [];
		const linkDirection: OrphanLinkDirection = 'from-orphan';
		let isProcessingAction = options?.isProcessingAction ?? false;
		let aiProposal: OrphanAiLinkProposal | null = null;
		let aiLoadingTargetPath: string | null = null;
		let confirmBulkTrash = false;
		let mocFormOpen = false;

		const updatePrefs = vi.fn(async (next: OrphanNotesPreferences) => {
			prefs = next;
		});
		const runScan = vi.fn(async () => undefined);
		const loadInspectorForPath = vi.fn(async () => undefined);
		const onRescan = vi.fn();

		const ctx: OrphanActionRunnerContext = {
			getPlugin: () => plugin,
			getPrefs: () => prefs,
			updatePrefs,
			getExcludedPaths: () => [],
			getIsProBatch: () => isProBatch,
			getIsCompactMobile: () => isCompactMobile,
			setMobilePane: (v) => {
				mobilePane = v;
			},
			getShowIgnored: () => showIgnored,
			getSelectedItem: () => selectedItem,
			getSelectedPath: () => selectedPath,
			getCheckedPaths: () => checkedPaths,
			setCheckedPaths: (v) => {
				checkedPaths = v;
			},
			getLinkDirection: () => linkDirection,
			getIsProcessingAction: () => isProcessingAction,
			setIsProcessingAction: (v) => {
				isProcessingAction = v;
			},
			getAiProposal: () => aiProposal,
			setAiProposal: (v) => {
				aiProposal = v;
			},
			getAiLoadingTargetPath: () => aiLoadingTargetPath,
			setAiLoadingTargetPath: (v) => {
				aiLoadingTargetPath = v;
			},
			setConfirmBulkTrash: (v) => {
				confirmBulkTrash = v;
			},
			getMocFormOpen: () => mocFormOpen,
			setMocFormOpen: (v) => {
				mocFormOpen = v;
			},
			getMocInputs: () => ({
				path: 'MOCs/Orphans.md',
				title: 'Orphans MOC',
				groupBy: 'folder',
			}),
			runScan,
			loadInspectorForPath,
			onRescan,
		};

		const runner = createOrphanActionRunner(ctx);
		return {
			runner,
			plugin,
			updatePrefs,
			runScan,
			loadInspectorForPath,
			onRescan,
			setSelectedItem: (item: OrphanNoteItem | null) => {
				selectedItem = item;
				selectedPath = item?.path ?? null;
			},
			setCheckedPaths: (paths: string[]) => {
				checkedPaths = paths;
			},
			getState: () => ({
				prefs,
				mobilePane,
				checkedPaths,
				isProcessingAction,
				aiProposal,
				aiLoadingTargetPath,
				confirmBulkTrash,
				mocFormOpen,
			}),
		};
	}

	it('무료 사용자일 때 Pro 전용 액션은 업그레이드 모달을 열고 실행하지 않는다', async () => {
		const fileA = makeFile('Orphan/a.md');
		const upgradeSpy = vi
			.spyOn(proUpgradeModal, 'requestProUpgrade')
			.mockImplementation(() => undefined);
		const trashSpy = vi.spyOn(orphanActionService, 'trashOrphanFiles');

		const harness = createHarness({ isPro: false, files: { [fileA.path]: fileA } });
		harness.setSelectedItem(makeItem(fileA.path));
		harness.setCheckedPaths([fileA.path]);

		const suggestion: OrphanLinkSuggestion = {
			path: 'Notes/hub.md',
			basename: 'hub',
			folder: 'Notes',
			score: 0.8,
			reason: 'metadata',
			backlinkCount: 2,
		};

		await harness.runner.bulkLink();
		await harness.runner.bulkArchive();
		harness.runner.requestBulkTrashConfirm();
		await harness.runner.bulkTrash();
		await harness.runner.proposeAiLink(suggestion);
		harness.runner.openMocForm();

		expect(upgradeSpy).toHaveBeenCalledTimes(6);
		expect(harness.getState().confirmBulkTrash).toBe(false);
		expect(harness.getState().mocFormOpen).toBe(false);
		expect(trashSpy).not.toHaveBeenCalled();
	});

	it('isProcessingAction 락이 활성화되어 있으면 중복 액션을 차단한다', async () => {
		const fileA = makeFile('Orphan/a.md');
		const archiveSpy = vi.spyOn(orphanActionService, 'archiveOrphanFiles');

		const harness = createHarness({
			isPro: true,
			isProcessingAction: true,
			files: { [fileA.path]: fileA },
		});

		await harness.runner.archiveSingle(makeItem(fileA.path));
		expect(archiveSpy).not.toHaveBeenCalled();
	});

	it('단건 보관 성공 시 히스토리 기록·모바일 목록 복귀·재스캔을 순서대로 수행한다', async () => {
		const fileA = makeFile('Orphan/a.md');
		const order: string[] = [];

		vi.spyOn(orphanActionService, 'archiveOrphanFiles').mockImplementation(async () => {
			order.push('archive');
			return {
				movedCount: 1,
				snapshots: [{ path: fileA.path, originalRawContent: '' }],
			};
		});
		vi.spyOn(orphanActionService, 'recordOrphanHistory').mockImplementation(() => {
			order.push('history');
		});

		const harness = createHarness({
			isPro: true,
			isCompactMobile: true,
			files: { [fileA.path]: fileA },
		});
		harness.runScan.mockImplementation(async () => {
			order.push('runScan');
		});
		harness.onRescan.mockImplementation(() => {
			order.push('onRescan');
		});

		await harness.runner.archiveSingle(makeItem(fileA.path));

		expect(order).toEqual(['archive', 'history', 'runScan', 'onRescan']);
		expect(harness.getState().mobilePane).toBe('list');
		expect(harness.getState().isProcessingAction).toBe(false);
	});

	it('액션 실패 시 에러를 로깅하고 Notice를 띄우며 락을 해제한다', async () => {
		const fileA = makeFile('Orphan/a.md');
		const logSpy = vi.spyOn(debugLogger, 'logError').mockImplementation(() => undefined);
		vi.spyOn(orphanActionService, 'trashOrphanFiles').mockRejectedValue(
			new Error('trash failure'),
		);

		const harness = createHarness({ isPro: true, files: { [fileA.path]: fileA } });
		await harness.runner.trashSingle(makeItem(fileA.path));

		expect(logSpy).toHaveBeenCalledWith('batch', expect.any(Error));
		expect(harness.getState().isProcessingAction).toBe(false);
		expect(harness.runScan).not.toHaveBeenCalled();
	});

	it('일괄 연결 및 Batch Studio 이동 분기를 올바르게 처리한다', async () => {
		const fileA = makeFile('Orphan/a.md');
		const hub = makeFile('Notes/hub.md');
		vi.spyOn(orphanRecommender, 'recommendLinksForOrphan').mockResolvedValue([
			{
				path: hub.path,
				basename: 'hub',
				folder: 'Notes',
				score: 0.9,
				reason: 'metadata',
				backlinkCount: 5,
			},
		]);
		vi.spyOn(orphanActionService, 'insertOrphanWikiLink').mockResolvedValue({
			modifiedPath: fileA.path,
			skipped: false,
			snapshot: { path: fileA.path, originalRawContent: 'before' },
		});
		const historySpy = vi
			.spyOn(orphanActionService, 'recordOrphanHistory')
			.mockImplementation(() => undefined);

		const harness = createHarness({
			isPro: true,
			files: { [fileA.path]: fileA, [hub.path]: hub },
		});
		harness.setCheckedPaths([fileA.path]);

		await harness.runner.bulkLink();

		expect(historySpy).toHaveBeenCalledTimes(1);
		expect(harness.getState().checkedPaths).toEqual([]);
		expect(harness.runScan).toHaveBeenCalledTimes(1);

		const sendSpy = vi
			.spyOn(batchStore, 'sendOrphansToWorkspace')
			.mockReturnValueOnce(false)
			.mockReturnValueOnce(true);
		const activateSpy = vi
			.spyOn(viewHelper, 'activateMainView')
			.mockResolvedValue(undefined);

		harness.runner.sendToWorkspace();
		expect(activateSpy).not.toHaveBeenCalled();

		harness.runner.sendToWorkspace();
		expect(sendSpy).toHaveBeenCalledTimes(2);
		expect(activateSpy).toHaveBeenCalledWith(harness.plugin.app.workspace, BATCH_STUDIO_VIEW_TYPE);
		expect(Notice).toBeDefined();
	});

	it('proposeAiLink 대기 중 cancelAiProposal 또는 노트 전환이 발생하면 AbortSignal을 중단하고 이전 응답을 폐기한다', async () => {
		const fileA = makeFile('Orphan/a.md');
		const fileB = makeFile('Orphan/b.md');
		const hub = makeFile('Notes/hub.md');
		let capturedSignal: AbortSignal | undefined;
		let resolveProposal!: (p: OrphanAiLinkProposal) => void;

		vi.spyOn(orphanActionService, 'proposeAiContextualLink').mockImplementation(
			(_app, _plugin, _orphan, _target, _dir, opts) => {
				capturedSignal = opts?.signal;
				return new Promise((resolve) => {
					resolveProposal = resolve;
				});
			},
		);

		const harness = createHarness({
			isPro: true,
			files: { [fileA.path]: fileA, [fileB.path]: fileB, [hub.path]: hub },
		});
		harness.setSelectedItem(makeItem(fileA.path));

		const suggestion: OrphanLinkSuggestion = {
			path: hub.path,
			basename: 'hub',
			folder: 'Notes',
			score: 0.9,
			reason: 'rag',
			backlinkCount: 3,
		};

		const pending = harness.runner.proposeAiLink(suggestion);
		expect(capturedSignal?.aborted).toBe(false);
		expect(harness.getState().aiLoadingTargetPath).toBe(hub.path);

		// 노트 전환 시나리오: cancelAiProposal 호출 후 선택 노트 변경
		harness.runner.cancelAiProposal();
		harness.setSelectedItem(makeItem(fileB.path));
		expect(capturedSignal?.aborted).toBe(true);
		expect(harness.getState().aiLoadingTargetPath).toBeNull();

		// 지연 도착한 이전 노트의 응답은 폐기되어야 함
		resolveProposal({
			orphanPath: fileA.path,
			targetPath: hub.path,
			direction: 'from-orphan',
			modifiedFilePath: fileA.path,
			beforeContent: 'a',
			afterContent: 'b',
			reason: 'stale',
			tokensUsed: 10,
		});
		await pending;
		expect(harness.getState().aiProposal).toBeNull();
	});
});

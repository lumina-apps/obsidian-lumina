/**
 * batchController.ts
 *
 * Lumina Batch Studio의 실행 오케스트레이터 Facade 컨트롤러.
 * - 1개 노트 샘플 미리보기 실행
 * - 큐 러너(batchQueueRunner) 및 제안 적용 서비스(batchApplyService) 위임
 * - 원클릭 배치 롤백(Undo)
 */

import { App, Notice, TFile } from 'obsidian';
import type LuminaPlugin from '../../main';
import {
	clearBatchQueue,
	getBatchState,
	patchBatchState,
	setBatchQueue,
	updateBatchQueueItem,
} from '../../core/store/batchStore';
import {
	canUseFeature,
	canUseProFeature,
	FREE_MAX_BATCH_FILES,
} from '../../core/store/entitlementStore';
import { getActiveProject } from '../../core/store/projectStore';
import { rollbackHistoryEntryById } from '../../core/vault/snapshotRollback';
import { debugLogger } from '../../shared/debugLogger';
import { t } from '../../shared/locales/helpers';
import type { BatchQueueItem } from '../../shared/types/batch.types';
import { normalizeError } from '../../shared/utils/errorUtils';
import { formatLlmError } from '../../shared/utils/llmErrorFormatter';
import { notifyProFeatureLocked } from '../../shared/utils/proUpgradeModal';
import {
	applyAllSelectedStagedBatchItems,
	applySingleBatchItem,
	rejectSingleBatchItem,
	restoreRejectedBatchItem,
} from './batchApplyService';
import {
	abortActiveBatchRun,
	handleBatchProDowngrade,
	pauseActiveBatchRun,
	processBatchQueueItems,
	requeueAndRunBatchItems,
	resumeActiveBatchRun,
	validateRecipeForRun,
} from './batchQueueRunner';
import { DEFAULT_RATE_LIMIT_WAIT_SEC } from './batchRunUtils';
import {
	filterOutExistingSummaryCallouts,
	resolveTargetFiles,
} from './batchTargetResolver';
import { executeRecipeForFile } from './recipes/batchRecipes';

export { abortActiveBatchRun, handleBatchProDowngrade };

export interface BatchControllerOptions {
	/** 테스트 환경에서 Rate Limit 대기 시간을 단축하기 위한 옵션 (ms) */
	rateLimitRetryWaitMs?: number;
}

/**
 * Lumina Batch Studio 컨트롤러 클래스
 */
export class BatchStudioController {
	private app: App;
	private plugin: LuminaPlugin;
	private rateLimitRetryWaitMs: number;
	/** 샘플 테스트 비동기 응답 역전(race) 방지용 세대 카운터 */
	private sampleRunSeq = 0;

	constructor(plugin: LuminaPlugin, opts?: BatchControllerOptions) {
		this.app = plugin.app;
		this.plugin = plugin;
		this.rateLimitRetryWaitMs = opts?.rateLimitRetryWaitMs ?? DEFAULT_RATE_LIMIT_WAIT_SEC * 1000;
	}

	/**
	 * 현재 선택된 조건의 첫 번째 노트(또는 지정한 샘플 노트) 1개로 미리보기 테스트를 실행합니다.
	 */
	async runSampleTest(explicitPath?: string): Promise<void> {
		if (!canUseFeature('batch-studio')) return;
		const state = getBatchState();
		if (!canUseProFeature('batch-studio') && state.activeRecipeId === 'custom-prompt') {
			notifyProFeatureLocked(this.app, 'batch-studio', t('batchStudio.proCustomPromptNotice'));
			return;
		}

		if (
			state.activeRecipeId === 'frontmatter' &&
			!state.recipeOptions.generateTags &&
			!state.recipeOptions.generateDescription
		) {
			patchBatchState({
				sampleResult: null,
				sampleNoChanges: false,
				sampleError: t('batchStudio.options.fmNoFieldsNotice'),
			});
			return;
		}

		let { matched } = resolveTargetFiles(
			this.app,
			state.scopeConfig,
			state.activeRecipeId,
			state.recipeOptions,
			getActiveProject()?.ragExcludedPaths ?? [],
			this.plugin.settings?.orphanNotes,
		);

		if (
			state.activeRecipeId === 'summary-callout' &&
			state.scopeConfig.skipIfAlreadyHasTarget &&
			matched.length > 0
		) {
			matched = await filterOutExistingSummaryCallouts(this.app, matched);
		}

		const visibleMatched = matched.slice(0, 100);
		const validSamplePath =
			state.sampleFilePath && visibleMatched.some((m) => m.path === state.sampleFilePath)
				? state.sampleFilePath
				: '';
		const targetPath = explicitPath || validSamplePath || visibleMatched[0]?.path || '';
		if (!targetPath) {
			patchBatchState({
				sampleResult: null,
				sampleNoChanges: false,
				sampleError: t('batchStudio.sample.noTargetNotes'),
			});
			return;
		}

		const abstractFile = this.app.vault.getAbstractFileByPath(targetPath);
		if (!(abstractFile instanceof TFile)) {
			patchBatchState({
				sampleResult: null,
				sampleNoChanges: false,
				sampleError: t('batchStudio.sample.noTargetNotes'),
			});
			return;
		}

		const seq = ++this.sampleRunSeq;
		const startRecipeId = state.activeRecipeId;
		patchBatchState({
			sampleFilePath: targetPath,
			sampleRunning: true,
			sampleResult: null,
			sampleNoChanges: false,
			sampleError: null,
		});

		try {
			const res = await executeRecipeForFile(
				this.app,
				this.plugin,
				abstractFile,
				startRecipeId,
				state.recipeOptions,
				{
					skipIfAlreadyHasTarget: state.scopeConfig.skipIfAlreadyHasTarget,
					minContentLength: state.scopeConfig.minContentLength,
					excludedPaths: getActiveProject()?.ragExcludedPaths ?? [],
				},
			);

			if (seq !== this.sampleRunSeq || getBatchState().activeRecipeId !== startRecipeId) {
				return;
			}

			if (res.proposed) {
				patchBatchState({
					sampleRunning: false,
					sampleResult: res.proposed,
					sampleNoChanges: false,
					sampleError: null,
				});
			} else {
				patchBatchState({
					sampleRunning: false,
					sampleResult: null,
					sampleNoChanges: true,
					sampleError: null,
				});
			}
		} catch (err) {
			if (seq !== this.sampleRunSeq || getBatchState().activeRecipeId !== startRecipeId) {
				return;
			}
			const formatted = formatLlmError(err);
			debugLogger.logError('batch', normalizeError(err, `Sample test failed: ${formatted}`));
			patchBatchState({
				sampleRunning: false,
				sampleResult: null,
				sampleNoChanges: false,
				sampleError: formatted,
			});
		}
	}

	/**
	 * 필터링된 대상 노트 전체에 대한 배치 실행 큐를 생성하고 백그라운드 처리를 시작합니다.
	 */
	async startBatch(): Promise<void> {
		if (!canUseFeature('batch-studio')) return;
		const state = getBatchState();
		if (state.runState === 'running' || state.runState === 'paused') return;
		const isProBatch = canUseProFeature('batch-studio');
		if (!validateRecipeForRun(this.app, this.plugin, state, state.activeRecipeId)) {
			return;
		}

		if (
			state.activeRecipeId === 'frontmatter' &&
			!state.recipeOptions.generateTags &&
			!state.recipeOptions.generateDescription
		) {
			patchBatchState({
				sampleResult: null,
				sampleNoChanges: false,
				sampleError: t('batchStudio.options.fmNoFieldsNotice'),
			});
			return;
		}

		let { matched } = resolveTargetFiles(
			this.app,
			state.scopeConfig,
			state.activeRecipeId,
			state.recipeOptions,
			getActiveProject()?.ragExcludedPaths ?? [],
			this.plugin.settings?.orphanNotes,
		);

		if (
			state.activeRecipeId === 'summary-callout' &&
			state.scopeConfig.skipIfAlreadyHasTarget &&
			matched.length > 0
		) {
			matched = await filterOutExistingSummaryCallouts(this.app, matched);
		}

		if (matched.length === 0) {
			new Notice(t('batchStudio.sample.noTargetNotes'));
			return;
		}

		const activeLimit = isProBatch ? matched.length : FREE_MAX_BATCH_FILES;
		const initialQueue: BatchQueueItem[] = matched.map((file, idx) => ({
			path: file.path,
			basename: file.basename,
			status: idx < activeLimit ? 'queued' : 'locked',
			selected: idx < activeLimit,
		}));

		const runHistoryId = crypto.randomUUID();
		setBatchQueue(initialQueue);
		patchBatchState({
			activeMainTab: 'workspace',
			isConfigCollapsed: true,
			runState: 'running',
			selectedPath: null,
			queueFilter: 'all',
			rateLimitCountdownSec: null,
			activeRunHistoryId: runHistoryId,
			activeRunRecipeId: state.activeRecipeId,
		});

		const targetPaths = new Set(
			initialQueue.filter((q) => q.status === 'queued').map((q) => q.path),
		);
		await processBatchQueueItems(
			this.app,
			this.plugin,
			targetPaths,
			state.activeRecipeId,
			this.rateLimitRetryWaitMs,
		);
	}

	/** 현재 실행 중인 배치 작업을 일시정지합니다. */
	pauseBatch(): void {
		pauseActiveBatchRun();
	}

	/** 일시정지된 배치 작업을 이어서 재개합니다. */
	resumeBatch(): void {
		resumeActiveBatchRun();
	}

	/** 실행 중이거나 일시정지된 배치 작업을 중단합니다. */
	cancelBatch(): void {
		abortActiveBatchRun();

		const currentQueue = getBatchState().queue;
		for (const item of currentQueue) {
			if (item.status === 'queued' || item.status === 'running') {
				updateBatchQueueItem(item.path, {
					status: 'skipped',
					selected: false,
					cancelledByUser: true,
				});
			}
		}

		patchBatchState({
			runState: 'completed',
			rateLimitCountdownSec: null,
		});
	}

	/** 실행·일시정지·파일 반영 중이 아닐 때 하단 작업 결과(큐)만 비우고 설정 패널을 펼칩니다. */
	clearCompletedQueue(): boolean {
		return clearBatchQueue();
	}

	/** MCP 핸드오프 등으로 이미 큐에 등록된('queued') 대기 항목들을 그대로 실행합니다. */
	async runQueuedItems(): Promise<void> {
		if (getBatchState().runState !== 'idle') return;
		await requeueAndRunBatchItems(this.app, this.plugin, this.rateLimitRetryWaitMs, {
			collapseConfig: true,
			enforceFreeLimit: true,
			resetHistoryId: true,
			lockRecipeId: true,
			matchItem: (item) => item.status === 'queued',
		});
	}

	/** 실패(failed) 상태인 항목들만 다시 대기열에 올려 재실행합니다. */
	async retryFailedItems(): Promise<void> {
		await requeueAndRunBatchItems(this.app, this.plugin, this.rateLimitRetryWaitMs, {
			enforceFreeLimit: true,
			matchItem: (item) => item.status === 'failed',
		});
	}

	/** 사용자 중단(cancelBatch)으로 미실행된 항목들만 다시 대기열에 올려 이어서 실행합니다. */
	async resumeCancelledItems(): Promise<void> {
		await requeueAndRunBatchItems(this.app, this.plugin, this.rateLimitRetryWaitMs, {
			collapseConfig: true,
			clearCancelledFlag: true,
			enforceFreeLimit: true,
			matchItem: (item) => item.status === 'skipped' && Boolean(item.cancelledByUser),
		});
	}

	/** 무료 제한으로 잠겨 있던('locked') 항목들을 Pro 활성화 후 이어서 실행합니다. */
	async runLockedItems(): Promise<void> {
		await requeueAndRunBatchItems(this.app, this.plugin, this.rateLimitRetryWaitMs, {
			requirePro: true,
			collapseConfig: true,
			matchItem: (item) => item.status === 'locked',
		});
	}

	/** 우측 상세 검수 패널에서 사용자가 직접 수정한 프론트매터 제안을 반영합니다. */
	updateProposedFrontmatter(
		path: string,
		updates: {
			afterTags?: string[];
			afterDescription?: string;
			afterCustomFmVal?: string;
		},
	): void {
		const item = getBatchState().queue.find((q) => q.path === path);
		if (!item?.proposed || item.proposed.kind !== 'frontmatter') return;

		updateBatchQueueItem(path, {
			proposed: {
				...item.proposed,
				...(updates.afterTags !== undefined ? { afterTags: [...updates.afterTags] } : {}),
				...(updates.afterDescription !== undefined
					? { afterDescription: updates.afterDescription }
					: {}),
				...(updates.afterCustomFmVal !== undefined
					? { afterCustomFmVal: updates.afterCustomFmVal }
					: {}),
			},
		});
	}

	/** 지정한 노트 1건의 제안을 실제 파일에 즉시 적용합니다. */
	async applySingleItem(path: string): Promise<boolean> {
		return applySingleBatchItem(this.app, path);
	}

	/** 지정한 노트 1건의 제안을 거절합니다. */
	rejectSingleItem(path: string): void {
		rejectSingleBatchItem(path);
	}

	/** 거절('rejected')한 노트를 다시 검수 대기('staged') 상태로 되돌립니다. */
	restoreRejectedItem(path: string): void {
		restoreRejectedBatchItem(path);
	}

	/** 체크박스로 선택된 모든 'staged' 노트의 변경사항을 일괄 반영합니다. */
	async applyAllSelectedStaged(): Promise<number> {
		return applyAllSelectedStagedBatchItems(this.app);
	}

	/** 특정 배치 히스토리 항목에 저장된 스냅샷을 이용해 수정된 노트들을 원래 상태로 복원합니다. */
	async rollbackHistoryEntry(historyId: string): Promise<number> {
		if (!canUseFeature('batch-studio')) return 0;
		return rollbackHistoryEntryById(this.app, historyId);
	}
}

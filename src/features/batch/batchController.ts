/**
 * batchController.ts
 *
 * Lumina Batch Studio의 실행 오케스트레이터 컨트롤러.
 * - 1개 노트 샘플 미리보기 실행
 * - 백그라운드 배치 큐 순차 실행 (일시정지/재개/중단/429 자동 대기/실패 항목 재시도)
 * - 개별 수락(Auto-advance) 및 일괄 수락 처리
 * - 반영 직전 원본 스냅샷 저장 및 원클릭 배치 롤백(Undo)
 */

import { App, Notice, TFile } from 'obsidian';
import type LuminaPlugin from '../../main';
import {
	addBatchHistoryEntry,
	appendSnapshotsToHistoryEntry,
	getBatchState,
	patchBatchState,
	setBatchQueue,
	setBatchSelectedPath,
	updateBatchQueueItem,
	type BatchStudioState,
} from '../../core/store/batchStore';
import {
	canUseFeature,
	canUseProFeature,
	FREE_MAX_BATCH_FILES,
} from '../../core/store/entitlementStore';
import { notifyProFeatureLocked, requestProUpgrade } from '../../shared/utils/proUpgradeModal';
import { getActiveProject } from '../../core/store/projectStore';
import { debugLogger } from '../../shared/debugLogger';
import { t } from '../../shared/locales/helpers';
import type {
	BatchProposedChange,
	BatchQueueItem,
	BatchRecipeId,
	BatchSnapshotEntry,
} from '../../shared/types/batch.types';
import { normalizeError } from '../../shared/utils/errorUtils';
import { formatLlmError } from '../../shared/utils/llmErrorFormatter';
import { applyProposedToFile } from './batchApplyHelper';
import { rollbackHistoryEntryById } from '../../core/vault/snapshotRollback';
import {
	acquireScreenWakeLock,
	DEFAULT_RATE_LIMIT_WAIT_SEC,
	executeWithRateLimitRetry,
	findNextStagedPath,
	releaseScreenWakeLock,
} from './batchRunUtils';
import {
	filterOutExistingSummaryCallouts,
	resolveTargetFiles,
} from './batchTargetResolver';
import {
	executeRecipeForFile,
	resolveBatchProviderAndModel,
} from './recipes/batchRecipes';

/** 현재 활성 실행 중인 배치 제어 상태 (탭 재마운트·언로드·권한 해제 시에도 단일 상태 공유) */
let activeRunAbortController: AbortController | null = null;
let activeIsPaused = false;
let activePauseWaker: (() => void) | null = null;

/** 현재 파일 적용(수락/일괄 수락) 진행 중인 동기 중복 실행 가드 */
const inFlightApplyPaths = new Set<string>();
let isBulkApplying = false;

function syncApplyingStoreState(): void {
	patchBatchState({
		isApplying: isBulkApplying || inFlightApplyPaths.size > 0,
		applyingPaths: Array.from(inFlightApplyPaths),
	});
}

/**
 * 플러그인 언로드 또는 Pro 권한 해제 시 백그라운드에서 실행 중인 배치 작업을 즉시 중단합니다.
 */
export function abortActiveBatchRun(): void {
	activeIsPaused = false;
	if (activeRunAbortController) {
		activeRunAbortController.abort();
		activeRunAbortController = null;
	}
	if (activePauseWaker) {
		const waker = activePauseWaker;
		activePauseWaker = null;
		waker();
	}
}

/**
 * 세션 중 Pro→Free 다운그레이드 시 실행/일시정지 중인 Pro 전용 배치 작업을 즉시 중단·잠금 처리합니다.
 * - `custom-prompt` 레시피: 전체 미완료 항목을 잠그고 실행을 즉시 중단합니다.
 * - 일반 레시피: 무료 한도(`FREE_MAX_BATCH_FILES`)를 초과하는 대기/실행 항목을 잠그며,
 *   한도 초과 항목이 실행 중이었거나 무료 한도 내 남은 대기 항목이 없는 일시정지 상태면 실행을 중단합니다.
 */
export function handleBatchProDowngrade(): void {
	const state = getBatchState();
	if (state.runState !== 'running' && state.runState !== 'paused') return;

	const activeRecipe = state.activeRunRecipeId ?? state.activeRecipeId;
	if (activeRecipe === 'custom-prompt') {
		abortActiveBatchRun();
		for (const item of state.queue) {
			if (item.status === 'queued' || item.status === 'running') {
				updateBatchQueueItem(item.path, { status: 'locked', selected: false });
			}
		}
		return;
	}

	let runningExceedsFreeLimit = false;
	let hasFreeQueuedRemaining = false;
	for (let idx = 0; idx < state.queue.length; idx++) {
		const item = state.queue[idx];
		if (idx >= FREE_MAX_BATCH_FILES) {
			if (item.status === 'queued' || item.status === 'running') {
				if (item.status === 'running') {
					runningExceedsFreeLimit = true;
				}
				updateBatchQueueItem(item.path, { status: 'locked', selected: false });
			}
		} else if (item.status === 'queued') {
			hasFreeQueuedRemaining = true;
		}
	}

	if (runningExceedsFreeLimit || (state.runState === 'paused' && !hasFreeQueuedRemaining)) {
		abortActiveBatchRun();
	}
}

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

		const validSamplePath =
			state.sampleFilePath && matched.some((m) => m.path === state.sampleFilePath)
				? state.sampleFilePath
				: '';
		const targetPath = explicitPath || validSamplePath || matched[0]?.path || '';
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
				state.activeRecipeId,
				state.recipeOptions,
				{
					skipIfAlreadyHasTarget: state.scopeConfig.skipIfAlreadyHasTarget,
					minContentLength: state.scopeConfig.minContentLength,
					excludedPaths: getActiveProject()?.ragExcludedPaths ?? [],
				},
			);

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
	 * 배치 실행·재시도·재개 전 레시피 권한, LLM 프로바이더/모델, 프롬프트 및 폴더 이동 설정을 선검증합니다.
	 */
	private validateRecipeForRun(state: BatchStudioState, recipeId: BatchRecipeId): boolean {
		const isProBatch = canUseProFeature('batch-studio');
		if (!isProBatch && recipeId === 'custom-prompt') {
			notifyProFeatureLocked(this.app, 'batch-studio', t('batchStudio.proCustomPromptNotice'));
			return false;
		}

		// LLM 기반 레시피 및 폴더 이동 설정 선검증
		const needsLlm =
			recipeId !== 'autolink' &&
			(recipeId !== 'folder-move' ||
				state.recipeOptions.moveConfig?.mode === 'ai-route');

		if (needsLlm) {
			try {
				resolveBatchProviderAndModel(this.plugin, state.recipeOptions);
			} catch (err) {
				new Notice(formatLlmError(err));
				return false;
			}
			if (recipeId === 'custom-prompt' && !state.recipeOptions.customPrompt.trim()) {
				new Notice(t('batchStudio.options.customPromptPlaceholder'));
				return false;
			}
		}

		if (
			recipeId === 'frontmatter' &&
			!state.recipeOptions.generateTags &&
			!state.recipeOptions.generateDescription
		) {
			new Notice(t('batchStudio.options.fmNoFieldsNotice'));
			return false;
		}

		if (recipeId === 'folder-move') {
			const moveCfg = state.recipeOptions.moveConfig;
			if (!moveCfg || moveCfg.mode === 'none') {
				new Notice(t('batchStudio.options.moveNoTargetNotice'));
				return false;
			}
			if (moveCfg.mode === 'fixed' && !moveCfg.fixedTargetFolder.trim()) {
				new Notice(t('batchStudio.options.moveNoTargetNotice'));
				return false;
			}
			if (
				moveCfg.mode === 'by-tag' &&
				moveCfg.tagMappings.length === 0 &&
				!moveCfg.fallbackFolder.trim()
			) {
				new Notice(t('batchStudio.options.moveNoRulesNotice'));
				return false;
			}
			if (moveCfg.mode === 'ai-route' && moveCfg.aiCandidateFolders.length === 0) {
				new Notice(t('batchStudio.options.moveNoCandidatesNotice'));
				return false;
			}
		}

		return true;
	}

	/**
	 * 필터링된 대상 노트 전체에 대한 배치 실행 큐를 생성하고 백그라운드 처리를 시작합니다.
	 */
	async startBatch(): Promise<void> {
		if (!canUseFeature('batch-studio')) return;
		const state = getBatchState();
		if (state.runState === 'running' || state.runState === 'paused') return;
		const isProBatch = canUseProFeature('batch-studio');
		if (!this.validateRecipeForRun(state, state.activeRecipeId)) {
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
		await this.processQueueItems(targetPaths, state.activeRecipeId);
	}

	/**
	 * 현재 실행 중인 배치 작업을 일시정지합니다.
	 */
	pauseBatch(): void {
		const state = getBatchState();
		if (state.runState !== 'running') return;
		activeIsPaused = true;
		patchBatchState({ runState: 'paused' });
	}

	/**
	 * 일시정지된 배치 작업을 이어서 재개합니다.
	 */
	resumeBatch(): void {
		const state = getBatchState();
		if (state.runState !== 'paused') return;
		activeIsPaused = false;
		patchBatchState({ runState: 'running' });
		if (activePauseWaker) {
			const resolve = activePauseWaker;
			activePauseWaker = null;
			resolve();
		}
	}

	/**
	 * 실행 중이거나 일시정지된 배치 작업을 중단합니다. (이미 생성된 staged 항목은 유지됨)
	 */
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

	/**
	 * 실패(failed) 상태인 항목들만 다시 대기열에 올려 재실행합니다.
	 */
	async retryFailedItems(): Promise<void> {
		if (!canUseFeature('batch-studio')) return;
		const state = getBatchState();
		if (state.runState === 'running' || state.runState === 'paused') return;

		const hasFailed = state.queue.some((item) => item.status === 'failed');
		if (!hasFailed) return;

		const targetRecipeId = state.activeRunRecipeId ?? state.activeRecipeId;
		if (!this.validateRecipeForRun(state, targetRecipeId)) return;

		const isProBatch = canUseProFeature('batch-studio');
		const targetPaths = new Set<string>();
		let lockedCount = 0;
		for (let idx = 0; idx < state.queue.length; idx++) {
			const item = state.queue[idx];
			if (item.status !== 'failed') continue;
			if (!isProBatch && idx >= FREE_MAX_BATCH_FILES) {
				lockedCount++;
				updateBatchQueueItem(item.path, {
					status: 'locked',
					selected: false,
					errorMessage: undefined,
				});
				continue;
			}
			targetPaths.add(item.path);
			updateBatchQueueItem(item.path, {
				status: 'queued',
				selected: true,
				errorMessage: undefined,
			});
		}

		if (targetPaths.size === 0) {
			if (lockedCount > 0) {
				notifyProFeatureLocked(
					this.app,
					'batch-studio',
					t('proUpgrade.contextBatchLocked', { count: lockedCount }),
				);
			}
			return;
		}

		patchBatchState({
			runState: 'running',
			rateLimitCountdownSec: null,
		});

		await this.processQueueItems(targetPaths, targetRecipeId);
	}

	/**
	 * 사용자 중단(cancelBatch)으로 미실행된 항목들만 다시 대기열에 올려 이어서 실행합니다.
	 * 이미 생성된 staged/applied 항목은 그대로 보존됩니다.
	 */
	async resumeCancelledItems(): Promise<void> {
		if (!canUseFeature('batch-studio')) return;
		const state = getBatchState();
		if (state.runState === 'running' || state.runState === 'paused') return;

		const hasCancelled = state.queue.some(
			(item) => item.status === 'skipped' && item.cancelledByUser,
		);
		if (!hasCancelled) return;

		const targetRecipeId = state.activeRunRecipeId ?? state.activeRecipeId;
		if (!this.validateRecipeForRun(state, targetRecipeId)) return;

		const isProBatch = canUseProFeature('batch-studio');
		const targetPaths = new Set<string>();
		let lockedCount = 0;
		for (let idx = 0; idx < state.queue.length; idx++) {
			const item = state.queue[idx];
			if (!(item.status === 'skipped' && item.cancelledByUser)) continue;
			if (!isProBatch && idx >= FREE_MAX_BATCH_FILES) {
				lockedCount++;
				updateBatchQueueItem(item.path, {
					status: 'locked',
					selected: false,
					cancelledByUser: false,
					errorMessage: undefined,
				});
				continue;
			}
			targetPaths.add(item.path);
			updateBatchQueueItem(item.path, {
				status: 'queued',
				selected: true,
				cancelledByUser: false,
				errorMessage: undefined,
			});
		}

		if (targetPaths.size === 0) {
			if (lockedCount > 0) {
				notifyProFeatureLocked(
					this.app,
					'batch-studio',
					t('proUpgrade.contextBatchLocked', { count: lockedCount }),
				);
			}
			return;
		}

		patchBatchState({
			runState: 'running',
			isConfigCollapsed: true,
			rateLimitCountdownSec: null,
		});

		await this.processQueueItems(targetPaths, targetRecipeId);
	}

	/**
	 * 무료 제한으로 잠겨 있던('locked') 항목들을 Pro 활성화 후 이어서 실행합니다.
	 * 이미 생성된 staged/applied 항목은 그대로 보존됩니다.
	 */
	async runLockedItems(): Promise<void> {
		if (!canUseFeature('batch-studio') || !canUseProFeature('batch-studio')) return;
		const state = getBatchState();
		if (state.runState === 'running' || state.runState === 'paused') return;

		const lockedItems = state.queue.filter((item) => item.status === 'locked');
		if (lockedItems.length === 0) return;

		const targetRecipeId = state.activeRunRecipeId ?? state.activeRecipeId;
		if (!this.validateRecipeForRun(state, targetRecipeId)) return;

		const targetPaths = new Set<string>();
		for (const item of lockedItems) {
			targetPaths.add(item.path);
			updateBatchQueueItem(item.path, {
				status: 'queued',
				selected: true,
				errorMessage: undefined,
			});
		}

		patchBatchState({
			runState: 'running',
			isConfigCollapsed: true,
			rateLimitCountdownSec: null,
		});

		await this.processQueueItems(targetPaths, targetRecipeId);
	}

	/**
	 * 우측 상세 검수 패널에서 사용자가 직접 수정한 프론트매터 제안(태그 추가/삭제, 설명 편집 등)을 반영합니다.
	 */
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

	/**
	 * 지정한 노트 1건의 제안을 실제 파일에 즉시 적용하고, 다음 'staged' 노트로 포커스를 자동 이동(Auto-advance)합니다.
	 * (마지막 staged 항목이었던 경우에는 적용 완료 배지를 확인할 수 있도록 현재 노트에 포커스를 유지합니다.)
	 */
	async applySingleItem(path: string): Promise<boolean> {
		if (!canUseFeature('batch-studio')) return false;
		if (isBulkApplying || inFlightApplyPaths.has(path)) return false;
		const state = getBatchState();
		const item = state.queue.find((q) => q.path === path);
		if (!item || item.status !== 'staged' || !item.proposed) return false;

		const abstractFile = this.app.vault.getAbstractFileByPath(item.path);
		if (!(abstractFile instanceof TFile)) {
			updateBatchQueueItem(item.path, {
				status: 'failed',
				selected: false,
				errorMessage: `File not found: ${item.path}`,
			});
			return false;
		}

		inFlightApplyPaths.add(item.path);
		syncApplyingStoreState();
		try {
			const originalRawContent = await this.app.vault.read(abstractFile);
			const expectedRawContent = item.stagedRawContent ?? item.proposed.beforeContent;
			if (expectedRawContent !== undefined && originalRawContent !== expectedRawContent) {
				const conflictMsg = `External modification conflict: ${item.path} was modified after staging.`;
				debugLogger.logWarn('batch', conflictMsg);
				updateBatchQueueItem(item.path, {
					status: 'failed',
					selected: false,
					errorMessage: conflictMsg,
				});
				new Notice(conflictMsg);
				return false;
			}
			const applyRes = await this.applyProposedToFile(abstractFile, item.proposed);

			// 이동 레시피에서 스테이징 후 충돌 + skip 정책으로 실제 이동이 생략된 경우 skipped 처리
			if (item.proposed.kind === 'move' && !applyRes.moved) {
				updateBatchQueueItem(item.path, {
					status: 'skipped',
					selected: false,
					appliedMoveToPath: undefined,
				});
				const nextPath = this.findNextStagedPath(item.path);
				if (nextPath) {
					setBatchSelectedPath(nextPath);
				}
				return false;
			}

			this.recordSnapshotsToHistory(
				[
					{
						path: item.path,
						originalRawContent,
						...(applyRes.moved
							? {
									movedFromPath: applyRes.moved.movedFromPath,
									movedToPath: applyRes.moved.movedToPath,
								}
							: {}),
					},
				],
				state.activeRunRecipeId ?? state.activeRecipeId,
			);
			updateBatchQueueItem(item.path, {
				status: 'applied',
				selected: false,
				...(applyRes.moved ? { appliedMoveToPath: applyRes.moved.movedToPath } : {}),
			});

			const nextPath = this.findNextStagedPath(item.path);
			if (nextPath) {
				setBatchSelectedPath(nextPath);
			}

			new Notice(t('batchStudio.inspector.applySuccessSingle', { name: item.basename }));
			return true;
		} catch (err) {
			const msg = formatLlmError(err);
			debugLogger.logError('batch', normalizeError(err, `Failed to apply ${item.path}: ${msg}`));
			updateBatchQueueItem(item.path, {
				status: 'failed',
				selected: false,
				errorMessage: msg,
			});
			return false;
		} finally {
			inFlightApplyPaths.delete(item.path);
			syncApplyingStoreState();
		}
	}

	/**
	 * 지정한 노트 1건의 제안을 거절하고, 다음 'staged' 노트로 포커스를 자동 이동(Auto-advance)합니다.
	 */
	rejectSingleItem(path: string): void {
		if (isBulkApplying || inFlightApplyPaths.has(path)) return;
		const item = getBatchState().queue.find((q) => q.path === path);
		if (!item || item.status !== 'staged') return;

		updateBatchQueueItem(item.path, { status: 'rejected', selected: false });
		const nextPath = this.findNextStagedPath(item.path);
		if (nextPath) {
			setBatchSelectedPath(nextPath);
		}
	}

	/**
	 * 거절('rejected')한 노트를 다시 검수 대기('staged') 상태로 되돌립니다.
	 */
	restoreRejectedItem(path: string): void {
		const item = getBatchState().queue.find((q) => q.path === path);
		if (!item || item.status !== 'rejected' || !item.proposed) return;

		updateBatchQueueItem(item.path, { status: 'staged', selected: true });
	}

	/**
	 * 체크박스로 선택된 모든 'staged' 노트의 변경사항을 일괄 반영하고 스냅샷 히스토리에 기록합니다.
	 */
	async applyAllSelectedStaged(): Promise<number> {
		if (!canUseFeature('batch-studio')) return 0;
		if (isBulkApplying || inFlightApplyPaths.size > 0) return 0;
		const state = getBatchState();
		const targets = state.queue.filter(
			(item) => item.status === 'staged' && item.selected && item.proposed,
		);
		// 무료 티어도 허용 한도(5건) 내에서는 원클릭 일괄 수락 + 롤백 스냅샷 기록을 허용합니다.
		if (!canUseProFeature('batch-studio') && targets.length > FREE_MAX_BATCH_FILES) {
			const reasonMessage = t('proUpgrade.contextBatchBulkAccept', { count: targets.length });
			requestProUpgrade(this.app, {
				focusFeature: 'batch-studio',
				reasonMessage,
			});
			return 0;
		}
		if (targets.length === 0) return 0;

		isBulkApplying = true;
		syncApplyingStoreState();
		const snapshots: BatchSnapshotEntry[] = [];
		try {
			for (const item of targets) {
				if (!item.proposed) continue;
				const abstractFile = this.app.vault.getAbstractFileByPath(item.path);
				if (!(abstractFile instanceof TFile)) {
					updateBatchQueueItem(item.path, {
						status: 'failed',
						selected: false,
						errorMessage: `File not found: ${item.path}`,
					});
					continue;
				}

				inFlightApplyPaths.add(item.path);
				syncApplyingStoreState();
				try {
					const originalRawContent = await this.app.vault.read(abstractFile);
					const expectedRawContent = item.stagedRawContent ?? item.proposed.beforeContent;
					if (expectedRawContent !== undefined && originalRawContent !== expectedRawContent) {
						const conflictMsg = `External modification conflict: ${item.path} was modified after staging.`;
						debugLogger.logWarn('batch', conflictMsg);
						updateBatchQueueItem(item.path, {
							status: 'failed',
							selected: false,
							errorMessage: conflictMsg,
						});
						continue;
					}
					const applyRes = await this.applyProposedToFile(abstractFile, item.proposed);
					// 이동 레시피에서 스테이징 후 충돌 + skip 정책으로 실제 이동이 생략된 경우 skipped 처리
					if (item.proposed.kind === 'move' && !applyRes.moved) {
						updateBatchQueueItem(item.path, {
							status: 'skipped',
							selected: false,
							appliedMoveToPath: undefined,
						});
						continue;
					}
					snapshots.push({
						path: item.path,
						originalRawContent,
						...(applyRes.moved
							? {
									movedFromPath: applyRes.moved.movedFromPath,
									movedToPath: applyRes.moved.movedToPath,
								}
							: {}),
					});
					updateBatchQueueItem(item.path, {
						status: 'applied',
						selected: false,
						...(applyRes.moved ? { appliedMoveToPath: applyRes.moved.movedToPath } : {}),
					});
				} catch (err) {
					const msg = formatLlmError(err);
					debugLogger.logError(
						'batch',
						normalizeError(err, `Batch apply failed for ${item.path}: ${msg}`),
					);
					updateBatchQueueItem(item.path, {
						status: 'failed',
						selected: false,
						errorMessage: msg,
					});
				} finally {
					inFlightApplyPaths.delete(item.path);
					syncApplyingStoreState();
				}
			}

			if (snapshots.length > 0) {
				this.recordSnapshotsToHistory(
					snapshots,
					state.activeRunRecipeId ?? state.activeRecipeId,
				);
				new Notice(t('batchStudio.inspector.applySuccessBatch', { count: snapshots.length }));
			}

			return snapshots.length;
		} finally {
			isBulkApplying = false;
			syncApplyingStoreState();
		}
	}

	/**
	 * 특정 배치 히스토리 항목에 저장된 스냅샷을 이용해 수정된 노트들을 원래 상태로 일괄 복원합니다.
	 */
	async rollbackHistoryEntry(historyId: string): Promise<number> {
		if (!canUseFeature('batch-studio')) return 0;
		return rollbackHistoryEntryById(this.app, historyId);
	}

	// ── Private Helpers ───────────────────────────────────────────────────

	/**
	 * 실행 도중 Pro 권한이 해제되었을 때 미처리·대기 중이던 잔여 대상 항목을 'locked' 상태로 잠급니다.
	 */
	private lockRemainingTargetItems(
		queueSnapshot: readonly BatchQueueItem[],
		startIndex: number,
		targetPaths: ReadonlySet<string>,
	): void {
		const currentStatusByPath = new Map(
			getBatchState().queue.map((item) => [item.path, item.status] as const),
		);
		for (let i = startIndex; i < queueSnapshot.length; i++) {
			const item = queueSnapshot[i];
			if (!targetPaths.has(item.path)) continue;
			const status = currentStatusByPath.get(item.path) ?? item.status;
			if (status === 'queued' || status === 'running') {
				updateBatchQueueItem(item.path, { status: 'locked', selected: false });
			}
		}
	}

	/** 순차 큐 실행 루프 */
	private async processQueueItems(
		targetPaths: Set<string>,
		recipeId: BatchRecipeId,
	): Promise<void> {
		const ac = new AbortController();
		activeRunAbortController = ac;
		activeIsPaused = false;
		activePauseWaker = null;

		// 배치 실행 중 모바일 화면 꺼짐으로 인한 작업 중단 방지
		const wakeLockSentinel = await acquireScreenWakeLock();

		let runStaged = 0;
		let runSkipped = 0;
		let runFailed = 0;

		try {
			const queueSnapshot = [...getBatchState().queue];
			for (let idx = 0; idx < queueSnapshot.length; idx++) {
				const qItem = queueSnapshot[idx];
				if (!targetPaths.has(qItem.path)) continue;
				if (ac.signal.aborted) break;

				// 일시정지 상태면 재개될 때까지 대기
				if (activeIsPaused) {
					await new Promise<void>((resolve) => {
						activePauseWaker = resolve;
					});
					if (ac.signal.aborted) break;
				}

				// 항목 실행 직전 Pro 권한 재검사: 다운그레이드 시 Pro 전용 작업 및 무료 한도 초과 항목 즉시 잠금 후 중단
				if (
					!canUseProFeature('batch-studio') &&
					(recipeId === 'custom-prompt' || idx >= FREE_MAX_BATCH_FILES)
				) {
					this.lockRemainingTargetItems(queueSnapshot, idx, targetPaths);
					break;
				}

				const latestItem = getBatchState().queue.find((item) => item.path === qItem.path);
				if (latestItem?.status === 'locked') continue;

				const abstractFile = this.app.vault.getAbstractFileByPath(qItem.path);
				if (!(abstractFile instanceof TFile)) {
					runFailed++;
					updateBatchQueueItem(qItem.path, {
						status: 'failed',
						selected: false,
						errorMessage: `File not found: ${qItem.path}`,
					});
					continue;
				}

				updateBatchQueueItem(qItem.path, { status: 'running' });

				try {
					const latestState = getBatchState();
					const res = await this.executeWithRateLimitRetry(
						abstractFile,
						recipeId,
						latestState.recipeOptions,
						latestState.scopeConfig,
						ac.signal,
					);

					if (ac.signal.aborted) break;

					if (res.proposed) {
						const stagedRawContent =
							res.proposed.beforeContent ?? (await this.app.vault.read(abstractFile));
						runStaged++;
						updateBatchQueueItem(qItem.path, {
							status: 'staged',
							selected: true,
							proposed: res.proposed,
							stagedRawContent,
							tokensUsed: res.tokensUsed,
							errorMessage: undefined,
						});
						// 첫 생성 완료 항목을 자동으로 우측 검수 패널에 포커스
						if (!getBatchState().selectedPath) {
							setBatchSelectedPath(qItem.path);
						}
					} else {
						runSkipped++;
						updateBatchQueueItem(qItem.path, {
							status: 'skipped',
							selected: false,
							tokensUsed: res.tokensUsed,
						});
					}
				} catch (err) {
					if (ac.signal.aborted) break;
					runFailed++;
					const msg = formatLlmError(err);
					debugLogger.logError(
						'batch',
						normalizeError(err, `Batch item failed (${qItem.path}): ${msg}`),
					);
					updateBatchQueueItem(qItem.path, {
						status: 'failed',
						selected: false,
						errorMessage: msg,
					});
				}
			}
		} finally {
			await releaseScreenWakeLock(wakeLockSentinel);
			if (activeRunAbortController === ac) {
				activeRunAbortController = null;
				activeIsPaused = false;
				activePauseWaker = null;
			}
			patchBatchState({
				runState: 'completed',
				rateLimitCountdownSec: null,
			});

			// 사용자가 직접 중단하지 않고 정상 종료된 경우 결과 요약 Notice 표시
			if (!ac.signal.aborted && runStaged + runSkipped + runFailed > 0) {
				if (runStaged > 0) {
					new Notice(
						t('batchStudio.execution.completedNotice', {
							staged: runStaged,
							skipped: runSkipped,
							failed: runFailed,
						}),
					);
				} else if (runFailed > 0) {
					new Notice(
						t('batchStudio.execution.completedFailedNotice', {
							failed: runFailed,
							skipped: runSkipped,
						}),
					);
				} else {
					new Notice(
						t('batchStudio.execution.completedAllSkippedNotice', {
							skipped: runSkipped,
						}),
					);
				}
			}
		}
	}

	/** 429 Rate Limit 발생 시 카운트다운 후 자동 재시도하는 실행 래퍼 */
	private async executeWithRateLimitRetry(
		file: TFile,
		recipeId: BatchRecipeId,
		recipeOptions: ReturnType<typeof getBatchState>['recipeOptions'],
		scopeConfig: ReturnType<typeof getBatchState>['scopeConfig'],
		signal: AbortSignal,
	) {
		return executeWithRateLimitRetry(
			() =>
				executeRecipeForFile(
					this.app,
					this.plugin,
					file,
					recipeId,
					recipeOptions,
					{
						skipIfAlreadyHasTarget: scopeConfig.skipIfAlreadyHasTarget,
						minContentLength: scopeConfig.minContentLength,
						excludedPaths: getActiveProject()?.ragExcludedPaths ?? [],
					},
					signal,
				),
			{
				signal,
				waitMs: this.rateLimitRetryWaitMs,
				onCountdownTick: (remainSec) => {
					patchBatchState({ rateLimitCountdownSec: remainSec });
				},
			},
		);
	}

	/** 제안된 변경 내용을 실제 마크다운 파일에 기록 */
	private async applyProposedToFile(
		file: TFile,
		proposed: BatchProposedChange,
	) {
		const state = getBatchState();
		return applyProposedToFile(this.app, file, proposed, {
			conflictPolicy: state.recipeOptions.moveConfig?.conflictPolicy ?? 'rename-suffix',
			createFolderIfMissing: state.recipeOptions.moveConfig?.createFolderIfMissing ?? true,
			excludedPaths: getActiveProject()?.ragExcludedPaths ?? [],
		});
	}

	/** 현재 파일 이후의 다음 'staged' 상태 파일 경로를 탐색 (끝에 도달하면 앞에서부터 순환 탐색) */
	private findNextStagedPath(currentPath: string): string | null {
		return findNextStagedPath(getBatchState().queue, currentPath);
	}

	/** 반영된 원본 스냅샷을 현재 배치 세션 히스토리에 누적하거나 새 히스토리 항목을 생성 */
	private recordSnapshotsToHistory(
		snapshots: BatchSnapshotEntry[],
		recipeId: BatchRecipeId,
	): void {
		if (snapshots.length === 0) return;
		const state = getBatchState();
		const runId = state.activeRunHistoryId;
		const existing = runId
			? state.history.find((h) => h.id === runId && !h.rolledBack)
			: undefined;

		if (existing && runId) {
			appendSnapshotsToHistoryEntry(runId, snapshots);
			return;
		}

		// 기존 activeRunHistoryId가 이미 롤백되었거나 없는 경우 반드시 새 고유 ID를 발급해 중복 키 충돌 방지
		const nextId = crypto.randomUUID();
		patchBatchState({ activeRunHistoryId: nextId });
		addBatchHistoryEntry({
			id: nextId,
			timestamp: Date.now(),
			recipeId,
			appliedCount: snapshots.length,
			rolledBack: false,
			snapshots,
		});
	}
}

/**
 * batchQueueRunner.ts
 *
 * Batch Studio 큐 순차 실행 루프, 일시정지/재개/중단 싱글톤 제어,
 * Rate Limit 재시도 및 Pro→Free 다운그레이드 잠금 처리를 담당하는 러너 모듈.
 */

import { App, Notice, TFile } from 'obsidian';
import type LuminaPlugin from '../../main';
import {
	getBatchState,
	patchBatchState,
	setBatchSelectedPath,
	updateBatchQueueItem,
	type BatchStudioState,
} from '../../core/store/batchStore';
import {
	canUseFeature,
	canUseProFeature,
	FREE_MAX_BATCH_FILES,
} from '../../core/store/entitlementStore';
import { getActiveProject } from '../../core/store/projectStore';
import { debugLogger } from '../../shared/debugLogger';
import { t } from '../../shared/locales/helpers';
import type { BatchQueueItem, BatchRecipeId } from '../../shared/types/batch.types';
import { normalizeError } from '../../shared/utils/errorUtils';
import { formatLlmError } from '../../shared/utils/llmErrorFormatter';
import { notifyProFeatureLocked } from '../../shared/utils/proUpgradeModal';
import {
	acquireScreenWakeLock,
	executeWithRateLimitRetry,
	releaseScreenWakeLock,
} from './batchRunUtils';
import {
	executeRecipeForFile,
	resolveBatchProviderAndModel,
} from './recipes/batchRecipes';

/** 현재 활성 실행 중인 배치 제어 상태 (탭 재마운트·언로드·권한 해제 시에도 단일 상태 공유) */
import { generateUUID } from '../../shared/utils/uuid';
let activeRunAbortController: AbortController | null = null;
let activeRunSeq = 0;
let activeIsPaused = false;
let activePauseWaker: (() => void) | null = null;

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
 * 현재 실행 중인 배치 작업을 일시정지합니다.
 */
export function pauseActiveBatchRun(): void {
	const state = getBatchState();
	if (state.runState !== 'running') return;
	activeIsPaused = true;
	patchBatchState({ runState: 'paused' });
}

/**
 * 일시정지된 배치 작업을 이어서 재개합니다.
 */
export function resumeActiveBatchRun(): void {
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
 * 세션 중 Pro→Free 다운그레이드 시 실행/일시정지 중인 Pro 전용 배치 작업을 즉시 중단·잠금 처리합니다.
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

/** 배치 실행/샘플 테스트 사전 검증 실패 사유 */
export type RecipeRunValidationIssue = {
	kind: 'pro-locked' | 'error';
	message: string;
};

/**
 * 배치 실행·재시도·재개·샘플 테스트 전 레시피 권한, LLM 프로바이더/모델, 프롬프트 및 폴더 이동 설정을 선검증합니다.
 */
export function getRecipeRunValidationIssue(
	plugin: LuminaPlugin,
	state: BatchStudioState,
	recipeId: BatchRecipeId,
): RecipeRunValidationIssue | null {
	const isProBatch = canUseProFeature('batch-studio');
	if (!isProBatch && recipeId === 'custom-prompt') {
		return {
			kind: 'pro-locked',
			message: t('batchStudio.proCustomPromptNotice'),
		};
	}

	// LLM 기반 레시피 및 폴더 이동 설정 선검증
	const needsLlm =
		recipeId !== 'autolink' &&
		(recipeId !== 'folder-move' || state.recipeOptions.moveConfig?.mode === 'ai-route');

	if (needsLlm) {
		try {
			resolveBatchProviderAndModel(plugin, state.recipeOptions);
		} catch (err) {
			return {
				kind: 'error',
				message: formatLlmError(err),
			};
		}
		if (recipeId === 'custom-prompt' && !state.recipeOptions.customPrompt.trim()) {
			return {
				kind: 'error',
				message: t('batchStudio.options.customPromptPlaceholder'),
			};
		}
	}

	if (
		recipeId === 'frontmatter' &&
		!state.recipeOptions.generateTags &&
		!state.recipeOptions.generateDescription
	) {
		return {
			kind: 'error',
			message: t('batchStudio.options.fmNoFieldsNotice'),
		};
	}

	if (recipeId === 'folder-move') {
		const moveCfg = state.recipeOptions.moveConfig;
		if (!moveCfg || moveCfg.mode === 'none') {
			return {
				kind: 'error',
				message: t('batchStudio.options.moveNoTargetNotice'),
			};
		}
		if (moveCfg.mode === 'fixed' && !moveCfg.fixedTargetFolder.trim()) {
			return {
				kind: 'error',
				message: t('batchStudio.options.moveNoTargetNotice'),
			};
		}
		if (
			moveCfg.mode === 'by-tag' &&
			moveCfg.tagMappings.length === 0 &&
			!moveCfg.fallbackFolder.trim()
		) {
			return {
				kind: 'error',
				message: t('batchStudio.options.moveNoRulesNotice'),
			};
		}
		if (moveCfg.mode === 'ai-route' && moveCfg.aiCandidateFolders.length === 0) {
			return {
				kind: 'error',
				message: t('batchStudio.options.moveNoCandidatesNotice'),
			};
		}
	}

	return null;
}

/**
 * 배치 실행·재시도·재개 전 레시피 권한, LLM 프로바이더/모델, 프롬프트 및 폴더 이동 설정을 선검증합니다.
 */
export function validateRecipeForRun(
	app: App,
	plugin: LuminaPlugin,
	state: BatchStudioState,
	recipeId: BatchRecipeId,
): boolean {
	const issue = getRecipeRunValidationIssue(plugin, state, recipeId);
	if (!issue) return true;
	if (issue.kind === 'pro-locked') {
		notifyProFeatureLocked(app, 'batch-studio', issue.message);
	} else {
		new Notice(issue.message);
	}
	return false;
}

/** 공통 큐 재실행 파이프라인 옵션 */
export interface RequeueBatchOptions {
	requirePro?: boolean;
	collapseConfig?: boolean;
	clearCancelledFlag?: boolean;
	enforceFreeLimit?: boolean;
	/** 새 배치 실행 세션으로 히스토리 ID를 새로 발급할지 여부 */
	resetHistoryId?: boolean;
	/** 실행 시점에 activeRunRecipeId를 확정할지 여부 */
	lockRecipeId?: boolean;
	matchItem: (item: BatchQueueItem) => boolean;
}

/**
 * 실패/중단/잠금 항목들을 필터링해 다시 대기열에 올리고 순차 실행하는 공통 헬퍼.
 */
export async function requeueAndRunBatchItems(
	app: App,
	plugin: LuminaPlugin,
	rateLimitRetryWaitMs: number,
	opts: RequeueBatchOptions,
): Promise<void> {
	if (!canUseFeature('batch-studio')) return;
	if (opts.requirePro && !canUseProFeature('batch-studio')) return;
	const state = getBatchState();
	if (state.runState === 'running' || state.runState === 'paused') return;

	if (!state.queue.some(opts.matchItem)) return;

	const targetRecipeId = state.activeRunRecipeId ?? state.activeRecipeId;
	if (!validateRecipeForRun(app, plugin, state, targetRecipeId)) return;

	const isProBatch = canUseProFeature('batch-studio');
	const targetPaths = new Set<string>();
	let lockedCount = 0;

	for (let idx = 0; idx < state.queue.length; idx++) {
		const item = state.queue[idx];
		if (!opts.matchItem(item)) continue;
		const cancelledPatch = opts.clearCancelledFlag ? { cancelledByUser: false } : {};

		if (opts.enforceFreeLimit && !isProBatch && idx >= FREE_MAX_BATCH_FILES) {
			lockedCount++;
			updateBatchQueueItem(item.path, {
				status: 'locked',
				selected: false,
				...cancelledPatch,
				skipReason: undefined,
				errorMessage: undefined,
			});
			continue;
		}

		targetPaths.add(item.path);
		updateBatchQueueItem(item.path, {
			status: 'queued',
			selected: true,
			...cancelledPatch,
			skipReason: undefined,
			errorMessage: undefined,
		});
	}

	if (targetPaths.size === 0) {
		if (lockedCount > 0) {
			notifyProFeatureLocked(
				app,
				'batch-studio',
				t('proUpgrade.contextBatchLocked', { count: lockedCount }),
			);
		}
		return;
	}

	patchBatchState({
		runState: 'running',
		...(opts.collapseConfig ? { isConfigCollapsed: true } : {}),
		...(opts.resetHistoryId ? { activeRunHistoryId: generateUUID() } : {}),
		...(opts.lockRecipeId ? { activeRunRecipeId: targetRecipeId } : {}),
		rateLimitCountdownSec: null,
	});

	await processBatchQueueItems(app, plugin, targetPaths, targetRecipeId, rateLimitRetryWaitMs);
}

/**
 * 실행 도중 Pro 권한이 해제되었을 때 미처리·대기 중이던 잔여 대상 항목을 'locked' 상태로 잠급니다.
 */
function lockRemainingTargetItems(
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
export async function processBatchQueueItems(
	app: App,
	plugin: LuminaPlugin,
	targetPaths: Set<string>,
	recipeId: BatchRecipeId,
	rateLimitRetryWaitMs: number,
): Promise<void> {
	const ac = new AbortController();
	const runSeq = ++activeRunSeq;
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
				lockRemainingTargetItems(queueSnapshot, idx, targetPaths);
				break;
			}

			const latestItem = getBatchState().queue.find((item) => item.path === qItem.path);
			if (latestItem?.status === 'locked') continue;

			const abstractFile = app.vault.getAbstractFileByPath(qItem.path);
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
				const res = await executeWithRateLimitRetry(
					() =>
						executeRecipeForFile(
							app,
							plugin,
							abstractFile,
							recipeId,
							latestState.recipeOptions,
							{
								skipIfAlreadyHasTarget: latestState.scopeConfig.skipIfAlreadyHasTarget,
								minContentLength: latestState.scopeConfig.minContentLength,
								excludedPaths: getActiveProject()?.ragExcludedPaths ?? [],
							},
							ac.signal,
						),
					{
						signal: ac.signal,
						waitMs: rateLimitRetryWaitMs,
						onCountdownTick: (remainSec) => {
							patchBatchState({ rateLimitCountdownSec: remainSec });
						},
					},
				);

				if (ac.signal.aborted) break;

				if (res.proposed) {
					const stagedRawContent =
						res.proposed.beforeContent ?? (await app.vault.read(abstractFile));
					if (ac.signal.aborted) break;
					runStaged++;
					updateBatchQueueItem(qItem.path, {
						status: 'staged',
						selected: true,
						proposed: res.proposed,
						stagedRawContent,
						tokensUsed: res.tokensUsed,
						skipReason: undefined,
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
						skipReason: res.skipReason,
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
		// 재실행된 후속 런(activeRunSeq 증가)이나 리셋된 상태(idle)를 이전 finally가 덮어쓰지 않도록 세대·활성 상태를 함께 검증합니다.
		if (runSeq === activeRunSeq) {
			const currentRunState = getBatchState().runState;
			if (currentRunState === 'running' || currentRunState === 'paused') {
				patchBatchState({
					runState: 'completed',
					rateLimitCountdownSec: null,
				});
			}
		}

		// 사용자가 직접 중단하지 않고 정상 종료된 경우 결과 요약 Notice 표시
		if (runSeq === activeRunSeq && !ac.signal.aborted && runStaged + runSkipped + runFailed > 0) {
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

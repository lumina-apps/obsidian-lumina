/**
 * batchApplyService.ts
 *
 * Batch Studio의 개별/일괄 제안 적용, 거절/복원, 외부 수정 충돌 검증,
 * 중복 적용 방지 가드 및 스냅샷 히스토리 기록 서비스.
 */

import { App, Notice, TFile } from 'obsidian';
import {
	addBatchHistoryEntry,
	appendSnapshotsToHistoryEntry,
	getBatchState,
	patchBatchState,
	setBatchSelectedPath,
	updateBatchQueueItem,
} from '../../core/store/batchStore';
import {
	canUseFeature,
	canUseProFeature,
	FREE_MAX_BATCH_FILES,
} from '../../core/store/entitlementStore';
import { getActiveProject } from '../../core/store/projectStore';
import { debugLogger } from '../../shared/debugLogger';
import { t } from '../../shared/locales/helpers';
import type {
	BatchProposedChange,
	BatchRecipeId,
	BatchSnapshotEntry,
} from '../../shared/types/batch.types';
import { normalizeError } from '../../shared/utils/errorUtils';
import { formatLlmError } from '../../shared/utils/llmErrorFormatter';
import { requestProUpgrade } from '../../shared/utils/proUpgradeModal';
import { applyProposedToFile } from './batchApplyHelper';
import { findNextStagedPath } from './batchRunUtils';

/** 현재 파일 적용(수락/일괄 수락) 진행 중인 동기 중복 실행 가드 */
import { generateUUID } from '../../shared/utils/uuid';
const inFlightApplyPaths = new Set<string>();
let isBulkApplying = false;

function syncApplyingStoreState(): void {
	patchBatchState({
		isApplying: isBulkApplying || inFlightApplyPaths.size > 0,
		applyingPaths: Array.from(inFlightApplyPaths),
	});
}

/** 제안된 변경 내용을 실제 마크다운 파일에 기록 */
async function applyProposedWithCurrentOptions(
	app: App,
	file: TFile,
	proposed: BatchProposedChange,
) {
	const state = getBatchState();
	return applyProposedToFile(app, file, proposed, {
		conflictPolicy: state.recipeOptions.moveConfig?.conflictPolicy ?? 'rename-suffix',
		createFolderIfMissing: state.recipeOptions.moveConfig?.createFolderIfMissing ?? true,
		excludedPaths: getActiveProject()?.ragExcludedPaths ?? [],
	});
}

/** 반영된 원본 스냅샷을 현재 배치 세션 히스토리에 누적하거나 새 히스토리 항목을 생성 */
function recordSnapshotsToHistory(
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
	const nextId = generateUUID();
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

/**
 * 지정한 노트 1건의 제안을 실제 파일에 즉시 적용하고, 다음 'staged' 노트로 포커스를 자동 이동합니다.
 */
export async function applySingleBatchItem(app: App, path: string): Promise<boolean> {
	if (!canUseFeature('batch-studio')) return false;
	if (isBulkApplying || inFlightApplyPaths.has(path)) return false;
	const state = getBatchState();
	const item = state.queue.find((q) => q.path === path);
	if (!item || item.status !== 'staged' || !item.proposed) return false;

	const abstractFile = app.vault.getAbstractFileByPath(item.path);
	if (!(abstractFile instanceof TFile)) {
		const notFoundMsg = t('batchStudio.inspector.fileNotFoundError', { path: item.path });
		updateBatchQueueItem(item.path, {
			status: 'failed',
			selected: false,
			errorMessage: notFoundMsg,
		});
		new Notice(
			t('batchStudio.inspector.applySingleFailedNotice', {
				name: item.basename,
				error: notFoundMsg,
			}),
		);
		return false;
	}

	inFlightApplyPaths.add(item.path);
	syncApplyingStoreState();
	try {
		const originalRawContent = await app.vault.read(abstractFile);
		// 순수 이동(move)은 본문을 덮어쓰지 않으므로, 이전 파일 이동에 따른 Obsidian 자동 링크 갱신을 충돌로 오탐하지 않도록 본문 일치 검사를 생략합니다.
		if (item.proposed.kind !== 'move') {
			const expectedRawContent = item.stagedRawContent ?? item.proposed.beforeContent;
			if (expectedRawContent !== undefined && originalRawContent !== expectedRawContent) {
				const conflictMsg = t('batchStudio.inspector.conflictError', { path: item.path });
				debugLogger.logWarn('batch', conflictMsg);
				updateBatchQueueItem(item.path, {
					status: 'failed',
					selected: false,
					errorMessage: conflictMsg,
				});
				new Notice(conflictMsg);
				return false;
			}
		}
		const applyRes = await applyProposedWithCurrentOptions(app, abstractFile, item.proposed);

		// 이동 레시피에서 스테이징 후 충돌 + skip 정책으로 실제 이동이 생략된 경우 skipped 처리
		if (item.proposed.kind === 'move' && !applyRes.moved) {
			updateBatchQueueItem(item.path, {
				status: 'skipped',
				selected: false,
				skipReason: 'target-exists',
				appliedMoveToPath: undefined,
			});
			new Notice(t('batchStudio.inspector.applySingleSkippedNotice', { name: item.basename }));
			const nextPath = findNextStagedPath(getBatchState().queue, item.path);
			if (nextPath) {
				setBatchSelectedPath(nextPath);
			}
			return false;
		}

		recordSnapshotsToHistory(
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

		const nextPath = findNextStagedPath(getBatchState().queue, item.path);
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
		new Notice(
			t('batchStudio.inspector.applySingleFailedNotice', {
				name: item.basename,
				error: msg,
			}),
		);
		return false;
	} finally {
		inFlightApplyPaths.delete(item.path);
		syncApplyingStoreState();
	}
}

/**
 * 지정한 노트 1건의 제안을 거절하고, 다음 'staged' 노트로 포커스를 자동 이동합니다.
 */
export function rejectSingleBatchItem(path: string): void {
	if (isBulkApplying || inFlightApplyPaths.has(path)) return;
	const item = getBatchState().queue.find((q) => q.path === path);
	if (!item || item.status !== 'staged') return;

	updateBatchQueueItem(item.path, { status: 'rejected', selected: false });
	const nextPath = findNextStagedPath(getBatchState().queue, path);
	if (nextPath) {
		setBatchSelectedPath(nextPath);
	}
}

/**
 * 거절('rejected')한 노트를 다시 검수 대기('staged') 상태로 되돌립니다.
 */
export function restoreRejectedBatchItem(path: string): void {
	const item = getBatchState().queue.find((q) => q.path === path);
	if (!item || item.status !== 'rejected' || !item.proposed) return;

	updateBatchQueueItem(path, { status: 'staged', selected: true });
}

/**
 * 체크박스로 선택된 모든 'staged' 노트의 변경사항을 일괄 반영하고 스냅샷 히스토리에 기록합니다.
 */
export async function applyAllSelectedStagedBatchItems(app: App): Promise<number> {
	if (!canUseFeature('batch-studio')) return 0;
	if (isBulkApplying || inFlightApplyPaths.size > 0) return 0;
	const state = getBatchState();
	const targets = state.queue.filter(
		(item) => item.status === 'staged' && item.selected && item.proposed,
	);
	// 무료 티어도 허용 한도(5건) 내에서는 원클릭 일괄 수락 + 롤백 스냅샷 기록을 허용합니다.
	if (!canUseProFeature('batch-studio') && targets.length > FREE_MAX_BATCH_FILES) {
		const reasonMessage = t('proUpgrade.contextBatchBulkAccept', { count: targets.length });
		requestProUpgrade(app, {
			focusFeature: 'batch-studio',
			reasonMessage,
		});
		return 0;
	}
	if (targets.length === 0) return 0;

	isBulkApplying = true;
	syncApplyingStoreState();
	const snapshots: BatchSnapshotEntry[] = [];
	let conflictCount = 0;
	let skippedCount = 0;
	let failedCount = 0;
	try {
		for (const item of targets) {
			if (!item.proposed) continue;
			const abstractFile = app.vault.getAbstractFileByPath(item.path);
			if (!(abstractFile instanceof TFile)) {
				failedCount++;
				updateBatchQueueItem(item.path, {
					status: 'failed',
					selected: false,
					errorMessage: t('batchStudio.inspector.fileNotFoundError', { path: item.path }),
				});
				continue;
			}

			inFlightApplyPaths.add(item.path);
			syncApplyingStoreState();
			try {
				const originalRawContent = await app.vault.read(abstractFile);
				// 순수 이동(move)은 본문을 덮어쓰지 않으므로, 이전 파일 이동에 따른 Obsidian 자동 링크 갱신을 충돌로 오탐하지 않도록 본문 일치 검사를 생략합니다.
				if (item.proposed.kind !== 'move') {
					const expectedRawContent = item.stagedRawContent ?? item.proposed.beforeContent;
					if (expectedRawContent !== undefined && originalRawContent !== expectedRawContent) {
						conflictCount++;
						const conflictMsg = t('batchStudio.inspector.conflictError', { path: item.path });
						debugLogger.logWarn('batch', conflictMsg);
						updateBatchQueueItem(item.path, {
							status: 'failed',
							selected: false,
							errorMessage: conflictMsg,
						});
						continue;
					}
				}
				const applyRes = await applyProposedWithCurrentOptions(app, abstractFile, item.proposed);
				// 이동 레시피에서 스테이징 후 충돌 + skip 정책으로 실제 이동이 생략된 경우 skipped 처리
				if (item.proposed.kind === 'move' && !applyRes.moved) {
					skippedCount++;
					updateBatchQueueItem(item.path, {
						status: 'skipped',
						selected: false,
						skipReason: 'target-exists',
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
				failedCount++;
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

		const issueCount = conflictCount + skippedCount + failedCount;
		if (snapshots.length > 0) {
			recordSnapshotsToHistory(
				snapshots,
				state.activeRunRecipeId ?? state.activeRecipeId,
			);
			if (issueCount === 0) {
				new Notice(t('batchStudio.inspector.applySuccessBatch', { count: snapshots.length }));
			} else {
				new Notice(
					t('batchStudio.inspector.applyBatchSummaryWithIssues', {
						applied: snapshots.length,
						conflict: conflictCount,
						skipped: skippedCount,
						failed: failedCount,
					}),
				);
			}
		} else if (issueCount > 0) {
			new Notice(
				t('batchStudio.inspector.applyBatchNoneApplied', {
					conflict: conflictCount,
					skipped: skippedCount,
					failed: failedCount,
				}),
			);
		}

		return snapshots.length;
	} finally {
		isBulkApplying = false;
		syncApplyingStoreState();
	}
}

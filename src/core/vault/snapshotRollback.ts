/**
 * snapshotRollback.ts
 *
 * 배치/건강검진 히스토리 스냅샷 기반 볼트 파일 일괄 복원(Rollback) 헬퍼.
 * - 새로 생성된 파일(created) 휴지통 삭제 처리
 * - 휴지통 삭제(trashed) 파일 재생성 및 경로 충돌 가드
 * - 폴더 이동(movedToPath/movedFromPath) 파일 원위치 복구 및 충돌 가드
 * - 일반 본문(vault.modify) 원본 내용 복원
 */

import { App, Notice, TFile } from 'obsidian';
import { debugLogger } from '../../shared/debugLogger';
import { t } from '../../shared/locales/helpers';
import type { BatchSnapshotEntry } from '../../shared/types/batch.types';
import { normalizeError } from '../../shared/utils/errorUtils';
import { ensureFolderExists } from '../../shared/utils/fileUtils';
import {
	getBatchState,
	markBatchHistoryRolledBack,
	patchBatchState,
	updateBatchQueueItem,
} from '../store/batchStore';
import { canUseFeature } from '../store/entitlementStore';

/**
 * 스냅샷 목록을 순회하며 볼트 파일을 원래 상태로 복원하고 복원된 파일 수를 반환합니다.
 * 복합 트랜잭션의 역순 복원을 보장하기 위해 역순으로 순회합니다.
 */
export async function restoreBatchSnapshots(
	app: App,
	snapshots: readonly BatchSnapshotEntry[],
	currentQueuePaths: ReadonlySet<string>,
	onRestoredQueueItem: (path: string) => void,
): Promise<number> {
	let restored = 0;

	// 복합 작업(병합 + 백링크 수정 + 아카이브 이동 등)의 의존 순서를 보존하기 위해 역순 복원
	for (let i = snapshots.length - 1; i >= 0; i--) {
		const snap = snapshots[i];

		if (snap.created) {
			try {
				const existing = app.vault.getAbstractFileByPath(snap.path);
				if (existing instanceof TFile) {
					await app.fileManager.trashFile(existing);
					restored++;
				}
			} catch (err) {
				debugLogger.logError(
					'batch',
					normalizeError(err, `Rollback failed for created ${snap.path}: ${err}`),
				);
			}
			continue;
		}

		if (snap.trashed) {
			try {
				const existing = app.vault.getAbstractFileByPath(snap.path);
				if (existing) {
					debugLogger.logWarn(
						'batch',
						`Rollback skipped trashed file: path already exists at ${snap.path}`,
					);
					continue;
				}
				await ensureFolderExists(app, snap.path);
				await app.vault.create(snap.path, snap.originalRawContent);
				restored++;
			} catch (err) {
				debugLogger.logError(
					'batch',
					normalizeError(err, `Rollback failed for trashed ${snap.path}: ${err}`),
				);
			}
			continue;
		}

		const lookupPath = snap.movedToPath ?? snap.path;
		const abstractFile = app.vault.getAbstractFileByPath(lookupPath);
		if (!(abstractFile instanceof TFile)) continue;

		try {
			let targetFile: TFile = abstractFile;
			if (snap.movedToPath && snap.movedFromPath && snap.movedToPath !== snap.movedFromPath) {
				const occupied = app.vault.getAbstractFileByPath(snap.movedFromPath);
				if (occupied && occupied !== abstractFile) {
					debugLogger.logWarn(
						'batch',
						`Rollback skipped move: target already exists at ${snap.movedFromPath}`,
					);
					continue;
				}
				await ensureFolderExists(app, snap.movedFromPath);
				if (snap.skipLinkUpdateOnRollback && typeof app.vault?.rename === 'function') {
					// 백링크까지 스냅샷에 포함된 복합 트랜잭션은 롤백 시 자동 링크 갱신을 건너뛰고 경로만 복구
					await app.vault.rename(abstractFile, snap.movedFromPath);
				} else {
					await app.fileManager.renameFile(abstractFile, snap.movedFromPath);
				}
				const movedBack = app.vault.getAbstractFileByPath(snap.movedFromPath);
				if (movedBack instanceof TFile) {
					targetFile = movedBack;
				}
			}

			if (snap.movedToPath) {
				const currentContent = await app.vault.read(targetFile);
				if (currentContent !== snap.originalRawContent) {
					await app.vault.modify(targetFile, snap.originalRawContent);
				}
			} else {
				await app.vault.modify(targetFile, snap.originalRawContent);
			}

			restored++;
			if (currentQueuePaths.has(snap.path)) {
				onRestoredQueueItem(snap.path);
			}
		} catch (err) {
			debugLogger.logError(
				'batch',
				normalizeError(err, `Rollback failed for ${snap.path}: ${err}`),
			);
		}
	}

	return restored;
}

/**
 * 동일 히스토리 ID가 두 뷰(Vault Health / Batch Studio)에서 동시에 롤백되지 않도록 막는 실행 중 잠금 집합.
 */
const inFlightRollbackIds = new Set<string>();

/**
 * 히스토리 ID를 기준으로 스냅샷을 복원하고 공용 히스토리 상태 및 알림을 갱신합니다.
 * Batch Studio와 Vault Health 뷰 양쪽에서 공용으로 호출합니다.
 */
export async function rollbackHistoryEntryById(app: App, historyId: string): Promise<number> {
	if (!canUseFeature('batch-studio') && !canUseFeature('vault-health')) return 0;
	if (inFlightRollbackIds.has(historyId)) return 0;

	const state = getBatchState();
	const entry = state.history.find((h) => h.id === historyId);
	if (!entry || entry.rolledBack || entry.snapshots.length === 0) {
		new Notice(t('batchStudio.history.snapshotsMissing'));
		return 0;
	}

	inFlightRollbackIds.add(historyId);
	try {
		const currentQueuePaths = new Set(state.queue.map((q) => q.path));
		const restored = await restoreBatchSnapshots(
			app,
			entry.snapshots,
			currentQueuePaths,
			(path) => {
				const item = getBatchState().queue.find((q) => q.path === path);
				if (item?.status === 'applied') {
					updateBatchQueueItem(path, {
						status: 'staged',
						selected: true,
						appliedMoveToPath: undefined,
					});
				}
			},
		);

		// 충돌 또는 파일 누락으로 1건도 복원하지 못한 경우 완료 잠금을 하지 않고 재시도 가능하게 유지합니다.
		if (restored === 0) {
			new Notice(t('batchStudio.history.rollbackNoneRestored'));
			return 0;
		}

		markBatchHistoryRolledBack(historyId);
		if (getBatchState().activeRunHistoryId === historyId) {
			patchBatchState({ activeRunHistoryId: null });
		}
		new Notice(t('batchStudio.history.rollbackDone', { count: restored }));
		return restored;
	} finally {
		inFlightRollbackIds.delete(historyId);
	}
}

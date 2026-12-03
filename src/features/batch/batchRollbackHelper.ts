/**
 * batchRollbackHelper.ts
 *
 * 배치 히스토리 스냅샷 기반 볼트 파일 일괄 복원(Rollback) 헬퍼.
 * - 휴지통 삭제(trashed) 파일 재생성 및 경로 충돌 가드
 * - 폴더 이동(movedToPath/movedFromPath) 파일 원위치 복구 및 충돌 가드
 * - 일반 본문(vault.modify) 원본 내용 복원
 */

import { App, TFile } from 'obsidian';
import { debugLogger } from '../../shared/debugLogger';
import type { BatchSnapshotEntry } from '../../shared/types/batch.types';
import { normalizeError } from '../../shared/utils/errorUtils';
import { ensureFolderExists } from '../../shared/utils/fileUtils';

/**
 * 스냅샷 목록을 순회하며 볼트 파일을 원래 상태로 복원하고 복원된 파일 수를 반환합니다.
 */
export async function restoreBatchSnapshots(
	app: App,
	snapshots: readonly BatchSnapshotEntry[],
	currentQueuePaths: ReadonlySet<string>,
	onRestoredQueueItem: (path: string) => void,
): Promise<number> {
	let restored = 0;

	for (const snap of snapshots) {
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
				await app.fileManager.renameFile(abstractFile, snap.movedFromPath);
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

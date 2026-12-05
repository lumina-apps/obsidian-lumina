/**
 * batchRollbackHelper.ts
 *
 * 하위 호환용 재노출(Re-export) 모듈.
 * 실제 구현은 `src/core/vault/snapshotRollback.ts`로 승격되었습니다.
 */

export {
	restoreBatchSnapshots,
	rollbackHistoryEntryById,
} from '../../core/vault/snapshotRollback';

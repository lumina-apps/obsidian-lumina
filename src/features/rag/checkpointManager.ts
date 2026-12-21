/**
 * 인덱싱 체크포인트 복원 및 저장 로직을 통합합니다.
 */

import { App, TFile } from 'obsidian';
import {
	loadIndex,
	saveIndex,
	saveCheckpoint,
	loadCheckpoint,
	deleteCheckpoint,
} from './indexPersistence';
import type { ParentChunk, ChildChunk, ChunkConfig } from '../../shared/types/rag.types';
import { setIndexingStatus, setTotalFiles, resumedFromCheckpoint } from '../../core/store/ragStore';
import { debugLogger } from '../../shared/debugLogger';

/** 체크포인트 저장 간격 (파일 수) */
const CHECKPOINT_INTERVAL = 500;

export function getCheckpointInterval(totalFiles: number): number {
	if (totalFiles <= 50) return 10;
	if (totalFiles <= 200) return 50;
	return CHECKPOINT_INTERVAL;
}

const EMPTY_PATHS: string[] = [];

export interface RestoreResult {
	filesToProcess: TFile[];
	alreadyProcessed: number;
	indexRestored: boolean;
	startedAt: number;
	processedPaths: string[];
}

export async function restoreFromCheckpoint(
	app: App,
	modelName: string,
	totalFiles: TFile[],
	clearOnFullReindex: boolean,
	projectId: string,
	loadedChunkCount?: number,
): Promise<RestoreResult> {
	let checkpoint = await loadCheckpoint(app, projectId);
	const loadResult = loadedChunkCount !== undefined
		? null
		: await loadIndex(app, modelName, projectId);

	if (loadResult?.needsFullReindex) {
		if (checkpoint) await deleteCheckpoint(app, projectId);
		return { filesToProcess: totalFiles, alreadyProcessed: 0, indexRestored: false, startedAt: Date.now(), processedPaths: EMPTY_PATHS };
	}

	const existingChunkCount = loadedChunkCount ?? (loadResult?.chunks.length ?? 0);

	// 100% 완료된 체크포인트가 남아있는 경우(Windows 파일락 등) 무시하고 삭제
	if (checkpoint && checkpoint.totalFiles > 0 && checkpoint.processedPaths.length >= checkpoint.totalFiles) {
		await deleteCheckpoint(app, projectId);
		// 체크포인트가 없는 것과 동일하게 처리하기 위해 변수 초기화
		checkpoint = null;
	}

	if (checkpoint) {
		const currentPathSet = new Set(totalFiles.map(f => f.path));
		// 디스크에서 삭제된 파일(고스트 경로) 필터링
		const validProcessedPaths = checkpoint.processedPaths.filter(p => currentPathSet.has(p));

		// 전체 재색인 모드에서 파일 수 불일치하거나 유효한 파일이 없는 경우 체크포인트 폐기
		if ((clearOnFullReindex && checkpoint.totalFiles !== totalFiles.length) || validProcessedPaths.length === 0) {
			await deleteCheckpoint(app, projectId);
			checkpoint = null;
		} else {
			const validProcessedSet = new Set(validProcessedPaths);
			const filesToProcess = totalFiles.filter(f => !validProcessedSet.has(f.path));
			const alreadyProcessed = totalFiles.length - filesToProcess.length;

			if (filesToProcess.length === 0) {
				if (totalFiles.length === 0 || existingChunkCount > 0) {
					setIndexingStatus('ready', { totalFiles: totalFiles.length, processedFiles: totalFiles.length });
					await deleteCheckpoint(app, projectId);
					return { filesToProcess: [], alreadyProcessed: totalFiles.length, indexRestored: true, startedAt: checkpoint.startedAt, processedPaths: validProcessedPaths };
				}
				await deleteCheckpoint(app, projectId);
				setTotalFiles(totalFiles.length);
				return { filesToProcess: totalFiles, alreadyProcessed: 0, indexRestored: false, startedAt: Date.now(), processedPaths: EMPTY_PATHS };
			}

			resumedFromCheckpoint.set(true);
			setTotalFiles(totalFiles.length, alreadyProcessed, checkpoint.startedAt);
			return { filesToProcess, alreadyProcessed, indexRestored: true, startedAt: checkpoint.startedAt, processedPaths: validProcessedPaths };
		}
	}

	if (checkpoint) await deleteCheckpoint(app, projectId);

	if (clearOnFullReindex) {
		setTotalFiles(totalFiles.length);
		return { filesToProcess: totalFiles, alreadyProcessed: 0, indexRestored: false, startedAt: Date.now(), processedPaths: EMPTY_PATHS };
	}

	setTotalFiles(totalFiles.length);
	return { filesToProcess: totalFiles, alreadyProcessed: 0, indexRestored: existingChunkCount > 0, startedAt: Date.now(), processedPaths: EMPTY_PATHS };
}

export interface CheckpointSaveContext {
	processedPaths: string[];
	totalFiles: number;
	startedAt: number;
	lastCheckpointAt: number;
	checkpointInterval: number;
	checkpointSaves?: number;
}

export interface IndexPersistContext {
	modelName: string;
	chunks: ParentChunk[];
	childChunks: ChildChunk[];
	fileMtimes: Record<string, number>;
	fileHashes: Record<string, number>;
	projectId: string;
	/** 인덱싱 당시 청킹 파라미터 (전달 시 index.json에 함께 저장) */
	chunkConfig?: ChunkConfig;
}

export async function saveCheckpointIfNeeded(
	app: App,
	ctx: CheckpointSaveContext,
	persistIndexCtx?: IndexPersistContext,
	persistIndexInterval: number = 1,
): Promise<number> {
	const accumulated = ctx.processedPaths.length - ctx.lastCheckpointAt;
	if (accumulated < ctx.checkpointInterval) {
		return ctx.lastCheckpointAt;
	}

	const newLastCheckpoint = ctx.processedPaths.length;

	if (persistIndexCtx) {
		await saveCheckpoint(app, ctx.processedPaths, ctx.totalFiles, ctx.startedAt, persistIndexCtx.projectId);

		const saves = (ctx.checkpointSaves ?? 0) + 1;
		ctx.checkpointSaves = saves;
		if (saves % persistIndexInterval === 0) {
			try {
				if (persistIndexCtx.chunkConfig !== undefined) {
					await saveIndex(
						app,
						persistIndexCtx.modelName,
						persistIndexCtx.chunks,
						persistIndexCtx.childChunks,
						persistIndexCtx.fileMtimes,
						persistIndexCtx.fileHashes,
						persistIndexCtx.projectId,
						persistIndexCtx.chunkConfig,
					);
				} else {
					await saveIndex(
						app,
						persistIndexCtx.modelName,
						persistIndexCtx.chunks,
						persistIndexCtx.childChunks,
						persistIndexCtx.fileMtimes,
						persistIndexCtx.fileHashes,
						persistIndexCtx.projectId,
					);
				}
			} catch (err) {
				// 중간 체크포인트 저장 실패는 경고만 남기고 인덱싱을 계속 진행 (최종 persist()에서 엄격 검증)
				debugLogger.logWarn('rag', `중간 인덱스 저장 실패 (계속 진행): ${err}`);
			}
		}
	}

	return newLastCheckpoint;
}

/**
 * 저장 간격과 무관하게 아직 기록되지 않은 처리 완료 경로를 즉시 체크포인트에 저장합니다.
 * 치명적 임베딩 오류 등으로 중단되기 직전에 성공 분량을 보존하기 위해 사용합니다.
 */
export async function flushCheckpoint(
	app: App,
	ctx: CheckpointSaveContext,
	persistIndexCtx?: IndexPersistContext,
): Promise<number> {
	if (ctx.processedPaths.length <= ctx.lastCheckpointAt) {
		return ctx.lastCheckpointAt;
	}

	if (persistIndexCtx) {
		await saveCheckpoint(app, ctx.processedPaths, ctx.totalFiles, ctx.startedAt, persistIndexCtx.projectId);
	}

	return ctx.processedPaths.length;
}
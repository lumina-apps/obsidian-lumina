/**
 * 파일 목록을 읽고 청킹 → 임베딩하는 실제 처리 파이프라인입니다.
 */

import { App, Notice, Platform, TFile } from 'obsidian';
import type { ParentChunk, ChildChunk, EmbedFn, ParseBinaryFn, MarkdownFilterOptions } from '../../shared/types/rag.types';
import { t } from '../../shared/locales/helpers';
import { readAndPrepareFile } from './fileProcessor';
import { incrementProcessed, incrementProcessedBy } from '../../core/store/ragStore';
import { debugLogger } from '../../shared/debugLogger';
import { normalizeError } from '../../shared/utils/errorUtils';
import {
	saveCheckpointIfNeeded,
	flushCheckpoint,
	getCheckpointInterval,
	type CheckpointSaveContext,
	type IndexPersistContext,
} from './checkpointManager';
import type { OramaStore } from './oramaStore';
import type { EmbeddingStore } from './embeddingStore';

const CHUNK_EMBED_BATCH = 512;
const SMALL_VAULT_THRESHOLD = 50;
const MAX_CONSECUTIVE_EMBED_FAILURES = 3;

interface EmbedErrorTracker {
	consecutiveFailures: number;
	hasShownNotice: boolean;
}

function isFatalEmbedError(err: unknown): boolean {
	const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
	return (
		msg.includes('401') ||
		msg.includes('403') ||
		msg.includes('invalid_api_key') ||
		msg.includes('invalid api key') ||
		msg.includes('insufficient_quota') ||
		msg.includes('quota exceeded') ||
		msg.includes('unauthorized')
	);
}

function getChunkEmbedText(chunk: ChildChunk): string {
	return chunk.contextPrefix ? `${chunk.contextPrefix}\n${chunk.text}` : chunk.text;
}

function validateAndAssignEmbeddings(childChunks: ChildChunk[], embeddings: number[][]): void {
	if (!Array.isArray(embeddings) || embeddings.length < childChunks.length) {
		throw new Error(`임베딩 개수 불일치 (요청: ${childChunks.length}, 응답: ${embeddings?.length ?? 0})`);
	}
	for (let j = 0; j < childChunks.length; j++) {
		const emb = embeddings[j];
		if (!emb || emb.length === 0) {
			throw new Error(`빈 임베딩 벡터 반환 (index: ${j})`);
		}
		childChunks[j].embedding = new Float32Array(emb);
	}
}

export interface ProcessContext {
	app: App;
	embedFn: EmbedFn;
	parseBinaryFn: ParseBinaryFn;
	parentChunkSize: number;
	parentChunkOverlap: number;
	childChunkSize: number;
	childChunkOverlap: number;
	modelName: string;
	projectId: string;
	parentChunks: ParentChunk[];
	childChunks: ChildChunk[];
	oramaStore: OramaStore;
	indexedPaths: Set<string>;
	fileMtimes: Record<string, number>;
	fileHashes: Record<string, number>;
	getIsDestroyed: () => boolean;
	getCurrentProcessId: () => number;
	/** 클라우드 임베딩 등 진행 중인 네트워크 요청 중단용 시그널 */
	signal?: AbortSignal;
	persistCache?: () => Promise<void>;
	cachePersistCheckpointInterval?: number;
	/** vault 전체 파일 수 (체크포인트 totalFiles 용) */
	totalFileCount: number;
	embeddingStore?: EmbeddingStore;
	filterOptions?: MarkdownFilterOptions;
	/** 문서 임베딩 완료 직후 호출되어 Centroid 캐시를 갱신하고 인메모리 청크 벡터 해제를 허용하는 콜백 */
	onDocumentEmbedded?: (path: string, chunks: ChildChunk[]) => void;
	/** 문서 청크 삭제 시 호출되어 Centroid 캐시를 정리하는 콜백 */
	onDocumentRemoved?: (path: string) => void;
}

export async function processFiles(files: TFile[], ctx: ProcessContext, startedAt: number, initialProcessedPaths: string[] = []): Promise<void> {
	const fileCount = files.length;
	// 모바일 환경에서는 동시 파일 읽기 및 메모리 피크를 줄이기 위해 동시성을 4로 제한
	const maxReadConcurrency = typeof Platform !== 'undefined' && Platform?.isMobile ? 4 : 32;
	const readConcurrency = fileCount <= SMALL_VAULT_THRESHOLD ? 1 : maxReadConcurrency;

	const processedPaths: string[] = [...initialProcessedPaths];
	const ckptTotal = ctx.totalFileCount > 0 ? ctx.totalFileCount : fileCount;
	const initialCount = initialProcessedPaths.length;

	const checkpointCtx: CheckpointSaveContext = {
		processedPaths, totalFiles: ckptTotal, startedAt,
		lastCheckpointAt: initialCount, checkpointInterval: getCheckpointInterval(ckptTotal), checkpointSaves: 0,
	};

	const persistIndexCtx: IndexPersistContext = {
		modelName: ctx.modelName, chunks: ctx.parentChunks, childChunks: ctx.childChunks,
		fileMtimes: ctx.fileMtimes, fileHashes: ctx.fileHashes, projectId: ctx.projectId,
	};

	const processId = ctx.getCurrentProcessId();
	const checkCancel = () => ctx.getIsDestroyed() || ctx.getCurrentProcessId() !== processId;

	if (readConcurrency === 1) {
		await processSequential(files, ctx, processedPaths, checkpointCtx, persistIndexCtx, checkCancel);
	} else {
		await processBatched(files, readConcurrency, ctx, processedPaths, checkpointCtx, persistIndexCtx, checkCancel);
	}
}

/**
 * 지정된 경로 집합에 해당하는 기존 청크를 인플레이스 O(N) 컴팩션으로 제거하고
 * Orama/EmbeddingStore/Centroid 캐시를 일괄 정리합니다.
 */
async function removePathsChunks(paths: ReadonlySet<string>, ctx: ProcessContext): Promise<void> {
	if (paths.size === 0) return;

	let parentWrite = 0;
	for (let i = 0; i < ctx.parentChunks.length; i++) {
		const chunk = ctx.parentChunks[i];
		if (!paths.has(chunk.path)) {
			ctx.parentChunks[parentWrite++] = chunk;
		}
	}
	ctx.parentChunks.length = parentWrite;

	const idsToRemove: string[] = [];
	let childWrite = 0;
	for (let i = 0; i < ctx.childChunks.length; i++) {
		const chunk = ctx.childChunks[i];
		if (paths.has(chunk.path)) {
			idsToRemove.push(chunk.id);
		} else {
			ctx.childChunks[childWrite++] = chunk;
		}
	}
	ctx.childChunks.length = childWrite;

	if (idsToRemove.length > 0) {
		await ctx.oramaStore.deleteByIds(idsToRemove);
		if (ctx.embeddingStore) {
			try {
				await ctx.embeddingStore.deleteEmbeddings(idsToRemove);
			} catch (err) {
				const pathsLabel = Array.from(paths).join(', ');
				debugLogger.logWarn('rag', `Failed to delete old embeddings for ${pathsLabel}: ${err}`);
			}
		}
	}
	if (ctx.onDocumentRemoved) {
		for (const p of paths) {
			ctx.onDocumentRemoved(p);
		}
	}
}

/** 단일 경로 청크 제거 헬퍼 */
async function removePathChunks(path: string, ctx: ProcessContext): Promise<void> {
	await removePathsChunks(new Set([path]), ctx);
}

/**
 * 하위 청크 목록을 CHUNK_EMBED_BATCH 단위로 안전하게 분할 임베딩합니다.
 * 순차 모드(대형 PDF 1개)에서도 API/메모리 제한 초과를 방지합니다.
 */
async function embedChildChunksInBatches(
	childChunks: ChildChunk[],
	ctx: ProcessContext,
	checkCancel: () => boolean,
): Promise<boolean> {
	for (let i = 0; i < childChunks.length; i += CHUNK_EMBED_BATCH) {
		if (checkCancel()) return false;
		const batch = childChunks.slice(i, i + CHUNK_EMBED_BATCH);
		const embeddings = await ctx.embedFn(batch.map(getChunkEmbedText), ctx.signal);
		if (checkCancel()) return false;
		validateAndAssignEmbeddings(batch, embeddings);
	}
	return !checkCancel();
}

/**
 * 임베딩이 완료된(또는 본문만 있는) 파일 묶음을 기존 청크와 교체하고
 * Orama, EmbeddingStore, Centroid 캐시, 인메모리 메타데이터에 일괄 반영합니다.
 */
async function commitEmbeddedFiles(
	files: readonly TFile[],
	hashes: readonly number[],
	parentChunks: ParentChunk[],
	childChunks: ChildChunk[],
	ctx: ProcessContext,
	persistIndexCtx: IndexPersistContext,
	processedPaths: string[],
	isBatch: boolean,
): Promise<void> {
	const pathsToReplace = new Set(files.map(f => f.path));
	await removePathsChunks(pathsToReplace, ctx);
	for (const p of pathsToReplace) {
		ctx.indexedPaths.delete(p);
	}

	if (childChunks.length > 0) {
		await ctx.oramaStore.insertChunks(childChunks);
		if (ctx.embeddingStore) {
			const label = isBatch ? 'Batch' : 'Incremental';
			await ctx.embeddingStore.storeEmbeddings(childChunks).catch((e) => {
				debugLogger.logWarn('rag', `${label} storeEmbeddings failed: ${e}`);
			});
		}
		if (ctx.onDocumentEmbedded) {
			if (files.length === 1) {
				ctx.onDocumentEmbedded(files[0].path, childChunks);
			} else {
				const byPath = new Map<string, ChildChunk[]>();
				for (const c of childChunks) {
					let list = byPath.get(c.path);
					if (!list) {
						list = [];
						byPath.set(c.path, list);
					}
					list.push(c);
				}
				for (const [docPath, docChunks] of byPath.entries()) {
					ctx.onDocumentEmbedded(docPath, docChunks);
				}
			}
			for (const c of childChunks) {
				c.embedding = undefined;
			}
		}
	}

	ctx.parentChunks.push(...parentChunks);
	ctx.childChunks.push(...childChunks);

	persistIndexCtx.chunks = ctx.parentChunks;
	persistIndexCtx.childChunks = ctx.childChunks;

	for (let i = 0; i < files.length; i++) {
		const file = files[i];
		ctx.indexedPaths.add(file.path);
		ctx.fileHashes[file.path] = hashes[i];
		ctx.fileMtimes[file.path] = file.stat.mtime;
		processedPaths.push(file.path);
	}
}

/**
 * 임베딩 실패를 공통 처리합니다.
 * - 취소/AbortError이면 `{ aborted: true }`를 반환
 * - 치명적 오류이거나 연속 실패 임계치 도달 시 진행분을 체크포인트/캐시에 플러시 후 예외 재전파
 */
async function handleEmbedFailure(
	embedErr: unknown,
	tracker: EmbedErrorTracker,
	ctx: ProcessContext,
	checkpointCtx: CheckpointSaveContext,
	persistIndexCtx: IndexPersistContext,
	checkCancel: () => boolean,
	logLabel: string,
): Promise<{ aborted: boolean }> {
	if (checkCancel() || (embedErr instanceof Error && embedErr.name === 'AbortError')) {
		return { aborted: true };
	}
	const errMsg = embedErr instanceof Error ? embedErr.message : String(embedErr);
	debugLogger.logError('rag', normalizeError(embedErr, logLabel));
	if (!tracker.hasShownNotice) {
		tracker.hasShownNotice = true;
		new Notice(t('settings.rag.init.indexFail', { error: errMsg }));
	}
	tracker.consecutiveFailures++;
	if (isFatalEmbedError(embedErr) || tracker.consecutiveFailures >= MAX_CONSECUTIVE_EMBED_FAILURES) {
		// 중단 직전까지 성공한 진행분을 체크포인트/캐시에 보존한 뒤 예외를 전파해 'error' 상태 유지
		const prevLast = checkpointCtx.lastCheckpointAt;
		checkpointCtx.lastCheckpointAt = await flushCheckpoint(ctx.app, checkpointCtx, persistIndexCtx);
		if (checkpointCtx.lastCheckpointAt > prevLast && ctx.persistCache) {
			void ctx.persistCache().catch(() => {});
		}
		throw embedErr;
	}
	return { aborted: false };
}

/** 필요 시 체크포인트를 저장하고 실제로 갱신된 경우 임베딩 디스크 캐시도 플러시합니다. */
async function saveCheckpointAndCache(
	ctx: ProcessContext,
	checkpointCtx: CheckpointSaveContext,
	persistIndexCtx: IndexPersistContext,
): Promise<void> {
	const prevLast = checkpointCtx.lastCheckpointAt;
	checkpointCtx.lastCheckpointAt = await saveCheckpointIfNeeded(
		ctx.app,
		checkpointCtx,
		persistIndexCtx,
		ctx.cachePersistCheckpointInterval ?? 1,
	);
	if (checkpointCtx.lastCheckpointAt > prevLast && ctx.persistCache) {
		void ctx.persistCache().catch(() => {});
	}
}

async function processSequential(
	files: TFile[], ctx: ProcessContext, processedPaths: string[],
	checkpointCtx: CheckpointSaveContext, persistIndexCtx: IndexPersistContext,
	checkCancel: () => boolean,
): Promise<void> {
	const tracker: EmbedErrorTracker = { consecutiveFailures: 0, hasShownNotice: false };
	let fatalEmbedError: unknown = null;

	for (const file of files) {
		if (checkCancel()) return;
		try {
			const result = await readAndPrepareFile(file, ctx.app, ctx.parseBinaryFn,
				ctx.parentChunkSize, ctx.parentChunkOverlap, ctx.childChunkSize, ctx.childChunkOverlap,
				ctx.fileHashes, ctx.indexedPaths, ctx.filterOptions);

			if (result.skip) {
				ctx.fileMtimes[file.path] = file.stat.mtime;
				processedPaths.push(file.path);
			} else if (result.parentChunks.length === 0 && result.childChunks.length === 0) {
				await removePathChunks(file.path, ctx);
				ctx.indexedPaths.delete(file.path);
				delete ctx.fileHashes[file.path];
				ctx.fileMtimes[file.path] = file.stat.mtime;
				processedPaths.push(file.path);
			} else {
				try {
					if (result.childChunks.length > 0) {
						const ok = await embedChildChunksInBatches(result.childChunks, ctx, checkCancel);
						if (!ok) return;
					}

					// 임베딩 성공 후에 기존 청크를 교체 (실패 시 기존 인덱스 데이터 보존)
					await commitEmbeddedFiles(
						[file],
						[result.contentHash],
						result.parentChunks,
						result.childChunks,
						ctx,
						persistIndexCtx,
						processedPaths,
						false,
					);
					tracker.consecutiveFailures = 0;
				} catch (embedErr: unknown) {
					try {
						const res = await handleEmbedFailure(
							embedErr,
							tracker,
							ctx,
							checkpointCtx,
							persistIndexCtx,
							checkCancel,
							`임베딩 실패: ${file.path}`,
						);
						if (res.aborted) return;
					} catch (fatalErr: unknown) {
						fatalEmbedError = fatalErr;
						throw fatalErr;
					}
				}
			}
			incrementProcessed();
			await saveCheckpointAndCache(ctx, checkpointCtx, persistIndexCtx);
		} catch (err) {
			if (fatalEmbedError !== null) {
				throw err;
			}
			debugLogger.logError('rag', normalizeError(err, `파일 인덱싱 실패: ${file.path}`));
			incrementProcessed();
		}
	}

	if (processedPaths.length > checkpointCtx.lastCheckpointAt) {
		await saveCheckpointAndCache(ctx, checkpointCtx, persistIndexCtx);
	}
}

async function processBatched(
	files: TFile[], readConcurrency: number, ctx: ProcessContext, processedPaths: string[],
	checkpointCtx: CheckpointSaveContext, persistIndexCtx: IndexPersistContext,
	checkCancel: () => boolean,
): Promise<void> {
	const tracker: EmbedErrorTracker = { consecutiveFailures: 0, hasShownNotice: false };

	for (let batchStart = 0; batchStart < files.length; batchStart += readConcurrency) {
		if (checkCancel()) return;
		const fileBatch = files.slice(batchStart, batchStart + readConcurrency);

		const readResults = await Promise.allSettled(fileBatch.map(file =>
			readAndPrepareFile(file, ctx.app, ctx.parseBinaryFn,
				ctx.parentChunkSize, ctx.parentChunkOverlap, ctx.childChunkSize, ctx.childChunkOverlap,
				ctx.fileHashes, ctx.indexedPaths, ctx.filterOptions)));

		const toEmbedFiles: TFile[] = [];
		const toEmbedParentChunks: ParentChunk[] = [];
		const toEmbedChildChunks: ChildChunk[] = [];
		const toEmbedHashes: number[] = [];
		let skipCount = 0;

		for (let i = 0; i < fileBatch.length; i++) {
			const file = fileBatch[i];
			const result = readResults[i];
			if (result.status === 'rejected') {
				debugLogger.logError('rag', normalizeError(result.reason, `파일 읽기/파싱 실패: ${file.path}`));
				skipCount++;
			} else {
				const { parentChunks, childChunks, contentHash, skip } = result.value;
				if (skip) {
					ctx.fileMtimes[file.path] = file.stat.mtime;
					processedPaths.push(file.path);
					skipCount++;
				} else if (parentChunks.length === 0 && childChunks.length === 0) {
					await removePathChunks(file.path, ctx);
					ctx.indexedPaths.delete(file.path);
					delete ctx.fileHashes[file.path];
					ctx.fileMtimes[file.path] = file.stat.mtime;
					processedPaths.push(file.path);
					skipCount++;
				} else {
					toEmbedFiles.push(file);
					toEmbedParentChunks.push(...parentChunks);
					toEmbedChildChunks.push(...childChunks);
					toEmbedHashes.push(contentHash);
				}
			}
		}

		if (toEmbedChildChunks.length > 0 && !checkCancel()) {
			try {
				const ok = await embedChildChunksInBatches(toEmbedChildChunks, ctx, checkCancel);
				if (!ok) return;

				// 임베딩 성공 후 기존 청크 교체
				await commitEmbeddedFiles(
					toEmbedFiles,
					toEmbedHashes,
					toEmbedParentChunks,
					toEmbedChildChunks,
					ctx,
					persistIndexCtx,
					processedPaths,
					true,
				);
				tracker.consecutiveFailures = 0;
			} catch (embedErr: unknown) {
				const res = await handleEmbedFailure(
					embedErr,
					tracker,
					ctx,
					checkpointCtx,
					persistIndexCtx,
					checkCancel,
					'배치 임베딩 실패',
				);
				if (res.aborted) return;
			}
		} else if (toEmbedParentChunks.length > 0 && !checkCancel()) {
			await commitEmbeddedFiles(
				toEmbedFiles,
				toEmbedHashes,
				toEmbedParentChunks,
				[],
				ctx,
				persistIndexCtx,
				processedPaths,
				true,
			);
		}

		if (checkCancel()) return;

		const filesDoneThisBatch = skipCount + toEmbedFiles.length;
		incrementProcessedBy(filesDoneThisBatch);

		await saveCheckpointAndCache(ctx, checkpointCtx, persistIndexCtx);
	}

	if (processedPaths.length > checkpointCtx.lastCheckpointAt) {
		await saveCheckpointAndCache(ctx, checkpointCtx, persistIndexCtx);
	}
}

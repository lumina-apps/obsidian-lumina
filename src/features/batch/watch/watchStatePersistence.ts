/**
 * watchStatePersistence.ts
 *
 * 폴더 자동감시(Auto-Watch) 검토 대기열(stagedItems)과 활동 로그(activityLog)의 디스크 영속화 담당.
 * - `${configDir}/plugins/lumina/storage/batch_watch_state.json`에 직렬 쓰기 큐로 저장
 * - 재시작 시 복원하며 볼트에 더 이상 존재하지 않는 파일의 유령 대기 항목을 자동 정리
 * - 손상된 JSON 안전 무시 및 항목 수/용량 상한 절삭으로 안정성 보장
 */

import { TFile, normalizePath, type App } from 'obsidian';
import { debugLogger } from '../../../shared/debugLogger';
import type {
	WatchActivityLogEntry,
	WatchActivityStatus,
	WatchStagedItem,
} from '../../../shared/types/batchWatch.types';
import { normalizeError } from '../../../shared/utils/errorUtils';

/** 플러그인 스토리지 상대 경로 (RAG/Health 캐시와 동일 위치) */
const STORAGE_SUBPATH = 'plugins/lumina/storage';
const WATCH_STATE_FILENAME = 'batch_watch_state.json';

/** 영속 포맷 스키마 버전 */
export const WATCH_STATE_CACHE_VERSION = 1;
/** 디스크에 저장할 최대 검토 대기 항목 수 */
export const MAX_PERSISTED_STAGED_ITEMS = 100;
/** 디스크에 저장할 최대 활동 로그 수 */
export const MAX_PERSISTED_ACTIVITY_LOG = 100;
/** 직렬화 JSON 최대 바이트 크기 (4MB) */
export const MAX_PERSISTED_BYTES = 4 * 1024 * 1024;

/** 유효한 활동 로그 상태 집합 */
const VALID_ACTIVITY_STATUSES: ReadonlySet<string> = new Set<WatchActivityStatus>([
	'staged',
	'applied',
	'moved',
	'skipped',
	'failed',
	'burst-paused',
	'daily-cap',
]);

/** 디스크에 저장되는 자동감시 상태 JSON 구조 */
export interface PersistedBatchWatchState {
	version: number;
	savedAt: number;
	stagedItems: WatchStagedItem[];
	activityLog: WatchActivityLogEntry[];
}

/** 로드 결과 (유령 항목 정리 건수 포함) */
export interface LoadedBatchWatchState {
	stagedItems: WatchStagedItem[];
	activityLog: WatchActivityLogEntry[];
	prunedCount: number;
}

/** 경로별 직렬 쓰기 큐 (동시 write 경합 방지) */
const writeQueues = new Map<string, Promise<void>>();

/** 자동감시 상태 캐시 파일의 볼트 내 상대 경로를 반환합니다. */
export function getWatchStateCachePath(app: App): string {
	const configDir = app.vault?.configDir || '.obsidian';
	return normalizePath(`${configDir}/${STORAGE_SUBPATH}/${WATCH_STATE_FILENAME}`);
}

function getByteLength(text: string): number {
	if (typeof TextEncoder !== 'undefined') {
		return new TextEncoder().encode(text).length;
	}
	return text.length * 2;
}

function isValidStagedItem(value: unknown): value is WatchStagedItem {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
	const item = value as Partial<WatchStagedItem>;
	return (
		typeof item.id === 'string' &&
		item.id.length > 0 &&
		typeof item.ruleId === 'string' &&
		typeof item.ruleName === 'string' &&
		typeof item.path === 'string' &&
		item.path.length > 0 &&
		typeof item.basename === 'string' &&
		typeof item.createdAt === 'number' &&
		Number.isFinite(item.createdAt) &&
		Array.isArray(item.steps)
	);
}

function isValidActivityLogEntry(value: unknown): value is WatchActivityLogEntry {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
	const entry = value as Partial<WatchActivityLogEntry>;
	return (
		typeof entry.id === 'string' &&
		entry.id.length > 0 &&
		typeof entry.timestamp === 'number' &&
		Number.isFinite(entry.timestamp) &&
		typeof entry.ruleId === 'string' &&
		typeof entry.ruleName === 'string' &&
		typeof entry.path === 'string' &&
		typeof entry.status === 'string' &&
		VALID_ACTIVITY_STATUSES.has(entry.status)
	);
}

async function ensureParentDirectories(
	adapter: NonNullable<App['vault']['adapter']>,
	dirPath: string,
): Promise<void> {
	if (typeof adapter.exists !== 'function' || typeof adapter.mkdir !== 'function') {
		return;
	}
	const segments = normalizePath(dirPath).split('/').filter(Boolean);
	let current = '';
	for (const seg of segments) {
		current = current ? `${current}/${seg}` : seg;
		if (!(await adapter.exists(current))) {
			await adapter.mkdir(current);
		}
	}
}

/**
 * 디스크 캐시 파일에서 자동감시 검토 대기열과 활동 로그를 복원합니다.
 * 파일이 없거나 손상되었거나 adapter를 지원하지 않는 환경이면 null을 반환합니다.
 */
export async function loadPersistedWatchState(app: App): Promise<LoadedBatchWatchState | null> {
	const adapter = app.vault?.adapter;
	if (!adapter || typeof adapter.exists !== 'function' || typeof adapter.read !== 'function') {
		return null;
	}

	const cachePath = getWatchStateCachePath(app);
	try {
		if (!(await adapter.exists(cachePath))) {
			return null;
		}
		const raw = await adapter.read(cachePath);
		const parsed = JSON.parse(raw) as Partial<PersistedBatchWatchState>;
		if (!parsed || typeof parsed !== 'object' || parsed.version !== WATCH_STATE_CACHE_VERSION) {
			return null;
		}

		const rawStaged = Array.isArray(parsed.stagedItems) ? parsed.stagedItems : [];
		const validStaged = rawStaged.filter(isValidStagedItem);
		const existingStaged: WatchStagedItem[] = [];
		let prunedCount = rawStaged.length - validStaged.length;

		for (const item of validStaged) {
			const normPath = normalizePath(item.path);
			const abstractFile = app.vault?.getAbstractFileByPath?.(normPath);
			if (abstractFile instanceof TFile) {
				existingStaged.push({ ...item, path: normPath });
			} else {
				// 볼트에서 삭제/이동된 파일의 유령 대기 항목 자동 정리
				prunedCount++;
			}
		}

		const rawLogs = Array.isArray(parsed.activityLog) ? parsed.activityLog : [];
		const validLogs = rawLogs
			.filter(isValidActivityLogEntry)
			.sort((a, b) => b.timestamp - a.timestamp)
			.slice(0, MAX_PERSISTED_ACTIVITY_LOG);

		return {
			stagedItems: existingStaged.slice(0, MAX_PERSISTED_STAGED_ITEMS),
			activityLog: validLogs,
			prunedCount,
		};
	} catch (err) {
		debugLogger.logWarn(
			'batch_watch',
			`Failed to load watch state cache (${cachePath}): ${normalizeError(err, String(err))}`,
		);
		return null;
	}
}

/**
 * 용량 상한(MAX_PERSISTED_BYTES)을 초과하지 않도록 오래된 검토 대기 항목부터 절삭해 직렬화합니다.
 */
function serializeWithSizeLimit(
	stagedItems: readonly WatchStagedItem[],
	activityLog: readonly WatchActivityLogEntry[],
): string {
	const trimmedStaged = stagedItems.slice(0, MAX_PERSISTED_STAGED_ITEMS);
	const trimmedLogs = activityLog.slice(0, MAX_PERSISTED_ACTIVITY_LOG);
	const savedAt = Date.now();

	let currentStaged = trimmedStaged;
	let payload: PersistedBatchWatchState = {
		version: WATCH_STATE_CACHE_VERSION,
		savedAt,
		stagedItems: currentStaged,
		activityLog: trimmedLogs,
	};
	let serialized = JSON.stringify(payload);

	while (currentStaged.length > 0 && getByteLength(serialized) > MAX_PERSISTED_BYTES) {
		// 최신 항목은 배열 앞쪽에 위치하므로 뒤쪽(오래된 항목)부터 제거
		currentStaged = currentStaged.slice(0, currentStaged.length - 1);
		payload = {
			version: WATCH_STATE_CACHE_VERSION,
			savedAt,
			stagedItems: currentStaged,
			activityLog: trimmedLogs,
		};
		serialized = JSON.stringify(payload);
	}

	return serialized;
}

/**
 * 자동감시 검토 대기열과 활동 로그를 디스크 캐시에 직렬 큐로 안전하게 저장합니다.
 * 빈 배열도 기록해 삭제/처리 완료한 항목이 재시작 시 되살아나지 않도록 보장합니다.
 */
export function savePersistedWatchState(
	app: App,
	stagedItems: readonly WatchStagedItem[],
	activityLog: readonly WatchActivityLogEntry[],
): Promise<void> {
	const adapter = app.vault?.adapter;
	if (!adapter || typeof adapter.write !== 'function') {
		return Promise.resolve();
	}

	const cachePath = getWatchStateCachePath(app);
	const configDir = app.vault?.configDir || '.obsidian';
	const storageDirPath = normalizePath(`${configDir}/${STORAGE_SUBPATH}`);
	const serialized = serializeWithSizeLimit(stagedItems, activityLog);

	const previous = writeQueues.get(cachePath) ?? Promise.resolve();
	const next = previous
		.catch(() => {
			// 이전 쓰기 실패가 후속 저장을 막지 않도록 무시
		})
		.then(async () => {
			try {
				await ensureParentDirectories(adapter, storageDirPath);
				if (typeof adapter.rename === 'function') {
					const tmpPath = `${cachePath}.tmp`;
					await adapter.write(tmpPath, serialized);
					if (
						typeof adapter.exists === 'function' &&
						typeof adapter.remove === 'function' &&
						(await adapter.exists(cachePath))
					) {
						try {
							await adapter.remove(cachePath);
						} catch {
							// rename 직전 기존 파일 삭제 실패 무시
						}
					}
					await adapter.rename(tmpPath, cachePath);
				} else {
					await adapter.write(cachePath, serialized);
				}
			} catch (err) {
				debugLogger.logError(
					'batch_watch',
					normalizeError(err, `Failed to save watch state cache: ${err}`),
				);
			}
		});

	writeQueues.set(cachePath, next);
	return next.finally(() => {
		if (writeQueues.get(cachePath) === next) {
			writeQueues.delete(cachePath);
		}
	});
}

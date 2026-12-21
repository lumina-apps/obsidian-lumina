/**
 * 턴별 첨부파일 스냅샷 인메모리 LRU 캐시 및 과거 턴 첨부 복원/중복 제외 유틸리티.
 * 프리픽스 캐시 안정성을 위해 이전 턴에 읽은 텍스트 첨부 스냅샷을 보존하고,
 * mtime 일치 시 현재 턴 중복 읽기를 생략하며 폴백 복구용 본문을 함께 반환합니다.
 */

import { Notice, type App } from 'obsidian';
import { get } from 'svelte/store';
import type LuminaPlugin from '../../../main';
import { t } from '../../../shared/locales/helpers';
import type { ContextAttachment, UIChatMessage } from '../../../shared/types/chat.types';
import { getChatCacheSessionKey, summaryUpToMessageId } from '../../../core/store/chatStore';
import type { DedupedAttachmentFallback } from '../promptBuilder';
import { ChatAttachmentHandler, IMAGE_EXTENSIONS } from './ChatAttachmentHandler';

/** 과거 턴 첨부 스냅샷 누적 최대 글자 수 */
const MAX_HISTORY_ATTACHMENT_CHARS = 30_000;
/** 인메모리 세션별 턴 첨부 스냅샷 캐시 최대 세션 수 */
const MAX_CACHED_SESSIONS = 5;
/** 세션당 캐시할 최대 턴 스냅샷 수 */
const MAX_CACHED_TURNS_PER_SESSION = 10;
/** 캐시 엔트리당 저장 텍스트 상한 (상한 초과 여부 감지를 위해 +1 보존) */
const MAX_CACHED_SNAPSHOT_CHARS = MAX_HISTORY_ATTACHMENT_CHARS + 1;

interface TurnAttachmentSnapshot {
	keySignature: string;
	text: string;
	fileMtimes: Record<string, number>;
}

const sessionTurnAttachmentCache = new Map<string, Map<string, TurnAttachmentSnapshot>>();

/** 인메모리 턴 첨부 스냅샷 캐시를 비웁니다 (테스트 격리 및 정리용). */
export function clearTurnAttachmentSnapshotCache(): void {
	sessionTurnAttachmentCache.clear();
}

/** 세션별 턴 첨부 스냅샷 캐시 Map을 LRU 순서로 조회/생성합니다. */
function getOrCreateSessionAttachmentCache(sessionKey: string): Map<string, TurnAttachmentSnapshot> {
	const existing = sessionTurnAttachmentCache.get(sessionKey);
	if (existing) {
		// 최근 접근 세션을 뒤로 이동시켜 단순 LRU 유지
		sessionTurnAttachmentCache.delete(sessionKey);
		sessionTurnAttachmentCache.set(sessionKey, existing);
		return existing;
	}
	const created = new Map<string, TurnAttachmentSnapshot>();
	sessionTurnAttachmentCache.set(sessionKey, created);
	if (sessionTurnAttachmentCache.size > MAX_CACHED_SESSIONS) {
		const oldestKey = sessionTurnAttachmentCache.keys().next().value;
		if (oldestKey !== undefined) {
			sessionTurnAttachmentCache.delete(oldestKey);
		}
	}
	return created;
}

/** 세션 캐시에 턴 스냅샷을 길이 상한/LRU 엔트리 상한을 지켜 저장합니다. */
function setTurnSnapshot(
	sessionCache: Map<string, TurnAttachmentSnapshot>,
	turnId: string,
	snapshot: TurnAttachmentSnapshot,
): void {
	const boundedText =
		snapshot.text.length > MAX_CACHED_SNAPSHOT_CHARS
			? snapshot.text.slice(0, MAX_CACHED_SNAPSHOT_CHARS)
			: snapshot.text;
	sessionCache.delete(turnId);
	sessionCache.set(turnId, {
		keySignature: snapshot.keySignature,
		text: boundedText,
		fileMtimes: snapshot.fileMtimes,
	});
	if (sessionCache.size > MAX_CACHED_TURNS_PER_SESSION) {
		const oldestTurnId = sessionCache.keys().next().value;
		if (oldestTurnId !== undefined) {
			sessionCache.delete(oldestTurnId);
		}
	}
}

/** 히스토리 턴 스냅샷 복원/캐시 대상(비이미지 텍스트 계열 첨부)인지 판별합니다. */
function isHistoryEligibleAttachment(att: ContextAttachment): boolean {
	if (
		att.type !== 'file' &&
		att.type !== 'active_note' &&
		att.type !== 'selection' &&
		att.type !== 'external_file' &&
		att.type !== 'canvas'
	) {
		return false;
	}
	// 세션 저장 시 content가 제거된 과거 스냅샷 첨부는 현재 에디터 선택 영역 폴백 및 반복 파싱 실패를 막기 위해 제외
	if ((att.type === 'selection' || att.type === 'external_file') && !att.content?.trim()) {
		return false;
	}
	const ext = (att.path || att.name).split('.').pop()?.toLowerCase() ?? '';
	if (IMAGE_EXTENSIONS.has(ext) || att.content?.startsWith('data:image/')) {
		return false;
	}
	return true;
}

/** file과 active_note를 동일 파일 키로 정규화합니다. */
function getHistoryAttachmentKey(att: ContextAttachment): string {
	if (att.type === 'file' || att.type === 'active_note') {
		return `file:${att.path || att.name}`;
	}
	return `${att.type}:${att.path || att.name}`;
}

/** 볼트 파일 기반 첨부의 현재 mtime을 안전하게 조회합니다(테스트 partial mock 호환). */
function getVaultAttachmentMtime(app: App, att: ContextAttachment): number | undefined {
	if (att.type !== 'file' && att.type !== 'active_note' && att.type !== 'canvas') {
		return undefined;
	}
	if (!att.path) {
		return undefined;
	}
	const file = app.vault?.getAbstractFileByPath?.(att.path);
	const mtime = (file as { stat?: { mtime?: number } } | null | undefined)?.stat?.mtime;
	return typeof mtime === 'number' && Number.isFinite(mtime) ? mtime : undefined;
}

/** 첨부 목록의 현재 볼트 파일 mtime 맵을 수집합니다. */
function collectAttachmentMtimes(app: App, atts: readonly ContextAttachment[]): Record<string, number> {
	const mtimes: Record<string, number> = {};
	for (const att of atts) {
		const mtime = getVaultAttachmentMtime(app, att);
		if (mtime !== undefined) {
			mtimes[getHistoryAttachmentKey(att)] = mtime;
		}
	}
	return mtimes;
}

/** 턴 첨부 스냅샷 복원/수집 입력 파라미터 */
export interface ResolveTurnAttachmentsParams {
	plugin: LuminaPlugin;
	history: UIChatMessage[];
	attachmentsForDirectRead: ContextAttachment[];
	hasExplicitSummaryUpToMessageId: boolean;
	summaryUpToMessageId?: string;
	cacheSessionKey?: string;
	currentUserMessageId?: string;
	chatMemoryWindow?: {
		memoryMethod: LuminaPlugin['settings']['chat']['memoryMethod'];
		contextWindowTurns: number;
	};
}

/** 턴 첨부 스냅샷 복원/수집 결과 */
export interface ResolveTurnAttachmentsResult {
	effectiveHistory: UIChatMessage[];
	currentSummaryUpToId: string | undefined;
	attachmentContext: string;
	currentTurnAttachmentContext: string;
	historyTurnAttachmentContexts: Record<string, string>;
	dedupedCurrentAttachmentFallbacks: DedupedAttachmentFallback[];
	multimodalImages: string[];
	failedAttachments: string[];
	historyTextAttachments: ContextAttachment[];
}

/**
 * 최근 대화 턴(요약 이후 최대 3턴)의 텍스트 기반 첨부파일 컨텍스트를 턴별 스냅샷으로 수집/캐시하고,
 * 현재 턴 첨부와의 mtime 기반 중복 제외 및 탈락 복구 폴백 생성까지 일괄 수행합니다.
 */
export async function resolveTurnAttachments(
	params: ResolveTurnAttachmentsParams,
): Promise<ResolveTurnAttachmentsResult> {
	const {
		plugin,
		history,
		attachmentsForDirectRead,
		hasExplicitSummaryUpToMessageId,
		chatMemoryWindow,
	} = params;

	const currentSummaryUpToId = hasExplicitSummaryUpToMessageId
		? params.summaryUpToMessageId
		: get(summaryUpToMessageId);
	let effectiveHistory = history;
	if (currentSummaryUpToId) {
		const summaryIdx = history.findIndex(m => m.id === currentSummaryUpToId);
		if (summaryIdx !== -1) {
			effectiveHistory = history.slice(summaryIdx + 1);
		}
	}
	if (
		chatMemoryWindow?.memoryMethod === 'turns' &&
		chatMemoryWindow.contextWindowTurns > 0
	) {
		effectiveHistory = effectiveHistory
			.filter(m => m.role !== 'system')
			.slice(-chatMemoryWindow.contextWindowTurns * 2);
	}
	const recentUserTurns = effectiveHistory
		.filter(m => m.role === 'user' && !m.isContextSummary && m.attachments && m.attachments.length > 0)
		.slice(-3);

	// 현재 턴의 스냅샷 기반 첨부(selection, external_file)는 매 턴 내용이 달라지므로 과거 턴 구버전을 대체하도록 우선권 부여
	const currentSnapshotKeys = new Set<string>();
	for (const att of attachmentsForDirectRead) {
		if (att.type === 'selection' || att.type === 'external_file') {
			currentSnapshotKeys.add(`${att.type}:${att.path || att.name}`);
		}
	}

	const sessionKey = params.cacheSessionKey ?? getChatCacheSessionKey();
	const sessionCache = getOrCreateSessionAttachmentCache(sessionKey);

	const seenHistoryKeys = new Set<string>();
	const seenHistoryFileMtimes = new Map<string, number>();
	const seenHistoryTurnMeta = new Map<string, { turnId: string; isSoleAttachment: boolean }>();
	const historyTextAttachments: ContextAttachment[] = [];
	const historyTurnAttachmentContexts: Record<string, string> = {};
	const historyAttParts: string[] = [];
	let usedHistoryChars = 0;
	let historyWasTruncated = false;
	const historyFailedSet = new Set<string>();

	for (const turn of recentUserTurns) {
		const cachedTurn = sessionCache.get(turn.id);
		const turnAtts: ContextAttachment[] = [];
		const turnAttKeys: string[] = [];
		for (const att of turn.attachments ?? []) {
			if (!isHistoryEligibleAttachment(att)) {
				continue;
			}
			const key = getHistoryAttachmentKey(att);
			if (currentSnapshotKeys.has(key)) {
				continue;
			}
			const prevMtime = seenHistoryFileMtimes.get(key);
			const cachedMtime = cachedTurn?.fileMtimes[key];
			const hasNewerCachedSnapshot =
				cachedMtime !== undefined && prevMtime !== undefined && cachedMtime !== prevMtime;
			if (!seenHistoryKeys.has(key) || hasNewerCachedSnapshot) {
				turnAtts.push(att);
				turnAttKeys.push(key);
			}
		}

		if (turnAtts.length === 0) {
			continue;
		}

		// 누적 상한 도달 후에는 불필요한 디스크 읽기와 RAG excludePaths 오염을 막기 위해 즉시 중단
		if (usedHistoryChars >= MAX_HISTORY_ATTACHMENT_CHARS) {
			historyWasTruncated = true;
			break;
		}

		const keySignature = turnAttKeys.join('|');
		let turnAttText: string;
		let turnFileMtimes: Record<string, number>;
		if (cachedTurn && cachedTurn.keySignature === keySignature) {
			turnAttText = cachedTurn.text;
			turnFileMtimes = cachedTurn.fileMtimes;
		} else {
			const {
				attachmentContext: parsedTurnAtt,
				failedAttachments: turnFailed,
			} = await ChatAttachmentHandler.buildAttachmentContext(
				plugin.app,
				turnAtts,
				plugin,
				{ skipFolders: true },
			);
			for (const f of turnFailed ?? []) {
				historyFailedSet.add(f);
			}
			turnAttText = parsedTurnAtt.trim();
			turnFileMtimes = collectAttachmentMtimes(plugin.app, turnAtts);
			// 실패가 없는 정상 스냅샷만 캐시해 바이트 동일성을 유지하고 일시 오류 캐시 오염을 방지
			if (turnAttText.length > 0 && (!turnFailed || turnFailed.length === 0)) {
				setTurnSnapshot(sessionCache, turn.id, {
					keySignature,
					text: turnAttText,
					fileMtimes: turnFileMtimes,
				});
			}
		}

		if (!turnAttText) {
			continue;
		}

		for (let i = 0; i < turnAtts.length; i++) {
			const att = turnAtts[i];
			const key = turnAttKeys[i];
			if (!seenHistoryKeys.has(key)) {
				seenHistoryKeys.add(key);
				historyTextAttachments.push(att);
			}
			const snapshotMtime = turnFileMtimes[key];
			if (snapshotMtime !== undefined) {
				seenHistoryFileMtimes.set(key, snapshotMtime);
			}
			seenHistoryTurnMeta.set(key, {
				turnId: turn.id,
				isSoleAttachment: turnAtts.length === 1,
			});
		}

		if (usedHistoryChars + turnAttText.length > MAX_HISTORY_ATTACHMENT_CHARS) {
			historyWasTruncated = true;
			const remaining = MAX_HISTORY_ATTACHMENT_CHARS - usedHistoryChars;
			if (remaining > 0) {
				const truncated = turnAttText.slice(0, remaining) + '\n\n... (이전 턴 첨부 컨텍스트 일부 생략됨)';
				historyTurnAttachmentContexts[turn.id] = truncated;
				historyAttParts.push(truncated);
				usedHistoryChars = MAX_HISTORY_ATTACHMENT_CHARS;
			}
			break;
		}

		historyTurnAttachmentContexts[turn.id] = turnAttText;
		historyAttParts.push(turnAttText);
		usedHistoryChars += turnAttText.length;
	}

	const trimmedHistoryAtt = historyAttParts.join('\n\n');

	const dedupedCurrentEntries: Array<{
		sourceTurnId: string;
		isSoleAttachment: boolean;
		attachment: ContextAttachment;
	}> = [];
	// 과거 턴에 온전히 포함된 동일 버전(mtime 일치) 볼트 노트/캔버스만 중복 제외 (수정·잘림·실패·스냅샷은 현재 턴 유지)
	const currentAttachmentsToRead = attachmentsForDirectRead.filter(att => {
		if (att.type === 'selection' || att.type === 'external_file') {
			return true;
		}
		if (historyWasTruncated || historyFailedSet.has(att.name)) {
			return true;
		}
		const key = getHistoryAttachmentKey(att);
		if (!seenHistoryKeys.has(key)) {
			return true;
		}
		const prevMtime = seenHistoryFileMtimes.get(key);
		const currMtime = getVaultAttachmentMtime(plugin.app, att);
		const mtimeChanged = prevMtime !== undefined && currMtime !== undefined && currMtime !== prevMtime;
		if (!mtimeChanged) {
			const meta = seenHistoryTurnMeta.get(key);
			if (meta) {
				dedupedCurrentEntries.push({
					sourceTurnId: meta.turnId,
					isSoleAttachment: meta.isSoleAttachment,
					attachment: att,
				});
			}
			return false;
		}
		return true;
	});

	const dedupedCurrentAttachmentFallbacks: DedupedAttachmentFallback[] = [];
	for (const entry of dedupedCurrentEntries) {
		if (entry.isSoleAttachment) {
			const reusedText = historyTurnAttachmentContexts[entry.sourceTurnId]?.trim() ?? '';
			if (reusedText) {
				dedupedCurrentAttachmentFallbacks.push({
					sourceTurnId: entry.sourceTurnId,
					text: reusedText,
				});
			}
		} else {
			const { attachmentContext: singleAttText } = await ChatAttachmentHandler.buildAttachmentContext(
				plugin.app,
				[entry.attachment],
				plugin,
				{ skipFolders: false },
			);
			const trimmedSingle = singleAttText.trim();
			if (trimmedSingle) {
				dedupedCurrentAttachmentFallbacks.push({
					sourceTurnId: entry.sourceTurnId,
					text: trimmedSingle,
				});
			}
		}
	}

	const { attachmentContext: rawCurrentAtt, multimodalImages, failedAttachments } =
		await ChatAttachmentHandler.buildAttachmentContext(plugin.app, currentAttachmentsToRead, plugin, { skipFolders: false });

	if (failedAttachments && failedAttachments.length > 0) {
		new Notice(t('uiMessages.attachmentsSkipped', { files: failedAttachments.join(', ') }));
	}

	const currentTurnAttachmentContext = rawCurrentAtt.trim();
	// Turn 1 선캐싱: 현재 턴이 모두 히스토리 대상(비이미지)이고 실패가 없을 때 스냅샷을 저장해 다음 턴 재읽기와 변질 방지
	if (
		params.currentUserMessageId &&
		currentTurnAttachmentContext.length > 0 &&
		(!failedAttachments || failedAttachments.length === 0) &&
		currentAttachmentsToRead.length > 0 &&
		currentAttachmentsToRead.every(isHistoryEligibleAttachment)
	) {
		setTurnSnapshot(sessionCache, params.currentUserMessageId, {
			keySignature: currentAttachmentsToRead.map(getHistoryAttachmentKey).join('|'),
			text: currentTurnAttachmentContext,
			fileMtimes: collectAttachmentMtimes(plugin.app, currentAttachmentsToRead),
		});
	}
	const attachmentContext = [trimmedHistoryAtt, currentTurnAttachmentContext]
		.filter(Boolean)
		.join('\n\n');

	return {
		effectiveHistory,
		currentSummaryUpToId,
		attachmentContext,
		currentTurnAttachmentContext,
		historyTurnAttachmentContexts,
		dedupedCurrentAttachmentFallbacks,
		multimodalImages,
		failedAttachments: failedAttachments ?? [],
		historyTextAttachments,
	};
}

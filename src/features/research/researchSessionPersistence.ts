/**
 * researchSessionPersistence.ts
 *
 * 최근 딥리서치 세션(플랜 + EvidenceStore + 초안)을 플러그인 데이터 경로에 영속화합니다.
 * - 최근 10건 FIFO 유지
 * - 세션당 근거 본문 총량을 캡하여 JSON 비대화 방지
 */

import { normalizePath, type App } from 'obsidian';
import { debugLogger } from '../../shared/debugLogger';
import type {
	ResearchEvidenceItem,
	ResearchPersistedSession,
	ResearchSessionSummary,
} from '../../shared/types/research.types';
import { normalizeError } from '../../shared/utils/errorUtils';

export const MAX_PERSISTED_SESSIONS = 10;
const MAX_SESSION_EVIDENCE_CHARS = 250_000;
const SESSIONS_FILENAME = 'research-sessions.json';

interface SessionsEnvelope {
	version: 1;
	sessions: ResearchPersistedSession[];
}

function getSessionsFilePath(pluginDir?: string): string {
	const dir = pluginDir?.trim() || '.obsidian/plugins/obsidian-lumina';
	return normalizePath(`${dir}/${SESSIONS_FILENAME}`);
}

/**
 * 세션 내 근거 본문이 용량 상한을 넘지 않도록 균등 축약합니다.
 */
export function capSessionEvidenceSize(
	evidence: readonly ResearchEvidenceItem[],
	maxTotalChars: number = MAX_SESSION_EVIDENCE_CHARS,
): ResearchEvidenceItem[] {
	if (evidence.length === 0) return [];
	const total = evidence.reduce((sum, item) => sum + item.content.length, 0);
	if (total <= maxTotalChars) {
		return evidence.map((item) => ({ ...item, subQuestionIds: [...item.subQuestionIds] }));
	}
	const perItemBudget = Math.max(500, Math.floor(maxTotalChars / evidence.length));
	return evidence.map((item) => ({
		...item,
		subQuestionIds: [...item.subQuestionIds],
		content: item.content.length > perItemBudget
			? `${item.content.slice(0, perItemBudget)}…`
			: item.content,
	}));
}

/** 요약 목록으로 변환합니다. */
export function toSessionSummaries(sessions: readonly ResearchPersistedSession[]): ResearchSessionSummary[] {
	return sessions.map((s) => ({
		id: s.id,
		topic: s.topic,
		scope: s.scope,
		depth: s.depth,
		createdAt: s.createdAt,
		updatedAt: s.updatedAt,
		evidenceCount: s.evidence.length,
		savedPath: s.savedRecord?.filePath,
	}));
}

/**
 * 영속화된 리서치 세션 전체를 읽습니다.
 */
export async function loadResearchSessions(
	app: App,
	pluginDir?: string,
): Promise<ResearchPersistedSession[]> {
	const filePath = getSessionsFilePath(pluginDir);
	try {
		const exists = await app.vault.adapter.exists(filePath);
		if (!exists) return [];
		const raw = await app.vault.adapter.read(filePath);
		const parsed: unknown = JSON.parse(raw);
		if (!parsed || typeof parsed !== 'object') return [];
		const envelope = parsed as Partial<SessionsEnvelope>;
		if (!Array.isArray(envelope.sessions)) return [];
		return envelope.sessions.filter(
			(s): s is ResearchPersistedSession =>
				Boolean(s && typeof s === 'object' && typeof s.id === 'string' && typeof s.topic === 'string'),
		);
	} catch (err) {
		debugLogger.logWarn('research', `Failed to load research sessions: ${normalizeError(err).message}`);
		return [];
	}
}

async function writeSessionsEnvelope(
	app: App,
	sessions: ResearchPersistedSession[],
	pluginDir?: string,
): Promise<void> {
	const filePath = getSessionsFilePath(pluginDir);
	const envelope: SessionsEnvelope = {
		version: 1,
		sessions: sessions.slice(0, MAX_PERSISTED_SESSIONS),
	};
	await app.vault.adapter.write(filePath, JSON.stringify(envelope));
}

/**
 * 세션을 최신순으로 저장(또는 갱신)하고 최근 10건만 유지합니다.
 */
export async function saveResearchSession(
	app: App,
	session: ResearchPersistedSession,
	pluginDir?: string,
): Promise<ResearchPersistedSession[]> {
	try {
		const existing = await loadResearchSessions(app, pluginDir);
		const compactSession: ResearchPersistedSession = {
			...session,
			evidence: capSessionEvidenceSize(session.evidence),
			updatedAt: Date.now(),
		};
		const filtered = existing.filter((s) => s.id !== session.id);
		const next = [compactSession, ...filtered].slice(0, MAX_PERSISTED_SESSIONS);
		await writeSessionsEnvelope(app, next, pluginDir);
		return next;
	} catch (err) {
		debugLogger.logWarn('research', `Failed to save research session: ${normalizeError(err).message}`);
		return [];
	}
}

/**
 * 특정 세션을 삭제합니다.
 */
export async function deleteResearchSession(
	app: App,
	sessionId: string,
	pluginDir?: string,
): Promise<ResearchPersistedSession[]> {
	try {
		const existing = await loadResearchSessions(app, pluginDir);
		const next = existing.filter((s) => s.id !== sessionId);
		await writeSessionsEnvelope(app, next, pluginDir);
		return next;
	} catch (err) {
		debugLogger.logWarn('research', `Failed to delete research session: ${normalizeError(err).message}`);
		return [];
	}
}

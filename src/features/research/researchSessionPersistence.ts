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
export const MAX_MCP_PERSISTED_SESSIONS = 10;
const MAX_SESSION_EVIDENCE_CHARS = 250_000;
const SESSIONS_FILENAME = 'research-sessions.json';
const MCP_SESSIONS_FILENAME = 'research-mcp-sessions.json';

/** 파일 경로별 쓰기 직렬화 큐 (동시 저장 레이스 방지) */
const writeQueues = new Map<string, Promise<unknown>>();

function enqueueFileWrite<T>(filePath: string, task: () => Promise<T>): Promise<T> {
	const prev = writeQueues.get(filePath) ?? Promise.resolve();
	const next = prev.catch(() => undefined).then(task);
	const settled = next.then(() => undefined, () => undefined);
	writeQueues.set(filePath, settled);
	void settled.finally(() => {
		if (writeQueues.get(filePath) === settled) {
			writeQueues.delete(filePath);
		}
	});
	return next;
}

interface SessionsEnvelope {
	version: 1;
	sessions: ResearchPersistedSession[];
}

function getSessionsFilePath(app: App, pluginDir?: string, filename: string = SESSIONS_FILENAME): string {
	const dir = pluginDir?.trim() || `${app.vault.configDir}/plugins/obsidian-lumina`;
	return normalizePath(`${dir}/${filename}`);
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
		...(s.origin ? { origin: s.origin } : {}),
		topic: s.topic,
		scope: s.scope,
		depth: s.depth,
		createdAt: s.createdAt,
		updatedAt: s.updatedAt,
		evidenceCount: s.evidence.length,
		savedPath: s.savedRecord?.filePath,
	}));
}

async function readSessionsFile(
	app: App,
	filePath: string,
): Promise<ResearchPersistedSession[]> {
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
		debugLogger.logWarn('research', `Failed to load research sessions (${filePath}): ${normalizeError(err).message}`);
		return [];
	}
}

async function writeSessionsEnvelope(
	app: App,
	filePath: string,
	sessions: ResearchPersistedSession[],
	maxSessions: number,
): Promise<void> {
	const envelope: SessionsEnvelope = {
		version: 1,
		sessions: sessions.slice(0, maxSessions),
	};
	await app.vault.adapter.write(filePath, JSON.stringify(envelope));
}

/**
 * 영속화된 리서치 세션 전체를 읽습니다 (UI Studio 전용).
 */
export async function loadResearchSessions(
	app: App,
	pluginDir?: string,
): Promise<ResearchPersistedSession[]> {
	return readSessionsFile(app, getSessionsFilePath(app, pluginDir, SESSIONS_FILENAME));
}

/**
 * 세션을 최신순으로 저장(또는 갱신)하고 최근 10건만 유지합니다 (UI Studio 전용).
 */
export async function saveResearchSession(
	app: App,
	session: ResearchPersistedSession,
	pluginDir?: string,
): Promise<ResearchPersistedSession[]> {
	const filePath = getSessionsFilePath(app, pluginDir, SESSIONS_FILENAME);
	return enqueueFileWrite(filePath, async () => {
		try {
			const existing = await readSessionsFile(app, filePath);
			const prev = existing.find((s) => s.id === session.id);
			const compactSession: ResearchPersistedSession = {
				...session,
				evidence: capSessionEvidenceSize(session.evidence),
				// 기존 세션 갱신 시 최초 생성 시각을 보존합니다.
				createdAt: prev ? prev.createdAt : session.createdAt,
				updatedAt: Date.now(),
			};
			const filtered = existing.filter((s) => s.id !== session.id);
			const next = [compactSession, ...filtered].slice(0, MAX_PERSISTED_SESSIONS);
			await writeSessionsEnvelope(app, filePath, next, MAX_PERSISTED_SESSIONS);
			return next;
		} catch (err) {
			debugLogger.logWarn('research', `Failed to save research session: ${normalizeError(err).message}`);
			return [];
		}
	});
}

/**
 * 특정 세션을 삭제합니다 (UI Studio 전용).
 */
export async function deleteResearchSession(
	app: App,
	sessionId: string,
	pluginDir?: string,
): Promise<ResearchPersistedSession[]> {
	const filePath = getSessionsFilePath(app, pluginDir, SESSIONS_FILENAME);
	return enqueueFileWrite(filePath, async () => {
		try {
			const existing = await readSessionsFile(app, filePath);
			const next = existing.filter((s) => s.id !== sessionId);
			await writeSessionsEnvelope(app, filePath, next, MAX_PERSISTED_SESSIONS);
			return next;
		} catch (err) {
			debugLogger.logWarn('research', `Failed to delete research session: ${normalizeError(err).message}`);
			return [];
		}
	});
}

/**
 * MCP 전용 분리 저장소(`research-mcp-sessions.json`)의 세션 목록을 읽습니다.
 */
export async function loadMcpResearchSessions(
	app: App,
	pluginDir?: string,
): Promise<ResearchPersistedSession[]> {
	const sessions = await readSessionsFile(app, getSessionsFilePath(app, pluginDir, MCP_SESSIONS_FILENAME));
	return sessions.map((s) => ({ ...s, origin: 'mcp' as const }));
}

/**
 * MCP 실행 세션을 별도 파일(`research-mcp-sessions.json`)에 최신순으로 저장합니다 (최대 10건 FIFO).
 * UI Studio의 `research-sessions.json`을 덮어쓰거나 밀어내지 않습니다.
 */
export async function saveMcpResearchSession(
	app: App,
	session: ResearchPersistedSession,
	pluginDir?: string,
): Promise<ResearchPersistedSession[]> {
	const filePath = getSessionsFilePath(app, pluginDir, MCP_SESSIONS_FILENAME);
	return enqueueFileWrite(filePath, async () => {
		try {
			const existing = await readSessionsFile(app, filePath);
			const prev = existing.find((s) => s.id === session.id);
			const compactSession: ResearchPersistedSession = {
				...session,
				origin: 'mcp',
				evidence: capSessionEvidenceSize(session.evidence),
				createdAt: prev ? prev.createdAt : session.createdAt,
				updatedAt: Date.now(),
			};
			const filtered = existing.filter((s) => s.id !== session.id);
			const next = [compactSession, ...filtered].slice(0, MAX_MCP_PERSISTED_SESSIONS);
			await writeSessionsEnvelope(app, filePath, next, MAX_MCP_PERSISTED_SESSIONS);
			return next;
		} catch (err) {
			debugLogger.logWarn('research', `Failed to save MCP research session: ${normalizeError(err).message}`);
			return [];
		}
	});
}

/**
 * UI Studio 세션과 MCP 세션을 병합해 `updatedAt` 내림차순으로 반환합니다 (읽기 전용).
 */
export async function loadAllResearchSessionsMerged(
	app: App,
	pluginDir?: string,
): Promise<ResearchPersistedSession[]> {
	const [uiSessions, mcpSessions] = await Promise.all([
		loadResearchSessions(app, pluginDir),
		loadMcpResearchSessions(app, pluginDir),
	]);
	const byId = new Map<string, ResearchPersistedSession>();
	for (const s of uiSessions) {
		const normalized: ResearchPersistedSession = { ...s, origin: s.origin ?? 'ui' };
		byId.set(normalized.id, normalized);
	}
	for (const s of mcpSessions) {
		const prev = byId.get(s.id);
		if (!prev || s.updatedAt >= prev.updatedAt) {
			byId.set(s.id, { ...s, origin: 'mcp' });
		}
	}
	return Array.from(byId.values()).sort((a, b) => b.updatedAt - a.updatedAt);
}

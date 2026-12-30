import { describe, it, expect, vi } from 'vitest';
import type { App } from 'obsidian';
import type {
	ResearchEvidenceItem,
	ResearchPersistedSession,
} from '../../../shared/types/research.types';
import {
	MAX_MCP_PERSISTED_SESSIONS,
	MAX_PERSISTED_SESSIONS,
	capSessionEvidenceSize,
	deleteResearchSession,
	loadAllResearchSessionsMerged,
	loadMcpResearchSessions,
	loadResearchSessions,
	saveMcpResearchSession,
	saveResearchSession,
	toSessionSummaries,
} from '../researchSessionPersistence';

function createMemoryApp(initial?: Record<string, string>, configDir = '.obsidian') {
	const files = new Map<string, string>(Object.entries(initial ?? {}));
	const app = {
		vault: {
			configDir,
			adapter: {
				exists: vi.fn(async (p: string) => files.has(p)),
				read: vi.fn(async (p: string) => {
					const val = files.get(p);
					if (val === undefined) throw new Error(`ENOENT: ${p}`);
					return val;
				}),
				write: vi.fn(async (p: string, data: string) => {
					files.set(p, data);
				}),
			},
		},
	} as unknown as App;
	return { app, files };
}

function makeEvidence(id: string, contentLen = 10): ResearchEvidenceItem {
	return {
		id,
		sourceType: 'web',
		title: `Title ${id}`,
		snippet: 'snippet',
		content: 'x'.repeat(contentLen),
		extractStatus: 'full',
		subQuestionIds: ['q1'],
		selected: true,
	};
}

function makeSession(
	id: string,
	overrides?: Partial<ResearchPersistedSession>,
): ResearchPersistedSession {
	return {
		id,
		topic: `Topic ${id}`,
		scope: 'web',
		depth: 'quick',
		templateId: 'briefing',
		plan: null,
		evidence: [makeEvidence('E1')],
		draft: null,
		savedRecord: null,
		createdAt: 100,
		updatedAt: 100,
		...overrides,
	};
}

describe('researchSessionPersistence', () => {
	const DIR = '.obsidian/plugins/test-lumina';

	it('capSessionEvidenceSize가 빈 배열·상한 이내·상한 초과 케이스를 처리한다', () => {
		expect(capSessionEvidenceSize([])).toEqual([]);

		const small = [makeEvidence('E1', 50)];
		const smallOut = capSessionEvidenceSize(small, 1000);
		expect(smallOut[0].content).toHaveLength(50);
		expect(smallOut[0].subQuestionIds).not.toBe(small[0].subQuestionIds);

		const large = [makeEvidence('E1', 1200), makeEvidence('E2', 1200)];
		const capped = capSessionEvidenceSize(large, 1000);
		// 항목당 최소 500자 예산 + 말줄임표
		expect(capped[0].content.endsWith('…')).toBe(true);
		expect(capped[0].content.length).toBe(501);
	});

	it('toSessionSummaries가 origin 및 savedPath를 포함해 요약으로 변환한다', () => {
		const summaries = toSessionSummaries([
			makeSession('s1', {
				origin: 'mcp',
				savedRecord: { filePath: 'Research/S1.md', basename: 'S1', savedAt: 999 },
			}),
		]);
		expect(summaries).toEqual([
			{
				id: 's1',
				origin: 'mcp',
				topic: 'Topic s1',
				scope: 'web',
				depth: 'quick',
				createdAt: 100,
				updatedAt: 100,
				evidenceCount: 1,
				savedPath: 'Research/S1.md',
			},
		]);
	});

	it('UI 세션 저장·FIFO 10건 유지·동시 저장 직렬화·삭제를 수행한다', async () => {
		const { app } = createMemoryApp();

		await Promise.all(
			Array.from({ length: MAX_PERSISTED_SESSIONS + 3 }, (_, i) =>
				saveResearchSession(app, makeSession(`ui-${i}`), DIR),
			),
		);

		const loaded = await loadResearchSessions(app, DIR);
		expect(loaded).toHaveLength(MAX_PERSISTED_SESSIONS);
		expect(loaded.some((s) => s.id === 'ui-12')).toBe(true);

		const afterDelete = await deleteResearchSession(app, 'ui-12', DIR);
		expect(afterDelete.some((s) => s.id === 'ui-12')).toBe(false);
	});

	it('손상된 JSON 또는 쓰기 오류에도 안전하게 빈 배열을 반환한다', async () => {
		const { app, files } = createMemoryApp({
			[`${DIR}/research-sessions.json`]: '{broken json',
		});
		expect(await loadResearchSessions(app, DIR)).toEqual([]);

		// 배열이 아닌 envelope 방어
		files.set(`${DIR}/research-sessions.json`, JSON.stringify({ version: 1, sessions: 'nope' }));
		expect(await loadResearchSessions(app, DIR)).toEqual([]);

		// 쓰기 실패 방어
		vi.mocked(app.vault.adapter.write).mockRejectedValueOnce(new Error('disk full'));
		expect(await saveResearchSession(app, makeSession('fail'), DIR)).toEqual([]);

		vi.mocked(app.vault.adapter.write).mockRejectedValueOnce(new Error('disk full'));
		expect(await deleteResearchSession(app, 'fail', DIR)).toEqual([]);
	});

	it('MCP 세션 저장소가 UI와 분리되고 병합 조회 시 중복 ID는 최신 updatedAt을 우선한다', async () => {
		const { app } = createMemoryApp();

		for (let i = 0; i < MAX_MCP_PERSISTED_SESSIONS + 2; i++) {
			await saveMcpResearchSession(app, makeSession(`mcp-${i}`), DIR);
		}
		const mcpOnly = await loadMcpResearchSessions(app, DIR);
		expect(mcpOnly).toHaveLength(MAX_MCP_PERSISTED_SESSIONS);
		expect(mcpOnly.every((s) => s.origin === 'mcp')).toBe(true);
		expect(await loadResearchSessions(app, DIR)).toEqual([]);

		await saveResearchSession(app, makeSession('shared', { topic: 'UI Old' }), DIR);
		await new Promise((r) => setTimeout(r, 5));
		await saveMcpResearchSession(app, makeSession('shared', { topic: 'MCP New' }), DIR);

		const merged = await loadAllResearchSessionsMerged(app, DIR);
		const shared = merged.find((s) => s.id === 'shared');
		expect(shared?.origin).toBe('mcp');
		expect(shared?.topic).toBe('MCP New');
		expect(merged[0].updatedAt).toBeGreaterThanOrEqual(merged[merged.length - 1].updatedAt);
	});

	it('pluginDir가 생략되면 app.vault.configDir 기반 경로를 사용한다', async () => {
		const { app, files } = createMemoryApp(undefined, '.custom-config');
		await saveResearchSession(app, makeSession('custom-dir'));

		expect(files.has('.custom-config/plugins/obsidian-lumina/research-sessions.json')).toBe(true);
		const loaded = await loadResearchSessions(app);
		expect(loaded).toHaveLength(1);
		expect(loaded[0].id).toBe('custom-dir');
	});

	it('동일 ID 세션을 재저장해도 최초 createdAt을 보존한다 (UI 및 MCP)', async () => {
		const { app } = createMemoryApp();

		await saveResearchSession(app, makeSession('keep-ui', { createdAt: 1000 }), DIR);
		await saveResearchSession(app, makeSession('keep-ui', { createdAt: 9999, topic: 'Updated' }), DIR);
		const uiLoaded = await loadResearchSessions(app, DIR);
		expect(uiLoaded[0].createdAt).toBe(1000);
		expect(uiLoaded[0].topic).toBe('Updated');

		await saveMcpResearchSession(app, makeSession('keep-mcp', { createdAt: 2000 }), DIR);
		await saveMcpResearchSession(app, makeSession('keep-mcp', { createdAt: 8888, topic: 'MCP Updated' }), DIR);
		const mcpLoaded = await loadMcpResearchSessions(app, DIR);
		expect(mcpLoaded[0].createdAt).toBe(2000);
		expect(mcpLoaded[0].topic).toBe('MCP Updated');
	});
});

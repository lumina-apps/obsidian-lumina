import { describe, it, expect, vi } from 'vitest';
import { TFile, type App } from 'obsidian';
import {
	assembleResearchNoteMarkdown,
	cleanReportTitle,
	extractLeadingMarkdownTitle,
	saveResearchNote,
	undoSavedResearchNote,
} from '../writer/researchNoteWriter';
import {
	capSessionEvidenceSize,
	deleteResearchSession,
	loadResearchSessions,
	saveResearchSession,
	toSessionSummaries,
} from '../researchSessionPersistence';
import type { ResearchPersistedSession } from '../../../shared/types/research.types';

describe('researchNoteWriter & sessionPersistence', () => {
	it('assembles frontmatter, insight callouts, and references', () => {
		const md = assembleResearchNoteMarkdown({
			title: 'My Report',
			topic: 'AI Agents',
			scope: 'vault-web',
			depth: 'deep',
			templateId: 'literature-review',
			bodyMarkdown: 'Body text [[NoteA]] [1].',
			conflicts: [{ claimA: 'A', sourceA: 'NoteA', claimB: 'B', sourceB: 'Web1', summary: 'Disagreement' }],
			knowledgeGaps: ['Missing benchmark data'],
			referencesMarkdown: '## References\n- [[NoteA]]',
			usedVaultCount: 1,
			usedWebCount: 1,
			createdAt: Date.UTC(2026, 11, 24),
		});

		expect(md).not.toContain('research_topic:');
		expect(md).toContain('# My Report');
		expect(md).toContain('sources_count: 2');
		expect(md).toContain('created: 2026-12-24');
		expect(md).toContain('> [!warning] Potential Conflicts');
		expect(md).toContain('> [!info] Knowledge Gaps & Unverified Items');
		expect(md).toContain('## References');
	});

	it('긴 제목 정제와 본문 첫 줄 중복 H1 추출·제거를 수행한다', () => {
		expect(cleanReportTitle('  "# **로컬 LLM 비교**"  ')).toBe('로컬 LLM 비교');
		const longTitle = cleanReportTitle(
			'로컬 LLM 모델 중에서 35B급 Qwen4랑 Llama4 비교해서 옵시디언 플러그인에서 쓸 때 장단점 정리해줘',
			40,
		);
		expect(longTitle.length).toBeLessThanOrEqual(40);

		const extracted = extractLeadingMarkdownTitle('# Qwen4 vs Llama4 비교\n\n## 요약\n본문 내용');
		expect(extracted.title).toBe('Qwen4 vs Llama4 비교');
		expect(extracted.bodyWithoutTitle).toBe('## 요약\n본문 내용');

		const noH1 = extractLeadingMarkdownTitle('## 요약\n본문 내용');
		expect(noH1.title).toBeUndefined();
		expect(noH1.bodyWithoutTitle).toBe('## 요약\n본문 내용');
	});

	it('avoids filename collisions and supports undo trash', async () => {
		const existing = new Map<string, unknown>([['Research/My Report.md', new TFile()]]);
		const createMock = vi.fn().mockImplementation(async (p: string) => {
			const f = new TFile();
			f.path = p;
			f.basename = p.split('/').pop()?.replace(/\.md$/, '') ?? '';
			existing.set(p, f);
			return f;
		});
		const trashMock = vi.fn().mockResolvedValue(undefined);
		const app = {
			vault: {
				getAbstractFileByPath: (p: string) => existing.get(p) ?? null,
				createFolder: vi.fn().mockResolvedValue(undefined),
				create: createMock,
				trash: trashMock,
			},
			workspace: { getLeaf: () => ({ openFile: vi.fn() }) },
		} as unknown as App;

		const saved = await saveResearchNote(app, {
			title: 'My Report',
			fullMarkdown: '# Test',
			targetFolder: 'Research',
		});
		expect(saved.filePath).toBe('Research/My Report (2).md');

		const undone = await undoSavedResearchNote(app, saved);
		expect(undone).toBe(true);
		expect(trashMock).toHaveBeenCalledTimes(1);
	});

	it('keeps at most 10 persisted sessions and caps evidence size', async () => {
		let stored = '';
		const app = {
			vault: {
				adapter: {
					exists: vi.fn().mockImplementation(async () => stored.length > 0),
					read: vi.fn().mockImplementation(async () => stored),
					write: vi.fn().mockImplementation(async (_p: string, data: string) => {
						stored = data;
					}),
				},
			},
		} as unknown as App;

		for (let i = 0; i < 12; i++) {
			const s: ResearchPersistedSession = {
				id: `s${i}`,
				topic: `Topic ${i}`,
				scope: 'vault',
				depth: 'quick',
				templateId: 'briefing',
				plan: null,
				evidence: [
					{
						id: 'E1',
						sourceType: 'vault',
						title: 'N',
						path: 'N.md',
						content: 'a'.repeat(1000),
						snippet: 'a',
						extractStatus: 'full',
						subQuestionIds: ['q1'],
						selected: true,
					},
				],
				draft: null,
				savedRecord: null,
				createdAt: i,
				updatedAt: i,
			};
			await saveResearchSession(app, s, '.obsidian/plugins/lumina');
		}

		const loaded = await loadResearchSessions(app, '.obsidian/plugins/lumina');
		expect(loaded).toHaveLength(10);
		expect(loaded[0].id).toBe('s11');

		const capped = capSessionEvidenceSize(
			[
				{ id: 'E1', sourceType: 'web', title: '1', content: 'x'.repeat(2000), snippet: '', extractStatus: 'full', subQuestionIds: ['q1'], selected: true },
				{ id: 'E2', sourceType: 'web', title: '2', content: 'y'.repeat(2000), snippet: '', extractStatus: 'full', subQuestionIds: ['q1'], selected: true },
			],
			1500,
		);
		expect(capped[0].content.length).toBeLessThanOrEqual(751);

		const summaries = toSessionSummaries(loaded);
		expect(summaries[0]).toMatchObject({ id: 's11', topic: 'Topic 11', evidenceCount: 1 });

		const afterDelete = await deleteResearchSession(app, 's11', '.obsidian/plugins/lumina');
		expect(afterDelete).toHaveLength(9);
		expect(afterDelete.some((s) => s.id === 's11')).toBe(false);

		// 손상된 JSON 복구 및 undo 대상 파일 없음 처리
		const corruptApp = {
			vault: {
				adapter: {
					exists: vi.fn().mockResolvedValue(true),
					read: vi.fn().mockResolvedValue('{not-valid-json'),
				},
				getAbstractFileByPath: vi.fn().mockReturnValue(null),
			},
		} as unknown as App;
		expect(await loadResearchSessions(corruptApp, '.obsidian/plugins/lumina')).toEqual([]);
		expect(await undoSavedResearchNote(corruptApp, { filePath: 'missing.md', basename: 'missing', savedAt: 1 })).toBe(false);
	});
});

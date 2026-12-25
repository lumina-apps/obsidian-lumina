import { describe, it, expect, vi, beforeEach } from 'vitest';
import { TFile, type App } from 'obsidian';
import type LuminaPlugin from '../../main';
import { callBatchLlm } from '../../core/vault/vaultLlmHelper';
import {
	applyDailyBriefingToNote,
	generateDailyBriefing,
	undoDailyBriefingInsert,
} from './dailyBriefingService';

vi.mock('../../core/vault/vaultLlmHelper', async (importOriginal) => {
	const actual = await importOriginal<typeof import('../../core/vault/vaultLlmHelper')>();
	return {
		...actual,
		callBatchLlm: vi.fn().mockResolvedValue({
			text: '- Priority 1\n- Priority 2',
			tokensUsed: 120,
		}),
	};
});

describe('dailyBriefingService', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it('수집할 컨텍스트가 전혀 없으면 LLM 호출 없이 emptyContext를 반환한다', async () => {
		const plugin = {
			app: {
				vault: {
					configDir: '',
					getAbstractFileByPath: vi.fn(() => null),
					getMarkdownFiles: vi.fn(() => []),
					read: vi.fn(async () => ''),
				},
			},
			settings: { chat: { responseLanguage: 'ko' }, rag: { excludePaths: [] } },
		} as unknown as LuminaPlugin;

		const res = await generateDailyBriefing(plugin, 'morning', { targetDate: '2026-12-25' });
		expect(res.emptyContext).toBe(true);
		expect(callBatchLlm).not.toHaveBeenCalled();
	});

	it('모닝 브리핑은 프론트매터 바로 아래에 삽입하고 Undo 시 파일 삭제 없이 블록만 제거한다', async () => {
		let content = '---\ntags:\n  - daily\n---\n\n# 2026-12-25\nMy note body';
		const file = new TFile();
		file.path = '2026-12-25.md';
		file.extension = 'md';
		const trashSpy = vi.fn();

		const app = {
			vault: {
				configDir: '',
				getAbstractFileByPath: vi.fn((p: string) => (p === file.path ? file : null)),
				read: vi.fn(async () => content),
				modify: vi.fn(async (_f: TFile, next: string) => {
					content = next;
				}),
			},
			fileManager: { trashFile: trashSpy },
		} as unknown as App;

		const applied = await applyDailyBriefingToNote(app, {
			mode: 'morning',
			targetDate: '2026-12-25',
			markdown: '> [!tip]- Morning Briefing (2026-12-25)\n> - Priority 1',
		});

		expect(content.startsWith('---\ntags:\n  - daily\n---\n\n> [!tip]- Morning Briefing')).toBe(true);
		expect(content).toContain('# 2026-12-25\nMy note body');

		const undone = await undoDailyBriefingInsert(app, applied.path, applied.insertedBlock);
		expect(undone).toBe(true);
		expect(trashSpy).not.toHaveBeenCalled();
		expect(content).not.toContain('Morning Briefing');
		expect(content).toContain('# 2026-12-25\nMy note body');
	});

	it('AI Memory가 있을 때만 선별 활용 가드와 메모리 섹션을 프롬프트에 포함한다', async () => {
		const dailyFile = new TFile();
		dailyFile.path = '2026-12-24.md';
		dailyFile.basename = '2026-12-24';
		dailyFile.extension = 'md';

		const baseVault = {
			configDir: '',
			getAbstractFileByPath: vi.fn((p: string) => (p === dailyFile.path ? dailyFile : null)),
			getMarkdownFiles: vi.fn(() => []),
			read: vi.fn(async () => '- [ ] Release v2'),
		};

		// 1) AI Memory 활성 + 항목 존재
		const withMemoryPlugin = {
			app: { vault: baseVault },
			settings: {
				chat: { responseLanguage: 'ko' },
				memory: { enabled: true },
				rag: { excludePaths: [] },
			},
			memoryManager: {
				getSnapshot: vi.fn().mockResolvedValue({
					globalScope: { entries: [{ content: 'Ship plugin v2 this quarter' }] },
					projectScope: { projectName: 'Lumina', entries: [] },
				}),
			},
		} as unknown as LuminaPlugin;

		const resWithMem = await generateDailyBriefing(withMemoryPlugin, 'morning', {
			targetDate: '2026-12-25',
		});
		expect(resWithMem.usedMemory).toBe(true);
		const promptWithMem = vi.mocked(callBatchLlm).mock.calls[0]?.[4] ?? '';
		expect(promptWithMem).toContain('Use Long-Term Memory selectively');
		expect(promptWithMem).toContain('## Long-Term Memory (Goals & Preferences)');
		expect(promptWithMem).toContain('Ship plugin v2 this quarter');

		// 2) AI Memory 비활성
		vi.mocked(callBatchLlm).mockClear();
		const withoutMemoryPlugin = {
			app: { vault: baseVault },
			settings: {
				chat: { responseLanguage: 'ko' },
				memory: { enabled: false },
				rag: { excludePaths: [] },
			},
		} as unknown as LuminaPlugin;

		const resWithoutMem = await generateDailyBriefing(withoutMemoryPlugin, 'morning', {
			targetDate: '2026-12-25',
		});
		expect(resWithoutMem.usedMemory).toBe(false);
		const promptWithoutMem = vi.mocked(callBatchLlm).mock.calls[0]?.[4] ?? '';
		expect(promptWithoutMem).not.toContain('Use Long-Term Memory selectively');
		expect(promptWithoutMem).not.toContain('## Long-Term Memory (Goals & Preferences)');
	});

	it('모닝 브리핑(무헤딩)이 유일 폴백 파일에 삽입되고 실제 경로로 Undo에 성공한다', async () => {
		let content = '---\ntags:\n  - daily\n---\n\n# 2026-12-25 회의록\nBody';
		const fallbackFile = new TFile();
		fallbackFile.path = '2026-12-25 회의록.md';
		fallbackFile.basename = '2026-12-25 회의록';
		fallbackFile.extension = 'md';

		const app = {
			vault: {
				configDir: '',
				getAbstractFileByPath: vi.fn((p: string) => (p === fallbackFile.path ? fallbackFile : null)),
				getMarkdownFiles: vi.fn(() => [fallbackFile]),
				read: vi.fn(async () => content),
				modify: vi.fn(async (_f: TFile, next: string) => {
					content = next;
				}),
			},
		} as unknown as App;

		const applied = await applyDailyBriefingToNote(app, {
			mode: 'morning',
			targetDate: '2026-12-25',
			markdown: '> [!tip]- Morning Briefing (2026-12-25)\n> - Priority 1',
		});

		expect(applied.path).toBe('2026-12-25 회의록.md');
		expect(content).toContain('Morning Briefing');

		const undone = await undoDailyBriefingInsert(app, applied.path, applied.insertedBlock);
		expect(undone).toBe(true);
		expect(content).not.toContain('Morning Briefing');
	});
});

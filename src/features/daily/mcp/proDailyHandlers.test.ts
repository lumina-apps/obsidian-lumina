import { describe, it, expect, vi, beforeEach } from 'vitest';
import { TFile } from 'obsidian';
import {
	ALL_PRO_FEATURES,
	resetEntitlementState,
	setEntitlementState,
} from '../../../core/store/entitlementStore';
import { PathGuard } from '../../../core/mcp/server/pathGuard';
import type { ToolHandlerContext } from '../../../core/mcp/server/toolTypes';
import { generateDailyBriefing } from '../dailyBriefingService';
import { generatePeriodicRollup } from '../dailyRollupService';
import { runDailyBriefingHandler, runPeriodicRollupHandler } from './proDailyHandlers';

const { safeModifyFileMock, safeCreateFileMock } = vi.hoisted(() => ({
	safeModifyFileMock: vi.fn().mockResolvedValue({
		content: [{ type: 'text', text: 'modified' }],
	}),
	safeCreateFileMock: vi.fn().mockResolvedValue({
		content: [{ type: 'text', text: 'created' }],
	}),
}));

vi.mock('../../../core/mcp/server/handlers/utils/writeHandlerUtils', async (importOriginal) => {
	const actual = await importOriginal<typeof import('../../../core/mcp/server/handlers/utils/writeHandlerUtils')>();
	return {
		...actual,
		safeModifyFile: safeModifyFileMock,
		safeCreateFile: safeCreateFileMock,
	};
});

vi.mock('../dailyBriefingService', () => ({
	generateDailyBriefing: vi.fn(),
}));

vi.mock('../dailyRollupService', () => ({
	generatePeriodicRollup: vi.fn(),
}));

describe('proDailyHandlers', () => {
	const pathGuard = new PathGuard();
	const ctx = {
		plugin: {
			app: {
				vault: {
					configDir: '',
					getAbstractFileByPath: vi.fn(() => null),
					getAllLoadedFiles: () => [],
				},
			},
			settings: { mcp: {} },
		},
		limitRead: 20000,
		limitAppend: 10000,
		snippetLen: 300,
		maxResults: 50,
	} as unknown as ToolHandlerContext;

	beforeEach(() => {
		vi.clearAllMocks();
		resetEntitlementState();
	});

	it('미인증 상태에서 run_daily_briefing과 run_periodic_rollup 호출을 차단한다', async () => {
		const r1 = await runDailyBriefingHandler({ mode: 'morning' }, ctx, pathGuard);
		expect(r1.isError).toBe(true);
		expect(generateDailyBriefing).not.toHaveBeenCalled();

		const r2 = await runPeriodicRollupHandler(
			{ startDate: '2026-12-19', endDate: '2026-12-25' },
			ctx,
			pathGuard,
		);
		expect(r2.isError).toBe(true);
		expect(generatePeriodicRollup).not.toHaveBeenCalled();
	});

	it('Pro 활성 상태에서 브리핑과 회고 결과를 반환한다', async () => {
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(ALL_PRO_FEATURES),
		});

		vi.mocked(generateDailyBriefing).mockResolvedValueOnce({
			mode: 'morning',
			targetDate: '2026-12-25',
			emptyContext: false,
			markdown: '> [!tip]- Morning Briefing (2026-12-25)\n> - Priority 1',
			tokensUsed: 50,
			dailyNotesCount: 2,
			recentNotesCount: 3,
			openTasksCount: 4,
			usedMemory: true,
		});

		const r1 = await runDailyBriefingHandler({ mode: 'morning' }, ctx, pathGuard);
		expect(r1.isError).toBeFalsy();
		const t1 = r1.content[0].type === 'text' ? r1.content[0].text : '';
		expect(t1).toContain('Morning Briefing');

		vi.mocked(generatePeriodicRollup).mockResolvedValueOnce({
			period: 'custom',
			startDate: '2026-12-01',
			endDate: '2026-12-25',
			notesCount: 10,
			sourceBasenames: ['2026-12-01'],
			markdown: '# Periodic Review',
			suggestedTitle: 'Periodic Review (2026-12-01 ~ 2026-12-25)',
			usedMapReduce: false,
			tokensUsed: 120,
			memoryCandidates: [],
		});

		const r2 = await runPeriodicRollupHandler(
			{ startDate: '2026-12-01', endDate: '2026-12-25' },
			ctx,
			pathGuard,
		);
		expect(r2.isError).toBeFalsy();
		const t2 = r2.content[0].type === 'text' ? r2.content[0].text : '';
		expect(t2).toContain('Periodic Review');
	});

	it('applyToNote: true일 때 단일 폴백 오늘 노트를 대상으로 수정 요청을 보낸다', async () => {
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(ALL_PRO_FEATURES),
		});

		const fallbackFile = new TFile();
		fallbackFile.path = '2026-12-25 회의록.md';
		fallbackFile.basename = '2026-12-25 회의록';
		fallbackFile.extension = 'md';

		const fallbackCtx = {
			...ctx,
			plugin: {
				app: {
					vault: {
						configDir: '',
						getAbstractFileByPath: vi.fn((p: string) => (p === fallbackFile.path ? fallbackFile : null)),
						getMarkdownFiles: vi.fn(() => [fallbackFile]),
						getAllLoadedFiles: () => [fallbackFile],
						read: vi.fn(async () => '# 회의록\n기존 내용'),
					},
				},
				settings: { mcp: {} },
			},
		} as unknown as ToolHandlerContext;

		vi.mocked(generateDailyBriefing).mockResolvedValueOnce({
			mode: 'morning',
			targetDate: '2026-12-25',
			emptyContext: false,
			markdown: '> [!tip]- Morning Briefing (2026-12-25)\n> - Priority 1',
			tokensUsed: 50,
			dailyNotesCount: 1,
			recentNotesCount: 1,
			openTasksCount: 2,
			usedMemory: false,
		});

		const res = await runDailyBriefingHandler(
			{ mode: 'morning', date: '2026-12-25', applyToNote: true },
			fallbackCtx,
			pathGuard,
		);
		expect(res.isError).toBeFalsy();
		expect(safeModifyFileMock).toHaveBeenCalledWith(
			'2026-12-25 회의록.md',
			fallbackFile,
			'# 회의록\n기존 내용',
			expect.stringContaining('Morning Briefing'),
			'Applied morning briefing to 2026-12-25 회의록.md',
			fallbackCtx,
			pathGuard,
		);
	});

	it('runDailyBriefingHandler는 잘못된 mode, emptyContext, PathGuard 차단, 신규 파일 생성을 처리한다', async () => {
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(ALL_PRO_FEATURES),
		});

		// 잘못된 mode
		const badMode = await runDailyBriefingHandler({ mode: 'afternoon' }, ctx, pathGuard);
		expect(badMode.isError).toBe(true);
		expect(generateDailyBriefing).not.toHaveBeenCalled();

		// PathGuard 차단 (generateDailyBriefing 호출 전 차단)
		const denySpy = vi.spyOn(pathGuard, 'isAgentPathAllowed').mockReturnValueOnce(false);
		const blockedRes = await runDailyBriefingHandler(
			{ mode: 'morning', date: '2026-12-25', applyToNote: true },
			ctx,
			pathGuard,
		);
		expect(blockedRes.isError).toBe(true);
		expect(generateDailyBriefing).not.toHaveBeenCalled();
		denySpy.mockRestore();

		// emptyContext
		vi.mocked(generateDailyBriefing).mockResolvedValueOnce({
			mode: 'evening',
			targetDate: '2026-12-25',
			emptyContext: true,
			markdown: '',
			tokensUsed: 0,
			dailyNotesCount: 0,
			recentNotesCount: 0,
			openTasksCount: 0,
			usedMemory: false,
		});
		const emptyRes = await runDailyBriefingHandler(
			{ mode: 'evening', date: '2026-12-25', applyToNote: true },
			ctx,
			pathGuard,
		);
		expect(emptyRes.isError).toBeFalsy();
		expect(emptyRes.content[0].type === 'text' ? emptyRes.content[0].text : '').toContain('No vault context');
		expect(safeCreateFileMock).not.toHaveBeenCalled();
		expect(safeModifyFileMock).not.toHaveBeenCalled();

		// 신규 파일 생성 + 헤딩 지정
		const headingCtx = {
			...ctx,
			plugin: {
				...ctx.plugin,
				settings: {
					mcp: {},
					dailyNote: { wrapupHeading: '저녁 회고' },
				},
			},
		} as unknown as ToolHandlerContext;
		vi.mocked(generateDailyBriefing).mockResolvedValueOnce({
			mode: 'evening',
			targetDate: '2026-12-25',
			emptyContext: false,
			markdown: '> [!summary]- Wrap-up\n> - Done',
			tokensUsed: 30,
			dailyNotesCount: 0,
			recentNotesCount: 1,
			openTasksCount: 0,
			usedMemory: false,
		});
		const createRes = await runDailyBriefingHandler(
			{ mode: 'evening', date: '2026-12-25', applyToNote: true },
			headingCtx,
			pathGuard,
		);
		expect(createRes.isError).toBeFalsy();
		expect(safeCreateFileMock).toHaveBeenCalledWith(
			'2026-12-25.md',
			'## 저녁 회고\n> [!summary]- Wrap-up\n> - Done',
			'Created 2026-12-25.md with evening briefing',
			headingCtx,
			pathGuard,
		);
	});

	it('runPeriodicRollupHandler는 누락 인자, 0건, saveToVault 폴더 폴백·충돌 회피·PathGuard 차단을 처리한다', async () => {
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(ALL_PRO_FEATURES),
		});

		// 필수 날짜 누락
		const missingRes = await runPeriodicRollupHandler({ startDate: '2026-12-01' }, ctx, pathGuard);
		expect(missingRes.isError).toBe(true);

		// notesCount === 0
		vi.mocked(generatePeriodicRollup).mockResolvedValueOnce({
			period: 'custom',
			startDate: '2026-12-01',
			endDate: '2026-12-02',
			notesCount: 0,
			sourceBasenames: [],
			markdown: '',
			suggestedTitle: 'Periodic Review',
			usedMapReduce: false,
			tokensUsed: 0,
			memoryCandidates: [],
		});
		const zeroRes = await runPeriodicRollupHandler(
			{ startDate: '2026-12-01', endDate: '2026-12-02', saveToVault: true },
			ctx,
			pathGuard,
		);
		expect(zeroRes.isError).toBeFalsy();
		expect(zeroRes.content[0].type === 'text' ? zeroRes.content[0].text : '').toContain('No daily notes found');
		expect(safeCreateFileMock).not.toHaveBeenCalled();

		// saveToVault: true + weekly Periodic Notes 폴더 폴백 + _2 충돌 회피
		const existing = new TFile();
		existing.path = 'Journal/Weekly/Weekly Rollup.md';
		existing.extension = 'md';
		const configs: Record<string, string> = {
			'.obsidian/plugins/periodic-notes/data.json': JSON.stringify({
				weekly: { enabled: true, folder: 'Journal/Weekly' },
			}),
		};
		const saveCtx = {
			...ctx,
			plugin: {
				app: {
					vault: {
						configDir: '.obsidian',
						adapter: {
							exists: vi.fn(async (p: string) => Object.prototype.hasOwnProperty.call(configs, p)),
							read: vi.fn(async (p: string) => configs[p] ?? ''),
						},
						getAbstractFileByPath: vi.fn((p: string) => (p === existing.path ? existing : null)),
						getAllLoadedFiles: () => [existing],
					},
				},
				settings: { mcp: {}, dailyNote: {} },
			},
		} as unknown as ToolHandlerContext;

		vi.mocked(generatePeriodicRollup).mockResolvedValueOnce({
			period: 'custom',
			startDate: '2026-12-19',
			endDate: '2026-12-25',
			notesCount: 5,
			sourceBasenames: ['2026-12-25'],
			markdown: '## Highlights\n- Shipped',
			suggestedTitle: 'Weekly Rollup',
			usedMapReduce: false,
			tokensUsed: 90,
			memoryCandidates: [],
		});

		const saveRes = await runPeriodicRollupHandler(
			{ startDate: '2026-12-19', endDate: '2026-12-25', saveToVault: true },
			saveCtx,
			pathGuard,
		);
		expect(saveRes.isError).toBeFalsy();
		expect(safeCreateFileMock).toHaveBeenCalledWith(
			'Journal/Weekly/Weekly Rollup_2.md',
			'## Highlights\n- Shipped',
			'Saved periodic rollup note to Journal/Weekly/Weekly Rollup_2.md',
			saveCtx,
			pathGuard,
		);

		// saveToVault: true + PathGuard 차단 (generatePeriodicRollup 호출 전 차단)
		vi.mocked(generatePeriodicRollup).mockClear();
		const denySpy = vi.spyOn(pathGuard, 'isAgentPathAllowed').mockReturnValueOnce(false);
		const deniedRes = await runPeriodicRollupHandler(
			{ startDate: '2026-12-19', endDate: '2026-12-25', saveToVault: true },
			saveCtx,
			pathGuard,
		);
		expect(deniedRes.isError).toBe(true);
		expect(generatePeriodicRollup).not.toHaveBeenCalled();
		denySpy.mockRestore();
	});

	it('runPeriodicRollupHandler는 period 명시/자동 추론으로 월간 폴더 폴백을 적용하고 safeCreateFile 직전 abort를 확인한다', async () => {
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(ALL_PRO_FEATURES),
		});

		const configs: Record<string, string> = {
			'.obsidian/plugins/periodic-notes/data.json': JSON.stringify({
				weekly: { enabled: true, folder: 'Journal/Weekly' },
				monthly: { enabled: true, folder: 'Journal/Monthly' },
			}),
		};
		const periodicCtx = {
			...ctx,
			plugin: {
				app: {
					vault: {
						configDir: '.obsidian',
						adapter: {
							exists: vi.fn(async (p: string) => Object.prototype.hasOwnProperty.call(configs, p)),
							read: vi.fn(async (p: string) => configs[p] ?? ''),
						},
						getAbstractFileByPath: vi.fn(() => null),
						getAllLoadedFiles: () => [],
					},
				},
				settings: { mcp: {}, dailyNote: {} },
			},
		} as unknown as ToolHandlerContext;

		// 1) 명시적 period: 'monthly' → 월간 폴더로 저장
		vi.mocked(generatePeriodicRollup).mockResolvedValueOnce({
			period: 'monthly',
			startDate: '2026-12-01',
			endDate: '2026-12-15',
			notesCount: 10,
			sourceBasenames: ['2026-12-01'],
			markdown: '## Monthly',
			suggestedTitle: 'Monthly Review (2026-12)',
			usedMapReduce: false,
			tokensUsed: 100,
			memoryCandidates: [],
		});
		const monthlyRes = await runPeriodicRollupHandler(
			{ startDate: '2026-12-01', endDate: '2026-12-15', period: 'monthly', saveToVault: true },
			periodicCtx,
			pathGuard,
		);
		expect(monthlyRes.isError).toBeFalsy();
		expect(generatePeriodicRollup).toHaveBeenCalledWith(
			periodicCtx.plugin,
			expect.objectContaining({ period: 'monthly' }),
		);
		expect(safeCreateFileMock).toHaveBeenCalledWith(
			'Journal/Monthly/Monthly Review (2026-12).md',
			'## Monthly',
			'Saved periodic rollup note to Journal/Monthly/Monthly Review (2026-12).md',
			periodicCtx,
			pathGuard,
		);

		// 2) period 생략 + 30일 범위 → 'monthly' 자동 추론
		vi.mocked(generatePeriodicRollup).mockResolvedValueOnce({
			period: 'monthly',
			startDate: '2026-12-01',
			endDate: '2026-12-30',
			notesCount: 10,
			sourceBasenames: ['2026-12-01'],
			markdown: '## Monthly Auto',
			suggestedTitle: 'Monthly Review (2026-12)',
			usedMapReduce: false,
			tokensUsed: 100,
			memoryCandidates: [],
		});
		await runPeriodicRollupHandler(
			{ startDate: '2026-12-01', endDate: '2026-12-30', saveToVault: false },
			periodicCtx,
			pathGuard,
		);
		expect(generatePeriodicRollup).toHaveBeenLastCalledWith(
			periodicCtx.plugin,
			expect.objectContaining({ period: 'monthly' }),
		);

		// 3) LLM 생성 중 signal abort → safeCreateFile 호출 차단
		const ac = new AbortController();
		const abortCtx = { ...periodicCtx, signal: ac.signal } as ToolHandlerContext;
		safeCreateFileMock.mockClear();
		vi.mocked(generatePeriodicRollup).mockImplementationOnce(async () => {
			ac.abort();
			return {
				period: 'weekly',
				startDate: '2026-12-19',
				endDate: '2026-12-25',
				notesCount: 3,
				sourceBasenames: ['2026-12-25'],
				markdown: '## Aborted',
				suggestedTitle: 'Weekly Review (2026-12-19 ~ 2026-12-25)',
				usedMapReduce: false,
				tokensUsed: 10,
				memoryCandidates: [],
			};
		});
		const abortedRes = await runPeriodicRollupHandler(
			{ startDate: '2026-12-19', endDate: '2026-12-25', saveToVault: true },
			abortCtx,
			pathGuard,
		);
		expect(abortedRes.isError).toBe(true);
		expect(safeCreateFileMock).not.toHaveBeenCalled();

		// 4) 잘못된 period 인자
		const badPeriod = await runPeriodicRollupHandler(
			{ startDate: '2026-12-19', endDate: '2026-12-25', period: 'yearly' },
			periodicCtx,
			pathGuard,
		);
		expect(badPeriod.isError).toBe(true);
	});

	it('runDailyBriefingHandler는 LLM 예외를 isError: true로 감싸고 신규 파일 생성 시 데일리노트 템플릿을 반영한다', async () => {
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(ALL_PRO_FEATURES),
		});

		vi.mocked(generateDailyBriefing).mockRejectedValueOnce(new Error('LLM timeout'));
		const errRes = await runDailyBriefingHandler(
			{ mode: 'morning', date: '2026-12-25' },
			ctx,
			pathGuard,
		);
		expect(errRes.isError).toBe(true);
		expect(errRes.content[0].type === 'text' ? errRes.content[0].text : '').toContain('LLM timeout');

		// 신규 파일 생성 시 Obsidian Daily Notes 설정의 템플릿을 읽어 본문을 조합한다
		const tplFile = new TFile();
		tplFile.path = 'Templates/DailyTpl.md';
		tplFile.extension = 'md';
		const configs: Record<string, string> = {
			'.obsidian/daily-notes.json': JSON.stringify({
				folder: 'Daily',
				format: 'YYYY-MM-DD',
				template: 'Templates/DailyTpl',
			}),
		};
		const tplCtx = {
			...ctx,
			plugin: {
				app: {
					vault: {
						configDir: '.obsidian',
						adapter: {
							exists: vi.fn(async (p: string) => Object.prototype.hasOwnProperty.call(configs, p)),
							read: vi.fn(async (p: string) => configs[p] ?? ''),
						},
						getAbstractFileByPath: vi.fn((p: string) => (p === tplFile.path ? tplFile : null)),
						getMarkdownFiles: vi.fn(() => [tplFile]),
						getAllLoadedFiles: () => [tplFile],
						read: vi.fn(async (f: TFile) => (f === tplFile ? '# Template Header\n\n## Notes' : '')),
					},
				},
				settings: { mcp: {}, dailyNote: {} },
			},
		} as unknown as ToolHandlerContext;

		vi.mocked(generateDailyBriefing).mockResolvedValueOnce({
			mode: 'evening',
			targetDate: '2026-12-25',
			emptyContext: false,
			markdown: '> [!summary]- Wrap-up',
			tokensUsed: 20,
			dailyNotesCount: 0,
			recentNotesCount: 1,
			openTasksCount: 0,
			usedMemory: false,
		});

		const createRes = await runDailyBriefingHandler(
			{ mode: 'evening', date: '2026-12-25', applyToNote: true },
			tplCtx,
			pathGuard,
		);
		expect(createRes.isError).toBeFalsy();
		expect(safeCreateFileMock).toHaveBeenCalledWith(
			'Daily/2026-12-25.md',
			'# Template Header\n\n## Notes\n\n> [!summary]- Wrap-up\n',
			'Created Daily/2026-12-25.md with evening briefing',
			tplCtx,
			pathGuard,
		);
	});

	it('runDailyBriefingHandler 신규 생성 시 코어 템플릿 변수({{title}}, {{date}})를 치환한다', async () => {
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(ALL_PRO_FEATURES),
		});

		const tplFile = new TFile();
		tplFile.path = 'Templates/Daily.md';
		tplFile.extension = 'md';

		const configs: Record<string, string> = {
			'.obsidian/daily-notes.json': JSON.stringify({
				folder: 'Daily',
				format: 'YYYY-MM-DD',
				template: 'Templates/Daily',
			}),
		};
		const tplCtx = {
			...ctx,
			plugin: {
				app: {
					vault: {
						configDir: '.obsidian',
						adapter: {
							exists: vi.fn(async (p: string) => Object.prototype.hasOwnProperty.call(configs, p)),
							read: vi.fn(async (p: string) => configs[p] ?? ''),
						},
						getAbstractFileByPath: vi.fn((p: string) => (p === tplFile.path ? tplFile : null)),
						getMarkdownFiles: () => [],
						read: vi.fn(async (f: TFile) =>
							f === tplFile ? '# {{title}}\nDate: {{date}}\n\n## Notes' : '',
						),
					},
				},
				settings: { mcp: {}, dailyNote: {} },
			},
		} as unknown as ToolHandlerContext;

		vi.mocked(generateDailyBriefing).mockResolvedValueOnce({
			mode: 'evening',
			targetDate: '2026-12-25',
			emptyContext: false,
			markdown: '> [!summary]- Wrap-up',
			tokensUsed: 20,
			dailyNotesCount: 0,
			recentNotesCount: 1,
			openTasksCount: 0,
			usedMemory: false,
		});

		const createRes = await runDailyBriefingHandler(
			{ mode: 'evening', date: '2026-12-25', applyToNote: true },
			tplCtx,
			pathGuard,
		);
		expect(createRes.isError).toBeFalsy();
		expect(safeCreateFileMock).toHaveBeenCalledWith(
			'Daily/2026-12-25.md',
			'# 2026-12-25\nDate: 2026-12-25\n\n## Notes\n\n> [!summary]- Wrap-up\n',
			'Created Daily/2026-12-25.md with evening briefing',
			tplCtx,
			pathGuard,
		);
	});
});

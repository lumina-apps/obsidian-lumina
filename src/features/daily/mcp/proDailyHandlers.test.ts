import { describe, it, expect, vi, beforeEach } from 'vitest';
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
});

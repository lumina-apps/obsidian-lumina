import { describe, it, expect, vi, beforeEach } from 'vitest';
import { TFile } from 'obsidian';
import type LuminaPlugin from '../../main';
import {
	ALL_PRO_FEATURES,
	resetEntitlementState,
	setEntitlementState,
} from '../../core/store/entitlementStore';
import { callBatchLlm } from '../../core/vault/vaultLlmHelper';
import {
	ROLLUP_SINGLE_PASS_CHAR_LIMIT,
	generatePeriodicRollup,
	saveRollupNoteToVault,
	saveSelectedMemoryCandidates,
} from './dailyRollupService';

vi.mock('../../core/vault/vaultLlmHelper', async (importOriginal) => {
	const actual = await importOriginal<typeof import('../../core/vault/vaultLlmHelper')>();
	return {
		...actual,
		callBatchLlm: vi.fn(),
	};
});

describe('dailyRollupService', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		resetEntitlementState();
	});

	it('무료 티어에서 8일 이상 또는 monthly 회고를 요청하면 차단한다', async () => {
		const plugin = {
			app: { vault: { configDir: '', getAbstractFileByPath: vi.fn(() => null) } },
			settings: {},
		} as unknown as LuminaPlugin;

		await expect(
			generatePeriodicRollup(plugin, {
				startDate: '2026-12-18',
				endDate: '2026-12-25',
				period: 'weekly',
			}),
		).rejects.toThrow('Lumina Pro');

		await expect(
			generatePeriodicRollup(plugin, {
				startDate: '2026-12-19',
				endDate: '2026-12-25',
				period: 'monthly',
			}),
		).rejects.toThrow('Lumina Pro');
	});

	it('24,000자 초과 시 2단계 Map-Reduce를 수행하고 메모리 후보를 옵트인 저장한다', async () => {
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(ALL_PRO_FEATURES),
		});

		const files = new Map<string, { file: TFile; content: string }>();
		const longBody = 'x'.repeat(ROLLUP_SINGLE_PASS_CHAR_LIMIT / 2 + 500);
		for (const date of ['2026-12-20', '2026-12-21']) {
			const f = new TFile();
			f.path = `${date}.md`;
			f.basename = date;
			f.extension = 'md';
			files.set(f.path, { file: f, content: longBody });
		}

		vi.mocked(callBatchLlm)
			.mockResolvedValueOnce({ text: 'Chunk 1 summary', tokensUsed: 50 })
			.mockResolvedValueOnce({ text: '# Review\n- Did work [[2026-12-20]]', tokensUsed: 100 })
			.mockResolvedValueOnce({
				text: JSON.stringify({
					candidates: [{ scope: 'global', content: 'Prefers deep work mornings', reason: 'Repeated' }],
				}),
				tokensUsed: 40,
			});

		const saveMemorySpy = vi.fn().mockResolvedValue({ deduplicated: false });
		const plugin = {
			app: {
				vault: {
					configDir: '',
					getAbstractFileByPath: vi.fn((p: string) => files.get(p)?.file ?? null),
					read: vi.fn(async (f: TFile) => files.get(f.path)?.content ?? ''),
				},
			},
			settings: { memory: { enabled: true }, chat: { responseLanguage: 'en' } },
			memoryManager: { saveMemory: saveMemorySpy },
		} as unknown as LuminaPlugin;

		const res = await generatePeriodicRollup(plugin, {
			startDate: '2026-12-20',
			endDate: '2026-12-21',
			period: 'weekly',
		});

		expect(res.usedMapReduce).toBe(true);
		expect(res.tokensUsed).toBe(150);
		expect(res.memoryCandidates).toHaveLength(1);
		expect(saveMemorySpy).not.toHaveBeenCalled();

		const saved = await saveSelectedMemoryCandidates(plugin, res.memoryCandidates);
		expect(saved).toEqual({ saved: 1, deduplicated: 0 });
		expect(saveMemorySpy).toHaveBeenCalledWith('global', 'Prefers deep work mornings');
	});

	it('saveRollupNoteToVault는 기존 파일 충돌 시 접미사 _2.md로 안전 저장한다', async () => {
		const existing = new TFile();
		existing.path = 'Reviews/Weekly Review.md';
		const createSpy = vi.fn(async (p: string) => {
			const f = new TFile();
			f.path = p;
			return f;
		});
		const app = {
			vault: {
				configDir: '',
				getAllLoadedFiles: () => [existing],
				getAbstractFileByPath: vi.fn((p: string) => (p === existing.path ? existing : null)),
				createFolder: vi.fn().mockResolvedValue(undefined),
				create: createSpy,
			},
		} as unknown as AppLike;
		type AppLike = LuminaPlugin['app'];

		const plugin = { settings: { dailyNote: { rollupOutputFolder: 'Reviews' } } } as unknown as LuminaPlugin;
		const saved = await saveRollupNoteToVault(app, plugin, {
			period: 'weekly',
			title: 'Weekly Review',
			markdown: '# Weekly',
		});
		expect(saved.path).toBe('Reviews/Weekly Review_2.md');
		expect(createSpy).toHaveBeenCalledWith('Reviews/Weekly Review_2.md', '# Weekly');
	});
});

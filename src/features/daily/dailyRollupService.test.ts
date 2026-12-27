import { describe, it, expect, vi, beforeEach } from 'vitest';
import { TFile } from 'obsidian';
import type LuminaPlugin from '../../main';
import {
	ALL_PRO_FEATURES,
	resetEntitlementState,
	setEntitlementState,
} from '../../core/store/entitlementStore';
import { callBatchLlm } from '../../core/vault/vaultLlmHelper';
import { debugLogger } from '../../shared/debugLogger';
import * as dailyTemplates from './dailyTemplates';
import {
	ROLLUP_SINGLE_PASS_CHAR_LIMIT,
	generatePeriodicRollup,
	saveRollupNoteToVault,
	saveSelectedMemoryCandidates,
	stripLeadingRollupH1,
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

		const progressEvents: Array<{ stage: string; current: number; total: number }> = [];
		const res = await generatePeriodicRollup(plugin, {
			startDate: '2026-12-20',
			endDate: '2026-12-21',
			period: 'weekly',
			onProgress: (p) => progressEvents.push(p),
		});

		expect(res.usedMapReduce).toBe(true);
		expect(res.tokensUsed).toBe(150);
		expect(res.markdown).toBe('- Did work [[2026-12-20]]');
		expect(res.memoryCandidates).toHaveLength(1);
		expect(progressEvents).toEqual([
			{ stage: 'chunk', current: 1, total: 1 },
			{ stage: 'reduce', current: 1, total: 1 },
			{ stage: 'memory', current: 1, total: 1 },
		]);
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

	it('saveRollupNoteToVault는 설정 폴더가 있어도 명시적 folderOverride(빈 문자열 루트 포함)를 우선 적용한다', async () => {
		const createSpy = vi.fn(async (p: string) => {
			const f = new TFile();
			f.path = p;
			return f;
		});
		const app = {
			vault: {
				configDir: '',
				getAllLoadedFiles: () => [],
				getAbstractFileByPath: vi.fn(() => null),
				createFolder: vi.fn().mockResolvedValue(undefined),
				create: createSpy,
			},
		} as unknown as LuminaPlugin['app'];

		const plugin = {
			settings: { dailyNote: { rollupOutputFolder: 'Reviews' } },
		} as unknown as LuminaPlugin;

		const customSaved = await saveRollupNoteToVault(app, plugin, {
			period: 'weekly',
			title: 'Weekly Review',
			markdown: '# Weekly',
			folderOverride: 'Journal/Archive',
		});
		expect(customSaved.path).toBe('Journal/Archive/Weekly Review.md');

		const rootSaved = await saveRollupNoteToVault(app, plugin, {
			period: 'weekly',
			title: 'Weekly Review',
			markdown: '# Weekly',
			folderOverride: '',
		});
		expect(rootSaved.path).toBe('Weekly Review.md');
	});

	it('stripLeadingRollupH1는 선행 H1만 제거하고 H2·태그·단독 H1은 보존한다', () => {
		expect(
			stripLeadingRollupH1('# Weekly Review (2026-12-19 ~ 2026-12-25)\n\n## 주요 성과\n- 완료'),
		).toBe('## 주요 성과\n- 완료');
		expect(stripLeadingRollupH1('## 주요 성과\n- 완료')).toBe('## 주요 성과\n- 완료');
		expect(stripLeadingRollupH1('#weekly-tag\n\n내용')).toBe('#weekly-tag\n\n내용');
		expect(stripLeadingRollupH1('# Only Title')).toBe('# Only Title');
	});

	it('Map 청크와 Final Reduce는 최소 8192 + failOnTruncated: true로 호출되고 잘림 시 1회 자동 재시도로 복구된다', async () => {
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(ALL_PRO_FEATURES),
		});

		const files = new Map<string, { file: TFile; content: string }>();
		const longBody = 'y'.repeat(ROLLUP_SINGLE_PASS_CHAR_LIMIT / 2 + 500);
		for (const date of ['2026-12-20', '2026-12-21']) {
			const f = new TFile();
			f.path = `${date}.md`;
			f.basename = date;
			f.extension = 'md';
			files.set(f.path, { file: f, content: longBody });
		}

		vi.mocked(callBatchLlm)
			.mockRejectedValueOnce(new Error('LLM output was truncated due to max output token limit (finishReason: MAX_TOKENS).'))
			.mockResolvedValueOnce({ text: 'Chunk 1 recovered', tokensUsed: 60 })
			.mockResolvedValueOnce({ text: '## Highlights\n- Recovered [[2026-12-20]]', tokensUsed: 120 });

		const plugin = {
			app: {
				vault: {
					configDir: '',
					getAbstractFileByPath: vi.fn((p: string) => files.get(p)?.file ?? null),
					read: vi.fn(async (f: TFile) => files.get(f.path)?.content ?? ''),
				},
			},
			settings: { memory: { enabled: false }, chat: { responseLanguage: 'en' } },
		} as unknown as LuminaPlugin;

		const res = await generatePeriodicRollup(plugin, {
			startDate: '2026-12-20',
			endDate: '2026-12-21',
			period: 'weekly',
		});

		expect(res.markdown).toBe('## Highlights\n- Recovered [[2026-12-20]]');
		expect(callBatchLlm).toHaveBeenCalledTimes(3);
		// Map 1차 호출: auto 추론(reasoning 미전달), 8192, failOnTruncated: true
		expect(vi.mocked(callBatchLlm).mock.calls[0]?.[6]).toBe(8192);
		expect(vi.mocked(callBatchLlm).mock.calls[0]?.[7]).toEqual({ failOnTruncated: true });
		// Map 재시도 호출: reasoning off, 8192 (본문 보존을 위해 failOnTruncated 미전달)
		expect(vi.mocked(callBatchLlm).mock.calls[1]?.[6]).toBe(8192);
		expect(vi.mocked(callBatchLlm).mock.calls[1]?.[7]).toEqual({
			reasoning: { effort: 'off' },
		});
		// Final Reduce 호출: auto 추론(reasoning 미전달), 8192, failOnTruncated: true
		expect(vi.mocked(callBatchLlm).mock.calls[2]?.[6]).toBe(8192);
		expect(vi.mocked(callBatchLlm).mock.calls[2]?.[7]).toEqual({ failOnTruncated: true });
	});

	it('커스텀 회고 템플릿 미존재 시 기본 구조로 폴백하고 알림 옵션을 존중한다', async () => {
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(ALL_PRO_FEATURES),
		});
		const warnSpy = vi.spyOn(debugLogger, 'logWarn').mockImplementation(() => {});
		const resolveSpy = vi.spyOn(dailyTemplates, 'resolveDailyCustomTemplateForRun');

		const note = new TFile();
		note.path = '2026-12-25.md';
		note.basename = '2026-12-25';
		note.extension = 'md';

		vi.mocked(callBatchLlm).mockResolvedValue({
			text: '## Highlights\n- Done [[2026-12-25]]',
			tokensUsed: 50,
		});

		const plugin = {
			app: {
				vault: {
					configDir: '.obsidian',
					getAbstractFileByPath: vi.fn((p: string) => (p === note.path ? note : null)),
					read: vi.fn(async () => 'Today note body'),
				},
			},
			settings: {
				memory: { enabled: false },
				chat: { responseLanguage: 'en' },
				dailyNote: { customRollupTemplatePath: 'Templates/MissingRollup.md' },
			},
		} as unknown as LuminaPlugin;

		await generatePeriodicRollup(plugin, {
			startDate: '2026-12-25',
			endDate: '2026-12-25',
			period: 'weekly',
		});
		expect(resolveSpy).toHaveBeenCalledWith(
			plugin.app,
			'rollup',
			'Templates/MissingRollup.md',
			{ isPro: true, stripFrontmatter: false, notifyOnFallback: true },
		);
		expect(warnSpy).toHaveBeenCalledTimes(1);

		resolveSpy.mockClear();
		warnSpy.mockClear();
		await generatePeriodicRollup(plugin, {
			startDate: '2026-12-25',
			endDate: '2026-12-25',
			period: 'weekly',
			notifyOnTemplateFallback: false,
		});
		expect(resolveSpy).toHaveBeenCalledWith(
			plugin.app,
			'rollup',
			'Templates/MissingRollup.md',
			{ isPro: true, stripFrontmatter: false, notifyOnFallback: false },
		);
		expect(warnSpy).toHaveBeenCalledTimes(1);

		resolveSpy.mockRestore();
		warnSpy.mockRestore();
	});

	it('반복 미완료 태스크 프롬프트에 ISO 날짜 대신 실제 파일 basename [[wikilink]]를 주입한다', async () => {
		const f1 = new TFile();
		f1.path = '2026-12-20 회의록.md';
		f1.basename = '2026-12-20 회의록';
		f1.extension = 'md';
		const f2 = new TFile();
		f2.path = '2026-12-22 스프린트.md';
		f2.basename = '2026-12-22 스프린트';
		f2.extension = 'md';

		vi.mocked(callBatchLlm).mockResolvedValueOnce({
			text: '## Highlights\n- Done',
			tokensUsed: 40,
		});

		const plugin = {
			app: {
				vault: {
					configDir: '',
					getAbstractFileByPath: vi.fn(() => null),
					getMarkdownFiles: vi.fn(() => [f1, f2]),
					read: vi.fn(async () => '- [ ] Refactor auth'),
				},
			},
			settings: { memory: { enabled: false }, chat: { responseLanguage: 'ko' } },
		} as unknown as LuminaPlugin;

		await generatePeriodicRollup(plugin, {
			startDate: '2026-12-20',
			endDate: '2026-12-22',
			period: 'weekly',
		});

		const reducePrompt = vi.mocked(callBatchLlm).mock.calls[0]?.[4] ?? '';
		expect(reducePrompt).toContain('[[2026-12-20 회의록]]');
		expect(reducePrompt).toContain('[[2026-12-22 스프린트]]');
	});

	it('AI Memory 후보 추출 단계에서 AbortError가 발생하면 삼키지 않고 상위로 전파한다', async () => {
		const f1 = new TFile();
		f1.path = '2026-12-25.md';
		f1.basename = '2026-12-25';
		f1.extension = 'md';
		const ac = new AbortController();

		vi.mocked(callBatchLlm)
			.mockResolvedValueOnce({ text: '## Highlights\n- Done', tokensUsed: 30 })
			.mockImplementationOnce(async () => {
				ac.abort();
				const err = new Error('Operation aborted');
				err.name = 'AbortError';
				throw err;
			});

		const plugin = {
			app: {
				vault: {
					configDir: '',
					getAbstractFileByPath: vi.fn((p: string) => (p === f1.path ? f1 : null)),
					read: vi.fn(async () => 'Today note'),
				},
			},
			settings: { memory: { enabled: true }, chat: { responseLanguage: 'ko' } },
			memoryManager: { saveMemory: vi.fn() },
		} as unknown as LuminaPlugin;

		await expect(
			generatePeriodicRollup(plugin, {
				startDate: '2026-12-25',
				endDate: '2026-12-25',
				period: 'weekly',
				signal: ac.signal,
			}),
		).rejects.toMatchObject({ name: 'AbortError' });
	});

	it('Map 청크 호출은 클라우드에서 최대 3개 제한 병렬(순서 보존), 로컬에서는 직렬(1개)로 실행한다', async () => {
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(ALL_PRO_FEATURES),
		});

		const files = new Map<string, { file: TFile; content: string }>();
		const body = 'z'.repeat(1000);
		for (let day = 1; day <= 28; day++) {
			const date = `2026-12-${String(day).padStart(2, '0')}`;
			const f = new TFile();
			f.path = `${date}.md`;
			f.basename = date;
			f.extension = 'md';
			files.set(f.path, { file: f, content: body });
		}

		const runConcurrencyCase = async (providerType: 'openai' | 'ollama', baseUrl?: string) => {
			vi.mocked(callBatchLlm).mockReset();
			let inFlight = 0;
			let maxInFlight = 0;

			vi.mocked(callBatchLlm).mockImplementation(async (_plugin, _opts, filePath) => {
				if (filePath.startsWith('daily-rollup:chunk-')) {
					inFlight++;
					maxInFlight = Math.max(maxInFlight, inFlight);
					await new Promise((resolve) => setTimeout(resolve, 10));
					inFlight--;
					const idx = filePath.replace('daily-rollup:chunk-', '');
					return { text: `summary-${idx}`, tokensUsed: 10 };
				}
				return { text: '## Final\nDone', tokensUsed: 50 };
			});

			const plugin = {
				app: {
					vault: {
						configDir: '',
						getAbstractFileByPath: vi.fn((p: string) => files.get(p)?.file ?? null),
						read: vi.fn(async (f: TFile) => files.get(f.path)?.content ?? ''),
					},
				},
				settings: {
					memory: { enabled: false },
					chat: { responseLanguage: 'en' },
					connections: {
						providers: [
							{
								id: 'p1',
								type: providerType,
								baseUrl,
								credential: providerType === 'openai' ? 'sk-test' : '',
								availableModels: ['model-1'],
								isVerified: true,
							},
						],
					},
				},
			} as unknown as LuminaPlugin;

			await generatePeriodicRollup(plugin, {
				startDate: '2026-12-01',
				endDate: '2026-12-28',
				period: 'monthly',
			});

			const reducePrompt = vi.mocked(callBatchLlm).mock.calls[4]?.[4] ?? '';
			return { maxInFlight, reducePrompt };
		};

		const cloud = await runConcurrencyCase('openai');
		expect(cloud.maxInFlight).toBeGreaterThanOrEqual(2);
		expect(cloud.maxInFlight).toBeLessThanOrEqual(3);
		expect(cloud.reducePrompt.indexOf('summary-1')).toBeLessThan(cloud.reducePrompt.indexOf('summary-2'));
		expect(cloud.reducePrompt.indexOf('summary-2')).toBeLessThan(cloud.reducePrompt.indexOf('summary-3'));
		expect(cloud.reducePrompt.indexOf('summary-3')).toBeLessThan(cloud.reducePrompt.indexOf('summary-4'));

		const local = await runConcurrencyCase('ollama', 'http://localhost:11434');
		expect(local.maxInFlight).toBe(1);
	});

	it('saveRollupNoteToVault는 updateExistingPath가 일치하고 파일이 존재하면 기존 노트를 업데이트하고, 경로 변경/삭제 시 새로 생성한다', async () => {
		const existing = new TFile();
		existing.path = 'Reviews/Weekly Review.md';
		existing.extension = 'md';
		const modifySpy = vi.fn().mockResolvedValue(undefined);
		const createSpy = vi.fn(async (p: string) => {
			const f = new TFile();
			f.path = p;
			f.extension = 'md';
			return f;
		});
		const app = {
			vault: {
				configDir: '',
				getAllLoadedFiles: () => [existing],
				getAbstractFileByPath: vi.fn((p: string) => (p === existing.path ? existing : null)),
				createFolder: vi.fn().mockResolvedValue(undefined),
				create: createSpy,
				modify: modifySpy,
			},
		} as unknown as LuminaPlugin['app'];
		const plugin = { settings: { dailyNote: { rollupOutputFolder: 'Reviews' } } } as unknown as LuminaPlugin;

		const updated = await saveRollupNoteToVault(app, plugin, {
			period: 'weekly',
			title: 'Weekly Review',
			markdown: '## Updated',
			updateExistingPath: 'Reviews/Weekly Review.md',
		});
		expect(updated.updated).toBe(true);
		expect(updated.path).toBe('Reviews/Weekly Review.md');
		expect(modifySpy).toHaveBeenCalledWith(existing, '## Updated');
		expect(createSpy).not.toHaveBeenCalled();

		// 제목을 바꿔 경로가 달라지면 새 파일 생성
		const createdRenamed = await saveRollupNoteToVault(app, plugin, {
			period: 'weekly',
			title: 'Weekly Review v2',
			markdown: '## Renamed',
			updateExistingPath: 'Reviews/Weekly Review.md',
		});
		expect(createdRenamed.updated).toBe(false);
		expect(createdRenamed.path).toBe('Reviews/Weekly Review v2.md');
		expect(createSpy).toHaveBeenCalledWith('Reviews/Weekly Review v2.md', '## Renamed');

		// 기존 파일이 삭제된 경우에도 새 파일 생성
		vi.mocked(app.vault.getAbstractFileByPath).mockReturnValue(null);
		const createdMissing = await saveRollupNoteToVault(app, plugin, {
			period: 'weekly',
			title: 'Weekly Review',
			markdown: '## Recreated',
			updateExistingPath: 'Reviews/Weekly Review.md',
		});
		expect(createdMissing.updated).toBe(false);
		expect(createSpy).toHaveBeenCalledTimes(2);

		// 충돌 회피(_2.md)로 저장된 뒤 previousDesiredPath가 현재 기본 경로와 일치하면 _3.md 대신 _2.md를 업데이트
		const suffixed = new TFile();
		suffixed.path = 'Reviews/Weekly Review_2.md';
		suffixed.extension = 'md';
		vi.mocked(app.vault.getAbstractFileByPath).mockImplementation((p: string) =>
			p === suffixed.path ? suffixed : p === existing.path ? existing : null,
		);
		modifySpy.mockClear();
		const updatedSuffixed = await saveRollupNoteToVault(app, plugin, {
			period: 'weekly',
			title: 'Weekly Review',
			markdown: '## Updated v2',
			updateExistingPath: 'Reviews/Weekly Review_2.md',
			previousDesiredPath: 'Reviews/Weekly Review.md',
		});
		expect(updatedSuffixed.updated).toBe(true);
		expect(updatedSuffixed.path).toBe('Reviews/Weekly Review_2.md');
		expect(modifySpy).toHaveBeenCalledWith(suffixed, '## Updated v2');
	});

	it('generatePeriodicRollup은 memory 단계 진입 전에 onDraftReady를 호출해 초안을 조기 전달한다', async () => {
		const f = new TFile();
		f.path = '2026-12-25.md';
		f.basename = '2026-12-25';
		f.extension = 'md';
		const events: string[] = [];

		vi.mocked(callBatchLlm).mockImplementation(async (_plugin, _opts, filePath) => {
			if (filePath.includes('memory-candidates')) {
				events.push('memory');
				return { text: '{"candidates":[]}', tokensUsed: 10 };
			}
			events.push('reduce');
			return { text: '## 성과\n- 완료', tokensUsed: 100 };
		});

		const plugin = {
			app: {
				vault: {
					configDir: '',
					getAbstractFileByPath: vi.fn((p: string) => (p === f.path ? f : null)),
					getMarkdownFiles: vi.fn(() => [f]),
					read: vi.fn(async () => 'Work done today'),
				},
			},
			settings: {
				chat: { responseLanguage: 'ko' },
				memory: { enabled: true },
				dailyNote: {},
			},
			memoryManager: {
				saveMemory: vi.fn(),
			},
		} as unknown as LuminaPlugin;

		let draftMd = '';
		await generatePeriodicRollup(plugin, {
			startDate: '2026-12-25',
			endDate: '2026-12-25',
			period: 'weekly',
			onDraftReady: (draft) => {
				events.push('draft-ready');
				draftMd = draft.markdown;
			},
		});

		expect(draftMd).toBe('## 성과\n- 완료');
		expect(events).toEqual(['reduce', 'draft-ready', 'memory']);
	});

	it('generatePeriodicRollup은 단일 패스·Map-Reduce 모두 YAML과 AI 콜아웃을 제거해 본문 절삭과 자가 에코를 방지한다', async () => {
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(ALL_PRO_FEATURES),
		});

		const files = new Map<string, { file: TFile; content: string }>();
		const hugeAiCallout = '> [!tip]- Morning Briefing (2026-12-20)\n' + '> AI_ECHO_MARKER '.repeat(300) + '\n';
		const f1 = new TFile();
		f1.path = '2026-12-20.md';
		f1.basename = '2026-12-20';
		f1.extension = 'md';
		files.set(f1.path, {
			file: f1,
			content: `---\ntags: [daily]\n---\n\n${hugeAiCallout}\nREAL_USER_DIARY_SINGLE`,
		});

		const f2 = new TFile();
		f2.path = '2026-12-21.md';
		f2.basename = '2026-12-21';
		f2.extension = 'md';
		files.set(f2.path, {
			file: f2,
			content: `---\ntags: [daily]\n---\n\n> [!tip]- Morning Briefing (2026-12-21)\n> - [x] Completed briefing task (from [[2026-12-20]])\n`,
		});

		const plugin = {
			app: {
				vault: {
					configDir: '',
					getAbstractFileByPath: vi.fn((p: string) => files.get(p)?.file ?? null),
					read: vi.fn(async (f: TFile) => files.get(f.path)?.content ?? ''),
				},
			},
			settings: { memory: { enabled: false }, chat: { responseLanguage: 'en' } },
		} as unknown as LuminaPlugin;

		// 1) AI 콜아웃을 포함하면 4,500자가 넘지만, 정제 본문은 짧으므로 단일 패스로 유지
		vi.mocked(callBatchLlm).mockResolvedValueOnce({ text: '## Review\nDone', tokensUsed: 30 });
		const singleRes = await generatePeriodicRollup(plugin, {
			startDate: '2026-12-20',
			endDate: '2026-12-21',
			period: 'weekly',
		});
		expect(singleRes.usedMapReduce).toBe(false);
		const singlePrompt = vi.mocked(callBatchLlm).mock.calls[0]?.[4] ?? '';
		expect(singlePrompt).toContain('REAL_USER_DIARY_SINGLE');
		expect(singlePrompt).toContain('- [x] Completed briefing task');
		expect(singlePrompt).not.toContain('AI_ECHO_MARKER');
		expect(singlePrompt).not.toContain('tags: [daily]');

		// 2) 실제 사용자 본문이 24,000자를 넘어 Map-Reduce로 전환돼도 상단 AI 콜아웃이 앞쪽 3,500자를 차지하지 않음
		vi.mocked(callBatchLlm).mockReset();
		const longUserText = 'USER_CONTENT_'.repeat(2000);
		files.set(f1.path, {
			file: f1,
			content: `---\ntags: [daily]\n---\n\n${hugeAiCallout}\nUSER_HEAD_MARKER ${longUserText}`,
		});
		vi.mocked(callBatchLlm)
			.mockResolvedValueOnce({ text: 'Chunk summary', tokensUsed: 20 })
			.mockResolvedValueOnce({ text: '## Review\nDone', tokensUsed: 40 });
		const mapReduceRes = await generatePeriodicRollup(plugin, {
			startDate: '2026-12-20',
			endDate: '2026-12-21',
			period: 'weekly',
		});
		expect(mapReduceRes.usedMapReduce).toBe(true);
		const chunkPrompt = vi.mocked(callBatchLlm).mock.calls[0]?.[4] ?? '';
		expect(chunkPrompt).toContain('USER_HEAD_MARKER');
		expect(chunkPrompt).not.toContain('AI_ECHO_MARKER');
		expect(chunkPrompt).not.toContain('tags: [daily]');
	});
});

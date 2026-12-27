import { describe, it, expect, vi, beforeEach } from 'vitest';
import { TFile, type App } from 'obsidian';
import type LuminaPlugin from '../../main';
import { callBatchLlm } from '../../core/vault/vaultLlmHelper';
import {
	ALL_PRO_FEATURES,
	resetEntitlementState,
	setEntitlementState,
} from '../../core/store/entitlementStore';
import * as dailyTemplates from './dailyTemplates';
import {
	applyDailyBriefingToNote,
	buildEveningWrapupPrompt,
	buildMorningBriefingPrompt,
	generateDailyBriefing,
	stripOuterCalloutWrapper,
	undoDailyBriefingInsert,
} from './dailyBriefingService';
import { debugLogger } from '../../shared/debugLogger';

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
		resetEntitlementState();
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

	it('브리핑/랩업 1차 호출은 reasoning 미전달(auto) + 최소 8192(사용자 설정 우선) + failOnTruncated: true로 실행된다', async () => {
		const dailyFile = new TFile();
		dailyFile.path = '2026-12-24.md';
		dailyFile.basename = '2026-12-24';
		dailyFile.extension = 'md';

		const todayFile = new TFile();
		todayFile.path = '2026-12-25.md';
		todayFile.basename = '2026-12-25';
		todayFile.extension = 'md';

		const plugin = {
			app: {
				vault: {
					configDir: '',
					getAbstractFileByPath: vi.fn((p: string) => {
						if (p === dailyFile.path) return dailyFile;
						if (p === todayFile.path) return todayFile;
						return null;
					}),
					getMarkdownFiles: vi.fn(() => []),
					read: vi.fn(async () => '- [ ] Write tests'),
				},
			},
			settings: {
				chat: { responseLanguage: 'ko', maxOutputTokens: 16384 },
				rag: { excludePaths: [] },
			},
		} as unknown as LuminaPlugin;

		await generateDailyBriefing(plugin, 'morning', { targetDate: '2026-12-25' });
		expect(callBatchLlm).toHaveBeenNthCalledWith(
			1,
			plugin,
			expect.any(Object),
			'daily-briefing:2026-12-25',
			'Morning Briefing',
			expect.any(String),
			undefined,
			16384,
			{ failOnTruncated: true },
		);

		vi.mocked(callBatchLlm).mockClear();
		(plugin.settings.chat as { maxOutputTokens?: number }).maxOutputTokens = 1400;
		await generateDailyBriefing(plugin, 'evening', { targetDate: '2026-12-25' });
		expect(callBatchLlm).toHaveBeenNthCalledWith(
			1,
			plugin,
			expect.any(Object),
			'daily-wrapup:2026-12-25',
			'Evening Wrap-up',
			expect.any(String),
			undefined,
			8192,
			{ failOnTruncated: true },
		);
	});

	it('1차 호출이 잘림 에러(MAX_TOKENS)를 던지면 reasoning: off로 1회 자동 재시도해 복구한다', async () => {
		const dailyFile = new TFile();
		dailyFile.path = '2026-12-24.md';
		dailyFile.basename = '2026-12-24';
		dailyFile.extension = 'md';

		const plugin = {
			app: {
				vault: {
					configDir: '',
					getAbstractFileByPath: vi.fn((p: string) => (p === dailyFile.path ? dailyFile : null)),
					getMarkdownFiles: vi.fn(() => []),
					read: vi.fn(async () => '- [ ] Release v2'),
				},
			},
			settings: { chat: { responseLanguage: 'ko' }, rag: { excludePaths: [] } },
		} as unknown as LuminaPlugin;

		vi.mocked(callBatchLlm)
			.mockRejectedValueOnce(new Error('LLM output was truncated due to max output token limit (finishReason: MAX_TOKENS).'))
			.mockResolvedValueOnce({ text: '- Recovered briefing', tokensUsed: 200 });

		const res = await generateDailyBriefing(plugin, 'morning', { targetDate: '2026-12-25' });
		expect(res.markdown).toContain('- Recovered briefing');
		expect(callBatchLlm).toHaveBeenCalledTimes(2);
		expect(vi.mocked(callBatchLlm).mock.calls[1]?.[7]).toEqual({
			reasoning: { effort: 'off' },
		});
	});

	it('1차 호출이 추론 소진으로 빈 문자열을 반환하면 1회 자동 재시도한다', async () => {
		const dailyFile = new TFile();
		dailyFile.path = '2026-12-24.md';
		dailyFile.basename = '2026-12-24';
		dailyFile.extension = 'md';

		const plugin = {
			app: {
				vault: {
					configDir: '',
					getAbstractFileByPath: vi.fn((p: string) => (p === dailyFile.path ? dailyFile : null)),
					getMarkdownFiles: vi.fn(() => []),
					read: vi.fn(async () => '- [ ] Release v2'),
				},
			},
			settings: { chat: { responseLanguage: 'ko' }, rag: { excludePaths: [] } },
		} as unknown as LuminaPlugin;

		vi.mocked(callBatchLlm)
			.mockResolvedValueOnce({ text: '   ', tokensUsed: 8192 })
			.mockResolvedValueOnce({ text: '- Retry briefing', tokensUsed: 180 });

		const res = await generateDailyBriefing(plugin, 'morning', { targetDate: '2026-12-25' });
		expect(res.markdown).toContain('- Retry briefing');
		expect(callBatchLlm).toHaveBeenCalledTimes(2);
	});

	it('2차 재시도에서 본문이 남아 있는 잘림이면 보존하고 빈 응답이면 에러를 던져 삽입을 차단한다', async () => {
		const dailyFile = new TFile();
		dailyFile.path = '2026-12-24.md';
		dailyFile.basename = '2026-12-24';
		dailyFile.extension = 'md';

		const plugin = {
			app: {
				vault: {
					configDir: '',
					getAbstractFileByPath: vi.fn((p: string) => (p === dailyFile.path ? dailyFile : null)),
					getMarkdownFiles: vi.fn(() => []),
					read: vi.fn(async () => '- [ ] Release v2'),
				},
			},
			settings: { chat: { responseLanguage: 'ko' }, rag: { excludePaths: [] } },
		} as unknown as LuminaPlugin;

		vi.mocked(callBatchLlm)
			.mockRejectedValueOnce(new Error('LLM output was truncated due to max output token limit (finishReason: length).'))
			.mockResolvedValueOnce({ text: '- Truncated but kept', tokensUsed: 8192, truncated: true });

		const partialRes = await generateDailyBriefing(plugin, 'morning', { targetDate: '2026-12-25' });
		expect(partialRes.markdown).toContain('- Truncated but kept');

		vi.mocked(callBatchLlm)
			.mockResolvedValueOnce({ text: '', tokensUsed: 8192 })
			.mockResolvedValueOnce({ text: '  ', tokensUsed: 8192 });

		await expect(
			generateDailyBriefing(plugin, 'morning', { targetDate: '2026-12-25' }),
		).rejects.toThrow('empty response');
	});

	it('일반 네트워크 오류나 AbortError에서는 재시도하지 않고 즉시 에러를 전파한다', async () => {
		const dailyFile = new TFile();
		dailyFile.path = '2026-12-24.md';
		dailyFile.basename = '2026-12-24';
		dailyFile.extension = 'md';

		const plugin = {
			app: {
				vault: {
					configDir: '',
					getAbstractFileByPath: vi.fn((p: string) => (p === dailyFile.path ? dailyFile : null)),
					getMarkdownFiles: vi.fn(() => []),
					read: vi.fn(async () => '- [ ] Release v2'),
				},
			},
			settings: { chat: { responseLanguage: 'ko' }, rag: { excludePaths: [] } },
		} as unknown as LuminaPlugin;

		vi.mocked(callBatchLlm).mockRejectedValueOnce(new Error('Network offline'));
		await expect(
			generateDailyBriefing(plugin, 'morning', { targetDate: '2026-12-25' }),
		).rejects.toThrow('Network offline');
		expect(callBatchLlm).toHaveBeenCalledTimes(1);

		vi.mocked(callBatchLlm).mockClear();
		const abortErr = new Error('Aborted');
		abortErr.name = 'AbortError';
		vi.mocked(callBatchLlm).mockRejectedValueOnce(abortErr);
		await expect(
			generateDailyBriefing(plugin, 'morning', { targetDate: '2026-12-25' }),
		).rejects.toThrow('Aborted');
		expect(callBatchLlm).toHaveBeenCalledTimes(1);
	});

	it('모닝과 이브닝 커스텀 템플릿을 분리해 적용하고 YAML 프론트매터는 제거한다', async () => {
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(ALL_PRO_FEATURES),
		});

		const dailyFile = new TFile();
		dailyFile.path = '2026-12-24.md';
		dailyFile.basename = '2026-12-24';
		dailyFile.extension = 'md';

		const todayFile = new TFile();
		todayFile.path = '2026-12-25.md';
		todayFile.basename = '2026-12-25';
		todayFile.extension = 'md';

		const morningTpl = new TFile();
		morningTpl.path = 'Templates/Morning.md';
		morningTpl.basename = 'Morning';
		morningTpl.extension = 'md';

		const eveningTpl = new TFile();
		eveningTpl.path = 'Templates/Evening.md';
		eveningTpl.basename = 'Evening';
		eveningTpl.extension = 'md';

		const contents: Record<string, string> = {
			[dailyFile.path]: '- [ ] Ship feature',
			[todayFile.path]: '- [x] Done task\n- [ ] Open task',
			[morningTpl.path]: '---\ntags:\n  - morning\n---\n\n**MORNING_SECTION**',
			[eveningTpl.path]: '**EVENING_SECTION**',
		};

		const plugin = {
			app: {
				vault: {
					configDir: '.obsidian',
					getAbstractFileByPath: vi.fn((p: string) => {
						if (p === dailyFile.path) return dailyFile;
						if (p === todayFile.path) return todayFile;
						if (p === morningTpl.path) return morningTpl;
						if (p === eveningTpl.path) return eveningTpl;
						return null;
					}),
					getMarkdownFiles: vi.fn(() => []),
					read: vi.fn(async (f: TFile) => contents[f.path] ?? ''),
				},
			},
			settings: {
				chat: { responseLanguage: 'ko' },
				rag: { excludePaths: [] },
				dailyNote: {
					customBriefingTemplatePath: morningTpl.path,
					customWrapupTemplatePath: eveningTpl.path,
				},
			},
		} as unknown as LuminaPlugin;

		await generateDailyBriefing(plugin, 'morning', { targetDate: '2026-12-25' });
		const morningPrompt = vi.mocked(callBatchLlm).mock.calls[0]?.[4] ?? '';
		expect(morningPrompt).toContain('**MORNING_SECTION**');
		expect(morningPrompt).not.toContain('tags:');
		expect(morningPrompt).not.toContain('EVENING_SECTION');

		vi.mocked(callBatchLlm).mockClear();
		await generateDailyBriefing(plugin, 'evening', { targetDate: '2026-12-25' });
		const eveningPrompt = vi.mocked(callBatchLlm).mock.calls[0]?.[4] ?? '';
		expect(eveningPrompt).toContain('**EVENING_SECTION**');
		expect(eveningPrompt).not.toContain('MORNING_SECTION');
	});

	it('커스텀 템플릿이 없으면 기본 구조로 폴백하며 알림 옵션을 존중한다', async () => {
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(ALL_PRO_FEATURES),
		});
		const warnSpy = vi.spyOn(debugLogger, 'logWarn').mockImplementation(() => {});
		const resolveSpy = vi.spyOn(dailyTemplates, 'resolveDailyCustomTemplateForRun');

		const dailyFile = new TFile();
		dailyFile.path = '2026-12-24.md';
		dailyFile.basename = '2026-12-24';
		dailyFile.extension = 'md';

		const plugin = {
			app: {
				vault: {
					configDir: '.obsidian',
					getAbstractFileByPath: vi.fn((p: string) => (p === dailyFile.path ? dailyFile : null)),
					getMarkdownFiles: vi.fn(() => []),
					read: vi.fn(async () => '- [ ] Release v2'),
				},
			},
			settings: {
				chat: { responseLanguage: 'ko' },
				rag: { excludePaths: [] },
				dailyNote: { customBriefingTemplatePath: 'Templates/Missing.md' },
			},
		} as unknown as LuminaPlugin;

		// 기본값: 폴백 알림 활성화
		await generateDailyBriefing(plugin, 'morning', { targetDate: '2026-12-25' });
		expect(resolveSpy).toHaveBeenCalledWith(
			plugin.app,
			'morning',
			'Templates/Missing.md',
			{ isPro: true, stripFrontmatter: true, notifyOnFallback: true },
		);
		expect(warnSpy).toHaveBeenCalledTimes(1);
		expect(vi.mocked(callBatchLlm).mock.calls[0]?.[4]).toContain('Top 3 recommended priorities');

		// notifyOnTemplateFallback: false (MCP 등)
		resolveSpy.mockClear();
		warnSpy.mockClear();
		await generateDailyBriefing(plugin, 'morning', {
			targetDate: '2026-12-25',
			notifyOnTemplateFallback: false,
		});
		expect(resolveSpy).toHaveBeenCalledWith(
			plugin.app,
			'morning',
			'Templates/Missing.md',
			{ isPro: true, stripFrontmatter: true, notifyOnFallback: false },
		);
		expect(warnSpy).toHaveBeenCalledTimes(1);

		// 컨텍스트가 없으면 템플릿 로드/폴백 알림 자체를 건너뜀
		resolveSpy.mockClear();
		warnSpy.mockClear();
		vi.mocked(plugin.app.vault.getAbstractFileByPath).mockReturnValue(null);
		const emptyRes = await generateDailyBriefing(plugin, 'morning', { targetDate: '2026-12-25' });
		expect(emptyRes.emptyContext).toBe(true);
		expect(resolveSpy).not.toHaveBeenCalled();
		expect(warnSpy).not.toHaveBeenCalled();

		resolveSpy.mockRestore();
		warnSpy.mockRestore();
	});

	it('buildMorningBriefingPrompt와 buildEveningWrapupPrompt는 순수하게 프롬프트를 조립한다', () => {
		const morning = buildMorningBriefingPrompt(
			{
				targetDate: '2026-12-25',
				dailyNotes: [],
				openTasks: [{ text: 'Write tests', completed: false, sourceDate: '2026-12-24', sourcePath: '2026-12-24.md' }],
				recentNotes: [],
				memoryLines: ['[Global] Prefer concise summaries'],
				hasAnyData: true,
			},
			'2026-12-25',
			'Write in Korean.',
			'',
		);
		expect(morning).toContain('Write tests');
		expect(morning).toContain('Long-Term Memory');

		const evening = buildEveningWrapupPrompt(
			{
				targetDate: '2026-12-25',
				todayNote: null,
				modifiedTodayNotes: [{ path: 'Note.md', basename: 'Note', mtime: 1, excerpt: 'Done work' }],
				hasAnyData: true,
			},
			'2026-12-25',
			'Write in Korean.',
			'**Custom**',
		);
		expect(evening).toContain('**Custom**');
		expect(evening).toContain('[[Note]]');

		// 커스텀 basename이 있으면 ISO 날짜 대신 실제 파일 basename으로 wikilink를 주입한다
		const morningCustom = buildMorningBriefingPrompt(
			{
				targetDate: '2026-12-25',
				dailyNotes: [],
				openTasks: [
					{
						text: 'Follow up',
						completed: false,
						sourceDate: '2026-12-24',
						sourcePath: '2026-12-24 회의록.md',
						sourceBasename: '2026-12-24 회의록',
					},
				],
				recentNotes: [],
				memoryLines: [],
				hasAnyData: true,
			},
			'2026-12-25',
			'Write in Korean.',
			'',
		);
		expect(morningCustom).toContain('[[2026-12-24 회의록]]');
		expect(morningCustom).not.toContain('(from [[2026-12-24]])');
	});

	it('stripOuterCalloutWrapper는 전체가 콜아웃으로 감싸진 응답만 외곽 1겹을 벗기고 내부 인용구는 보존한다', () => {
		const wrapped = '> [!tip]- Morning Briefing\n> - Item 1\n> - Item 2\n>';
		expect(stripOuterCalloutWrapper(wrapped)).toBe('- Item 1\n- Item 2');

		const mixedWithNormalText = '> [!note] 참고\n> 내용\n\n일반 본문입니다.';
		expect(stripOuterCalloutWrapper(mixedWithNormalText)).toBe(mixedWithNormalText);

		const plainWithQuote = '핵심 요약\n> 인용된 문장';
		expect(stripOuterCalloutWrapper(plainWithQuote)).toBe(plainWithQuote);

		const nestedHeaderOnly = '> [!tip]- Empty';
		expect(stripOuterCalloutWrapper(nestedHeaderOnly)).toBe(nestedHeaderOnly);
	});

	it('applyDailyBriefingToNote는 replace 전략으로 기존 동일 날짜 콜아웃을 교체하고, undoDailyBriefingInsert는 수정 후에도 2단계 폴백으로 제거한다', async () => {
		let content = '---\ntitle: Today\n---\n\n> [!tip]- Morning Briefing (2026-12-26)\n> - [ ] Old task\n\nMy body';
		const file = new TFile();
		file.path = '2026-12-26.md';
		file.extension = 'md';
		const processSpy = vi.fn(async (_f: TFile, fn: (raw: string) => string) => {
			content = fn(content);
			return content;
		});

		const app = {
			vault: {
				configDir: '',
				getAbstractFileByPath: vi.fn((p: string) => (p === file.path ? file : null)),
				getMarkdownFiles: vi.fn(() => [file]),
				process: processSpy,
				read: vi.fn(async () => content),
				modify: vi.fn(async (_f: TFile, next: string) => {
					content = next;
				}),
			},
		} as unknown as App;

		const applied = await applyDailyBriefingToNote(app, {
			mode: 'morning',
			targetDate: '2026-12-26',
			markdown: '> [!tip]- Morning Briefing (2026-12-26)\n> - [ ] Replaced task',
			conflictStrategy: 'replace',
		});

		expect(processSpy).toHaveBeenCalledTimes(1);
		expect(applied.replacedBlock).toBe(
			'> [!tip]- Morning Briefing (2026-12-26)\n> - [ ] Old task',
		);
		expect(content).toContain('Replaced task');
		expect(content).not.toContain('Old task');
		expect(content.match(/Morning Briefing \(2026-12-26\)/g)).toHaveLength(1);

		// replace 모드 Undo: restoreBlock 전달 시 정확 일치 및 체크박스 토글 후 2단계 폴백 모두 이전 원문 복원
		const restoredExact = await undoDailyBriefingInsert(app, applied.path, applied.insertedBlock, {
			mode: 'morning',
			targetDate: '2026-12-26',
			restoreBlock: applied.replacedBlock,
		});
		expect(restoredExact).toBe(true);
		expect(content).toContain('Old task');
		expect(content).not.toContain('Replaced task');

		// 다시 교체 후 체크박스를 토글해 정확 일치가 깨진 상태에서도 2단계 폴백으로 이전 원문 복원
		const appliedAgain = await applyDailyBriefingToNote(app, {
			mode: 'morning',
			targetDate: '2026-12-26',
			markdown: '> [!tip]- Morning Briefing (2026-12-26)\n> - [ ] Replaced task',
			conflictStrategy: 'replace',
		});
		content = content.replace('> - [ ] Replaced task', '> - [x] Replaced task');
		const restoredFallback = await undoDailyBriefingInsert(
			app,
			appliedAgain.path,
			appliedAgain.insertedBlock,
			{
				mode: 'morning',
				targetDate: '2026-12-26',
				restoreBlock: appliedAgain.replacedBlock,
			},
		);
		expect(restoredFallback).toBe(true);
		expect(content).toContain('Old task');
		expect(content).not.toContain('Replaced task');

		// append 모드(restoreBlock 미전달)에서는 사용자가 체크박스를 토글한 뒤에도 2단계 폴백으로 블록 제거
		content = content.replace('> - [ ] Old task', '> - [x] Old task');
		const undone = await undoDailyBriefingInsert(app, applied.path, applied.insertedBlock, {
			mode: 'morning',
			targetDate: '2026-12-26',
		});
		expect(undone).toBe(true);
		expect(content).not.toContain('Morning Briefing');
		expect(content).toContain('My body');
	});

	it('replace 모드 Undo 시 이전 브리핑의 $$·$&·$`·$\'·$100 특수 치환 패턴을 LF/CRLF 모두 리터럴 그대로 복원한다', async () => {
		const specialOldBlock = [
			'> [!tip]- Morning Briefing (2026-12-26)',
			'> - 수식: $$E = mc^2$$',
			"> - 패턴: $& / $` / $' / $100",
		].join('\n');
		const newBlock = [
			'> [!tip]- Morning Briefing (2026-12-26)',
			'> - Replaced content',
		].join('\n');

		for (const eol of ['\n', '\r\n'] as const) {
			const original = [
				'---',
				'title: Formula Test',
				'---',
				'',
				specialOldBlock.replace(/\n/g, eol),
				'',
				'Surrounding note body',
			].join(eol);
			let content = original;
			const file = new TFile();
			file.path = '2026-12-26.md';
			file.extension = 'md';

			const app = {
				vault: {
					configDir: '',
					getAbstractFileByPath: vi.fn((p: string) => (p === file.path ? file : null)),
					getMarkdownFiles: vi.fn(() => [file]),
					process: vi.fn(async (_f: TFile, fn: (raw: string) => string) => {
						content = fn(content);
						return content;
					}),
					read: vi.fn(async () => content),
					modify: vi.fn(async (_f: TFile, next: string) => {
						content = next;
					}),
				},
			} as unknown as App;

			const applied = await applyDailyBriefingToNote(app, {
				mode: 'morning',
				targetDate: '2026-12-26',
				markdown: newBlock,
				conflictStrategy: 'replace',
			});
			expect(content).toContain('Replaced content');

			// 첫 번째 분기(content.includes(targetBlock)) 및 CRLF 정규화 분기 모두 검증
			const targetBlock = eol === '\r\n'
				? applied.insertedBlock.replace(/\r\n/g, '\n')
				: applied.insertedBlock;
			const undone = await undoDailyBriefingInsert(app, applied.path, targetBlock, {
				mode: 'morning',
				targetDate: '2026-12-26',
				restoreBlock: applied.replacedBlock,
			});
			expect(undone).toBe(true);
			expect(content).toBe(original);
		}
	});

	it('buildMorningBriefingPrompt는 todayNote에 본문 또는 미완료 태스크가 있을 때만 오늘 노트 섹션을 포함한다', () => {
		const baseCtx = {
			targetDate: '2026-12-26',
			dailyNotes: [],
			openTasks: [],
			recentNotes: [],
			memoryLines: [],
			hasAnyData: true,
		};

		const withoutToday = buildMorningBriefingPrompt(baseCtx, '2026-12-26', 'Write in Korean.', '');
		expect(withoutToday).not.toContain('Today’s Daily Note');

		const emptyToday = buildMorningBriefingPrompt(
			{
				...baseCtx,
				todayNote: {
					date: '2026-12-26',
					path: '2026-12-26.md',
					basename: '2026-12-26',
					content: '',
					cleanedContent: '',
					excerpt: '',
					openTasks: [],
					completedTasks: [],
				},
			},
			'2026-12-26',
			'Write in Korean.',
			'',
		);
		expect(emptyToday).not.toContain('Today’s Daily Note');

		const withToday = buildMorningBriefingPrompt(
			{
				...baseCtx,
				todayNote: {
					date: '2026-12-26',
					path: '2026-12-26.md',
					basename: '2026-12-26',
					content: 'Morning standup notes\n- [ ] Prepare demo',
					cleanedContent: 'Morning standup notes\n- [ ] Prepare demo',
					excerpt: 'Morning standup notes\n- [ ] Prepare demo',
					openTasks: [
						{
							text: 'Prepare demo',
							completed: false,
							sourceDate: '2026-12-26',
							sourcePath: '2026-12-26.md',
							sourceBasename: '2026-12-26',
						},
					],
					completedTasks: [],
				},
			},
			'2026-12-26',
			'Write in Korean.',
			'',
		);
		expect(withToday).toContain('## Today’s Daily Note (Already Written: [[2026-12-26]])');
		expect(withToday).toContain('Morning standup notes');
		expect(withToday).toContain('### Today’s Open Tasks');
		expect(withToday).toContain('- [ ] Prepare demo');
	});
});

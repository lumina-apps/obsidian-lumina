import { describe, it, expect, vi, afterEach } from 'vitest';
import { TFile } from 'obsidian';
import type LuminaPlugin from '../../main';
import { getActiveProject } from '../../core/store/projectStore';
import {
	collectBriefingContext,
	collectRollupContext,
	collectWrapupContext,
	extractTasksFromMarkdown,
} from './dailyContextCollector';
import { DEFAULT_DAILY_NOTE_PREFERENCES } from './dailyPreferences';

vi.mock('../../core/store/projectStore', () => ({
	getActiveProject: vi.fn(() => ({ ragExcludedPaths: [] })),
}));

function makeFile(path: string, mtime: number, ctime = mtime): TFile {
	const f = new TFile();
	f.path = path;
	f.name = path.split('/').pop() ?? path;
	f.basename = f.name.replace(/\.md$/i, '');
	f.extension = 'md';
	f.stat = { size: 100, mtime, ctime };
	return f;
}

describe('dailyContextCollector', () => {
	afterEach(() => {
		vi.mocked(getActiveProject).mockReturnValue({
			ragExcludedPaths: [],
		} as unknown as ReturnType<typeof getActiveProject>);
		vi.restoreAllMocks();
	});

	it('extractTasksFromMarkdown은 코드펜스 내부 태스크를 무시하고 중복을 제거한다', () => {
		const md = [
			'- [ ] Write docs',
			'- [ ]   write   docs  ',
			'```md',
			'- [ ] Fake code task',
			'```',
			'~~~',
			'- [x] Another fake',
			'~~~',
			'- [x] Ship release',
		].join('\n');

		const tasks = extractTasksFromMarkdown(md, '2026-12-25', '2026-12-25.md');
		expect(tasks).toHaveLength(2);
		expect(tasks[0]).toMatchObject({ text: 'Write docs', completed: false });
		expect(tasks[1]).toMatchObject({ text: 'Ship release', completed: true });
	});

	it('collectBriefingContext는 메모리 비활성 시 안전 폴백하고 최근 수정 노트 상한 및 제외 경로를 준수한다', async () => {
		vi.mocked(getActiveProject).mockReturnValue({
			ragExcludedPaths: ['Private'],
		} as unknown as ReturnType<typeof getActiveProject>);
		const now = new Date(2026, 11, 25, 9, 0, 0).getTime();
		const dailyPrev = makeFile('2026-12-24.md', now - 10000);
		const noteA = makeFile('Projects/A.md', now - 1000);
		const noteB = makeFile('Projects/B.md', now - 2000);
		const excluded = makeFile('Private/Secret.md', now - 500);
		const contents = new Map<string, string>([
			[dailyPrev.path, '- [ ] Follow up with team'],
			[noteA.path, 'Working on A'],
			[noteB.path, 'Working on B'],
			[excluded.path, 'Top secret'],
		]);

		const plugin = {
			app: {
				vault: {
					configDir: '',
					getAbstractFileByPath: vi.fn((p: string) =>
						p === dailyPrev.path ? dailyPrev : null,
					),
					getMarkdownFiles: vi.fn(() => [dailyPrev, noteA, noteB, excluded]),
					read: vi.fn(async (f: TFile) => contents.get(f.path) ?? ''),
				},
			},
			settings: {
				rag: { excludePaths: ['Private'] },
				memory: { enabled: false },
			},
			memoryManager: null,
		} as unknown as LuminaPlugin;

		const ctx = await collectBriefingContext(
			plugin,
			{ ...DEFAULT_DAILY_NOTE_PREFERENCES, maxRecentNotes: 1, briefingLookbackDays: 3 },
			'2026-12-25',
		);

		expect(ctx.dailyNotes).toHaveLength(1);
		expect(ctx.openTasks).toHaveLength(1);
		expect(ctx.memoryLines).toEqual([]);
		expect(ctx.recentNotes.map((n) => n.path)).toEqual(['Projects/A.md']);
		expect(ctx.hasAnyData).toBe(true);
	});

	it('collectWrapupContext는 오늘 수정된 노트만 수집한다', async () => {
		const todayMorning = new Date(2026, 11, 25, 10, 0, 0).getTime();
		const yesterday = new Date(2026, 11, 24, 15, 0, 0).getTime();
		const todayDaily = makeFile('2026-12-25.md', todayMorning);
		const modifiedToday = makeFile('Spec.md', todayMorning + 5000);
		const oldNote = makeFile('Old.md', yesterday);
		const contents = new Map<string, string>([
			[todayDaily.path, '- [x] Finished spec\n- [ ] Review PR'],
			[modifiedToday.path, 'Updated spec body'],
			[oldNote.path, 'Old content'],
		]);

		const plugin = {
			app: {
				vault: {
					configDir: '',
					getAbstractFileByPath: vi.fn((p: string) => (p === todayDaily.path ? todayDaily : null)),
					getMarkdownFiles: vi.fn(() => [todayDaily, modifiedToday, oldNote]),
					read: vi.fn(async (f: TFile) => contents.get(f.path) ?? ''),
				},
			},
			settings: { rag: { excludePaths: [] } },
		} as unknown as LuminaPlugin;

		const ctx = await collectWrapupContext(plugin, DEFAULT_DAILY_NOTE_PREFERENCES, '2026-12-25');
		expect(ctx.todayNote?.completedTasks).toHaveLength(1);
		expect(ctx.todayNote?.openTasks).toHaveLength(1);
		expect(ctx.modifiedTodayNotes.map((n) => n.path)).toEqual(['Spec.md']);
	});

	it('collectRollupContext는 2일 이상 반복 미완료된 태스크를 식별한다', async () => {
		const f1 = makeFile('2026-12-20.md', 100);
		const f2 = makeFile('2026-12-22.md', 200);
		const map = new Map<string, string>([
			[f1.path, '- [ ] Clean backlog\n- [x] Done 1'],
			[f2.path, '- [ ] Clean backlog\n- [ ] One-off'],
		]);
		const plugin = {
			app: {
				vault: {
					configDir: '',
					getAbstractFileByPath: vi.fn((p: string) => (p === f1.path ? f1 : p === f2.path ? f2 : null)),
					read: vi.fn(async (f: TFile) => map.get(f.path) ?? ''),
				},
			},
		} as unknown as LuminaPlugin;

		const ctx = await collectRollupContext(plugin, '2026-12-20', '2026-12-23');
		expect(ctx.dailyNotes).toHaveLength(2);
		expect(ctx.recurringOpenTasks).toHaveLength(1);
		expect(ctx.recurringOpenTasks[0]).toMatchObject({
			text: 'Clean backlog',
			occurrences: 2,
			dates: ['2026-12-20', '2026-12-22'],
			basenames: ['2026-12-20', '2026-12-22'],
		});
	});

	it('제목이 붙은 커스텀 데일리노트에서 sourceBasename과 recurringOpenTasks.basenames를 실제 파일 basename으로 보존한다', async () => {
		const now = new Date(2026, 11, 25, 9, 0, 0).getTime();
		const d1 = makeFile('2026-12-20 회의록.md', now - 2000);
		const d2 = makeFile('2026-12-22 스프린트.md', now - 1000);
		const contents = new Map<string, string>([
			[d1.path, '- [ ] Clean backlog'],
			[d2.path, '- [ ] Clean backlog'],
		]);
		const plugin = {
			app: {
				vault: {
					configDir: '',
					getAbstractFileByPath: vi.fn(() => null),
					getMarkdownFiles: vi.fn(() => [d1, d2]),
					read: vi.fn(async (f: TFile) => contents.get(f.path) ?? ''),
				},
			},
			settings: {
				rag: { excludePaths: [] },
				memory: { enabled: false },
			},
			memoryManager: null,
		} as unknown as LuminaPlugin;

		const briefing = await collectBriefingContext(
			plugin,
			{ ...DEFAULT_DAILY_NOTE_PREFERENCES, briefingLookbackDays: 6 },
			'2026-12-25',
		);
		expect(briefing.openTasks[0]?.sourceBasename).toBe('2026-12-20 회의록');

		const rollup = await collectRollupContext(plugin, '2026-12-20', '2026-12-22');
		expect(rollup.recurringOpenTasks[0]).toMatchObject({
			text: 'Clean backlog',
			occurrences: 2,
			dates: ['2026-12-20', '2026-12-22'],
			basenames: ['2026-12-20 회의록', '2026-12-22 스프린트'],
		});
	});

	it('폴백 오늘 노트를 todayNote로 인식하고 recentNotes/modifiedTodayNotes에서 중복 제외한다', async () => {
		const todayMorning = new Date(2026, 11, 25, 10, 0, 0).getTime();
		const fallbackToday = makeFile('2026-12-25 회의록.md', todayMorning);
		const otherNote = makeFile('Notes/Other.md', todayMorning + 1000);
		const contents = new Map<string, string>([
			[fallbackToday.path, '- [ ] Follow up meeting'],
			[otherNote.path, 'Other note body'],
		]);

		const plugin = {
			app: {
				vault: {
					configDir: '',
					getAbstractFileByPath: vi.fn(() => null),
					getMarkdownFiles: vi.fn(() => [fallbackToday, otherNote]),
					read: vi.fn(async (f: TFile) => contents.get(f.path) ?? ''),
				},
			},
			settings: {
				rag: { excludePaths: [] },
				memory: { enabled: false },
			},
			memoryManager: null,
		} as unknown as LuminaPlugin;

		const wrapup = await collectWrapupContext(plugin, DEFAULT_DAILY_NOTE_PREFERENCES, '2026-12-25');
		expect(wrapup.todayNote?.path).toBe('2026-12-25 회의록.md');
		expect(wrapup.modifiedTodayNotes.map((n) => n.path)).toEqual(['Notes/Other.md']);

		const briefing = await collectBriefingContext(plugin, DEFAULT_DAILY_NOTE_PREFERENCES, '2026-12-25');
		expect(briefing.recentNotes.map((n) => n.path)).toEqual(['Notes/Other.md']);
	});

	it('다수 파일 필터링 시 getActiveProject를 루프당 1회만 호출한다', async () => {
		vi.mocked(getActiveProject).mockClear();
		const now = new Date(2026, 11, 25, 9, 0, 0).getTime();
		const files = Array.from({ length: 10 }, (_, i) => makeFile(`Notes/N${i}.md`, now - i * 100));
		const plugin = {
			app: {
				vault: {
					configDir: '.obsidian',
					getAbstractFileByPath: vi.fn(() => null),
					getMarkdownFiles: vi.fn(() => files),
					read: vi.fn(async () => 'Sample'),
				},
			},
			settings: {
				rag: { excludePaths: [] },
				memory: { enabled: false },
			},
			memoryManager: null,
		} as unknown as LuminaPlugin;

		await collectBriefingContext(plugin, DEFAULT_DAILY_NOTE_PREFERENCES, '2026-12-25');
		expect(getActiveProject).toHaveBeenCalledTimes(1);

		vi.mocked(getActiveProject).mockClear();
		await collectWrapupContext(plugin, DEFAULT_DAILY_NOTE_PREFERENCES, '2026-12-25');
		expect(getActiveProject).toHaveBeenCalledTimes(1);
	});

	it('이후 날짜 또는 오늘 노트에 완료된 태스크는 미완료/반복 미완료에서 제외하고 재등록된 루틴 태스크는 유지한다', async () => {
		const now = new Date(2026, 11, 25, 9, 0, 0).getTime();
		const d1 = makeFile('2026-12-20.md', now - 4000);
		const d2 = makeFile('2026-12-21.md', now - 3000);
		const d3 = makeFile('2026-12-22.md', now - 2000);
		const d4 = makeFile('2026-12-23.md', now - 1000);
		const today = makeFile('2026-12-25.md', now);
		const contents = new Map<string, string>([
			[d1.path, '- [ ] Carry over done\n- [ ] Completed today\n- [ ] Daily workout'],
			[d2.path, '- [ ] Carry over done\n- [x] Daily workout'],
			[d3.path, '- [x] Carry over done\n- [ ] Daily workout'],
			[d4.path, '- [ ] Daily workout'],
			[today.path, '- [x] Completed today'],
		]);
		const byPath = new Map([d1, d2, d3, d4, today].map((f) => [f.path, f]));

		const plugin = {
			app: {
				vault: {
					configDir: '',
					getAbstractFileByPath: vi.fn((p: string) => byPath.get(p) ?? null),
					getMarkdownFiles: vi.fn(() => []),
					read: vi.fn(async (f: TFile) => contents.get(f.path) ?? ''),
				},
			},
			settings: {
				rag: { excludePaths: [] },
				memory: { enabled: false },
			},
			memoryManager: null,
		} as unknown as LuminaPlugin;

		const briefing = await collectBriefingContext(
			plugin,
			{ ...DEFAULT_DAILY_NOTE_PREFERENCES, briefingLookbackDays: 6 },
			'2026-12-25',
		);
		expect(briefing.openTasks.map((t) => t.text)).toEqual(['Daily workout']);

		const rollup = await collectRollupContext(plugin, '2026-12-20', '2026-12-23');
		expect(rollup.recurringOpenTasks.map((r) => r.text)).toEqual(['Daily workout']);
	});

	it('발췌 시 YAML 프론트매터와 Lumina AI 콜아웃을 제거하고 정제 결과가 비면 원문으로 폴백한다', async () => {
		const todayMorning = new Date(2026, 11, 25, 10, 0, 0).getTime();
		const longBriefingLines = Array.from({ length: 120 }, (_, i) => `> - Briefing line ${i} xxxxxxxxxx`).join('\n');
		const todayDaily = makeFile('2026-12-25.md', todayMorning);
		const onlyCallout = makeFile('2026-12-24.md', todayMorning - 10000);
		const todayRaw = [
			'---',
			'tags: [daily, journal]',
			'mood: focused',
			'---',
			'',
			'> [!tip]- Morning Briefing (2026-12-25)',
			longBriefingLines,
			'',
			'Afternoon actual work note!',
			'- [x] Shipped feature',
		].join('\n');
		const onlyCalloutRaw = [
			'---',
			'title: Only AI',
			'---',
			'> [!summary]- Evening Wrap-up (2026-12-24)',
			'> - Summary line',
		].join('\n');
		const contents = new Map<string, string>([
			[todayDaily.path, todayRaw],
			[onlyCallout.path, onlyCalloutRaw],
		]);
		const byPath = new Map([todayDaily, onlyCallout].map((f) => [f.path, f]));

		const plugin = {
			app: {
				vault: {
					configDir: '',
					getAbstractFileByPath: vi.fn((p: string) => byPath.get(p) ?? null),
					getMarkdownFiles: vi.fn(() => [todayDaily, onlyCallout]),
					read: vi.fn(async (f: TFile) => contents.get(f.path) ?? ''),
				},
			},
			settings: { rag: { excludePaths: [] }, memory: { enabled: false } },
			memoryManager: null,
		} as unknown as LuminaPlugin;

		const wrapup = await collectWrapupContext(plugin, DEFAULT_DAILY_NOTE_PREFERENCES, '2026-12-25');
		expect(wrapup.todayNote?.excerpt).toContain('Afternoon actual work note!');
		expect(wrapup.todayNote?.excerpt).not.toContain('tags: [daily, journal]');
		expect(wrapup.todayNote?.excerpt).not.toContain('Morning Briefing');

		const briefing = await collectBriefingContext(
			plugin,
			{ ...DEFAULT_DAILY_NOTE_PREFERENCES, briefingLookbackDays: 2 },
			'2026-12-25',
		);
		// 정제 후 본문이 완전히 빈 노트는 원문 일부로 폴백
		expect(briefing.dailyNotes[0]?.excerpt).toContain('Evening Wrap-up');
	});

	it('이브닝 랩업의 오늘 노트에 프론트매터와 모닝 브리핑만 있으면 excerpt는 비고 hasAnyData는 false가 된다', async () => {
		const todayMorning = new Date(2026, 11, 26, 9, 0, 0).getTime();
		const todayOnlyBriefing = makeFile('2026-12-26.md', todayMorning);
		const onlyBriefingRaw = [
			'---',
			'tags: [daily]',
			'---',
			'',
			'> [!tip]- Morning Briefing (2026-12-26)',
			'> - [ ] Carry-over task from yesterday',
			'> - Focus on docs',
		].join('\n');

		const plugin = {
			app: {
				vault: {
					configDir: '',
					getAbstractFileByPath: vi.fn((p: string) =>
						p === todayOnlyBriefing.path ? todayOnlyBriefing : null,
					),
					getMarkdownFiles: vi.fn(() => [todayOnlyBriefing]),
					read: vi.fn(async () => onlyBriefingRaw),
				},
			},
			settings: { rag: { excludePaths: [] }, memory: { enabled: false } },
			memoryManager: null,
		} as unknown as LuminaPlugin;

		const wrapup = await collectWrapupContext(plugin, DEFAULT_DAILY_NOTE_PREFERENCES, '2026-12-26');
		expect(wrapup.todayNote?.excerpt).toBe('');
		expect(wrapup.hasAnyData).toBe(false);
	});

	it('collectBriefingContext는 오늘 노트에 작성된 본문과 미완료 태스크를 todayNote에 포함하고 AI 콜아웃만 있으면 제외한다', async () => {
		const todayMorning = new Date(2026, 11, 26, 8, 30, 0).getTime();
		const todayFile = makeFile('2026-12-26.md', todayMorning);
		let raw = [
			'---',
			'mood: calm',
			'---',
			'',
			'Today standup agenda',
			'- [ ] Call client',
		].join('\n');

		const plugin = {
			app: {
				vault: {
					configDir: '',
					getAbstractFileByPath: vi.fn((p: string) => (p === todayFile.path ? todayFile : null)),
					getMarkdownFiles: vi.fn(() => [todayFile]),
					read: vi.fn(async () => raw),
				},
			},
			settings: { rag: { excludePaths: [] }, memory: { enabled: false } },
			memoryManager: null,
		} as unknown as LuminaPlugin;

		const withContent = await collectBriefingContext(
			plugin,
			DEFAULT_DAILY_NOTE_PREFERENCES,
			'2026-12-26',
		);
		expect(withContent.todayNote?.excerpt).toContain('Today standup agenda');
		expect(withContent.todayNote?.excerpt).not.toContain('mood: calm');
		expect(withContent.todayNote?.openTasks.map((t) => t.text)).toEqual(['Call client']);
		expect(withContent.hasAnyData).toBe(true);

		// 프론트매터와 기존 모닝 브리핑 콜아웃만 있을 때는 자기 참조하지 않음
		raw = [
			'---',
			'mood: calm',
			'---',
			'',
			'> [!tip]- Morning Briefing (2026-12-26)',
			'> - Old AI item',
		].join('\n');
		const onlyAi = await collectBriefingContext(
			plugin,
			DEFAULT_DAILY_NOTE_PREFERENCES,
			'2026-12-26',
		);
		expect(onlyAi.todayNote?.excerpt).toBe('');
		expect(onlyAi.hasAnyData).toBe(false);
	});

	it('날짜 접두사 오늘 노트가 2개 이상이면 unique 모드에 맞춰 todayNote는 null이고 두 파일 모두 최근/오늘 수정 노트로 수집한다', async () => {
		const todayMorning = new Date(2026, 11, 26, 10, 0, 0).getTime();
		const f1 = makeFile('2026-12-26 회의.md', todayMorning);
		const f2 = makeFile('2026-12-26 작업.md', todayMorning + 1000);
		const contents = new Map<string, string>([
			[f1.path, 'Meeting notes'],
			[f2.path, 'Work notes'],
		]);

		const plugin = {
			app: {
				vault: {
					configDir: '',
					getAbstractFileByPath: vi.fn(() => null),
					getMarkdownFiles: vi.fn(() => [f1, f2]),
					read: vi.fn(async (f: TFile) => contents.get(f.path) ?? ''),
				},
			},
			settings: { rag: { excludePaths: [] }, memory: { enabled: false } },
			memoryManager: null,
		} as unknown as LuminaPlugin;

		const briefing = await collectBriefingContext(
			plugin,
			DEFAULT_DAILY_NOTE_PREFERENCES,
			'2026-12-26',
		);
		expect(briefing.todayNote).toBeNull();
		expect(briefing.recentNotes.map((n) => n.path)).toEqual([
			'2026-12-26 작업.md',
			'2026-12-26 회의.md',
		]);

		const wrapup = await collectWrapupContext(
			plugin,
			DEFAULT_DAILY_NOTE_PREFERENCES,
			'2026-12-26',
		);
		expect(wrapup.todayNote).toBeNull();
		expect(wrapup.modifiedTodayNotes.map((n) => n.path)).toEqual([
			'2026-12-26 작업.md',
			'2026-12-26 회의.md',
		]);
	});

	it('readNoteExcerpts는 YAML 프론트매터가 긴 노트에서 프론트매터를 제거하고 본문을 발췌한다', async () => {
		const todayMorning = new Date(2026, 11, 26, 10, 0, 0).getTime();
		const longFrontmatter = [
			'---',
			...Array.from({ length: 40 }, (_, i) => `field_${i}: "${'x'.repeat(25)}"`),
			'---',
			'',
			'Actual note body that must survive truncation!',
		].join('\n');
		const note = makeFile('Notes/LongFM.md', todayMorning);

		const plugin = {
			app: {
				vault: {
					configDir: '',
					getAbstractFileByPath: vi.fn(() => null),
					getMarkdownFiles: vi.fn(() => [note]),
					read: vi.fn(async () => longFrontmatter),
				},
			},
			settings: { rag: { excludePaths: [] }, memory: { enabled: false } },
			memoryManager: null,
		} as unknown as LuminaPlugin;

		const briefing = await collectBriefingContext(
			plugin,
			DEFAULT_DAILY_NOTE_PREFERENCES,
			'2026-12-26',
		);
		expect(briefing.recentNotes[0]?.excerpt).toBe('Actual note body that must survive truncation!');
		expect(briefing.recentNotes[0]?.excerpt).not.toContain('field_0:');
	});

	it('extractTasksFromMarkdown은 모닝 브리핑 콜아웃 내부 완료 체크박스(> - [x])만 선별 추출한다', () => {
		const md = [
			'> [!tip]- Morning Briefing (2026-12-26)',
			'> - [x] Done in briefing (from [[2026-12-24]])',
			'> - [ ] Still open in briefing',
			'> ```md',
			'> - [x] Fake code task in callout',
			'> ```',
			'> - [X] Uppercase checked',
			'',
			'> [!summary]- Evening Wrap-up (2026-12-26)',
			'> - [x] Should be ignored in wrap-up callout',
			'',
			'> - [x] Should be ignored in plain quote',
			'',
			'- [x] Done in briefing',
			'- [ ] Regular open task',
		].join('\n');

		const tasks = extractTasksFromMarkdown(md, '2026-12-26', '2026-12-26.md');
		expect(tasks).toEqual([
			{
				text: 'Done in briefing (from [[2026-12-24]])',
				completed: true,
				sourceDate: '2026-12-26',
				sourcePath: '2026-12-26.md',
				sourceBasename: '2026-12-26',
				fromBriefingCallout: true,
			},
			{
				text: 'Uppercase checked',
				completed: true,
				sourceDate: '2026-12-26',
				sourcePath: '2026-12-26.md',
				sourceBasename: '2026-12-26',
				fromBriefingCallout: true,
			},
			{
				text: 'Regular open task',
				completed: false,
				sourceDate: '2026-12-26',
				sourcePath: '2026-12-26.md',
				sourceBasename: '2026-12-26',
			},
		]);
	});

	it('모닝 브리핑 콜아웃의 체크박스만 완료해도 이브닝 랩업 hasAnyData는 true이고 excerpt는 비어 있다', async () => {
		const todayMorning = new Date(2026, 11, 26, 9, 0, 0).getTime();
		const todayFile = makeFile('2026-12-26.md', todayMorning);
		const raw = [
			'---',
			'tags: [daily]',
			'---',
			'',
			'> [!tip]- Morning Briefing (2026-12-26)',
			'> - [x] Completed from briefing (from [[2026-12-25]])',
			'> - [ ] Unchecked item',
		].join('\n');

		const plugin = {
			app: {
				vault: {
					configDir: '',
					getAbstractFileByPath: vi.fn((p: string) => (p === todayFile.path ? todayFile : null)),
					getMarkdownFiles: vi.fn(() => [todayFile]),
					read: vi.fn(async () => raw),
				},
			},
			settings: { rag: { excludePaths: [] }, memory: { enabled: false } },
			memoryManager: null,
		} as unknown as LuminaPlugin;

		const wrapup = await collectWrapupContext(plugin, DEFAULT_DAILY_NOTE_PREFERENCES, '2026-12-26');
		expect(wrapup.todayNote?.excerpt).toBe('');
		expect(wrapup.todayNote?.openTasks).toEqual([]);
		expect(wrapup.todayNote?.completedTasks.map((t) => t.text)).toEqual([
			'Completed from briefing (from [[2026-12-25]])',
		]);
		expect(wrapup.hasAnyData).toBe(true);
	});

	it('모닝 브리핑 콜아웃에서 출처 접미사가 붙은 이월 태스크를 완료하면 다음 날 브리핑과 회고에서 완료 처리된다', async () => {
		const now = new Date(2026, 11, 27, 9, 0, 0).getTime();
		const d1 = makeFile('2026-12-24.md', now - 3000);
		const d2 = makeFile('2026-12-25.md', now - 2000);
		const d3 = makeFile('2026-12-26.md', now - 1000);
		const contents = new Map<string, string>([
			[d1.path, '- [ ] Carry over task\n- [ ] Still pending'],
			[d2.path, '- [ ] Carry over task'],
			[
				d3.path,
				[
					'> [!tip]- Morning Briefing (2026-12-26)',
					'> - [x] Carry over task (from [[2026-12-24]])',
					'> - [ ] Still pending (from [[2026-12-24]])',
				].join('\n'),
			],
		]);
		const byPath = new Map([d1, d2, d3].map((f) => [f.path, f]));

		const plugin = {
			app: {
				vault: {
					configDir: '',
					getAbstractFileByPath: vi.fn((p: string) => byPath.get(p) ?? null),
					getMarkdownFiles: vi.fn(() => []),
					read: vi.fn(async (f: TFile) => contents.get(f.path) ?? ''),
				},
			},
			settings: { rag: { excludePaths: [] }, memory: { enabled: false } },
			memoryManager: null,
		} as unknown as LuminaPlugin;

		const briefing = await collectBriefingContext(
			plugin,
			{ ...DEFAULT_DAILY_NOTE_PREFERENCES, briefingLookbackDays: 4 },
			'2026-12-27',
		);
		expect(briefing.openTasks.map((t) => t.text)).toEqual(['Still pending']);

		const rollup = await collectRollupContext(plugin, '2026-12-24', '2026-12-26');
		expect(rollup.recurringOpenTasks).toEqual([]);
		expect(rollup.dailyStats.find((s) => s.date === '2026-12-26')).toMatchObject({
			completedCount: 1,
			openCount: 0,
		});
	});

	it('collectRollupContext는 YAML·AI 브리핑/랩업 콜아웃을 제거한 정제 본문 기준으로 totalChars와 cleanedContent를 계산한다', async () => {
		const d1 = makeFile('2026-12-25.md', new Date(2026, 11, 25, 9, 0, 0).getTime());
		const d2 = makeFile('2026-12-26.md', new Date(2026, 11, 26, 9, 0, 0).getTime());
		const longBriefing = 'AI suggestion line '.repeat(220);
		const d1Raw = [
			'---',
			'tags: [daily]',
			'mood: calm',
			'---',
			'',
			'> [!tip]- Morning Briefing (2026-12-25)',
			`> ${longBriefing}`,
			'',
			'Real user diary entry on Dec 25.',
		].join('\n');
		const d2Raw = [
			'---',
			'tags: [daily]',
			'---',
			'',
			'> [!tip]- Morning Briefing (2026-12-26)',
			'> - [x] Finished doc (from [[2026-12-25]])',
			'> - [ ] Ignored unchecked suggestion',
		].join('\n');
		const contents = new Map<string, string>([
			[d1.path, d1Raw],
			[d2.path, d2Raw],
		]);
		const byPath = new Map([d1, d2].map((f) => [f.path, f]));

		const plugin = {
			app: {
				vault: {
					configDir: '',
					getAbstractFileByPath: vi.fn((p: string) => byPath.get(p) ?? null),
					getMarkdownFiles: vi.fn(() => [d1, d2]),
					read: vi.fn(async (f: TFile) => contents.get(f.path) ?? ''),
				},
			},
			settings: { rag: { excludePaths: [] }, memory: { enabled: false } },
			memoryManager: null,
		} as unknown as LuminaPlugin;

		const rollup = await collectRollupContext(plugin, '2026-12-25', '2026-12-26');
		expect(rollup.dailyNotes[0]?.cleanedContent).toBe('Real user diary entry on Dec 25.');
		expect(rollup.dailyNotes[1]?.cleanedContent).toBe('');
		// AI 콜아웃 길이가 totalChars에 합산되지 않아야 함
		expect(rollup.totalChars).toBeLessThan(200);
	});
});

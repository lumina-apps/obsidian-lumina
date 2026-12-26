import { describe, it, expect, vi, afterEach } from 'vitest';
import { TFile, type App } from 'obsidian';
import {
	calculateInclusiveDateRangeDays,
	ensureDailyNoteFile,
	getDailyNotePath,
	getPeriodicNotePath,
	insertIntoDailyNote,
	listDailyNotesInRange,
	parseStrictIsoDate,
	renderDailyNoteTemplateVariables,
	resolveDailyNoteConfig,
	resolvePeriodicNoteConfig,
	shiftIsoDate,
	waitForTemplaterIfNeeded,
} from './dailyNoteService';

function createMockApp(options?: {
	configDir?: string;
	configs?: Record<string, string>;
	initialFiles?: Record<string, string>;
}) {
	const files = new Map<string, { file: TFile; content: string }>();
	const configs = options?.configs ?? {};

	const createFileObj = (filePath: string): TFile => {
		const f = new TFile();
		f.path = filePath;
		f.name = filePath.split('/').pop() ?? filePath;
		f.basename = f.name.replace(/\.md$/i, '');
		f.extension = 'md';
		return f;
	};

	for (const [p, content] of Object.entries(options?.initialFiles ?? {})) {
		files.set(p, { file: createFileObj(p), content });
	}

	const app = {
		vault: {
			configDir: options?.configDir ?? '.obsidian',
			adapter: {
				exists: vi.fn(async (p: string) => Object.prototype.hasOwnProperty.call(configs, p)),
				read: vi.fn(async (p: string) => {
					if (!Object.prototype.hasOwnProperty.call(configs, p)) {
						throw new Error(`Missing config: ${p}`);
					}
					return configs[p];
				}),
			},
			getAbstractFileByPath: vi.fn((p: string) => files.get(p)?.file ?? null),
			getMarkdownFiles: vi.fn(() => Array.from(files.values()).map((v) => v.file)),
			createFolder: vi.fn(async () => undefined),
			create: vi.fn(async (p: string, content: string) => {
				const f = createFileObj(p);
				files.set(p, { file: f, content });
				return f;
			}),
			read: vi.fn(async (f: TFile) => files.get(f.path)?.content ?? ''),
			modify: vi.fn(async (f: TFile, content: string) => {
				files.set(f.path, { file: f, content });
			}),
		},
	} as unknown as App;

	return { app, files };
}

describe('dailyNoteService', () => {
	afterEach(() => {
		delete (window as unknown as { moment?: unknown }).moment;
		vi.restoreAllMocks();
	});

	describe('날짜 유틸리티', () => {
		it('유효한 ISO 날짜를 통과시키고 잘못된 형식·달력 날짜는 거부한다', () => {
			expect(parseStrictIsoDate('2026-12-25')).toBe('2026-12-25');
			expect(parseStrictIsoDate('2024-02-29')).toBe('2024-02-29');
			expect(() => parseStrictIsoDate('2026/12/25')).toThrow('Invalid date format');
			expect(() => parseStrictIsoDate('yesterday')).toThrow('Invalid date format');
			expect(() => parseStrictIsoDate('2026-02-29')).toThrow('Invalid calendar date');
			expect(() => parseStrictIsoDate('2026-13-01')).toThrow('Invalid calendar date');
		});

		it('날짜 이동 및 양끝 포함 범위 일수를 정확히 계산한다', () => {
			expect(shiftIsoDate('2026-12-25', -6)).toBe('2026-12-19');
			expect(shiftIsoDate('2026-03-01', -1)).toBe('2026-02-28');
			expect(calculateInclusiveDateRangeDays('2026-12-19', '2026-12-25')).toBe(7);
			expect(calculateInclusiveDateRangeDays('2026-12-25', '2026-12-25')).toBe(1);
			expect(() => calculateInclusiveDateRangeDays('2026-12-26', '2026-12-25')).toThrow('Invalid date range');
		});
	});

	describe('resolveDailyNoteConfig & resolvePeriodicNoteConfig', () => {
		it('코어 daily-notes.json이 있으면 Periodic Notes보다 우선한다', async () => {
			const { app } = createMockApp({
				configs: {
					'.obsidian/daily-notes.json': JSON.stringify({
						folder: 'CoreDaily',
						format: 'YYYY-MM-DD',
						template: 'Templates/Daily',
					}),
					'.obsidian/plugins/periodic-notes/data.json': JSON.stringify({
						daily: { enabled: true, folder: 'PeriodicDaily', format: 'DD-MM-YYYY' },
					}),
				},
			});

			const cfg = await resolveDailyNoteConfig(app);
			expect(cfg).toEqual({
				folder: 'CoreDaily',
				format: 'YYYY-MM-DD',
				template: 'Templates/Daily',
				source: 'daily-notes',
			});
		});

		it('코어 설정이 없으면 Periodic Notes daily 설정으로 폴백한다', async () => {
			const { app } = createMockApp({
				configs: {
					'.obsidian/plugins/periodic-notes/data.json': JSON.stringify({
						daily: { enabled: true, folder: 'Journal/Daily', format: 'YYYY-MM-DD', template: 'T/Daily.md' },
						weekly: { enabled: true, folder: 'Journal/Weekly', format: 'gggg-[W]ww' },
						monthly: { enabled: false, folder: 'Journal/Monthly' },
					}),
				},
			});

			expect(await resolveDailyNoteConfig(app)).toEqual({
				folder: 'Journal/Daily',
				format: 'YYYY-MM-DD',
				template: 'T/Daily.md',
				source: 'periodic-notes',
			});

			expect(await resolvePeriodicNoteConfig(app, 'weekly')).toEqual({
				period: 'weekly',
				folder: 'Journal/Weekly',
				format: 'gggg-[W]ww',
				template: '',
				source: 'periodic-notes',
			});

			expect(await resolvePeriodicNoteConfig(app, 'monthly')).toEqual({
				period: 'monthly',
				folder: '',
				format: 'YYYY-MM',
				template: '',
				source: 'default',
			});
		});

		it('Periodic Notes daily.enabled가 false이면 기본값으로 폴백한다', async () => {
			const { app } = createMockApp({
				configs: {
					'.obsidian/plugins/periodic-notes/data.json': JSON.stringify({
						daily: { enabled: false, folder: 'DisabledDaily' },
					}),
				},
			});

			const cfg = await resolveDailyNoteConfig(app);
			expect(cfg.source).toBe('default');
			expect(cfg.folder).toBe('');
		});

		it('core-plugins.json이 객체로 daily-notes: false이면 잔존 daily-notes.json을 무시하고 Periodic Notes를 채택한다', async () => {
			const { app } = createMockApp({
				configs: {
					'.obsidian/core-plugins.json': JSON.stringify({ 'daily-notes': false }),
					'.obsidian/daily-notes.json': JSON.stringify({ folder: 'StaleCore' }),
					'.obsidian/community-plugins.json': JSON.stringify(['periodic-notes']),
					'.obsidian/plugins/periodic-notes/data.json': JSON.stringify({
						daily: { enabled: true, folder: 'Journal/Daily', format: 'YYYY-MM-DD' },
					}),
				},
			});

			expect(await resolveDailyNoteConfig(app)).toEqual({
				folder: 'Journal/Daily',
				format: 'YYYY-MM-DD',
				template: '',
				source: 'periodic-notes',
			});
		});

		it('core-plugins.json이 구버전 배열 형식이고 daily-notes가 없으면 Periodic Notes로 넘어간다', async () => {
			const { app } = createMockApp({
				configs: {
					'.obsidian/core-plugins.json': JSON.stringify(['file-explorer', 'search']),
					'.obsidian/daily-notes.json': JSON.stringify({ folder: 'StaleCore' }),
					'.obsidian/community-plugins.json': JSON.stringify(['periodic-notes']),
					'.obsidian/plugins/periodic-notes/data.json': JSON.stringify({
						daily: { enabled: true, folder: 'Periodic/Daily', format: 'YYYY-MM-DD' },
					}),
				},
			});

			expect(await resolveDailyNoteConfig(app)).toEqual({
				folder: 'Periodic/Daily',
				format: 'YYYY-MM-DD',
				template: '',
				source: 'periodic-notes',
			});
		});

		it('core-plugins.json 객체에 daily-notes 키가 생략되어 있거나 파일이 없으면 기존 우선순위를 유지한다', async () => {
			const omitted = createMockApp({
				configs: {
					'.obsidian/core-plugins.json': JSON.stringify({ 'file-explorer': true }),
					'.obsidian/daily-notes.json': JSON.stringify({ folder: 'CoreDaily' }),
					'.obsidian/plugins/periodic-notes/data.json': JSON.stringify({
						daily: { enabled: true, folder: 'PeriodicDaily' },
					}),
				},
			});
			expect((await resolveDailyNoteConfig(omitted.app)).source).toBe('daily-notes');

			const missing = createMockApp({
				configs: {
					'.obsidian/daily-notes.json': JSON.stringify({ folder: 'CoreDaily' }),
					'.obsidian/plugins/periodic-notes/data.json': JSON.stringify({
						daily: { enabled: true, folder: 'PeriodicDaily' },
					}),
				},
			});
			expect((await resolveDailyNoteConfig(missing.app)).source).toBe('daily-notes');
		});

		it('community-plugins.json에 periodic-notes가 없으면 data.json이 남아 있어도 daily/periodic 모두 default로 폴백한다', async () => {
			const { app } = createMockApp({
				configs: {
					'.obsidian/core-plugins.json': JSON.stringify({ 'daily-notes': false }),
					'.obsidian/community-plugins.json': JSON.stringify(['templater-obsidian']),
					'.obsidian/plugins/periodic-notes/data.json': JSON.stringify({
						daily: { enabled: true, folder: 'DisabledPeriodicDaily' },
						weekly: { enabled: true, folder: 'DisabledWeekly' },
						monthly: { enabled: true, folder: 'DisabledMonthly' },
					}),
				},
			});

			expect((await resolveDailyNoteConfig(app)).source).toBe('default');
			expect((await resolvePeriodicNoteConfig(app, 'weekly')).source).toBe('default');
			expect((await resolvePeriodicNoteConfig(app, 'monthly')).source).toBe('default');
		});
	});

	describe('getDailyNotePath & getPeriodicNotePath', () => {
		it('주간/월간 경로를 기본 폴백으로 생성한다', async () => {
			const { app } = createMockApp();
			expect(await getDailyNotePath(app, '2026-12-25')).toBe('2026-12-25.md');
			expect(await getPeriodicNotePath(app, 'monthly', '2026-12-25')).toBe('2026-12.md');
			expect(await getPeriodicNotePath(app, 'weekly', '2026-12-25')).toBe('2026-W52.md');
		});
	});

	describe('listDailyNotesInRange', () => {
		it('존재하는 데일리노트만 날짜 오름차순으로 반환한다', async () => {
			const { app } = createMockApp({
				configs: {
					'.obsidian/daily-notes.json': JSON.stringify({ folder: 'Daily', format: 'YYYY-MM-DD' }),
				},
				initialFiles: {
					'Daily/2026-12-20.md': 'Day 1',
					'Daily/2026-12-22.md': 'Day 3',
					'Daily/2026-12-25.md': 'Today',
				},
			});

			const entries = await listDailyNotesInRange(app, '2026-12-20', '2026-12-25');
			expect(entries.map((e) => e.date)).toEqual(['2026-12-20', '2026-12-22', '2026-12-25']);
		});

		it('maxDays 상한을 초과하면 에러를 던진다', async () => {
			const { app } = createMockApp();
			await expect(
				listDailyNotesInRange(app, '2026-01-01', '2026-04-15', { maxDays: 90 }),
			).rejects.toThrow('Date range too large');
		});

		it('구분자 접두사 파일은 매칭하고 비구분자 파일은 오탐하지 않으며 첫 미스 시 1회만 인덱싱한다', async () => {
			const { app } = createMockApp({
				configs: {
					'.obsidian/daily-notes.json': JSON.stringify({ folder: 'Daily', format: 'YYYY-MM-DD' }),
				},
				initialFiles: {
					'Daily/2026-12-25 회의록.md': 'Meeting',
					'Daily/2026-12-24-notes.md': 'Notes',
					'Daily/2026-12-230.md': 'Should not match 2026-12-23',
					'Daily/2026-12-2.md': 'Should not match 2026-12-20',
				},
			});

			const entries = await listDailyNotesInRange(app, '2026-12-20', '2026-12-25');
			expect(entries.map((e) => ({ date: e.date, path: e.path }))).toEqual([
				{ date: '2026-12-24', path: 'Daily/2026-12-24-notes.md' },
				{ date: '2026-12-25', path: 'Daily/2026-12-25 회의록.md' },
			]);
			expect(app.vault.getMarkdownFiles).toHaveBeenCalledTimes(1);
		});

		it('format에 하위 폴더가 포함되거나 한글 NFD 파일명이어도 폴백 매칭된다', async () => {
			const nfdFileName = '2026년 12월 25일 회고.md'.normalize('NFD');
			(window as unknown as { moment?: unknown }).moment = (dateStr?: string) => ({
				isValid: () => true,
				format: (fmt: string) => {
					if (fmt === 'YYYY/MM/YYYY-MM-DD') {
						return dateStr === '2026-12-25' ? '2026/12/2026-12-25' : String(dateStr);
					}
					if (fmt === 'YYYY년 MM월 DD일') {
						return '2026년 12월 25일';
					}
					return String(dateStr);
				},
			});

			const nested = createMockApp({
				configs: {
					'.obsidian/daily-notes.json': JSON.stringify({
						folder: 'Daily',
						format: 'YYYY/MM/YYYY-MM-DD',
					}),
				},
				initialFiles: {
					'Daily/2026/12/2026-12-25 회의록.md': 'Nested',
				},
			});
			const nestedEntries = await listDailyNotesInRange(nested.app, '2026-12-25', '2026-12-25');
			expect(nestedEntries.map((e) => e.path)).toEqual(['Daily/2026/12/2026-12-25 회의록.md']);

			const korean = createMockApp({
				configs: {
					'.obsidian/daily-notes.json': JSON.stringify({
						folder: 'Daily',
						format: 'YYYY년 MM월 DD일',
					}),
				},
				initialFiles: {
					[`Daily/${nfdFileName}`]: 'Korean NFD',
				},
			});
			const koreanEntries = await listDailyNotesInRange(korean.app, '2026-12-25', '2026-12-25');
			expect(koreanEntries).toHaveLength(1);
			expect(koreanEntries[0]?.path).toBe(`Daily/${nfdFileName}`);
		});

		it('같은 날짜 폴백 후보가 2개 이상이면 list는 이름순 첫 번째, ensure/insert는 표준 경로로 새 파일을 생성한다', async () => {
			const { app, files } = createMockApp({
				configs: {
					'.obsidian/daily-notes.json': JSON.stringify({ folder: 'Daily', format: 'YYYY-MM-DD' }),
				},
				initialFiles: {
					'Daily/2026-12-25 B.md': 'Second',
					'Daily/2026-12-25 A.md': 'First',
				},
			});

			const entries = await listDailyNotesInRange(app, '2026-12-25', '2026-12-25');
			expect(entries.map((e) => e.path)).toEqual(['Daily/2026-12-25 A.md']);

			const ensured = await ensureDailyNoteFile(app, '2026-12-25');
			expect(ensured.created).toBe(true);
			expect(ensured.path).toBe('Daily/2026-12-25.md');
			expect(files.has('Daily/2026-12-25.md')).toBe(true);
		});

		it('getMarkdownFiles가 없는 vault 환경에서도 에러 없이 안전 동작한다', async () => {
			const app = {
				vault: {
					configDir: '',
					getAbstractFileByPath: vi.fn(() => null),
				},
			} as unknown as App;

			const entries = await listDailyNotesInRange(app, '2026-12-25', '2026-12-25');
			expect(entries).toEqual([]);
		});
	});

	describe('ensureDailyNoteFile & insertIntoDailyNote', () => {
		it('데일리노트가 없으면 설정된 템플릿 내용으로 생성한다', async () => {
			const { app, files } = createMockApp({
				configs: {
					'.obsidian/daily-notes.json': JSON.stringify({
						folder: 'Daily',
						template: 'Templates/DailyTpl',
					}),
				},
				initialFiles: {
					'Templates/DailyTpl.md': '# Template\n\n## 메모\n',
				},
			});

			const ensured = await ensureDailyNoteFile(app, '2026-12-25');
			expect(ensured.created).toBe(true);
			expect(ensured.path).toBe('Daily/2026-12-25.md');
			expect(files.get('Daily/2026-12-25.md')?.content).toBe('# Template\n\n## 메모\n');
		});

		it('지정 헤딩이 없으면 새로 만들고, 있으면 해당 섹션 끝에 삽입한다', async () => {
			const { app, files } = createMockApp({
				initialFiles: {
					'2026-12-25.md': '# Today\n\n## 메모\n- 기존 메모\n\n## 회고\n- 끝',
				},
			});

			const r1 = await insertIntoDailyNote(app, {
				targetDate: '2026-12-25',
				heading: '메모',
				content: '- 새 메모',
				position: 'end',
			});
			expect(r1.createdNote).toBe(false);
			expect(files.get('2026-12-25.md')?.content).toBe(
				'# Today\n\n## 메모\n- 기존 메모\n- 새 메모\n\n## 회고\n- 끝',
			);

			await insertIntoDailyNote(app, {
				targetDate: '2026-12-25',
				heading: '아이디어',
				content: '- 새 아이디어',
			});
			expect(files.get('2026-12-25.md')?.content).toContain('## 아이디어\n- 새 아이디어');
		});

		it('헤딩 미지정 시 기존 CRLF 줄바꿈을 보존하며 끝에 추가한다', async () => {
			const { app, files } = createMockApp({
				initialFiles: {
					'2026-12-25.md': '# Today\r\n- existing',
				},
			});

			const res = await insertIntoDailyNote(app, {
				targetDate: '2026-12-25',
				content: 'line1\nline2',
			});
			expect(res.insertedBlock).toBe('\r\n\r\nline1\r\nline2\r\n');
			expect(files.get('2026-12-25.md')?.content).toBe('# Today\r\n- existing\r\n\r\nline1\r\nline2\r\n');
		});

		it('폴백 파일이 유일하게 1개 있으면 해당 파일에 삽입하고 실제 파일 경로를 반환한다', async () => {
			const { app, files } = createMockApp({
				configs: {
					'.obsidian/daily-notes.json': JSON.stringify({ folder: 'Daily', format: 'YYYY-MM-DD' }),
				},
				initialFiles: {
					'Daily/2026-12-25 회의록.md': '# 회의록\n- 기존 항목',
				},
			});

			const res = await insertIntoDailyNote(app, {
				targetDate: '2026-12-25',
				content: '- 추가 항목',
			});
			expect(res.createdNote).toBe(false);
			expect(res.path).toBe('Daily/2026-12-25 회의록.md');
			expect(files.has('Daily/2026-12-25.md')).toBe(false);
			expect(files.get('Daily/2026-12-25 회의록.md')?.content).toContain('- 추가 항목');
		});

		it('insertIntoDailyNote가 없는 노트를 자동 생성할 때 설정 파일을 1회만 읽는다', async () => {
			const { app } = createMockApp({
				configs: {
					'.obsidian/core-plugins.json': JSON.stringify({ 'daily-notes': true }),
					'.obsidian/daily-notes.json': JSON.stringify({ folder: 'Daily', format: 'YYYY-MM-DD' }),
				},
			});

			const res = await insertIntoDailyNote(app, {
				targetDate: '2026-12-25',
				content: '- 새 항목',
				createIfMissing: true,
			});

			expect(res.createdNote).toBe(true);
			const readCalls = vi.mocked(app.vault.adapter.read).mock.calls.map(([p]) => p);
			expect(readCalls.filter((p) => p === '.obsidian/daily-notes.json')).toHaveLength(1);
			expect(readCalls.filter((p) => p === '.obsidian/core-plugins.json')).toHaveLength(1);
		});

		it('renderDailyNoteTemplateVariables 및 ensureDailyNoteFile이 코어 템플릿 변수를 치환한다', async () => {
			expect(
				renderDailyNoteTemplateVariables('# {{title}}\nDate: {{date}}\nCustom: {{date:YYYY-MM-DD}}\nTime: {{time}}', {
					targetDate: '2026-12-25',
					title: '2026-12-25',
				}),
			).toMatch(/^# 2026-12-25\nDate: 2026-12-25\nCustom: 2026-12-25\nTime: \d{2}:\d{2}$/);

			const { app } = createMockApp({
				configDir: '.obsidian',
				configs: {
					'.obsidian/core-plugins.json': JSON.stringify({ 'daily-notes': true }),
					'.obsidian/daily-notes.json': JSON.stringify({
						folder: 'Daily',
						format: 'YYYY-MM-DD',
						template: 'Templates/Daily',
					}),
				},
				initialFiles: {
					'Templates/Daily.md': '# {{title}}\nCreated: {{date}}\n\n## Notes',
				},
			});

			const ensured = await ensureDailyNoteFile(app, '2026-12-25');
			expect(ensured.created).toBe(true);
			expect(ensured.path).toBe('Daily/2026-12-25.md');
			const createdContent = await app.vault.read(ensured.file);
			expect(createdContent).toBe('# 2026-12-25\nCreated: 2026-12-25\n\n## Notes');
		});

		it('waitForTemplaterIfNeeded는 비-Templater 환경에서 즉시 반환하고 Templater 활성 시 modify 안정화 후 vault.process로 반영한다', async () => {
			vi.useFakeTimers();
			try {
				const offrefSpy = vi.fn();
				const listenerHolder: { cb: ((f: TFile) => void) | null } = { cb: null };
				let content = '';
				const file = new TFile();
				file.path = 'Daily/2026-12-25.md';
				file.basename = '2026-12-25';
				file.extension = 'md';

				const nonTemplaterApp = {
					vault: {
						configDir: '.obsidian',
						adapter: {
							exists: vi.fn().mockResolvedValue(false),
							read: vi.fn().mockResolvedValue(''),
						},
						on: vi.fn(),
						offref: offrefSpy,
					},
				} as unknown as App;
				await waitForTemplaterIfNeeded(nonTemplaterApp, file, '# {{title}}');
				expect(nonTemplaterApp.vault.on).not.toHaveBeenCalled();

				const templaterApp = {
					vault: {
						configDir: '.obsidian',
						adapter: {
							exists: vi.fn(async (p: string) =>
								p === '.obsidian/community-plugins.json' || p === '.obsidian/daily-notes.json',
							),
							read: vi.fn(async (p: string) => {
								if (p === '.obsidian/community-plugins.json') return JSON.stringify(['templater-obsidian']);
								if (p === '.obsidian/daily-notes.json') return JSON.stringify({ folder: 'Daily', format: 'YYYY-MM-DD', template: '' });
								return '';
							}),
						},
						getAbstractFileByPath: vi.fn((p: string) => (p === file.path ? file : null)),
						getMarkdownFiles: vi.fn(() => [file]),
						on: vi.fn((_ev: string, cb: (f: TFile) => void) => {
							listenerHolder.cb = cb;
							return { ev: _ev } as unknown as ReturnType<App['vault']['on']>;
						}),
						offref: offrefSpy,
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

				const waitPromise = waitForTemplaterIfNeeded(templaterApp, file, '<% tp.date.now() %>');
				// 비동기 설정 조회 마이크로태스크 플러시
				await Promise.resolve();
				await Promise.resolve();
				expect(listenerHolder.cb).not.toBeNull();
				content = '# Rendered by Templater';
				listenerHolder.cb?.(file);
				await vi.advanceTimersByTimeAsync(160);
				await waitPromise;
				expect(offrefSpy).toHaveBeenCalledTimes(1);

				// insertIntoDailyNote는 vault.process를 우선 사용해 최신 본문 위에 삽입한다
				const res = await insertIntoDailyNote(templaterApp, {
					targetDate: '2026-12-25',
					content: '> [!tip]- Morning',
				});
				expect(templaterApp.vault.process).toHaveBeenCalledTimes(1);
				expect(res.path).toBe('Daily/2026-12-25.md');
				expect(content).toBe('# Rendered by Templater\n\n> [!tip]- Morning\n');
			} finally {
				vi.useRealTimers();
			}
		});
	});
});

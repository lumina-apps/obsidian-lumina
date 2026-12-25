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
	resolveDailyNoteConfig,
	resolvePeriodicNoteConfig,
	shiftIsoDate,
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
	});
});

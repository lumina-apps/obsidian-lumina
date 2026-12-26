import { describe, it, expect, vi } from 'vitest';
import { TFile, type App } from 'obsidian';
import type LuminaPlugin from '../../main';
import {
	buildBriefingNoteContent,
	buildRollupNotePath,
	resolveRollupOutputFolder,
	resolveRollupTargetPath,
} from './dailyNoteFormatters';
import { DEFAULT_DAILY_NOTE_PREFERENCES } from './dailyPreferences';

describe('dailyNoteFormatters', () => {
	describe('buildBriefingNoteContent', () => {
		it('모닝 브리핑은 프론트매터 바로 아래에 삽입하고 Undo용 insertedBlock을 반환한다', () => {
			const content = '---\ntitle: Today\n---\n\n# Body\nHello';
			const res = buildBriefingNoteContent(content, {
				mode: 'morning',
				markdown: '> [!tip]- Morning\n> - Item',
			});

			expect(res.ok).toBe(true);
			if (res.ok) {
				expect(res.proposedContent).toBe(
					'---\ntitle: Today\n---\n\n> [!tip]- Morning\n> - Item\n\n# Body\nHello',
				);
				expect(res.proposedContent.replace(res.insertedBlock, '')).toBe(
					'---\ntitle: Today\n---\n# Body\nHello',
				);
			}
		});

		it('프론트매터만 있거나 빈 문서에서도 CRLF 줄바꿈을 보존한다', () => {
			const fmOnly = '---\r\na: 1\r\n---\r\n';
			const r1 = buildBriefingNoteContent(fmOnly, {
				mode: 'morning',
				markdown: 'line1\nline2',
			});
			expect(r1.ok).toBe(true);
			if (r1.ok) {
				expect(r1.proposedContent).toBe('---\r\na: 1\r\n---\r\n\r\nline1\r\nline2\r\n');
				expect(r1.insertedBlock).toBe('\r\nline1\r\nline2\r\n');
			}

			const rEmpty = buildBriefingNoteContent('', {
				mode: 'morning',
				markdown: 'hello',
			});
			expect(rEmpty.ok).toBe(true);
			if (rEmpty.ok) {
				expect(rEmpty.proposedContent).toBe('hello\n');
				expect(rEmpty.insertedBlock).toBe('hello\n');
			}
		});

		it('이브닝 랩업은 문서 끝에 추가하고 헤딩 지정 시 해당 헤딩 아래에 삽입한다', () => {
			const evening = buildBriefingNoteContent('# Today', {
				mode: 'evening',
				markdown: '> [!summary]- Wrap-up',
			});
			expect(evening.ok).toBe(true);
			if (evening.ok) {
				expect(evening.proposedContent).toBe('# Today\n\n> [!summary]- Wrap-up\n');
				expect(evening.insertedBlock).toBe('\n\n> [!summary]- Wrap-up\n');
			}

			const headed = buildBriefingNoteContent('', {
				mode: 'morning',
				heading: '브리핑',
				markdown: '> [!tip]- Morning',
			});
			expect(headed.ok).toBe(true);
			if (headed.ok) {
				expect(headed.proposedContent).toBe('## 브리핑\n> [!tip]- Morning');
				expect(headed.insertedBlock).toBe('## 브리핑\n> [!tip]- Morning');
				expect(headed.proposedContent.replace(headed.insertedBlock, '')).toBe('');
			}
		});

		it('비빈 문서의 신규·기존 헤딩 삽입 후 insertedBlock 제거 시 잔여 헤딩/빈 줄 없이 복원된다', () => {
			// 신규 헤딩 생성 (LF)
			const baseLf = '# Today\nBody line';
			const createdLf = buildBriefingNoteContent(baseLf, {
				mode: 'morning',
				heading: '브리핑',
				markdown: '> [!tip]- Morning\n> - Item',
			});
			expect(createdLf.ok).toBe(true);
			if (createdLf.ok) {
				expect(createdLf.proposedContent.replace(createdLf.insertedBlock, '')).toBe(baseLf);
			}

			// 신규 헤딩 생성 (CRLF)
			const baseCrlf = '# Today\r\nBody line';
			const createdCrlf = buildBriefingNoteContent(baseCrlf, {
				mode: 'evening',
				heading: '랩업',
				markdown: '> [!summary]- Wrap-up\n> - Done',
			});
			expect(createdCrlf.ok).toBe(true);
			if (createdCrlf.ok) {
				expect(createdCrlf.proposedContent.replace(createdCrlf.insertedBlock, '')).toBe(baseCrlf);
			}

			// 기존 헤딩 아래 삽입 (morning: start, evening: end)
			const existing = '# Today\n\n## 메모\n- Existing\n\n## 끝';
			const insertedStart = buildBriefingNoteContent(existing, {
				mode: 'morning',
				heading: '메모',
				markdown: '> [!tip]- Morning',
			});
			expect(insertedStart.ok).toBe(true);
			if (insertedStart.ok) {
				expect(insertedStart.proposedContent.replace(insertedStart.insertedBlock, '')).toBe(existing);
			}

			const insertedEnd = buildBriefingNoteContent(existing, {
				mode: 'evening',
				heading: '메모',
				markdown: '> [!summary]- Wrap-up',
			});
			expect(insertedEnd.ok).toBe(true);
			if (insertedEnd.ok) {
				expect(insertedEnd.proposedContent.replace(insertedEnd.insertedBlock, '')).toBe(existing);
			}
		});

		it('신규 헤딩 생성 시 원본 문서의 끝 개행(LF/CRLF)도 Undo 후 그대로 복원한다', () => {
			const baseWithLf = '# Today\nBody line\n';
			const resLf = buildBriefingNoteContent(baseWithLf, {
				mode: 'morning',
				heading: '브리핑',
				markdown: '> [!tip]- Morning',
			});
			expect(resLf.ok).toBe(true);
			if (resLf.ok) {
				expect(resLf.proposedContent.replace(resLf.insertedBlock, '')).toBe(baseWithLf);
			}

			const baseWithCrlf = '# Today\r\nBody line\r\n';
			const resCrlf = buildBriefingNoteContent(baseWithCrlf, {
				mode: 'evening',
				heading: '랩업',
				markdown: '> [!summary]- Wrap-up',
			});
			expect(resCrlf.ok).toBe(true);
			if (resCrlf.ok) {
				expect(resCrlf.proposedContent.replace(resCrlf.insertedBlock, '')).toBe(baseWithCrlf);
			}
		});
	});

	describe('buildRollupNotePath & resolveRollupTargetPath', () => {
		it('buildRollupNotePath는 경로를 정규화하고 avoidCollision 시 대소문자 비구분 _2 접미사를 붙인다', () => {
			expect(buildRollupNotePath('Reviews/', 'Weekly: 2026')).toBe('Reviews/Weekly_ 2026.md');

			const existing = new TFile();
			existing.path = 'Reviews/weekly review.md';
			existing.extension = 'md';
			const app = {
				vault: {
					getAbstractFileByPath: vi.fn(() => null),
					getAllLoadedFiles: vi.fn(() => [existing]),
				},
			} as unknown as App;

			expect(
				buildRollupNotePath('Reviews', 'Weekly Review', { app, avoidCollision: true }),
			).toBe('Reviews/Weekly Review_2.md');
		});

		it('resolveRollupOutputFolder는 folderOverride와 fallbackPeriodicPeriod를 존중한다', async () => {
			const configs: Record<string, string> = {
				'.obsidian/plugins/periodic-notes/data.json': JSON.stringify({
					weekly: { enabled: true, folder: 'Journal/Weekly' },
					monthly: { enabled: true, folder: 'Journal/Monthly' },
				}),
			};
			const app = {
				vault: {
					configDir: '.obsidian',
					adapter: {
						exists: vi.fn(async (p: string) => Object.prototype.hasOwnProperty.call(configs, p)),
						read: vi.fn(async (p: string) => configs[p] ?? ''),
					},
					getAbstractFileByPath: vi.fn(() => null),
				},
			} as unknown as App;

			// explicit override (빈 문자열 포함) 최우선
			expect(
				await resolveRollupOutputFolder(app, DEFAULT_DAILY_NOTE_PREFERENCES, 'weekly', {
					folderOverride: '',
				}),
			).toBe('');

			// custom 기간 기본은 빈 폴더
			expect(
				await resolveRollupOutputFolder(app, DEFAULT_DAILY_NOTE_PREFERENCES, 'custom'),
			).toBe('');

			// MCP 등 fallbackPeriodicPeriod: 'weekly' 지정 시 주간 폴더 폴백
			expect(
				await resolveRollupOutputFolder(app, DEFAULT_DAILY_NOTE_PREFERENCES, 'custom', {
					fallbackPeriodicPeriod: 'weekly',
				}),
			).toBe('Journal/Weekly');

			const plugin = { settings: { dailyNote: {} } } as unknown as LuminaPlugin;
			expect(
				await resolveRollupTargetPath(app, plugin, {
					period: 'custom',
					title: 'Custom Review',
					fallbackPeriodicPeriod: 'weekly',
				}),
			).toBe('Journal/Weekly/Custom Review.md');
		});
	});
});

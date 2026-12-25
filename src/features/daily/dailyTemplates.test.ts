import { describe, it, expect, vi, beforeEach } from 'vitest';
import { TFile, type App } from 'obsidian';
import {
	MAX_DAILY_CUSTOM_TEMPLATE_CHARS,
	buildStarterDailyTemplateMarkdown,
	createStarterDailyTemplateFile,
	getDailyTemplatePrefKey,
	loadDailyCustomTemplate,
	normalizeDailyTemplatePath,
	resolveDailyCustomTemplateForRun,
	validateDailyTemplatePath,
} from './dailyTemplates';

function makeMdFile(path: string): TFile {
	const file = new TFile();
	file.path = path;
	file.extension = 'md';
	const name = path.split('/').pop() ?? path;
	file.name = name;
	file.basename = name.replace(/\.md$/i, '');
	return file;
}

describe('dailyTemplates', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it('getDailyTemplatePrefKey는 슬롯별 설정 키를 정확히 매핑한다', () => {
		expect(getDailyTemplatePrefKey('morning')).toBe('customBriefingTemplatePath');
		expect(getDailyTemplatePrefKey('evening')).toBe('customWrapupTemplatePath');
		expect(getDailyTemplatePrefKey('rollup')).toBe('customRollupTemplatePath');
	});

	it('normalizeDailyTemplatePath는 빈 값을 유지하고 .md 확장자를 자동 보완한다', () => {
		expect(normalizeDailyTemplatePath('   ')).toBe('');
		expect(normalizeDailyTemplatePath('Templates/Briefing')).toBe('Templates/Briefing.md');
		expect(normalizeDailyTemplatePath('Templates/Briefing.MD')).toBe('Templates/Briefing.MD');
	});

	it('validateDailyTemplatePath는 empty / valid / not-found / invalid-path를 구분한다', () => {
		const validFile = makeMdFile('Templates/Morning.md');
		const app = {
			vault: {
				configDir: '.obsidian',
				getAbstractFileByPath: vi.fn((p: string) => (p === validFile.path ? validFile : null)),
			},
		} as unknown as App;

		expect(validateDailyTemplatePath(app, '')).toEqual({ status: 'empty', normalizedPath: '' });
		expect(validateDailyTemplatePath(app, 'Templates/Morning')).toMatchObject({
			status: 'valid',
			normalizedPath: 'Templates/Morning.md',
			file: validFile,
		});
		expect(validateDailyTemplatePath(app, 'Templates/Missing.md')).toEqual({
			status: 'not-found',
			normalizedPath: 'Templates/Missing.md',
		});
		expect(validateDailyTemplatePath(app, '../secret.md')).toEqual({
			status: 'invalid-path',
			normalizedPath: '../secret.md',
		});
		expect(validateDailyTemplatePath(app, '.obsidian/plugins/test.md')).toEqual({
			status: 'invalid-path',
			normalizedPath: '.obsidian/plugins/test.md',
		});
		expect(validateDailyTemplatePath(undefined, 'Templates/Morning.md')).toEqual({
			status: 'not-found',
			normalizedPath: 'Templates/Morning.md',
		});
	});

	it('loadDailyCustomTemplate는 프론트매터 스트립·길이 상한·빈 내용·읽기 오류 폴백을 처리한다', async () => {
		const withFm = makeMdFile('Templates/Briefing.md');
		const emptyFile = makeMdFile('Templates/Empty.md');
		const errorFile = makeMdFile('Templates/Error.md');
		const longFile = makeMdFile('Templates/Long.md');

		const files: Record<string, TFile> = {
			[withFm.path]: withFm,
			[emptyFile.path]: emptyFile,
			[errorFile.path]: errorFile,
			[longFile.path]: longFile,
		};

		const readSpy = vi.fn(async (f: TFile) => {
			if (f.path === withFm.path) return '---\ntags:\n  - template\n---\n\n**Focus**\n- Item';
			if (f.path === emptyFile.path) return '---\ntags: []\n---\n   ';
			if (f.path === errorFile.path) throw new Error('disk failure');
			return 'a'.repeat(MAX_DAILY_CUSTOM_TEMPLATE_CHARS + 500);
		});

		const app = {
			vault: {
				configDir: '.obsidian',
				getAbstractFileByPath: vi.fn((p: string) => files[p] ?? null),
				read: readSpy,
			},
		} as unknown as App;

		// 브리핑/랩업: YAML 프론트매터 제거
		const stripped = await loadDailyCustomTemplate(app, withFm.path, { stripFrontmatter: true });
		expect(stripped).toEqual({
			status: 'loaded',
			content: '**Focus**\n- Item',
			normalizedPath: withFm.path,
		});

		// 회고: 프론트매터 유지
		const kept = await loadDailyCustomTemplate(app, withFm.path, { stripFrontmatter: false });
		expect(kept.status).toBe('loaded');
		expect(kept.content).toContain('tags:');

		// 프론트매터 제거 후 빈 본문 -> empty-content 폴백
		expect(await loadDailyCustomTemplate(app, emptyFile.path, { stripFrontmatter: true })).toEqual({
			status: 'fallback',
			content: '',
			normalizedPath: emptyFile.path,
			reason: 'empty-content',
		});

		// 읽기 실패 -> read-error 폴백
		expect(await loadDailyCustomTemplate(app, errorFile.path, { stripFrontmatter: true })).toEqual({
			status: 'fallback',
			content: '',
			normalizedPath: errorFile.path,
			reason: 'read-error',
		});

		// 12,000자 상한 절삭
		const truncated = await loadDailyCustomTemplate(app, longFile.path, { stripFrontmatter: true });
		expect(truncated.status).toBe('loaded');
		expect(truncated.content.length).toBe(MAX_DAILY_CUSTOM_TEMPLATE_CHARS);
	});

	it('createStarterDailyTemplateFile은 3종 스타터를 생성하고 기존 파일 충돌 시 _2.md로 저장한다', async () => {
		const created = new Map<string, string>();
		const existingMorning = makeMdFile('Templates/DailyNote/Lumina Morning Briefing Template.md');
		const createSpy = vi.fn(async (path: string, content: string) => {
			created.set(path, content);
			return makeMdFile(path);
		});
		const app = {
			vault: {
				configDir: '.obsidian',
				getAbstractFileByPath: vi.fn((p: string) => (p === existingMorning.path ? existingMorning : null)),
				createFolder: vi.fn().mockResolvedValue(undefined),
				create: createSpy,
			},
		} as unknown as App;

		const morningFile = await createStarterDailyTemplateFile(app, 'morning');
		expect(morningFile.path).toBe('Templates/DailyNote/Lumina Morning Briefing Template_2.md');
		expect(created.get(morningFile.path)).not.toContain('[!tip]');
		expect(created.get(morningFile.path)).not.toContain('---');

		const eveningFile = await createStarterDailyTemplateFile(app, 'evening');
		expect(eveningFile.path).toBe('Templates/DailyNote/Lumina Evening Wrap-up Template.md');
		expect(created.get(eveningFile.path)).not.toContain('[!summary]');

		const rollupFile = await createStarterDailyTemplateFile(app, 'rollup');
		expect(rollupFile.path).toBe('Templates/DailyNote/Lumina Periodic Rollup Template.md');
		expect(created.get(rollupFile.path)).toContain('## ');
		expect(buildStarterDailyTemplateMarkdown('rollup')).not.toMatch(/^# /);
	});

	it('createStarterDailyTemplateFile은 대소문자 비구분 파일 충돌도 회피한다', async () => {
		const existingLower = makeMdFile('templates/dailynote/lumina morning briefing template.md');
		const createSpy = vi.fn(async (path: string) => makeMdFile(path));
		const app = {
			vault: {
				configDir: '.obsidian',
				getAbstractFileByPath: vi.fn(() => null),
				getAllLoadedFiles: vi.fn(() => [existingLower]),
				createFolder: vi.fn().mockResolvedValue(undefined),
				create: createSpy,
			},
		} as unknown as App;

		const file = await createStarterDailyTemplateFile(app, 'morning');
		expect(file.path).toBe('Templates/DailyNote/Lumina Morning Briefing Template_2.md');
	});

	it('resolveDailyCustomTemplateForRun은 비-Pro면 빈 문자열을 반환하고 로드·폴백을 처리한다', async () => {
		const tplFile = makeMdFile('Templates/Morning.md');
		const app = {
			vault: {
				configDir: '.obsidian',
				getAbstractFileByPath: vi.fn((p: string) => (p === tplFile.path ? tplFile : null)),
				read: vi.fn(async () => '---\na: 1\n---\n**Focus**'),
			},
		} as unknown as App;

		expect(
			await resolveDailyCustomTemplateForRun(app, 'morning', tplFile.path, {
				isPro: false,
				stripFrontmatter: true,
				notifyOnFallback: true,
			}),
		).toBe('');

		expect(
			await resolveDailyCustomTemplateForRun(app, 'morning', tplFile.path, {
				isPro: true,
				stripFrontmatter: true,
				notifyOnFallback: true,
			}),
		).toBe('**Focus**');

		expect(
			await resolveDailyCustomTemplateForRun(app, 'morning', 'Templates/Missing.md', {
				isPro: true,
				stripFrontmatter: true,
				notifyOnFallback: false,
			}),
		).toBe('');
	});
});

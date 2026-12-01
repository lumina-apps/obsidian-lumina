import { describe, it, expect, vi } from 'vitest';
import { TFile, type App } from 'obsidian';
import { setLanguage } from '../../shared/locales/helpers';
import {
	buildSkillTemplate,
	createAndOpenSkill,
	slugifySkillName,
} from './skillCreator';

describe('skillCreator', () => {
	it('입력 이름을 표준 kebab-case로 변환한다', () => {
		expect(slugifySkillName('Meeting Notes_v2!')).toBe('meeting-notes-v2');
		expect(slugifySkillName('  daily  review  ')).toBe('daily-review');
		expect(slugifySkillName('회의록 정리')).toBe('회의록-정리');
		expect(slugifySkillName('   ')).toBe('');
	});

	it('유효한 YAML frontmatter 템플릿을 생성한다', () => {
		const tpl = buildSkillTemplate('weekly-review', 'Summarize "weekly" notes');
		expect(tpl).toContain('name: weekly-review');
		expect(tpl).toContain('description: "Summarize \\"weekly\\" notes"');
		expect(tpl).toContain('# weekly-review');
	});

	it('일반 경로에 새 스킬 생성 시 vault API로 만들고 에디터 탭으로 연다', async () => {
		const createdFile = new TFile();
		createdFile.path = 'Lumina/Skills/meeting-notes/SKILL.md';
		const openFile = vi.fn().mockResolvedValue(undefined);
		const createFolder = vi.fn().mockResolvedValue(undefined);
		const create = vi.fn().mockResolvedValue(createdFile);

		const app = {
			vault: {
				getAbstractFileByPath: vi.fn(() => null),
				createFolder,
				create,
				adapter: {
					exists: vi.fn().mockResolvedValue(false),
					mkdir: vi.fn(),
					write: vi.fn(),
				},
			},
			workspace: {
				getLeaf: vi.fn(() => ({ openFile })),
			},
		} as unknown as App;

		const res = await createAndOpenSkill(app, 'Lumina/Skills', 'Meeting Notes', 'Summarize meetings');

		expect(res).toEqual({
			skillName: 'meeting-notes',
			filePath: 'Lumina/Skills/meeting-notes/SKILL.md',
			opened: true,
		});
		expect(createFolder).toHaveBeenCalledWith('Lumina');
		expect(createFolder).toHaveBeenCalledWith('Lumina/Skills');
		expect(createFolder).toHaveBeenCalledWith('Lumina/Skills/meeting-notes');
		expect(create).toHaveBeenCalledWith(
			'Lumina/Skills/meeting-notes/SKILL.md',
			expect.stringContaining('name: meeting-notes'),
		);
		expect(openFile).toHaveBeenCalledWith(createdFile);
	});

	it('숨김 폴더 경로에 새 스킬 생성 시 adapter로 쓰고 opened=false를 반환한다', async () => {
		const mkdir = vi.fn().mockResolvedValue(undefined);
		const write = vi.fn().mockResolvedValue(undefined);

		const app = {
			vault: {
				getAbstractFileByPath: vi.fn(() => null),
				createFolder: vi.fn(),
				create: vi.fn(),
				adapter: {
					exists: vi.fn().mockResolvedValue(false),
					mkdir,
					write,
				},
			},
			workspace: {
				getLeaf: vi.fn(),
			},
		} as unknown as App;

		const res = await createAndOpenSkill(app, '.lumina/skills', 'quick-note');
		expect(res).toEqual({
			skillName: 'quick-note',
			filePath: '.lumina/skills/quick-note/SKILL.md',
			opened: false,
		});
		expect(mkdir).toHaveBeenCalled();
		expect(write).toHaveBeenCalledWith(
			'.lumina/skills/quick-note/SKILL.md',
			expect.stringContaining('name: quick-note'),
		);
	});

	it('이미 존재하는 SKILL.md가 있으면 오류를 발생시킨다', async () => {
		const app = {
			vault: {
				adapter: {
					exists: vi.fn().mockResolvedValue(true),
				},
			},
		} as unknown as App;

		await expect(createAndOpenSkill(app, 'Lumina/Skills', 'dup')).rejects.toThrow(
			/SKILL_ALREADY_EXISTS/,
		);
	});

	it('설정된 UI 언어(ko)에 맞춰 SKILL.md 템플릿 문구를 생성한다', async () => {
		await setLanguage('ko');
		try {
			const tpl = buildSkillTemplate('meeting-notes');
			expect(tpl).toContain('## 사용 시점');
			expect(tpl).toContain('## 실행 지침');
			expect(tpl).toContain('## 출력 형식');
		} finally {
			await setLanguage('en');
		}
	});
});

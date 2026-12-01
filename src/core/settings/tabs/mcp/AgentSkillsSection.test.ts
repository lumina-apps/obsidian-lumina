import { describe, it, expect, vi, beforeEach } from 'vitest';
import { TFile } from 'obsidian';
import {
	SkillFileModal,
	openOrEditSkillFile,
	renderAgentSkillsSection,
} from './AgentSkillsSection';
import { DEFAULT_SETTINGS } from '../../defaultSettings';
import type { LuminaSettingTab } from '../../settingTab';
import type { SkillMetadata } from '../../../../shared/types/skill.types';

const flushPromises = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function makeSkill(overrides: Partial<SkillMetadata> = {}): SkillMetadata {
	return {
		name: 'meeting-notes',
		description: 'Summarize meeting transcripts.',
		skillFilePath: 'Lumina/Skills/meeting-notes/SKILL.md',
		skillDirPath: 'Lumina/Skills/meeting-notes',
		sourceRootPath: 'Lumina/Skills',
		isHiddenPath: false,
		warnings: [],
		...overrides,
	};
}

describe('AgentSkillsSection edit button & SkillFileModal', () => {
	beforeEach(() => {
		vi.restoreAllMocks();
	});

	function createMockTab(skills: SkillMetadata[]) {
		const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
		settings.skills = {
			enabled: true,
			paths: ['Lumina/Skills', '.lumina/skills'],
			disabledSkills: [],
		};

		const openFile = vi.fn().mockResolvedValue(undefined);
		const closeSetting = vi.fn();
		const modify = vi.fn().mockResolvedValue(undefined);
		const adapter = {
			exists: vi.fn().mockResolvedValue(true),
			read: vi.fn().mockResolvedValue('---\nname: meeting-notes\n---\nBody'),
			write: vi.fn().mockResolvedValue(undefined),
		};
		const app = {
			vault: {
				getAbstractFileByPath: vi.fn<(p: string) => TFile | null>(() => null),
				getFiles: vi.fn<() => TFile[]>(() => []),
				modify,
				adapter,
			},
			workspace: {
				getLeaf: vi.fn(() => ({ openFile })),
			},
			setting: {
				close: closeSetting,
			},
		};
		const skillManager = {
			getScanResult: vi.fn().mockResolvedValue({
				skills,
				skipped: [],
				scannedAt: Date.now(),
			}),
			refresh: vi.fn().mockResolvedValue({
				skills,
				skipped: [],
				scannedAt: Date.now(),
			}),
			invalidateCache: vi.fn(),
			destroy: vi.fn(),
		};
		const plugin = {
			settings,
			app,
			skillManager,
			ensureSkillManager: vi.fn().mockResolvedValue(skillManager),
			syncSkillExcludedPathsToRag: vi.fn(),
		};

		const tab = {
			app,
			plugin,
			sectionHeading: vi.fn(),
			saveAndSync: vi.fn().mockResolvedValue(undefined),
			refreshDisplay: vi.fn(),
		} as unknown as LuminaSettingTab;

		return { tab, app, openFile, closeSetting, modify, adapter, skillManager };
	}

	it('일반 경로와 숨김 경로 스킬 모두에 수정 버튼을 렌더링한다', async () => {
		const normalSkill = makeSkill();
		const hiddenSkill = makeSkill({
			name: 'hidden-skill',
			skillFilePath: '.lumina/skills/hidden-skill/SKILL.md',
			skillDirPath: '.lumina/skills/hidden-skill',
			sourceRootPath: '.lumina/skills',
			isHiddenPath: true,
		});
		const { tab } = createMockTab([normalSkill, hiddenSkill]);

		const host = document.createElement('div');
		document.body.appendChild(host);
		try {
			renderAgentSkillsSection(tab, host);
			await flushPromises();

			const items = host.querySelectorAll('.lumina-skills-list__item');
			expect(items).toHaveLength(2);
			expect(items[0].querySelector('.lumina-skills-list__edit-btn')).not.toBeNull();
			expect(items[1].querySelector('.lumina-skills-list__edit-btn')).not.toBeNull();
		} finally {
			host.remove();
		}
	});

	it('일반 경로 스킬 수정 버튼 클릭 시 TFile을 에디터 탭으로 열고 설정 모달을 닫는다', async () => {
		const normalSkill = makeSkill();
		const { tab, app, openFile, closeSetting } = createMockTab([normalSkill]);

		const tfile = new TFile();
		tfile.path = normalSkill.skillFilePath;
		app.vault.getAbstractFileByPath = vi.fn((p: string) =>
			p === normalSkill.skillFilePath ? tfile : null,
		);

		const host = document.createElement('div');
		document.body.appendChild(host);
		try {
			renderAgentSkillsSection(tab, host);
			await flushPromises();

			const editBtn = host.querySelector<HTMLButtonElement>('.lumina-skills-list__edit-btn');
			expect(editBtn).not.toBeNull();
			editBtn?.click();
			await flushPromises();

			expect(app.workspace.getLeaf).toHaveBeenCalledWith('tab');
			expect(openFile).toHaveBeenCalledWith(tfile);
			expect(closeSetting).toHaveBeenCalledTimes(1);
		} finally {
			host.remove();
		}
	});

	it('경로 대소문자 불일치로 getAbstractFileByPath가 null이어도 getFiles 대소문자 무시 탐색으로 연다', async () => {
		const normalSkill = makeSkill();
		const { tab, app, openFile, closeSetting } = createMockTab([normalSkill]);

		const tfile = new TFile();
		tfile.path = 'lumina/skills/meeting-notes/SKILL.md';
		app.vault.getAbstractFileByPath = vi.fn(() => null);
		app.vault.getFiles = vi.fn(() => [tfile]);

		await openOrEditSkillFile(tab, normalSkill);

		expect(openFile).toHaveBeenCalledWith(tfile);
		expect(closeSetting).toHaveBeenCalledTimes(1);
	});

	it('숨김 경로 또는 볼트 미인덱스 스킬은 SkillFileModal을 열어 수정·저장할 수 있다', async () => {
		const hiddenSkill = makeSkill({
			name: 'hidden-skill',
			skillFilePath: '.lumina/skills/hidden-skill/SKILL.md',
			skillDirPath: '.lumina/skills/hidden-skill',
			sourceRootPath: '.lumina/skills',
			isHiddenPath: true,
		});
		const { tab, adapter, skillManager } = createMockTab([hiddenSkill]);

		let openedModal: SkillFileModal | null = null;
		const openSpy = vi
			.spyOn(SkillFileModal.prototype, 'open')
			.mockImplementation(function (this: SkillFileModal) {
				openedModal = this;
				this.onOpen();
			});

		await openOrEditSkillFile(tab, hiddenSkill);

		expect(openSpy).toHaveBeenCalledTimes(1);
		expect(openedModal).not.toBeNull();
		const modalInstance = openedModal!;
		const textarea = modalInstance.contentEl.querySelector<HTMLTextAreaElement>(
			'.lumina-skill-file-modal__textarea',
		);
		const saveBtn = modalInstance.contentEl.querySelector<HTMLButtonElement>('button.mod-cta');
		expect(textarea).not.toBeNull();
		expect(saveBtn).not.toBeNull();

		textarea!.value = '---\nname: hidden-skill\ndescription: "Updated"\n---\nNew body';
		textarea!.dispatchEvent(new Event('input'));
		saveBtn!.click();
		await flushPromises();

		expect(adapter.write).toHaveBeenCalledWith(
			'.lumina/skills/hidden-skill/SKILL.md',
			'---\nname: hidden-skill\ndescription: "Updated"\n---\nNew body',
		);
		expect(skillManager.refresh).toHaveBeenCalled();
		expect(tab.refreshDisplay).toHaveBeenCalled();
	});

	it('워크스페이스 openFile이 실패하면 SkillFileModal 편집기로 폴백한다', async () => {
		const normalSkill = makeSkill();
		const { tab, app, openFile, closeSetting } = createMockTab([normalSkill]);

		const tfile = new TFile();
		tfile.path = normalSkill.skillFilePath;
		app.vault.getAbstractFileByPath = vi.fn(() => tfile);
		openFile.mockRejectedValueOnce(new Error('leaf unavailable'));

		const openSpy = vi
			.spyOn(SkillFileModal.prototype, 'open')
			.mockImplementation(function (this: SkillFileModal) {
				this.onOpen();
			});

		await openOrEditSkillFile(tab, normalSkill);

		expect(closeSetting).not.toHaveBeenCalled();
		expect(openSpy).toHaveBeenCalledTimes(1);
	});

	it('디스크에 파일이 없으면 목록을 새로고침하고 모달을 열지 않는다', async () => {
		const normalSkill = makeSkill();
		const { tab, adapter, skillManager } = createMockTab([normalSkill]);
		adapter.exists.mockResolvedValue(false);

		const openSpy = vi.spyOn(SkillFileModal.prototype, 'open');

		await openOrEditSkillFile(tab, normalSkill);

		expect(openSpy).not.toHaveBeenCalled();
		expect(skillManager.refresh).toHaveBeenCalled();
		expect(tab.refreshDisplay).toHaveBeenCalled();
	});
});

/** @vitest-environment jsdom */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { TFile } from 'obsidian';
import { t } from '../../../../shared/locales/helpers';
import {
	ALL_PRO_FEATURES,
	resetEntitlementState,
	setEntitlementState,
} from '../../../store/entitlementStore';
import { DEFAULT_SETTINGS } from '../../defaultSettings';
import type { LuminaSettingTab } from '../../settingTab';
import { renderDailyNoteSettingsSection } from './DailyNoteSettingsSection';

function createMockTab(isPro = false): { tab: LuminaSettingTab; container: HTMLElement } {
	const container = document.createElement('div');
	if (isPro) {
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(ALL_PRO_FEATURES),
		});
	} else {
		resetEntitlementState();
	}

	const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as LuminaSettingTab['plugin']['settings'];
	settings.connections.providers = [];

	const tab = {
		app: {},
		openSections: new Map<string, boolean>(),
		plugin: {
			settings,
			settingsManager: {
				saveSettings: vi.fn().mockResolvedValue(undefined),
			},
		},
		saveAndSync: vi.fn().mockResolvedValue(undefined),
	} as unknown as LuminaSettingTab;

	return { tab, container };
}

describe('DailyNoteSettingsSection', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		resetEntitlementState();
	});

	it('workflow-daily-note 및 workflow-daily-note-advanced 아코디언 ID를 렌더링하고 삽입 헤딩은 고급 설정에 배치한다', () => {
		const { tab, container } = createMockTab(false);
		renderDailyNoteSettingsSection(tab, container);

		const mainAccordion = container.querySelector('[data-accordion-id="workflow-daily-note"]');
		const advAccordion = container.querySelector('[data-accordion-id="workflow-daily-note-advanced"]');
		expect(mainAccordion).not.toBeNull();
		expect(advAccordion).not.toBeNull();

		const advText = advAccordion?.textContent ?? '';
		expect(advText).toContain('Briefing');
		expect(advText).toContain('Wrap-up');
	});

	it('무료 티어에서는 PRO 배지가 표시되고 Pro 활성 시 숨겨진다', () => {
		const free = createMockTab(false);
		renderDailyNoteSettingsSection(free.tab, free.container);
		expect(free.container.querySelectorAll('.lumina-pro-badge-inline').length).toBeGreaterThanOrEqual(2);

		const pro = createMockTab(true);
		renderDailyNoteSettingsSection(pro.tab, pro.container);
		expect(pro.container.querySelectorAll('.lumina-pro-badge-inline').length).toBe(0);
	});

	it('Periodic Notes 설정이 감지되면 상단에 읽기 전용 출처와 경로를 표시한다', async () => {
		const configs: Record<string, string> = {
			'.obsidian/core-plugins.json': JSON.stringify({ 'daily-notes': false }),
			'.obsidian/community-plugins.json': JSON.stringify(['periodic-notes']),
			'.obsidian/plugins/periodic-notes/data.json': JSON.stringify({
				daily: { enabled: true, folder: 'Journal/Daily', format: 'YYYY-MM-DD' },
			}),
		};
		const { tab, container } = createMockTab(false);
		(tab as unknown as { app: unknown }).app = {
			vault: {
				configDir: '.obsidian',
				adapter: {
					exists: vi.fn(async (p: string) => Object.prototype.hasOwnProperty.call(configs, p)),
					read: vi.fn(async (p: string) => configs[p] ?? ''),
				},
			},
		};
		document.body.appendChild(container);
		try {
			renderDailyNoteSettingsSection(tab, container);
			await new Promise((resolve) => setTimeout(resolve, 0));
			const statusEl = container.querySelector('.lumina-daily-detected-path') as HTMLElement | null;
			expect(statusEl).not.toBeNull();
			expect(statusEl?.style.display).toBe('');
			expect(statusEl?.textContent).toContain('Periodic Notes');
			expect(statusEl?.querySelector('code')?.textContent).toMatch(/^Journal\/Daily\/\d{4}-\d{2}-\d{2}\.md$/);
		} finally {
			container.remove();
		}
	});

	it('무료 티어에서는 3종 템플릿 입력창에 is-locked와 focus→blur가 적용되고 PRO 배지가 3개 표시된다', () => {
		const { tab, container } = createMockTab(false);
		renderDailyNoteSettingsSection(tab, container);

		const lockedInputs = Array.from(
			container.querySelectorAll('input.is-locked'),
		) as HTMLInputElement[];
		expect(lockedInputs).toHaveLength(3);
		expect(container.querySelectorAll('.lumina-pro-badge-inline')).toHaveLength(3);

		for (const input of lockedInputs) {
			expect(input.readOnly).toBe(true);
			const blurSpy = vi.spyOn(input, 'blur');
			input.dispatchEvent(new Event('focus'));
			expect(blurSpy).toHaveBeenCalledTimes(1);
		}

		// 무료 티어에서는 스타터 생성 버튼이 숨겨진다
		expect(container.querySelectorAll('.lumina-daily-tpl-starter-btn')).toHaveLength(0);
	});

	it('Pro 티어에서는 인라인 경로 검증 상태와 스타터 3종 생성 버튼이 동작한다', async () => {
		const validFile = new TFile();
		validFile.path = 'Templates/Morning.md';
		validFile.basename = 'Morning';
		validFile.extension = 'md';

		const createSpy = vi.fn(async (p: string) => {
			const f = new TFile();
			f.path = p;
			f.extension = 'md';
			return f;
		});

		const { tab, container } = createMockTab(true);
		const refreshSpy = vi.fn();
		(tab as unknown as { refreshDisplay: () => void }).refreshDisplay = refreshSpy;
		(tab.plugin.settings as { dailyNote?: Record<string, unknown> }).dailyNote = {
			customBriefingTemplatePath: 'Templates/Morning.md',
			customWrapupTemplatePath: 'Templates/Missing.md',
			customRollupTemplatePath: '',
		};
		(tab as unknown as { app: unknown }).app = {
			vault: {
				configDir: '.obsidian',
				getAbstractFileByPath: vi.fn((p: string) => (p === validFile.path ? validFile : null)),
				getMarkdownFiles: vi.fn(() => [validFile]),
				createFolder: vi.fn().mockResolvedValue(undefined),
				create: createSpy,
			},
		};

		renderDailyNoteSettingsSection(tab, container);

		const statuses = Array.from(container.querySelectorAll('.lumina-daily-tpl-status')) as HTMLElement[];
		expect(statuses).toHaveLength(3);
		expect(statuses[0]?.textContent).toBe(t('dailyNote.settings.customTemplateStatusValid'));
		expect(statuses[1]?.textContent).toBe(t('dailyNote.settings.customTemplateStatusMissing'));
		expect(statuses[2]?.style.display).toBe('none');

		// 작성 가이드 박스 및 스타터 생성 버튼 3개
		const guideBox = container.querySelector('.lumina-daily-tpl-guide');
		expect(guideBox?.textContent).toContain(t('dailyNote.settings.customTemplateGuide'));
		const starterBtns = Array.from(
			container.querySelectorAll('.lumina-daily-tpl-starter-btn'),
		) as HTMLButtonElement[];
		expect(starterBtns).toHaveLength(3);

		starterBtns[1]?.click();
		await new Promise((resolve) => setTimeout(resolve, 0));

		expect(createSpy).toHaveBeenCalledWith(
			'Templates/DailyNote/Lumina Evening Wrap-up Template.md',
			expect.any(String),
		);
		expect(tab.plugin.settings.dailyNote?.customWrapupTemplatePath).toBe(
			'Templates/DailyNote/Lumina Evening Wrap-up Template.md',
		);
		expect(refreshSpy).toHaveBeenCalledTimes(1);
	});
});

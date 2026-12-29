/** @vitest-environment jsdom */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Setting, TFile } from 'obsidian';
import { t } from '../../../../shared/locales/helpers';
import * as proUpgradeModal from '../../../../shared/utils/proUpgradeModal';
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

	it('Periodic Notes 설정이 감지되고 오늘 노트가 아직 없으면 예정 경로와 미생성 힌트를 함께 표시한다', async () => {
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
				getAbstractFileByPath: vi.fn(() => null),
				getMarkdownFiles: vi.fn(() => []),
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
			expect(statusEl?.classList.contains('is-hidden')).toBe(false);
			expect(statusEl?.textContent).toContain(t('dailyNote.settings.detectedPathLabel'));
			expect(statusEl?.textContent).toContain('Periodic Notes');
			expect(statusEl?.querySelector('code')?.textContent).toMatch(/^Journal\/Daily\/\d{4}-\d{2}-\d{2}\.md$/);
			const hintEl = statusEl?.querySelector('.lumina-daily-detected-path__hint');
			expect(hintEl?.textContent).toContain(t('dailyNote.settings.detectedPathNotCreatedHint'));
		} finally {
			container.remove();
		}
	});

	it('기본 규칙(볼트 루트)에서 오늘 데일리노트가 이미 존재하면 미생성 힌트를 숨긴다', async () => {
		const existingFile = new TFile();
		const now = new Date();
		const todayIso = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
		existingFile.path = `${todayIso}.md`;
		existingFile.basename = todayIso;
		existingFile.extension = 'md';

		const { tab, container } = createMockTab(false);
		(tab as unknown as { app: unknown }).app = {
			vault: {
				configDir: '.obsidian',
				getAbstractFileByPath: vi.fn((p: string) => (p === existingFile.path ? existingFile : null)),
				getMarkdownFiles: vi.fn(() => [existingFile]),
				adapter: {
					exists: vi.fn(async () => false),
					read: vi.fn(async () => ''),
				},
			},
		};
		document.body.appendChild(container);
		try {
			renderDailyNoteSettingsSection(tab, container);
			await new Promise((resolve) => setTimeout(resolve, 0));
			const statusEl = container.querySelector('.lumina-daily-detected-path') as HTMLElement | null;
			expect(statusEl?.classList.contains('is-hidden')).toBe(false);
			expect(statusEl?.textContent).toContain(t('dailyNote.settings.detectedSourceDefault'));
			expect(statusEl?.querySelector('code')?.textContent).toBe(`${todayIso}.md`);
			expect(statusEl?.querySelector('.lumina-daily-detected-path__hint')).toBeNull();
		} finally {
			container.remove();
		}
	});

	it('무료 티어에서는 3종 템플릿 입력창에 is-locked와 focus→blur가 적용되고 인라인 스타터 버튼 클릭 시 Pro 안내가 호출된다', () => {
		const notifySpy = vi.spyOn(proUpgradeModal, 'notifyProFeatureLocked').mockImplementation(() => {});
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

		// 무료 티어에서는 공통 가이드 박스는 숨겨지고 각 행의 인라인 스타터 버튼은 노출되며 클릭 시 잠금 안내 호출
		expect(container.querySelector('.lumina-daily-tpl-guide')).toBeNull();
		const tplRows = Array.from(container.querySelectorAll('[data-daily-template-kind]'));
		expect(tplRows).toHaveLength(3);
		for (const row of tplRows) {
			expect(row.classList.contains('lumina-setting-full-width-control')).toBe(true);
			const starterBtn = row.querySelector<HTMLButtonElement>('[data-daily-starter-kind]');
			expect(starterBtn).not.toBeNull();
			expect(starterBtn?.textContent).toBe(t('dailyNote.settings.createStarterShortBtn'));
			starterBtn?.click();
		}
		expect(notifySpy).toHaveBeenCalledTimes(3);
		notifySpy.mockRestore();
	});

	it('Pro 티어에서는 인라인 경로 검증 상태와 각 행의 스타터 버튼이 refreshDisplay 없이 직접 갱신된다', async () => {
		const validFile = new TFile();
		validFile.path = 'Templates/Morning.md';
		validFile.basename = 'Morning';
		validFile.extension = 'md';

		const createdFiles = new Map<string, TFile>([[validFile.path, validFile]]);
		const createSpy = vi.fn(async (p: string) => {
			const f = new TFile();
			f.path = p;
			f.extension = 'md';
			createdFiles.set(p, f);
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
				getAbstractFileByPath: vi.fn((p: string) => createdFiles.get(p) ?? null),
				getMarkdownFiles: vi.fn(() => [validFile]),
				createFolder: vi.fn().mockResolvedValue(undefined),
				create: createSpy,
			},
		};

		renderDailyNoteSettingsSection(tab, container);

		const statuses = Array.from(container.querySelectorAll('.lumina-daily-tpl-status')) as HTMLElement[];
		expect(statuses).toHaveLength(3);
		// 각 템플릿 상태 배지가 바깥 형제가 아니라 해당 설정 항목(.setting-item) 내부에 배치된다
		const tplRows = Array.from(container.querySelectorAll('[data-daily-template-kind]'));
		expect(tplRows).toHaveLength(3);
		tplRows.forEach((row, idx) => {
			expect(row.contains(statuses[idx] ?? null)).toBe(true);
		});
		expect(statuses[0]?.textContent).toBe(t('dailyNote.settings.customTemplateStatusValid'));
		expect(statuses[1]?.textContent).toBe(t('dailyNote.settings.customTemplateStatusMissing'));
		expect(statuses[2]?.classList.contains('is-hidden')).toBe(true);

		// 작성 가이드 박스는 버튼 없이 안내 텍스트만 포함
		const guideBox = container.querySelector('.lumina-daily-tpl-guide');
		expect(guideBox?.textContent).toContain(t('dailyNote.settings.customTemplateGuide'));
		expect(guideBox?.querySelector('.lumina-daily-tpl-guide__actions')).toBeNull();
		expect(guideBox?.querySelectorAll('button')).toHaveLength(0);

		const eveningRow = container.querySelector('[data-daily-template-kind="evening"]');
		const eveningStarterBtn = eveningRow?.querySelector<HTMLButtonElement>(
			'[data-daily-starter-kind="evening"]',
		);
		expect(eveningStarterBtn).not.toBeNull();
		eveningStarterBtn?.click();
		await new Promise((resolve) => setTimeout(resolve, 0));

		const eveningInput = eveningRow?.querySelector<HTMLInputElement>('input');
		expect(createSpy).toHaveBeenCalledWith(
			'Templates/DailyNote/Lumina Evening Wrap-up Template.md',
			expect.any(String),
		);
		expect(tab.plugin.settings.dailyNote?.customWrapupTemplatePath).toBe(
			'Templates/DailyNote/Lumina Evening Wrap-up Template.md',
		);
		expect(eveningInput?.value).toBe('Templates/DailyNote/Lumina Evening Wrap-up Template.md');
		expect(statuses[1]?.classList.contains('is-valid')).toBe(true);
		expect(statuses[1]?.textContent).toBe(t('dailyNote.settings.customTemplateStatusValid'));
		expect(refreshSpy).not.toHaveBeenCalled();
	});

	it('기본·고급 설정 컨트롤 변경 시 저장되고 invalid-path 경고를 표시한다', async () => {
		const { tab, container } = createMockTab(true);
		tab.plugin.settings.connections.providers = [
			{
				id: 'prov-a',
				type: 'openai',
				credential: 'sk-test',
				availableModels: ['gpt-4o-mini'],
				isVerified: true,
			},
		];
		(tab.plugin.settings as { dailyNote?: Record<string, unknown> }).dailyNote = {
			customBriefingTemplatePath: '../secret.md',
		};
		(tab as unknown as { app: unknown }).app = {
			vault: {
				configDir: '.obsidian',
				getAbstractFileByPath: vi.fn(() => null),
			},
		};

		const sliderChanges: Array<(v: number) => Promise<void> | void> = [];
		const toggleChanges: Array<(v: boolean) => Promise<void> | void> = [];
		const textChangesByName = new Map<string, (v: string) => Promise<void> | void>();
		const dropdownChanges: Array<(v: string) => Promise<void> | void> = [];

		const origAddSlider = Setting.prototype.addSlider;
		const origAddToggle = Setting.prototype.addToggle;
		const origAddText = Setting.prototype.addText;
		const origAddDropdown = Setting.prototype.addDropdown;

		const sliderSpy = vi.spyOn(Setting.prototype, 'addSlider').mockImplementation(function (this: Setting, cb) {
			return origAddSlider.call(this, (s) => {
				const origOnChange = s.onChange.bind(s);
				s.onChange = vi.fn((fn) => {
					sliderChanges.push(fn);
					return origOnChange(fn);
				});
				cb(s);
			});
		});
		const toggleSpy = vi.spyOn(Setting.prototype, 'addToggle').mockImplementation(function (this: Setting, cb) {
			return origAddToggle.call(this, (tg) => {
				const origOnChange = tg.onChange.bind(tg);
				tg.onChange = vi.fn((fn) => {
					toggleChanges.push(fn);
					return origOnChange(fn);
				});
				cb(tg);
			});
		});
		const textSpy = vi.spyOn(Setting.prototype, 'addText').mockImplementation(function (this: Setting, cb) {
			const settingName = this.nameEl.textContent?.trim() ?? '';
			return origAddText.call(this, (tx) => {
				const origOnChange = tx.onChange.bind(tx);
				tx.onChange = vi.fn((fn) => {
					textChangesByName.set(settingName, fn);
					return origOnChange(fn);
				});
				cb(tx);
			});
		});
		const ddSpy = vi.spyOn(Setting.prototype, 'addDropdown').mockImplementation(function (this: Setting, cb) {
			return origAddDropdown.call(this, (dd) => {
				const origOnChange = dd.onChange.bind(dd);
				dd.onChange = vi.fn((fn) => {
					dropdownChanges.push(fn);
					return origOnChange(fn);
				});
				cb(dd);
			});
		});

		try {
			renderDailyNoteSettingsSection(tab, container);

			const statuses = Array.from(container.querySelectorAll('.lumina-daily-tpl-status')) as HTMLElement[];
			expect(statuses[0]?.textContent).toBe(t('dailyNote.settings.customTemplateStatusInvalid'));
			expect(statuses[0]?.classList.contains('is-warning')).toBe(true);

			// 기본 영역 4-슬롯 순서(회고 폴더 -> 참조 일수 -> AI Memory -> 전용 LLM 모델)
			const directNames = Array.from(
				container.querySelectorAll('.lumina-daily-accordion .lumina-accordion-card__body > .setting-item .setting-item-name'),
			).map((el) => el.textContent?.trim() ?? '');
			expect(directNames).toEqual([
				t('dailyNote.settings.rollupFolder.name'),
				t('dailyNote.settings.lookbackDays.name'),
				t('dailyNote.settings.includeMemory.name'),
				t('dailyNote.settings.llmModel.name'),
			]);

			// 고급 설정 3-블록 순서(커스텀 템플릿 3종 -> 헤딩 2종 -> 최대 최근 노트 수)
			const advDetails = container.querySelector('[data-accordion-id="workflow-daily-note-advanced"]');
			const advNames = Array.from(
				advDetails?.querySelectorAll('.lumina-advanced-details__body > .setting-item .setting-item-name') ?? [],
			).map((el) => el.textContent?.trim() ?? '');
			expect(advNames).toEqual([
				t('dailyNote.settings.customBriefingTemplate.name'),
				t('dailyNote.settings.customWrapupTemplate.name'),
				t('dailyNote.settings.customRollupTemplate.name'),
				t('dailyNote.settings.briefingHeading.name'),
				t('dailyNote.settings.wrapupHeading.name'),
				t('dailyNote.settings.maxRecentNotes.name'),
			]);

			await sliderChanges[0]?.(7); // lookbackDays
			await sliderChanges[1]?.(15); // maxRecentNotes
			await toggleChanges[0]?.(false); // includeMemoryInBriefing
			await textChangesByName.get(t('dailyNote.settings.rollupFolder.name'))?.('  Reviews/Daily  '); // rollupOutputFolder
			await textChangesByName.get(t('dailyNote.settings.briefingHeading.name'))?.('  오늘 브리핑  '); // briefingHeading
			await textChangesByName.get(t('dailyNote.settings.wrapupHeading.name'))?.('  저녁 랩업  '); // wrapupHeading
			const select = container.querySelector('select') as HTMLSelectElement | null;
			const optVal = Array.from(select?.options ?? []).find((o) => o.value.includes('gpt-4o-mini'))?.value ?? '';
			await dropdownChanges[0]?.(optVal);

			expect(tab.plugin.settingsManager.saveSettings).toHaveBeenCalledTimes(7);
			expect(tab.plugin.settings.dailyNote?.briefingLookbackDays).toBe(7);
			expect(tab.plugin.settings.dailyNote?.maxRecentNotes).toBe(15);
			expect(tab.plugin.settings.dailyNote?.includeMemoryInBriefing).toBe(false);
			expect(tab.plugin.settings.dailyNote?.rollupOutputFolder).toBe('Reviews/Daily');
			expect(tab.plugin.settings.dailyNote?.briefingHeading).toBe('오늘 브리핑');
			expect(tab.plugin.settings.dailyNote?.wrapupHeading).toBe('저녁 랩업');
			expect(tab.plugin.settings.dailyNote?.llmProviderId).toBe('prov-a');
			expect(tab.plugin.settings.dailyNote?.llmModelId).toBe('gpt-4o-mini');
			expect(container.textContent).toContain('7d · Reviews/Daily · gpt-4o-mini');

			// 자동(빈 값)으로 되돌려도 해석된 기본 모델명이 아코디언 요약에 유지된다
			await dropdownChanges[0]?.('');
			expect(container.textContent).toContain('7d · Reviews/Daily · gpt-4o-mini');

			// 계층 헤딩(>) 입력 시 인라인 경고 표시 및 제거 시 숨김
			const headingWarnings = Array.from(
				container.querySelectorAll('.lumina-daily-heading-warning'),
			) as HTMLElement[];
			expect(headingWarnings).toHaveLength(2);
			expect(headingWarnings[0]?.classList.contains('is-hidden')).toBe(true);
			await textChangesByName.get(t('dailyNote.settings.briefingHeading.name'))?.('Daily > Briefing');
			expect(headingWarnings[0]?.classList.contains('is-hidden')).toBe(false);
			expect(headingWarnings[0]?.textContent).toBe(t('dailyNote.settings.hierarchicalHeadingWarning'));
			await textChangesByName.get(t('dailyNote.settings.briefingHeading.name'))?.('Briefing');
			expect(headingWarnings[0]?.classList.contains('is-hidden')).toBe(true);
		} finally {
			sliderSpy.mockRestore();
			toggleSpy.mockRestore();
			textSpy.mockRestore();
			ddSpy.mockRestore();
		}
	});

	it('회고 저장 폴더 옆에 폴더 선택 버튼이 렌더링된다', () => {
		const { tab, container } = createMockTab(true);
		(tab as unknown as { app: unknown }).app = {
			vault: {
				configDir: '.obsidian',
				getAllLoadedFiles: vi.fn(() => []),
				getMarkdownFiles: vi.fn(() => []),
			},
		};
		const tooltips: string[] = [];
		const origAddButton = Setting.prototype.addButton;
		const btnSpy = vi.spyOn(Setting.prototype, 'addButton').mockImplementation(function (this: Setting, cb) {
			return origAddButton.call(this, (btn) => {
				const origSetTooltip = btn.setTooltip.bind(btn);
				btn.setTooltip = vi.fn((tip: string) => {
					tooltips.push(tip);
					return origSetTooltip(tip);
				});
				cb(btn);
			});
		});

		try {
			renderDailyNoteSettingsSection(tab, container);
			expect(tooltips).toContain(t('dailyNote.settings.rollupFolder.pickPlaceholder'));
			const pickButtons = Array.from(container.querySelectorAll('button')).filter(
				(b) => b.textContent?.trim() === t('dailyNote.templates.pickBtn'),
			);
			// 폴더 선택기 1개 + 커스텀 템플릿 선택기 3개 = 총 4개
			expect(pickButtons).toHaveLength(4);
		} finally {
			btnSpy.mockRestore();
		}
	});

	it('브리핑 참조 일수와 최근 수정 노트 상한은 슬라이더와 우측 숫자 입력칸이 양방향 동기화 및 범위 클램핑된다', async () => {
		const { tab, container } = createMockTab(true);
		const sliderByName = new Map<string, {
			sliderEl: HTMLInputElement;
			trigger: (v: number) => void;
		}>();
		const textByName = new Map<string, {
			inputEl: HTMLInputElement;
			trigger: (v: string) => void;
		}>();

		const origAddSlider = Setting.prototype.addSlider;
		const origAddText = Setting.prototype.addText;

		const sliderSpy = vi.spyOn(Setting.prototype, 'addSlider').mockImplementation(function (this: Setting, cb) {
			const settingName = this.nameEl.textContent?.trim() ?? '';
			return origAddSlider.call(this, (s) => {
				let fn: ((v: number) => void) | undefined;
				const origOnChange = s.onChange.bind(s);
				s.onChange = vi.fn((cbFn) => {
					fn = cbFn;
					return origOnChange(cbFn);
				});
				cb(s);
				sliderByName.set(settingName, {
					sliderEl: s.sliderEl,
					trigger: (v: number) => fn?.(v),
				});
			});
		});

		const textSpy = vi.spyOn(Setting.prototype, 'addText').mockImplementation(function (this: Setting, cb) {
			const settingName = this.nameEl.textContent?.trim() ?? '';
			return origAddText.call(this, (tx) => {
				let fn: ((v: string) => void) | undefined;
				const origOnChange = tx.onChange.bind(tx);
				tx.onChange = vi.fn((cbFn) => {
					fn = cbFn;
					return origOnChange(cbFn);
				});
				cb(tx);
				textByName.set(settingName, {
					inputEl: tx.inputEl,
					trigger: (v: string) => fn?.(v),
				});
			});
		});

		try {
			renderDailyNoteSettingsSection(tab, container);

			const lookbackName = t('dailyNote.settings.lookbackDays.name');
			const maxRecentName = t('dailyNote.settings.maxRecentNotes.name');
			const lookbackSlider = sliderByName.get(lookbackName);
			const lookbackInput = textByName.get(lookbackName);
			const maxRecentSlider = sliderByName.get(maxRecentName);
			const maxRecentInput = textByName.get(maxRecentName);

			expect(lookbackInput?.inputEl.type).toBe('number');
			expect(lookbackInput?.inputEl.classList.contains('lumina-slider-number')).toBe(true);
			expect(lookbackInput?.inputEl.min).toBe('1');
			expect(lookbackInput?.inputEl.max).toBe('14');
			expect(lookbackInput?.inputEl.step).toBe('1');
			expect(lookbackInput?.inputEl.value).toBe('3');

			expect(maxRecentInput?.inputEl.type).toBe('number');
			expect(maxRecentInput?.inputEl.min).toBe('1');
			expect(maxRecentInput?.inputEl.max).toBe('30');
			expect(maxRecentInput?.inputEl.value).toBe('10');

			// 1) 숫자 직접 입력 -> 슬라이더·저장값·아코디언 요약 동기화
			lookbackInput?.trigger('9');
			await Promise.resolve();
			expect(lookbackSlider?.sliderEl.value).toBe('9');
			expect(tab.plugin.settings.dailyNote?.briefingLookbackDays).toBe(9);
			expect(container.textContent).toContain('9d · /');

			// 2) 슬라이더 조작 -> 숫자 입력칸·저장값·아코디언 요약 동기화
			lookbackSlider?.trigger(5);
			await Promise.resolve();
			expect(lookbackInput?.inputEl.value).toBe('5');
			expect(tab.plugin.settings.dailyNote?.briefingLookbackDays).toBe(5);
			expect(container.textContent).toContain('5d · /');

			// 3) 범위 밖·소수 입력은 즉시 저장하지 않고 blur 시 안전하게 보정·동기화
			vi.mocked(tab.plugin.settingsManager.saveSettings).mockClear();
			lookbackInput?.trigger('99');
			lookbackInput?.trigger('6.7');
			expect(tab.plugin.settings.dailyNote?.briefingLookbackDays).toBe(5);
			expect(tab.plugin.settingsManager.saveSettings).not.toHaveBeenCalled();

			if (lookbackInput) {
				lookbackInput.inputEl.value = '99';
				lookbackInput.inputEl.dispatchEvent(new Event('blur'));
			}
			await Promise.resolve();
			expect(lookbackInput?.inputEl.value).toBe('14');
			expect(lookbackSlider?.sliderEl.value).toBe('14');
			expect(tab.plugin.settings.dailyNote?.briefingLookbackDays).toBe(14);
			expect(container.textContent).toContain('14d · /');

			// 4) 빈 값 blur 시 직전 유효값(14)으로 복원하고 추가 저장하지 않음
			vi.mocked(tab.plugin.settingsManager.saveSettings).mockClear();
			if (lookbackInput) {
				lookbackInput.inputEl.value = '';
				lookbackInput.inputEl.dispatchEvent(new Event('blur'));
			}
			await Promise.resolve();
			expect(lookbackInput?.inputEl.value).toBe('14');
			expect(tab.plugin.settingsManager.saveSettings).not.toHaveBeenCalled();

			// 5) 고급 설정의 최근 수정 노트 상한도 숫자 입력 + 범위 클램핑 동기화
			if (maxRecentInput) {
				maxRecentInput.inputEl.value = '0';
				maxRecentInput.inputEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
			}
			await Promise.resolve();
			expect(maxRecentInput?.inputEl.value).toBe('1');
			expect(maxRecentSlider?.sliderEl.value).toBe('1');
			expect(tab.plugin.settings.dailyNote?.maxRecentNotes).toBe(1);
		} finally {
			sliderSpy.mockRestore();
			textSpy.mockRestore();
		}
	});
});

/**
 * CaptureSettingsSection.test.ts
 *
 * CaptureSettingsSection의 기본 템플릿 드롭다운 이전 무료값 유지,
 * Pro 템플릿 잠금 안내, 커스텀 템플릿 경로 입력창 읽기전용 잠금을 검증합니다.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
	Setting,
	TFile,
	type App,
	type ButtonComponent,
	type DropdownComponent,
	type TextComponent,
	type ToggleComponent,
} from 'obsidian';
import type LuminaPlugin from '../../../../main';
import { t } from '../../../../shared/locales/helpers';
import * as clipboardUtils from '../../../../shared/utils/clipboardUtils';
import * as proUpgradeModal from '../../../../shared/utils/proUpgradeModal';
import {
	resetEntitlementState,
	setEntitlementState,
	setReleasedFeatures,
} from '../../../store/entitlementStore';
import { DEFAULT_SETTINGS } from '../../defaultSettings';
import type { LuminaSettingTab } from '../../settingTab';
import { renderCaptureSettingsSection } from './CaptureSettingsSection';

interface CapturedDropdown {
	name: string;
	selectEl: HTMLSelectElement;
	setValueMock: ReturnType<typeof vi.fn>;
	onChangeCb?: (value: string) => void | Promise<void>;
}

interface CapturedTextInput {
	name: string;
	inputEl: HTMLInputElement;
	setValueMock: ReturnType<typeof vi.fn>;
	onChangeCb?: (value: string) => void | Promise<void>;
}

interface CapturedButton {
	text: string;
	onClickCb?: () => void | Promise<void>;
}

function createMockTab(overrides?: {
	sourceCapture?: LuminaPlugin['settings']['sourceCapture'];
	vaultName?: string;
}) {
	const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as LuminaPlugin['settings'];
	if (overrides?.sourceCapture) {
		settings.sourceCapture = { ...overrides.sourceCapture };
	}

	const app = {
		vault: overrides?.vaultName ? { getName: () => overrides.vaultName } : {},
		workspace: {},
	} as unknown as App;

	const plugin = {
		app,
		settings,
		settingsManager: {
			saveSettings: vi.fn(async () => undefined),
		},
		updateRibbonIcon: vi.fn(),
	} as unknown as LuminaPlugin;

	const tab = {
		app,
		plugin,
		refreshDisplay: vi.fn(),
		sectionHeading: vi.fn((el: HTMLElement, text: string) => {
			el.createEl('h3', { text, cls: 'lumina-settings__section-heading' });
		}),
	} as unknown as LuminaSettingTab;

	return { app, plugin, tab };
}

function spySettingControls() {
	const dropdowns: CapturedDropdown[] = [];
	const textInputs: CapturedTextInput[] = [];
	const buttons: CapturedButton[] = [];

	vi.spyOn(Setting.prototype, 'addDropdown').mockImplementation(function (
		this: Setting,
		cb: (dd: DropdownComponent) => unknown,
	) {
		const selectEl = document.createElement('select');
		let onChangeCb: ((val: string) => void | Promise<void>) | undefined;
		const setValueMock = vi.fn((val: string) => {
			selectEl.value = val;
			return dd;
		});
		const dd = {
			selectEl,
			addOption: vi.fn((val: string, display: string) => {
				const opt = document.createElement('option');
				opt.value = val;
				opt.textContent = display;
				selectEl.appendChild(opt);
				return dd;
			}),
			addOptions: vi.fn(),
			setValue: setValueMock,
			onChange: vi.fn((fn: (val: string) => void | Promise<void>) => {
				onChangeCb = fn;
				return dd;
			}),
			setDisabled: vi.fn(() => dd),
		};
		this.controlEl.appendChild(selectEl);
		cb(dd as unknown as DropdownComponent);
		dropdowns.push({
			name: this.nameEl.textContent ?? '',
			selectEl,
			setValueMock,
			onChangeCb,
		});
		return this;
	});

	vi.spyOn(Setting.prototype, 'addToggle').mockImplementation(function (
		this: Setting,
		cb: (toggle: ToggleComponent) => unknown,
	) {
		const toggleEl = document.createElement('div');
		const toggle = {
			toggleEl,
			setValue: vi.fn().mockImplementation(() => toggle),
			onChange: vi.fn().mockImplementation(() => toggle),
			setTooltip: vi.fn().mockImplementation(() => toggle),
			setDisabled: vi.fn().mockImplementation(() => toggle),
		};
		this.controlEl.appendChild(toggleEl);
		cb(toggle as unknown as ToggleComponent);
		return this;
	});

	vi.spyOn(Setting.prototype, 'addText').mockImplementation(function (
		this: Setting,
		cb: (text: TextComponent) => unknown,
	) {
		const inputEl = document.createElement('input');
		inputEl.type = 'text';
		let onChangeCb: ((val: string) => void | Promise<void>) | undefined;
		const setValueMock = vi.fn((val: string) => {
			inputEl.value = val;
			return text;
		});
		const text = {
			inputEl,
			setValue: setValueMock,
			onChange: vi.fn((fn: (val: string) => void | Promise<void>) => {
				onChangeCb = fn;
				return text;
			}),
			setPlaceholder: vi.fn((ph: string) => {
				inputEl.placeholder = ph;
				return text;
			}),
			setDisabled: vi.fn().mockImplementation(() => text),
		};
		this.controlEl.appendChild(inputEl);
		cb(text as unknown as TextComponent);
		textInputs.push({
			name: this.nameEl.textContent ?? '',
			inputEl,
			setValueMock,
			onChangeCb,
		});
		return this;
	});

	vi.spyOn(Setting.prototype, 'addButton').mockImplementation(function (
		this: Setting,
		cb: (btn: ButtonComponent) => unknown,
	) {
		const buttonEl = document.createElement('button');
		const rec: CapturedButton = { text: '' };
		const btn = {
			buttonEl,
			setButtonText: vi.fn((label: string) => {
				rec.text = label;
				buttonEl.textContent = label;
				return btn;
			}),
			onClick: vi.fn((fn: () => void | Promise<void>) => {
				rec.onClickCb = fn;
				buttonEl.addEventListener('click', () => {
					void fn();
				});
				return btn;
			}),
			setCta: vi.fn(() => btn),
			setDisabled: vi.fn((disabled: boolean) => {
				buttonEl.disabled = disabled;
				return btn;
			}),
			setTooltip: vi.fn((tip: string) => {
				buttonEl.title = tip;
				return btn;
			}),
		};
		this.controlEl.appendChild(buttonEl);
		cb(btn as unknown as ButtonComponent);
		buttons.push(rec);
		return this;
	});

	return { dropdowns, textInputs, buttons };
}

describe('CaptureSettingsSection', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		resetEntitlementState();
		setReleasedFeatures(['source-capture']);
	});

	afterEach(() => {
		vi.restoreAllMocks();
		resetEntitlementState();
	});

	it('무료 사용자가 lecture 설정 상태에서 잠긴 Pro 템플릿을 선택하면 summary가 아닌 이전 유효값(lecture)으로 복원한다', async () => {
		const notifySpy = vi.spyOn(proUpgradeModal, 'notifyProFeatureLocked').mockImplementation(() => {});
		const { dropdowns } = spySettingControls();
		const { plugin, tab } = createMockTab({
			sourceCapture: {
				...DEFAULT_SETTINGS.sourceCapture,
				defaultTemplate: 'lecture',
			},
		});

		renderCaptureSettingsSection(tab, document.createElement('div'));

		const tplDropdown = dropdowns.find((d) =>
			d.name.includes(t('sourceCapture.settings.defaultTemplate.name')),
		)!;
		expect(tplDropdown).toBeDefined();
		expect(tplDropdown.selectEl.value).toBe('lecture');

		// 잠긴 Pro 템플릿('custom') 선택 시 'lecture' 유지
		await tplDropdown.onChangeCb?.('custom');
		expect(tplDropdown.setValueMock).toHaveBeenLastCalledWith('lecture');
		expect(tplDropdown.selectEl.value).toBe('lecture');
		expect(notifySpy).toHaveBeenCalledTimes(1);
		expect(plugin.settingsManager.saveSettings).not.toHaveBeenCalled();

		// 다른 무료 템플릿('clipping')으로 변경 후 다시 Pro 템플릿 선택 시 'clipping' 유지
		await tplDropdown.onChangeCb?.('clipping');
		expect(plugin.settings.sourceCapture?.defaultTemplate).toBe('clipping');
		expect(plugin.settingsManager.saveSettings).toHaveBeenCalledTimes(1);

		await tplDropdown.onChangeCb?.('paper');
		expect(tplDropdown.setValueMock).toHaveBeenLastCalledWith('clipping');
		expect(tplDropdown.selectEl.value).toBe('clipping');
		expect(notifySpy).toHaveBeenCalledTimes(2);
		expect(plugin.settingsManager.saveSettings).toHaveBeenCalledTimes(1);
	});

	it('무료 티어에서는 커스텀 템플릿 경로 입력창이 읽기전용(is-locked)이고 클릭 시 Pro 안내를 표시한다', () => {
		const notifySpy = vi.spyOn(proUpgradeModal, 'notifyProFeatureLocked').mockImplementation(() => {});
		const { textInputs } = spySettingControls();
		const { tab } = createMockTab();

		renderCaptureSettingsSection(tab, document.createElement('div'));

		const customTplInput = textInputs.find(
			(t) => t.inputEl.placeholder === 'Templates/SourceCapture/Lumina Source Template.md',
		);
		expect(customTplInput).toBeDefined();
		expect(customTplInput?.inputEl.readOnly).toBe(true);
		expect(customTplInput?.inputEl.classList.contains('is-locked')).toBe(true);

		customTplInput?.inputEl.click();
		expect(notifySpy).toHaveBeenCalledTimes(1);
	});

	it('Pro 티어에서는 커스텀 템플릿 경로 입력창이 활성화되고 Pro 템플릿 저장이 허용된다', async () => {
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['source-capture']),
		});
		const { dropdowns, textInputs } = spySettingControls();
		const { plugin, tab } = createMockTab();

		renderCaptureSettingsSection(tab, document.createElement('div'));

		const tplDropdown = dropdowns.find((d) =>
			d.name.includes(t('sourceCapture.settings.defaultTemplate.name')),
		)!;
		await tplDropdown.onChangeCb?.('custom');
		expect(plugin.settings.sourceCapture?.defaultTemplate).toBe('custom');

		const customTplInput = textInputs.find(
			(t) => t.inputEl.placeholder === 'Templates/SourceCapture/Lumina Source Template.md',
		);
		expect(customTplInput?.inputEl.readOnly).toBe(false);
		await customTplInput?.onChangeCb?.('  Templates/Custom.md  ');
		expect(plugin.settings.sourceCapture?.customTemplatePath).toBe('Templates/Custom.md');
	});

	it('외부 빠른 캡처(Obsidian URI) 북마클릿 및 URI 복사 버튼이 볼트명을 포함해 클립보드에 복사한다', async () => {
		const copySpy = vi.spyOn(clipboardUtils, 'copyToClipboard').mockResolvedValue(undefined);
		const { buttons } = spySettingControls();
		const { tab } = createMockTab({ vaultName: 'Work Vault' });

		renderCaptureSettingsSection(tab, document.createElement('div'));

		const bookmarkletBtn = buttons.find((b) => b.text === t('sourceCapture.quickConnect.copyBookmarkletBtn'));
		const uriBtn = buttons.find((b) => b.text === t('sourceCapture.quickConnect.copyUriBtn'));
		expect(bookmarkletBtn).toBeDefined();
		expect(uriBtn).toBeDefined();
		await bookmarkletBtn?.onClickCb?.();
		expect(copySpy).toHaveBeenNthCalledWith(
			1,
			expect.stringContaining('obsidian://lumina-capture?vault=Work%20Vault&url='),
			expect.any(String),
		);

		await uriBtn?.onClickCb?.();
		expect(copySpy).toHaveBeenNthCalledWith(
			2,
			'obsidian://lumina-capture?vault=Work%20Vault&url=',
			expect.any(String),
		);
	});

	it('변수 복사 칩과 별도 스타터 카드가 제거되고 커스텀 템플릿 경로/폴더 2단 레이아웃·인라인 스타터 버튼 및 Pro 잠금/저장을 검증한다', async () => {
		const notifySpy = vi.spyOn(proUpgradeModal, 'notifyProFeatureLocked').mockImplementation(() => {});
		const { dropdowns, textInputs, buttons } = spySettingControls();
		const { tab } = createMockTab();
		const rootEl = document.createElement('div');

		renderCaptureSettingsSection(tab, rootEl);

		// 설정 화면에서는 변수 복사 칩 및 별도 스타터 가이드 카드가 제거됨
		expect(rootEl.querySelectorAll('.lumina-capture-tpl-guide__chip')).toHaveLength(0);
		expect(rootEl.querySelector('.lumina-capture-tpl-guide')).toBeNull();
		// 커스텀 템플릿 경로/폴더 행에 전체폭 2단 레이아웃 클래스 적용
		expect(rootEl.querySelectorAll('.setting-item.lumina-setting-full-width-control')).toHaveLength(2);
		// 경로/폴더 선택 버튼 2개 및 인라인 스타터 버튼 1개 존재
		const pickButtons = buttons.filter((b) => b.text === t('dailyNote.templates.pickBtn'));
		expect(pickButtons).toHaveLength(2);
		const freeStarterBtn = rootEl.querySelector<HTMLButtonElement>('[data-template-action="create-starter"]');
		expect(freeStarterBtn).not.toBeNull();
		expect(freeStarterBtn?.textContent).toBe(t('sourceCapture.preview.createStarterShortBtn'));
		expect(freeStarterBtn?.title).toBe(t('sourceCapture.preview.createStarterBtn'));
		freeStarterBtn?.click();
		expect(notifySpy).toHaveBeenCalledTimes(1);

		// Free 티어에서 customTemplateFolder 잠금 및 customFrontmatterMode 복원 확인
		const folderInput = textInputs.find((i) => i.inputEl.placeholder === 'Templates/SourceCapture');
		expect(folderInput?.inputEl.readOnly).toBe(true);
		folderInput?.inputEl.click();
		expect(notifySpy).toHaveBeenCalledTimes(2);

		const fmDropdown = dropdowns.find((d) =>
			d.name.includes(t('sourceCapture.settings.customFrontmatterMode.name')),
		);
		expect(fmDropdown).toBeDefined();
		await fmDropdown?.onChangeCb?.('template-only');
		expect(fmDropdown?.setValueMock).toHaveBeenLastCalledWith('merge');

		// Pro 티어에서 저장 허용, 별도 카드 없음, 인라인 상태 확인
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['source-capture']),
		});
		const proControls = spySettingControls();
		const proRootEl = document.createElement('div');
		const proSetup = createMockTab({
			sourceCapture: {
				...DEFAULT_SETTINGS.sourceCapture,
				customTemplatePath: '../secret.md',
			},
		});
		renderCaptureSettingsSection(proSetup.tab, proRootEl);

		expect(proRootEl.querySelector('.lumina-capture-tpl-guide')).toBeNull();
		expect(proRootEl.querySelectorAll('.setting-item.lumina-setting-full-width-control')).toHaveLength(2);
		expect(proRootEl.querySelector('[data-template-action="create-starter"]')).not.toBeNull();

		const statusEl = proRootEl.querySelector('.lumina-daily-tpl-status');
		expect(statusEl?.classList.contains('is-warning')).toBe(true);
		expect(statusEl?.textContent).toBe(t('dailyNote.settings.customTemplateStatusInvalid'));

		const proFolderInput = proControls.textInputs.find((i) => i.inputEl.placeholder === 'Templates/SourceCapture');
		expect(proFolderInput?.inputEl.readOnly).toBe(false);
		await proFolderInput?.onChangeCb?.('  Templates/Capture  ');
		expect(proSetup.plugin.settings.sourceCapture?.customTemplateFolder).toBe('Templates/Capture');

		const proFmDropdown = proControls.dropdowns.find((d) =>
			d.name.includes(t('sourceCapture.settings.customFrontmatterMode.name')),
		);
		await proFmDropdown?.onChangeCb?.('template-only');
		expect(proSetup.plugin.settings.sourceCapture?.customFrontmatterMode).toBe('template-only');
	});

	it('defaultFolder 및 defaultTemplate 변경 시 refreshDisplay 없이 아코디언 헤더 요약을 갱신한다', async () => {
		const { dropdowns, textInputs } = spySettingControls();
		const { tab } = createMockTab({
			sourceCapture: {
				...DEFAULT_SETTINGS.sourceCapture,
				defaultFolder: 'Inbox',
				defaultTemplate: 'summary',
			},
		});
		const rootEl = document.createElement('div');

		renderCaptureSettingsSection(tab, rootEl);

		const summaryEl = rootEl.querySelector('.lumina-capture-accordion .lumina-accordion-card__summary');
		expect(summaryEl?.textContent).toBe(`${t('sourceCapture.templates.summary')} · Inbox`);

		const folderInput = textInputs.find((i) =>
			i.name.includes(t('sourceCapture.settings.defaultFolder.name')),
		);
		await folderInput?.onChangeCb?.('Clips/Web');
		expect(summaryEl?.textContent).toBe(`${t('sourceCapture.templates.summary')} · Clips/Web`);

		const tplDropdown = dropdowns.find((d) =>
			d.name.includes(t('sourceCapture.settings.defaultTemplate.name')),
		);
		await tplDropdown?.onChangeCb?.('clipping');
		expect(summaryEl?.textContent).toBe(`${t('sourceCapture.templates.clipping')} · Clips/Web`);
		expect(tab.refreshDisplay).not.toHaveBeenCalled();
	});

	it('Pro 티어에서 스타터 템플릿 생성 시 전용 하위 폴더에 생성하고 refreshDisplay 없이 입력창·폴더·상태를 직접 갱신한다', async () => {
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['source-capture']),
		});
		const { textInputs } = spySettingControls();
		const { tab, plugin, app } = createMockTab();
		const createdFiles = new Map<string, TFile>();
		const createMock = vi.fn(async (p: string) => {
			const f = new TFile();
			f.path = p;
			f.extension = 'md';
			createdFiles.set(p, f);
			return f;
		});
		(app.vault as unknown as Record<string, unknown>).getAbstractFileByPath = vi.fn(
			(p: string) => createdFiles.get(p) ?? null,
		);
		(app.vault as unknown as Record<string, unknown>).createFolder = vi.fn().mockResolvedValue(undefined);
		(app.vault as unknown as Record<string, unknown>).create = createMock;

		const rootEl = document.createElement('div');
		renderCaptureSettingsSection(tab, rootEl);

		const starterBtn = rootEl.querySelector<HTMLButtonElement>('[data-template-action="create-starter"]');
		expect(starterBtn).not.toBeNull();
		starterBtn?.click();

		await vi.waitFor(() => {
			expect(plugin.settings.sourceCapture?.customTemplatePath).toBe(
				'Templates/SourceCapture/Lumina Source Template.md',
			);
		});

		const tplInput = textInputs.find(
			(i) => i.inputEl.placeholder === 'Templates/SourceCapture/Lumina Source Template.md',
		);
		const folderInput = textInputs.find((i) => i.inputEl.placeholder === 'Templates/SourceCapture');
		const statusEl = rootEl.querySelector('.lumina-daily-tpl-status');

		expect(createMock).toHaveBeenCalledWith(
			'Templates/SourceCapture/Lumina Source Template.md',
			expect.any(String),
		);
		expect(plugin.settings.sourceCapture).toMatchObject({
			customTemplatePath: 'Templates/SourceCapture/Lumina Source Template.md',
			customTemplateFolder: 'Templates/SourceCapture',
		});
		expect(tplInput?.inputEl.value).toBe('Templates/SourceCapture/Lumina Source Template.md');
		expect(folderInput?.inputEl.value).toBe('Templates/SourceCapture');
		expect(statusEl?.classList.contains('is-valid')).toBe(true);
		expect(statusEl?.textContent).toBe(t('dailyNote.settings.customTemplateStatusValid'));
		expect(tab.refreshDisplay).not.toHaveBeenCalled();
	});

	it('기본 영역은 3개(저장 폴더 -> 템플릿 -> LLM)로 정렬되고 헤딩·자동 위키링크는 고급 설정에 배치되며 LLM 라벨을 통일한다', () => {
		const { dropdowns } = spySettingControls();
		const { tab, plugin } = createMockTab();
		plugin.settings.connections.providers = [
			{
				id: 'prov-openai',
				type: 'openai',
				credential: 'sk-test',
				availableModels: ['gpt-4o-mini'],
				isVerified: true,
			},
		];
		const rootEl = document.createElement('div');
		renderCaptureSettingsSection(tab, rootEl);

		const directNames = Array.from(
			rootEl.querySelectorAll('.lumina-capture-accordion .lumina-accordion-card__body > .setting-item .setting-item-name'),
		).map((el) => el.textContent?.trim() ?? '');
		expect(directNames).toEqual([
			t('sourceCapture.settings.defaultFolder.name'),
			`${t('sourceCapture.settings.defaultTemplate.name')}PRO`,
			t('sourceCapture.settings.llmModel.name'),
		]);

		const advDetails = rootEl.querySelector('[data-accordion-id="workflow-capture-advanced"]');
		expect(advDetails).not.toBeNull();
		expect(advDetails?.textContent).toContain(t('sourceCapture.settings.dailyNoteHeading.name'));
		expect(advDetails?.textContent).toContain(t('sourceCapture.settings.autoWikiLink.name'));
		expect(advDetails?.getAttribute('data-search-keywords')).toContain('daily heading');
		expect(advDetails?.getAttribute('data-search-keywords')).toContain('wikilink');

		const llmDd = dropdowns.find((d) =>
			d.name.includes(t('sourceCapture.settings.llmModel.name')),
		);
		const modelOpt = Array.from(llmDd?.selectEl.options ?? []).find(
			(o) => o.value === 'prov-openai::gpt-4o-mini',
		);
		expect(modelOpt?.textContent).toBe('OpenAI (GPT) · gpt-4o-mini');
	});

	it('아코디언 요약에 자동 해석된 모델명과 전용 모델 변경 결과가 즉시 반영된다', async () => {
		const { dropdowns } = spySettingControls();
		const { tab, plugin } = createMockTab();
		plugin.settings.connections.providers = [
			{
				id: 'prov-openai',
				type: 'openai',
				credential: 'sk-test',
				availableModels: ['gpt-4o-mini', 'gpt-4.1'],
				isVerified: true,
			},
		];
		const rootEl = document.createElement('div');
		renderCaptureSettingsSection(tab, rootEl);

		const summaryEl = rootEl.querySelector('.lumina-capture-accordion .lumina-accordion-card__summary');
		expect(summaryEl?.textContent).toBe(`${t('sourceCapture.templates.summary')} · / · gpt-4o-mini`);

		const llmDd = dropdowns.find((d) =>
			d.name.includes(t('sourceCapture.settings.llmModel.name')),
		);
		await llmDd?.onChangeCb?.('prov-openai::gpt-4.1');
		expect(summaryEl?.textContent).toBe(`${t('sourceCapture.templates.summary')} · / · gpt-4.1`);

		await llmDd?.onChangeCb?.('');
		expect(summaryEl?.textContent).toBe(`${t('sourceCapture.templates.summary')} · / · gpt-4o-mini`);
	});
});

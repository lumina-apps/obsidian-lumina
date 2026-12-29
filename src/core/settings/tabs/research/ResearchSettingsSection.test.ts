/**
 * ResearchSettingsSection.test.ts
 *
 * 딥리서치 설정 섹션의 권한 게이트, Free 티어 깊이/템플릿 잠금 롤백,
 * Pro 티어 설정 저장 및 리본 아이콘 토글 동작을 검증합니다.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
	Setting,
	TFile,
	type App,
	type DropdownComponent,
	type TextComponent,
	type ToggleComponent,
} from 'obsidian';
import type LuminaPlugin from '../../../../main';
import { t } from '../../../../shared/locales/helpers';
import * as proUpgradeModal from '../../../../shared/utils/proUpgradeModal';
import {
	FREE_ENTITLEMENT,
	resetEntitlementState,
	setEntitlementState,
	setReleasedFeatures,
} from '../../../store/entitlementStore';
import { DEFAULT_SETTINGS } from '../../defaultSettings';
import type { LuminaSettingTab } from '../../settingTab';
import { renderResearchSettingsSection } from './ResearchSettingsSection';

interface CapturedDropdown {
	name: string;
	selectEl: HTMLSelectElement;
	setValueMock: ReturnType<typeof vi.fn>;
	onChangeCb?: (value: string) => void | Promise<void>;
}

interface CapturedTextInput {
	name: string;
	inputEl: HTMLInputElement;
	onChangeCb?: (value: string) => void | Promise<void>;
}

interface CapturedToggle {
	name: string;
	onChangeCb?: (value: boolean) => void | Promise<void>;
}

function createMockTab(overrides?: {
	deepResearch?: LuminaPlugin['settings']['deepResearch'];
}) {
	const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as LuminaPlugin['settings'];
	settings.connections.providers = [
		{
			id: 'prov-a',
			type: 'openai',
			credential: 'sk-test',
			availableModels: ['gpt-4o-mini'],
			isVerified: true,
		},
	];
	if (overrides?.deepResearch) {
		settings.deepResearch = { ...overrides.deepResearch };
	}

	const app = {
		vault: {},
		workspace: {},
	} as unknown as App;

	const plugin = {
		app,
		settings,
		saveSettings: vi.fn(async () => undefined),
		updateRibbonIcon: vi.fn(),
	} as unknown as LuminaPlugin;

	const tab = {
		app,
		plugin,
		refreshDisplay: vi.fn(),
	} as unknown as LuminaSettingTab;

	return { app, plugin, tab };
}

function spySettingControls() {
	const dropdowns: CapturedDropdown[] = [];
	const textInputs: CapturedTextInput[] = [];
	const toggles: CapturedToggle[] = [];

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
			setValue: setValueMock,
			onChange: vi.fn((fn: (val: string) => void | Promise<void>) => {
				onChangeCb = fn;
				return dd;
			}),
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

	vi.spyOn(Setting.prototype, 'addText').mockImplementation(function (
		this: Setting,
		cb: (txt: TextComponent) => unknown,
	) {
		const inputEl = document.createElement('input');
		let onChangeCb: ((val: string) => void | Promise<void>) | undefined;
		const txt = {
			inputEl,
			setPlaceholder: vi.fn((ph: string) => {
				inputEl.placeholder = ph;
				return txt;
			}),
			setValue: vi.fn((val: string) => {
				inputEl.value = val;
				return txt;
			}),
			onChange: vi.fn((fn: (val: string) => void | Promise<void>) => {
				onChangeCb = fn;
				return txt;
			}),
		};
		this.controlEl.appendChild(inputEl);
		cb(txt as unknown as TextComponent);
		textInputs.push({
			name: this.nameEl.textContent ?? '',
			inputEl,
			onChangeCb,
		});
		return this;
	});

	vi.spyOn(Setting.prototype, 'addToggle').mockImplementation(function (
		this: Setting,
		cb: (toggle: ToggleComponent) => unknown,
	) {
		let onChangeCb: ((val: boolean) => void | Promise<void>) | undefined;
		const toggle = {
			setValue: vi.fn(() => toggle),
			onChange: vi.fn((fn: (val: boolean) => void | Promise<void>) => {
				onChangeCb = fn;
				return toggle;
			}),
		};
		cb(toggle as unknown as ToggleComponent);
		toggles.push({
			name: this.nameEl.textContent ?? '',
			onChangeCb,
		});
		return this;
	});

	return { dropdowns, textInputs, toggles };
}

describe('ResearchSettingsSection', () => {
	beforeEach(() => {
		vi.restoreAllMocks();
		resetEntitlementState();
		setReleasedFeatures(['deep-research']);
	});

	afterEach(() => {
		resetEntitlementState();
	});

	it('deep-research 권한이 비활성화된 경우 섹션을 렌더링하지 않는다', () => {
		setReleasedFeatures([]);
		const { tab } = createMockTab();
		const el = document.createElement('div');
		renderResearchSettingsSection(tab, el);
		expect(el.children).toHaveLength(0);
	});

	it('Free 티어에서는 Pro 깊이/템플릿 선택 시 잠금 알림을 띄우고 기본값으로 롤백한다', async () => {
		setEntitlementState({
			...FREE_ENTITLEMENT,
			tier: 'free',
			status: 'inactive',
			enabledFeatures: new Set(),
			releasedFeatures: new Set(['deep-research']),
		});
		const notifySpy = vi.spyOn(proUpgradeModal, 'notifyProFeatureLocked').mockImplementation(() => undefined);
		const { dropdowns } = spySettingControls();
		const { tab, plugin, app } = createMockTab({
			deepResearch: { defaultDepth: 'deep', defaultTemplate: 'comparison' },
		});
		const el = document.createElement('div');
		renderResearchSettingsSection(tab, el);

		const depthDd = dropdowns.find((d) => d.name === t('deepResearch.settings.defaultDepth.name'));
		const tplDd = dropdowns.find((d) => d.name === t('deepResearch.settings.defaultTemplate.name'));
		expect(depthDd?.selectEl.value).toBe('quick');
		expect(tplDd?.selectEl.value).toBe('briefing');
		// 아코디언 헤더 요약도 저장된 deep 대신 보정된 quick 다국어 라벨을 표시해야 함
		const summaryEl = el.querySelector('.lumina-research-accordion .lumina-accordion-card__summary');
		expect(summaryEl?.textContent).toContain(t('deepResearch.scope.vault'));
		expect(summaryEl?.textContent).toContain(t('deepResearch.depth.quick'));
		expect(summaryEl?.textContent).not.toContain(t('deepResearch.depth.deep'));

		await depthDd?.onChangeCb?.('standard');
		expect(notifySpy).toHaveBeenCalledWith(app, 'deep-research', t('deepResearch.pro.depthLocked'));
		expect(depthDd?.selectEl.value).toBe('quick');

		await tplDd?.onChangeCb?.('decision-memo');
		expect(notifySpy).toHaveBeenCalledWith(app, 'deep-research', t('deepResearch.pro.templateLocked'));
		expect(tplDd?.selectEl.value).toBe('briefing');
		expect(plugin.saveSettings).not.toHaveBeenCalled();
	});

	it('Pro 티어에서는 폴더·범위·깊이·템플릿·전용 모델 저장을 반영하며 리본 토글은 렌더링하지 않는다', async () => {
		setEntitlementState({
			...FREE_ENTITLEMENT,
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['deep-research']),
			releasedFeatures: new Set(['deep-research']),
		});
		const { dropdowns, textInputs, toggles } = spySettingControls();
		const { tab, plugin } = createMockTab();
		const el = document.createElement('div');
		renderResearchSettingsSection(tab, el);

		const folderInput = textInputs.find((i) => i.name === t('deepResearch.settings.defaultFolder.name'));
		const scopeDd = dropdowns.find((d) => d.name === t('deepResearch.settings.defaultScope.name'));
		const depthDd = dropdowns.find((d) => d.name === t('deepResearch.settings.defaultDepth.name'));
		const tplDd = dropdowns.find((d) => d.name === t('deepResearch.settings.defaultTemplate.name'));
		const modelDd = dropdowns.find((d) => d.name === t('deepResearch.settings.llmModel.name'));

		const directNames = Array.from(
			el.querySelectorAll('.lumina-research-accordion .lumina-accordion-card__body > .setting-item .setting-item-name'),
		).map((node) => node.textContent?.trim() ?? '');
		expect(directNames).toEqual([
			t('deepResearch.settings.defaultFolder.name'),
			t('deepResearch.settings.defaultTemplate.name'),
			t('deepResearch.settings.defaultScope.name'),
			t('deepResearch.settings.defaultDepth.name'),
			t('deepResearch.settings.llmModel.name'),
		]);

		expect(toggles).toHaveLength(0);

		await folderInput?.onChangeCb?.('  Research/Out  ');
		await scopeDd?.onChangeCb?.('vault-web');
		await depthDd?.onChangeCb?.('deep');
		await tplDd?.onChangeCb?.('literature-review');
		await modelDd?.onChangeCb?.('prov-a::gpt-4o-mini');
		await modelDd?.onChangeCb?.('');

		expect(plugin.settings.deepResearch).toMatchObject({
			defaultFolder: 'Research/Out',
			defaultScope: 'vault-web',
			defaultDepth: 'deep',
			defaultTemplate: 'literature-review',
			llmProviderId: '',
			llmModelId: '',
		});
		expect(plugin.updateRibbonIcon).not.toHaveBeenCalled();
		expect(plugin.saveSettings).toHaveBeenCalledTimes(6);
	});

	it('Pro 티어에서 샘플 템플릿 생성 시 전용 하위 폴더에 생성하고 refreshDisplay 없이 입력창·폴더·상태를 직접 갱신한다', async () => {
		setEntitlementState({
			...FREE_ENTITLEMENT,
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['deep-research']),
			releasedFeatures: new Set(['deep-research']),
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

		const el = document.createElement('div');
		renderResearchSettingsSection(tab, el);

		// 별도 가이드 카드는 제거되고 전체폭 2단 레이아웃 + 병합 설명이 적용됨
		expect(el.querySelector('.lumina-research-tpl-guide')).toBeNull();
		expect(el.querySelectorAll('.setting-item.lumina-setting-full-width-control')).toHaveLength(2);
		expect(el.textContent).toContain(t('deepResearch.settings.customTemplateGuide'));

		const starterBtn = el.querySelector<HTMLButtonElement>('[data-template-action="create-starter"]');
		expect(starterBtn).not.toBeNull();
		expect(starterBtn?.textContent).toBe(t('deepResearch.templates.createStarterShortBtn'));
		starterBtn?.click();

		await vi.waitFor(() => {
			expect(plugin.settings.deepResearch?.customTemplatePath).toBe(
				'Templates/DeepResearch/Lumina Research Template.md',
			);
		});

		const tplPathInput = textInputs.find(
			(i) => i.name === t('deepResearch.settings.customTemplatePath.name'),
		);
		const tplFolderInput = textInputs.find(
			(i) => i.name === t('deepResearch.settings.customTemplateFolder.name'),
		);
		const statusEl = el.querySelector('.lumina-daily-tpl-status');

		expect(createMock).toHaveBeenCalledWith(
			'Templates/DeepResearch/Lumina Research Template.md',
			expect.any(String),
		);
		expect(plugin.settings.deepResearch).toMatchObject({
			customTemplatePath: 'Templates/DeepResearch/Lumina Research Template.md',
			customTemplateFolder: 'Templates/DeepResearch',
		});
		expect(tplPathInput?.inputEl.value).toBe('Templates/DeepResearch/Lumina Research Template.md');
		expect(tplFolderInput?.inputEl.value).toBe('Templates/DeepResearch');
		expect(statusEl?.classList.contains('is-valid')).toBe(true);
		expect(statusEl?.textContent).toBe(t('dailyNote.settings.customTemplateStatusValid'));
		expect(tab.refreshDisplay).not.toHaveBeenCalled();
	});

	it('Free 티어에서는 커스텀 템플릿 경로/폴더 입력이 잠기고 스타터 버튼 클릭 시 Pro 잠금 알림이 표시된다', async () => {
		setEntitlementState({
			...FREE_ENTITLEMENT,
			tier: 'free',
			status: 'inactive',
			enabledFeatures: new Set(),
			releasedFeatures: new Set(['deep-research']),
		});
		const notifySpy = vi.spyOn(proUpgradeModal, 'notifyProFeatureLocked').mockImplementation(() => undefined);
		const { textInputs } = spySettingControls();
		const { tab, plugin, app } = createMockTab({
			deepResearch: {
				customTemplatePath: 'Templates/Secret.md',
				customTemplateFolder: 'Templates/Secret',
			},
		});
		const el = document.createElement('div');
		renderResearchSettingsSection(tab, el);

		const tplPathInput = textInputs.find(
			(i) => i.name === t('deepResearch.settings.customTemplatePath.name'),
		);
		const tplFolderInput = textInputs.find(
			(i) => i.name === t('deepResearch.settings.customTemplateFolder.name'),
		);
		expect(tplPathInput?.inputEl.readOnly).toBe(true);
		expect(tplPathInput?.inputEl.classList.contains('is-locked')).toBe(true);
		expect(tplFolderInput?.inputEl.readOnly).toBe(true);
		expect(tplFolderInput?.inputEl.classList.contains('is-locked')).toBe(true);

		const pathBlur = vi.spyOn(tplPathInput!.inputEl, 'blur');
		const folderBlur = vi.spyOn(tplFolderInput!.inputEl, 'blur');
		tplPathInput?.inputEl.dispatchEvent(new Event('focus'));
		tplFolderInput?.inputEl.dispatchEvent(new Event('focus'));
		expect(pathBlur).toHaveBeenCalledTimes(1);
		expect(folderBlur).toHaveBeenCalledTimes(1);

		tplPathInput?.inputEl.click();
		tplFolderInput?.inputEl.click();
		await tplPathInput?.onChangeCb?.('Attempt.md');
		await tplFolderInput?.onChangeCb?.('AttemptDir');

		const starterBtn = Array.from(el.querySelectorAll('button')).find(
			(btn) => btn.textContent === t('deepResearch.templates.createStarterShortBtn'),
		);
		expect(starterBtn).toBeDefined();
		starterBtn?.click();

		expect(notifySpy).toHaveBeenCalledTimes(5);
		expect(notifySpy).toHaveBeenCalledWith(
			app,
			'deep-research',
			t('deepResearch.pro.templateLocked'),
		);
		expect(plugin.saveSettings).not.toHaveBeenCalled();
	});

	it('Pro 티어에서 커스텀 템플릿 경로/폴더를 저장하고 기존 폴더가 있을 때 스타터 생성이 폴더를 덮어쓰지 않는다', async () => {
		setEntitlementState({
			...FREE_ENTITLEMENT,
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['deep-research']),
			releasedFeatures: new Set(['deep-research']),
		});
		const { textInputs } = spySettingControls();
		const { tab, plugin, app } = createMockTab({
			deepResearch: {
				customTemplateFolder: 'MyTemplates',
			},
		});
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

		const el = document.createElement('div');
		renderResearchSettingsSection(tab, el);

		const tplPathInput = textInputs.find(
			(i) => i.name === t('deepResearch.settings.customTemplatePath.name'),
		);
		const tplFolderInput = textInputs.find(
			(i) => i.name === t('deepResearch.settings.customTemplateFolder.name'),
		);
		await tplPathInput?.onChangeCb?.('  MyTemplates/Custom.md  ');
		await tplFolderInput?.onChangeCb?.('  MyTemplates  ');
		expect(plugin.settings.deepResearch).toMatchObject({
			customTemplatePath: 'MyTemplates/Custom.md',
			customTemplateFolder: 'MyTemplates',
		});

		const starterBtn = Array.from(el.querySelectorAll('button')).find(
			(btn) => btn.textContent === t('deepResearch.templates.createStarterShortBtn'),
		);
		starterBtn?.click();
		await vi.waitFor(() => {
			expect(plugin.settings.deepResearch?.customTemplatePath).toBe(
				'MyTemplates/Lumina Research Template.md',
			);
		});
		expect(plugin.settings.deepResearch?.customTemplateFolder).toBe('MyTemplates');
		expect(tplPathInput?.inputEl.value).toBe('MyTemplates/Lumina Research Template.md');
		expect(tab.refreshDisplay).not.toHaveBeenCalled();

		// 커스텀 템플릿 경로/폴더 선택 버튼 2개 및 인라인 상태 표시 요소 존재 확인
		const pickBtns = Array.from(el.querySelectorAll('button')).filter(
			(btn) => btn.textContent?.trim() === t('dailyNote.templates.pickBtn'),
		);
		expect(pickBtns).toHaveLength(2);
		const statusEl = el.querySelector('.lumina-daily-tpl-status');
		expect(statusEl).not.toBeNull();
		expect(statusEl?.classList.contains('is-valid')).toBe(true);
	});

	it('아코디언 요약에 자동 해석된 모델명과 전용 모델 변경 결과가 즉시 반영된다', async () => {
		const { dropdowns } = spySettingControls();
		const { tab, plugin } = createMockTab();
		plugin.settings.connections.providers = [
			{
				id: 'prov-openai',
				type: 'openai',
				credential: 'sk-test',
				availableModels: ['gpt-4o-mini', 'gpt-5-mini'],
				isVerified: true,
			},
		];
		const el = document.createElement('div');
		renderResearchSettingsSection(tab, el);

		const summaryEl = el.querySelector('.lumina-research-accordion .lumina-accordion-card__summary');
		expect(summaryEl?.textContent).toContain('gpt-4o-mini');

		const llmDd = dropdowns.find((d) => d.name === t('deepResearch.settings.llmModel.name'));
		await llmDd?.onChangeCb?.('prov-openai::gpt-5-mini');
		expect(summaryEl?.textContent).toContain('gpt-5-mini');

		await llmDd?.onChangeCb?.('');
		expect(summaryEl?.textContent).toContain('gpt-4o-mini');
	});
});

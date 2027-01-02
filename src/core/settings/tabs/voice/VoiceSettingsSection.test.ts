/**
 * VoiceSettingsSection.test.ts
 *
 * VoiceSettingsSection의 권한 게이트(은닉/Freemium/Pro), Pro 잠금 인터랙션,
 * STT 프로바이더 분기 및 WebGPU 비동기 상태 표시를 검증합니다.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
	Platform,
	Setting,
	TFile,
	type App,
	type DropdownComponent,
	type TextAreaComponent,
	type TextComponent,
	type ToggleComponent,
} from 'obsidian';
import type LuminaPlugin from '../../../../main';
import { t } from '../../../../shared/locales/helpers';
import * as proUpgradeModal from '../../../../shared/utils/proUpgradeModal';
import * as webgpuUtils from '../../../../shared/utils/webgpuUtils';
import {
	markWebGpuTripped,
	resetWebGpuGuard,
	WEBGPU_GUARD_EPOCH,
} from '../../../inference/webgpuGuard';
import {
	resetEntitlementState,
	setEntitlementState,
	setReleasedFeatures,
} from '../../../store/entitlementStore';
import { DEFAULT_SETTINGS } from '../../defaultSettings';
import type { LuminaSettingTab } from '../../settingTab';
import { renderVoiceSettingsSection } from './VoiceSettingsSection';

interface CapturedDropdown {
	name: string;
	selectEl: HTMLSelectElement;
	setValueMock: ReturnType<typeof vi.fn>;
	setDisabledMock: ReturnType<typeof vi.fn>;
	onChangeCb?: (value: string) => void | Promise<void>;
}

interface CapturedToggle {
	name: string;
	setValueMock: ReturnType<typeof vi.fn>;
	onChangeCb?: (value: boolean) => void | Promise<void>;
}

interface CapturedTextArea {
	name: string;
	inputEl: HTMLTextAreaElement;
	setValueMock: ReturnType<typeof vi.fn>;
	onChangeCb?: (value: string) => void | Promise<void>;
}

interface CapturedTextInput {
	name: string;
	inputEl: HTMLInputElement;
	setValueMock: ReturnType<typeof vi.fn>;
	onChangeCb?: (value: string) => void | Promise<void>;
}

function createMockTab(overrides?: {
	providers?: LuminaPlugin['settings']['connections']['providers'];
	voiceNote?: LuminaPlugin['settings']['voiceNote'];
}) {
	const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as LuminaPlugin['settings'];
	if (overrides?.providers) {
		settings.connections.providers = overrides.providers;
	}
	if (overrides?.voiceNote) {
		settings.voiceNote = { ...overrides.voiceNote };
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
		sectionHeading: vi.fn((el: HTMLElement, text: string) => {
			el.createEl('h3', { text, cls: 'lumina-settings__section-heading' });
		}),
		infoBox: vi.fn((el: HTMLElement, text: string, type: 'info' | 'warning' = 'info') => {
			el.createDiv({ text, cls: `lumina-settings__info-box--${type}` });
		}),
	} as unknown as LuminaSettingTab;

	return { app, plugin, tab };
}

/**
 * Setting 프로토타입의 addDropdown/addToggle/addTextArea를 스파이해
 * onChange 콜백과 setValue 호출을 직접 검증할 수 있도록 캡처합니다.
 */
function spySettingControls() {
	const dropdowns: CapturedDropdown[] = [];
	const toggles: CapturedToggle[] = [];
	const textAreas: CapturedTextArea[] = [];
	const textInputs: CapturedTextInput[] = [];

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
		const setDisabledMock = vi.fn((disabled: boolean) => {
			selectEl.disabled = disabled;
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
			setDisabled: setDisabledMock,
		};
		this.controlEl.appendChild(selectEl);
		cb(dd as unknown as DropdownComponent);
		dropdowns.push({
			name: this.nameEl.textContent ?? '',
			selectEl,
			setValueMock,
			setDisabledMock,
			onChangeCb,
		});
		return this;
	});

	vi.spyOn(Setting.prototype, 'addToggle').mockImplementation(function (
		this: Setting,
		cb: (toggle: ToggleComponent) => unknown,
	) {
		const toggleEl = document.createElement('div');
		let currentValue = false;
		let onChangeCb: ((val: boolean) => void | Promise<void>) | undefined;
		const setValueMock = vi.fn((val: boolean) => {
			const changed = val !== currentValue;
			currentValue = val;
			if (changed && onChangeCb) {
				void onChangeCb(val);
			}
			return toggle;
		});
		const toggle = {
			toggleEl,
			setValue: setValueMock,
			onChange: vi.fn((fn: (val: boolean) => void | Promise<void>) => {
				onChangeCb = fn;
				return toggle;
			}),
			setTooltip: vi.fn().mockImplementation(() => toggle),
			setDisabled: vi.fn().mockImplementation(() => toggle),
		};
		this.controlEl.appendChild(toggleEl);
		cb(toggle as unknown as ToggleComponent);
		toggles.push({
			name: this.nameEl.textContent ?? '',
			setValueMock,
			onChangeCb: (val: boolean) => {
				currentValue = val;
				return onChangeCb?.(val);
			},
		});
		return this;
	});

	vi.spyOn(Setting.prototype, 'addTextArea').mockImplementation(function (
		this: Setting,
		cb: (text: TextAreaComponent) => unknown,
	) {
		const inputEl = document.createElement('textarea');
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
		cb(text as unknown as TextAreaComponent);
		textAreas.push({
			name: this.nameEl.textContent ?? '',
			inputEl,
			setValueMock,
			onChangeCb,
		});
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

	return { dropdowns, toggles, textAreas, textInputs };
}

describe('VoiceSettingsSection', () => {
	const origIsMobile = Platform.isMobile;
	let container: HTMLDivElement;

	beforeEach(() => {
		resetEntitlementState();
		(Platform as { isMobile: boolean }).isMobile = false;
		container = document.createElement('div');
		document.body.appendChild(container);
		vi.spyOn(webgpuUtils, 'probeWebGpuCapability').mockResolvedValue({
			available: false,
			fp16Supported: false,
			reason: 'unavailable-in-test',
		});
	});

	afterEach(() => {
		(Platform as { isMobile: boolean }).isMobile = origIsMobile;
		container.remove();
		resetEntitlementState();
		vi.restoreAllMocks();
	});

	it('voice-note 접근 권한이 비활성이면 DOM을 전혀 생성하지 않고 즉시 반환한다', () => {
		setReleasedFeatures([]);
		const { tab } = createMockTab();

		renderVoiceSettingsSection(tab, container);

		expect(container.childElementCount).toBe(0);
	});

	it('Freemium 상태에서는 4개 Pro 잠금 배지를 표시하고 clean·LLM 모델 저장은 허용하며 meeting·custom·자동 위키링크·용어집은 차단한다', async () => {
		setReleasedFeatures(['voice-note']);
		const notifySpy = vi
			.spyOn(proUpgradeModal, 'notifyProFeatureLocked')
			.mockImplementation(() => {});
		const { dropdowns, toggles, textAreas, textInputs } = spySettingControls();
		const { app, plugin, tab } = createMockTab({
			providers: [
				{
					id: 'prov-openai',
					type: 'openai',
					credential: 'sk-test',
					availableModels: ['gpt-4o-mini'],
					isVerified: true,
				},
			],
		});

		renderVoiceSettingsSection(tab, container);

		// defaultTemplate(meeting/custom 안내), customTemplatePath, autoWikiLink, customVocabulary 4곳에 PRO 배지 노출 (llmModel은 개방)
		expect(container.querySelectorAll('.lumina-pro-badge-inline')).toHaveLength(4);

		// 1) defaultTemplate: clean·verbatim은 저장 허용, meeting/custom 선택 시 직전 유효값으로 원복 + notifyProFeatureLocked
		const templateDd = dropdowns.find((d) =>
			d.name.includes(t('voiceNote.settings.defaultTemplate.name')),
		);
		expect(templateDd).toBeDefined();
		expect(templateDd?.selectEl.value).toBe('clean');

		await templateDd?.onChangeCb?.('verbatim');
		expect(plugin.settings.voiceNote?.defaultTemplate).toBe('verbatim');

		await templateDd?.onChangeCb?.('meeting');
		expect(templateDd?.setValueMock).toHaveBeenLastCalledWith('verbatim');
		expect(notifySpy).toHaveBeenCalledWith(app, 'voice-note', t('voiceNote.proTemplateNotice'));

		notifySpy.mockClear();
		await templateDd?.onChangeCb?.('custom');
		expect(templateDd?.setValueMock).toHaveBeenLastCalledWith('verbatim');
		expect(notifySpy).toHaveBeenCalledWith(app, 'voice-note', t('voiceNote.proTemplateNotice'));

		await templateDd?.onChangeCb?.('clean');
		expect(plugin.settings.voiceNote?.defaultTemplate).toBe('clean');

		// 1-1) customTemplatePath: readonly + is-locked + focus 시 blur() + click/onChange 시 안내 호출
		const customTplInput = textInputs.find((ti) =>
			ti.name.includes(t('voiceNote.settings.customTemplatePath.name')),
		);
		expect(customTplInput).toBeDefined();
		expect(customTplInput?.inputEl.readOnly).toBe(true);
		expect(customTplInput?.inputEl.classList.contains('is-locked')).toBe(true);

		const tplBlurSpy = vi.spyOn(customTplInput!.inputEl, 'blur');
		customTplInput?.inputEl.dispatchEvent(new FocusEvent('focus'));
		expect(tplBlurSpy).toHaveBeenCalledTimes(1);

		notifySpy.mockClear();
		customTplInput?.inputEl.dispatchEvent(new MouseEvent('click', { bubbles: true }));
		expect(notifySpy).toHaveBeenCalledWith(app, 'voice-note', t('voiceNote.proTemplateNotice'));

		notifySpy.mockClear();
		await customTplInput?.onChangeCb?.('Templates/MyVoice.md');
		expect(customTplInput?.setValueMock).toHaveBeenLastCalledWith('');
		expect(notifySpy).toHaveBeenCalledWith(app, 'voice-note', t('voiceNote.proTemplateNotice'));

		// 2) llmModel: BYOK 비용 통제를 위해 무료 티어에서도 선택·초기화 허용
		notifySpy.mockClear();
		const llmDd = dropdowns.find((d) => d.name.includes(t('voiceNote.settings.llmModel.name')));
		expect(llmDd).toBeDefined();
		await llmDd?.onChangeCb?.('prov-openai::gpt-4o-mini');
		expect(plugin.settings.voiceNote?.llmProviderId).toBe('prov-openai');
		expect(plugin.settings.voiceNote?.llmModelId).toBe('gpt-4o-mini');
		await llmDd?.onChangeCb?.('');
		expect(plugin.settings.voiceNote?.llmProviderId).toBe('');
		expect(plugin.settings.voiceNote?.llmModelId).toBe('');
		expect(notifySpy).not.toHaveBeenCalled();

		// 3) autoWikiLink: 토글 활성화 시 false로 원복 + notifyProFeatureLocked 1회만 호출
		notifySpy.mockClear();
		const wikiToggle = toggles.find((tg) =>
			tg.name.includes(t('voiceNote.settings.autoWikiLink.name')),
		);
		expect(wikiToggle).toBeDefined();
		await wikiToggle?.onChangeCb?.(true);
		expect(wikiToggle?.setValueMock).toHaveBeenLastCalledWith(false);
		expect(notifySpy).toHaveBeenCalledTimes(1);
		expect(notifySpy).toHaveBeenCalledWith(app, 'voice-note', t('voiceNote.proSettingNotice'));

		// 4) customVocabulary: readonly + is-locked + focus 시 blur() + click/onChange 시 안내 호출
		const vocabArea = textAreas.find((ta) =>
			ta.name.includes(t('voiceNote.settings.customVocabulary.name')),
		);
		expect(vocabArea).toBeDefined();
		expect(vocabArea?.inputEl.readOnly).toBe(true);
		expect(vocabArea?.inputEl.classList.contains('is-locked')).toBe(true);

		const blurSpy = vi.spyOn(vocabArea!.inputEl, 'blur');
		vocabArea?.inputEl.dispatchEvent(new FocusEvent('focus'));
		expect(blurSpy).toHaveBeenCalledTimes(1);

		notifySpy.mockClear();
		vocabArea?.inputEl.dispatchEvent(new MouseEvent('click', { bubbles: true }));
		expect(notifySpy).toHaveBeenCalledWith(app, 'voice-note', t('voiceNote.proSettingNotice'));

		notifySpy.mockClear();
		await vocabArea?.onChangeCb?.('Obsidian, Lumina');
		expect(vocabArea?.setValueMock).toHaveBeenLastCalledWith('');
		expect(notifySpy).toHaveBeenCalledWith(app, 'voice-note', t('voiceNote.proSettingNotice'));

		// verbatim 저장, clean 저장, llmModel 지정, llmModel 초기화 = 총 4회 저장
		expect(plugin.saveSettings).toHaveBeenCalledTimes(4);
	});

	it('Pro 활성 상태에서는 잠금 배지 없이 템플릿·LLM 모델·자동 위키링크·용어집을 정상 저장한다', async () => {
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['voice-note']),
		});
		const { dropdowns, toggles, textAreas, textInputs } = spySettingControls();
		const { plugin, tab } = createMockTab({
			providers: [
				{
					id: 'prov-openai',
					type: 'openai',
					credential: 'sk-test',
					availableModels: ['gpt-4o-mini'],
					isVerified: true,
				},
			],
		});

		renderVoiceSettingsSection(tab, container);

		expect(container.querySelectorAll('.lumina-pro-badge-inline')).toHaveLength(0);

		const templateDd = dropdowns.find((d) =>
			d.name.includes(t('voiceNote.settings.defaultTemplate.name')),
		);
		await templateDd?.onChangeCb?.('custom');
		expect(plugin.settings.voiceNote?.defaultTemplate).toBe('custom');

		const customTplInput = textInputs.find((ti) =>
			ti.name.includes(t('voiceNote.settings.customTemplatePath.name')),
		);
		expect(customTplInput?.inputEl.readOnly).toBe(false);
		expect(container.querySelector('.setting-item.lumina-setting-full-width-control')).not.toBeNull();
		await customTplInput?.onChangeCb?.('Templates/Voice.md');
		expect(plugin.settings.voiceNote?.customTemplatePath).toBe('Templates/Voice.md');

		const llmDd = dropdowns.find((d) => d.name.includes(t('voiceNote.settings.llmModel.name')));
		await llmDd?.onChangeCb?.('prov-openai::gpt-4o-mini');
		expect(plugin.settings.voiceNote?.llmProviderId).toBe('prov-openai');
		expect(plugin.settings.voiceNote?.llmModelId).toBe('gpt-4o-mini');

		await llmDd?.onChangeCb?.('');
		expect(plugin.settings.voiceNote?.llmProviderId).toBe('');
		expect(plugin.settings.voiceNote?.llmModelId).toBe('');

		const wikiToggle = toggles.find((tg) =>
			tg.name.includes(t('voiceNote.settings.autoWikiLink.name')),
		);
		await wikiToggle?.onChangeCb?.(false);
		expect(plugin.settings.voiceNote?.autoWikiLink).toBe(false);

		const vocabArea = textAreas.find((ta) =>
			ta.name.includes(t('voiceNote.settings.customVocabulary.name')),
		);
		expect(vocabArea?.inputEl.readOnly).toBe(false);
		await vocabArea?.onChangeCb?.('Obsidian, Lumina\nMCP');
		expect(plugin.settings.voiceNote?.customVocabulary).toEqual(['Obsidian', 'Lumina', 'MCP']);
		expect(plugin.saveSettings).toHaveBeenCalledTimes(6);
	});

	it('sttMode=provider일 때 STT 프로바이더 유무 분기와 WebGPU 비동기 상태 텍스트 갱신을 처리한다', async () => {
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['voice-note']),
		});
		vi.spyOn(webgpuUtils, 'probeWebGpuCapability').mockResolvedValue({
			available: true,
			fp16Supported: true,
			vendor: 'apple',
			adapterLabel: 'Apple M3 GPU',
		});

		// 1) sttMode='provider' + 사용 가능한 STT 프로바이더 없음 -> noneAvailable + disabled
		const { dropdowns } = spySettingControls();
		const { tab: noProvTab } = createMockTab({
			providers: [],
			voiceNote: { sttMode: 'provider' },
		});
		renderVoiceSettingsSection(noProvTab, container);

		const emptySttDd = dropdowns.find((d) =>
			d.name.includes(t('voiceNote.settings.sttProvider.name')),
		);
		expect(emptySttDd).toBeDefined();
		expect(emptySttDd?.setDisabledMock).toHaveBeenCalledWith(true);

		// 2) sttMode='provider' + STT 가능 프로바이더 존재 -> 선택 변경 저장
		container.replaceChildren();
		dropdowns.length = 0;
		const { plugin: withProvPlugin, tab: withProvTab } = createMockTab({
			providers: [
				{
					id: 'prov-oai',
					type: 'openai',
					credential: 'sk-stt',
					availableModels: ['gpt-4o'],
					isVerified: true,
				},
			],
			voiceNote: { sttMode: 'provider', sttProviderId: 'prov-oai' },
		});
		renderVoiceSettingsSection(withProvTab, container);

		const sttDd = dropdowns.find((d) => d.name.includes(t('voiceNote.settings.sttProvider.name')));
		expect(sttDd?.setDisabledMock).not.toHaveBeenCalledWith(true);
		await sttDd?.onChangeCb?.('prov-oai');
		expect(withProvPlugin.settings.voiceNote?.sttProviderId).toBe('prov-oai');

		// 3) sttMode='local-whisper' (데스크톱 macOS Apple Silicon) -> auto 상태에서 WebGPU 어댑터 라벨 반영 및 드롭다운 변경 저장
		const origMac = Platform.isMacOS;
		(Platform as { isMacOS: boolean }).isMacOS = true;
		try {
			container.replaceChildren();
			dropdowns.length = 0;
			const { plugin: whisperPlugin, tab: whisperTab } = createMockTab({
				voiceNote: { sttMode: 'local-whisper' },
			});
			renderVoiceSettingsSection(whisperTab, container);
			await Promise.resolve();
			await Promise.resolve();
			await Promise.resolve();

			expect(container.textContent).toContain('Apple M3 GPU');
			const webgpuDd = dropdowns.find((d) =>
				d.name.includes(t('voiceNote.settings.localWhisperWebgpu.name')),
			);
			expect(webgpuDd?.selectEl.value).toBe('auto');
			await webgpuDd?.onChangeCb?.('wasm');
			expect(whisperPlugin.settings.voiceNote?.localWhisperDevice).toBe('wasm');

			// 4) 크래시 가드 발동 상태에서는 안전 비활성화 문구 및 다시 시도 버튼 노출
			container.replaceChildren();
			dropdowns.length = 0;
			const storage = new Map<string, unknown>();
			const { app: guardApp, tab: guardTab } = createMockTab({
				voiceNote: { sttMode: 'local-whisper', localWhisperDevice: 'auto' },
			});
			(guardApp as unknown as {
				loadLocalStorage: (k: string) => unknown;
				saveLocalStorage: (k: string, v: unknown) => void;
			}).loadLocalStorage = vi.fn((k: string) => storage.get(k) ?? null);
			(guardApp as unknown as {
				loadLocalStorage: (k: string) => unknown;
				saveLocalStorage: (k: string, v: unknown) => void;
			}).saveLocalStorage = vi.fn((k: string, v: unknown) => {
				if (v === null) storage.delete(k);
				else storage.set(k, v);
			});

			const fp = `${WEBGPU_GUARD_EPOCH}|${webgpuUtils.extractChromiumMajorVersion()}|apple||Apple M3 GPU`;
			markWebGpuTripped(guardApp, 'whisper', fp, 'device-lost');

			renderVoiceSettingsSection(guardTab, container);
			await Promise.resolve();
			await Promise.resolve();
			await Promise.resolve();

			expect(container.textContent).toContain(
				t('settings.connections.localEmbeddingWebgpu.statusCrashDisabled'),
			);
			resetWebGpuGuard(guardApp, 'whisper');
		} finally {
			(Platform as { isMacOS: boolean }).isMacOS = origMac;
		}
	});

	it('defaultTemplate·outputTarget·noteFolder 변경 시 전체 리렌더 없이 4요소 아코디언 헤더 요약을 갱신하고 배치 순서를 준수한다', async () => {
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['voice-note']),
		});
		const { dropdowns, textInputs } = spySettingControls();
		const { tab } = createMockTab({
			providers: [
				{
					id: 'prov-openai',
					type: 'openai',
					credential: 'sk-test',
					availableModels: ['gpt-4o-mini'],
					isVerified: true,
				},
			],
			voiceNote: {
				sttMode: 'auto',
				defaultTemplate: 'clean',
				audioStorageMode: 'discard',
				outputTarget: 'auto',
				noteFolder: '',
			},
		});

		renderVoiceSettingsSection(tab, container);

		const summaryEl = container.querySelector('.lumina-voice-accordion .lumina-accordion-card__summary');
		expect(summaryEl?.textContent).toBe(
			`${t('voiceNote.settings.defaultTemplate.clean')} · ${t('voiceNote.settings.audioStorage.discard')} · / · gpt-transcribe`,
		);

		const templateDd = dropdowns.find((d) =>
			d.name.includes(t('voiceNote.settings.defaultTemplate.name')),
		);
		await templateDd?.onChangeCb?.('meeting');
		expect(summaryEl?.textContent).toBe(
			`${t('voiceNote.settings.defaultTemplate.meeting')} · ${t('voiceNote.settings.audioStorage.discard')} · / · gpt-transcribe`,
		);

		const noteFolderInput = textInputs.find((i) =>
			i.name.includes(t('voiceNote.settings.noteFolder.name')),
		);
		await noteFolderInput?.onChangeCb?.('VoiceNotes');
		expect(summaryEl?.textContent).toBe(
			`${t('voiceNote.settings.defaultTemplate.meeting')} · ${t('voiceNote.settings.audioStorage.discard')} · VoiceNotes · gpt-transcribe`,
		);

		const outputTargetDd = dropdowns.find((d) =>
			d.name.includes(t('voiceNote.settings.outputTarget.name')),
		);
		await outputTargetDd?.onChangeCb?.('daily-note');
		expect(summaryEl?.textContent).toBe(
			`${t('voiceNote.settings.defaultTemplate.meeting')} · ${t('voiceNote.settings.audioStorage.discard')} · ${t('voiceNote.settings.outputTarget.dailyNote')} · gpt-transcribe`,
		);
		expect(tab.refreshDisplay).not.toHaveBeenCalled();

		// LLM 드롭다운 옵션 텍스트는 "Provider · model" 포맷으로 통일되어야 함
		const llmDd = dropdowns.find((d) => d.name.includes(t('voiceNote.settings.llmModel.name')));
		const modelOpt = Array.from(llmDd?.selectEl.options ?? []).find((o) =>
			o.value === 'prov-openai::gpt-4o-mini',
		);
		expect(modelOpt?.textContent).toBe('OpenAI (GPT) · gpt-4o-mini');

		// 기본 영역 4-슬롯 순서: 저장 위치 -> 템플릿 -> 녹음 방식 -> STT/LLM
		const directNames = Array.from(
			container.querySelectorAll('.lumina-voice-accordion .lumina-accordion-card__body > .setting-item .setting-item-name'),
		).map((el) => el.textContent?.trim() ?? '');
		expect(directNames).toEqual([
			t('voiceNote.settings.outputTarget.name'),
			t('voiceNote.settings.noteFolder.name'),
			t('voiceNote.settings.audioStorage.name'),
			t('voiceNote.settings.defaultTemplate.name'),
			t('voiceNote.settings.recordMode.name'),
			t('voiceNote.settings.sttMode.name'),
			t('voiceNote.settings.llmModel.name'),
		]);

		// dailyNoteHeading은 고급 접기 내부, audioStorageMode는 기본 본문 영역에 배치되어야 함
		const advDetails = container.querySelector('[data-accordion-id="workflow-voice-advanced"]');
		expect(advDetails).not.toBeNull();
		expect(advDetails?.textContent).toContain(t('voiceNote.settings.dailyNoteHeading.name'));
		expect(advDetails?.textContent).not.toContain(t('voiceNote.settings.audioStorage.name'));
		expect(advDetails?.getAttribute('data-search-keywords')).toContain('daily heading');
		expect(container.querySelector('.lumina-voice-accordion .lumina-accordion-card__body')?.textContent)
			.toContain(t('voiceNote.settings.audioStorage.name'));
	});

	it('고급 설정의 커스텀 템플릿 경로에 선택·스타터 생성 버튼이 배치되고 Freemium에서는 클릭 시 Pro 안내를 호출한다', () => {
		setReleasedFeatures(['voice-note']);
		const notifySpy = vi
			.spyOn(proUpgradeModal, 'notifyProFeatureLocked')
			.mockImplementation(() => {});
		const { tab } = createMockTab();

		renderVoiceSettingsSection(tab, container);

		const buttons = Array.from(container.querySelectorAll<HTMLButtonElement>('button'));
		const pickBtn = buttons.find((b) => b.textContent?.trim() === t('voiceNote.customTemplate.pickBtn'));
		const starterBtn = buttons.find(
			(b) => b.textContent?.trim() === t('voiceNote.customTemplate.createStarterShortBtn'),
		);
		expect(pickBtn).toBeDefined();
		expect(starterBtn).toBeDefined();

		pickBtn?.click();
		starterBtn?.click();
		expect(notifySpy).toHaveBeenCalledTimes(2);
	});

	it('커스텀 템플릿 경로 상태 표시는 유효(.md)·비유효(비-.md/경로 탈출)·미존재·빈 경로를 단일 검증 규칙으로 구분한다', async () => {
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['voice-note']),
		});
		const validFile = new TFile();
		validFile.path = 'Templates/Voice.md';
		validFile.name = 'Voice.md';
		validFile.basename = 'Voice';
		validFile.extension = 'md';

		const { textInputs } = spySettingControls();
		const { app, tab } = createMockTab({ voiceNote: { customTemplatePath: '' } });
		(app.vault as { configDir?: string; getAbstractFileByPath?: (p: string) => unknown }).configDir =
			'.obsidian';
		(app.vault as { configDir?: string; getAbstractFileByPath?: (p: string) => unknown }).getAbstractFileByPath =
			(p: string) => (p === validFile.path ? validFile : null);

		renderVoiceSettingsSection(tab, container);

		const statusEl = container.querySelector<HTMLElement>('.lumina-daily-tpl-status');
		const customTplInput = textInputs.find((ti) =>
			ti.name.includes(t('voiceNote.settings.customTemplatePath.name')),
		);
		expect(statusEl).not.toBeNull();
		expect(customTplInput).toBeDefined();
		// 빈 경로는 숨김 처리
		expect(statusEl?.classList.contains('is-hidden')).toBe(true);

		// 유효한 .md 파일
		await customTplInput?.onChangeCb?.('Templates/Voice.md');
		expect(statusEl?.classList.contains('is-hidden')).toBe(false);
		expect(statusEl?.classList.contains('is-valid')).toBe(true);
		expect(statusEl?.textContent).toBe(t('dailyNote.settings.customTemplateStatusValid'));

		// 비-.md 확장자는 missing이 아닌 invalid 처리
		await customTplInput?.onChangeCb?.('Notes/Voice.txt');
		expect(statusEl?.classList.contains('is-warning')).toBe(true);
		expect(statusEl?.classList.contains('is-valid')).toBe(false);
		expect(statusEl?.textContent).toBe(t('dailyNote.settings.customTemplateStatusInvalid'));

		// 경로 탈출(..)도 invalid 처리
		await customTplInput?.onChangeCb?.('../outside.md');
		expect(statusEl?.classList.contains('is-warning')).toBe(true);
		expect(statusEl?.textContent).toBe(t('dailyNote.settings.customTemplateStatusInvalid'));

		// 존재하지 않는 .md 파일은 missing 처리
		await customTplInput?.onChangeCb?.('Templates/Missing.md');
		expect(statusEl?.classList.contains('is-warning')).toBe(true);
		expect(statusEl?.textContent).toBe(t('dailyNote.settings.customTemplateStatusMissing'));

		// 다시 비우면 숨김 처리
		await customTplInput?.onChangeCb?.('');
		expect(statusEl?.classList.contains('is-hidden')).toBe(true);
	});

	it('로컬 Whisper 사용 시 오른쪽 끝에 Local Whisper를, 프로바이더 변경 시 해당 STT 모델명을 즉시 반영한다', async () => {
		const { dropdowns } = spySettingControls();
		const localContainer = document.createElement('div');
		const localSetup = createMockTab({
			providers: [],
			voiceNote: { sttMode: 'auto', defaultTemplate: 'clean', audioStorageMode: 'vault' },
		});
		renderVoiceSettingsSection(localSetup.tab, localContainer);
		const localSummary = localContainer.querySelector('.lumina-voice-accordion .lumina-accordion-card__summary');
		expect(localSummary?.textContent).toBe(
			`${t('voiceNote.settings.defaultTemplate.clean')} · ${t('voiceNote.settings.audioStorage.vault')} · / · Local Whisper`,
		);

		dropdowns.length = 0;
		const provContainer = document.createElement('div');
		const provSetup = createMockTab({
			providers: [
				{ id: 'prov-openai', type: 'openai', credential: 'sk-test', availableModels: ['gpt-4o-mini'], isVerified: true },
				{ id: 'prov-groq', type: 'groq', credential: 'gsk-test', availableModels: ['llama-3.3-70b-versatile'], isVerified: true },
			],
			voiceNote: {
				sttMode: 'provider',
				sttProviderId: 'prov-openai',
				defaultTemplate: 'clean',
				audioStorageMode: 'vault',
			},
		});
		renderVoiceSettingsSection(provSetup.tab, provContainer);
		const provSummary = provContainer.querySelector('.lumina-voice-accordion .lumina-accordion-card__summary');
		expect(provSummary?.textContent).toBe(
			`${t('voiceNote.settings.defaultTemplate.clean')} · ${t('voiceNote.settings.audioStorage.vault')} · / · gpt-transcribe`,
		);

		const sttProvDd = dropdowns.find((d) =>
			d.name.includes(t('voiceNote.settings.sttProvider.name')),
		);
		await sttProvDd?.onChangeCb?.('prov-groq');
		expect(provSummary?.textContent).toBe(
			`${t('voiceNote.settings.defaultTemplate.clean')} · ${t('voiceNote.settings.audioStorage.vault')} · / · whisper-large-v3-turbo`,
		);
	});
});

import { Setting } from 'obsidian';
import type { LuminaSettingTab } from '../../settingTab';
import { wrapAsync, addSliderWithInput } from '../../../../shared/utils/settingHelpers';
import { t } from '../../../../shared/locales/helpers';
import type { ReasoningEffort } from '../../../../shared/types/llm.types';

export function renderAdvancedSection(tab: LuminaSettingTab, el: HTMLElement): void {
	const s = tab.plugin.settings.chat;

	new Setting(el)
		.setName(t('settings.chat.memoryLimit.limitType'))
		.setDesc(t('settings.chat.memoryLimit.desc'))
		.addDropdown(drop => {
			drop
				.addOption('auto_summary', t('settings.chat.memoryLimit.autoSummary') ?? 'Auto Context Summary')
				.addOption('turns', t('settings.chat.memoryLimit.turns'))
				.addOption('tokens', t('settings.chat.memoryLimit.tokens'))
				.setValue(s.memoryMethod ?? 'auto_summary')
				.onChange(async (val) => {
					s.memoryMethod = val as 'auto_summary' | 'turns' | 'tokens';
					await tab.saveAndSync();
					tab.refreshDisplay();
				});
		});

	if (s.memoryMethod === 'auto_summary' || s.memoryMethod === 'turns') {
		addSliderWithInput(
			new Setting(el)
				.setName(t('settings.chat.memoryLimit.turnsLabel'))
				.setDesc(t('settings.chat.memoryLimit.turnsDesc')),
			{ min: 5, max: 20, step: 1, value: s.contextWindowTurns },
			wrapAsync(async (val) => { s.contextWindowTurns = val; await tab.saveAndSync(); })
		);
	}
	
	if (s.memoryMethod === 'tokens') {
		new Setting(el)
			.setName(t('settings.chat.memoryLimit.maxTokens'))
			.setDesc(t('settings.chat.memoryLimit.desc'))
			.addText(text => {
				let composing = false;
				const inputEl = text.inputEl;
				inputEl.type = 'number';
				inputEl.min = '500';
				inputEl.step = '100';
				inputEl.placeholder = '8000';
				inputEl.addEventListener('compositionstart', () => { composing = true; });
				inputEl.addEventListener('compositionend', () => {
					composing = false;
					const n = parseInt(inputEl.value);
					s.maxContextTokens = isNaN(n) ? 8000 : Math.max(500, n);
					void tab.saveAndSync();
				});
				text.setValue(String(s.maxContextTokens)).onChange(wrapAsync(async (val) => {
					if (composing) return;
					const n = parseInt(val);
					s.maxContextTokens = isNaN(n) ? 8000 : Math.max(500, n);
					await tab.saveAndSync();
				}));
			});
	}

	addSliderWithInput(
		new Setting(el)
			.setName(t('settings.chat.modelParams.tempLabel'))
			.setDesc(t('settings.chat.modelParams.tempDesc')),
		{ min: 0, max: 2, step: 0.1, value: s.temperature },
		wrapAsync(async (val) => { s.temperature = val; await tab.saveAndSync(); })
	);

	new Setting(el)
		.setName(t('settings.chat.modelParams.maxOutput'))
		.setDesc(t('settings.chat.modelParams.maxOutputDesc'))
		.addText(text => {
			let composing = false;
			const inputEl = text.inputEl;
			inputEl.type = 'number';
			inputEl.addEventListener('compositionstart', () => { composing = true; });
			inputEl.addEventListener('compositionend', () => {
				composing = false;
				const n = parseInt(inputEl.value);
				s.maxOutputTokens = isNaN(n) ? 8192 : n;
				void tab.saveAndSync();
			});
			text.setValue(String(s.maxOutputTokens)).onChange(wrapAsync(async (val) => {
				if (composing) return;
				const n = parseInt(val);
				s.maxOutputTokens = isNaN(n) ? 8192 : n;
				await tab.saveAndSync();
			}));
		});

	new Setting(el)
		.setName(t('settings.chat.streaming.name'))
		.setDesc(t('settings.chat.streaming.desc'))
		.addToggle(toggle => {
			toggle.setValue(s.streaming).onChange(wrapAsync(async (val) => {
				s.streaming = val;
				await tab.saveAndSync();
			}));
		});

	new Setting(el)
		.setName(t('settings.chat.promptCaching.name'))
		.setDesc(t('settings.chat.promptCaching.desc'))
		.addToggle(toggle => {
			toggle.setValue(s.enablePromptCaching !== false).onChange(wrapAsync(async (val) => {
				s.enablePromptCaching = val;
				await tab.saveAndSync();
				tab.refreshDisplay();
			}));
		});

	if (s.enablePromptCaching !== false) {
		new Setting(el)
			.setName(t('settings.chat.promptCaching.geminiExplicitName'))
			.setDesc(t('settings.chat.promptCaching.geminiExplicitDesc'))
			.addToggle(toggle => {
				toggle.setValue(Boolean(s.geminiExplicitCaching)).onChange(wrapAsync(async (val) => {
					s.geminiExplicitCaching = val;
					await tab.saveAndSync();
				}));
			});
	}

	new Setting(el)
		.setClass('lumina-reasoning-effort-setting')
		.setName(t('settings.chat.reasoning.effortName'))
		.setDesc(t('settings.chat.reasoning.effortDesc'))
		.addDropdown(drop => {
			drop
				.addOption('auto', t('settings.chat.reasoning.options.auto'))
				.addOption('off', t('settings.chat.reasoning.options.off'))
				.addOption('low', t('settings.chat.reasoning.options.low'))
				.addOption('medium', t('settings.chat.reasoning.options.medium'))
				.addOption('high', t('settings.chat.reasoning.options.high'))
				.addOption('xhigh', t('settings.chat.reasoning.options.xhigh'))
				.addOption('max', t('settings.chat.reasoning.options.max'))
				.setValue(s.reasoningEffort ?? 'auto')
				.onChange(wrapAsync(async (val) => {
					s.reasoningEffort = val as ReasoningEffort;
					await tab.saveAndSync();
					tab.refreshDisplay();
				}));
		});

	const activeEffort = s.reasoningEffort ?? 'auto';
	if (activeEffort !== 'auto' && activeEffort !== 'off') {
		new Setting(el)
			.setName(t('settings.chat.reasoning.budgetName'))
			.setDesc(t('settings.chat.reasoning.budgetDesc'))
			.addText(text => {
				let composing = false;
				const inputEl = text.inputEl;
				inputEl.type = 'number';
				inputEl.min = '0';
				inputEl.step = '1024';
				inputEl.placeholder = '0';
				const commitValue = (raw: string) => {
					const parsed = parseInt(raw, 10);
					s.reasoningBudgetTokens = isNaN(parsed) || parsed <= 0 ? 0 : parsed;
				};
				inputEl.addEventListener('compositionstart', () => { composing = true; });
				inputEl.addEventListener('compositionend', () => {
					composing = false;
					commitValue(inputEl.value);
					void tab.saveAndSync();
				});
				text.setValue(String(s.reasoningBudgetTokens ?? 0)).onChange(wrapAsync(async (val) => {
					if (composing) return;
					commitValue(val);
					await tab.saveAndSync();
				}));
			});
	}

	new Setting(el)
		.setName(t('settings.chat.timeout.ttftLabel', { fallback: 'Time-To-First-Token Timeout (ms)' }))
		.setDesc(t('settings.chat.timeout.ttftDesc', { fallback: 'Wait time for the very first token to arrive. Set to 0 to disable. (Default: 0)' }))
		.addText(text => {
			let composing = false;
			const inputEl = text.inputEl;
			inputEl.type = 'number';
			inputEl.addEventListener('compositionstart', () => { composing = true; });
			inputEl.addEventListener('compositionend', () => {
				composing = false;
				const n = parseInt(inputEl.value);
				s.ttftTimeoutMs = isNaN(n) ? 0 : n;
				void tab.saveAndSync();
			});
			text.setValue(String(s.ttftTimeoutMs ?? 0)).onChange(wrapAsync(async (val) => {
				if (composing) return;
				const n = parseInt(val);
				s.ttftTimeoutMs = isNaN(n) ? 0 : n;
				await tab.saveAndSync();
			}));
		});

	new Setting(el)
		.setName(t('settings.chat.timeout.interTokenLabel', { fallback: 'Inter-Token Timeout (ms)' }))
		.setDesc(t('settings.chat.timeout.interTokenDesc', { fallback: 'Wait time between subsequent streaming chunks. Set to 0 to disable. (Default: 0)' }))
		.addText(text => {
			let composing = false;
			const inputEl = text.inputEl;
			inputEl.type = 'number';
			inputEl.addEventListener('compositionstart', () => { composing = true; });
			inputEl.addEventListener('compositionend', () => {
				composing = false;
				const n = parseInt(inputEl.value);
				s.interTokenTimeoutMs = isNaN(n) ? 0 : n;
				void tab.saveAndSync();
			});
			text.setValue(String(s.interTokenTimeoutMs ?? 0)).onChange(wrapAsync(async (val) => {
				if (composing) return;
				const n = parseInt(val);
				s.interTokenTimeoutMs = isNaN(n) ? 0 : n;
				await tab.saveAndSync();
			}));
		});
}

/** 응답 언어 설정을 렌더링합니다 (일반 사용자가 자주 사용하므로 ChatTab 기본 영역에 노출). */
export function renderResponseLanguageSetting(tab: LuminaSettingTab, el: HTMLElement): void {
	const s = tab.plugin.settings.chat;

	new Setting(el)
		.setClass('lumina-response-language-setting')
		.setName(t('settings.chat.modelParams.responseLang'))
		.setDesc(t('settings.chat.modelParams.responseLangDesc'))
		.addDropdown(drop => {
			drop
				.addOption('auto', t('settings.chat.modelParams.responseLangAuto'))
				.addOption('ko', t('settings.connections.language.option.ko'))
				.addOption('en', t('settings.connections.language.option.en'))
				.addOption('ja', t('settings.connections.language.option.ja'))
				.addOption('zh', t('settings.connections.language.option.zh') || '简体中文')
				.addOption('zh-tw', t('settings.connections.language.option.zh-tw') || '繁體中文')
				.addOption('es', t('settings.connections.language.option.es') || 'Español')
				.addOption('pt', t('settings.connections.language.option.pt') || 'Português')
				.addOption('de', t('settings.connections.language.option.de') || 'Deutsch')
				.addOption('fr', t('settings.connections.language.option.fr') || 'Français')
				.addOption('ru', t('settings.connections.language.option.ru') || 'Русский')
				.addOption('it', t('settings.connections.language.option.it') || 'Italiano')
				.setValue(s.responseLanguage)
				.onChange(wrapAsync(async (val) => {
					s.responseLanguage = val as typeof s.responseLanguage;
					await tab.saveAndSync();
				}));
		});
}
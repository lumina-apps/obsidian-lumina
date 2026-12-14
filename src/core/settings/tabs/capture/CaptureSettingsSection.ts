/**
 * CaptureSettingsSection.ts
 *
 * 권한('source-capture')이 활성화된 경우 Misc 설정 탭에 렌더링되는
 * Source-to-Note(멀티소스 노트화) 설정 섹션입니다.
 */

import { Setting } from 'obsidian';
import {
	getCaptureEligibleLlmProviders,
	resolveSourceCapturePreferences,
	updateSourceCapturePreferences,
} from '../../../../features/capture/capturePreferences';
import {
	CAPTURE_TEMPLATES,
	CUSTOM_TEMPLATE_VARIABLE_SPECS,
	createStarterCustomTemplateFile,
} from '../../../../features/capture/templates/captureTemplates';
import { t } from '../../../../shared/locales/helpers';
import type { CaptureTemplateId } from '../../../../shared/types/capture.types';
import { PROVIDER_LABELS } from '../../../../shared/types/settings.types';
import {
	buildCaptureBookmarklet,
	buildCaptureUriTemplate,
} from '../../../../shared/utils/captureUriUtils';
import { copyToClipboard } from '../../../../shared/utils/clipboardUtils';
import { parseProviderModelValue, toProviderModelValue } from '../../../../shared/utils/modelUtils';
import { notifyProFeatureLocked } from '../../../../shared/utils/proUpgradeModal';
import { canUseFeature, canUseProFeature } from '../../../store/entitlementStore';
import type { LuminaSettingTab } from '../../settingTab';

function appendProBadge(setting: Setting): void {
	setting.nameEl.createSpan({ text: 'PRO', cls: 'lumina-pro-badge-inline' });
}

/**
 * Source-to-Note 설정 섹션을 컨테이너에 렌더링합니다.
 */
export function renderCaptureSettingsSection(tab: LuminaSettingTab, el: HTMLElement): void {
	if (!canUseFeature('source-capture')) return;

	const isPro = canUseProFeature('source-capture');
	const prefs = resolveSourceCapturePreferences(tab.plugin.settings);

	tab.sectionHeading(el, t('sourceCapture.settings.heading'));

	// 1. 좌측 리본 아이콘 표시 여부
	new Setting(el)
		.setName(t('sourceCapture.settings.ribbonIcon.name'))
		.setDesc(t('sourceCapture.settings.ribbonIcon.desc'))
		.addToggle((toggle) => {
			toggle.setValue(prefs.showRibbonIcon).onChange(async (val) => {
				await updateSourceCapturePreferences(tab.plugin, { showRibbonIcon: val });
				tab.plugin.updateRibbonIcon?.();
			});
		});

	// 2. 기본 저장 폴더
	new Setting(el)
		.setName(t('sourceCapture.settings.defaultFolder.name'))
		.setDesc(t('sourceCapture.settings.defaultFolder.desc'))
		.addText((text) => {
			text
				.setPlaceholder(t('sourceCapture.options.folderPlaceholder'))
				.setValue(prefs.defaultFolder)
				.onChange(async (val) => {
					await updateSourceCapturePreferences(tab.plugin, { defaultFolder: val.trim() });
				});
		});

	// 3. 기본 템플릿
	const tplSetting = new Setting(el)
		.setName(t('sourceCapture.settings.defaultTemplate.name'))
		.setDesc(t('sourceCapture.settings.defaultTemplate.desc'))
		.addDropdown((dd) => {
			for (const tpl of CAPTURE_TEMPLATES) {
				dd.addOption(
					tpl.id,
					`${t(tpl.labelKey)}${tpl.isPro && !isPro ? ' 🔒 PRO' : ''}`,
				);
			}
			let lastValidTemplate: CaptureTemplateId =
				!isPro && CAPTURE_TEMPLATES.find((x) => x.id === prefs.defaultTemplate)?.isPro
					? 'summary'
					: prefs.defaultTemplate;
			dd.setValue(lastValidTemplate).onChange(async (val) => {
				const selected = CAPTURE_TEMPLATES.find((x) => x.id === val);
				if (!isPro && selected?.isPro) {
					dd.setValue(lastValidTemplate);
					notifyProFeatureLocked(tab.app, 'source-capture', t('proUpgrade.contextCaptureTemplate'));
					return;
				}
				lastValidTemplate = val as CaptureTemplateId;
				await updateSourceCapturePreferences(tab.plugin, {
					defaultTemplate: lastValidTemplate,
				});
			});
		});
	if (!isPro) {
		appendProBadge(tplSetting);
	}

	// 3-1. 볼트 커스텀 템플릿 경로 (Pro)
	const customTplSetting = new Setting(el)
		.setName(t('sourceCapture.settings.customTemplatePath.name'))
		.setDesc(t('sourceCapture.settings.customTemplatePath.desc'))
		.addText((text) => {
			text
				.setPlaceholder('Templates/Source Note.md')
				.setValue(isPro ? prefs.customTemplatePath : '')
				.onChange(async (val) => {
					if (!isPro) {
						text.setValue('');
						notifyProFeatureLocked(tab.app, 'source-capture', t('proUpgrade.contextCaptureTemplate'));
						return;
					}
					await updateSourceCapturePreferences(tab.plugin, {
						customTemplatePath: val.trim(),
					});
				});
			if (!isPro) {
				text.inputEl.readOnly = true;
				text.inputEl.classList.add('is-locked');
				// 모바일에서 잠긴 입력창을 탭했을 때 가상 키보드가 올라오지 않도록 즉시 포커스를 해제한다
				text.inputEl.addEventListener('focus', () => {
					text.inputEl.blur();
				});
				text.inputEl.addEventListener('click', () => {
					notifyProFeatureLocked(tab.app, 'source-capture', t('proUpgrade.contextCaptureTemplate'));
				});
			}
		});
	if (!isPro) {
		appendProBadge(customTplSetting);
	}

	// 3-1b. 볼트 커스텀 템플릿 폴더 (Pro)
	const customTplFolderSetting = new Setting(el)
		.setName(t('sourceCapture.settings.customTemplateFolder.name'))
		.setDesc(t('sourceCapture.settings.customTemplateFolder.desc'))
		.addText((text) => {
			text
				.setPlaceholder('Templates/SourceCapture')
				.setValue(isPro ? prefs.customTemplateFolder : '')
				.onChange(async (val) => {
					if (!isPro) {
						text.setValue('');
						notifyProFeatureLocked(tab.app, 'source-capture', t('proUpgrade.contextCaptureTemplate'));
						return;
					}
					await updateSourceCapturePreferences(tab.plugin, {
						customTemplateFolder: val.trim(),
					});
				});
			if (!isPro) {
				text.inputEl.readOnly = true;
				text.inputEl.classList.add('is-locked');
				text.inputEl.addEventListener('focus', () => {
					text.inputEl.blur();
				});
				text.inputEl.addEventListener('click', () => {
					notifyProFeatureLocked(tab.app, 'source-capture', t('proUpgrade.contextCaptureTemplate'));
				});
			}
		});
	if (!isPro) {
		appendProBadge(customTplFolderSetting);
	}

	// 3-2. 커스텀 템플릿 지원 변수 칩 & 스타터 템플릿 생성 가이드
	const guideBox = el.createDiv({
		cls: 'lumina-capture-tpl-guide setting-item-description',
	});
	guideBox.style.marginTop = '-6px';
	guideBox.style.marginBottom = '14px';
	guideBox.style.padding = '8px 10px';
	guideBox.style.borderRadius = '6px';
	guideBox.style.border = '1px solid var(--background-modifier-border)';
	guideBox.style.backgroundColor = 'var(--background-secondary)';

	const guideHeader = guideBox.createDiv({ cls: 'lumina-capture-tpl-guide__header' });
	guideHeader.style.display = 'flex';
	guideHeader.style.alignItems = 'center';
	guideHeader.style.justifyContent = 'space-between';
	guideHeader.style.gap = '8px';
	guideHeader.style.marginBottom = '6px';

	guideHeader.createSpan({
		text: t('sourceCapture.preview.supportedVarsLabel'),
		cls: 'lumina-capture-tpl-guide__title',
	});

	if (isPro) {
		const starterBtn = guideHeader.createEl('button', {
			text: t('sourceCapture.preview.createStarterBtn'),
			cls: 'lumina-capture-tpl-guide__starter-btn',
			type: 'button',
		});
		starterBtn.addEventListener('click', () => {
			starterBtn.disabled = true;
			void createStarterCustomTemplateFile(tab.app)
				.then(async (file) => {
					await updateSourceCapturePreferences(tab.plugin, {
						customTemplatePath: file.path,
					});
					tab.refreshDisplay();
				})
				.finally(() => {
					starterBtn.disabled = false;
				});
		});
	}

	const chipsWrap = guideBox.createDiv({ cls: 'lumina-capture-tpl-guide__chips' });
	chipsWrap.style.display = 'flex';
	chipsWrap.style.flexWrap = 'wrap';
	chipsWrap.style.gap = '4px';

	for (const spec of CUSTOM_TEMPLATE_VARIABLE_SPECS) {
		const chipBtn = chipsWrap.createEl('button', {
			text: spec.token,
			cls: 'lumina-capture-tpl-guide__chip',
			type: 'button',
		});
		chipBtn.title = `${t(spec.descKey)} — ${t('sourceCapture.preview.copyVarTooltip')}`;
		chipBtn.style.fontFamily = 'var(--font-monospace)';
		chipBtn.style.fontSize = '11px';
		chipBtn.style.padding = '2px 6px';
		chipBtn.style.height = 'auto';
		chipBtn.addEventListener('click', () => {
			void copyToClipboard(
				spec.token,
				t('sourceCapture.preview.varCopied', { token: spec.token }),
			);
		});
	}

	// 3-3. 커스텀 템플릿 프론트매터 병합 방식 (Pro)
	const fmModeSetting = new Setting(el)
		.setName(t('sourceCapture.settings.customFrontmatterMode.name'))
		.setDesc(t('sourceCapture.settings.customFrontmatterMode.desc'))
		.addDropdown((dd) => {
			dd.addOption('merge', t('sourceCapture.settings.customFrontmatterMode.merge'));
			dd.addOption('template-only', t('sourceCapture.settings.customFrontmatterMode.templateOnly'));
			let lastValidMode: 'merge' | 'template-only' = isPro ? prefs.customFrontmatterMode : 'merge';
			dd.setValue(lastValidMode).onChange(async (val) => {
				if (!isPro) {
					dd.setValue(lastValidMode);
					notifyProFeatureLocked(tab.app, 'source-capture', t('proUpgrade.contextCaptureTemplate'));
					return;
				}
				lastValidMode = val === 'template-only' ? 'template-only' : 'merge';
				await updateSourceCapturePreferences(tab.plugin, {
					customFrontmatterMode: lastValidMode,
				});
			});
		});
	if (!isPro) {
		appendProBadge(fmModeSetting);
	}

	// 4. 자동 위키링크 기본값
	new Setting(el)
		.setName(t('sourceCapture.settings.autoWikiLink.name'))
		.setDesc(t('sourceCapture.settings.autoWikiLink.desc'))
		.addToggle((toggle) => {
			toggle.setValue(prefs.autoWikiLink).onChange(async (val) => {
				await updateSourceCapturePreferences(tab.plugin, { autoWikiLink: val });
			});
		});

	// 5. 전용 LLM 모델 (BYOK 비용 통제를 위해 무료 티어에서도 개방)
	const eligible = getCaptureEligibleLlmProviders(tab.plugin.settings.connections.providers);
	new Setting(el)
		.setName(t('sourceCapture.settings.llmModel.name'))
		.setDesc(t('sourceCapture.settings.llmModel.desc'))
		.addDropdown((dd) => {
			dd.addOption('', t('sourceCapture.settings.llmModel.autoOption'));
			for (const prov of eligible) {
				for (const model of prov.availableModels) {
					dd.addOption(
						toProviderModelValue(prov.id, model),
						`[${PROVIDER_LABELS[prov.type] ?? prov.type}] ${model}`,
					);
				}
			}
			const curVal =
				prefs.llmProviderId && prefs.llmModelId
					? toProviderModelValue(prefs.llmProviderId, prefs.llmModelId)
					: '';
			dd.setValue(curVal).onChange(async (val) => {
				if (!val) {
					await updateSourceCapturePreferences(tab.plugin, { llmProviderId: '', llmModelId: '' });
					return;
				}
				const parsed = parseProviderModelValue(val);
				if (parsed) {
					await updateSourceCapturePreferences(tab.plugin, {
						llmProviderId: parsed.providerId,
						llmModelId: parsed.modelId,
					});
				}
			});
		});

	// 6. 파일명 생성 패턴 (무료 티어에서도 개방)
	new Setting(el)
		.setName(t('sourceCapture.settings.filenamePattern.name'))
		.setDesc(t('sourceCapture.settings.filenamePattern.desc'))
		.addText((text) => {
			text
				.setPlaceholder('{{date}} - {{title}}')
				.setValue(prefs.filenamePattern)
				.onChange(async (val) => {
					await updateSourceCapturePreferences(tab.plugin, {
						filenamePattern: val.trim(),
					});
				});
		});

	// 7. 외부 빠른 캡처 (Obsidian URI 북마클릿 / 단축어 템플릿 복사)
	const vaultName =
		typeof tab.app.vault?.getName === 'function' ? tab.app.vault.getName() : undefined;
	new Setting(el)
		.setName(t('sourceCapture.settings.externalUri.name'))
		.setDesc(t('sourceCapture.settings.externalUri.desc'))
		.addButton((btn) => {
			btn
				.setButtonText(t('sourceCapture.quickConnect.copyBookmarkletBtn'))
				.onClick(() => {
					void copyToClipboard(
						buildCaptureBookmarklet(vaultName),
						t('sourceCapture.quickConnect.bookmarkletCopied'),
					);
				});
		})
		.addButton((btn) => {
			btn
				.setButtonText(t('sourceCapture.quickConnect.copyUriBtn'))
				.onClick(() => {
					void copyToClipboard(
						buildCaptureUriTemplate(vaultName),
						t('sourceCapture.quickConnect.uriCopied'),
					);
				});
		});
}

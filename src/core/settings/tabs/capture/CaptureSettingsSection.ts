/**
 * CaptureSettingsSection.ts
 *
 * 권한('source-capture')이 활성화된 경우 Workflows 설정 탭에 렌더링되는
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
	resolveStarterCustomTemplatePath,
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
import { renderAccordionCard, renderAdvancedDetails } from '../accordionHelper';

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

	const buildCaptureSummary = (): string => {
		const latest = resolveSourceCapturePreferences(tab.plugin.settings);
		const effective: CaptureTemplateId =
			!isPro && CAPTURE_TEMPLATES.find((x) => x.id === latest.defaultTemplate)?.isPro
				? 'summary'
				: latest.defaultTemplate;
		const matched = CAPTURE_TEMPLATES.find((x) => x.id === effective);
		const tplLabel = matched ? t(matched.labelKey) : effective;
		const folderLabel = latest.defaultFolder || '/';
		return `${tplLabel} · ${folderLabel}`;
	};
	const effectiveTemplate: CaptureTemplateId =
		!isPro && CAPTURE_TEMPLATES.find((x) => x.id === prefs.defaultTemplate)?.isPro
			? 'summary'
			: prefs.defaultTemplate;

	const { body, updateSummary } = renderAccordionCard(tab, el, {
		id: 'workflow-capture',
		cls: 'lumina-capture-accordion',
		title: t('sourceCapture.settings.heading'),
		summary: buildCaptureSummary(),
		searchKeywords: 'capture source clip youtube pdf bookmarklet uri',
	});

	// 1. 기본 저장 폴더
	new Setting(body)
		.setName(t('sourceCapture.settings.defaultFolder.name'))
		.setDesc(t('sourceCapture.settings.defaultFolder.desc'))
		.addText((text) => {
			text
				.setPlaceholder(t('sourceCapture.options.folderPlaceholder'))
				.setValue(prefs.defaultFolder)
				.onChange(async (val) => {
					await updateSourceCapturePreferences(tab.plugin, { defaultFolder: val.trim() });
					updateSummary(buildCaptureSummary());
				});
		});

	// 2. 기본 템플릿
	const tplSetting = new Setting(body)
		.setName(t('sourceCapture.settings.defaultTemplate.name'))
		.setDesc(t('sourceCapture.settings.defaultTemplate.desc'))
		.addDropdown((dd) => {
			for (const tpl of CAPTURE_TEMPLATES) {
				dd.addOption(
					tpl.id,
					`${t(tpl.labelKey)}${tpl.isPro && !isPro ? ' 🔒 PRO' : ''}`,
				);
			}
			let lastValidTemplate: CaptureTemplateId = effectiveTemplate;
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
				updateSummary(buildCaptureSummary());
			});
		});
	if (!isPro) {
		appendProBadge(tplSetting);
	}

	// 3. 자동 위키링크 기본값
	new Setting(body)
		.setName(t('sourceCapture.settings.autoWikiLink.name'))
		.setDesc(t('sourceCapture.settings.autoWikiLink.desc'))
		.addToggle((toggle) => {
			toggle.setValue(prefs.autoWikiLink).onChange(async (val) => {
				await updateSourceCapturePreferences(tab.plugin, { autoWikiLink: val });
			});
		});

	// 3-1. 데일리노트 삽입 헤딩
	new Setting(body)
		.setName(t('sourceCapture.settings.dailyNoteHeading.name'))
		.setDesc(t('sourceCapture.settings.dailyNoteHeading.desc'))
		.addText((text) => {
			text
				.setPlaceholder(t('sourceCapture.settings.dailyNoteHeading.placeholder'))
				.setValue(prefs.dailyNoteHeading)
				.onChange(async (val) => {
					await updateSourceCapturePreferences(tab.plugin, { dailyNoteHeading: val.trim() });
				});
		});

	// 4. 전용 LLM 모델 (BYOK 비용 통제를 위해 무료 티어에서도 개방)
	const eligible = getCaptureEligibleLlmProviders(tab.plugin.settings.connections.providers);
	new Setting(body)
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

	// ── Source-to-Note 인라인 고급 설정 ─────────────────────────────────────
	renderAdvancedDetails(
		tab,
		body,
		'workflow-capture-advanced',
		(advBody) => {
			// 볼트 커스텀 템플릿 경로 (Pro)
			const customTplSetting = new Setting(advBody)
				.setName(t('sourceCapture.settings.customTemplatePath.name'))
				.setDesc(t('sourceCapture.settings.customTemplatePath.desc'))
				.addText((text) => {
					text
						.setPlaceholder('Templates/SourceCapture/Lumina Source Template.md')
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

			// 볼트 커스텀 템플릿 폴더 (Pro)
			const customTplFolderSetting = new Setting(advBody)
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

			// 커스텀 템플릿 지원 변수 칩 & 스타터 템플릿 생성 가이드
			const guideBox = advBody.createDiv({
				cls: 'lumina-capture-tpl-guide setting-item-description',
			});
			guideBox.setCssStyles({
				marginTop: '-6px',
				marginBottom: '14px',
				padding: '8px 10px',
				borderRadius: '6px',
				border: '1px solid var(--background-modifier-border)',
				backgroundColor: 'var(--background-secondary)',
			});

			const guideHeader = guideBox.createDiv({ cls: 'lumina-capture-tpl-guide__header' });
			guideHeader.setCssStyles({
				display: 'flex',
				alignItems: 'center',
				justifyContent: 'space-between',
				gap: '8px',
				marginBottom: '6px',
			});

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
					const latestPrefs = resolveSourceCapturePreferences(tab.plugin.settings);
					const preferredPath = resolveStarterCustomTemplatePath(
						latestPrefs.customTemplateFolder,
						tab.app,
					);
					void createStarterCustomTemplateFile(tab.app, preferredPath)
						.then(async (file) => {
							const slashIdx = file.path.lastIndexOf('/');
							const createdFolder = slashIdx > 0 ? file.path.slice(0, slashIdx) : '';
							await updateSourceCapturePreferences(tab.plugin, {
								customTemplatePath: file.path,
								...(!latestPrefs.customTemplateFolder && createdFolder
									? { customTemplateFolder: createdFolder }
									: {}),
							});
							tab.refreshDisplay();
						})
						.finally(() => {
							starterBtn.disabled = false;
						});
				});
			}

			const chipsWrap = guideBox.createDiv({ cls: 'lumina-capture-tpl-guide__chips' });
			chipsWrap.setCssStyles({
				display: 'flex',
				flexWrap: 'wrap',
				gap: '4px',
			});

			for (const spec of CUSTOM_TEMPLATE_VARIABLE_SPECS) {
				const chipBtn = chipsWrap.createEl('button', {
					text: spec.token,
					cls: 'lumina-capture-tpl-guide__chip',
					type: 'button',
				});
				chipBtn.title = `${t(spec.descKey)} — ${t('sourceCapture.preview.copyVarTooltip')}`;
				chipBtn.setCssStyles({
					fontFamily: 'var(--font-monospace)',
					fontSize: '11px',
					padding: '2px 6px',
					height: 'auto',
				});
				chipBtn.addEventListener('click', () => {
					void copyToClipboard(
						spec.token,
						t('sourceCapture.preview.varCopied', { token: spec.token }),
					);
				});
			}

			// 커스텀 템플릿 프론트매터 병합 방식 (Pro)
			const fmModeSetting = new Setting(advBody)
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

			// 파일명 생성 패턴 (무료 티어에서도 개방)
			new Setting(advBody)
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

			// 외부 빠른 캡처 (Obsidian URI 북마클릿 / 단축어 템플릿 복사)
			const vaultName =
				typeof tab.app.vault?.getName === 'function' ? tab.app.vault.getName() : undefined;
			const externalUriSetting = new Setting(advBody)
				.setName(t('sourceCapture.settings.externalUri.name'))
				.setDesc(t('sourceCapture.settings.externalUri.desc'));
			externalUriSetting.settingEl.addClass('lumina-inline-buttons-setting');
			externalUriSetting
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
		},
		{ searchKeywords: 'custom template folder variables frontmatter filename pattern bookmarklet uri' },
	);
}

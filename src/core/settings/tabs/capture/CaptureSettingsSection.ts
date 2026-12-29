/**
 * CaptureSettingsSection.ts
 *
 * 권한('source-capture')이 활성화된 경우 Workflows 설정 탭에 렌더링되는
 * Source-to-Note(멀티소스 노트화) 설정 섹션입니다.
 */

import { Notice, Setting, TFile, normalizePath, type App, type TextComponent } from 'obsidian';
import {
	getCaptureEligibleLlmProviders,
	getResolvedCaptureLlmInfo,
	resolveSourceCapturePreferences,
	updateSourceCapturePreferences,
} from '../../../../features/capture/capturePreferences';
import {
	CAPTURE_TEMPLATES,
	createStarterCustomTemplateFile,
	resolveStarterCustomTemplatePath,
} from '../../../../features/capture/templates/captureTemplates';
import { debugLogger } from '../../../../shared/debugLogger';
import { t } from '../../../../shared/locales/helpers';
import type { CaptureTemplateId } from '../../../../shared/types/capture.types';
import { PROVIDER_LABELS } from '../../../../shared/types/settings.types';
import {
	buildCaptureBookmarklet,
	buildCaptureUriTemplate,
} from '../../../../shared/utils/captureUriUtils';
import { copyToClipboard } from '../../../../shared/utils/clipboardUtils';
import { normalizeError } from '../../../../shared/utils/errorUtils';
import { isSensitiveConfigPath } from '../../../../shared/utils/exclusions';
import { parseProviderModelValue, toProviderModelValue } from '../../../../shared/utils/modelUtils';
import { notifyProFeatureLocked } from '../../../../shared/utils/proUpgradeModal';
import { VaultFolderSuggestModal } from '../../../../shared/utils/vaultFolderSuggestModal';
import { VaultMarkdownSuggestModal } from '../../../../shared/utils/vaultMarkdownSuggestModal';
import { DEFAULT_CAPTURE_STARTER_PATH } from '../../../../shared/utils/vaultTemplateUtils';
import { canUseFeature, canUseProFeature } from '../../../store/entitlementStore';
import type { LuminaSettingTab } from '../../settingTab';
import { renderAccordionCard, renderAdvancedDetails } from '../accordionHelper';

function appendProBadge(setting: Setting): void {
	setting.nameEl.createSpan({ text: 'PRO', cls: 'lumina-pro-badge-inline' });
}

/**
 * 볼트 내 커스텀 마크다운(`.md`) 템플릿 경로 상태를 인라인으로 갱신합니다.
 */
function updateMarkdownTemplateStatus(
	app: App | undefined,
	statusEl: HTMLElement,
	isPro: boolean,
	rawPath: string,
): void {
	if (!isPro || !app?.vault) {
		statusEl.addClass('is-hidden');
		statusEl.removeClass('is-warning');
		statusEl.removeClass('is-valid');
		statusEl.empty();
		return;
	}
	const trimmed = rawPath.trim();
	if (!trimmed) {
		statusEl.addClass('is-hidden');
		statusEl.removeClass('is-warning');
		statusEl.removeClass('is-valid');
		statusEl.empty();
		return;
	}
	const normalized = normalizePath(trimmed);
	statusEl.removeClass('is-hidden');
	if (
		normalized.startsWith('..') ||
		normalized.includes('/../') ||
		isSensitiveConfigPath(normalized, app.vault.configDir)
	) {
		statusEl.removeClass('is-valid');
		statusEl.addClass('is-warning');
		statusEl.setText(t('dailyNote.settings.customTemplateStatusInvalid'));
		return;
	}
	const file = app.vault.getAbstractFileByPath?.(normalized);
	if (file instanceof TFile && (file.extension ?? '').toLowerCase() === 'md') {
		statusEl.removeClass('is-warning');
		statusEl.addClass('is-valid');
		statusEl.setText(t('dailyNote.settings.customTemplateStatusValid'));
	} else {
		statusEl.removeClass('is-valid');
		statusEl.addClass('is-warning');
		statusEl.setText(t('dailyNote.settings.customTemplateStatusMissing'));
	}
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
		const resolvedLlm = getResolvedCaptureLlmInfo(tab.plugin, latest);
		return resolvedLlm
			? `${tplLabel} · ${folderLabel} · ${resolvedLlm.modelId}`
			: `${tplLabel} · ${folderLabel}`;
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

	// ── 1. 저장 위치 (Where) ──────────────────────────────────────────────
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

	// ── 2. 출력 형식 (Format) ─────────────────────────────────────────────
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

	// ── 4. AI / 엔진 (Engine) ─────────────────────────────────────────────
	// 전용 LLM 모델 (BYOK 비용 통제를 위해 무료 티어에서도 개방)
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
						`${PROVIDER_LABELS[prov.type] ?? prov.type} · ${model}`,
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
					updateSummary(buildCaptureSummary());
					return;
				}
				const parsed = parseProviderModelValue(val);
				if (parsed) {
					await updateSourceCapturePreferences(tab.plugin, {
						llmProviderId: parsed.providerId,
						llmModelId: parsed.modelId,
					});
					updateSummary(buildCaptureSummary());
				}
			});
		});

	// ── Source-to-Note 인라인 고급 설정 ─────────────────────────────────────
	renderAdvancedDetails(
		tab,
		body,
		'workflow-capture-advanced',
		(advBody) => {
			// ── 1. 커스텀 템플릿 그룹 ──────────────────────────────────────
			// 볼트 커스텀 템플릿 경로 (Pro)
			const customTplStatusEl = advBody.createDiv({
				cls: 'lumina-daily-tpl-status setting-item-description is-hidden',
			});
			let customTplTextRef: TextComponent | null = null;
			let customTplFolderRef: TextComponent | null = null;
			const customTplSetting = new Setting(advBody)
				.setClass('lumina-setting-full-width-control')
				.setName(t('sourceCapture.settings.customTemplatePath.name'))
				.setDesc(t('sourceCapture.settings.customTemplatePath.desc'))
				.addText((text) => {
					customTplTextRef = text;
					text
						.setPlaceholder(DEFAULT_CAPTURE_STARTER_PATH)
						.setValue(isPro ? prefs.customTemplatePath : '')
						.onChange(async (val) => {
							if (!isPro) {
								text.setValue('');
								notifyProFeatureLocked(tab.app, 'source-capture', t('proUpgrade.contextCaptureTemplate'));
								return;
							}
							const trimmed = val.trim();
							await updateSourceCapturePreferences(tab.plugin, {
								customTemplatePath: trimmed,
							});
							updateMarkdownTemplateStatus(tab.app, customTplStatusEl, isPro, trimmed);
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
				})
				.addButton((btn) => {
					btn
						.setButtonText(t('dailyNote.templates.pickBtn'))
						.setTooltip(t('dailyNote.templates.pickPlaceholder'))
						.onClick(() => {
							if (!isPro) {
								notifyProFeatureLocked(tab.app, 'source-capture', t('proUpgrade.contextCaptureTemplate'));
								return;
							}
							if (!tab.app?.vault) return;
							new VaultMarkdownSuggestModal(
								tab.app,
								t('dailyNote.templates.pickPlaceholder'),
								(file) => {
									customTplTextRef?.setValue(file.path);
									updateMarkdownTemplateStatus(tab.app, customTplStatusEl, isPro, file.path);
									void updateSourceCapturePreferences(tab.plugin, {
										customTemplatePath: file.path,
									});
								},
							).open();
						});
				})
				.addButton((btn) => {
					btn.buttonEl.dataset.templateAction = 'create-starter';
					btn
						.setButtonText(t('sourceCapture.preview.createStarterShortBtn'))
						.setTooltip(t('sourceCapture.preview.createStarterBtn'))
						.onClick(() => {
							if (!isPro) {
								notifyProFeatureLocked(tab.app, 'source-capture', t('proUpgrade.contextCaptureTemplate'));
								return;
							}
							if (!tab.app?.vault) return;
							btn.setDisabled(true);
							const latestPrefs = resolveSourceCapturePreferences(tab.plugin.settings);
							const preferredPath = resolveStarterCustomTemplatePath(
								latestPrefs.customTemplateFolder,
								tab.app,
							);
							void createStarterCustomTemplateFile(tab.app, preferredPath)
								.then(async (file) => {
									const slashIdx = file.path.lastIndexOf('/');
									const createdFolder = slashIdx > 0 ? file.path.slice(0, slashIdx) : '';
									const shouldFillFolder = !latestPrefs.customTemplateFolder && Boolean(createdFolder);
									await updateSourceCapturePreferences(tab.plugin, {
										customTemplatePath: file.path,
										...(shouldFillFolder ? { customTemplateFolder: createdFolder } : {}),
									});
									customTplTextRef?.setValue(file.path);
									updateMarkdownTemplateStatus(tab.app, customTplStatusEl, isPro, file.path);
									if (shouldFillFolder) {
										customTplFolderRef?.setValue(createdFolder);
									}
									new Notice(
										t('dailyNote.settings.starterCreatedNotice', { path: file.path }),
									);
								})
								.catch((err: unknown) => {
									const norm = normalizeError(err, String(err));
									debugLogger.logError('capture', norm);
									new Notice(norm.message);
								})
								.finally(() => {
									btn.setDisabled(false);
								});
						});
				});
			customTplSetting.settingEl.appendChild(customTplStatusEl);
			if (!isPro) {
				appendProBadge(customTplSetting);
			}
			updateMarkdownTemplateStatus(tab.app, customTplStatusEl, isPro, prefs.customTemplatePath);

			// 볼트 커스텀 템플릿 폴더 (Pro)
			const customTplFolderSetting = new Setting(advBody)
				.setClass('lumina-setting-full-width-control')
				.setName(t('sourceCapture.settings.customTemplateFolder.name'))
				.setDesc(t('sourceCapture.settings.customTemplateFolder.desc'))
				.addText((text) => {
					customTplFolderRef = text;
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
				})
				.addButton((btn) => {
					btn
						.setButtonText(t('dailyNote.templates.pickBtn'))
						.setTooltip(t('dailyNote.settings.rollupFolder.pickPlaceholder'))
						.onClick(() => {
							if (!isPro) {
								notifyProFeatureLocked(tab.app, 'source-capture', t('proUpgrade.contextCaptureTemplate'));
								return;
							}
							if (!tab.app?.vault) return;
							new VaultFolderSuggestModal(
								tab.app,
								t('dailyNote.settings.rollupFolder.pickPlaceholder'),
								(folder) => {
									customTplFolderRef?.setValue(folder);
									void updateSourceCapturePreferences(tab.plugin, {
										customTemplateFolder: folder,
									});
								},
							).open();
						});
				});
			if (!isPro) {
				appendProBadge(customTplFolderSetting);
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

			// ── 2. 출력·삽입 세부 옵션 ──────────────────────────────────────
			// 데일리노트 삽입 헤딩
			new Setting(advBody)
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

			// 자동 위키링크 기본값
			new Setting(advBody)
				.setName(t('sourceCapture.settings.autoWikiLink.name'))
				.setDesc(t('sourceCapture.settings.autoWikiLink.desc'))
				.addToggle((toggle) => {
					toggle.setValue(prefs.autoWikiLink).onChange(async (val) => {
						await updateSourceCapturePreferences(tab.plugin, { autoWikiLink: val });
					});
				});

			// ── 3. 엔진·성능·외부 연동 ──────────────────────────────────────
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
		{ searchKeywords: 'custom template folder variables frontmatter daily heading filename pattern wikilink bookmarklet uri' },
	);
}

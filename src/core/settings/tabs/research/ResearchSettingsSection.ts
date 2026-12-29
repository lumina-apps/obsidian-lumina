/**
 * ResearchSettingsSection.ts
 *
 * 권한('deep-research')이 활성화된 경우 Workflows 설정 탭에 렌더링되는
 * 딥리서치(Deep Research) 설정 섹션입니다.
 */

import { Notice, Setting, type TextComponent } from 'obsidian';
import {
	getResearchEligibleLlmProviders,
	getResolvedResearchLlmInfo,
	resolveDeepResearchPreferences,
	updateDeepResearchPreferences,
} from '../../../../features/research/researchPreferences';
import {
	RESEARCH_TEMPLATES,
	createStarterResearchTemplateFile,
	resolveStarterResearchTemplatePath,
	validateCustomResearchTemplatePath,
} from '../../../../features/research/templates/researchTemplates';
import { debugLogger } from '../../../../shared/debugLogger';
import { t } from '../../../../shared/locales/helpers';
import type {
	ResearchDepth,
	ResearchScope,
	ResearchTemplateId,
} from '../../../../shared/types/research.types';
import { PROVIDER_LABELS } from '../../../../shared/types/settings.types';
import { createMultilineDesc } from '../../../../shared/utils/domUtils';
import { normalizeError } from '../../../../shared/utils/errorUtils';
import { parseProviderModelValue, toProviderModelValue } from '../../../../shared/utils/modelUtils';
import { notifyProFeatureLocked } from '../../../../shared/utils/proUpgradeModal';
import { VaultFolderSuggestModal } from '../../../../shared/utils/vaultFolderSuggestModal';
import { VaultMarkdownSuggestModal } from '../../../../shared/utils/vaultMarkdownSuggestModal';
import { canUseFeature, canUseProFeature } from '../../../store/entitlementStore';
import type { LuminaSettingTab } from '../../settingTab';
import { renderAccordionCard, renderAdvancedDetails } from '../accordionHelper';

function appendProBadge(setting: Setting): void {
	setting.nameEl.createSpan({ text: 'PRO', cls: 'lumina-pro-badge-inline' });
}

/**
 * 딥리서치 설정 섹션을 아코디언 카드로 렌더링합니다.
 */
export function renderResearchSettingsSection(tab: LuminaSettingTab, el: HTMLElement): void {
	if (!canUseFeature('deep-research')) return;

	const isPro = canUseProFeature('deep-research');
	const prefs = resolveDeepResearchPreferences(tab.plugin.settings);

	const buildSummary = (): string => {
		const latest = resolveDeepResearchPreferences(tab.plugin.settings);
		const folder = latest.defaultFolder || '/';
		const effectiveDepth =
			!canUseProFeature('deep-research') && latest.defaultDepth !== 'quick'
				? 'quick'
				: latest.defaultDepth;
		const scopeKey = latest.defaultScope === 'vault-web' ? 'vaultWeb' : latest.defaultScope;
		const scopeLabel = t(`deepResearch.scope.${scopeKey}`);
		const depthLabel = t(`deepResearch.depth.${effectiveDepth}`);
		const resolvedLlm = getResolvedResearchLlmInfo(tab.plugin, latest);
		return resolvedLlm
			? `${scopeLabel} · ${depthLabel} · ${folder} · ${resolvedLlm.modelId}`
			: `${scopeLabel} · ${depthLabel} · ${folder}`;
	};

	const { body, updateSummary } = renderAccordionCard(tab, el, {
		id: 'workflow-deep-research',
		cls: 'lumina-research-accordion',
		title: t('deepResearch.title'),
		summary: buildSummary(),
		searchKeywords: 'deep research report synthesis citations tavily exa',
	});

	// ── 1. 저장 위치 (Where) ──────────────────────────────────────────────
	new Setting(body)
		.setName(t('deepResearch.settings.defaultFolder.name'))
		.setDesc(t('deepResearch.settings.defaultFolder.desc'))
		.addText((text) =>
			text
				.setPlaceholder('/')
				.setValue(prefs.defaultFolder)
				.onChange(async (val) => {
					await updateDeepResearchPreferences(tab.plugin, { defaultFolder: val.trim() });
					updateSummary(buildSummary());
				}),
		);

	// ── 2. 출력 형식 (Format) ─────────────────────────────────────────────
	new Setting(body)
		.setName(t('deepResearch.settings.defaultTemplate.name'))
		.setDesc(t('deepResearch.settings.defaultTemplate.desc'))
		.addDropdown((dd) => {
			for (const tpl of RESEARCH_TEMPLATES) {
				dd.addOption(tpl.id, `${t(tpl.labelKey)}${tpl.isPro && !isPro ? ' 🔒 PRO' : ''}`);
			}
			const safeTpl = !isPro && RESEARCH_TEMPLATES.find((x) => x.id === prefs.defaultTemplate)?.isPro
				? 'briefing'
				: prefs.defaultTemplate;
			dd.setValue(safeTpl);
			dd.onChange(async (val) => {
				const tplDef = RESEARCH_TEMPLATES.find((x) => x.id === val);
				if (tplDef?.isPro && !isPro) {
					notifyProFeatureLocked(tab.app, 'deep-research', t('deepResearch.pro.templateLocked'));
					dd.setValue('briefing');
					return;
				}
				await updateDeepResearchPreferences(tab.plugin, {
					defaultTemplate: val as ResearchTemplateId,
				});
			});
		});

	// ── 3. 핵심 동작 (How) ────────────────────────────────────────────────
	new Setting(body)
		.setName(t('deepResearch.settings.defaultScope.name'))
		.setDesc(t('deepResearch.settings.defaultScope.desc'))
		.addDropdown((dd) => {
			dd.addOption('vault', t('deepResearch.scope.vault'));
			dd.addOption('vault-web', t('deepResearch.scope.vaultWeb'));
			dd.addOption('web', t('deepResearch.scope.web'));
			dd.setValue(prefs.defaultScope);
			dd.onChange(async (val) => {
				await updateDeepResearchPreferences(tab.plugin, { defaultScope: val as ResearchScope });
				updateSummary(buildSummary());
			});
		});

	new Setting(body)
		.setName(t('deepResearch.settings.defaultDepth.name'))
		.setDesc(t('deepResearch.settings.defaultDepth.desc'))
		.addDropdown((dd) => {
			dd.addOption('quick', t('deepResearch.depth.quick'));
			dd.addOption('standard', `${t('deepResearch.depth.standard')}${isPro ? '' : ' 🔒 PRO'}`);
			dd.addOption('deep', `${t('deepResearch.depth.deep')}${isPro ? '' : ' 🔒 PRO'}`);
			dd.setValue(!isPro && prefs.defaultDepth !== 'quick' ? 'quick' : prefs.defaultDepth);
			dd.onChange(async (val) => {
				if (!isPro && val !== 'quick') {
					notifyProFeatureLocked(tab.app, 'deep-research', t('deepResearch.pro.depthLocked'));
					dd.setValue('quick');
					return;
				}
				await updateDeepResearchPreferences(tab.plugin, { defaultDepth: val as ResearchDepth });
				updateSummary(buildSummary());
			});
		});

	// ── 4. AI / 엔진 (Engine) ─────────────────────────────────────────────
	const eligibleProviders = getResearchEligibleLlmProviders(tab.plugin.settings.connections.providers);
	new Setting(body)
		.setName(t('deepResearch.settings.llmModel.name'))
		.setDesc(t('deepResearch.settings.llmModel.desc'))
		.addDropdown((dd) => {
			dd.addOption('', t('deepResearch.settings.llmModel.auto'));
			for (const p of eligibleProviders) {
				for (const m of p.availableModels) {
					dd.addOption(toProviderModelValue(p.id, m), `${PROVIDER_LABELS[p.type] ?? p.type} · ${m}`);
				}
			}
			const currentVal = prefs.llmProviderId && prefs.llmModelId
				? toProviderModelValue(prefs.llmProviderId, prefs.llmModelId)
				: '';
			dd.setValue(currentVal);
			dd.onChange(async (val) => {
				if (!val) {
					await updateDeepResearchPreferences(tab.plugin, { llmProviderId: '', llmModelId: '' });
					updateSummary(buildSummary());
					return;
				}
				const parsed = parseProviderModelValue(val);
				if (parsed) {
					await updateDeepResearchPreferences(tab.plugin, {
						llmProviderId: parsed.providerId,
						llmModelId: parsed.modelId,
					});
					updateSummary(buildSummary());
				}
			});
		});

	// ── 딥리서치 인라인 고급 설정 (커스텀 템플릿 경로/폴더/스타터) ────────────────
	renderAdvancedDetails(
		tab,
		body,
		'workflow-deep-research-advanced',
		(advBody) => {
			// 볼트 커스텀 템플릿 경로 (Pro)
			const customTplStatusEl = advBody.createDiv({
				cls: 'lumina-daily-tpl-status setting-item-description is-hidden',
			});
			const updateResearchTplStatus = (rawPath: string): void => {
				if (!isPro || !tab.app?.vault) {
					customTplStatusEl.addClass('is-hidden');
					customTplStatusEl.removeClass('is-warning');
					customTplStatusEl.removeClass('is-valid');
					customTplStatusEl.empty();
					return;
				}
				const result = validateCustomResearchTemplatePath(tab.app, rawPath);
				if (!result.ok && result.error === 'empty-path') {
					customTplStatusEl.addClass('is-hidden');
					customTplStatusEl.removeClass('is-warning');
					customTplStatusEl.removeClass('is-valid');
					customTplStatusEl.empty();
					return;
				}
				customTplStatusEl.removeClass('is-hidden');
				if (result.ok) {
					customTplStatusEl.removeClass('is-warning');
					customTplStatusEl.addClass('is-valid');
					customTplStatusEl.setText(t('dailyNote.settings.customTemplateStatusValid'));
				} else if (result.error === 'invalid-path') {
					customTplStatusEl.removeClass('is-valid');
					customTplStatusEl.addClass('is-warning');
					customTplStatusEl.setText(t('dailyNote.settings.customTemplateStatusInvalid'));
				} else {
					customTplStatusEl.removeClass('is-valid');
					customTplStatusEl.addClass('is-warning');
					customTplStatusEl.setText(t('dailyNote.settings.customTemplateStatusMissing'));
				}
			};

			let customTplTextRef: TextComponent | null = null;
			let customTplFolderRef: TextComponent | null = null;
			const customTplSetting = new Setting(advBody)
				.setClass('lumina-setting-full-width-control')
				.setName(t('deepResearch.settings.customTemplatePath.name'))
				.setDesc(
					createMultilineDesc(
						`${t('deepResearch.settings.customTemplatePath.desc')}\n${t('deepResearch.settings.customTemplateGuide')}`,
					),
				)
				.addText((text) => {
					customTplTextRef = text;
					text
						.setPlaceholder(t('deepResearch.templates.customPathPlaceholder'))
						.setValue(isPro ? prefs.customTemplatePath : '')
						.onChange(async (val) => {
							if (!isPro) {
								text.setValue('');
								notifyProFeatureLocked(tab.app, 'deep-research', t('deepResearch.pro.templateLocked'));
								return;
							}
							const trimmed = val.trim();
							await updateDeepResearchPreferences(tab.plugin, {
								customTemplatePath: trimmed,
							});
							updateResearchTplStatus(trimmed);
						});
					if (!isPro) {
						text.inputEl.readOnly = true;
						text.inputEl.classList.add('is-locked');
						// 모바일에서 잠긴 입력창을 탭했을 때 가상 키보드가 올라오지 않도록 즉시 포커스를 해제한다
						text.inputEl.addEventListener('focus', () => {
							text.inputEl.blur();
						});
						text.inputEl.addEventListener('click', () => {
							notifyProFeatureLocked(tab.app, 'deep-research', t('deepResearch.pro.templateLocked'));
						});
					}
				})
				.addButton((btn) => {
					btn
						.setButtonText(t('dailyNote.templates.pickBtn'))
						.setTooltip(t('dailyNote.templates.pickPlaceholder'))
						.onClick(() => {
							if (!isPro) {
								notifyProFeatureLocked(tab.app, 'deep-research', t('deepResearch.pro.templateLocked'));
								return;
							}
							if (!tab.app?.vault) return;
							new VaultMarkdownSuggestModal(
								tab.app,
								t('dailyNote.templates.pickPlaceholder'),
								(file) => {
									customTplTextRef?.setValue(file.path);
									updateResearchTplStatus(file.path);
									void updateDeepResearchPreferences(tab.plugin, {
										customTemplatePath: file.path,
									});
								},
							).open();
						});
				})
				.addButton((btn) => {
					btn.buttonEl.dataset.templateAction = 'create-starter';
					btn
						.setButtonText(t('deepResearch.templates.createStarterShortBtn'))
						.setTooltip(t('deepResearch.templates.createStarterBtn'))
						.onClick(() => {
							if (!isPro) {
								notifyProFeatureLocked(tab.app, 'deep-research', t('deepResearch.pro.templateLocked'));
								return;
							}
							if (!tab.app?.vault) return;
							btn.setDisabled(true);
							const latestPrefs = resolveDeepResearchPreferences(tab.plugin.settings);
							const preferredPath = resolveStarterResearchTemplatePath(
								latestPrefs.customTemplateFolder,
								tab.app,
							);
							void createStarterResearchTemplateFile(tab.app, preferredPath)
								.then(async (file) => {
									const slashIdx = file.path.lastIndexOf('/');
									const createdFolder = slashIdx > 0 ? file.path.slice(0, slashIdx) : '';
									const shouldFillFolder = !latestPrefs.customTemplateFolder && Boolean(createdFolder);
									await updateDeepResearchPreferences(tab.plugin, {
										customTemplatePath: file.path,
										...(shouldFillFolder ? { customTemplateFolder: createdFolder } : {}),
									});
									customTplTextRef?.setValue(file.path);
									updateResearchTplStatus(file.path);
									if (shouldFillFolder) {
										customTplFolderRef?.setValue(createdFolder);
									}
									new Notice(
										t('dailyNote.settings.starterCreatedNotice', { path: file.path }),
									);
								})
								.catch((err: unknown) => {
									const norm = normalizeError(err, String(err));
									debugLogger.logError('research', norm);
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
			updateResearchTplStatus(prefs.customTemplatePath);

			// 볼트 커스텀 템플릿 폴더 (Pro)
			const customTplFolderSetting = new Setting(advBody)
				.setClass('lumina-setting-full-width-control')
				.setName(t('deepResearch.settings.customTemplateFolder.name'))
				.setDesc(t('deepResearch.settings.customTemplateFolder.desc'))
				.addText((text) => {
					customTplFolderRef = text;
					text
						.setPlaceholder('Templates/DeepResearch')
						.setValue(isPro ? prefs.customTemplateFolder : '')
						.onChange(async (val) => {
							if (!isPro) {
								text.setValue('');
								notifyProFeatureLocked(tab.app, 'deep-research', t('deepResearch.pro.templateLocked'));
								return;
							}
							await updateDeepResearchPreferences(tab.plugin, {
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
							notifyProFeatureLocked(tab.app, 'deep-research', t('deepResearch.pro.templateLocked'));
						});
					}
				})
				.addButton((btn) => {
					btn
						.setButtonText(t('dailyNote.templates.pickBtn'))
						.setTooltip(t('dailyNote.settings.rollupFolder.pickPlaceholder'))
						.onClick(() => {
							if (!isPro) {
								notifyProFeatureLocked(tab.app, 'deep-research', t('deepResearch.pro.templateLocked'));
								return;
							}
							if (!tab.app?.vault) return;
							new VaultFolderSuggestModal(
								tab.app,
								t('dailyNote.settings.rollupFolder.pickPlaceholder'),
								(folder) => {
									customTplFolderRef?.setValue(folder);
									void updateDeepResearchPreferences(tab.plugin, {
										customTemplateFolder: folder,
									});
								},
							).open();
						});
				});
			if (!isPro) {
				appendProBadge(customTplFolderSetting);
			}
		},
		{ searchKeywords: 'custom template folder starter research markdown' },
	);
}

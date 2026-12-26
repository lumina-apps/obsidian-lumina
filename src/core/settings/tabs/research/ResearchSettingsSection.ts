/**
 * ResearchSettingsSection.ts
 *
 * 권한('deep-research')이 활성화된 경우 Workflows 설정 탭에 렌더링되는
 * 딥리서치(Deep Research) 설정 섹션입니다.
 */

import { Setting } from 'obsidian';
import {
	getResearchEligibleLlmProviders,
	resolveDeepResearchPreferences,
	updateDeepResearchPreferences,
} from '../../../../features/research/researchPreferences';
import {
	RESEARCH_TEMPLATES,
	createStarterResearchTemplateFile,
	resolveStarterResearchTemplatePath,
} from '../../../../features/research/templates/researchTemplates';
import { t } from '../../../../shared/locales/helpers';
import type {
	ResearchDepth,
	ResearchScope,
	ResearchTemplateId,
} from '../../../../shared/types/research.types';
import { PROVIDER_LABELS } from '../../../../shared/types/settings.types';
import { parseProviderModelValue, toProviderModelValue } from '../../../../shared/utils/modelUtils';
import { notifyProFeatureLocked } from '../../../../shared/utils/proUpgradeModal';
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
		return `${latest.defaultScope} · ${effectiveDepth} · ${folder}`;
	};

	const { body, updateSummary } = renderAccordionCard(tab, el, {
		id: 'workflow-deep-research',
		cls: 'lumina-research-accordion',
		title: t('deepResearch.title'),
		summary: buildSummary(),
		searchKeywords: 'deep research report synthesis citations tavily exa',
	});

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
					return;
				}
				const parsed = parseProviderModelValue(val);
				if (parsed) {
					await updateDeepResearchPreferences(tab.plugin, {
						llmProviderId: parsed.providerId,
						llmModelId: parsed.modelId,
					});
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
			const customTplSetting = new Setting(advBody)
				.setName(t('deepResearch.settings.customTemplatePath.name'))
				.setDesc(t('deepResearch.settings.customTemplatePath.desc'))
				.addText((text) => {
					text
						.setPlaceholder(t('deepResearch.templates.customPathPlaceholder'))
						.setValue(isPro ? prefs.customTemplatePath : '')
						.onChange(async (val) => {
							if (!isPro) {
								text.setValue('');
								notifyProFeatureLocked(tab.app, 'deep-research', t('deepResearch.pro.templateLocked'));
								return;
							}
							await updateDeepResearchPreferences(tab.plugin, {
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
							notifyProFeatureLocked(tab.app, 'deep-research', t('deepResearch.pro.templateLocked'));
						});
					}
				});
			if (!isPro) {
				appendProBadge(customTplSetting);
			}

			// 볼트 커스텀 템플릿 폴더 (Pro)
			const customTplFolderSetting = new Setting(advBody)
				.setName(t('deepResearch.settings.customTemplateFolder.name'))
				.setDesc(t('deepResearch.settings.customTemplateFolder.desc'))
				.addText((text) => {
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
				});
			if (!isPro) {
				appendProBadge(customTplFolderSetting);
			}

			// 자동 메타데이터 안내 및 스타터 템플릿 생성 박스
			const guideBox = advBody.createDiv({
				cls: 'lumina-research-tpl-guide setting-item-description',
			});
			guideBox.setCssStyles({
				marginTop: '-6px',
				marginBottom: '8px',
				padding: '8px 10px',
				borderRadius: '6px',
				border: '1px solid var(--background-modifier-border)',
				backgroundColor: 'var(--background-secondary)',
				display: 'flex',
				alignItems: 'center',
				justifyContent: 'space-between',
				flexWrap: 'wrap',
				gap: '8px',
			});

			guideBox.createSpan({
				text: t('deepResearch.settings.customTemplateGuide'),
			});

			if (isPro) {
				const starterBtn = guideBox.createEl('button', {
					text: t('deepResearch.templates.createStarterBtn'),
					type: 'button',
				});
				starterBtn.addEventListener('click', () => {
					starterBtn.disabled = true;
					const latestPrefs = resolveDeepResearchPreferences(tab.plugin.settings);
					const preferredPath = resolveStarterResearchTemplatePath(
						latestPrefs.customTemplateFolder,
						tab.app,
					);
					void createStarterResearchTemplateFile(tab.app, preferredPath)
						.then(async (file) => {
							const slashIdx = file.path.lastIndexOf('/');
							const createdFolder = slashIdx > 0 ? file.path.slice(0, slashIdx) : '';
							await updateDeepResearchPreferences(tab.plugin, {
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
		},
		{ searchKeywords: 'custom template folder starter research markdown' },
	);
}

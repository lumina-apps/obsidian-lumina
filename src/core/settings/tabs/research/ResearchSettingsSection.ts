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
import { RESEARCH_TEMPLATES } from '../../../../features/research/templates/researchTemplates';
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
import { renderAccordionCard } from '../accordionHelper';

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
		return `${latest.defaultScope} · ${latest.defaultDepth} · ${folder}`;
	};

	const { body, updateSummary } = renderAccordionCard(tab, el, {
		id: 'workflow-deep-research',
		cls: 'lumina-research-accordion',
		title: t('deepResearch.settings.heading'),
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

	new Setting(body)
		.setName(t('deepResearch.settings.showRibbonIcon.name'))
		.setDesc(t('deepResearch.settings.showRibbonIcon.desc'))
		.addToggle((toggle) =>
			toggle.setValue(prefs.showRibbonIcon).onChange(async (val) => {
				await updateDeepResearchPreferences(tab.plugin, { showRibbonIcon: val });
				tab.plugin.updateRibbonIcon();
			}),
		);
}

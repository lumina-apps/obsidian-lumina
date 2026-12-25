/**
 * DailyNoteSettingsSection.ts
 *
 * 권한('daily-note')이 활성화된 경우 Workflows 설정 탭에 렌더링되는
 * 데일리노트(AI 브리핑 / 이브닝 랩업 / 주간·월간 회고) 설정 섹션입니다.
 */

import { Setting } from 'obsidian';
import {
	getDailyEligibleLlmProviders,
	resolveDailyNotePreferences,
	updateDailyNotePreferences,
} from '../../../../features/daily/dailyPreferences';
import { t } from '../../../../shared/locales/helpers';
import { PROVIDER_LABELS } from '../../../../shared/types/settings.types';
import { parseProviderModelValue, toProviderModelValue } from '../../../../shared/utils/modelUtils';
import { notifyProFeatureLocked } from '../../../../shared/utils/proUpgradeModal';
import { getDailyNotePath, resolveDailyNoteConfig } from '../../../vault/dailyNoteService';
import { canUseFeature, canUseProFeature } from '../../../store/entitlementStore';
import type { LuminaSettingTab } from '../../settingTab';
import { renderAccordionCard, renderAdvancedDetails } from '../accordionHelper';

function appendProBadge(setting: Setting): void {
	setting.nameEl.createSpan({ text: 'PRO', cls: 'lumina-pro-badge-inline' });
}

/**
 * Daily Note 설정 섹션을 아코디언 카드로 렌더링합니다.
 */
export function renderDailyNoteSettingsSection(tab: LuminaSettingTab, el: HTMLElement): void {
	if (!canUseFeature('daily-note')) return;

	const isPro = canUseProFeature('daily-note');
	const prefs = resolveDailyNotePreferences(tab.plugin.settings);

	const buildSummary = (): string => {
		const latest = resolveDailyNotePreferences(tab.plugin.settings);
		const folder = latest.rollupOutputFolder || '/';
		return `${latest.briefingLookbackDays}d · ${folder}`;
	};

	const { body, updateSummary } = renderAccordionCard(tab, el, {
		id: 'workflow-daily-note',
		cls: 'lumina-daily-accordion',
		title: t('dailyNote.settings.heading'),
		summary: buildSummary(),
		searchKeywords: 'daily note briefing wrapup rollup periodic journal 데일리 브리핑 랩업 회고',
	});

	// 0. 현재 감지된 데일리노트 출처/경로 읽기 전용 1줄 미리보기
	const detectedPathEl = body.createDiv({ cls: 'lumina-daily-detected-path' });
	detectedPathEl.setCssStyles({ display: 'none' });
	if (tab.app?.vault) {
		void (async () => {
			try {
				const [config, todayPath] = await Promise.all([
					resolveDailyNoteConfig(tab.app),
					getDailyNotePath(tab.app),
				]);
				if (!detectedPathEl.isConnected) return;
				const sourceLabel = config.source === 'daily-notes'
					? t('dailyNote.settings.detectedSourceDailyNotes')
					: config.source === 'periodic-notes'
						? t('dailyNote.settings.detectedSourcePeriodicNotes')
						: t('dailyNote.settings.detectedSourceDefault');
				detectedPathEl.empty();
				detectedPathEl.createSpan({
					text: `${t('dailyNote.settings.detectedPathLabel')}: ${sourceLabel} · `,
				});
				detectedPathEl.createEl('code', { text: todayPath });
				detectedPathEl.setCssStyles({ display: '' });
			} catch {
				// 감지 실패 시 설정 UI 렌더링을 방해하지 않고 숨김 유지
			}
		})();
	}

	// 1. 모닝 브리핑 참조 일수
	new Setting(body)
		.setName(t('dailyNote.settings.lookbackDays.name'))
		.setDesc(t('dailyNote.settings.lookbackDays.desc'))
		.addSlider((slider) => {
			slider
				.setLimits(1, 14, 1)
				.setValue(prefs.briefingLookbackDays)
				.setDynamicTooltip()
				.onChange(async (val) => {
					await updateDailyNotePreferences(tab.plugin, { briefingLookbackDays: val });
					updateSummary(buildSummary());
				});
		});

	// 2. AI Memory 포함 토글
	new Setting(body)
		.setName(t('dailyNote.settings.includeMemory.name'))
		.setDesc(t('dailyNote.settings.includeMemory.desc'))
		.addToggle((toggle) => {
			toggle.setValue(prefs.includeMemoryInBriefing).onChange(async (val) => {
				await updateDailyNotePreferences(tab.plugin, { includeMemoryInBriefing: val });
			});
		});

	// 3. 회고 저장 폴더
	new Setting(body)
		.setName(t('dailyNote.settings.rollupFolder.name'))
		.setDesc(t('dailyNote.settings.rollupFolder.desc'))
		.addText((text) => {
			text
				.setPlaceholder(t('dailyNote.settings.rollupFolder.placeholder'))
				.setValue(prefs.rollupOutputFolder)
				.onChange(async (val) => {
					await updateDailyNotePreferences(tab.plugin, { rollupOutputFolder: val.trim() });
					updateSummary(buildSummary());
				});
		});

	// 4. 고급 설정 아코디언
	renderAdvancedDetails(
		tab,
		body,
		'workflow-daily-note-advanced',
		(advBody) => {
			// 모닝 브리핑 삽입 헤딩 (선택)
			new Setting(advBody)
				.setName(t('dailyNote.settings.briefingHeading.name'))
				.setDesc(t('dailyNote.settings.briefingHeading.desc'))
				.addText((text) => {
					text
						.setPlaceholder(t('dailyNote.settings.briefingHeading.placeholder'))
						.setValue(prefs.briefingHeading)
						.onChange(async (val) => {
							await updateDailyNotePreferences(tab.plugin, { briefingHeading: val.trim() });
						});
				});

			// 이브닝 랩업 삽입 헤딩 (선택)
			new Setting(advBody)
				.setName(t('dailyNote.settings.wrapupHeading.name'))
				.setDesc(t('dailyNote.settings.wrapupHeading.desc'))
				.addText((text) => {
					text
						.setPlaceholder(t('dailyNote.settings.wrapupHeading.placeholder'))
						.setValue(prefs.wrapupHeading)
						.onChange(async (val) => {
							await updateDailyNotePreferences(tab.plugin, { wrapupHeading: val.trim() });
						});
				});

			new Setting(advBody)
				.setName(t('dailyNote.settings.maxRecentNotes.name'))
				.setDesc(t('dailyNote.settings.maxRecentNotes.desc'))
				.addSlider((slider) => {
					slider
						.setLimits(1, 30, 1)
						.setValue(prefs.maxRecentNotes)
						.setDynamicTooltip()
						.onChange(async (val) => {
							await updateDailyNotePreferences(tab.plugin, { maxRecentNotes: val });
						});
				});

			const eligible = getDailyEligibleLlmProviders(tab.plugin.settings.connections.providers);
			new Setting(advBody)
				.setName(t('dailyNote.settings.llmModel.name'))
				.setDesc(t('dailyNote.settings.llmModel.desc'))
				.addDropdown((dd) => {
					dd.addOption('', t('dailyNote.settings.llmModel.autoOption'));
					for (const prov of eligible) {
						const provLabel = PROVIDER_LABELS[prov.type] ?? prov.type;
						for (const model of prov.availableModels) {
							dd.addOption(
								toProviderModelValue(prov.id, model),
								`${provLabel} · ${model}`,
							);
						}
					}
					const currentVal = prefs.llmProviderId && prefs.llmModelId
						? toProviderModelValue(prefs.llmProviderId, prefs.llmModelId)
						: '';
					dd.setValue(currentVal).onChange(async (val) => {
						if (!val) {
							await updateDailyNotePreferences(tab.plugin, { llmProviderId: '', llmModelId: '' });
							return;
						}
						const parsed = parseProviderModelValue(val);
						await updateDailyNotePreferences(tab.plugin, {
							llmProviderId: parsed?.providerId ?? '',
							llmModelId: parsed?.modelId ?? '',
						});
					});
				});

			const briefingTplSetting = new Setting(advBody)
				.setName(t('dailyNote.settings.customBriefingTemplate.name'))
				.setDesc(t('dailyNote.settings.customBriefingTemplate.desc'))
				.addText((text) => {
					text
						.setPlaceholder('Templates/Briefing.md')
						.setValue(isPro ? prefs.customBriefingTemplatePath : '')
						.onChange(async (val) => {
							if (!isPro) {
								text.setValue('');
								notifyProFeatureLocked(tab.app, 'daily-note', t('dailyNote.settings.proTemplateLocked'));
								return;
							}
							await updateDailyNotePreferences(tab.plugin, {
								customBriefingTemplatePath: val.trim(),
							});
						});
					if (!isPro) {
						text.inputEl.readOnly = true;
						text.inputEl.addEventListener('click', () => {
							notifyProFeatureLocked(tab.app, 'daily-note', t('dailyNote.settings.proTemplateLocked'));
						});
					}
				});
			if (!isPro) appendProBadge(briefingTplSetting);

			const rollupTplSetting = new Setting(advBody)
				.setName(t('dailyNote.settings.customRollupTemplate.name'))
				.setDesc(t('dailyNote.settings.customRollupTemplate.desc'))
				.addText((text) => {
					text
						.setPlaceholder('Templates/WeeklyRollup.md')
						.setValue(isPro ? prefs.customRollupTemplatePath : '')
						.onChange(async (val) => {
							if (!isPro) {
								text.setValue('');
								notifyProFeatureLocked(tab.app, 'daily-note', t('dailyNote.settings.proTemplateLocked'));
								return;
							}
							await updateDailyNotePreferences(tab.plugin, {
								customRollupTemplatePath: val.trim(),
							});
						});
					if (!isPro) {
						text.inputEl.readOnly = true;
						text.inputEl.addEventListener('click', () => {
							notifyProFeatureLocked(tab.app, 'daily-note', t('dailyNote.settings.proTemplateLocked'));
						});
					}
				});
			if (!isPro) appendProBadge(rollupTplSetting);
		},
		{ searchKeywords: 'heading section recent notes model custom template briefing wrapup rollup 헤딩 소제목' },
	);
}

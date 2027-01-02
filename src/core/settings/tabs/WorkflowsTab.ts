/**
 * WorkflowsTab.ts — 워크플로우(Voice-to-Note, Source-to-Note, Canvas 시각화, 자동 프론트매터) 설정 탭
 */

import { Setting, SliderComponent, TextComponent } from 'obsidian';
import type { LuminaSettingTab } from '../settingTab';
import { t } from '../../../shared/locales/helpers';
import { createFeatureCard } from '../../../shared/utils/settingHelpers';
import { canUseFeature } from '../../store/entitlementStore';
import { renderVoiceSettingsSection } from './voice/VoiceSettingsSection';
import { renderCaptureSettingsSection } from './capture/CaptureSettingsSection';
import { renderResearchSettingsSection } from './research/ResearchSettingsSection';
import { renderDailyNoteSettingsSection } from './daily/DailyNoteSettingsSection';
import { renderAccordionCard, renderAdvancedDetails } from './accordionHelper';

/**
 * 워크플로우 탭 전체를 렌더링합니다.
 */
export function renderWorkflowsTab(tab: LuminaSettingTab, el: HTMLElement): void {
	const s = tab.plugin.settings.misc;
	const cs = tab.plugin.settings.canvas;

	// ── Smart Voice-to-Note ────────────────────────────────────────────────
	if (canUseFeature('voice-note')) {
		renderVoiceSettingsSection(tab, el);
	}

	// ── Source-to-Note ─────────────────────────────────────────────────────
	if (canUseFeature('source-capture')) {
		renderCaptureSettingsSection(tab, el);
	}

	// ── Deep Research ──────────────────────────────────────────────────────
	if (canUseFeature('deep-research')) {
		renderResearchSettingsSection(tab, el);
	}

	// ── Daily Note AI 루틴 ─────────────────────────────────────────────────
	if (canUseFeature('daily-note')) {
		renderDailyNoteSettingsSection(tab, el);
	}

	// ── Canvas 시각화 아코디언 카드 ────────────────────────────────────────
	const buildCanvasSummary = (): string => {
		const layoutLabel = cs.layout === 'tree'
			? t('canvas.settings.layout.tree')
			: t('canvas.settings.layout.radial');
		return `${layoutLabel} · depth ${cs.depth} · ${cs.outputPath || 'canvasVisualize'}`;
	};
	const { body: canvasBody, updateSummary: updateCanvasSummary } = renderAccordionCard(tab, el, {
		id: 'workflow-canvas',
		cls: 'lumina-canvas-accordion',
		title: t('canvas.menuItem'),
		summary: buildCanvasSummary(),
		searchKeywords: 'canvas graph visualize radial tree',
	});

	new Setting(canvasBody)
		.setName(t('canvas.settings.outputPath.name'))
		.setDesc(t('canvas.settings.outputPath.desc'))
		.addText(text => {
			text
				.setPlaceholder('canvasVisualize')
				.setValue(cs.outputPath)
				.onChange(async (val) => {
					cs.outputPath = val.trim() || 'canvasVisualize';
					updateCanvasSummary(buildCanvasSummary());
					await tab.saveAndSync();
				});
		});

	new Setting(canvasBody)
		.setName(t('canvas.settings.layout.name'))
		.setDesc(t('canvas.settings.layout.desc'))
		.addDropdown(dd => {
			dd.addOption('radial', t('canvas.settings.layout.radial'));
			dd.addOption('tree', t('canvas.settings.layout.tree'));
			dd.setValue(cs.layout).onChange(async (val) => {
				cs.layout = val as 'radial' | 'tree';
				updateCanvasSummary(buildCanvasSummary());
				await tab.saveAndSync();
			});
		});

	let depthSlider: SliderComponent;
	let depthText: TextComponent;
	new Setting(canvasBody)
		.setName(t('canvas.settings.depth.name'))
		.setDesc(t('canvas.settings.depth.desc'))
		.addSlider(slider => {
			depthSlider = slider;
			slider
				.setLimits(1, 5, 1)
				.setValue(cs.depth)
				.onChange(async (val) => {
					cs.depth = val;
					depthText.setValue(val.toString());
					updateCanvasSummary(buildCanvasSummary());
					await tab.saveAndSync();
				});
		})
		.addText(text => {
			depthText = text;
			text
				.setValue(cs.depth.toString())
				.onChange(async (val) => {
					const num = parseInt(val, 10);
					if (!isNaN(num) && num >= 1 && num <= 5) {
						cs.depth = num;
						depthSlider.setValue(num);
						updateCanvasSummary(buildCanvasSummary());
						await tab.saveAndSync();
					}
				});
			text.inputEl.type = 'number';
			text.inputEl.addClass('lumina-slider-number', 'lumina-slider-number--compact');
		});

	new Setting(canvasBody)
		.setName(t('canvas.settings.showFolderGroups.name'))
		.setDesc(t('canvas.settings.showFolderGroups.desc'))
		.addToggle(toggle => {
			toggle.setValue(cs.showFolderGroups).onChange(async (val) => {
				cs.showFolderGroups = val;
				await tab.saveAndSync();
			});
		});

	renderAdvancedDetails(
		tab,
		canvasBody,
		'workflow-canvas-advanced',
		(advBody) => {
			new Setting(advBody)
				.setName(t('canvas.settings.bidirectional.name'))
				.setDesc(t('canvas.settings.bidirectional.desc'))
				.addToggle(toggle => {
					toggle.setValue(cs.bidirectional).onChange(async (val) => {
						cs.bidirectional = val;
						await tab.saveAndSync();
					});
				});

			new Setting(advBody)
				.setName(t('canvas.settings.includeAttachments.name'))
				.setDesc(t('canvas.settings.includeAttachments.desc'))
				.addToggle(toggle => {
					toggle.setValue(cs.includeAttachments).onChange(async (val) => {
						cs.includeAttachments = val;
						await tab.saveAndSync();
					});
				});

			let maxNodesSlider: SliderComponent;
			let maxNodesText: TextComponent;
			new Setting(advBody)
				.setName(t('canvas.settings.maxNodes.name'))
				.setDesc(t('canvas.settings.maxNodes.desc'))
				.addSlider(slider => {
					maxNodesSlider = slider;
					slider
						.setLimits(20, 500, 10)
						.setValue(cs.maxNodes)
						.onChange(async (val) => {
							cs.maxNodes = val;
							maxNodesText.setValue(val.toString());
							await tab.saveAndSync();
						});
				})
				.addText(text => {
					maxNodesText = text;
					text
						.setValue(cs.maxNodes.toString())
						.onChange(async (val) => {
							const num = parseInt(val, 10);
							if (!isNaN(num) && num >= 20 && num <= 500) {
								cs.maxNodes = num;
								maxNodesSlider.setValue(num);
								await tab.saveAndSync();
							}
						});
					text.inputEl.type = 'number';
					text.inputEl.addClass('lumina-slider-number');
				});

			let folderDepthSlider: SliderComponent;
			let folderDepthText: TextComponent;
			new Setting(advBody)
				.setName(t('canvas.settings.folderDepth.name'))
				.setDesc(t('canvas.settings.folderDepth.desc'))
				.addSlider(slider => {
					folderDepthSlider = slider;
					slider
						.setLimits(0, 3, 1)
						.setValue(cs.folderDepth)
						.onChange(async (val) => {
							cs.folderDepth = val;
							folderDepthText.setValue(val.toString());
							await tab.saveAndSync();
						});
				})
				.addText(text => {
					folderDepthText = text;
					text
						.setValue(cs.folderDepth.toString())
						.onChange(async (val) => {
							const num = parseInt(val, 10);
							if (!isNaN(num) && num >= 0 && num <= 3) {
								cs.folderDepth = num;
								folderDepthSlider.setValue(num);
								await tab.saveAndSync();
							}
						});
					text.inputEl.type = 'number';
					text.inputEl.addClass('lumina-slider-number', 'lumina-slider-number--compact');
				});
		},
		{ searchKeywords: 'bidirectional attachments max nodes folder depth' },
	);

	// ── 자동 프론트매터 ───────────────────────────────────────────────────
	const frontmatterCard = createFeatureCard(el, s.autoFrontmatter);

	new Setting(frontmatterCard)
		.setName(t('settings.misc.frontmatter.name'))
		.setDesc(t('settings.misc.frontmatter.desc'))
		.addToggle(toggle => {
			toggle.setValue(s.autoFrontmatter).onChange(async (val) => {
				s.autoFrontmatter = val;
				frontmatterCard.classList.toggle('is-active', val);
				await tab.saveAndSync();

				if (val) {
					tab.plugin.frontmatterManager.registerEvents();
				} else {
					tab.plugin.frontmatterManager.clearEvents();
				}
			});
		});

	new Setting(frontmatterCard)
		.setName(t('settings.misc.frontmatterStrictTags.name'))
		.setDesc(t('settings.misc.frontmatterStrictTags.desc'))
		.addToggle(toggle => {
			toggle.setValue(Boolean(s.autoFrontmatterStrictTags)).onChange(async (val) => {
				s.autoFrontmatterStrictTags = val;
				await tab.saveAndSync();
			});
		});
}

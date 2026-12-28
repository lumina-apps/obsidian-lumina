/**
 * DailyNoteSettingsSection.ts
 *
 * 권한('daily-note')이 활성화된 경우 Workflows 설정 탭에 렌더링되는
 * 데일리노트(AI 브리핑 / 이브닝 랩업 / 주간·월간 회고) 설정 섹션입니다.
 */

import { Notice, Setting, type TextComponent } from 'obsidian';
import {
	resolveDailyNotePreferences,
	updateDailyNotePreferences,
} from '../../../../features/daily/dailyPreferences';
import {
	createStarterDailyTemplateFile,
	getDailyTemplatePrefKey,
	validateDailyTemplatePath,
} from '../../../../features/daily/dailyTemplates';
import { debugLogger } from '../../../../shared/debugLogger';
import { t } from '../../../../shared/locales/helpers';
import type { DailyTemplateKind } from '../../../../shared/types/daily.types';
import { PROVIDER_LABELS } from '../../../../shared/types/settings.types';
import { normalizeError } from '../../../../shared/utils/errorUtils';
import { parseProviderModelValue, toProviderModelValue } from '../../../../shared/utils/modelUtils';
import { notifyProFeatureLocked } from '../../../../shared/utils/proUpgradeModal';
import { VaultFolderSuggestModal } from '../../../../shared/utils/vaultFolderSuggestModal';
import { VaultMarkdownSuggestModal } from '../../../../shared/utils/vaultMarkdownSuggestModal';
import {
	DEFAULT_DAILY_EVENING_STARTER_BASENAME,
	DEFAULT_DAILY_MORNING_STARTER_BASENAME,
	DEFAULT_DAILY_ROLLUP_STARTER_BASENAME,
	DEFAULT_DAILY_TEMPLATE_FOLDER,
} from '../../../../shared/utils/vaultTemplateUtils';
import {
	resolveDailyNoteConfig,
	resolveDailyNotePathFromConfig,
} from '../../../vault/dailyNoteService';
import { getBatchEligibleProviders } from '../../../vault/vaultLlmHelper';
import { canUseFeature, canUseProFeature } from '../../../store/entitlementStore';
import type { LuminaSettingTab } from '../../settingTab';
import { renderAccordionCard, renderAdvancedDetails } from '../accordionHelper';

function appendProBadge(setting: Setting): void {
	setting.nameEl.createSpan({ text: 'PRO', cls: 'lumina-pro-badge-inline' });
}

/**
 * 현재 감지된 데일리노트 출처/경로 읽기 전용 1줄 미리보기를 렌더링합니다.
 * config를 1회만 읽어 경로까지 계산합니다.
 */
function renderDetectedPathPreview(tab: LuminaSettingTab, body: HTMLElement): void {
	const detectedPathEl = body.createDiv({ cls: 'lumina-daily-detected-path is-hidden' });
	if (!tab.app?.vault) return;

	void (async () => {
		try {
			const config = await resolveDailyNoteConfig(tab.app);
			const todayPath = resolveDailyNotePathFromConfig(config);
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
			detectedPathEl.removeClass('is-hidden');
		} catch {
			// 감지 실패 시 설정 UI 렌더링을 방해하지 않고 숨김 유지
		}
	})();
}

/**
 * 개별 커스텀 데일리노트 템플릿(.md) 경로 입력·선택·상태 표시 행을 렌더링합니다.
 */
function renderCustomTemplateSetting(
	tab: LuminaSettingTab,
	advBody: HTMLElement,
	isPro: boolean,
	opts: {
		kind: DailyTemplateKind;
		name: string;
		desc: string;
		placeholder: string;
		initialValue: string;
	},
): void {
	const prefKey = getDailyTemplatePrefKey(opts.kind);
	const statusEl = advBody.createDiv({
		cls: 'lumina-daily-tpl-status setting-item-description is-hidden',
	});

	const updateStatus = (rawPath: string): void => {
		if (!isPro || !tab.app?.vault) {
			statusEl.addClass('is-hidden');
			statusEl.removeClass('is-warning');
			statusEl.removeClass('is-valid');
			statusEl.empty();
			return;
		}
		const result = validateDailyTemplatePath(tab.app, rawPath);
		if (result.status === 'empty') {
			statusEl.addClass('is-hidden');
			statusEl.removeClass('is-warning');
			statusEl.removeClass('is-valid');
			statusEl.empty();
			return;
		}
		statusEl.removeClass('is-hidden');
		if (result.status === 'valid') {
			statusEl.removeClass('is-warning');
			statusEl.addClass('is-valid');
			statusEl.setText(t('dailyNote.settings.customTemplateStatusValid'));
		} else if (result.status === 'invalid-path') {
			statusEl.removeClass('is-valid');
			statusEl.addClass('is-warning');
			statusEl.setText(t('dailyNote.settings.customTemplateStatusInvalid'));
		} else {
			statusEl.removeClass('is-valid');
			statusEl.addClass('is-warning');
			statusEl.setText(t('dailyNote.settings.customTemplateStatusMissing'));
		}
	};

	let textRef: TextComponent | null = null;
	const setting = new Setting(advBody)
		.setName(opts.name)
		.setDesc(opts.desc)
		.addText((text) => {
			textRef = text;
			text
				.setPlaceholder(opts.placeholder)
				.setValue(isPro ? opts.initialValue : '')
				.onChange(async (val) => {
					if (!isPro) {
						text.setValue('');
						notifyProFeatureLocked(tab.app, 'daily-note', t('dailyNote.settings.proTemplateLocked'));
						return;
					}
					const trimmed = val.trim();
					await updateDailyNotePreferences(tab.plugin, { [prefKey]: trimmed });
					updateStatus(trimmed);
				});
			if (!isPro) {
				text.inputEl.readOnly = true;
				text.inputEl.classList.add('is-locked');
				// 모바일에서 잠긴 입력창을 탭했을 때 가상 키보드가 올라오지 않도록 즉시 포커스를 해제한다
				text.inputEl.addEventListener('focus', () => {
					text.inputEl.blur();
				});
				text.inputEl.addEventListener('click', () => {
					notifyProFeatureLocked(tab.app, 'daily-note', t('dailyNote.settings.proTemplateLocked'));
				});
			}
		})
		.addButton((btn) => {
			btn
				.setButtonText(t('dailyNote.templates.pickBtn'))
				.setTooltip(t('dailyNote.templates.pickPlaceholder'))
				.onClick(() => {
					if (!isPro) {
						notifyProFeatureLocked(tab.app, 'daily-note', t('dailyNote.settings.proTemplateLocked'));
						return;
					}
					if (!tab.app?.vault) return;
					new VaultMarkdownSuggestModal(
						tab.app,
						t('dailyNote.templates.pickPlaceholder'),
						(file) => {
							textRef?.setValue(file.path);
							updateStatus(file.path);
							void updateDailyNotePreferences(tab.plugin, { [prefKey]: file.path });
						},
					).open();
				});
		});
	setting.settingEl.dataset.dailyTemplateKind = opts.kind;
	// Setting DOM이 생성된 직후 상태 행을 입력창 바로 아래에 배치한다
	setting.settingEl.insertAdjacentElement('afterend', statusEl);
	if (!isPro) appendProBadge(setting);
	updateStatus(opts.initialValue);
}

/**
 * 커스텀 템플릿 작성 규칙 안내 및 스타터 템플릿 3종 생성 박스를 렌더링합니다.
 */
function renderStarterTemplateGuide(
	tab: LuminaSettingTab,
	advBody: HTMLElement,
	isPro: boolean,
): void {
	if (!isPro) return;

	const guideBox = advBody.createDiv({
		cls: 'lumina-daily-tpl-guide setting-item-description',
	});
	guideBox.createSpan({
		text: t('dailyNote.settings.customTemplateGuide'),
	});

	const starterRow = guideBox.createDiv({ cls: 'lumina-daily-tpl-guide__actions' });
	const addStarterBtn = (kind: DailyTemplateKind, label: string): void => {
		const starterBtn = starterRow.createEl('button', {
			text: label,
			type: 'button',
			cls: 'lumina-daily-tpl-starter-btn',
		});
		starterBtn.dataset.dailyStarterKind = kind;
		starterBtn.addEventListener('click', () => {
			if (!tab.app?.vault) return;
			starterBtn.disabled = true;
			void createStarterDailyTemplateFile(tab.app, kind)
				.then(async (file) => {
					await updateDailyNotePreferences(tab.plugin, {
						[getDailyTemplatePrefKey(kind)]: file.path,
					});
					new Notice(t('dailyNote.settings.starterCreatedNotice', { path: file.path }));
					tab.refreshDisplay();
				})
				.catch((err) => {
					const norm = normalizeError(err, String(err));
					debugLogger.logError('daily-note', norm);
					new Notice(norm.message);
				})
				.finally(() => {
					starterBtn.disabled = false;
				});
		});
	};

	addStarterBtn('morning', t('dailyNote.settings.createMorningStarterBtn'));
	addStarterBtn('evening', t('dailyNote.settings.createEveningStarterBtn'));
	addStarterBtn('rollup', t('dailyNote.settings.createRollupStarterBtn'));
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

	// ── 1. 저장 위치 (Where) ──────────────────────────────────────────────
	renderDetectedPathPreview(tab, body);

	// 회고 저장 폴더 (직접 입력 + 볼트 폴더 선택기)
	let folderTextRef: TextComponent | null = null;
	new Setting(body)
		.setName(t('dailyNote.settings.rollupFolder.name'))
		.setDesc(t('dailyNote.settings.rollupFolder.desc'))
		.addText((text) => {
			folderTextRef = text;
			text
				.setPlaceholder(t('dailyNote.settings.rollupFolder.placeholder'))
				.setValue(prefs.rollupOutputFolder)
				.onChange(async (val) => {
					await updateDailyNotePreferences(tab.plugin, { rollupOutputFolder: val.trim() });
					updateSummary(buildSummary());
				});
		})
		.addButton((btn) => {
			btn
				.setButtonText(t('dailyNote.templates.pickBtn'))
				.setTooltip(t('dailyNote.settings.rollupFolder.pickPlaceholder'))
				.onClick(() => {
					if (!tab.app?.vault) return;
					new VaultFolderSuggestModal(
						tab.app,
						t('dailyNote.settings.rollupFolder.pickPlaceholder'),
						(folder) => {
							folderTextRef?.setValue(folder);
							void updateDailyNotePreferences(tab.plugin, { rollupOutputFolder: folder }).then(() => {
								updateSummary(buildSummary());
							});
						},
					).open();
				});
		});

	// ── 3. 핵심 동작 (How) ────────────────────────────────────────────────
	// 모닝 브리핑 참조 일수
	new Setting(body)
		.setName(t('dailyNote.settings.lookbackDays.name'))
		.setDesc(t('dailyNote.settings.lookbackDays.desc'))
		.addSlider((slider) => {
			slider
				.setLimits(1, 14, 1)
				.setValue(prefs.briefingLookbackDays)
				.onChange(async (val) => {
					await updateDailyNotePreferences(tab.plugin, { briefingLookbackDays: val });
					updateSummary(buildSummary());
				});
		});

	// AI Memory 포함 토글
	new Setting(body)
		.setName(t('dailyNote.settings.includeMemory.name'))
		.setDesc(t('dailyNote.settings.includeMemory.desc'))
		.addToggle((toggle) => {
			toggle.setValue(prefs.includeMemoryInBriefing).onChange(async (val) => {
				await updateDailyNotePreferences(tab.plugin, { includeMemoryInBriefing: val });
			});
		});

	// ── 4. AI / 엔진 (Engine) ─────────────────────────────────────────────
	const eligible = getBatchEligibleProviders(tab.plugin.settings.connections.providers);
	new Setting(body)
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

	// ── 고급 설정 아코디언 ────────────────────────────────────────────────
	const renderHeadingSetting = (
		advBody: HTMLElement,
		prefKey: 'briefingHeading' | 'wrapupHeading',
		name: string,
		desc: string,
		placeholder: string,
		initialValue: string,
	): void => {
		const warningEl = advBody.createDiv({
			cls: 'lumina-daily-heading-warning setting-item-description is-warning is-hidden',
		});
		const updateHeadingWarning = (val: string): void => {
			if (val.includes('>')) {
				warningEl.setText(t('dailyNote.settings.hierarchicalHeadingWarning'));
				warningEl.removeClass('is-hidden');
			} else {
				warningEl.setText('');
				warningEl.addClass('is-hidden');
			}
		};

		const setting = new Setting(advBody)
			.setName(name)
			.setDesc(desc)
			.addText((text) => {
				text
					.setPlaceholder(placeholder)
					.setValue(initialValue)
					.onChange(async (val) => {
						const trimmed = val.trim();
						await updateDailyNotePreferences(tab.plugin, { [prefKey]: trimmed });
						updateHeadingWarning(trimmed);
					});
			});
		setting.settingEl.insertAdjacentElement('afterend', warningEl);
		updateHeadingWarning(initialValue);
	};

	renderAdvancedDetails(
		tab,
		body,
		'workflow-daily-note-advanced',
		(advBody) => {
			// ── 1. 커스텀 템플릿 그룹 ──────────────────────────────────────
			renderCustomTemplateSetting(tab, advBody, isPro, {
				kind: 'morning',
				name: t('dailyNote.settings.customBriefingTemplate.name'),
				desc: t('dailyNote.settings.customBriefingTemplate.desc'),
				placeholder: `${DEFAULT_DAILY_TEMPLATE_FOLDER}/${DEFAULT_DAILY_MORNING_STARTER_BASENAME}.md`,
				initialValue: prefs.customBriefingTemplatePath,
			});

			renderCustomTemplateSetting(tab, advBody, isPro, {
				kind: 'evening',
				name: t('dailyNote.settings.customWrapupTemplate.name'),
				desc: t('dailyNote.settings.customWrapupTemplate.desc'),
				placeholder: `${DEFAULT_DAILY_TEMPLATE_FOLDER}/${DEFAULT_DAILY_EVENING_STARTER_BASENAME}.md`,
				initialValue: prefs.customWrapupTemplatePath,
			});

			renderCustomTemplateSetting(tab, advBody, isPro, {
				kind: 'rollup',
				name: t('dailyNote.settings.customRollupTemplate.name'),
				desc: t('dailyNote.settings.customRollupTemplate.desc'),
				placeholder: `${DEFAULT_DAILY_TEMPLATE_FOLDER}/${DEFAULT_DAILY_ROLLUP_STARTER_BASENAME}.md`,
				initialValue: prefs.customRollupTemplatePath,
			});

			renderStarterTemplateGuide(tab, advBody, isPro);

			// ── 2. 출력·삽입 세부 옵션 ──────────────────────────────────────
			// 모닝 브리핑 삽입 헤딩 (선택)
			renderHeadingSetting(
				advBody,
				'briefingHeading',
				t('dailyNote.settings.briefingHeading.name'),
				t('dailyNote.settings.briefingHeading.desc'),
				t('dailyNote.settings.briefingHeading.placeholder'),
				prefs.briefingHeading,
			);

			// 이브닝 랩업 삽입 헤딩 (선택)
			renderHeadingSetting(
				advBody,
				'wrapupHeading',
				t('dailyNote.settings.wrapupHeading.name'),
				t('dailyNote.settings.wrapupHeading.desc'),
				t('dailyNote.settings.wrapupHeading.placeholder'),
				prefs.wrapupHeading,
			);

			// ── 3. 엔진·성능·외부 연동 ──────────────────────────────────────
			new Setting(advBody)
				.setName(t('dailyNote.settings.maxRecentNotes.name'))
				.setDesc(t('dailyNote.settings.maxRecentNotes.desc'))
				.addSlider((slider) => {
					slider
						.setLimits(1, 30, 1)
						.setValue(prefs.maxRecentNotes)
						.onChange(async (val) => {
							await updateDailyNotePreferences(tab.plugin, { maxRecentNotes: val });
						});
				});
		},
		{ searchKeywords: 'heading section recent notes model custom template briefing wrapup rollup starter 헤딩 소제목 템플릿 스타터' },
	);
}

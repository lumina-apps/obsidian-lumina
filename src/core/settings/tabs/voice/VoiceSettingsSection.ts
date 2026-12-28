/**
 * VoiceSettingsSection.ts
 *
 * Pro 권한('voice-note')이 활성화된 경우에만 Workflows 설정 탭에 렌더링되는
 * Voice-to-Note 설정 섹션입니다. 미인증 시 DOM 자체를 생성하지 않아 설정 검색에서도 숨겨집니다.
 */

import { Notice, Platform, Setting, TFile, normalizePath, type App, type TextComponent } from 'obsidian';
import {
	createStarterVoiceTemplateFile,
	formatCustomVocabulary,
	getSttCapableProviders,
	getVoiceEligibleLlmProviders,
	getVoicePreferences,
	isFreeVoiceTemplate,
	parseCustomVocabulary,
	resolveEffectiveVoiceTemplate,
	updateVoicePreferences,
} from '../../../../features/voice/voicePreferences';
import { debugLogger } from '../../../../shared/debugLogger';
import { t } from '../../../../shared/locales/helpers';
import { PROVIDER_LABELS } from '../../../../shared/types/settings.types';
import type {
	VoiceAudioStorageMode,
	VoiceMobileCaptureMode,
	VoiceOutputTarget,
	VoiceRecordMode,
	VoiceSttEngineMode,
	VoiceTemplateId,
} from '../../../../shared/types/voice.types';
import { normalizeError } from '../../../../shared/utils/errorUtils';
import { isSensitiveConfigPath } from '../../../../shared/utils/exclusions';
import { parseProviderModelValue, toProviderModelValue } from '../../../../shared/utils/modelUtils';
import { notifyProFeatureLocked } from '../../../../shared/utils/proUpgradeModal';
import { VaultMarkdownSuggestModal } from '../../../../shared/utils/vaultMarkdownSuggestModal';
import { canUseFeature, canUseProFeature } from '../../../store/entitlementStore';
import type { LuminaSettingTab } from '../../settingTab';
import { renderLocalInferenceBackendSetting } from '../webgpuSettingHelper';
import { renderAccordionCard, renderAdvancedDetails } from '../accordionHelper';

function appendProBadge(setting: Setting): void {
	setting.nameEl.createSpan({ text: 'PRO', cls: 'lumina-pro-badge-inline' });
}

/**
 * 볼트 내 음성 커스텀 마크다운(`.md`) 템플릿 경로 상태를 인라인으로 갱신합니다.
 */
function updateVoiceTemplateStatus(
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
 * Voice-to-Note 설정 섹션을 컨테이너에 렌더링합니다.
 * 권한이 비활성 상태면 아무 DOM도 생성하지 않고 즉시 반환합니다.
 */
export function renderVoiceSettingsSection(tab: LuminaSettingTab, el: HTMLElement): void {
	if (!canUseFeature('voice-note')) return;

	const isPro = canUseProFeature('voice-note');
	const prefs = getVoicePreferences(tab.plugin.settings);

	const buildVoiceSummary = (): string => {
		const latest = getVoicePreferences(tab.plugin.settings);
		const sttLabel = latest.sttMode === 'provider'
			? t('voiceNote.settings.sttMode.provider')
			: latest.sttMode === 'local-whisper'
				? t('voiceNote.settings.sttMode.localWhisper')
				: t('voiceNote.settings.sttMode.auto');
		const effective = resolveEffectiveVoiceTemplate(latest.defaultTemplate, isPro);
		const tplKey = effective === 'daily-journal' ? 'dailyJournal' : effective;
		const tplLabel = t(`voiceNote.settings.defaultTemplate.${tplKey}`);
		const storageLabel = latest.audioStorageMode === 'vault'
			? t('voiceNote.settings.audioStorage.vault')
			: t('voiceNote.settings.audioStorage.discard');
		const targetLabel = latest.outputTarget === 'daily-note'
			? t('voiceNote.settings.outputTarget.dailyNote')
			: (latest.noteFolder || '/');
		return `${sttLabel} · ${tplLabel} · ${storageLabel} · ${targetLabel}`;
	};
	const effectiveTpl = resolveEffectiveVoiceTemplate(prefs.defaultTemplate, isPro);

	const { body, updateSummary } = renderAccordionCard(tab, el, {
		id: 'workflow-voice',
		cls: 'lumina-voice-accordion',
		title: t('voiceNote.title'),
		summary: buildVoiceSummary(),
		searchKeywords: 'voice stt whisper audio transcript mic',
	});

	// ── 1. 저장 위치 (Where) ──────────────────────────────────────────────
	// 1-1. 기본 출력 대상 (자동 / 오늘 데일리노트)
	new Setting(body)
		.setName(t('voiceNote.settings.outputTarget.name'))
		.setDesc(t('voiceNote.settings.outputTarget.desc'))
		.addDropdown((dd) => {
			dd.addOption('auto', t('voiceNote.settings.outputTarget.auto'));
			dd.addOption('daily-note', t('voiceNote.settings.outputTarget.dailyNote'));
			dd.setValue(prefs.outputTarget).onChange(async (val) => {
				await updateVoicePreferences(tab.plugin, { outputTarget: val as VoiceOutputTarget });
				updateSummary(buildVoiceSummary());
			});
		});

	// 1-2. 스튜디오 새 노트 저장 폴더 (비우면 볼트 루트)
	new Setting(body)
		.setName(t('voiceNote.settings.noteFolder.name'))
		.setDesc(t('voiceNote.settings.noteFolder.desc'))
		.addText((text) => {
			text
				.setPlaceholder(t('voiceNote.settings.noteFolder.placeholder'))
				.setValue(prefs.noteFolder)
				.onChange(async (val) => {
					await updateVoicePreferences(tab.plugin, {
						noteFolder: val.trim(),
					});
					updateSummary(buildVoiceSummary());
				});
		});

	// 1-3. 오디오 보관 방식 및 저장 폴더 (헤더 요약·볼트 용량과 직결되므로 기본 노출)
	new Setting(body)
		.setName(t('voiceNote.settings.audioStorage.name'))
		.setDesc(t('voiceNote.settings.audioStorage.desc'))
		.addDropdown((dd) => {
			dd.addOption('vault', t('voiceNote.settings.audioStorage.vault'));
			dd.addOption('discard', t('voiceNote.settings.audioStorage.discard'));
			dd.setValue(prefs.audioStorageMode).onChange(async (val) => {
				await updateVoicePreferences(tab.plugin, {
					audioStorageMode: val as VoiceAudioStorageMode,
				});
				tab.refreshDisplay(true);
			});
		});

	if (prefs.audioStorageMode === 'vault') {
		new Setting(body)
			.setName(t('voiceNote.settings.audioFolder.name'))
			.setDesc(t('voiceNote.settings.audioFolder.desc'))
			.addText((text) => {
				text
					.setPlaceholder(t('voiceNote.settings.audioFolder.placeholder'))
					.setValue(prefs.audioFolder)
					.onChange(async (val) => {
						await updateVoicePreferences(tab.plugin, {
							audioFolder: val.trim() || 'Attachments/Voice',
						});
					});
			});
	}

	// ── 2. 출력 형식 (Format) ─────────────────────────────────────────────
	const templateSetting = new Setting(body)
		.setName(t('voiceNote.settings.defaultTemplate.name'))
		.setDesc(t('voiceNote.settings.defaultTemplate.desc'))
		.addDropdown((dd) => {
			dd.addOption('verbatim', t('voiceNote.settings.defaultTemplate.verbatim'));
			dd.addOption('clean', t('voiceNote.settings.defaultTemplate.clean'));
			dd.addOption('daily-journal', t('voiceNote.settings.defaultTemplate.dailyJournal'));
			dd.addOption(
				'meeting',
				`${t('voiceNote.settings.defaultTemplate.meeting')}${!isPro ? ' 🔒 PRO' : ''}`,
			);
			dd.addOption(
				'custom',
				`${t('voiceNote.settings.defaultTemplate.custom')}${!isPro ? ' 🔒 PRO' : ''}`,
			);
			let lastValidTemplate = effectiveTpl;
			dd.setValue(lastValidTemplate).onChange(async (val) => {
				const nextTpl = val as VoiceTemplateId;
				if (!isPro && !isFreeVoiceTemplate(nextTpl)) {
					dd.setValue(lastValidTemplate);
					notifyProFeatureLocked(tab.app, 'voice-note', t('voiceNote.proTemplateNotice'));
					return;
				}
				lastValidTemplate = nextTpl;
				await updateVoicePreferences(tab.plugin, { defaultTemplate: nextTpl });
				updateSummary(buildVoiceSummary());
			});
		});
	if (!isPro) {
		appendProBadge(templateSetting);
	}

	// ── 3. 핵심 동작 (How) ────────────────────────────────────────────────
	new Setting(body)
		.setName(t('voiceNote.settings.recordMode.name'))
		.setDesc(t('voiceNote.settings.recordMode.desc'))
		.addDropdown((dd) => {
			dd.addOption('post-process', t('voiceNote.settings.recordMode.postProcess'));
			dd.addOption('live-insert', t('voiceNote.settings.recordMode.liveInsert'));
			dd.setValue(prefs.recordMode).onChange(async (val) => {
				await updateVoicePreferences(tab.plugin, { recordMode: val as VoiceRecordMode });
			});
		});

	// ── 4. AI / 엔진 (Engine) ─────────────────────────────────────────────
	// 4-1. STT 엔진 모드
	new Setting(body)
		.setName(t('voiceNote.settings.sttMode.name'))
		.setDesc(t('voiceNote.settings.sttMode.desc'))
		.addDropdown((dd) => {
			dd.addOption('auto', t('voiceNote.settings.sttMode.auto'));
			dd.addOption('provider', t('voiceNote.settings.sttMode.provider'));
			if (!Platform.isMobile || prefs.sttMode === 'local-whisper') {
				const label = Platform.isMobile
					? `${t('voiceNote.settings.sttMode.localWhisper')} (Desktop)`
					: t('voiceNote.settings.sttMode.localWhisper');
				dd.addOption('local-whisper', label);
			}
			dd.setValue(prefs.sttMode).onChange(async (val) => {
				await updateVoicePreferences(tab.plugin, { sttMode: val as VoiceSttEngineMode });
				tab.refreshDisplay(true);
			});
		});

	if (Platform.isMobile && prefs.sttMode === 'local-whisper') {
		tab.infoBox(body, t('voiceNote.deferred.localWhisperMobileInfo'), 'warning');
	}

	if (prefs.sttMode === 'provider') {
		const capableProviders = getSttCapableProviders(tab.plugin.settings.connections.providers);
		new Setting(body)
			.setName(t('voiceNote.settings.sttProvider.name'))
			.setDesc(t('voiceNote.settings.sttProvider.desc'))
			.addDropdown((dd) => {
				if (capableProviders.length === 0) {
					dd.addOption('', t('voiceNote.settings.sttProvider.noneAvailable'));
					dd.setValue('');
					dd.setDisabled(true);
				} else {
					for (const prov of capableProviders) {
						dd.addOption(prov.id, `${PROVIDER_LABELS[prov.type] ?? prov.type}`);
					}
					const validVal = capableProviders.some((p) => p.id === prefs.sttProviderId)
						? prefs.sttProviderId
						: capableProviders[0].id;
					dd.setValue(validVal).onChange(async (val) => {
						await updateVoicePreferences(tab.plugin, { sttProviderId: val });
					});
				}
			});
	}

	// 4-2. 노트 정리용 LLM 모델 (BYOK 비용 통제를 위해 무료 티어에서도 개방)
	const llmEligible = getVoiceEligibleLlmProviders(tab.plugin.settings.connections.providers);
	new Setting(body)
		.setName(t('voiceNote.settings.llmModel.name'))
		.setDesc(t('voiceNote.settings.llmModel.desc'))
		.addDropdown((dd) => {
			dd.addOption('', t('voiceNote.settings.llmModel.autoOption'));
			for (const prov of llmEligible) {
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
					await updateVoicePreferences(tab.plugin, { llmProviderId: '', llmModelId: '' });
					return;
				}
				const parsed = parseProviderModelValue(val);
				if (parsed) {
					await updateVoicePreferences(tab.plugin, {
						llmProviderId: parsed.providerId,
						llmModelId: parsed.modelId,
					});
				}
			});
		});

	// ── Voice-to-Note 인라인 고급 설정 ─────────────────────────────────────
	renderAdvancedDetails(
		tab,
		body,
		'workflow-voice-advanced',
		(advBody) => {
			// ── 1. 커스텀 템플릿 그룹 ──────────────────────────────────────
			// 볼트 커스텀 .md 음성 템플릿 경로 (Pro)
			const customTplStatusEl = advBody.createDiv({
				cls: 'lumina-daily-tpl-status setting-item-description is-hidden',
			});
			let customTplText: TextComponent | null = null;
			const customTemplateSetting = new Setting(advBody)
				.setClass('lumina-setting-full-width-control')
				.setName(t('voiceNote.settings.customTemplatePath.name'))
				.setDesc(t('voiceNote.settings.customTemplatePath.desc'))
				.addText((text) => {
					customTplText = text;
					text
						.setPlaceholder(t('voiceNote.settings.customTemplatePath.placeholder'))
						.setValue(isPro ? prefs.customTemplatePath : '')
						.onChange(async (val) => {
							if (!isPro) {
								text.setValue('');
								notifyProFeatureLocked(tab.app, 'voice-note', t('voiceNote.proTemplateNotice'));
								return;
							}
							const trimmed = val.trim();
							await updateVoicePreferences(tab.plugin, {
								customTemplatePath: trimmed,
							});
							updateVoiceTemplateStatus(tab.app, customTplStatusEl, isPro, trimmed);
						});
					if (!isPro) {
						text.inputEl.readOnly = true;
						text.inputEl.classList.add('is-locked');
						// 모바일에서 잠긴 입력창을 탭했을 때 가상 키보드가 올라오지 않도록 즉시 포커스를 해제한다
						text.inputEl.addEventListener('focus', () => {
							text.inputEl.blur();
						});
						text.inputEl.addEventListener('click', () => {
							notifyProFeatureLocked(tab.app, 'voice-note', t('voiceNote.proTemplateNotice'));
						});
					}
				})
				.addButton((btn) => {
					btn
						.setButtonText(t('voiceNote.customTemplate.pickBtn'))
						.setTooltip(t('voiceNote.customTemplate.pickPlaceholder'))
						.onClick(() => {
							if (!isPro) {
								notifyProFeatureLocked(tab.app, 'voice-note', t('voiceNote.proTemplateNotice'));
								return;
							}
							new VaultMarkdownSuggestModal(
								tab.app,
								t('voiceNote.customTemplate.pickPlaceholder'),
								(file) => {
									customTplText?.setValue(file.path);
									updateVoiceTemplateStatus(tab.app, customTplStatusEl, isPro, file.path);
									void updateVoicePreferences(tab.plugin, {
										customTemplatePath: file.path,
									});
								},
							).open();
						});
				})
				.addButton((btn) => {
					btn
						.setButtonText(t('voiceNote.customTemplate.createStarterShortBtn'))
						.setTooltip(t('voiceNote.customTemplate.createStarterBtn'))
						.onClick(() => {
							if (!isPro) {
								notifyProFeatureLocked(tab.app, 'voice-note', t('voiceNote.proTemplateNotice'));
								return;
							}
							btn.setDisabled(true);
							void createStarterVoiceTemplateFile(tab.app)
								.then(async (created) => {
									customTplText?.setValue(created.path);
									updateVoiceTemplateStatus(tab.app, customTplStatusEl, isPro, created.path);
									await updateVoicePreferences(tab.plugin, {
										customTemplatePath: created.path,
									});
									new Notice(
										t('voiceNote.customTemplate.starterCreatedNotice', {
											path: created.path,
										}),
									);
								})
								.catch((err: unknown) => {
									const normalized = normalizeError(err, String(err));
									debugLogger.logError('voice', normalized);
									new Notice(normalized.message);
								})
								.finally(() => {
									btn.setDisabled(false);
								});
						});
				});
			customTemplateSetting.settingEl.insertAdjacentElement('afterend', customTplStatusEl);
			if (!isPro) {
				appendProBadge(customTemplateSetting);
			}
			updateVoiceTemplateStatus(tab.app, customTplStatusEl, isPro, prefs.customTemplatePath);

			// ── 2. 출력·삽입 세부 옵션 ──────────────────────────────────────
			// 데일리노트 삽입 헤딩
			new Setting(advBody)
				.setName(t('voiceNote.settings.dailyNoteHeading.name'))
				.setDesc(t('voiceNote.settings.dailyNoteHeading.desc'))
				.addText((text) => {
					text
						.setPlaceholder(t('voiceNote.settings.dailyNoteHeading.placeholder'))
						.setValue(prefs.dailyNoteHeading)
						.onChange(async (val) => {
							await updateVoicePreferences(tab.plugin, { dailyNoteHeading: val.trim() });
						});
				});

			// 자동 위키링크([[...]])
			const wikiLinkSetting = new Setting(advBody)
				.setName(t('voiceNote.settings.autoWikiLink.name'))
				.setDesc(t('voiceNote.settings.autoWikiLink.desc'))
				.addToggle((toggle) => {
					toggle.setValue(isPro ? prefs.autoWikiLink : false).onChange(async (val) => {
						if (!isPro) {
							if (val) {
								toggle.setValue(false);
								notifyProFeatureLocked(tab.app, 'voice-note', t('voiceNote.proSettingNotice'));
							}
							return;
						}
						await updateVoicePreferences(tab.plugin, { autoWikiLink: val });
					});
				});
			if (!isPro) {
				appendProBadge(wikiLinkSetting);
			}

			// 원본 스크립트 접기 콜아웃 포함
			new Setting(advBody)
				.setName(t('voiceNote.settings.includeRawTranscript.name'))
				.setDesc(t('voiceNote.settings.includeRawTranscript.desc'))
				.addToggle((toggle) => {
					toggle.setValue(prefs.includeRawTranscript).onChange(async (val) => {
						await updateVoicePreferences(tab.plugin, { includeRawTranscript: val });
					});
				});

			// ── 3. 엔진·성능·외부 연동 ──────────────────────────────────────
			// 모바일 녹음 캡처 방식 (자동 / 항상 저장 후 데스크톱에서 변환)
			new Setting(advBody)
				.setName(t('voiceNote.settings.mobileCaptureMode.name'))
				.setDesc(t('voiceNote.settings.mobileCaptureMode.desc'))
				.addDropdown((dd) => {
					dd.addOption('auto', t('voiceNote.settings.mobileCaptureMode.auto'));
					dd.addOption('defer-to-desktop', t('voiceNote.settings.mobileCaptureMode.deferToDesktop'));
					dd.setValue(prefs.mobileCaptureMode).onChange(async (val) => {
						await updateVoicePreferences(tab.plugin, {
							mobileCaptureMode: val as VoiceMobileCaptureMode,
						});
					});
				});

			const hasCloudStt = getSttCapableProviders(tab.plugin.settings.connections.providers).length > 0;
			if (
				!Platform.isMobile &&
				(prefs.sttMode === 'local-whisper' || (prefs.sttMode === 'auto' && !hasCloudStt))
			) {
				tab.infoBox(advBody, t('voiceNote.settings.localWhisperNotice'), 'info');

				// Phase 2: 데스크톱 로컬 Whisper WebGPU 가속 옵션 (Pro Voice-to-Note 게이트 내부)
				renderLocalInferenceBackendSetting({
					tab,
					containerEl: advBody,
					workload: 'whisper',
					name: t('voiceNote.settings.localWhisperWebgpu.name'),
					baseDesc: t('voiceNote.settings.localWhisperWebgpu.desc'),
					currentValue: prefs.localWhisperDevice,
					onPreferenceChange: async (pref) => {
						await updateVoicePreferences(tab.plugin, {
							localWhisperDevice: pref,
						});
						tab.refreshDisplay();
					},
				});
			}

			// 고유명사 / 전문용어 사전
			const vocabSetting = new Setting(advBody)
				.setName(t('voiceNote.settings.customVocabulary.name'))
				.setDesc(t('voiceNote.settings.customVocabulary.desc'))
				.addTextArea((text) => {
					text
						.setPlaceholder(t('voiceNote.settings.customVocabulary.placeholder'))
						.setValue(isPro ? formatCustomVocabulary(prefs.customVocabulary) : '')
						.onChange(async (val) => {
							if (!isPro) {
								text.setValue('');
								notifyProFeatureLocked(tab.app, 'voice-note', t('voiceNote.proSettingNotice'));
								return;
							}
							await updateVoicePreferences(tab.plugin, {
								customVocabulary: parseCustomVocabulary(val),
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
							notifyProFeatureLocked(tab.app, 'voice-note', t('voiceNote.proSettingNotice'));
						});
					}
				});
			if (!isPro) {
				appendProBadge(vocabSetting);
			}
		},
		{ searchKeywords: 'template custom daily heading mobile defer whisper webgpu wikilink raw transcript vocabulary' },
	);
}

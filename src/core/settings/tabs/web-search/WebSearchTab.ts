import { Notice, Platform, Setting, type ButtonComponent } from 'obsidian';
import type { LuminaSettingTab } from '../../settingTab';
import { t } from '../../../../shared/locales/helpers';
import { debugLogger } from '../../../../shared/debugLogger';
import { normalizeError } from '../../../../shared/utils/errorUtils';
import { WEB_SEARCH_PROVIDER_LABELS } from '../../../../shared/types/settings.types';
import type { WebSearchProviderType } from '../../../../shared/types/settings.types';
import { addSliderWithInput } from '../../../../shared/utils/settingHelpers';
import { isWebSearchProviderConfigured } from '../../../../shared/utils/webSearchConfig';
import { renderAccordionCard, renderAdvancedDetails } from '../accordionHelper';

/**
 * 웹 검색 설정 섹션을 아코디언 카드로 렌더링합니다.
 */
export function renderWebSearchSection(tab: LuminaSettingTab, el: HTMLElement): void {
	const { plugin } = tab;
	const { webSearch } = plugin.settings;

	const activeConfig = webSearch.providers.find((p) => p.type === webSearch.activeProviderId);
	const isActiveConfigured = (): boolean =>
		webSearch.enabled && isWebSearchProviderConfigured(activeConfig);

	const buildWebSearchSummary = (): string | undefined => {
		if (!webSearch.enabled) return undefined;
		const providerLabel = WEB_SEARCH_PROVIDER_LABELS[webSearch.activeProviderId] ?? webSearch.activeProviderId;
		return `${providerLabel} · max ${webSearch.maxResults}`;
	};
	const getWebSearchBadge = (): { text: string; active: boolean } => {
		if (!webSearch.enabled) return { text: 'OFF', active: false };
		if (!isWebSearchProviderConfigured(activeConfig)) {
			const missingKey =
				webSearch.activeProviderId === 'searxng'
					? 'settings.webSearch.needsUrlBadge'
					: 'settings.webSearch.needsApiKeyBadge';
			return { text: t(missingKey), active: false };
		}
		return { text: 'ON', active: true };
	};
	const initialBadge = getWebSearchBadge();
	const { body, updateSummary, updateBadge } = renderAccordionCard(tab, el, {
		id: 'mcp-web-search',
		cls: 'lumina-web-search-accordion',
		title: t('settings.webSearch.title'),
		summary: buildWebSearchSummary(),
		badge: initialBadge.text,
		badgeActive: initialBadge.active,
		searchKeywords: 'web search tavily brave google searxng perplexity exa serper serpapi test connection',
	});

	new Setting(body)
		.setName(t('settings.webSearch.enable.name'))
		.setDesc(t('settings.webSearch.enable.desc'))
		.addToggle((toggle) =>
			toggle.setValue(webSearch.enabled).onChange((value) => {
				webSearch.enabled = value;
				tab.refreshDisplay(); // 즉시 UI 새로고침
				void tab.saveAndSync(false); // 백그라운드 저장
			}),
		);

	// 비활성 상태라도 검색 모드에서는 하위 프로바이더 옵션을 DOM에 렌더링해 검색 가능하게 유지
	if (!webSearch.enabled && !tab.searchQuery) return;

	if (webSearch.enabled) {
		tab.infoBox(body, t('settings.webSearch.privacyWarning'), 'warning');
	}

	const providerSetting = new Setting(body)
		.setName(t('settings.webSearch.provider.name'))
		.setDesc(t('settings.webSearch.provider.desc'))
		.addDropdown((dropdown) => {
			for (const [type, label] of Object.entries(WEB_SEARCH_PROVIDER_LABELS)) {
				dropdown.addOption(type, label);
			}
			dropdown.setValue(webSearch.activeProviderId);
			dropdown.onChange((value: string) => {
				webSearch.activeProviderId = value as WebSearchProviderType;
				tab.refreshDisplay(); // 즉시 UI 새로고침
				void tab.saveAndSync(false); // 백그라운드 저장
			});
		});

	// 선택한 프로바이더명을 앞에 명시해 '현재 선택된 프로바이더'의 안내임을 분명히 표시
	const providerLabel =
		WEB_SEARCH_PROVIDER_LABELS[webSearch.activeProviderId] ?? webSearch.activeProviderId;
	const providerHintEl = providerSetting.descEl.createDiv();
	providerHintEl.style.marginTop = '6px';
	providerHintEl.style.paddingLeft = '8px';
	providerHintEl.style.borderLeft =
		webSearch.activeProviderId === 'google'
			? '2px solid var(--text-warning)'
			: '2px solid var(--background-modifier-border)';
	providerHintEl.style.fontSize = '0.92em';
	if (webSearch.activeProviderId === 'google') {
		providerHintEl.style.color = 'var(--text-warning)';
	}
	providerHintEl.createEl('strong', { text: `${providerLabel}: ` });
	providerHintEl.createSpan({
		text: t(`settings.webSearch.providerInfo.${webSearch.activeProviderId}`),
	});

	let warningContainer: HTMLElement | null = null;
	let testStatusEl: HTMLElement | null = null;
	let testBtn: ButtonComponent | null = null;
	let isTesting = false;
	let testSeq = 0;

	const clearTestStatus = (): void => {
		testSeq++;
		isTesting = false;
		testStatusEl?.setText('');
	};

	const syncNotConfiguredWarning = (options?: { clearTestStatus?: boolean }) => {
		if (options?.clearTestStatus) {
			clearTestStatus();
		}
		const nextBadge = getWebSearchBadge();
		updateBadge(nextBadge.text, nextBadge.active);
		updateSummary(buildWebSearchSummary());
		testBtn?.setDisabled(isTesting || !isWebSearchProviderConfigured(activeConfig));
		if (!warningContainer) return;
		warningContainer.empty();
		if (webSearch.enabled && !isActiveConfigured()) {
			tab.infoBox(warningContainer, t('settings.webSearch.notConfigured'), 'warning');
		}
	};

	if (activeConfig) {
		if (webSearch.activeProviderId === 'searxng') {
			const baseUrlSetting = new Setting(body)
				.setClass('lumina-web-search-base-url')
				.setName(t('settings.webSearch.baseUrl.name'))
				.setDesc(t('settings.webSearch.baseUrl.desc'));

			const statusEl = baseUrlSetting.descEl.createDiv({ cls: 'lumina-web-search-test-status' });
			statusEl.style.marginTop = '4px';
			statusEl.style.fontSize = '0.92em';
			statusEl.style.wordBreak = 'break-word';
			testStatusEl = statusEl;

			// 데스크탑·태블릿·모바일에서 입력칸과 버튼이 찌그러지거나 넘치지 않도록 flex wrap 적용
			baseUrlSetting.controlEl.style.display = 'flex';
			baseUrlSetting.controlEl.style.flexWrap = 'wrap';
			baseUrlSetting.controlEl.style.alignItems = 'center';
			baseUrlSetting.controlEl.style.gap = '8px';
			if (Platform.isMobile) {
				baseUrlSetting.controlEl.style.width = '100%';
			}

			const renderTestFailure = (detail: string): void => {
				const msg = t('settings.webSearch.testConnection.fail', { error: detail });
				statusEl.style.color = 'var(--text-error)';
				statusEl.setText(`✕ ${msg}`);
				new Notice(`❌ ${providerLabel}: ${msg}`);
			};

			baseUrlSetting
				.addText((text) => {
					text.inputEl.style.flex = '1 1 180px';
					text.inputEl.style.minWidth = '0';
					if (Platform.isMobile) {
						text.inputEl.style.minHeight = '36px';
					}
					text
						.setPlaceholder('http://localhost:8080')
						.setValue(activeConfig.baseUrl || '')
						.onChange(async (value) => {
							activeConfig.baseUrl = value;
							syncNotConfiguredWarning({ clearTestStatus: true });
							await tab.saveAndSync(false);
						});
				})
				.addButton((btn) => {
					testBtn = btn;
					btn.buttonEl.style.flexShrink = '0';
					btn.buttonEl.style.whiteSpace = 'nowrap';
					if (Platform.isMobile) {
						btn.buttonEl.style.minHeight = '36px';
					}
					btn
						.setButtonText(t('settings.connections.apiKey.testConnection'))
						.setDisabled(!isWebSearchProviderConfigured(activeConfig))
						.onClick(async () => {
							if (
								!isWebSearchProviderConfigured(activeConfig) ||
								typeof plugin.testWebSearchConnection !== 'function'
							) {
								return;
							}
							const seq = ++testSeq;
							isTesting = true;
							btn.setButtonText(t('settings.connections.apiKey.testing')).setDisabled(true);
							statusEl.setText('');

							try {
								const result = await plugin.testWebSearchConnection({ ...activeConfig });
								// 입력값 변경·탭 전환으로 무효화된 이전 응답은 무시
								if (seq !== testSeq || !statusEl.isConnected) return;

								if (result.ok) {
									const msg = t('settings.webSearch.testConnection.success', {
										count: result.resultCount ?? 0,
										ms: result.durationMs,
									});
									statusEl.style.color = 'var(--text-success)';
									statusEl.setText(`✓ ${msg}`);
									new Notice(`✅ ${providerLabel}: ${msg}`);
								} else {
									const detail =
										result.errorCode === 'timeout'
											? t('settings.webSearch.testConnection.timeout', { sec: 10 })
											: (result.error || 'Unknown error');
									renderTestFailure(detail);
								}
							} catch (err) {
								const normalized = normalizeError(err);
								debugLogger.logError('web-search', normalized);
								if (seq !== testSeq || !statusEl.isConnected) return;
								renderTestFailure(normalized.message);
							} finally {
								if (seq === testSeq) {
									isTesting = false;
								}
								if (btn.buttonEl.isConnected) {
									btn
										.setButtonText(t('settings.connections.apiKey.testConnection'))
										.setDisabled(isTesting || !isWebSearchProviderConfigured(activeConfig));
								}
							}
						});
				});
		} else {
			new Setting(body)
				.setName(t('settings.connections.apiKey.apiKey'))
				.setDesc(t('settings.webSearch.apiKey.desc'))
				.addText((text) => {
					text.inputEl.type = 'password';
					text
						.setPlaceholder('Enter API Key')
						.setValue(activeConfig.apiKey || '')
						.onChange(async (value) => {
							activeConfig.apiKey = value;
							syncNotConfiguredWarning();
							await tab.saveAndSync(false);
						});
				});

			if (webSearch.activeProviderId === 'google') {
				new Setting(body)
					.setName(t('settings.webSearch.googleSearchEngineId.name'))
					.setDesc(t('settings.webSearch.googleSearchEngineId.desc'))
					.addText((text) => {
						text.inputEl.type = 'password';
						text
							.setPlaceholder('Enter CX ID')
							.setValue(activeConfig.googleSearchEngineId || '')
							.onChange(async (value) => {
								activeConfig.googleSearchEngineId = value;
								syncNotConfiguredWarning();
								await tab.saveAndSync(false);
							});
					});
			}
		}
	}

	warningContainer = body.createDiv();
	syncNotConfiguredWarning();

	addSliderWithInput(
		new Setting(body)
			.setName(t('settings.webSearch.maxResults.name'))
			.setDesc(t('settings.webSearch.maxResults.desc')),
		{ min: 1, max: 10, step: 1, value: webSearch.maxResults },
		(val: number) => {
			webSearch.maxResults = val;
			updateSummary(buildWebSearchSummary());
			void tab.saveAndSync();
		},
	);

	renderAdvancedDetails(
		tab,
		body,
		'mcp-web-search-advanced',
		(advBody) => {
			addSliderWithInput(
				new Setting(advBody)
					.setName(t('settings.webSearch.maxContentLength.name'))
					.setDesc(t('settings.webSearch.maxContentLength.desc')),
				{ min: 500, max: 10000, step: 500, value: webSearch.maxContentLength },
				(val: number) => {
					webSearch.maxContentLength = val;
					void tab.saveAndSync();
				},
			);
		},
		{ searchKeywords: 'content length excerpt max' },
	);
}

/** 하위 호환용 alias export */
export const renderWebSearchTab = renderWebSearchSection;

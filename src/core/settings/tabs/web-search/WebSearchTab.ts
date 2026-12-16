import { Setting } from 'obsidian';
import type { LuminaSettingTab } from '../../settingTab';
import { t } from '../../../../shared/locales/helpers';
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

	const buildWebSearchSummary = (): string | undefined => {
		if (!webSearch.enabled) return undefined;
		const providerLabel = WEB_SEARCH_PROVIDER_LABELS[webSearch.activeProviderId] ?? webSearch.activeProviderId;
		return `${providerLabel} · max ${webSearch.maxResults}`;
	};
	const { body, updateSummary } = renderAccordionCard(tab, el, {
		id: 'mcp-web-search',
		cls: 'lumina-web-search-accordion',
		title: t('settings.webSearch.title'),
		summary: buildWebSearchSummary(),
		badge: webSearch.enabled ? 'ON' : 'OFF',
		badgeActive: webSearch.enabled,
		searchKeywords: 'web search tavily brave google searxng perplexity exa serper serpapi',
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

	new Setting(body)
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

	const activeConfig = webSearch.providers.find((p) => p.type === webSearch.activeProviderId);
	let warningContainer: HTMLElement | null = null;
	const syncNotConfiguredWarning = () => {
		if (!warningContainer) return;
		warningContainer.empty();
		if (webSearch.enabled && !isWebSearchProviderConfigured(activeConfig)) {
			tab.infoBox(warningContainer, t('settings.webSearch.notConfigured'), 'warning');
		}
	};

	if (activeConfig) {
		if (webSearch.activeProviderId === 'searxng') {
			new Setting(body)
				.setName(t('settings.webSearch.baseUrl.name'))
				.setDesc(t('settings.webSearch.baseUrl.desc'))
				.addText((text) =>
					text
						.setPlaceholder('http://localhost:8080')
						.setValue(activeConfig.baseUrl || '')
						.onChange(async (value) => {
							activeConfig.baseUrl = value;
							syncNotConfiguredWarning();
							await tab.saveAndSync(false);
						}),
				);
		} else {
			new Setting(body)
				.setName(t('settings.webSearch.apiKey.name'))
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

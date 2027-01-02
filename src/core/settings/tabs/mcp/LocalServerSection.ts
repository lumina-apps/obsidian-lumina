import { Notice, Setting } from 'obsidian';
import type { LuminaSettingTab } from '../../settingTab';
import { t } from '../../../../shared/locales/helpers';
import type { TranslationKeys } from '../../../../shared/locales/locale.types';
import {
	createFeatureCard,
	createImePasswordBinding,
} from '../../../../shared/utils/settingHelpers';
import { ConfirmModal } from '../../../../shared/utils/modal';
import type { McpSettings } from '../../../../shared/types/settings.types';
import { renderAdvancedDetails } from '../accordionHelper';

import { generateUUID } from '../../../../shared/utils/uuid';
export function renderLocalServerSection(tab: LuminaSettingTab, el: HTMLElement, s: McpSettings): void {
	tab.sectionHeading(el, t('settings.mcp.localServer.sectionTitle'));

	const serverCard = createFeatureCard(el, s.serverEnabled);

	new Setting(serverCard)
		.setName(t('settings.mcp.localServer.enable.name'))
		.setDesc(t('settings.mcp.localServer.desc'))
		.addToggle(toggle => {
			toggle.setValue(s.serverEnabled).onChange(async (val) => {
				s.serverEnabled = val;
				if (val && !s.serverAuthToken) {
					s.serverAuthToken = generateUUID();
				}
				await tab.saveAndSync(true);
				tab.refreshDisplay();
			});
		});

	// 비활성 상태라도 검색 모드에서는 포트·고급 제한 등 하위 옵션을 DOM에 렌더링해 검색 가능하게 유지
	if (!s.serverEnabled && !tab.searchQuery) return;

	// ─── Port ───
	new Setting(serverCard)
		.setName(t('settings.mcp.localServer.port.name'))
		.setDesc(t('settings.mcp.localServer.port.desc'))
		.addText(text => {
			text.inputEl.type = 'number';
			text.setValue(s.serverPort.toString()).onChange(async (val) => {
				const num = parseInt(val, 10);
				s.serverPort = isNaN(num) ? 3000 : num;
				await tab.saveAndSync();
			});
		});

	// ─── Auth Token ───
	const tokenSetting = new Setting(serverCard)
		.setName(t('settings.mcp.localServer.token.name'))
		.setDesc(t('settings.mcp.localServer.token.desc'))
		.setClass('lumina-setting-token');

	tokenSetting.addText(text => {
		createImePasswordBinding(text, s.serverAuthToken, '', async (val) => {
			s.serverAuthToken = val;
			await tab.saveAndSync();
		});
	});

	tokenSetting.addButton(btn => {
		btn.setButtonText(t('common.copy'))
			.onClick(() => {
				void navigator.clipboard.writeText(s.serverAuthToken);
				new Notice(t('uiMessages.mcpTokenCopied'));
			});
	});

	tokenSetting.addButton(btn => {
		btn.setButtonText(t('settings.mcp.localServer.token.regenerate'))
			.onClick(async () => {
				s.serverAuthToken = generateUUID();
				await tab.saveAndSync();
				tab.refreshDisplay();
			});
	});

	new Setting(serverCard)
		.setName(t('settings.mcp.localServer.enableShellCommands.name'))
		.setDesc(t('settings.mcp.localServer.enableShellCommands.desc'))
		.addToggle(toggle => {
			toggle.setValue(s.serverEnableShellCommands ?? false).onChange(async (val) => {
				s.serverEnableShellCommands = val;
				await tab.saveAndSync(false, false);
			});
		});

	// ─── External CLI MCP Sync Toggle ───
	new Setting(serverCard)
		.setName(t('settings.mcp.localServer.syncCliMcp.name'))
		.setDesc(t('settings.mcp.localServer.syncCliMcp.desc'))
		.addToggle(toggle => {
			toggle.setValue(s.syncCliMcp ?? false).onChange(async (val) => {
				if (val) {
					toggle.setValue(false);
					new ConfirmModal(
						tab.app,
						t('settings.mcp.localServer.syncCliMcp.confirmTitle'),
						t('settings.mcp.localServer.syncCliMcp.confirmDesc'),
						() => {
							s.syncCliMcp = true;
							void tab.saveAndSync(true).then(() => {
								tab.refreshDisplay();
							});
						},
					).open();
					return;
				}
				s.syncCliMcp = false;
				await tab.saveAndSync(true);
				tab.refreshDisplay();
			});
		});

	// ─── Clean up CLI Configs Button ───
	new Setting(serverCard)
		.setName(t('settings.mcp.localServer.cleanupCliMcp.name'))
		.setDesc(t('settings.mcp.localServer.cleanupCliMcp.desc'))
		.addButton(btn => {
			btn.setButtonText(t('settings.mcp.localServer.cleanupCliMcp.button'))
				.onClick(async () => {
					s.syncCliMcp = false;
					if (tab.plugin.mcpManager) {
						await tab.plugin.mcpManager.cleanupCliMcp();
					}
					await tab.saveAndSync();
					tab.refreshDisplay();
					new Notice(t('uiMessages.mcpCliCleanupSuccess'));
				});
		});

	tab.infoBox(serverCard, t('settings.mcp.localServer.guide', { port: s.serverPort }), 'info');

	renderAdvancedDetails(
		tab,
		serverCard,
		'mcp-local-server-advanced',
		(body) => renderLocalServerAdvancedSettings(tab, body, s),
		{ searchKeywords: 'max read snippet search results append chars' },
	);
}

function renderLocalServerAdvancedSettings(tab: LuminaSettingTab, parentEl: HTMLElement, s: McpSettings): void {

	const advancedFields: Array<{
		nameKey: string;
		descKey: string;
		get: () => number;
		set: (val: number) => void;
		default: number;
	}> = [
		{
			nameKey: 'settings.mcp.localServer.maxRead.name',
			descKey: 'settings.mcp.localServer.maxRead.desc',
			get: () => s.serverMaxReadChars,
			set: (v) => { s.serverMaxReadChars = v; },
			default: 20000,
		},
		{
			nameKey: 'settings.mcp.localServer.searchSnippet.name',
			descKey: 'settings.mcp.localServer.searchSnippet.desc',
			get: () => s.serverSearchSnippetLength,
			set: (v) => { s.serverSearchSnippetLength = v; },
			default: 300,
		},
		{
			nameKey: 'settings.mcp.localServer.searchMaxResults.name',
			descKey: 'settings.mcp.localServer.searchMaxResults.desc',
			get: () => s.serverSearchMaxResults,
			set: (v) => { s.serverSearchMaxResults = v; },
			default: 10,
		},
		{
			nameKey: 'settings.mcp.localServer.maxAppend.name',
			descKey: 'settings.mcp.localServer.maxAppend.desc',
			get: () => s.serverMaxAppendChars,
			set: (v) => { s.serverMaxAppendChars = v; },
			default: 10000,
		},
	];

	for (const field of advancedFields) {
		new Setting(parentEl)
			.setName(t(field.nameKey as TranslationKeys))
			.setDesc(t(field.descKey as TranslationKeys))
			.addText(text => {
				text.inputEl.type = 'number';
				text.setValue(field.get().toString()).onChange(async (val) => {
					const num = parseInt(val, 10);
					field.set(isNaN(num) ? field.default : num);
					await tab.saveAndSync();
				});
			});
	}
}
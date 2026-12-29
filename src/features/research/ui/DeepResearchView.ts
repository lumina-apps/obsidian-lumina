/**
 * DeepResearchView.ts
 *
 * Obsidian 메인 워크스페이스 탭에서 딥리서치(Deep Research) Studio UI를 호스팅하는 ItemView.
 */

import { ItemView, Scope, WorkspaceLeaf } from 'obsidian';
import { mount, unmount } from 'svelte';
import type LuminaPlugin from '../../../main';
import { canUseFeature } from '../../../core/store/entitlementStore';
import { DEEP_RESEARCH_VIEW_TYPE } from '../../../shared/constants/viewTypes';
import { debugLogger } from '../../../shared/debugLogger';
import { t } from '../../../shared/locales/helpers';
import { normalizeError } from '../../../shared/utils/errorUtils';
import { openSettingsTab } from '../../../shared/utils/openSettingsTab';
import { VaultMarkdownSuggestModal } from '../../../shared/utils/vaultMarkdownSuggestModal';
import { VaultFolderPickModal } from './VaultFolderPickModal';

export { DEEP_RESEARCH_VIEW_TYPE };

/** Lumina Deep Research Studio 중앙 탭 ItemView */
export class DeepResearchView extends ItemView {
	private readonly plugin: LuminaPlugin;
	private component: Record<string, unknown> | null = null;
	private isClosed = false;
	private openSeq = 0;

	constructor(leaf: WorkspaceLeaf, plugin: LuminaPlugin) {
		super(leaf);
		this.plugin = plugin;
	}

	getViewType(): string {
		return DEEP_RESEARCH_VIEW_TYPE;
	}

	getDisplayText(): string {
		return t('deepResearch.studioTitle');
	}

	getIcon(): string {
		return 'lumina-deep-research';
	}

	async onOpen(): Promise<void> {
		this.isClosed = false;
		const seq = ++this.openSeq;

		if (!canUseFeature('deep-research')) {
			this.leaf?.detach?.();
			return;
		}

		this.contentEl.empty();
		this.contentEl.addClass('lumina-research-view');

		if (typeof Scope === 'function') {
			this.scope = new Scope(this.app.scope);
			this.scope.register(['Mod'], 'Enter', (evt) => {
				const topicEl = this.contentEl.querySelector<HTMLTextAreaElement>('.lumina-research-topic-input');
				if (!topicEl) return;
				const target = evt.target as Node | null;
				const activeEl = this.contentEl.ownerDocument?.activeElement ?? null;
				if (target !== topicEl && activeEl !== topicEl) return;
				if (!evt.defaultPrevented) {
					evt.preventDefault();
					topicEl.dispatchEvent(new CustomEvent('lumina-research-submit'));
				}
				return false;
			});
		}

		try {
			const manager = await this.plugin.ensureDeepResearchManager();
			// 비동기 매니저 초기화 대기 중 탭이 닫히거나 재오픈된 경우 고아 마운트 방지
			if (this.isClosed || seq !== this.openSeq) {
				return;
			}
			if (!canUseFeature('deep-research') || !manager) {
				this.leaf?.detach?.();
				return;
			}

			const { default: DeepResearchPanel } = await import('./DeepResearchPanel.svelte');
			if (this.isClosed || seq !== this.openSeq) {
				return;
			}
			if (!canUseFeature('deep-research')) {
				this.leaf?.detach?.();
				return;
			}

			if (this.component) {
				await unmount(this.component);
				this.component = null;
				if (this.isClosed || seq !== this.openSeq) {
					return;
				}
			}

			const controller = manager.getController();
			controller.syncInitialPreferences();
			void controller.refreshRecentSessions();

			this.component = mount(DeepResearchPanel, {
				target: this.contentEl,
				props: {
					plugin: this.plugin,
					controller,
					onPickFolder: () => {
						new VaultFolderPickModal(this.app, (folder) => {
							controller.setVaultFilter('folder', folder.path);
						}).open();
					},
					onPickMocNote: () => {
						new VaultMarkdownSuggestModal(
							this.app,
							t('deepResearch.save.pickMocPlaceholder'),
							(file) => {
								controller.addMocTarget({
									path: file.path,
									basename: file.basename,
									sectionHeading: '',
								});
							},
							{ includeSensitiveConfigPaths: true },
						).open();
					},
					onOpenWebSettings: () => {
						this.plugin.settingTab?.navigateTo('webSearch');
						openSettingsTab(this.app, this.plugin.manifest.id);
					},
					onOpenRagSettings: () => {
						this.plugin.settingTab?.navigateTo('rag');
						openSettingsTab(this.app, this.plugin.manifest.id);
					},
					onOpenResearchSettings: () => {
						this.plugin.settingTab?.navigateTo('workflows', '.lumina-research-accordion');
						openSettingsTab(this.app, this.plugin.manifest.id);
					},
					onOpenConnectionsSettings: () => {
						this.plugin.settingTab?.navigateTo('connections');
						openSettingsTab(this.app, this.plugin.manifest.id);
					},
					onPickCustomTemplate: () => {
						new VaultMarkdownSuggestModal(
							this.app,
							t('deepResearch.templates.pickTemplatePlaceholder'),
							(file) => {
								controller.setCustomTemplatePath(file.path);
							},
						).open();
					},
				},
			});
		} catch (err) {
			debugLogger.logError('research', normalizeError(err));
			this.leaf?.detach?.();
		}
	}

	async onClose(): Promise<void> {
		this.isClosed = true;
		this.openSeq += 1;

		if (this.component) {
			await unmount(this.component);
			this.component = null;
		}
		this.plugin.deepResearchManager?.cancelActiveRunIfNoOtherViews(this.leaf);
	}
}

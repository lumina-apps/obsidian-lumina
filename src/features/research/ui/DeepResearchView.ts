/**
 * DeepResearchView.ts
 *
 * Obsidian 메인 워크스페이스 탭에서 딥리서치(Deep Research) Studio UI를 호스팅하는 ItemView.
 */

import { FuzzySuggestModal, ItemView, Scope, TFile, TFolder, type App, WorkspaceLeaf } from 'obsidian';
import { mount, unmount } from 'svelte';
import type LuminaPlugin from '../../../main';
import { canUseFeature } from '../../../core/store/entitlementStore';
import { DEEP_RESEARCH_VIEW_TYPE } from '../../../shared/constants/viewTypes';
import { debugLogger } from '../../../shared/debugLogger';
import { t } from '../../../shared/locales/helpers';
import { normalizeError } from '../../../shared/utils/errorUtils';
import { isSensitiveConfigPath } from '../../../shared/utils/exclusions';
import { openSettingsTab } from '../../../shared/utils/openSettingsTab';
import DeepResearchPanel from './DeepResearchPanel.svelte';

export { DEEP_RESEARCH_VIEW_TYPE };

/** 볼트 폴더 선택용 간이 FuzzySuggestModal */
class VaultFolderPickModal extends FuzzySuggestModal<TFolder> {
	private readonly onChoose: (folder: TFolder) => void;

	constructor(app: App, onChoose: (folder: TFolder) => void) {
		super(app);
		this.onChoose = onChoose;
		this.setPlaceholder(t('deepResearch.start.folderPlaceholder'));
	}

	getItems(): TFolder[] {
		return this.app.vault
			.getAllLoadedFiles()
			.filter((f): f is TFolder => f instanceof TFolder && f.path !== '/');
	}

	getItemText(item: TFolder): string {
		return item.path;
	}

	onChooseItem(item: TFolder): void {
		this.onChoose(item);
	}
}

/** 볼트 마크다운 노트(MOC / 커스텀 템플릿) 선택용 간이 FuzzySuggestModal */
class VaultNotePickModal extends FuzzySuggestModal<TFile> {
	private readonly onChoose: (file: TFile) => void;
	private readonly filterFn?: (file: TFile) => boolean;

	constructor(
		app: App,
		placeholder: string,
		onChoose: (file: TFile) => void,
		filterFn?: (file: TFile) => boolean,
	) {
		super(app);
		this.onChoose = onChoose;
		this.filterFn = filterFn;
		this.setPlaceholder(placeholder);
	}

	getItems(): TFile[] {
		const files = this.app.vault.getMarkdownFiles();
		const filtered = this.filterFn ? files.filter(this.filterFn) : files;
		return filtered.sort((a, b) => a.path.localeCompare(b.path));
	}

	getItemText(item: TFile): string {
		return item.path;
	}

	onChooseItem(item: TFile): void {
		this.onChoose(item);
	}
}

/** Lumina Deep Research Studio 중앙 탭 ItemView */
export class DeepResearchView extends ItemView {
	private readonly plugin: LuminaPlugin;
	private component: Record<string, unknown> | null = null;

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
			if (!manager) {
				this.leaf?.detach?.();
				return;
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
						new VaultNotePickModal(
							this.app,
							t('deepResearch.save.pickMocPlaceholder'),
							(file) => {
								controller.addMocTarget({
									path: file.path,
									basename: file.basename,
									sectionHeading: '',
								});
							},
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
						new VaultNotePickModal(
							this.app,
							t('deepResearch.templates.pickTemplatePlaceholder'),
							(file) => {
								controller.setCustomTemplatePath(file.path);
							},
							(file) => !isSensitiveConfigPath(file.path, this.app.vault.configDir),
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
		if (this.component) {
			await unmount(this.component);
			this.component = null;
		}
		this.plugin.deepResearchManager?.cancelActiveRunIfNoOtherViews(this.leaf);
	}
}

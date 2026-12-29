/**
 * SourceCaptureView.ts
 *
 * Obsidian 메인 워크스페이스 탭에서 멀티소스 노트화 Studio UI를 호스팅하는 ItemView.
 */

import { ItemView, WorkspaceLeaf } from 'obsidian';
import { mount, unmount } from 'svelte';
import type LuminaPlugin from '../../../main';
import { canUseFeature } from '../../../core/store/entitlementStore';
import { SOURCE_CAPTURE_VIEW_TYPE } from '../../../shared/constants/viewTypes';
import { debugLogger } from '../../../shared/debugLogger';
import { t } from '../../../shared/locales/helpers';
import { normalizeError } from '../../../shared/utils/errorUtils';
import { VaultMarkdownSuggestModal, VaultPdfSuggestModal } from './CaptureVaultSuggestModals';

export { SOURCE_CAPTURE_VIEW_TYPE };

/** Lumina Source-to-Note Studio 중앙 탭 ItemView */
export class SourceCaptureView extends ItemView {
	private readonly plugin: LuminaPlugin;
	private component: Record<string, unknown> | null = null;
	private isClosed = false;
	private openSeq = 0;

	constructor(leaf: WorkspaceLeaf, plugin: LuminaPlugin) {
		super(leaf);
		this.plugin = plugin;
	}

	getViewType(): string {
		return SOURCE_CAPTURE_VIEW_TYPE;
	}

	getDisplayText(): string {
		return t('sourceCapture.studioTitle');
	}

	getIcon(): string {
		return 'lumina-source-capture';
	}

	async onOpen(): Promise<void> {
		this.isClosed = false;
		const seq = ++this.openSeq;

		if (!canUseFeature('source-capture')) {
			this.leaf?.detach?.();
			return;
		}

		this.contentEl.empty();
		this.contentEl.addClass('lumina-capture-view');

		try {
			const manager = await this.plugin.ensureSourceCaptureManager();
			// 비동기 매니저 초기화 대기 중 탭이 닫히거나 재오픈된 경우 고아 마운트 방지
			if (this.isClosed || seq !== this.openSeq) {
				return;
			}
			if (!canUseFeature('source-capture') || !manager) {
				this.leaf?.detach?.();
				return;
			}

			const { default: SourceCapturePanel } = await import('./SourceCapturePanel.svelte');
			if (this.isClosed || seq !== this.openSeq) {
				return;
			}
			if (!canUseFeature('source-capture')) {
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
			controller.refreshFreeLockFlags();

			this.component = mount(SourceCapturePanel, {
				target: this.contentEl,
				props: {
					plugin: this.plugin,
					controller,
					onOpenVaultPdfPicker: () => {
						new VaultPdfSuggestModal(this.app, (file) => {
							void controller.addVaultFile(file);
						}).open();
					},
					onPickCustomTemplate: () => {
						new VaultMarkdownSuggestModal(
							this.app,
							t('sourceCapture.pickTemplatePlaceholder'),
							(file) => {
								controller.setCustomTemplatePath(file.path);
							},
						).open();
					},
					onPickMocNote: () => {
						new VaultMarkdownSuggestModal(
							this.app,
							t('sourceCapture.pickMocPlaceholder'),
							(file) => {
								controller.addMocTarget(file);
							},
						).open();
					},
				},
			});
		} catch (err) {
			debugLogger.logError('capture', normalizeError(err, `SourceCaptureView open failed: ${err}`));
		}
	}

	async onClose(): Promise<void> {
		this.isClosed = true;
		this.openSeq += 1;

		this.plugin.sourceCaptureManager?.cancelActiveRunIfNoOtherViews(this.leaf);
		if (this.component) {
			await unmount(this.component);
			this.component = null;
		}
		this.contentEl.empty();
	}
}

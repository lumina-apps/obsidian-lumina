/**
 * DailyHubView.ts
 *
 * Obsidian 메인 워크스페이스 탭에서 데일리노트 AI (모닝 브리핑 / 이브닝 랩업 / 주간·월간 회고)
 * 패널을 호스팅하는 ItemView.
 */

import { ItemView, WorkspaceLeaf } from 'obsidian';
import { mount, unmount } from 'svelte';
import type LuminaPlugin from '../../../main';
import { canUseFeature } from '../../../core/store/entitlementStore';
import { DAILY_HUB_VIEW_TYPE } from '../../../shared/constants/viewTypes';
import { debugLogger } from '../../../shared/debugLogger';
import { t } from '../../../shared/locales/helpers';
import { normalizeError } from '../../../shared/utils/errorUtils';

export { DAILY_HUB_VIEW_TYPE };

/** Lumina 데일리노트 AI 중앙 탭 ItemView */
export class DailyHubView extends ItemView {
	private readonly plugin: LuminaPlugin;
	private component: Record<string, unknown> | null = null;
	private isClosed = false;
	private openSeq = 0;

	constructor(leaf: WorkspaceLeaf, plugin: LuminaPlugin) {
		super(leaf);
		this.plugin = plugin;
	}

	getViewType(): string {
		return DAILY_HUB_VIEW_TYPE;
	}

	getDisplayText(): string {
		return t('dailyNote.hub.title');
	}

	getIcon(): string {
		return 'lumina-daily-note';
	}

	async onOpen(): Promise<void> {
		this.isClosed = false;
		const seq = ++this.openSeq;

		if (!canUseFeature('daily-note')) {
			this.leaf?.detach?.();
			return;
		}

		this.contentEl.empty();
		this.contentEl.addClass('lumina-daily-hub-view');

		try {
			const manager = await this.plugin.ensureDailyNoteManager();
			// 비동기 매니저 초기화 대기 중 탭이 닫히거나 재오픈된 경우 고아 마운트 방지
			if (this.isClosed || seq !== this.openSeq) {
				return;
			}
			if (!canUseFeature('daily-note') || !manager) {
				this.leaf?.detach?.();
				return;
			}

			const { default: DailyHubPanel } = await import('./DailyHubPanel.svelte');
			if (this.isClosed || seq !== this.openSeq) {
				return;
			}
			if (!canUseFeature('daily-note')) {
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

			this.component = mount(DailyHubPanel, {
				target: this.contentEl,
				props: {
					plugin: this.plugin,
					manager,
				},
			});
		} catch (err) {
			debugLogger.logError('daily-note', normalizeError(err, `DailyHubView open failed: ${err}`));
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
		this.plugin.dailyNoteManager?.cancelActiveRunIfNoOtherViews(this.leaf);
		this.contentEl.empty();
	}
}

/**
 * DailyHubModal.ts
 *
 * AI 데일리노트 통합 허브 모달 (모닝 브리핑 / 이브닝 랩업 / 주간·월간 회고).
 */

import { Modal, type App } from 'obsidian';
import { mount, unmount } from 'svelte';
import type LuminaPlugin from '../../../main';
import DailyHubModalContent from './DailyHubModalContent.svelte';

/**
 * Svelte 5 기반 DailyHubModalContent를 마운트하는 Obsidian Modal 래퍼.
 */
export class DailyHubModal extends Modal {
	private readonly plugin: LuminaPlugin;
	private readonly initialTab: 'briefing' | 'rollup';
	private component: Record<string, unknown> | null = null;

	constructor(app: App, plugin: LuminaPlugin, initialTab: 'briefing' | 'rollup' = 'briefing') {
		super(app);
		this.plugin = plugin;
		this.initialTab = initialTab;
	}

	onOpen(): void {
		const { contentEl, modalEl } = this;
		contentEl.empty();
		modalEl.addClass('lumina-daily-hub-modal');

		this.component = mount(DailyHubModalContent, {
			target: contentEl,
			props: {
				plugin: this.plugin,
				initialTab: this.initialTab,
				onClose: () => this.close(),
			},
		});
	}

	onClose(): void {
		if (this.component) {
			void unmount(this.component);
			this.component = null;
		}
		this.contentEl.empty();
	}
}

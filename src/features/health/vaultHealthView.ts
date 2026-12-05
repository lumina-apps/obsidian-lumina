/**
 * vaultHealthView.ts
 *
 * Obsidian 메인 워크스페이스 탭에서 볼트 건강검진(Vault Health) 및 고아노트 정리 UI를 호스팅하는 ItemView.
 * 권한이 비활성화된 상태에서는 Svelte 컴포넌트를 로드하지 않고 즉시 뷰를 닫습니다.
 */

import { ItemView, WorkspaceLeaf } from 'obsidian';
import { mount, unmount } from 'svelte';
import type LuminaPlugin from '../../main';
import { canUseFeature } from '../../core/store/entitlementStore';
import { VAULT_HEALTH_VIEW_TYPE } from '../../shared/constants/viewTypes';
import { debugLogger } from '../../shared/debugLogger';
import { t } from '../../shared/locales/helpers';
import { normalizeError } from '../../shared/utils/errorUtils';

export { VAULT_HEALTH_VIEW_TYPE };

/** Lumina Vault Health 중앙 탭 ItemView */
export class VaultHealthView extends ItemView {
	private plugin: LuminaPlugin;
	private component: Record<string, unknown> | null = null;

	constructor(leaf: WorkspaceLeaf, plugin: LuminaPlugin) {
		super(leaf);
		this.plugin = plugin;
	}

	getViewType(): string {
		return VAULT_HEALTH_VIEW_TYPE;
	}

	getDisplayText(): string {
		return t('vaultHealth.title');
	}

	getIcon(): string {
		return 'lumina-vault-health';
	}

	async onOpen(): Promise<void> {
		// 권한 미보유 시 컴포넌트를 동적 로드하지 않고 즉시 탭 닫기
		if (!canUseFeature('vault-health')) {
			this.leaf?.detach?.();
			return;
		}

		this.contentEl.empty();
		this.contentEl.addClass('lumina-health-view');

		try {
			const { default: VaultHealthPanel } = await import('./ui/VaultHealthPanel.svelte');
			if (!canUseFeature('vault-health')) {
				this.leaf?.detach?.();
				return;
			}
			this.component = mount(VaultHealthPanel, {
				target: this.contentEl,
				props: { plugin: this.plugin },
			});
			debugLogger.logSystem('health_view', 'VaultHealthView component mounted');
		} catch (e) {
			debugLogger.logError('health_view', normalizeError(e, `VaultHealthView mount failed: ${e}`));
			throw e;
		}
	}

	async onClose(): Promise<void> {
		debugLogger.logSystem('health_view', 'VaultHealthView closed');
		if (this.component) {
			const comp = this.component;
			this.component = null;
			window.setTimeout(() => {
				try {
					void unmount(comp);
				} catch (e) {
					debugLogger.logError('health_view', normalizeError(e, `VaultHealthView unmount error: ${e}`));
				}
			}, 0);
		}
	}
}

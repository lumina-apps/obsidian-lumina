/**
 * VaultWebFallbackModal.ts
 *
 * 웹 검색 프로바이더가 미연결된 상태에서 '볼트 + 웹' 범위로 리서치를 시작하려 할 때
 * 실수로 볼트 노트만으로 진행되지 않도록 사용자에게 명확히 알리고
 * '웹 검색 설정 열기 / 볼트만으로 계속 / 취소' 중 선택하게 하는 확인 모달입니다.
 */

import { App, Modal, Setting } from 'obsidian';
import { t } from '../../../shared/locales/helpers';

/** '볼트 + 웹' 미연결 확인 모달의 사용자 선택 결과 */
export type VaultWebFallbackAction = 'continue-vault' | 'open-web-settings' | 'cancel';

/**
 * 웹 미연결 상태에서 '볼트 + 웹' 실행 시 노출되는 3버튼 확인 모달.
 */
export class VaultWebFallbackModal extends Modal {
	private readonly onResolve: (action: VaultWebFallbackAction) => void;
	private settled = false;

	constructor(app: App, onResolve: (action: VaultWebFallbackAction) => void) {
		super(app);
		this.onResolve = onResolve;
	}

	private settle(action: VaultWebFallbackAction): void {
		if (this.settled) return;
		this.settled = true;
		this.onResolve(action);
	}

	override onOpen(): void {
		const { contentEl } = this;
		contentEl.empty();
		contentEl.createEl('h2', { text: t('deepResearch.webStatus.fallbackModalTitle') });

		const lines = t('deepResearch.webStatus.fallbackModalMessage').split('\n');
		for (const line of lines) {
			if (line.trim().length > 0) {
				contentEl.createEl('p', { text: line });
			}
		}

		new Setting(contentEl)
			.addButton((btn) =>
				btn
					.setButtonText(t('common.cancel'))
					.onClick(() => {
						this.settle('cancel');
						this.close();
					}),
			)
			.addButton((btn) =>
				btn
					.setButtonText(t('deepResearch.webStatus.continueVaultOnlyBtn'))
					.onClick(() => {
						this.settle('continue-vault');
						this.close();
					}),
			)
			.addButton((btn) =>
				btn
					.setButtonText(t('deepResearch.webStatus.openWebSettingsBtn'))
					.setCta()
					.onClick(() => {
						this.settle('open-web-settings');
						this.close();
					}),
			);
	}

	override onClose(): void {
		const { contentEl } = this;
		contentEl.empty();
		this.settle('cancel');
	}
}

/**
 * '볼트 + 웹' 웹 미연결 확인 모달을 열고 사용자 선택 결과를 Promise로 반환합니다.
 * Esc·외부 클릭으로 닫히면 `'cancel'`을 반환합니다.
 */
export function confirmVaultWebFallback(app: App): Promise<VaultWebFallbackAction> {
	return new Promise((resolve) => {
		new VaultWebFallbackModal(app, resolve).open();
	});
}

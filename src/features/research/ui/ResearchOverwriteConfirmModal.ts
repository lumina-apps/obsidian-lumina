/**
 * ResearchOverwriteConfirmModal.ts
 *
 * 기존에 저장된 딥리서치 노트를 덮어쓰기(업데이트)하기 직전 외부 수정이 감지되었을 때,
 * 사용자의 외부 편집 내용이 실수로 유실되지 않도록 '취소 / 덮어쓰기 / 사본 저장' 중
 * 선택하게 하는 확인 모달입니다.
 */

import { App, Modal, Setting } from 'obsidian';
import { t } from '../../../shared/locales/helpers';

/** 기존 노트 외부 수정 감지 시 사용자 선택 결과 */
export type ResearchOverwriteAction = 'overwrite' | 'save-copy' | 'cancel';

/**
 * 외부 수정된 저장 노트 덮어쓰기 확인 3버튼 모달.
 */
export class ResearchOverwriteConfirmModal extends Modal {
	private readonly filePath: string;
	private readonly onResolve: (action: ResearchOverwriteAction) => void;
	private settled = false;

	constructor(
		app: App,
		filePath: string,
		onResolve: (action: ResearchOverwriteAction) => void,
	) {
		super(app);
		this.filePath = filePath;
		this.onResolve = onResolve;
	}

	private settle(action: ResearchOverwriteAction): void {
		if (this.settled) return;
		this.settled = true;
		this.onResolve(action);
	}

	override onOpen(): void {
		const { contentEl } = this;
		contentEl.empty();
		contentEl.createEl('h2', { text: t('deepResearch.save.overwriteModalTitle') });

		const lines = t('deepResearch.save.overwriteModalMessage', {
			path: this.filePath,
		}).split('\n');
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
					.setButtonText(t('deepResearch.save.overwriteConfirmBtn'))
					.onClick(() => {
						this.settle('overwrite');
						this.close();
					}),
			)
			.addButton((btn) =>
				btn
					.setButtonText(t('deepResearch.save.saveCopyBtn'))
					.setCta()
					.onClick(() => {
						this.settle('save-copy');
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
 * 외부 수정된 저장 노트 덮어쓰기 확인 모달을 열고 사용자 선택 결과를 Promise로 반환합니다.
 * Esc·외부 클릭으로 닫히면 `'cancel'`을 반환합니다.
 */
export function confirmResearchOverwrite(
	app: App,
	filePath: string,
): Promise<ResearchOverwriteAction> {
	return new Promise((resolve) => {
		new ResearchOverwriteConfirmModal(app, filePath, resolve).open();
	});
}
